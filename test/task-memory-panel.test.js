const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const originalLoad = Module._load
const originalTsLoader = require.extensions['.ts']
Module._load = function (request, parent, isMain) {
  if (request === '@angular/core') return { Component: () => target => target, Input: () => () => {}, Output: () => () => {}, ViewChild: () => () => {}, EventEmitter: class {} }
  if (request === 'tabby-core') return { ConfigService: class {} }
  if (request === 'tabby-terminal') return { BaseTerminalTabComponent: class {} }
  if (['./codex.service', './terminal-output.service', './tab-tools', './agent-backend.service'].includes(request)) return {}
  if (request.endsWith('.pug') || request.endsWith('.css')) return ''
  return originalLoad.call(this, request, parent, isMain)
}
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true },
}).outputText, filename)
const { CodexPanelComponent } = require('../src/codex-panel.component.ts')
const { TaskMemory, TaskMemoryStore } = require('../src/task-memory.ts')
const { isNativeAuthenticationError } = require('../src/cli-auth.ts')
const { defaultTaskRouting } = require('../src/task-routing.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTsLoader
const localServer = { type: 'local', profileId: 'local-shell', serverId: 'local-machine', host: 'workstation', ip: '127.0.0.1', port: 0, username: 'test', cwd: '/project' }
const flush = () => new Promise(resolve => setImmediate(resolve))

function openRoutingDebug (t, panel) {
  globalThis.TABBY_TASK_ROUTING_DEBUG = true
  t.after(() => { delete globalThis.TABBY_TASK_ROUTING_DEBUG })
  panel.toggleRoutingDebug()
}

test('attachment-only send uses the current connection and moves the sent image from the composer to its message', async t => {
  const { panel, sent } = await setup(t)
  const policy = defaultTaskRouting()
  policy.enabled = true
  panel.config.store.codexAgent.taskRouting = policy
  panel.agents.classifyTaskInput = async () => assert.fail('attachments must not reach a classifier')
  const file = { id: 'selected', mime: 'image/png', name: 'image.png' }
  const payload = [{ kind: 'image', mime: 'image/png', name: 'image.png', data: 'iVBORw0KGgo=' }]
  panel.attachmentItems = [file, { id: 'other', mime: 'text/plain', name: 'local.txt' }]
  let files = panel.attachmentItems
  panel.attachments = {
    list: () => files,
    modelAttachments: async (owner, ids) => {
      assert.equal(owner, panel.threadId); assert.deepEqual(ids, ['selected']); return payload
    },
    archiveImages: async (owner, turnId, images) => {
      assert.equal(owner, panel.threadId)
      assert.deepEqual(images, [file])
      files = [{ ...file, sentTurnId: turnId }, files[1]]
    },
  }
  panel.selectModelAttachment(file.id, true)
  panel.prompt = ''
  await panel.send()
  assert.equal(sent.length, 1)
  assert.ok(sent[0][1])
  assert.deepEqual(sent[0][5], payload)
  assert.equal(panel.selectedModelAttachments.length, 0)
  assert.deepEqual(panel.attachmentItems.map(item => item.id), ['other'])
  assert.deepEqual(panel.entries[0].images, [{ owner: 'thread', id: file.id, name: file.name }])
})

test('declined image submission leaves the image selected in the composer', async t => {
  const { panel } = await setup(t)
  const image = { id: 'pending', name: 'shot.png', mime: 'image/png' }
  panel.attachmentItems = [image]
  panel.selectModelAttachment(image.id, true)
  panel.attachments = {
    modelAttachments: async () => [{ kind: 'image', name: image.name, mime: image.mime, data: 'iVBORw0KGgo=' }],
    archiveImages: async () => assert.fail('a failed send must not archive a draft image'),
  }
  panel.codex.startTurn = async () => { throw new Error('Send rejected') }
  await panel.send()
  assert.deepEqual(panel.selectedModelAttachments, [image])
  assert.equal(panel.entries[0].images, undefined)
})

test('changing the selected model during a file read retains the draft without sending', async t => {
  const { panel, sent } = await setup(t)
  panel.prompt = 'inspect'
  const file = { id: 'selected', mime: 'text/plain', name: 'note.txt' }
  panel.attachmentItems = [file]
  panel.selectModelAttachment(file.id, true)
  panel.attachments = { modelAttachments: async () => {
    panel.config.store.codexAgent.model = 'changed-during-read'
    return [{ kind: 'text', name: 'note.txt', text: 'selected attachment body' }]
  } }
  await panel.send()
  assert.equal(sent.length, 0)
  assert.equal(panel.prompt, 'inspect')
  assert.equal(panel.selectedModelAttachments[0], file)
  assert.ok(panel.attachmentError)
})

test('unsupported staged files stay unselected for SSH workflows and stale selections are pruned on thread switch', async t => {
  const { panel, sent } = await setup(t)
  const stored = []
  panel.attachments = {
    stage: async (_owner, name, mime) => {
      const item = { id: 'att-' + (stored.length + 1), name, mime, size: 16 }
      stored.push(item)
      return item
    },
    list: owner => owner === 'thread' ? [...stored] : [],
  }
  await panel.addAttachmentFiles([
    { name: 'archive.zip', type: 'application/zip', size: 16, arrayBuffer: async () => new Uint8Array(16).buffer },
    { name: 'notes.txt', type: 'text/plain', size: 16, arrayBuffer: async () => new Uint8Array(16).buffer },
  ])
  assert.deepEqual(panel.selectedModelAttachments.map(item => item.name), ['notes.txt'])
  panel.selectModelAttachment(stored[1].id, false)
  panel.prompt = 'upload archive.zip to /tmp'
  await panel.send()
  assert.equal(sent.length, 1)
  assert.equal(sent[0][5], undefined)
  panel.selectModelAttachment(stored[1].id, true)
  panel.threadId = 'other-thread'
  panel.refreshAttachments()
  assert.equal(panel.selectedAttachmentIds.size, 0)
})

test('non-routed Codex send falls back cleanly when model/list omits manual model and newConversation clears routingNotice', async t => {
  const { panel, sent } = await setup(t)
  panel.config.store.codexAgent.model = 'custom-codex-model'
  panel.codex.listModels = async () => [{ model: 'other-model', isDefault: true }]
  panel.taskRoute = {
    taskId: 'r1', threadId: 'thread', state: 'submitted',
    classification: { complexity: 'medium' }, classifierTokens: 10, classifierMs: 10,
    target: { profileId: '', model: 'gpt-6.1-terra', reasoningEffort: 'high' }, requestedEffort: 'high', pinned: false,
  }
  panel.prompt = 'ordinary follow-up'
  await panel.send()
  assert.equal(sent.length, 1)
  assert.equal(sent[0][3].model, 'custom-codex-model')
  panel.routingNotice = '上次提交结果未知，请先核对会话与终端状态'
  panel.config.store.codexAgent.threads = {}
  panel.config.save = async () => {}
  panel.tabTools.controls$ = { value: [] }
  panel.codex.connect = async () => {}
  panel.codex.openThread = async () => 'new-thread'
  panel.codex.interrupt = async () => {}
  panel.codex.client.request = async () => ({})
  panel.busy = false
  panel.turnId = ''
  await panel.newConversation()
  assert.equal(panel.threadId, 'new-thread')
  assert.equal(panel.routingNotice, '')
  assert.equal(panel.taskRoute, undefined)
})

test('header new session waits for idle, prevents duplicate creation and preserves the unsent draft', async t => {
  const { panel, sent } = await setup(t)
  panel.prompt = 'unsent draft'
  panel.entries = [{ kind: 'agent', text: 'previous conversation' }]
  panel.config.store.codexAgent.threads = { [panel.cwd]: panel.threadId }
  panel.config.save = async () => {}
  panel.tabTools.controls$ = { value: [] }
  let finishOpening
  const opening = new Promise(resolve => { finishOpening = resolve })
  const openThreadCalls = []
  const requests = []
  panel.codex.connect = async () => {}
  panel.codex.openThread = cwd => { openThreadCalls.push(cwd); return opening }
  panel.codex.interrupt = async () => assert.fail('the header must not interrupt a turn')
  panel.codex.client.request = async (...args) => { requests.push(args) }
  panel.turnId = 'running-turn'
  panel.busy = true
  assert.equal(panel.canStartNewSession, false)
  await panel.startNewSession()
  assert.equal(panel.threadId, 'thread')
  assert.equal(openThreadCalls.length, 0)

  panel.busy = false
  panel.turnId = ''
  assert.equal(panel.canStartNewSession, true)
  const pending = panel.startNewSession()
  assert.equal(panel.canStartNewSession, false)
  await panel.startNewSession()
  finishOpening('new-thread')
  await pending

  assert.deepEqual(openThreadCalls, ['/project'])
  assert.equal(panel.threadId, 'new-thread')
  assert.equal(panel.config.store.codexAgent.threads[panel.cwd], 'new-thread')
  assert.deepEqual(requests, [['thread/unsubscribe', { threadId: 'thread' }]])
  assert.deepEqual(panel.entries, [])
  assert.equal(panel.prompt, 'unsent draft')
  assert.equal(sent.length, 0)
  assert.equal(panel.canStartNewSession, true)
})

test('pre-dispatch attachment failure rolls back goalStatus without writing placeholder prompt, and active routed model governs support', async t => {
  const { panel, sent } = await setup(t)
  panel.models = [
    { model: 'vision-model', inputModalities: ['text', 'image'] },
    { model: 'text-only-model', inputModalities: ['text'] },
  ]
  panel.config.store.codexAgent.model = 'vision-model'
  panel.goalStatus = 'active'
  panel.taskRoute = {
    taskId: 'r2', threadId: 'thread', state: 'submitted',
    classification: { complexity: 'simple' }, classifierTokens: 5, classifierMs: 5,
    target: { profileId: '', model: 'text-only-model', reasoningEffort: 'high' }, requestedEffort: 'high', pinned: false,
  }
  assert.equal(panel.attachmentSupported({ id: 'img', name: 'a.png', mime: 'image/png' }), false)
  panel.goalStatus = ''
  panel.taskRoute = undefined
  const file = { id: 'sel', mime: 'text/plain', name: 'note.txt' }
  panel.attachmentItems = [file]
  panel.selectModelAttachment(file.id, true)
  panel.attachments = { modelAttachments: async () => [{ kind: 'text', name: 'note.txt', text: 'body' }] }
  panel.codex.startTurn = async (_id, _text, _cwd, execution) => {
    panel.config.store.codexAgent.model = 'changed-before-dispatch'
    execution.checkRoutedDispatch()
    return 'turn-unreachable'
  }
  panel.prompt = ''
  await panel.send()
  assert.equal(sent.length, 0)
  assert.equal(panel.goalStatus, '')
  assert.equal(panel.prompt, '')
})

test('stopping classification drops late results and preserves the edited draft', async t => {
  const { panel, sent, goals } = await setup(t)
  const policy = defaultTaskRouting()
  policy.enabled = true
  panel.config.store.codexAgent.taskRouting = policy
  let report, finish
  const classified = new Promise(resolve => { finish = resolve })
  panel.agents.routingRevision = () => 'original'
  panel.agents.classifyTaskInput = (_, __, signal) => { report = signal; return classified }
  panel.prompt = 'first draft'
  const send = panel.send()
  await flush()
  assert.equal(panel.routingTaskActive, true)
  panel.prompt = 'edited draft'
  await panel.stop()
  finish('{"complexity":"hard"}')
  await send
  assert.equal(report.aborted, true)
  assert.equal(panel.routingTaskActive, false)
  assert.equal(panel.prompt, 'edited draft')
  assert.deepEqual(sent, [])
  assert.deepEqual(goals, [])
})

test('routed Codex execution freezes its chosen model and discards a stale admission', async t => {
  const { panel, sent } = await setup(t)
  const policy = defaultTaskRouting()
  policy.enabled = true
  Object.assign(panel.config.store.codexAgent, { model: 'manual-model', taskRouting: policy })
  let revision = 'original'
  const receipts = []
  panel.agents.routingRevision = () => revision
  panel.agents.classifyTaskInput = async () => '{"complexity":"medium"}'
  panel.agents.resolveRoutingTarget = target => target
  panel.agents.checkRouteConnection = () => {}
  panel.agents.saveTaskRoute = async record => { receipts.push(record.state) }
  panel.agents.lockTaskRoute = async () => async () => {}
  panel.codex.listModels = async () => [{ model: 'gpt-6.1-terra', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }]
  openRoutingDebug(t, panel)
  panel.prompt = 'route me once'
  const send = panel.codex.startTurn
  panel.codex.startTurn = async (...args) => {
    assert.equal(args[3].model, 'gpt-6.1-terra')
    assert.equal(args[3].reasoningEffort, 'high')
    revision = 'changed settings'
    args[3].checkRoutedDispatch()
    return send(...args)
  }
  await panel.send()
  assert.deepEqual(receipts, ['dispatch_pending', 'cancelled_before_dispatch'])
  assert.equal(panel.prompt, 'route me once')
  assert.equal(panel.settings.model, 'manual-model')
  assert.deepEqual(sent, [])
  assert.equal(panel.routingDebug.status, '发送失败')
  assert.match(panel.routingDebug.error, /任务分配设置或会话已变化/)
})

test('unset execution tiers follow the current native connection and keep configured tiers', async t => {
  for (const [profileId, complexity, model, reasoningEffort, override] of [
    ['', 'simple', 'gpt-6-luna', 'high'],
    ['', 'medium', 'gpt-6.1-terra', 'high'],
    ['', 'hard', 'gpt-6.2-sol', 'high'],
    ['claude-code', 'simple', 'haiku', ''],
    ['claude-code', 'medium', 'sonnet', 'high'],
    ['claude-code', 'hard', 'opus', 'high'],
    ['claude-code', 'hard', 'custom-opus', 'low', true],
  ]) {
    await t.test(`${profileId || 'codex'} ${complexity} ${model}`, async t => {
      const { panel, sent } = await setup(t, !!profileId)
      const policy = defaultTaskRouting()
      policy.enabled = true
      Object.assign(panel.config.store.codexAgent, { taskRouting: policy, model: 'manual-codex', claudeModel: 'manual-claude' })
      if (profileId) {
        panel.profileId = profileId
        Object.assign(panel.codex.profile, { id: profileId, runtime: 'claude-code' })
      }
      if (override) policy.tiers[complexity] = { profileId, model, reasoningEffort }
      panel.agents.routingRevision = () => 'current'
      panel.agents.classifyTaskInput = async () => JSON.stringify({ complexity })
      panel.agents.resolveRoutingTarget = target => target
      panel.agents.checkRouteConnection = () => {}
      panel.agents.saveTaskRoute = async () => {}
      panel.agents.lockTaskRoute = async () => async () => {}
      panel.codex.listModels = async () => [{ model, supportedReasoningEfforts: [{ reasoningEffort }] }]
      panel.prompt = 'Use the active connection'
      await panel.send()
      assert.equal(panel.profileId, profileId)
      assert.equal(sent.length, 1)
      assert.deepEqual(sent[0][3].routedModel, { profileId, model, reasoningEffort })
      assert.equal(panel.settings.model, profileId ? 'manual-claude' : 'manual-codex')
    })
  }
})

test('routing debug shows outgoing text, streaming replies and the final grade across a format retry', async t => {
  const { panel, sent } = await setup(t)
  panel.config.store.codexAgent.taskRouting = { ...defaultTaskRouting(), enabled: true }
  panel.agents.routingRevision = () => 'current'
  panel.agents.resolveRoutingTarget = target => target
  panel.agents.checkRouteConnection = () => {}
  panel.agents.lockTaskRoute = async () => async () => {}
  panel.agents.saveTaskRoute = async () => {}
  panel.codex.listModels = async () => [{ model: 'gpt-6.1-terra', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }]
  panel.config.store.codexAgent.model = 'manual-model'
  const requests = []
  panel.agents.classifyTaskInput = (_, prompt, __, ___, onText) => new Promise(resolve => { requests.push({ prompt, onText, resolve }) })
  openRoutingDebug(t, panel)
  panel.prompt = 'inspect a fixture'
  const sending = panel.send()
  await flush()
  const debug = panel.routingDebug
  assert.equal(debug.input, 'inspect a fixture')
  assert.equal(debug.status, '正在判定任务难度…')
  assert.equal(requests.length, 1)
  assert.equal(debug.attempts[0].prompt, requests[0].prompt)
  requests[0].onText('malformed')
  assert.equal(debug.attempts[0].response, 'malformed')
  requests[0].resolve('malformed')
  await flush()
  assert.equal(debug.attempts[0].status, '判定回复格式无效')
  assert.equal(requests.length, 2)
  assert.match(debug.attempts[1].prompt, /^The previous reply did not match/)
  requests[1].onText('{"complexity":')
  assert.equal(debug.attempts[1].response, '{"complexity":')
  requests[1].resolve('{"complexity":"medium","reason":"local checks"}')
  await sending
  assert.equal(debug.attempts[1].complexity, 'medium')
  assert.equal(debug.attempts[1].reason, 'local checks')
  assert.equal(debug.source.model, 'manual-model')
  assert.equal(debug.target.model, 'gpt-6.1-terra')
  assert.equal(debug.status, '回合已提交')
  assert.equal(sent.length, 1)
})

test('routing debug shows ordinary input and gives the reason when classification is skipped', async t => {
  const { panel, sent } = await setup(t, true)
  panel.agents.classifyTaskInput = async () => assert.fail('classification must stay off')
  openRoutingDebug(t, panel)
  panel.prompt = 'use my current model'
  const start = panel.codex.startTurn
  panel.codex.startTurn = async (...args) => {
    assert.equal(panel.routingDebug.status, '正在提交回合…')
    assert.equal(panel.routingDebug.input, args[1])
    assert.equal(panel.routingDebug.target.model, args[3].model)
    return start(...args)
  }
  await panel.send()
  assert.equal(panel.routingDebug.decision, '自动选模已关闭，跳过难度判定')
  assert.equal(panel.routingDebug.status, '回合已提交')
  assert.deepEqual(panel.routingDebug.attempts, [])

  panel.config.store.codexAgent.taskRouting = { ...defaultTaskRouting(), enabled: true }
  const steered = []
  panel.codex.steer = async (...args) => { steered.push(args) }
  panel.prompt = 'check the output too'
  await panel.send()
  assert.deepEqual(steered, [['thread', 'turn-1', 'check the output too']])
  assert.equal(panel.routingDebug.input, 'check the output too')
  assert.equal(panel.routingDebug.decision, '追加指令，沿用当前回合的模型')
  assert.equal(panel.routingDebug.target, undefined)
  assert.equal(panel.routingDebug.status, '已排队，将在下一次模型请求时处理')
  assert.equal(sent.length, 1)
})

test('routing debug tracks a cross-connection handoff before the single turn submission', async t => {
  const { panel, sent } = await setup(t)
  const target = { profileId: 'deepseek', model: 'routed-model', reasoningEffort: 'high' }
  panel.config.store.codexAgent.taskRouting = { ...defaultTaskRouting(), enabled: true, tiers: { hard: target } }
  panel.agents.routingRevision = () => 'current'
  panel.agents.classifyTaskInput = async () => '{"complexity":"hard"}'
  panel.agents.resolveRoutingTarget = selected => selected
  panel.agents.checkRouteConnection = () => {}
  panel.agents.lockTaskRoute = async () => async () => {}
  panel.agents.saveTaskRoute = async () => {}
  const handoff = []
  panel.agents.saveTaskRouteHandoff = async (...args) => { handoff.push(args) }
  panel.selectConnection = async (id, reload, check) => {
    assert.equal(panel.routingDebug.status, '正在切换执行连接…')
    assert.deepEqual(panel.routingDebug.target, target)
    check()
    panel.profileId = id
    panel.threadId = 'routed-thread'
  }
  openRoutingDebug(t, panel)
  panel.prompt = 'route to another connection'
  await panel.send()
  assert.equal(panel.routingDebug.source.profileId, '')
  assert.equal(panel.routingDebug.connectionSwitched, true)
  assert.deepEqual(panel.routingDebug.target, target)
  assert.equal(panel.routingDebug.status, '回合已提交')
  assert.deepEqual(handoff, [['thread', 'routed-thread', 'deepseek']])
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 'routed-thread')
  assert.deepEqual(sent[0][3].routedModel, target)
})

