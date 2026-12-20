const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const { Subject, BehaviorSubject } = require('rxjs')
const ts = require('typescript')

class Terminal {
  constructor () {
    this.title = 'project'
    this.session = { output$: new Subject(), closed$: new Subject(), getWorkingDirectory: async () => '/project' }
    this.sessionChanged$ = new Subject()
  }
}
class SplitTab {
  constructor (...tabs) { this.tabs = tabs; this.focused = tabs[0] }
  getAllTabs () { return this.tabs }
  getFocusedTab () { return this.focused }
}
const originalLoad = Module._load
const originalTsLoader = require.extensions['.ts']
Module._load = function (request, parent, isMain) {
  if (request === '@angular/core') return { Injectable: () => target => target, Component: () => target => target, Input: () => () => {}, Output: () => () => {}, ViewChild: () => () => {}, EventEmitter: class {} }
  if (request === 'tabby-core') return { ConfigService: class {}, SplitTabComponent: SplitTab }
  if (request === 'tabby-terminal') return { BaseTerminalTabComponent: Terminal }
  if (['./codex.service', './tab-tools', './agent-backend.service'].includes(request)) return {}
  if (request.endsWith('.pug') || request.endsWith('.css')) return ''
  return originalLoad.call(this, request, parent, isMain)
}
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true },
}).outputText, filename)
const { CodexPanelComponent } = require('../src/codex-panel.component.ts')
const { CodexTerminalOutputService } = require('../src/terminal-output.service.ts')
const { TabbyTabToolsService } = require('../src/tab-tools.ts')
const { retryDeadline, retryDuration, isRateLimitError } = require('../src/turn-retry.ts')
const { setLanguage, formatDateTime } = require('../src/i18n.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTsLoader

function fixture (t) {
  setLanguage('en')
  const terminal = new Terminal()
  const app = { tabs: [terminal] }
  const output = new CodexTerminalOutputService(app)
  const started = [], steered = [], interrupted = [], released = []
  const backend = { client: new EventEmitter(), setGoal: async () => {}, getGoal: async () => ({ status: 'active' }),
    startTurn: async (...args) => { started.push(args); return `turn-${started.length}` },
    steer: async (...args) => steered.push(args), interrupt: async (...args) => interrupted.push(args),
  }
  const controls$ = new BehaviorSubject([])
  const panel = new CodexPanelComponent({ store: { codexAgent: {} }, changed$: new Subject() }, backend, { run: fn => fn() }, output,
    { controls$, releaseOwner: id => released.push(id) })
  Object.assign(panel, { threadId: 'thread', cwd: '/project', connected: true, loading: false, sourceTerminal: terminal })
  panel.reconnect = async () => true
  t.after(() => panel.ngOnDestroy())
  const event = (method, params = {}) => backend.client.emit('event', { method, params: { threadId: 'thread', ...params } })
  const retry = (error = { message: '429 Too Many Requests' }, turnId = panel.turnId) => event('error', { turnId, error, willRetry: true })
  return { panel, terminal, app, output, started, steered, interrupted, released, backend, event, retry }
}

async function start (f) {
  await f.panel.ngOnInit()
  f.panel.prompt = 'continue the workflow'
  await f.panel.send()
}

test('sending and continuing use only the explicitly bound live stream', async t => {
  const f = fixture(t)
  // An unrelated terminal can already be buffered by the tools, even with the same cwd.
  f.output.watch(f.terminal)
  t.after(() => f.output.unwatch(f.terminal))
  f.panel.sourceTerminal = undefined
  await f.panel.ngOnInit()
  f.panel.prompt = 'unbound question'
  await f.panel.send()
  f.terminal.session.output$.next('private output from the only same-directory pane')
  const complete = () => f.event('turn/completed', { turn: { id: f.panel.turnId, status: 'completed' } })
  complete()
  await f.panel.continueTask()
  assert.deepEqual(f.started.map(args => args[4]), ['', ''])
  complete()

  const other = new Terminal()
  f.app.tabs.push(other)
  f.panel.bindSource(f.terminal)
  other.session.output$.next('private output from a different pane')
  f.terminal.session.output$.next('explicitly bound output')
  f.panel.prompt = 'bound question'
  await f.panel.send()
  assert.match(f.started[2][4], /explicitly bound output/)
  assert.doesNotMatch(f.started[2][4], /private output/)
  complete()

  const old = f.terminal.session
  old.closed$.next()
  f.terminal.session = other.session
  f.terminal.sessionChanged$.next(other.session)
  other.session.output$.next('private output after session replacement')
  await f.panel.continueTask()
  assert.equal(f.panel.sourceTerminal, undefined)
  assert.equal(f.started[3][4], '')
})

test('sidebar reads bind the named pane on demand without changing the default, focus or subsequent turn', async t => {
  const f = fixture(t)
  const other = new Terminal()
  const split = new SplitTab(f.terminal, other)
  f.app.tabs = [split]
  f.app.activeTab = split
  f.app.tabsChanged$ = new Subject()
  f.app.activeTabChange$ = new Subject()
  for (const [terminal, prompt] of [[f.terminal, 'project$ '], [other, 'private$ ']]) {
    terminal.session.open = true
    terminal.frontend = { xterm: { buffer: { active: { length: 1, getLine: () => ({ translateToString: () => prompt }) } } } }
  }
  const tools = new TabbyTabToolsService(f.app, f.output)
  t.after(() => tools.ngOnDestroy())
  f.panel.tabTools = tools
  f.panel.sourceTerminal = undefined
  await f.panel.ngOnInit()

  let toolId = 0
  const call = (tool, args = {}) => new Promise((resolve, reject) => {
    const id = ++toolId
    f.backend.client.respond = (responseId, response) => {
      assert.equal(responseId, id)
      const text = response.contentItems[0].text
      if (response.success) resolve(JSON.parse(text))
      else reject(new Error(text))
    }
    f.backend.client.emit('event', { method: 'item/tool/call', id, params: {
      threadId: 'thread', turnId: f.panel.turnId, namespace: 'tabby_tabs', tool, arguments: args,
    } })
  })

  f.backend.setGoal = async () => { split.focused = other }
  f.panel.prompt = 'read the shell prompt'
  await f.panel.send()
  const [first, second] = await call('list_tabs')
  assert.deepEqual([first.outputScope, second.outputScope], ['bound', 'on_demand'])
  split.focused = f.terminal
  assert.equal((await call('read_tab', { tabId: first.id })).text, 'project$ ')
  assert.equal((await call('read_tab', { tabId: second.id })).text, 'private$ ')
  assert.equal(split.focused, f.terminal)
  assert.equal(f.panel.sourceTerminal, undefined)
  assert.deepEqual((await call('list_tabs')).map(tab => tab.outputScope), ['bound', 'on_demand'])
  assert.equal(f.started[0][4], '', 'the automatic selection does not attach terminal text to the prompt')
  f.panel.prompt = 'continue in this turn'
  await f.panel.send()
  assert.equal(f.steered.length, 1)
  assert.equal((await call('read_tab', { tabId: second.id, mode: 'terminal' })).text, 'private$ ')
  other.session.output$.next('inner host')
  assert.equal((await call('read_tab', { tabId: second.id, mode: 'delta' })).text, 'inner host')
  split.focused = other
  f.terminal.session = { ...f.terminal.session, output$: new Subject() }
  f.terminal.sessionChanged$.next(f.terminal.session)
  assert.equal((await call('list_tabs'))[0].outputScope, 'on_demand')
  f.event('turn/completed', { turn: { id: f.panel.turnId, status: 'completed' } })
  assert.deepEqual((await call('list_tabs')).map(tab => tab.outputScope), ['metadata', 'metadata'])
  assert.equal((await call('read_tab', { tabId: second.id })).text, '')

  await f.panel.continueTask()
  assert.equal(f.started.at(-1)[4], '')
  assert.deepEqual((await call('list_tabs')).map(tab => tab.outputScope), ['on_demand', 'bound'])
  assert.equal((await call('read_tab', { tabId: second.id })).text, 'private$ ')
  f.panel.bindSource(other)
  assert.equal((await call('read_tab', { tabId: first.id })).text, 'project$ ')
  assert.equal(f.panel.sourceTerminal, other)
})

test('high-frequency echo stays in the bounded terminal buffer without steering or new model turns', async t => {
  const f = fixture(t)
  await start(f)
  f.event('turn/started', { turn: { id: 'turn-1' } })
  for (let i = 0; i < 5000; i++) f.terminal.session.output$.next(`echo ${i}\r\n`)
  // Run beyond the former 700ms flush interval, including during backend backoff.
  f.retry({ message: '429 Too Many Requests', additionalDetails: 'retrying in 436 seconds' })
  const waiting = f.panel.retryState
  for (let i = 0; i < 5000; i++) f.terminal.session.output$.next(`progress ${i}\r\n`)
  await new Promise(resolve => setTimeout(resolve, 750))
  assert.equal(f.started.length, 1)
  assert.deepEqual(f.steered, [])
  assert.equal(f.panel.retryState, waiting)
  assert.equal(f.output.updates$.observers.length, 0, 'the panel must not listen for output to inject')
  assert.equal(f.output.readSince(f.terminal, 0, 2000).text.length, 2000, 'on-demand output remains available')
  assert.equal(f.panel.busy, true)
  assert.equal(f.panel.turnId, 'turn-1')
  assert.deepEqual(f.released, [])
})

test('retry notices use explicit backend timing, deduplicate errors and survive progress and command output', async t => {
  const f = fixture(t)
  await start(f)
  const now = Date.now()
  const error = { message: 'upstream unavailable', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } }, additionalDetails: 'Retrying in 445 seconds.' }
  f.retry(error)
  assert.ok(f.panel.retryState.retryAt >= now + 445000)
  assert.match(f.panel.retryNotice, /Next retry:/)
  assert.ok(f.panel.retryNotice.includes(formatDateTime(f.panel.retryState.retryAt)))
  assert.equal(f.panel.retryState.rateLimited, true)
  f.retry(error)
  assert.equal(f.panel.entries.filter(entry => entry.kind === 'system').length, 1)
  f.event('agent/progress', { phase: 'waiting' })
  f.event('item/commandExecution/outputDelta', { itemId: 'old-command', delta: 'STEP2_EXTRACT_OK' })
  assert.equal(f.panel.status, '请求限流，等待后台自动重试')
  assert.ok(f.panel.retryState)
  f.panel.prompt = 'try again'
  await f.panel.send()
  assert.equal(f.panel.prompt, 'try again')
  assert.equal(f.started.length, 1)
  assert.deepEqual(f.steered, [])
  f.event('item/agentMessage/delta', { itemId: 'answer', delta: 'Recovered' })
  assert.equal(f.panel.retryState, undefined)
  assert.equal(f.panel.sendNotice, '')
  assert.equal(f.panel.status, '正在执行任务…')
})

