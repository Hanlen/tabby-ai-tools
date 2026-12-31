const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const Module = require('node:module')
const ts = require('typescript')
const originalLoad = Module._load
const originalTs = require.extensions['.ts']
Module._load = function (request, parent, main) {
  if (request === '@angular/core') return { Injectable: () => target => target, Component: () => target => target, Input: () => () => {}, Output: () => () => {}, ViewChild: () => () => {}, EventEmitter: require('node:events').EventEmitter }
  if (request === 'tabby-core' || request === 'tabby-terminal') return {}
  if (request === 'tabby-settings') return { SettingsTabProvider: class {} }
  if (request.endsWith('.pug') || request.endsWith('.css')) return ''
  return originalLoad.call(this, request, parent, main)
}
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true } }).outputText, filename)
const { ClaudeCodeAgent, ClaudeCodeAdapter, claudeCodeProfile, classifyWithClaudeCode } = require('../src/claude-code-agent.ts')
const { privateSpaceConfig, resolveSessionSpace } = require('../src/session-space.ts')
const { resolveClaudeExecutable, inspectClaudeCode, runClaudeProcess } = require('../src/claude-code-client.ts')
const { createClaudeMcp } = require('../src/claude-code-mcp.ts')
const { AgentStore } = require('../src/agent-store.ts')
const { nativeTaskRoute } = require('../src/task-routing.ts')
const { AgentBackendFactory } = require('../src/agent-backend.service.ts')
const { CodexPanelComponent } = require('../src/codex-panel.component.ts')
const { CodexSettingsComponent } = require('../src/settings.ts')
const { ScheduledTaskStore } = require('../src/scheduled-tasks.ts')
const { ScheduledWorkflowRunner } = require('../src/scheduled-workflow-runner.ts')
const web = require('../src/web-tools.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTs

const done = agent => new Promise(resolve => {
  const listener = event => { if (event.method === 'turn/completed') { agent.off('event', listener); resolve(event.params.turn) } }
  agent.on('event', listener)
})
const settingsBase = { executable: 'codex', cwd: '', model: '', reasoningEffort: '', sandbox: 'workspace-write', approvalPolicy: 'never', goalTokenBudget: 0, threads: {}, tabToolThreads: {} }

test('short-lived Claude commands tolerate stdin EPIPE and late pipe errors but preserve other failures', async t => {
  const { EventEmitter } = require('node:events')
  const { PassThrough } = require('node:stream')
  const processes = require('node:child_process')
  const cleanup = require('../src/codex-process.ts')
  const originalSpawn = processes.spawn, originalTerminate = cleanup.terminateCodexProcess
  t.after(() => { processes.spawn = originalSpawn; cleanup.terminateCodexProcess = originalTerminate })
  let stopped = 0, code = 'EPIPE', child
  cleanup.terminateCodexProcess = async () => { stopped++ }
  processes.spawn = () => {
    child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin.on('finish', () => setImmediate(() => {
      child.stdin.emit('error', Object.assign(new Error('pipe failure'), { code }))
      child.stdout.write('help output')
      child.emit('close', 0, null)
    }))
    return child
  }
  const options = { executable: 'fixture.exe', args: ['--help'], cwd: process.cwd(), signal: new AbortController().signal }
  assert.equal(await runClaudeProcess(options), 'help output')
  child.stdin.emit('error', new Error('late pipe error'))
  assert.equal(stopped, 0, 'completed commands must not signal a stale process group')
  code = 'EIO'
  await assert.rejects(runClaudeProcess(options), /pipe failure/)
  assert.equal(stopped, 1, 'other pipe failures still terminate the owned command')
})

test('Windows Claude batch launchers use the CommonJS cross-spawn export and preserve piped arguments', async () => {
  const { EventEmitter } = require('node:events')
  const { PassThrough } = require('node:stream')
  const calls = []
  const launcher = kind => (executable, args, options) => {
    calls.push({ kind, executable, args, options })
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin.on('finish', () => setImmediate(() => { child.stdout.write('fixture output'); child.emit('close', 0, null) }))
    return child
  }
  // Use the actual CommonJS export shape without enabling TypeScript interop.
  const crossSpawn = Object.assign(launcher('unexpected-default'), { spawn: launcher('batch') })
  const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/claude-code-client.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText
  const exports = {}
  require('node:vm').runInNewContext(source, {
    exports, process: { platform: 'win32', env: {} }, Buffer, setTimeout, clearTimeout,
    require: name => name === 'cross-spawn' ? crossSpawn : name === 'child_process' ? { spawn: launcher('native') }
      : name === './codex-executable' || name === './codex-process' || name === './task-memory' ? {} : require(name),
  })
  const args = ['--model', 'custom model', '--mcp-config', 'C:\\path with spaces\\mcp.json']
  for (const extension of ['cmd', 'bat', 'exe']) {
    const executable = `C:\\path with spaces\\claude.${extension}`
    assert.equal(await exports.runClaudeProcess({ executable, args, cwd: 'C:\\workspace', signal: new AbortController().signal }), 'fixture output')
    const call = calls.at(-1)
    assert.equal(call.kind, extension === 'exe' ? 'native' : 'batch')
    assert.equal(call.executable, executable)
    assert.equal(call.args, args)
    assert.equal(call.options.shell, false)
    assert.equal(call.options.detached, false)
    assert.deepEqual([...call.options.stdio], ['pipe', 'pipe', 'pipe'])
  }
})
async function fixture (t, scenario = {}) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby claude test '))
  await fs.promises.copyFile(path.join(__dirname, 'fixtures/claude-cli.cjs'), path.join(root, 'cli.cjs'))
  const executable = path.join(root, process.platform === 'win32' ? 'claude.cmd' : 'claude')
  const contents = process.platform === 'win32' ? `@"${process.execPath}" "${path.join(root, 'cli.cjs')}" %*\r\n` : `#!${process.execPath}\nrequire('./cli.cjs')\n`
  await fs.promises.writeFile(executable, contents, { mode: 0o700 })
  await fs.promises.writeFile(path.join(root, 'scenario.json'), JSON.stringify(scenario))
  const settings = { ...settingsBase, cwd: root, claudeExecutable: executable, claudeModel: 'sonnet', claudeThreads: {} }
  const profile = claudeCodeProfile(settings)
  const store = new AgentStore(path.join(root, 'store'))
  const agent = new ClaudeCodeAgent(profile, store, executable)
  const capture = () => JSON.parse(fs.readFileSync(path.join(root, 'capture.json'), 'utf8'))
  t.after(async () => { agent.close(); await Promise.all([...agent.running.values()].map(job => job.done)); await fs.promises.rm(root, { recursive: true, force: true }) })
  return { root, executable, settings, profile, agent, store, capture }
}
const waitFor = async predicate => {
  for (let i = 0; i < 150; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 20)) }
  throw new Error('Timed out waiting for fixture')
}