test('closing routing debug clears the payload and ignores late replies without stopping the task', async t => {
  const { panel, sent } = await setup(t)
  panel.config.store.codexAgent.taskRouting = { ...defaultTaskRouting(), enabled: true }
  panel.agents.routingRevision = () => 'current'
  panel.agents.resolveRoutingTarget = target => target
  panel.agents.checkRouteConnection = () => {}
  panel.agents.lockTaskRoute = async () => async () => {}
  panel.agents.saveTaskRoute = async () => {}
  panel.codex.listModels = async () => [{ model: 'gpt-6-luna', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }]
  let callback, finish
  panel.agents.classifyTaskInput = (_, __, ___, ____, onText) => new Promise(resolve => { callback = onText; finish = resolve })
  assert.equal(panel.routingDebugOpen, false)
  openRoutingDebug(t, panel)
  panel.prompt = 'send while debug is open'
  const sending = panel.send()
  await flush()
  const debug = panel.routingDebug
  panel.closeRoutingDebug()
  callback('{"complexity":"simple"}')
  finish('{"complexity":"simple"}')
  await sending
  assert.equal(panel.routingDebug, undefined)
  assert.equal(debug.input, '')
  assert.deepEqual(debug.attempts, [])
  assert.equal(sent.length, 1)
})