test('missing retry timing is explicit and never inferred from account reset time', async t => {
  const f = fixture(t)
  await start(f)
  f.panel.statusRateLimits = { primary: { usedPercent: 100, resetsAt: 2000000000 }, secondary: null }
  f.retry()
  assert.equal(f.panel.retryState.retryAt, null)
  assert.match(f.panel.retryNotice, /did not provide/)
  assert.match(f.panel.sendNotice, /429 本身不能证明长期额度耗尽/)
  f.event('item/started', { item: { id: 'new-call', type: 'dynamicToolCall' } })
  assert.equal(f.panel.retryNotice, '')
})

test('stopping interrupts backend retry and ignores late errors from the cancelled or older turn', async t => {
  const f = fixture(t)
  await start(f)
  f.retry()
  await f.panel.stop()
  assert.deepEqual(f.interrupted, [['thread', 'turn-1']])
  assert.equal(f.panel.retryState, undefined)
  f.retry()
  assert.equal(f.panel.retryState, undefined)
  f.event('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } })
  assert.equal(f.panel.busy, false)
  assert.equal(f.panel.turnId, '')
  assert.match(f.panel.status, /终端的命令可能仍在运行/)
  await f.panel.continueTask()
  f.retry({ message: '429 Too Many Requests' }, 'turn-1')
  f.event('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } })
  assert.equal(f.panel.retryState, undefined)
  assert.equal(f.panel.turnId, 'turn-2')
  assert.equal(f.panel.busy, true)
})

test('failed cancellation keeps the retry visible and reports the failure', async t => {
  const f = fixture(t)
  await start(f)
  f.retry()
  f.backend.interrupt = async () => { throw new Error('offline') }
  await f.panel.stop()
  assert.ok(f.panel.retryState)
  assert.equal(f.panel.busy, true)
  assert.match(f.panel.connectionError, /offline/)
  f.retry()
  assert.ok(f.panel.retryState)
})

test('disconnect clears retry presentation without claiming terminal completion', async t => {
  const f = fixture(t)
  await start(f)
  f.retry()
  f.backend.client.emit('disconnected', new Error('connection lost'))
  assert.equal(f.panel.retryNotice, '')
  assert.equal(f.panel.busy, false)
  assert.match(f.panel.status, /任务尚未确认完成/)
})

test('retry parsing accepts only explicit durations and classifies structured HTTP 429', () => {
  for (const [text, ms] of [['Retrying in 436 seconds', 436000], ['try again after 2 minutes', 120000], ['retry in 204s', 204000], ['retry in 250 ms', 250], ['retry in 250 milliseconds', 250], ['retrying in 0.5 seconds', 500]]) {
    assert.equal(retryDeadline({ additionalDetails: text }, 1000), 1000 + ms)
  }
  for (const message of ['429 Too Many Requests', 'reset in 60 seconds', 'retry in -3 seconds', 'retry in Infinity seconds', 'retrying soon']) assert.equal(retryDeadline({ message }), null)
  assert.equal(isRateLimitError({ codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } } }), true)
  assert.equal(isRateLimitError({ message: 'service unavailable', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } } }), false)
})