test('Claude complexity classifier uses an isolated invocation in the selected login space', async t => {
  const f = await fixture(t, { classify: true, hiddenFlag: '--max-turns' })
  const space = resolveSessionSpace(f.root, 'claude-code', privateSpaceConfig('claude-code'))
  const usage = []
  const answer = await classifyWithClaudeCode(f.profile, f.executable, 'classify only', '{"task":"inspect"}', new AbortController().signal, tokens => usage.push(tokens), space)
  assert.equal(answer, '{"complexity":"hard"}')
  assert.deepEqual(usage, [15])
  const { args, input, configDir } = f.capture()
  const option = name => args[args.indexOf(name) + 1]
  assert.equal(input, '{"task":"inspect"}')
  assert.equal(configDir, space.native)
  assert.equal(option('--tools'), '')
  assert.equal(option('--disallowedTools'), '*')
  assert.deepEqual(JSON.parse(option('--mcp-config')), { mcpServers: {} })
  assert.equal(option('--max-turns'), '1')
  assert.ok(args.includes('--safe-mode') && args.includes('--no-session-persistence'))
  assert.ok(!args.includes('--resume'))
})

test('Claude complexity classifier rejects missing flags before submitting inference', async t => {
  for (const flag of ['--effort', '--system-prompt', '--max-turns']) {
    const f = await fixture(t, { classify: true, missingFlag: flag })
    const space = resolveSessionSpace(f.root, 'claude-code', privateSpaceConfig('claude-code'))
    await assert.rejects(
      classifyWithClaudeCode({ ...f.profile, reasoningEffort: 'high' }, f.executable, 'classify only', '{"task":"inspect"}', new AbortController().signal, () => {}, space),
      new RegExp(`缺少 ${flag}；`),
    )
    assert.equal(fs.existsSync(path.join(f.root, 'capture.json')), false)
  }
})