test('routing debug is unavailable when the development build flag is absent', async t => {
  const { panel, sent } = await setup(t, true)
  panel.toggleRoutingDebug()
  assert.equal(panel.routingDebugOpen, false)
  panel.prompt = 'send without debug'
  await panel.send()
  assert.equal(panel.routingDebug, undefined)
  assert.equal(sent.length, 1)
})

async function setup (t, api = false) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby-memory-panel-'))
  t.after(async () => { await library.store.writes; await fs.promises.rm(root, { force: true, recursive: true }) })
  const library = new TaskMemory(new TaskMemoryStore(root))
  const memory = { enabled: true, library, activeLibrary: library }
  const sent = [], tools = [], replies = [], goals = []
  let goalStatus = 'active'
  const profile = { id: 'deepseek', name: 'DeepSeek', model: 'fixture-model', threads: {} }
  const backend = { ...(api ? { profile } : {}), client: { respond: (...args) => replies.push(args) },
    setGoal: async (...args) => goals.push(args), startTurn: async (...args) => { sent.push(args); return 'turn-1' },
    getGoal: async () => ({ status: goalStatus }),
  }
  const agents = { memory, defaultProfileId: api ? profile.id : '', create: () => backend }
  const panel = new CodexPanelComponent({ store: { codexAgent: { apiProfiles: [profile], goalTokenBudget: 0 } } }, backend,
    { run: fn => fn() }, {}, { releaseOwner: () => {}, call: async (name, args, context) => {
      tools.push({ name, args, context })
      if (name === 'attach_process') return { attached: true }
      return ['send_input', 'send_keys'].includes(name) ? { sent: true, submitted: true } : { title: 'project shell', server: localServer, text: 'build output' }
    } }, agents)
  Object.assign(panel, { loading: false, threadId: 'thread', cwd: '/project', connected: true })
  panel.ensureSource = async () => {}
  panel.readOutput = () => ({ message: 'current terminal data', cursor: 0, length: 0 })
  const tool = async (name, args) => {
    const before = replies.length
    panel.handleEvent({ id: tools.length + 1, method: 'item/tool/call', params: { threadId: panel.threadId, namespace: 'tabby_tabs', tool: name, arguments: args } })
    const deadline = Date.now() + 2000
    while (replies.length === before && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 1))
    assert.equal(replies.length, before + 1, `${name} must respond`)
  }
  const finish = async () => {
    goalStatus = 'complete'
    const pending = []
    const originalFinish = library.finish.bind(library)
    library.finish = (...args) => { const promise = originalFinish(...args); pending.push(promise); return promise }
    panel.handleEvent({ method: 'turn/completed', params: { threadId: panel.threadId, turn: { id: 'turn-1', status: 'completed' } } })
    await flush()
    await Promise.allSettled(pending)
    library.finish = originalFinish
    await flush()
  }
  return { panel, library, memory, sent, tools, replies, goals, tool, finish }
}