test('retry clocks refresh without backend calls, retain total waiting time and clean up on recovery', async t => {
  const f = fixture(t)
  await start(f)
  let updates = 0
  f.panel.changeDetector = { detectChanges: () => updates++ }
  f.retry({ message: '429 Too Many Requests; retrying in 436 seconds' })
  f.panel.retryState.startedAt = Date.now() - 65000
  assert.match(f.panel.retryNotice, /Waited: 01:0[56]/)
  assert.match(f.panel.retryNotice, /Until backend retry estimate: 07:1[56]/)
  const timer = f.panel.retryTimer
  const startedAt = f.panel.retryState.startedAt
  f.retry({ message: '429 Too Many Requests; retrying in 204 seconds' })
  assert.equal(f.panel.retryState.startedAt, startedAt)
  assert.equal(f.panel.retryTimer, timer, 'a repeated error must not create another UI clock')
  const before = updates
  await new Promise(resolve => setTimeout(resolve, 1050))
  assert.ok(updates > before, 'the visible clock advances without another event or click')
  assert.equal(f.started.length, 1)
  assert.deepEqual(f.steered, [])
  f.panel.retryState.retryAt = Date.now() - 1000
  assert.match(f.panel.retryNotice, /estimated time has arrived/)
  assert.doesNotMatch(f.panel.retryNotice, /-00:/)
  f.event('item/agentMessage/delta', { itemId: 'answer', delta: 'Recovered' })
  assert.equal(f.panel.retryTimer, undefined)
  assert.equal(f.panel.retryNotice, '')
})