test('Claude context uses the latest main model input with cache, and uses only that model\'s reported window', async t => {
  const modelUsage = { 'claude-first': { contextWindow: 200000 }, 'claude-fallback': { contextWindow: 1000000 } }
  const f = await fixture(t, { invocations: [
    { contextUsage: true, modelUsage },
    { contextUsage: true, modelUsage: { 'claude-first': modelUsage['claude-first'] } },
    { contextUsage: false, aggregateOnlyUsage: true, modelUsage },
  ] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const usage = async () => (await f.agent.request('thread/read', { threadId: id })).thread.tokenUsage
  for (const [last, window, total] of [[{ totalTokens: 32 }, 1000000, 52], [{ totalTokens: 32 }, null, 104], [null, null, 121]]) {
    const completion = done(f.agent)
    await f.agent.startTurn(id, 'Check usage', f.root, f.settings)
    assert.equal((await completion).status, 'completed')
    assert.deepEqual(await usage(), { last, modelContextWindow: window, total: { totalTokens: total } })
  }
})

test('Claude native execution applies its routed model and effort per turn with the same session', async t => {
  const f = await fixture(t)
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  let sessionId
  for (const tier of ['simple', 'medium', 'hard']) {
    const routedModel = nativeTaskRoute('claude-code', tier)
    const completion = done(f.agent)
    await f.agent.startTurn(id, `Fixture ${tier}`, f.root, { ...f.settings, routedModel })
    assert.equal((await completion).status, 'completed')
    const { args } = f.capture()
    const option = name => args[args.indexOf(name) + 1]
    assert.equal(option('--model'), routedModel.model)
    if (tier === 'simple') {
      assert.ok(!args.includes('--effort'))
      sessionId = option('--session-id')
    } else {
      assert.equal(option('--effort'), 'high')
      assert.equal(option('--resume'), sessionId)
    }
  }
})

function answerTools (agent, callback) {
  agent.on('event', event => {
    if (event.id !== undefined && event.method === 'item/tool/call') {
      callback?.(event)
      agent.respond(event.id, { success: true, contentItems: [{ type: 'inputText', text: 'observed fixture output' }] })
    }
  })
}

test('native Claude streams through authenticated loopback MCP and records tool intent before execution', async t => {
  const f = await fixture(t, { tools: [{ name: 'list_tabs' }, { name: 'read_tab', arguments: { tabId: 'term1' } }] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const deltas = []
  f.agent.on('event', event => { if (event.method === 'item/agentMessage/delta') deltas.push(event.params.delta) })
  let recordedBefore = false
  f.agent.on('event', event => {
    if (event.id !== undefined && event.method === 'item/tool/call') {
      const persisted = JSON.parse(fs.readFileSync(path.join(f.root, 'store', id + '.json'), 'utf8'))
      recordedBefore = persisted.turns.at(-1).items.some(item => item.command?.startsWith(event.params.tool))
      f.agent.respond(event.id, { success: true, contentItems: [{ type: 'inputText', text: 'actual observation' }] })
    }
  })
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Inspect the terminals', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  assert.ok(recordedBefore)
  assert.equal(deltas.join(''), 'Verified result')
  const saved = await f.store.load(id)
  assert.equal(saved.totalTokens, 17, 'duplicate assistant usage is counted once')
  assert.equal(saved.claudeSession.messageCount, saved.messages.length)
  assert.equal(saved.turns[0].items.filter(item => item.type === 'commandExecution').length, 2)
  const capture = f.capture()
  assert.equal(capture.args[capture.args.indexOf('--tools') + 1], '')
  assert.equal(capture.args[capture.args.indexOf('--allowedTools') + 1], 'mcp__tabby', 'server-level rule covers every Tabby MCP tool across CLI versions')
  assert.ok(capture.args.includes('--strict-mcp-config'))
  assert.ok(capture.args.includes('--disable-slash-commands'))
  assert.ok(capture.args.includes('--append-system-prompt-file'))
  assert.ok(capture.system.includes('agent_goal_update'))
  assert.ok(capture.system.includes(require('../src/tabby-knowledge.json').agents.trim()))
  await assert.rejects(fs.promises.stat(capture.args[capture.args.indexOf('--mcp-config') + 1]), { code: 'ENOENT' })
  await assert.rejects(fetch(capture.config.url), /fetch failed/)
})

test('Claude accepts a hidden prompt-file option and sends selected images only in the submitted native turn', async t => {
  const f = await fixture(t, { hiddenFlag: '--append-system-prompt-file' })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const before = done(f.agent)
  await f.agent.startTurn(id, 'Inspect', f.root, f.settings, '', [
    { kind: 'image', name: 'sample.png', mime: 'image/png', data: 'iVBORw0KGgo=' },
    { kind: 'text', name: 'note.txt', text: 'verified text payload' },
  ])
  assert.equal((await before).status, 'completed')
  const first = f.capture()
  assert.equal(first.args[first.args.indexOf('--input-format') + 1], 'stream-json')
  const input = JSON.parse(first.input)
  assert.deepEqual(input.message.content[1].source, { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' })
  assert.match(input.message.content[0].text, /verified text payload/)
  const after = done(f.agent)
  await f.agent.startTurn(id, 'Follow up', f.root, f.settings)
  assert.equal((await after).status, 'completed')
  assert.ok(f.capture().args.includes('--resume'))
  assert.doesNotMatch(f.capture().input, /iVBORw0KGgo=|verified text payload/)
})

test('Claude native history resumes after restart, sends only new input and migrates portable context', async t => {
  const f = await fixture(t)
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  let finished = done(f.agent)
  await f.agent.startTurn(id, 'first request', f.root, f.settings)
  await finished
  const first = await f.store.load(id)
  f.agent.close()
  const resumed = new ClaudeCodeAgent(f.profile, f.store, f.executable)
  t.after(() => resumed.close())
  await resumed.connect(f.settings)
  assert.equal(await resumed.openThread(f.root, f.settings, id), id)
  finished = done(resumed)
  await resumed.startTurn(id, 'second request', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  const capture = f.capture()
  assert.equal(capture.args[capture.args.indexOf('--resume') + 1], first.claudeSession.id)
  assert.doesNotMatch(capture.input, /first request/)
  assert.match(capture.input, /second request/)
  assert.equal((await f.store.load(id)).totalTokens, 34)
  const exported = await resumed.exportContext(id)
  assert.ok(exported.messages.some(message => message.content.includes('first request')))
  const other = new ClaudeCodeAgent({ ...f.profile, model: 'opus' }, f.store, f.executable)
  t.after(() => other.close())
  const importedId = await other.importContext(exported, f.root, f.settings)
  assert.notEqual(importedId, id)
  assert.equal((await f.store.load(importedId)).claudeSession, undefined)
  assert.ok((await f.store.load(importedId)).messages.some(message => message.content.includes('second request')))
})

for (const policy of ['read-only', 'decline', 'accept']) {
  test(`Claude tool permissions: ${policy}`, async t => {
    const f = await fixture(t, { tools: [{ name: 'send_input', arguments: { tabId: 'term1', text: 'echo test', submit: true } }] })
    const settings = { ...f.settings, sandbox: policy === 'read-only' ? 'read-only' : 'workspace-write', approvalPolicy: 'on-request' }
    await f.agent.connect(settings)
    const id = await f.agent.openThread(f.root, settings)
    let approvals = 0, mutations = 0
    answerTools(f.agent, () => mutations++)
    f.agent.on('event', event => {
      if (event.method === 'item/commandExecution/requestApproval') { approvals++; f.agent.respond(event.id, { decision: policy }) }
    })
    const finished = done(f.agent)
    await f.agent.startTurn(id, 'Use the terminal', f.root, settings)
    await finished
    assert.equal(approvals, policy === 'read-only' ? 0 : 1)
    assert.equal(mutations, policy === 'accept' ? 1 : 0)
    if (policy === 'read-only') assert.ok(f.capture().calls.find(call => call.method === 'tools/call').response.error)
  })
}

test('Claude auth failures in final JSON survive a nonzero CLI exit without retrying inference', async t => {
  const f = await fixture(t, { authenticationError: true })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'request', f.root, f.settings)
  const turn = await finished
  assert.equal(turn.status, 'failed')
  assert.match(turn.error.message, /authentication_required/)
  assert.equal((await f.store.load(id)).claudeSession, undefined)
  assert.deepEqual(f.capture().calls, [])
})

for (const mode of ['hang', 'badJson', 'noResult', 'resultError', 'wrongSession']) {
  test(`Claude ${mode} stops cleanly and never retries inference`, async t => {
    const f = await fixture(t, { [mode]: true })
    await f.agent.connect(f.settings)
    const id = await f.agent.openThread(f.root, f.settings)
    const finished = done(f.agent)
    const turnId = await f.agent.startTurn(id, 'Work', f.root, f.settings)
    if (mode === 'hang') {
      await waitFor(() => fs.existsSync(path.join(f.root, 'capture.json')))
      await f.agent.interrupt(id, turnId)
    }
    const turn = await finished
    assert.equal(turn.status, mode === 'hang' ? 'interrupted' : 'failed')
    const saved = await f.store.load(id)
    assert.equal(saved.claudeSession, undefined)
    assert.match(saved.messages.at(-1).content, /不要自动重复/)
    assert.throws(() => process.kill(f.capture().pid, 0), /ESRCH/)
  })
}

test('Claude token budget stops native tools before a terminal operation and keeps observed usage', async t => {
  const f = await fixture(t, { tools: [{ name: 'list_tabs' }] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'Inspect', 10)
  let calls = 0
  answerTools(f.agent, () => calls++)
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Inspect', f.root, f.settings)
  assert.equal((await finished).status, 'failed')
  const saved = await f.store.load(id)
  assert.equal(saved.goal.status, 'budgetLimited')
  assert.equal(saved.goal.usedTokens, 17)
  assert.equal(saved.totalTokens, 17)
  assert.equal(calls, 0)
})

test('native Claude resumes an active goal after a normal response in the same turn', async t => {
  const f = await fixture(t, { invocations: [
    { tools: [{ name: 'read_tab', arguments: { tabId: 'one' } }] },
    { tools: [
      { name: 'read_tab', arguments: { tabId: 'one' } },
      { name: 'agent_goal_update', arguments: { status: 'complete', evidence: 'Verified fresh terminal output' } },
    ] },
  ] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'Finish the terminal task', 0)
  let calls = 0, starts = 0
  answerTools(f.agent, () => calls++)
  f.agent.on('event', event => { if (event.method === 'turn/started') starts++ })
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Inspect', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  assert.equal(starts, 1)
  assert.equal(calls, 2)
  const capture = f.capture()
  assert.ok(capture.args.includes('--resume'))
  assert.match(capture.input, /current goal is still active/)
  const saved = await f.store.load(id)
  assert.equal(saved.goal.status, 'complete')
  assert.equal(saved.totalTokens, 34)
  assert.equal(saved.turns.length, 1)
})

test('MCP rejects unauthenticated, cross-origin, unknown and invalid requests, and serializes calls', async t => {
  const controller = new AbortController()
  let active = 0, maxActive = 0, called = 0
  const bridge = await createClaudeMcp([{ name: 'observe', inputSchema: { type: 'object' }, description: 'Observe' }], async call => {
    called++; maxActive = Math.max(maxActive, ++active)
    await new Promise(resolve => setTimeout(resolve, 10))
    active--
    return { id: call.id, result: 'ok' }
  }, controller.signal)
  t.after(() => bridge.close())
  const config = bridge.config.mcpServers.tabby
  const post = (body, headers = config.headers) => fetch(config.url, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) })
  assert.equal((await post({}, {})).status, 403)
  assert.equal((await post({}, { ...config.headers, Origin: 'https://example.com' })).status, 403)
  assert.equal((await post('bad-json')).status, 400)
  const unknown = await (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_input' } })).json()
  assert.equal(unknown.error.code, -32602)
  const call = id => post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'observe' } })
  await Promise.all([call(1), call(2), call(3)])
  assert.equal(called, 3)
  assert.equal(maxActive, 1)
  controller.abort()
  assert.ok((await (await call(4)).json()).error)
  assert.equal(called, 3)
})

test('CLI discovery handles explicit paths with spaces and rejects missing login or capability without inference', async t => {
  const f = await fixture(t, { missingFlag: '--tools' })
  assert.equal(resolveClaudeExecutable('"' + f.executable + '"'), f.executable)
  await assert.rejects(inspectClaudeCode(f.executable, f.root, new AbortController().signal), /更新官方 CLI/)
  assert.equal(fs.existsSync(path.join(f.root, 'capture.json')), false)
  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ loggedIn: false }))
  await assert.rejects(inspectClaudeCode(f.executable, f.root, new AbortController().signal), /claude auth login/)
  assert.throws(() => resolveClaudeExecutable(path.join(f.root, 'missing')), /找不到 Claude Code/)
})

test('factory and settings expose a native Claude connection independently of API keys and model settings', async t => {
  const f = await fixture(t)
  const config = { store: { codexAgent: { ...f.settings, model: 'codex-model', apiProfiles: [], defaultProfileId: 'claude-code' } }, save: async () => {} }
  const factory = new AgentBackendFactory(config, {}, { read: () => { throw new Error('must never read an API key') } }, { getConfigPath: () => path.join(f.root, 'tabby.yaml') })
  const native = factory.create('claude-code')
  assert.ok(native instanceof ClaudeCodeAgent)
  const component = new CodexSettingsComponent(config, {}, { run: fn => fn() })
  assert.equal(component.claudeCodeSelected, true)
  assert.equal(component.selectedProfile, undefined)
  const panel = Object.create(CodexPanelComponent.prototype)
  panel.config = config; panel.codex = native; panel.profileId = 'claude-code'
  panel.settings.model = 'opus'
  assert.equal(config.store.codexAgent.claudeModel, 'opus')
  assert.equal(config.store.codexAgent.model, 'codex-model')
  panel.settings.threads[f.root] = 'native-session'
  assert.equal(config.store.codexAgent.spaceThreads[native.sessionSpace.key][f.root], 'native-session')
  assert.equal(config.store.codexAgent.claudeThreads[f.root], undefined, 'private references must not overwrite legacy system references')
  assert.ok(factory.modelConnections().some(item => item.profileId === 'claude-code'))
})

test('the native Claude model and thinking picker passes the applied options to the CLI', async t => {
  const f = await fixture(t)
  f.settings.claudeReasoningEffort = 'medium'
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const config = { store: { codexAgent: f.settings }, save: async () => {} }
  let first = true, selected
  const factory = { defaultProfileId: 'claude-code', create: () => {
    if (first) { first = false; return f.agent }
    selected = new ClaudeCodeAgent(claudeCodeProfile(f.settings), f.store, f.executable)
    return selected
  } }
  const panel = new CodexPanelComponent(config, f.agent, { run: fn => fn() }, {}, { releaseOwner: () => {} }, factory)
  panel.cwd = f.root; panel.threadId = id; panel.loading = false; panel.connected = true
  t.after(() => panel.ngOnDestroy())
  await panel.openModelPicker()
  await panel.selectModel('opus')
  assert.equal(f.settings.claudeModel, 'opus')
  assert.equal(f.settings.claudeReasoningEffort, 'medium')
  await panel.openModelPicker()
  assert.equal(panel.effortModel.model, 'opus')
  assert.deepEqual(panel.effortModel.supportedReasoningEfforts.map(option => option.reasoningEffort), ['low', 'medium', 'high'])
  await panel.selectReasoningEffort('high')
  assert.equal(panel.connectionError, '')
  assert.equal(f.settings.claudeModel, 'opus')
  assert.equal(f.settings.claudeReasoningEffort, 'high')
  assert.equal(f.settings.reasoningEffort, '', 'Codex settings remain independent')
  const finished = done(selected)
  await selected.startTurn(panel.threadId, 'Inspect', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  const args = f.capture().args
  assert.equal(args[args.indexOf('--model') + 1], 'opus')
  assert.equal(args[args.indexOf('--effort') + 1], 'high')
})

test('scheduled model probe tests native MCP confirmation without touching terminals', async t => {
  const f = await fixture(t, { probe: true })
  const factory = new AgentBackendFactory({ store: { codexAgent: f.settings } }, {}, {}, { getConfigPath: () => path.join(f.root, 'config.yaml') })
  const result = await factory.probeModel('claude-code', { ...f.settings, model: 'sonnet' })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.totalTokens, 17)
  assert.match(f.capture().configDir, /spaces/)
  assert.deepEqual(f.capture().calls.filter(call => call.method === 'tools/call').map(call => call.params.name), ['confirm'])
})


test('stopping Claude while host approval is pending cancels the approval and executes no mutation', async t => {
  const f = await fixture(t, { tools: [{ name: 'send_input', arguments: { tabId: 'term1', text: 'echo pending', submit: true } }] })
  const settings = { ...f.settings, approvalPolicy: 'on-request' }
  await f.agent.connect(settings)
  const id = await f.agent.openThread(f.root, settings)
  let mutations = 0, requestId
  answerTools(f.agent, () => mutations++)
  f.agent.on('event', event => { if (event.method === 'item/commandExecution/requestApproval') requestId = event.id })
  const finished = done(f.agent)
  const turnId = await f.agent.startTurn(id, 'Inspect', f.root, settings)
  await waitFor(() => requestId !== undefined)
  await f.agent.interrupt(id, turnId)
  f.agent.respond(requestId, { decision: 'accept' })
  assert.equal((await finished).status, 'interrupted')
  assert.equal(mutations, 0)
  assert.equal(f.agent.pending.size, 0)
})

test('messages queued during a native invocation are preserved and sent once in a following invocation', async t => {
  const f = await fixture(t, { tools: [{ name: 'list_tabs' }] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  let steered = false, turnId
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') {
      if (!steered) { steered = true; void f.agent.steer(id, turnId, 'also check staging') }
      f.agent.respond(event.id, { success: true, contentItems: [{ type: 'inputText', text: 'observed' }] })
    }
  })
  const finished = done(f.agent)
  turnId = await f.agent.startTurn(id, 'initial task', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  const capture = f.capture()
  assert.ok(capture.args.includes('--resume'))
  assert.match(capture.input, /also check staging/)
  assert.doesNotMatch(capture.input, /initial task/)
  assert.equal((await f.store.load(id)).messages.filter(message => message.content === 'also check staging').length, 1)
})

test('crash recovery invalidates the native continuation and retains observed operations without replay', async t => {
  const f = await fixture(t)
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const saved = await f.store.load(id)
  saved.claudeSession = { id: '550e8400-e29b-41d4-a716-446655440000', messageCount: 0 }
  saved.turns.push({ id: 'crashed-turn', status: 'inProgress', items: [{ id: 'observed-operation', type: 'commandExecution', command: 'send_input confirmed-task', aggregatedOutput: 'operation already happened' }] })
  await f.store.save(saved)
  const notices = []
  assert.equal(await f.agent.openThread(f.root, f.settings, id, notice => notices.push(notice)), id)
  assert.deepEqual(notices, ['interrupted'])
  const recovered = await f.store.load(id)
  assert.equal(recovered.claudeSession, undefined)
  assert.equal(recovered.turns[0].status, 'interrupted')
  assert.match(recovered.messages.at(-1).content, /operation already happened/)
  assert.match(recovered.messages.at(-1).content, /禁止自动重放/)
  assert.equal(fs.existsSync(path.join(f.root, 'capture.json')), false)
})

test('Claude retries a retiring session writer before falling back', async t => {
  const f = await fixture(t)
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const unlock = await f.store.lockNativeSession(id)
  const lock = f.store.lockNativeSession.bind(f.store)
  let attempts = 0
  f.store.lockNativeSession = async key => {
    if (++attempts !== 1) return lock(key)
    try { return await lock(key) } finally { await unlock() }
  }
  const notices = []
  assert.equal(await f.agent.openThread(f.root, f.settings, id, notice => notices.push(notice)), id)
  assert.equal(attempts, 2)
  assert.deepEqual(notices, [])
  assert.equal(fs.existsSync(path.join(f.root, 'capture.json')), false)
})

for (const mode of ['system', 'private']) {
  test(`Claude ${mode} startup leaves another window's task running and opens a new session`, async t => {
    const f = await fixture(t, { hang: true, invocations: [{ hang: true }] })
    const space = mode === 'private' ? resolveSessionSpace(f.root, 'claude-code', privateSpaceConfig('claude-code')) : undefined
    const first = space ? new ClaudeCodeAgent(f.profile, f.store, f.executable, space) : f.agent
    const second = new ClaudeCodeAgent(f.profile, f.store, f.executable, space)
    t.after(() => { first.close(); second.close() })
    await first.connect(f.settings)
    await second.connect(f.settings)
    const original = await first.openThread(f.root, f.settings)
    await second.resumeThread(original, f.root, f.settings)
    const stopped = done(first)
    const turn = await first.startTurn(original, 'active task', f.root, f.settings)
    try {
      await waitFor(() => fs.existsSync(path.join(f.root, 'capture.json')))
      await assert.rejects(second.setGoal(original, 'conflicting work', 0), /another window/)
      await assert.rejects(second.resumeThread(original, f.root, f.settings), /another window/)
      const notices = []
      const replacement = await second.openThread(f.root, f.settings, original, notice => notices.push(notice))
      assert.notEqual(replacement, original)
      assert.deepEqual(notices, ['new-session'])
      assert.deepEqual((await f.store.load(replacement)).turns, [])
      assert.equal((await f.store.load(original)).turns[0].status, 'inProgress')
      assert.equal(JSON.parse(await fs.promises.readFile(path.join(f.root, 'invocations.json'))), 1)
      assert.deepEqual(new Set((await second.listSessions(f.root)).data.map(thread => thread.id)), new Set([original, replacement]))
    } finally { await first.interrupt(original, turn) }
    assert.equal((await stopped).status, 'interrupted')
    assert.equal(await second.openThread(f.root, f.settings, original), original)
  })
}

test('Claude window unload aborts the owned CLI and keeps history without relaunching', async t => {
  const f = await fixture(t, { invocations: [{ hang: true }] })
  const host = new EventTarget()
  const previous = global.window
  global.window = host
  t.after(() => { if (previous === undefined) delete global.window; else global.window = previous })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const stopped = done(f.agent)
  await f.agent.startTurn(id, 'stop on window exit', f.root, f.settings)
  await waitFor(() => fs.existsSync(path.join(f.root, 'capture.json')))
  const { pid } = f.capture()
  host.dispatchEvent(new Event('unload'))
  assert.equal((await stopped).status, 'interrupted')
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  await assert.rejects(f.agent.connect(f.settings), /window has unloaded/)
  const restarted = new ClaudeCodeAgent(f.profile, f.store, f.executable)
  t.after(() => restarted.close())
  await restarted.connect(f.settings)
  assert.equal(await restarted.openThread(f.root, f.settings, id), id)
  assert.equal((await f.store.load(id)).turns[0].status, 'interrupted')
  assert.equal(JSON.parse(await fs.promises.readFile(path.join(f.root, 'invocations.json'))), 1)
})

test('native MCP repetition detection stops subsequent operations and leaves the goal unfinished', async t => {
  const f = await fixture(t, { tools: Array.from({ length: 10 }, () => ({ name: 'list_tabs' })) })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'Inspect the service', 0)
  let calls = 0
  answerTools(f.agent, () => calls++)
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Inspect', f.root, f.settings)
  const result = await finished
  assert.equal(result.status, 'failed')
  assert.ok(calls < 10)
  assert.equal((await f.store.load(id)).goal.status, 'blocked')
})