for (const api of [false, true]) {
  test(`${api ? 'API' : 'Codex'} panel records an explicit task and executes its alias`, async t => {
    const f = await setup(t, api)
    f.panel.prompt = '/remember 构建前端项目并核对结果'
    await f.panel.send()
    assert.equal(f.sent.length, 1)
    assert.equal(f.sent[0][1], '构建前端项目并核对结果')
    assert.match(f.sent[0][4], /current terminal data/)
    await f.tool('read_tab', { tabId: 'ephemeral' })
    await f.tool('send_input', { tabId: 'ephemeral', text: 'pnpm build', submit: true, purpose: '构建前端项目' })
    await f.tool('read_tab', { tabId: 'ephemeral' })
    await f.tool('workflow_checkpoint', { action: 'confirm_step', tabId: 'ephemeral', step: 1, criteria: '构建成功且产物存在', evidence: '本次构建退出成功，产物检查通过' })
    f.panel.entries.push({ kind: 'agent', text: '已核对构建产物' })
    await f.finish()
    const document = await f.library.store.read()
    assert.equal(document.workflows.length, 1)
    assert.ok(f.panel.pendingWorkflow)
    f.panel.workflowAlias = 'task1'
    await f.panel.saveWorkflowAlias()
    f.panel.threadId = 'next-thread'
    f.panel.prompt = '/task1'
    await f.panel.send()
    assert.equal(f.sent.length, 2)
    assert.equal(f.sent[1][1], '/task1')
    assert.match(f.sent[1][4], /pnpm build/)
    assert.match(f.sent[1][4], /current terminal data/)
    assert.doesNotMatch(f.sent[1][4], /ephemeral/)
    assert.equal(f.tools.length, 3, 'matching a workflow must never execute or replay a tool')
    assert.match(f.panel.memoryNotice, /参考流程/)
    assert.equal(f.goals[1][1], '/task1')
  })
}

test('ordinary requests and global disable send ordinary prompts and do not record partial workflows', async t => {
  const f = await setup(t)
  await f.library.addPreference('使用 pnpm', '')
  f.panel.prompt = 'build frontend'
  await f.panel.send()
  assert.match(f.sent[0][4], /pnpm/)
  assert.equal(f.library.token('thread'), undefined)
  f.panel.busy = false
  f.memory.enabled = false
  f.panel.prompt = 'another task'
  await f.panel.send()
  assert.equal(f.sent[1][4], 'current terminal data')
})

const terminalActions = [
  ['send_input', { tabId: 'shell', text: 'echo ordinary', submit: true }],
  ['send_input', { tabId: 'shell', mode: 'stdin', text: 'answer', submit: true }],
  ['send_keys', { tabId: 'shell', key: 'Enter' }],
  ['attach_process', { tabId: 'shell', expectedProcess: 'codex', purpose: 'supervise' }],
]

for (const api of [false, true]) for (const enabled of [false, true]) {
  test(`${api ? 'API' : 'Codex'} ordinary terminal tools reach the adapter with workflows ${enabled ? 'idle' : 'disabled'}`, async t => {
    const f = await setup(t, api)
    f.memory.enabled = enabled
    f.panel.prompt = 'run an ordinary terminal task'
    await f.panel.send()
    await f.tool('workflow_status', {})
    assert.equal(JSON.parse(f.replies.at(-1)[1].contentItems[0].text).state, enabled ? 'idle' : 'disabled')
    assert.equal(f.library.token('thread'), undefined)
    const journalBefore = await f.library.store.loadRun('thread')
    f.library.runtime = () => assert.fail('ordinary tools must not read workflow runtime')
    f.panel.codex.getGoal = async () => assert.fail('ordinary tools must not enter the workflow helper budget check')
    for (const [name, args] of terminalActions) {
      await f.tool(name, args)
      assert.equal(f.replies.at(-1)[1].success, true, f.replies.at(-1)[1].contentItems[0].text)
      assert.equal(f.tools.at(-1).name, name)
      assert.deepEqual(f.tools.at(-1).args, args)
      assert.equal(f.tools.at(-1).context.owner, 'thread')
      assert.equal(f.tools.at(-1).context.readOnly, false)
    }
    assert.equal(f.tools.length, terminalActions.length)
    assert.equal((await f.library.store.read()).workflows.length, 0)
    assert.deepEqual(await f.library.store.loadRun('thread'), journalBefore)
  })
}

for (const [name, args] of terminalActions) {
  test(`active workflow ${name}${args.mode ? ' stdin' : ''} retains helper budget enforcement`, async t => {
    for (const helperTokens of [0, 5]) for (const used of [9, 10]) await t.test(`helper=${helperTokens}, used=${used}/10`, async t => {
      const f = await setup(t)
      f.panel.prompt = '/remember supervise a terminal task'
      await f.panel.send()
      const token = f.library.token('thread')
      assert.ok(token)
      if (name === 'send_keys' || args.mode === 'stdin') {
        await f.tool('send_input', { tabId: 'shell', text: 'interactive-command', submit: true })
        assert.equal(f.replies.at(-1)[1].success, true)
      }
      await f.tool('read_tab', { tabId: 'shell' })
      f.library.addHelperTokens('thread', token, helperTokens)
      let goalReads = 0
      f.panel.codex.getGoal = async () => { goalReads++; return { tokenBudget: 10, usedTokens: used } }
      const before = f.tools.length
      await f.tool(name, args)
      const blocked = helperTokens > 0 && used >= 10
      assert.equal(f.replies.at(-1)[1].success, !blocked, f.replies.at(-1)[1].contentItems[0].text)
      assert.equal(f.tools.length, before + (blocked ? 0 : 1))
      assert.equal(goalReads, helperTokens > 0 ? 1 : 0)
      if (blocked) assert.match(f.replies.at(-1)[1].contentItems[0].text, /token 预算/)
      assert.equal(f.library.runtime('thread', token, 'shell').uncertain, undefined)
    })
  })
}