test('retry UI clock is cleared when its panel is destroyed', async t => {
  const f = fixture(t)
  await start(f)
  f.retry()
  assert.ok(f.panel.retryTimer)
  f.panel.ngOnDestroy()
  assert.equal(f.panel.retryTimer, undefined)
  assert.equal(f.panel.retryState, undefined)
  for (const [ms, expected] of [[0, '00:00'], [-1000, '00:00'], [1500, '00:02'], [436000, '07:16']]) assert.equal(retryDuration(ms), expected)
})

test('structured Pi lifecycle uses explicit delay, stays busy until turn completion and ignores late cancellation events', async t => {
  const f = fixture(t)
  await start(f)
  const now = Date.now()
  f.event('agent/lifecycle', { type: 'auto_retry_start', turnId: f.panel.turnId, delayMs: 2500, attempt: 1, maxAttempts: 2, errorMessage: '429 Too Many Requests' })
  assert.equal(f.panel.retryState.rateLimited, true)
  assert.ok(f.panel.retryState.retryAt >= now + 2500)
  assert.ok(f.panel.retryState.retryAt < now + 3000)
  assert.equal(f.started.length, 1)
  f.event('agent/lifecycle', { type: 'auto_retry_end', success: true })
  assert.equal(f.panel.retryState, undefined)
  f.event('agent/lifecycle', { type: 'compaction_start' })
  assert.equal(f.panel.status, '正在压缩上下文…')
  f.event('agent/lifecycle', { type: 'agent_settled' })
  assert.equal(f.panel.busy, true)
  await f.panel.stop()
  f.event('agent/lifecycle', { type: 'auto_retry_start', turnId: 'turn-1', delayMs: 5000, errorMessage: '429' })
  assert.equal(f.panel.retryState, undefined)
})