test('native Claude executes a scheduled workflow through the existing unattended runner', async t => {
  const f = await fixture(t, { tools: [
    { name: 'list_tabs' },
    { name: 'scheduled_task_finish', arguments: { status: 'completed', evidence: 'Verified the fixture terminal observation' } },
  ] })
  const store = new ScheduledTaskStore(path.join(f.root, 'schedules'))
  const task = await store.create({ title: 'Inspect terminals', instructions: 'Inspect and verify terminal output.', scheduleType: 'interval', intervalMinutes: 5 }, f.root, 'claude-code', { ...f.settings, model: 'sonnet' })
  const { run } = await store.claim('native-fixture', Date.now(), task.id, f.root)
  let calls = 0, released = false
  await new ScheduledWorkflowRunner(store, task, run, f.agent, {
    call: async name => { assert.equal(name, 'list_tabs'); calls++; return { text: 'fixture observation' } },
    release: () => { released = true }, approval: request => assert.equal(request, undefined),
  }).execute()
  const result = (await store.read()).runs[0]
  assert.equal(result.status, 'completed', result.summary)
  assert.equal(result.totalTokens, 17)
  assert.equal(calls, 1)
  assert.equal(released, true)
})


test('unexpected CLI exit cancels outstanding host approvals instead of leaving the turn pending', async t => {
  const f = await fixture(t, { exitDuringTool: true, tools: [{ name: 'send_input', arguments: { tabId: 'term1', text: 'echo pending', submit: true } }] })
  const settings = { ...f.settings, approvalPolicy: 'on-request' }
  await f.agent.connect(settings)
  const id = await f.agent.openThread(f.root, settings)
  let requested = false, mutations = 0
  f.agent.on('event', event => { if (event.method === 'item/commandExecution/requestApproval') requested = true })
  answerTools(f.agent, () => mutations++)
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Run', f.root, settings)
  const turn = await finished
  assert.equal(turn.status, 'failed')
  assert.equal(requested, true)
  assert.equal(mutations, 0)
  assert.equal(f.agent.pending.size, 0)
})