test('a cancelled tool waiting for the helper budget cannot act on a replacement workflow', async t => {
  const f = await setup(t)
  f.panel.prompt = '/remember original task'
  await f.panel.send()
  const token = f.library.token('thread')
  f.library.addHelperTokens('thread', token, 5)
  let release, entered
  const waiting = new Promise(resolve => { entered = resolve })
  f.panel.codex.getGoal = () => { entered(); return new Promise(resolve => { release = resolve }) }
  const pending = f.tool('send_input', { tabId: 'shell', text: 'must not send', submit: true })
  await waiting
  f.panel.cancelWorkflowOperations()
  await f.library.prepare('thread', 'replacement task', '/project', true)
  const replacement = f.library.token('thread')
  assert.notEqual(replacement, token)
  assert.throws(() => f.library.runtime('thread', token, 'shell'), /当前没有可续接的流程/)
  release({ tokenBudget: 10, tokensUsed: 9 })
  await pending
  assert.equal(f.replies.at(-1)[1].success, false)
  assert.equal(f.tools.length, 0)
  const state = f.library.runtime('thread', replacement, 'shell')
  assert.equal(state.pending, undefined)
  assert.equal(state.uncertain, undefined)
})

test('an unreadable memory store does not fail or duplicate a live task', async t => {
  const f = await setup(t)
  f.library.store.read = async () => { throw new Error('corrupt memory') }
  f.panel.prompt = 'build frontend'
  await f.panel.send()
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0][4], 'current terminal data')
  assert.match(f.panel.memoryNotice, /读取流程库失败/)
  assert.equal(f.panel.busy, true)
})

test('successful reconnect clears a failed connection switch and preserves the draft', async t => {
  const { panel } = await setup(t)
  panel.connectionError = '连接失败：请先在 AI Tools 设置中填写模型 ID'
  panel.connected = false
  panel.prompt = 'unsent user request'
  panel.config.store.codexAgent.threads = {}
  panel.config.save = async () => {}
  panel.codex.connect = async () => {}
  panel.codex.openThread = async () => 'replacement'
  panel.loadHistory = async () => {}
  assert.equal(await panel.reconnect(), true)
  assert.equal(panel.connected, true)
  assert.equal(panel.threadId, 'replacement')
  assert.equal(panel.connectionError, '')
  assert.equal(panel.prompt, 'unsent user request')
})

test('native authentication detection distinguishes structured 401/expired tokens from permissions and limits', () => {
  for (const error of [new Error('401 Unauthorized'), { code: 'authentication_required' }, { message: 'refresh_token_reused' },
    { message: 'OAuth token has expired' }, { codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } }]) {
    assert.equal(isNativeAuthenticationError(error), true)
  }
  for (const error of [new Error('403 Forbidden'), new Error('429 Too Many Requests'), new Error('model not found'), new Error('no rollout found for thread id old')]) {
    assert.equal(isNativeAuthenticationError(error), false)
  }
})

for (const claude of [false, true]) {
  test(`${claude ? 'Claude Code' : 'Codex'} auth failure opens one warning and explicit recovery preserves the draft without replay`, async t => {
    const f = await setup(t), { panel } = f
    if (claude) { panel.codex.profile = { id: 'claude-code', runtime: 'claude-code', threads: {} }; panel.profileId = 'claude-code' }
    panel.codex.sessionSpace = { engine: claude ? 'claude-code' : 'codex', key: 'private', native: '/fixture/private' }
    let shown = 0, restored = 0
    const dialog = { open: false, showModal () { this.open = true; shown++ }, close () { this.open = false } }
    panel.authWarningDialog = { nativeElement: dialog }
    panel.codex.refreshAuthentication = async () => { restored++; assert.equal(panel.loading, true) }
    panel.codex.connect = async () => {}
    panel.codex.openThread = async () => 'thread'
    panel.config.store.codexAgent.threads = { '/project': 'thread' }
    panel.config.save = async () => {}
    panel.loadHistory = async () => { panel.busy = false }
    panel.prompt = 'keep this unsent draft'
    panel.handleEvent({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'failed', status: 'failed', error: { message: '401 Unauthorized' } } } })
    assert.equal(dialog.open, true)
    assert.equal(panel.canRecoverNativeAuth, true)
    panel.showSendError({ message: 'OAuth token has expired' }, '执行错误')
    assert.equal(shown, 1, 'repeated errors must not open overlapping warnings')
    panel.dismissAuthWarning()
    assert.equal(dialog.open, false)
    assert.equal(panel.authWarning, true, 'the persistent recovery entry remains after dismissing')
    panel.showAuthWarningDialog()
    await panel.recoverAuthentication()
    assert.equal(restored, 1)
    assert.equal(panel.authWarning, false)
    assert.equal(dialog.open, false)
    assert.equal(panel.connected, true)
    assert.equal(panel.prompt, 'keep this unsent draft')
    assert.equal(panel.threadId, 'thread')
    assert.deepEqual(f.sent, [])
    assert.deepEqual(f.tools, [])
  })
}

test('failed authentication recovery keeps the warning and draft, with no automatic inference', async t => {
  const f = await setup(t), { panel } = f
  panel.codex.sessionSpace = { engine: 'codex', key: 'private', native: '/fixture/private' }
  panel.codex.refreshAuthentication = async () => { throw new Error('No reusable local login cache') }
  panel.prompt = 'keep me'
  panel.showSendError({ message: '401 Unauthorized' }, '执行错误')
  await panel.recoverAuthentication()
  assert.equal(panel.authWarning, true)
  assert.equal(panel.authRecoveryError, 'No reusable local login cache')
  assert.equal(panel.authRecovering, false)
  assert.equal(panel.prompt, 'keep me')
  assert.deepEqual(f.sent, [])
})

test('a warning after a rolled-back provider switch repairs the failed native provider', async t => {
  const f = await setup(t, true), { panel } = f
  let copied = 0, closed = 0, selected
  const target = { sessionSpace: { engine: 'codex', key: 'private', native: '/fixture/private' },
    client: { close: async () => { closed++ } }, refreshAuthentication: async () => { copied++ } }
  panel.warnAuthentication({ message: '401 Unauthorized' }, target, '')
  assert.equal(panel.apiMode, true, 'the previous provider remains selected after rollback')
  assert.equal(panel.authAgentLabel, 'Codex')
  assert.equal(panel.canRecoverNativeAuth, true)
  panel.selectConnection = async (id, reload) => { selected = [id, reload]; panel.codex = target; panel.profileId = id; panel.connected = true }
  panel.prompt = 'preserve draft across the switch'
  await panel.recoverAuthentication()
  assert.equal(copied, 1)
  assert.equal(closed, 1)
  assert.deepEqual(selected, ['', true])
  assert.equal(panel.prompt, 'preserve draft across the switch')
  assert.equal(panel.authWarning, false)
  assert.deepEqual(f.sent, [])
})