test('/compact uses a separate idle maintenance turn without creating or replacing a goal', async t => {
  const f = fixture(t)
  f.backend.profile = { id: 'pi', runtime: 'pi', name: 'Pi' }
  f.backend.client.close = () => {}
  let goals = 0
  f.backend.setGoal = async () => { goals++ }
  await f.panel.ngOnInit()
  await f.panel.runSlashCommand('/compact')
  assert.equal(f.started.length, 1)
  assert.equal(f.started[0][1], '/compact')
  assert.equal(goals, 0)
  await f.panel.runSlashCommand('/compact')
  assert.equal(f.started.length, 1, 'busy compaction cannot be queued or interleaved')
})

test('a stopped plan continues under the same goal without replay and a new goal starts independently', async t => {
  const f = fixture(t)
  await start(f)
  const { panel, backend, event } = f
  const receipts = []
  backend.client.respond = (_, result) => receipts.push(result.success)
  function report (revision) {
    panel.handleEvent({ method: 'item/tool/call', id: revision, params: {
      namespace: 'tabby_tabs', tool: 'task_plan', threadId: panel.threadId, turnId: panel.turnId,
      arguments: { revision, complexity: 'medium', steps: [
        { id: 'check', title: 'Inspect', check: 'Read status', status: 'done', evidence: 'Status verified' },
        { id: 'report', title: 'Report', check: 'Deliver', status: 'running' },
      ] },
    } })
  }
  report(1)
  const original = panel.livePlanEntry
  assert.equal(original.plan.percent, 50)
  panel.prompt = 'include the location'
  await panel.send()
  assert.equal(panel.livePlanEntry, original)
  await panel.stop()
  event('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } })
  event('turn/started', { turn: { id: 'turn-1' } })
  assert.equal(panel.busy, false)
  await panel.continueTask()
  event('turn/started', { turn: { id: 'turn-2' } })
  assert.equal(panel.livePlanEntry.plan.taskId, original.plan.taskId)
  report(2)
  assert.equal(original.outcome, 'stopped')
  assert.equal(original.plan.report.revision, 1)
  assert.equal(panel.livePlanEntry.plan.report.revision, 2)
  backend.getGoal = async () => ({ status: 'complete' })
  event('turn/completed', { turn: { id: 'turn-2', status: 'completed' } })
  await new Promise(resolve => setImmediate(resolve))
  panel.prompt = 'unrelated request'
  await panel.send()
  event('turn/started', { turn: { id: 'turn-3' } })
  assert.equal(panel.livePlanEntry, undefined)
  report(1)
  assert.notEqual(panel.livePlanEntry.plan.taskId, original.plan.taskId)
  assert.deepEqual(receipts, [true, true, true])
  assert.equal(f.started.length, 3)
  assert.equal(f.steered.length, 1)
  assert.equal(f.interrupted.length, 1)
})