test('concurrent Claude connections share discovery, while replacement and close cancel it', async t => {
  const f = await fixture(t)
  const discovery = require('../src/claude-code-client.ts')
  const probes = []
  t.mock.method(discovery, 'inspectClaudeCode', (executable, cwd, signal) => new Promise((resolve, reject) => {
    probes.push({ executable, cwd, signal, resolve, reject })
    signal.addEventListener('abort', () => reject(new Error('请求已停止')), { once: true })
  }))
  let connected = 0
  f.agent.on('connected', () => { connected++ })
  const first = f.agent.connect(f.settings)
  const second = f.agent.connect({ ...f.settings, claudeExecutable: '"' + f.executable + '"' })
  assert.equal(probes.length, 1)
  assert.equal(probes[0].signal.aborted, false)
  probes[0].resolve(f.executable)
  await Promise.all([first, second])
  assert.equal(connected, 1)

  const old = f.agent.connect(f.settings)
  const rejected = assert.rejects(old, /请求已停止/)
  const replacement = f.agent.connect({ ...f.settings, claudeExecutable: 'another-claude' })
  assert.equal(probes[1].signal.aborted, true)
  probes[2].resolve('another-claude')
  await Promise.all([rejected, replacement])
  assert.equal(f.agent.executable, 'another-claude')

  const closing = f.agent.connect(f.settings)
  const closed = assert.rejects(closing, /请求已停止/)
  f.agent.close()
  await closed
  assert.equal(f.agent.isConnected, false)
  const retry = f.agent.connect(f.settings)
  probes.at(-1).resolve(f.executable)
  await retry
  assert.equal(f.agent.isConnected, true)

  const failing = f.agent.connect(f.settings)
  const failed = assert.rejects(failing, /CLI missing/)
  probes.at(-1).reject(new Error('CLI missing'))
  await failed
  const recovered = f.agent.connect(f.settings)
  probes.at(-1).resolve(f.executable)
  await recovered
})