test('private Codex repairs a terminal 401 once, preserves the draft, and offers browser login and logout', async t => {
  const f = await setup(t), { panel } = f
  const backend = panel.codex
  backend.sessionSpace = { engine: 'codex', key: 'private', native: '/fixture/private' }
  const attempts = [], opened = []
  backend.refreshAuthentication = async (_, automatic) => { attempts.push(automatic); throw new Error('System login unavailable') }
  backend.signIn = async (_, open, signal) => {
    assert.equal(signal.aborted, false)
    open('https://auth.openai.com/authorize')
  }
  backend.signOut = async () => {}
  panel.platform = { openExternal: url => opened.push(url) }
  panel.reconnect = async () => { panel.connected = panel.codexSignedIn = true; return true }
  panel.prompt = 'keep this draft'
  const error = { message: 'token_revoked' }
  panel.busy = true
  panel.handleEvent({ method: 'error', params: { threadId: 'thread', turnId: 'one', willRetry: true, error } })
  assert.deepEqual(attempts, [])
  for (const id of ['one', 'two']) {
    panel.turnId = id
    panel.handleEvent({ method: 'turn/completed', params: { threadId: 'thread', turn: { id, status: 'failed', error } } })
    await flush()
  }
  assert.deepEqual(attempts, [true])
  assert.equal(panel.authWarning, true)
  assert.equal(panel.codexSignedIn, false)
  await panel.loginToPrivateCodex()
  assert.deepEqual(opened, ['https://auth.openai.com/authorize'])
  assert.equal(panel.codexSignedIn, true)
  assert.equal(panel.authWarning, false)
  await panel.logoutOfPrivateCodex()
  assert.equal(panel.codexSignedIn, false)
  await panel.send()
  assert.equal(panel.authWarning, true)
  assert.equal(panel.threadId, 'thread')
  assert.equal(panel.prompt, 'keep this draft')
  assert.deepEqual(f.sent, [])
})

test('/remember starts execution rather than saving a preference; workflow picker fills an alias', async t => {
  const f = await setup(t)
  f.panel.prompt = '/remember build frontend'
  await f.panel.send()
  assert.equal((await f.library.store.read()).preferences.length, 0)
  assert.equal(f.sent.length, 1)
  assert.ok(f.library.token('thread'))
  f.panel.useWorkflow({ title: '前端构建', objective: '构建前端项目', alias: 'task1' })
  assert.equal(f.panel.prompt, '/task1')
  assert.equal(f.panel.workflowPanelOpen, false)
})

test('sudo aliases include authentication instructions and enable terminal preflight', async t => {
  const f = await setup(t)
  await f.library.store.update(data => data.workflows.push({ id: 'sudo-task', title: 'restart', objective: 'restart app', cwd: '/project', alias: 'restart', instructions: 'sudo systemctl restart app', steps: [], outcome: '', completedAt: 1, successes: 1, uses: 0, enabled: true, edited: true }))
  f.panel.prompt = '/restart'
  await f.panel.send()
  assert.match(f.sent[0][4], /sudo -v.*sudo ls/)
  assert.equal(f.panel.sudoWorkflow, true)
  assert.ok(f.library.token('thread'), 'alias execution has a checkpoint session')
})

for (const api of [false, true]) {
  test(`${api ? 'API' : 'Codex'} panel routes scheduling tools to the scheduler without executing terminal commands`, async t => {
    const f = await setup(t, api)
    const calls = []
    f.panel.agents.scheduler = { call: async (...args) => { calls.push(args); return { result: { id: 'saved-task' } } }, refresh: async () => {} }
    const args = { title: '每天巡检', instructions: '检查服务，按输出决定后续操作', scheduleType: 'daily', time: '09:00', timezone: 'Asia/Shanghai' }
    f.panel.handleEvent({ id: 45, method: 'item/tool/call', params: { threadId: 'thread', namespace: 'tabby_tasks', tool: 'scheduled_task_create', arguments: args } })
    await flush()
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].slice(0, 4), ['scheduled_task_create', args, '/project', api ? 'deepseek' : ''])
    assert.equal(f.tools.length, 0)
    assert.equal(f.replies[0][1].success, true)
    assert.match(f.replies[0][1].contentItems[0].text, /saved-task/)
    await f.panel.runSlashCommand('/schedules')
    assert.equal(f.panel.schedulePanelOpen, true)
    assert.equal(f.sent.length, 0)
  })
}

test('an early complete goal stays pending until workflow steps have actual checkpoints', async t => {
  const f = await setup(t)
  f.panel.prompt = '/remember restart database then application'
  await f.panel.send()
  await f.tool('read_tab', { tabId: 'db' })
  await f.tool('send_input', { tabId: 'db', text: 'restart database', submit: true })
  await f.tool('read_tab', { tabId: 'app' })
  await f.tool('send_input', { tabId: 'app', text: 'restart application', submit: true })
  assert.equal(f.tools.filter(call => call.name === 'send_input').length, 1, 'the dependent action never reaches the terminal tool')
  assert.equal(f.replies.at(-1)[1].success, false)
  await f.finish()
  assert.equal(f.panel.goalStatus, 'active')
  assert.match(f.panel.memoryNotice, /未经实际结果验收/)
  assert.equal((await f.library.store.read()).workflows.length, 0)
})