test('clearing a Claude path selects automatic discovery instead of reusing the constructor path', async t => {
  const f = await fixture(t)
  const discovery = require('../src/claude-code-client.ts')
  const selectors = []
  t.mock.method(discovery, 'inspectClaudeCode', async selector => { selectors.push(selector); return f.executable })
  await f.agent.connect(f.settings)
  f.settings.claudeExecutable = ''
  await f.agent.connect(f.settings)
  assert.deepEqual(selectors, [f.executable, 'claude'])
  assert.equal(f.agent.selectedExecutable, 'claude')
  assert.equal(fs.existsSync(path.join(f.root, 'capture.json')), false, 'connection checks must not start inference')
})

test('default Claude re-resolves an updated installation before a new invocation and preserves the native session without replay', async t => {
  const f = await fixture(t), client = require('../src/claude-code-client.ts'), actual = client.runClaudeProcess, invoked = []
  t.mock.method(client, 'runClaudeProcess', options => { if (options.args.includes('-p')) invoked.push(options.executable); return actual(options) })
  const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path') || 'PATH', previousPath = process.env[pathKey]
  t.after(() => { if (previousPath === undefined) delete process.env[pathKey]; else process.env[pathKey] = previousPath })
  process.env[pathKey] = f.root + path.delimiter + (previousPath || '')
  f.settings.claudeExecutable = 'claude'
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  let finished = done(f.agent)
  await f.agent.startTurn(id, 'First explicitly requested task', f.root, f.settings); assert.equal((await finished).status, 'completed')
  const prior = (await f.store.load(id)).claudeSession
  const directory = path.join(f.root, 'updated-install'); await fs.promises.mkdir(directory)
  const replacement = path.join(directory, path.basename(f.executable))
  const body = process.platform === 'win32' ? `@"${process.execPath}" "${path.join(f.root, 'cli.cjs')}" %*\r\n` : `#!${process.execPath}\nrequire(${JSON.stringify(path.join(f.root, 'cli.cjs'))})\n`
  await fs.promises.writeFile(replacement, body, { mode: 0o700 })
  await fs.promises.unlink(f.executable)
  process.env[pathKey] = directory + path.delimiter + (previousPath || '')
  finished = done(f.agent)
  await f.agent.startTurn(id, 'Second explicitly requested task', f.root, f.settings); assert.equal((await finished).status, 'completed')
  assert.deepEqual(invoked, [f.executable, replacement])
  assert.equal(f.capture().args[f.capture().args.indexOf('--resume') + 1], prior.id)
  assert.equal((await f.store.load(id)).claudeSession.id, prior.id)
  assert.doesNotMatch(f.capture().input, /First explicitly requested task/)
  assert.match(f.capture().input, /Second explicitly requested task/)
})

for (const changed of ['removed explicit entrypoint', 'removed CLI tool flag']) {
  test(`Claude preflight blocks ${changed} without re-login, inference retry or loss of the previous native session`, async t => {
    const f = await fixture(t), client = require('../src/claude-code-client.ts'), actual = client.runClaudeProcess, invocations = []
    t.mock.method(client, 'runClaudeProcess', options => { if (options.args.includes('-p')) invocations.push(options); return actual(options) })
    await f.agent.connect(f.settings)
    const id = await f.agent.openThread(f.root, f.settings)
    let finished = done(f.agent)
    await f.agent.startTurn(id, 'Task already completed', f.root, f.settings); assert.equal((await finished).status, 'completed')
    const prior = (await f.store.load(id)).claudeSession
    if (changed === 'removed explicit entrypoint') await fs.promises.unlink(f.executable)
    else await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ missingFlag: '--tools' }))
    finished = done(f.agent)
    await f.agent.startTurn(id, 'A new task must wait for repair', f.root, f.settings)
    const turn = await finished
    assert.equal(turn.status, 'failed')
    assert.equal(invocations.length, 1, 'the failed new task never reached a model process')
    assert.equal((await f.store.load(id)).claudeSession.id, prior.id)
    assert.equal(require('../src/cli-auth.ts').isNativeAuthenticationError(turn.error), false)
  })
}