test('continuing a workflow supplies its checkpoint state again as hidden context', async t => {
  const f = await setup(t)
  f.panel.prompt = '/remember restart database then application'
  await f.panel.send()
  await f.tool('read_tab', { tabId: 'db' })
  await f.tool('send_input', { tabId: 'db', text: 'restart database', submit: true })
  f.panel.busy = false
  await f.panel.continueTask()
  assert.match(f.sent[1][4], /workflow_checkpoint/)
  assert.match(f.sent[1][4], /"pendingStep":\{"number":1,"runtimeTabId":"db"/)
  assert.match(f.sent[1][4], /restart database/)
})

test('resuming after 429 verifies the completed pending step without replaying stash or extraction', async t => {
  const f = await setup(t)
  f.panel.prompt = '/remember prepare repository, extract and check patch, then continue'
  await f.panel.send()
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('send_input', { tabId: 'repo', text: 'git stash', submit: true })
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('workflow_checkpoint', { action: 'confirm_step', tabId: 'repo', step: 1, criteria: 'repository changes saved', evidence: 'stash saved and Git state checked' })
  await f.tool('send_input', { tabId: 'repo', text: 'tar -xf update.tar && git apply --check fix.patch', submit: true })
  f.panel.handleEvent({ method: 'error', params: { threadId: 'thread', turnId: 'turn-1', error: { message: '429 Too Many Requests' }, willRetry: true } })
  assert.ok(f.panel.retryState)
  f.panel.handleEvent({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn-1', status: 'interrupted' } } })
  await f.panel.continueTask()
  assert.match(f.sent[1][4], /"confirmedSteps":\[1\]/)
  assert.match(f.sent[1][4], /"pendingStep":\{"number":2,"runtimeTabId":"repo"/)
  assert.match(f.sent[1][4], /Git 状态/)
  assert.match(f.sent[1][4], /不得因缺少验收而重放已发送命令/)
  assert.equal(f.tools.filter(call => call.name === 'send_input').length, 2, 'resumption only starts a model turn')
  await f.tool('send_input', { tabId: 'repo', text: 'next operation', submit: true })
  assert.equal(f.replies.at(-1)[1].success, false, 'pending step still blocks further commands')
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('workflow_checkpoint', { action: 'confirm_step', tabId: 'repo', step: 2, criteria: 'extraction and patch check succeeded', evidence: 'fresh terminal result, extracted artifacts and current Git state checked' })
  assert.equal(f.replies.at(-1)[1].success, true)
  await f.tool('send_input', { tabId: 'repo', text: 'next operation', submit: true })
  assert.equal(f.replies.at(-1)[1].success, true)
  assert.deepEqual(f.tools.filter(call => call.name === 'send_input').map(call => call.args.text), ['git stash', 'tar -xf update.tar && git apply --check fix.patch', 'next operation'])
})


for (const api of [false, true]) {
  test(`${api ? 'API' : 'Codex'} alias follow-up saves pm1 through workflow tools without terminal replay`, async t => {
    const f = await setup(t, api)
    f.panel.prompt = '/remember upload, extract and apply verified patch'
    await f.panel.send()
    await f.tool('read_tab', { tabId: 'repo' })
    for (const [i, text] of ['upload', 'extract', 'git apply --check', 'git apply'].entries()) {
      await f.tool('send_input', { tabId: 'repo', text, submit: true })
      await f.tool('read_tab', { tabId: 'repo' })
      await f.tool('workflow_checkpoint', { action: 'confirm_step', tabId: 'repo', step: i + 1, criteria: 'verified result', evidence: 'fresh output and artifact checks passed' })
    }
    await f.finish()
    const recordedTools = f.tools.length
    f.panel.prompt = '设置别名为 pm1'
    await f.panel.send()
    await f.tool('workflow_status', {})
    const state = JSON.parse(f.replies.at(-1)[1].contentItems[0].text)
    assert.equal(state.state, 'archived')
    assert.equal(state.workflow.objective, 'upload, extract and apply verified patch')
    assert.equal(state.canSetAlias, true)
    await f.tool('workflow_set_alias', { workflowId: state.workflow.id, alias: 'pm1' })
    const saved = JSON.parse(f.replies.at(-1)[1].contentItems[0].text)
    assert.equal(saved.saved, true)
    assert.equal(saved.workflow.alias, 'pm1')
    assert.equal(f.panel.pendingWorkflow, undefined)
    assert.match(f.panel.memoryNotice, /已保存.*pm1/)
    assert.equal(f.tools.length, recordedTools)
    assert.equal((await f.library.prepare('next-thread', '/pm1', '/project')).workflow.id, state.workflow.id)
  })
}

test('workflow tools explain unrecorded/disabled state and enforce read-only aliases', async t => {
  const f = await setup(t)
  await f.tool('workflow_status', {})
  assert.match(f.replies.at(-1)[1].contentItems[0].text, /普通任务不能事后/)
  await f.tool('workflow_set_alias', { alias: 'pm1' })
  assert.equal(f.replies.at(-1)[1].success, false)
  f.memory.enabled = false
  await f.tool('workflow_status', {})
  assert.equal(JSON.parse(f.replies.at(-1)[1].contentItems[0].text).state, 'disabled')
  f.memory.enabled = true
  f.panel.settings.sandbox = 'read-only'
  await f.tool('workflow_set_alias', { alias: 'pm1' })
  assert.equal(f.replies.at(-1)[1].success, false)
  assert.match(f.replies.at(-1)[1].contentItems[0].text, /只读/)
  assert.equal(f.tools.length, 0)
})

test('recording rejection is visible after task completion and remains queryable', async t => {
  const f = await setup(t)
  f.panel.prompt = '/remember build frontend'
  await f.panel.send()
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('send_input', { tabId: 'repo', text: 'API_KEY=private-value deploy', submit: true })
  await f.tool('send_input', { tabId: 'repo', text: 'build', submit: true })
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('workflow_checkpoint', { action: 'confirm_step', tabId: 'repo', step: 1, criteria: 'verified', evidence: 'fresh output checked' })
  const result = JSON.parse(f.replies.at(-1)[1].contentItems[0].text)
  assert.equal(result.confirmed, true)
  assert.equal(result.archiveEligible, false)
  await f.finish()
  assert.equal(f.panel.goalStatus, 'complete')
  assert.match(f.panel.memoryNotice, /敏感命令/)
  assert.equal(f.panel.pendingWorkflow, undefined)
  await f.tool('workflow_status', {})
  assert.equal(JSON.parse(f.replies.at(-1)[1].contentItems[0].text).state, 'unavailable')
})

test('a long installation command completes recording and offers its intact workflow for an alias', async t => {
  const f = await setup(t)
  f.panel.prompt = '/remember install frontend'
  await f.panel.send()
  const command = 'install-app ' + 'x'.repeat(3000)
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('send_input', { tabId: 'repo', text: command, submit: true })
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('workflow_checkpoint', { action: 'confirm_step', tabId: 'repo', step: 1, criteria: 'verified', evidence: 'fresh output checked' })
  assert.equal(JSON.parse(f.replies.at(-1)[1].contentItems[0].text).archiveEligible, true)
  await f.finish()
  assert.equal(f.panel.goalStatus, 'complete')
  assert.equal(f.panel.pendingWorkflow.steps[0].command, command)
  await f.tool('workflow_status', {})
  assert.equal(JSON.parse(f.replies.at(-1)[1].contentItems[0].text).state, 'archived')
})

test('an archive write failure is visible and alias tool retries the verified recording', async t => {
  const f = await setup(t)
  f.panel.prompt = '/remember build frontend'
  await f.panel.send()
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('send_input', { tabId: 'repo', text: 'build', submit: true })
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('workflow_checkpoint', { action: 'confirm_step', tabId: 'repo', step: 1, criteria: 'verified', evidence: 'fresh output checked' })
  const update = f.library.store.update.bind(f.library.store)
  f.library.store.update = () => Promise.reject(new Error('disk unavailable'))
  await f.finish()
  assert.match(f.panel.memoryNotice, /disk unavailable.*workflow_set_alias/)
  f.library.store.update = update
  f.panel.prompt = '设置别名为 pm1'
  await f.panel.send()
  await f.tool('workflow_set_alias', { alias: 'pm1' })
  assert.equal(f.replies.at(-1)[1].success, true)
  assert.equal((await f.library.store.read()).workflows[0].alias, 'pm1')
  assert.equal(f.tools.filter(call => call.name === 'send_input').length, 1)
})


test('a follow-up waits for the completed recording to finish archiving before starting its goal', async t => {
  const f = await setup(t)
  f.panel.prompt = '/remember build frontend'
  await f.panel.send()
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('send_input', { tabId: 'repo', text: 'build', submit: true })
  await f.tool('read_tab', { tabId: 'repo' })
  await f.tool('workflow_checkpoint', { action: 'confirm_step', tabId: 'repo', step: 1, criteria: 'verified', evidence: 'fresh output checked' })
  const update = f.library.store.update.bind(f.library.store)
  let release, started
  const writing = new Promise(resolve => { started = resolve })
  const gate = new Promise(resolve => { release = resolve })
  f.library.store.update = (...args) => { started(); return gate.then(() => update(...args)) }
  const finishing = f.finish()
  await writing
  assert.equal((await f.library.workflowStatus('thread', '/project')).state, 'archiving')
  f.panel.prompt = '设置别名为 pm1'
  const sending = f.panel.send()
  await flush()
  assert.equal(f.sent.length, 1, 'the next goal waits for the archive write')
  release()
  await Promise.all([finishing, sending])
  assert.equal(f.sent.length, 2)
  const status = await f.library.workflowStatus('thread', '/project')
  assert.equal(status.state, 'archived')
  await f.tool('workflow_set_alias', { alias: 'pm1', workflowId: status.workflow.id })
  assert.equal(f.replies.at(-1)[1].success, true)
  assert.equal((await f.library.store.read()).workflows[0].successes, 1)
})

test('installation recovery retains the conversation and draft without sending or continuing the goal', async t => {
  const { panel, sent, goals } = await setup(t)
  panel.prompt = 'Unsent draft'
  panel.entries = [{ id: 'history', kind: 'user', text: 'Previously submitted request' }]
  const thread = panel.threadId
  panel.connected = false
  panel.onRecovered()
  assert.equal(panel.connected, true)
  assert.equal(panel.threadId, thread)
  assert.equal(panel.prompt, 'Unsent draft')
  assert.equal(panel.entries[0].id, 'history')
  assert.match(panel.status, /未重发任务/)
  assert.deepEqual(sent, [])
  assert.deepEqual(goals, [])
})


test('Claude private warning generates the failed target login command and checks it without copying or replay', async t => {
  const { panel, sent, tools } = await setup(t, true)
  let checked = 0, selected = 0, copied
  const command = "env CLAUDE_CONFIG_DIR='/private Claude' '/new/claude' 'auth' 'login'"
  const target = { profile: { runtime: 'claude-code' }, sessionSpace: { native: '/private Claude' },
    authenticationCommand: async settings => { assert.ok(settings); return command },
    refreshAuthentication: async () => { checked++ }, client: { close: async () => {} } }
  panel.platform = { setClipboard: value => { copied = value.text } }
  panel.warnAuthentication({ code: 'authentication_required' }, target, 'claude-code')
  panel.prompt = 'keep unsent draft'
  panel.selectConnection = async id => { assert.equal(id, 'claude-code'); selected++; panel.profileId = id; panel.codex = target; panel.connected = true }
  assert.equal(panel.canGenerateClaudeLogin, true)
  await panel.generateClaudeLoginCommand()
  assert.equal(panel.claudeLoginCommand, command)
  panel.copyClaudeLoginCommand()
  assert.equal(copied, command)
  assert.equal(checked, 0)
  assert.equal(selected, 0)
  panel.busy = true
  await panel.recoverAuthentication()
  assert.equal(checked, 0, 'recovery cannot interrupt a running turn')
  panel.busy = false
  await panel.recoverAuthentication()
  assert.equal(checked, 1)
  assert.equal(selected, 1)
  assert.equal(panel.claudeLoginCommand, '')
  assert.match(panel.sendNotice, /已检查 Claude Code/)
  assert.equal(panel.prompt, 'keep unsent draft')
  assert.deepEqual(sent, [])
  assert.deepEqual(tools, [])
})


for (const reject of [false, true]) {
  test(`late Claude login command ${reject ? 'failure' : 'success'} cannot overwrite a replaced warning`, async t => {
    const { panel, sent } = await setup(t, true)
    let finish
    const target = { profile: { runtime: 'claude-code' }, sessionSpace: { native: '/old-space' },
      authenticationCommand: () => new Promise((resolve, rejectPromise) => { finish = reject ? rejectPromise : resolve }) }
    panel.warnAuthentication({ code: 'authentication_required' }, target, 'claude-code')
    const pending = panel.generateClaudeLoginCommand()
    panel.clearAuthWarning()
    panel.warnAuthentication({ code: 'authentication_required' }, { ...target, sessionSpace: { native: '/new-space' } }, 'claude-code')
    finish(reject ? new Error('old target disappeared') : 'old-space login command')
    await pending
    assert.equal(panel.claudeLoginCommand, '')
    assert.equal(panel.authRecoveryError, '')
    assert.equal(panel.authWarning, true)
    assert.equal(panel.authRecovering, false)
    assert.deepEqual(sent, [])
  })
}

test('account menu follows Codex, Claude and API connections and targets current Claude space', async t => {
  const { panel, sent, tools } = await setup(t)
  const codex = panel.codex
  codex.sessionSpace = { native: '/codex' }
  codex.signIn = async () => { throw new Error('must not sign in to Codex') }
  panel.codexSignedIn = true
  panel.toggleAuthMenu()
  assert.equal(panel.authMenuOpen, true)
  assert.equal(panel.hasClaudeLoginMenu, false)
  assert.match(panel.loginMenuLabel, /Codex/)

  let generated = 0, checked = 0, reconnected = 0
  const claude = { profile: { runtime: 'claude-code' }, sessionSpace: { native: '/claude' },
    authenticationCommand: async () => { generated++; return 'selected Claude login' },
    refreshAuthentication: async () => { checked++ }, client: {} }
  panel.codex = claude
  panel.profileId = 'claude-code'
  panel.prompt = 'unsent draft'
  panel.authBackend = codex // stale warning must not control the header menu
  panel.authProfileId = ''
  assert.equal(panel.privateCodexLogin, false)
  assert.equal(panel.nativeLoginMenu, true)
  assert.match(panel.loginMenuLabel, /Claude Code/)
  panel.reconnect = async () => { reconnected++; return true }
  await panel.openClaudeLogin()
  assert.equal(panel.authMenuOpen, false)
  assert.equal(panel.authBackend, claude)
  assert.equal(panel.authProfileId, 'claude-code')
  assert.equal(panel.claudeLoginCommand, 'selected Claude login')
  assert.equal(generated, 1)
  assert.equal(checked, 0)
  await panel.openClaudeLogin(true)
  assert.equal(checked, 1)
  assert.equal(reconnected, 1)
  assert.equal(panel.authWarning, false)
  panel.busy = true
  await panel.openClaudeLogin()
  assert.equal(generated, 1)
  panel.busy = false
  panel.codex = codex
  assert.match(panel.loginMenuLabel, /Codex/)
  panel.codex = { profile: { runtime: 'api' } }
  assert.equal(panel.nativeLoginMenu, false)
  panel.authMenuOpen = false
  panel.toggleAuthMenu()
  assert.equal(panel.authMenuOpen, false)
  assert.equal(panel.prompt, 'unsent draft')
  assert.deepEqual(sent, [])
  assert.deepEqual(tools, [])
})

test('ordinary sidebar turns have a stable tmux scope, and the panel requires verified progress before continuing', async t => {
  const f = await setup(t)
  await f.tool('list_tabs', {})
  await f.tool('read_tab', { tabId: 'target' })
  const [list, read] = f.tools
  assert.equal(list.context.workspace, '/project')
  assert.equal(list.context.preferTmux, true)
  assert.ok(list.context.terminalTaskScope)
  assert.equal(read.context.terminalTaskScope, list.context.terminalTaskScope)
  const { panel } = f
  panel.config.store.codexAgent.preferTmux = false
  await f.tool('list_tabs', {})
  assert.equal(f.tools.at(-1).context.preferTmux, false)
  const id = 'manual/paused'
  panel.tabTools.recoverTerminalTasks = async workspace => {
    assert.equal(workspace, '/project')
    return [id]
  }
  await panel.recoverTerminalTasks()
  assert.ok(panel.recoveredTerminalTasks.has(id))
  panel.terminalTaskWorkspace = panel.cwd
  panel.terminalTaskObservation = { id, state: 'missing' }
  panel.draftTerminalTask(id)
  assert.equal(panel.prompt, '')
  panel.tabTools.call = async () => ({ id, state: 'running', commandOwner: id, managedShell: true, pending: 'abc' })
  await panel.openTerminalTasks(id)
  assert.equal(panel.canContinueTerminalTask(id), true)
  panel.draftTerminalTask(id)
  assert.ok(panel.prompt.includes(id))
  assert.equal(f.sent.length, 0)
})