test('Claude launcher removal after help is an installation-stage failure rather than a login error', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), cp = require('node:child_process'), spawn = cp.spawn
  t.mock.method(cp, 'spawn', (file, args, options) => {
    if (file === f.executable && args[0] === 'auth') fs.unlinkSync(f.executable)
    return spawn(file, args, options)
  })
  await assert.rejects(inspectClaudeCode(f.executable, f.root, new AbortController().signal), error => {
    assert.match(error.message, /auth status probe failed/)
    assert.ok(error.message.includes(f.executable))
    assert.equal(require('../src/cli-auth.ts').isNativeAuthenticationError(error), false)
    return true
  })
  assert.equal(fs.existsSync(path.join(f.root, 'capture.json')), false)
})

test('Claude launcher removal immediately before spawn keeps the native session without replay', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t)
  const cp = require('node:child_process'), spawn = cp.spawn
  const launcher = await fs.promises.readFile(f.executable)
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  let finished = done(f.agent)
  await f.agent.startTurn(id, 'First successful task', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  const prior = (await f.store.load(id)).claudeSession
  let attempts = 0
  t.mock.method(cp, 'spawn', (file, args, options) => {
    if (file === f.executable && args.includes('--output-format') && ++attempts === 1) fs.unlinkSync(file)
    return spawn(file, args, options)
  })
  finished = done(f.agent)
  await f.agent.startTurn(id, 'Task interrupted by the missing launcher', f.root, f.settings)
  const turn = await finished
  assert.equal(turn.status, 'failed')
  assert.match(turn.error.message, /ENOENT/)
  assert.equal(attempts, 1)
  assert.deepEqual((await f.store.load(id)).claudeSession, prior)

  await fs.promises.writeFile(f.executable, launcher, { mode: 0o700 })
  finished = done(f.agent)
  await f.agent.startTurn(id, 'Next requested task', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  assert.equal(attempts, 2)
  assert.equal(f.capture().args[f.capture().args.indexOf('--resume') + 1], prior.id)
  const { messages } = JSON.parse(f.capture().input)
  assert.deepEqual(messages.at(-1), { role: 'user', content: 'Next requested task' })
})


test('Claude max-turn result retains a structured execution limit without retrying inference', async t => {
  const f = await fixture(t, { invocations: [{ resultError: true, resultSubtype: 'error_max_turns', resultDetail: '' }] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Finish this task', f.root, f.settings)
  const turn = await finished
  assert.equal(turn.status, 'failed')
  assert.equal(turn.terminationReason, 'execution_limit')
  assert.match(turn.error.message, /error_max_turns/)
  const saved = await f.store.load(id)
  assert.equal(saved.turns.at(-1).terminationReason, 'execution_limit')
  assert.equal(saved.turns.length, 1)
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'invocations.json'), 'utf8')), 1)
})


test('Claude login recovery rejects active turns and preserves native session on failed status checks', async t => {
  const f = await fixture(t, { hang: true })
  f.agent.sessionSpace = { engine: 'claude-code', key: 'private', root: path.join(f.root, 'private'), native: path.join(f.root, 'private', 'native') }
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  assert.ok((await f.agent.listModels()).some(model => model.model === 'sonnet'))
  const finished = done(f.agent)
  const turn = await f.agent.startTurn(id, 'do not replay', f.root, f.settings)
  await waitFor(() => fs.existsSync(path.join(f.root, 'capture.json')))
  await assert.rejects(f.agent.refreshAuthentication(f.settings), /active Claude Code turn/)
  assert.equal(f.agent.running.size, 1)
  await f.agent.interrupt(id, turn)
  assert.equal((await finished).status, 'interrupted')
  const before = await f.store.load(id)
  before.claudeSession = { id: '11111111-1111-1111-1111-111111111111', messageCount: before.messages.length }
  await f.store.save(before)
  await f.agent.resumeThread(id, f.root, f.settings)
  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ loggedIn: false }))
  const capture = fs.readFileSync(path.join(f.root, 'capture.json'), 'utf8')
  await assert.rejects(f.agent.listModels(), /not logged in/)
  await assert.rejects(f.agent.refreshAuthentication(f.settings), /not logged in/)
  assert.deepEqual((await f.store.load(id)).claudeSession, before.claudeSession)
  assert.equal(fs.readFileSync(path.join(f.root, 'capture.json'), 'utf8'), capture)
  const custom = path.join(f.root, process.platform === 'win32' ? 'updated.cmd' : 'updated')
  await fs.promises.copyFile(f.executable, custom)
  await fs.promises.chmod(custom, 0o700)
  assert.ok((await f.agent.authenticationCommand({ ...f.settings, claudeExecutable: custom })).includes(custom))
  await fs.promises.unlink(custom)
  await assert.rejects(f.agent.authenticationCommand({ ...f.settings, claudeExecutable: custom }), /找不到/)
})

test('Claude error results that exit 1 keep their reason instead of a bare exit status', async t => {
  const f = await fixture(t, { invocations: [{ resultError: true, resultDetail: 'Usage limit reached (token=fixture-secret)' }] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Work', f.root, f.settings)
  const turn = await finished
  assert.equal(turn.status, 'failed')
  assert.match(turn.error.message, /Usage limit reached/)
  assert.doesNotMatch(turn.error.message, /CLI 退出|fixture-secret/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'invocations.json'), 'utf8')), 1)
  assert.equal((await f.store.load(id)).claudeSession, undefined)
})

test('Claude finishes a structured success despite notices and a nonzero exit', async t => {
  const f = await fixture(t, { textNotice: true, exitCode: 1 })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Work', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  assert.ok((await f.store.load(id)).claudeSession)
})

test('Claude CLI exits without results retain the exit code and stdout diagnostic', async t => {
  const f = await fixture(t, { noResult: true, textNotice: true, exitCode: 1 })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Work', f.root, f.settings)
  const turn = await finished
  assert.equal(turn.status, 'failed')
  assert.match(turn.error.message, /CLI 退出（1）\nA newer Claude Code version is available/)
})

test('Claude assistant text streamed before a tool call is kept in history with that call', async t => {
  const f = await fixture(t, { preamble: 'Checking the tabs first.', tools: [{ name: 'list_tabs' }] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  answerTools(f.agent)
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Inspect', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  const saved = await f.store.load(id)
  const call = saved.messages.find(message => Array.isArray(message.content) && message.content.some(block => block.type === 'tool_use'))
  assert.deepEqual(call.content[0], { type: 'text', text: 'Checking the tabs first.' })
  assert.equal(call.content[1].name, 'list_tabs')
  assert.equal(saved.messages.at(-1).content, 'Verified result')
  assert.equal(saved.turns.at(-1).items.find(item => item.type === 'agentMessage').text, 'Checking the tabs first.\n\nVerified result')
})

test('Claude classifier reports the error result printed before exit 1', async t => {
  const f = await fixture(t, { classify: true, classifyError: 'Model unavailable for this account' })
  const space = resolveSessionSpace(f.root, 'claude-code', privateSpaceConfig('claude-code'))
  await assert.rejects(classifyWithClaudeCode(f.profile, f.executable, 'classify only', '{}', new AbortController().signal, () => {}, space), /Model unavailable for this account/)
  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ classify: true, classifyError: '401 Unauthorized: OAuth token has expired' }))
  await assert.rejects(classifyWithClaudeCode(f.profile, f.executable, 'classify only', '{}', new AbortController().signal, () => {}, space), /authentication_required/)
})

test('Claude flag checks are cached per CLI file identity and rerun after an update', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t, { countHelp: true })
  const entry = path.join(f.root, 'claude-native')
  const cp = require('node:child_process'), spawn = cp.spawn
  await fs.promises.writeFile(entry, Buffer.from('7f454c46', 'hex'), { mode: 0o700 })
  t.mock.method(cp, 'spawn', (file, args, options) => file === entry ? spawn(f.executable, args, options) : spawn(file, args, options))
  const helpCount = () => JSON.parse(fs.readFileSync(path.join(f.root, 'help-count.json'), 'utf8'))
  const signal = new AbortController().signal
  assert.equal(await inspectClaudeCode(entry, f.root, signal), entry)
  assert.equal(await inspectClaudeCode(entry, f.root, signal), entry)
  assert.equal(helpCount(), 1, 'unchanged CLI entry reuses verified flags')
  await inspectClaudeCode(entry, f.root, signal, undefined, ['--effort'])
  assert.equal(helpCount(), 2, 'an unverified flag is checked against the CLI')
  await fs.promises.appendFile(entry, 'updated')
  await inspectClaudeCode(entry, f.root, signal, undefined, ['--effort'])
  assert.equal(helpCount(), 3, 'an updated CLI file is inspected again')
  // Shell launchers can point at a changed target, so they are always inspected.
  await inspectClaudeCode(f.executable, f.root, signal)
  await inspectClaudeCode(f.executable, f.root, signal)
  assert.equal(helpCount(), 5)
  // Auth status still runs every time, so a logout is never hidden by the cache.
  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ countHelp: true, loggedIn: false }))
  await assert.rejects(inspectClaudeCode(entry, f.root, signal), /尚未登录/)
})

test('Claude Code Fast is gated by model and CLI version and only changes the invocation settings', async t => {
  const f = await fixture(t, { version: '2.1.280 (Claude Code)' })
  await f.agent.connect(f.settings)
  assert.equal((await f.agent.listModels()).find(m => m.isDefault).serviceTiers, undefined)
  f.agent.profile.model = 'claude-opus-5-5'
  const model = (await f.agent.listModels()).find(m => m.isDefault)
  assert.deepEqual(model.serviceTiers, [{ id: 'fast' }])
  const id = await f.agent.openThread(f.root, f.settings)
  let sessionId
  for (const tier of ['fast', 'default']) {
    const completion = done(f.agent)
    await f.agent.startTurn(id, 'Task', f.root, { ...f.settings, turnSpeed: { threadId: id, model: model.model, tier } })
    assert.equal((await completion).status, 'completed')
    const { args } = f.capture()
    assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]), { disableAllHooks: true, fastMode: tier === 'fast' })
    if (tier === 'fast') sessionId = args[args.indexOf('--session-id') + 1]
    else assert.equal(args[args.indexOf('--resume') + 1], sessionId)
  }
  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ version: '2.1.110 (Claude Code)' }))
  assert.equal((await f.agent.listModels()).find(m => m.isDefault).serviceTiers, undefined)
  const completion = done(f.agent)
  await f.agent.startTurn(id, 'Do not submit', f.root, { ...f.settings, turnSpeed: { threadId: id, model: model.model, tier: 'fast' } })
  assert.match((await completion).error.message, /Fast/)
  assert.doesNotMatch(f.capture().input, /Do not submit/)
})

test('Claude local sends a structured sidebar plan through MCP and history restores it without another CLI invocation', async t => {
  const f = await fixture(t, { tools: [
    { name: 'task_plan', arguments: { revision: 1, complexity: 'medium', steps: [
      { id: 'one', title: 'Check', check: 'Read status', status: 'done', evidence: 'OK' },
      { id: 'two', title: 'Write', check: 'See the report', status: 'running', dependsOn: ['one'] },
    ] } },
  ] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const panel = new CodexPanelComponent({ store: { codexAgent: f.settings } }, f.agent, { run: fn => fn() }, {}, { releaseOwner: () => {} })
  const question = { id: 'first', kind: 'user', text: 'Inspect', outcome: 'running' }
  Object.assign(panel, { cwd: f.root, threadId: id, profileId: 'claude-code', loading: false, connected: true, entries: [question] })
  const calls = []
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') calls.push(event.params.tool)
    panel.handleEvent(event)
  })
  const finished = done(f.agent)
  await f.agent.startTurn(id, question.text, f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  assert.equal(question.plan.percent, 50)
  assert.equal((await panel.readHistory(id)).entries.find(entry => entry.kind === 'user').plan.percent, 50)
  assert.deepEqual(calls, ['task_plan'])
})

test('Claude Code provides the web tools over Tabby MCP with built-in tools still disabled', async t => {
  const f = await fixture(t, { tools: [{ name: 'web_search', arguments: { query: 'public project', source: 'github' } }] })
  const read = t.mock.method(web, 'readWeb', async () => JSON.stringify({ results: [] }))
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Verify a public project', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  const capture = f.capture()
  assert.equal(capture.args[capture.args.indexOf('--tools') + 1], '')
  assert.match(capture.system, /Tabby MCP tools for research/)
  assert.equal(read.mock.callCount(), 1)
  assert.equal(read.mock.calls[0].arguments[1].hostname, 'api.github.com')
})
