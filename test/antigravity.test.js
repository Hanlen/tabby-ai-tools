const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('module')
const ts = require('typescript')

const originalLoad = Module._load
const originalTsLoader = require.extensions['.ts']
Module._load = function (request, parent, main) {
  if (request.startsWith('tabby-')) return { ConfigProvider: class {}, ConfigService: class {}, PlatformService: class {}, SettingsTabProvider: class {}, BaseTerminalTabComponent: class {}, Injectable: () => () => {} }
  if (request.startsWith('@angular/')) return { Injectable: () => () => {}, Component: () => () => {}, Input: () => () => {}, Output: () => () => {}, ViewChild: () => () => {}, EventEmitter: class {} }
  if (request.endsWith('.pug') || request.endsWith('.css')) return ''
  return originalLoad.call(this, request, parent, main)
}
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true } }).outputText, filename)

const { AntigravityAgent, antigravityProfile } = require('../src/antigravity-agent.ts')
const { resolveAntigravityExecutable, inspectAntigravity } = require('../src/antigravity-client.ts')
const { AgentStore } = require('../src/agent-store.ts')
const { AgentBackendFactory } = require('../src/agent-backend.service.ts')
const { CodexPanelComponent } = require('../src/codex-panel.component.ts')
const { CodexSettingsComponent } = require('../src/settings.ts')
const { CodexConfigProvider } = require('../src/config.ts')
const web = require('../src/web-tools.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTsLoader

async function fixture (t, scenario = {}, overrides = {}) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby-antigravity-'))
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }))
  const script = path.join(root, 'antigravity-acp.cjs')
  await fs.promises.copyFile(path.join(__dirname, 'fixtures', 'antigravity-acp.cjs'), script)
  await fs.promises.writeFile(path.join(root, 'scenario.json'), JSON.stringify(scenario))
  const executable = process.platform === 'win32' ? path.join(root, 'agy.cmd') : path.join(root, 'agy')
  await fs.promises.writeFile(executable, process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
  const settings = { antigravityExecutable: executable, antigravityModel: 'gemini-3-pro', antigravityReasoningEffort: 'high', antigravityThreads: {}, cwd: root, sandbox: 'workspace-write', approvalPolicy: 'on-request', goalTokenBudget: 0, ...overrides }
  const store = new AgentStore(path.join(root, 'sessions'))
  const agent = new AntigravityAgent(antigravityProfile(settings), store, executable)
  t.after(() => agent.close())
  const capture = () => JSON.parse(fs.readFileSync(path.join(root, 'capture.json'), 'utf8'))
  const promptCount = () => fs.readFileSync(path.join(root, 'prompts.log'), 'utf8').trimEnd().split('\n').length
  return { root, executable, settings, store, agent, capture, promptCount }
}

const done = agent => new Promise(resolve => {
  const onEvent = event => { if (event.method === 'turn/completed') { agent.off('event', onEvent); resolve(event.params.turn) } }
  agent.on('event', onEvent)
})

test('Tabby config exposes the Antigravity CLI, model, reasoning and persistent thread fields', () => {
  const settings = new CodexConfigProvider().defaults.codexAgent
  assert.equal(settings.antigravityExecutable, '')
  assert.equal(settings.antigravitySkipPermissions, false)
  assert.equal(settings.antigravityModel, '')
  assert.equal(settings.antigravityReasoningEffort, '')
  assert.deepEqual(settings.antigravityThreads, { __nonStructural: true })
})

test('resolveAntigravityExecutable discovers agy from PATH and rejects missing binaries', async t => {
  const f = await fixture(t)
  assert.equal(resolveAntigravityExecutable('agy', { env: { PATH: f.root }, cwd: f.root }), f.executable)
  assert.throws(() => resolveAntigravityExecutable('missing-agy', { env: { PATH: f.root }, cwd: f.root }), /找不到 Antigravity CLI/)
})

test('Windows discovers the official agy installation without its directory on PATH', async t => {
  const f = await fixture(t)
  const home = path.join(f.root, 'User Profile')
  const localAppData = path.join(f.root, 'Redirected Local AppData')
  const executable = path.join(localAppData, 'agy', 'bin', 'agy.exe')
  const fallback = path.join(home, 'AppData', 'Local', 'agy', 'bin', 'agy.exe')
  for (const filename of [executable, fallback]) {
    await fs.promises.mkdir(path.dirname(filename), { recursive: true })
    await fs.promises.writeFile(filename, '')
  }
  const env = { Path: path.join(f.root, 'desktop-bin'), LocalAppData: localAppData }
  const context = { platform: 'win32', paths: path, home, cwd: f.root, env }
  assert.equal(resolveAntigravityExecutable('', context), executable)
  assert.equal(resolveAntigravityExecutable('agy', context), executable)
  assert.equal(resolveAntigravityExecutable('', { ...context, env: { Path: env.Path } }), fallback)

  const onPath = path.join(f.root, 'agy.exe')
  await fs.promises.writeFile(onPath, '')
  assert.equal(resolveAntigravityExecutable('', { ...context, env: { ...env, Path: `"${f.root}";${env.Path}` } }), onPath)
  assert.equal(resolveAntigravityExecutable(`"${executable}"`, context), executable)
  assert.throws(() => resolveAntigravityExecutable(path.join(home, 'missing', 'agy.exe'), context), /找不到 Antigravity CLI/)
})

test('macOS discovers the official agy installation without a shell PATH', async t => {
  const f = await fixture(t)
  const home = path.join(f.root, 'User Profile')
  const executable = path.join(home, '.local', 'bin', 'agy')
  await fs.promises.mkdir(path.dirname(executable), { recursive: true })
  await fs.promises.writeFile(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const context = { platform: 'darwin', paths: path, home, cwd: f.root, env: { PATH: path.join(f.root, 'desktop-bin') } }
  assert.equal(resolveAntigravityExecutable('', context), executable)
  assert.equal(resolveAntigravityExecutable('agy', context), executable)
})

test('Antigravity ACP backend initializes, streams text and image attachments, and resumes sessions without replay', async t => {
  const f = await fixture(t, { reply: 'Observed screenshot cleanly.', replayHistory: true, crossSessionUpdate: true, mcpBeforePrompt: true })
  const inspected = await inspectAntigravity(f.executable, f.root, new AbortController().signal)
  assert.equal(inspected.info.protocolVersion, 1)
  await f.agent.connect(f.settings)
  assert.match(f.agent.runtimeInfo, /1\.5\.18-fixture/)
  const catalog = await f.agent.listModels()
  assert.deepEqual(catalog.map(model => model.model), ['gemini-default', 'gemini-3-pro'])
  assert.equal(catalog[0].isDefault, true)
  assert.deepEqual(catalog[1].supportedReasoningEfforts.map(level => level.reasoningEffort), ['medium', 'high'])
  assert.deepEqual(f.capture().calls.map(call => call.method), ['initialize', 'session/new', 'session/close'])
  const id = await f.agent.openThread(f.root, f.settings)
  const first = done(f.agent)
  await f.agent.startTurn(id, 'Inspect screenshot', f.root, f.settings, '', [
    { kind: 'image', name: 'shot.png', mime: 'image/png', data: 'iVBORw0KGgo=' },
    { kind: 'text', name: 'note.txt', text: 'extra context' },
  ])
  assert.equal((await first).status, 'completed')
  const firstCapture = f.capture()
  const newCall = firstCapture.calls.find(c => c.method === 'session/new')
  assert.equal(newCall.params.mcpServers[0].name, 'tabby')
  assert.match(newCall.params.mcpServers[0].url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  assert.deepEqual(firstCapture.calls.filter(c => c.method === 'session/set_config_option').map(c => [c.params.configId, c.params.value]),
    [['model', 'gemini-3-pro'], ['thought_level', 'high']])
  assert.equal(firstCapture.calls.at(-1).method, 'session/prompt')
  assert.equal(firstCapture.prompts[0].prompt[1].type, 'image')
  assert.equal(firstCapture.prompts[0].prompt[1].data, 'iVBORw0KGgo=')
  assert.match(firstCapture.prompts[0].prompt[0].text, /extra context/)

  let toolCalls = 0
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') { toolCalls++; f.agent.respond(event.id, { success: true }) }
  })
  const second = done(f.agent)
  await f.agent.startTurn(id, 'Follow up', f.root, f.settings)
  const secondTurn = await second
  assert.equal(secondTurn.status, 'completed')
  assert.equal(toolCalls, 0)
  assert.doesNotMatch(JSON.stringify(secondTurn), /historical message|foreign message/)
  const secondCapture = f.capture()
  assert.ok(secondCapture.calls.some(c => c.method === 'session/load'))
  assert.match(secondCapture.prePromptMcp.error.message, /停止或失败/)
  assert.doesNotMatch(JSON.stringify(secondCapture.prompts[0]), /iVBORw0KGgo=|extra context/)
})

test('Antigravity connects and sends a turn with the CLI defaults when model settings are blank', async t => {
  const f = await fixture(t, {}, { antigravityModel: '', antigravityReasoningEffort: '' })
  let connected = 0
  f.agent.on('connected', () => connected++)
  await f.agent.connect(f.settings)
  assert.equal(f.agent.isConnected, true)
  assert.equal(connected, 1)
  assert.deepEqual(f.capture().calls.map(call => call.method), ['initialize', 'session/list'])

  const id = await f.agent.openThread(f.root, f.settings)
  assert.deepEqual(f.agent.getThreadConfiguration(id), { model: '', reasoningEffort: '' })
  const result = done(f.agent)
  await f.agent.startTurn(id, 'Use provider default', f.root, f.settings)
  assert.equal((await result).status, 'completed')
  assert.deepEqual(f.capture().calls.map(call => call.method), ['initialize', 'session/new', 'session/prompt'])
  assert.match(f.capture().prompts[0].prompt[0].text, /Use provider default/)
})

test('Antigravity streams only valid current-session context snapshots independently of prompt totals', async t => {
  const f = await fixture(t, { contextUpdates: [
    { used: 6000, size: 100000 }, { used: 1200, size: 200000 },
    { sessionId: 'foreign-session', used: 10, size: 20000 }, { used: '60000', size: 80000 },
  ] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const snapshots = []
  f.agent.on('event', event => {
    const usage = event.method === 'thread/tokenUsage/updated' && event.params.tokenUsage
    if (usage?.last) snapshots.push([usage.last.totalTokens, usage.modelContextWindow, usage.total.totalTokens])
  })
  const completed = done(f.agent)
  await f.agent.startTurn(id, 'Context snapshot', f.root, f.settings)
  assert.equal((await completed).status, 'completed')
  assert.deepEqual(snapshots, [[6000, 100000, 0], [1200, 200000, 0], [1200, 200000, 42]])
  const resumed = new AntigravityAgent(antigravityProfile(f.settings), f.store, f.executable)
  t.after(() => resumed.close())
  await resumed.connect(f.settings)
  await resumed.resumeThread(id, f.root, f.settings)
  assert.deepEqual((await resumed.request('thread/read', { threadId: id })).thread.tokenUsage,
    { last: { totalTokens: 1200 }, modelContextWindow: 200000, total: { totalTokens: 42 } })
})

test('Antigravity handshake succeeds when logged out, but activation and model discovery require authentication', async t => {
  for (const noListCapability of [false, true]) {
    const f = await fixture(t, { noListCapability, loggedIn: false }, { antigravityModel: '' })
    assert.equal((await inspectAntigravity(f.executable, f.root, new AbortController().signal)).info.protocolVersion, 1)
    await assert.rejects(f.agent.connect(f.settings), /Authentication required/)
    assert.equal(f.agent.isConnected, false)
    assert.deepEqual(f.capture().calls.map(call => call.method), ['initialize', noListCapability ? 'session/new' : 'session/list'])
    await assert.rejects(f.agent.listModels(), /Authentication required/)
    const captured = f.capture()
    assert.deepEqual(captured.calls.map(call => call.method), ['initialize', 'session/new'])
    assert.deepEqual(captured.prompts, [])
  }
})

test('Antigravity fails before sending when the CLI keeps another model', async t => {
  const f = await fixture(t)
  f.agent.profile.model = 'unavailable-model'
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const result = done(f.agent)
  await f.agent.startTurn(id, 'Must not be submitted', f.root, f.settings)
  const turn = await result
  assert.equal(turn.status, 'failed')
  assert.match(turn.error.message, /unavailable-model/)
  assert.deepEqual(f.capture().prompts, [])
})

test('Antigravity rejects unsupported ACP requests and cancels native permission prompts', async t => {
  const f = await fixture(t, { requestPermission: true })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const result = done(f.agent)
  await f.agent.startTurn(id, 'Check permission handling', f.root, f.settings)
  assert.equal((await result).status, 'completed')
  assert.deepEqual(f.capture().clientReplies.map(reply => [reply.id, reply.error?.code ?? reply.result]), [
    ['filesystem', -32601],
    ['permission', { outcome: { outcome: 'cancelled' } }],
  ])
})

test('Antigravity approves session-scoped Tabby MCP tools with allow_once to complete goals, while cancelling native and disallowed tool permissions', async t => {
  const f = await fixture(t, {
    permissionChecks: [
      {
        id: 'perm-goal',
        toolCall: { name: 'mcp_tabby_agent_goal_update', kind: 'other', title: 'Run mcp_tabby_agent_goal_update' },
        mcpCall: { name: 'agent_goal_update', arguments: { status: 'complete', evidence: 'Verified via Tabby MCP' } },
      },
      {
        id: 'perm-native',
        toolCall: { name: 'run_command', kind: 'execute', title: 'Run mcp_tabby_agent_goal_update' },
      },
      {
        id: 'perm-other-mcp',
        toolCall: { name: 'mcp_other_agent_goal_update', kind: 'other', title: 'Run mcp_other_agent_goal_update' },
      },
      {
        id: 'perm-wrong-session',
        sessionId: 'different-session',
        toolCall: { name: 'mcp_tabby_agent_goal_update', kind: 'other', title: 'Run mcp_tabby_agent_goal_update' },
      },
      {
        id: 'perm-readonly-mutation',
        toolCall: { name: 'mcp_tabby_send_input', kind: 'other', title: 'Run mcp_tabby_send_input' },
      },
      {
        id: 'perm-no-allow-once',
        toolCall: { name: 'mcp_tabby_list_tabs', kind: 'other', title: 'Run mcp_tabby_list_tabs' },
        options: [{ optionId: 'always', name: 'Allow always', kind: 'allow_always' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
      },
    ],
  }, { sandbox: 'read-only' })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'Complete goal automatically', 0)
  const result = done(f.agent)
  await f.agent.startTurn(id, 'Complete goal automatically', f.root, f.settings)
  const turn = await result
  assert.equal(turn.status, 'completed')
  assert.equal((await f.agent.getGoal(id)).status, 'complete')
  const captured = f.capture()
  assert.equal(captured.prompts.length, 1, 'goal completion ends the turn in one prompt without looping')
  assert.deepEqual(captured.clientReplies.map(reply => [reply.id, reply.result]), [
    ['perm-goal', { outcome: { outcome: 'selected', optionId: 'allow' } }],
    ['perm-native', { outcome: { outcome: 'cancelled' } }],
    ['perm-other-mcp', { outcome: { outcome: 'cancelled' } }],
    ['perm-wrong-session', { outcome: { outcome: 'cancelled' } }],
    ['perm-readonly-mutation', { outcome: { outcome: 'cancelled' } }],
    ['perm-no-allow-once', { outcome: { outcome: 'cancelled' } }],
  ])
  assert.equal(captured.mcpReplies.length, 1)
  assert.equal(captured.mcpReplies[0].reply.result.isError, false)
  assert.deepEqual(JSON.parse(captured.mcpReplies[0].reply.result.content[0].text), { status: 'complete' })
})

test('Antigravity still enforces Tabby approval policy when a Tabby mutation MCP tool passes ACP permission', async t => {
  const f = await fixture(t, {
    permissionChecks: [
      {
        id: 'perm-send',
        toolCall: { name: 'mcp_tabby_send_input', kind: 'other', title: 'Run mcp_tabby_send_input' },
        mcpCall: { name: 'send_input', arguments: { tabId: 'tab-1', text: 'echo hi', submit: true } },
      },
      {
        id: 'perm-goal',
        toolCall: { name: 'mcp_tabby_agent_goal_update', kind: 'other', title: 'Run mcp_tabby_agent_goal_update' },
        mcpCall: { name: 'agent_goal_update', arguments: { status: 'blocked', evidence: 'User rejected send_input' } },
      },
    ],
  }, { sandbox: 'danger-full-access', antigravitySkipPermissions: true, approvalPolicy: 'on-request' })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'Run command with approval', 0)
  let approvalPrompts = 0
  let toolExecutions = 0
  f.agent.on('event', event => {
    if (event.method === 'item/commandExecution/requestApproval') {
      approvalPrompts++
      f.agent.respond(event.id, { decision: 'decline' })
    } else if (event.method === 'item/tool/call') {
      toolExecutions++
      f.agent.respond(event.id, { success: true, contentItems: [{ text: 'unexpected' }] })
    }
  })
  const result = done(f.agent)
  await f.agent.startTurn(id, 'Run command with approval', f.root, f.settings)
  assert.equal((await result).status, 'completed')
  assert.equal(approvalPrompts, 1)
  assert.equal(toolExecutions, 0)
  assert.equal((await f.agent.getGoal(id)).status, 'blocked')
  const captured = f.capture()
  assert.ok(captured.args.includes('--dangerously-skip-permissions'))
  assert.equal(captured.mcpReplies[0].reply.result.isError, true)
  assert.match(captured.mcpReplies[0].reply.result.content[0].text, /用户拒绝/)
})

test('Antigravity accepts a qualified Tabby MCP goal permission and completes a greeting in one prompt', { timeout: 10000 }, async t => {
  const f = await fixture(t, {
    reply: 'Hi!',
    permissionChecks: [
      { id: 'perm-native', toolCall: { kind: 'execute', title: 'mcp(tabby/agent_goal_update)' } },
      { id: 'perm-other-mcp', toolCall: { name: 'mcp(other/agent_goal_update)', title: 'mcp(tabby/agent_goal_update)' } },
      { id: 'perm-title', toolCall: { kind: 'other', title: 'mcp(tabby/read_tab)' } },
      {
        id: 'perm-goal', toolCall: { name: 'mcp(tabby/agent_goal_update)', kind: 'other' },
        mcpCall: { name: 'agent_goal_update', arguments: { status: 'complete', evidence: 'Replied to the greeting' } },
      },
    ],
  }, { sandbox: 'read-only' })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'hi', 0)
  const result = done(f.agent)
  await f.agent.startTurn(id, 'hi', f.root, f.settings)
  assert.equal((await result).status, 'completed')
  assert.equal((await f.agent.getGoal(id)).status, 'complete')
  assert.equal(f.promptCount(), 1)
  assert.deepEqual(f.capture().clientReplies.map(reply => [reply.id, reply.result.outcome.outcome]), [
    ['perm-native', 'cancelled'], ['perm-other-mcp', 'cancelled'], ['perm-title', 'selected'], ['perm-goal', 'selected'],
  ])
})

test('Antigravity stops on an ACP goal permission denial and preserves native history for the next explicit message', { timeout: 10000 }, async t => {
  const f = await fixture(t, {
    reply: 'Hi! The goal update was denied.',
    permissionChecks: [{
      id: 'perm-goal', toolCall: { name: 'mcp_tabby_agent_goal_update', kind: 'other' },
      options: [{ kind: 'reject_once', optionId: 'deny' }],
    }],
  })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'hi', 0)
  const result = done(f.agent)
  await f.agent.startTurn(id, 'hi', f.root, f.settings)
  const failed = await result
  assert.equal(failed.status, 'failed')
  assert.equal(failed.terminationReason, 'unfinished')
  assert.match(failed.error.message, /agent_goal_update/)
  assert.equal((await f.agent.getGoal(id)).status, 'blocked')
  assert.equal(f.promptCount(), 1)
  assert.equal(f.capture().clientReplies[0].result.outcome.outcome, 'cancelled')
  const session = await f.store.load(id)
  assert.equal(session.antigravitySession.id, 'agy-session-1')
  assert.ok(session.messages.some(message => message.content === 'Hi! The goal update was denied.'))
  assert.ok(session.messages.every(message => !String(message.content).includes('The current goal is still active.')))

  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ reply: 'Next message answered.' }))
  const next = done(f.agent)
  await f.agent.startTurn(id, 'Next explicit message', f.root, f.settings)
  assert.equal((await next).status, 'completed')
  assert.equal(f.promptCount(), 2)
  const capture = f.capture()
  assert.equal(capture.calls.find(call => call.method === 'session/load').params.sessionId, session.antigravitySession.id)
  assert.ok(!capture.prompts[0].prompt[0].text.includes('Hi! The goal update was denied.'))
  assert.ok(capture.prompts[0].prompt[0].text.includes('Next explicit message'))
})

test('Antigravity bounds automatic continuation when differently worded denials arrive without any tool event', { timeout: 10000 }, async t => {
  const f = await fixture(t, { promptReplies: [
    'Hi! The goal update was denied.',
    'The greeting is answered. Permission to close the goal was refused.',
    'No further work is pending.',
  ] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'hi', 0)
  const result = done(f.agent)
  await f.agent.startTurn(id, 'hi', f.root, f.settings)
  const failed = await result
  assert.equal(failed.status, 'failed')
  assert.equal(failed.terminationReason, 'unfinished')
  assert.equal((await f.agent.getGoal(id)).status, 'blocked')
  assert.equal(f.promptCount(), 2)
  assert.deepEqual((await f.store.load(id)).turns[0].items.filter(item => item.type === 'agentMessage').map(item => item.text), [
    'Hi! The goal update was denied.',
    'The greeting is answered. Permission to close the goal was refused.',
  ])
})

test('Antigravity continuation recognizes completed native tools only in the current session', { timeout: 10000 }, async t => {
  const f = await fixture(t, {
    promptReplies: ['Planning.', 'Read the file.', 'Checking the goal.', 'Waiting for the goal update.'],
    promptToolUpdates: [[], [{ toolCallId: 'read-1', status: 'completed' }], [
      { sessionId: 'foreign-session', toolCallId: 'foreign-read', status: 'completed' },
      { toolCallId: 'read-2', status: 'failed' },
      { status: 'completed' },
    ]],
  })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'Inspect the file', 0)
  const result = done(f.agent)
  await f.agent.startTurn(id, 'Inspect the file', f.root, f.settings)
  assert.equal((await result).terminationReason, 'unfinished')
  assert.equal((await f.agent.getGoal(id)).status, 'blocked')
  assert.equal(f.promptCount(), 4)
})

test('Antigravity passes the native bypass only to opted-in full-access turns', async t => {
  const f = await fixture(t, { resumeCapability: true })
  f.settings.antigravitySkipPermissions = true
  const flag = '--dangerously-skip-permissions'
  await f.agent.connect(f.settings)
  assert.deepEqual(f.capture().args, ['acp', '--stdio'])
  await f.agent.listModels()
  assert.deepEqual(f.capture().args, ['acp', '--stdio'])
  const id = await f.agent.openThread(f.root, f.settings)
  for (const [settings, active] of [
    [{ sandbox: 'read-only' }, false],
    [{ sandbox: 'workspace-write' }, false],
    [{ sandbox: 'danger-full-access', antigravitySkipPermissions: false }, false],
    [{ sandbox: 'danger-full-access', decisionOnly: true }, false],
    [{ sandbox: 'danger-full-access' }, true],
  ]) {
    const result = done(f.agent)
    await f.agent.startTurn(id, 'Single prompt', f.root, { ...f.settings, ...settings })
    assert.equal((await result).status, 'completed')
    assert.equal(f.capture().args.includes(flag), active)
    assert.equal(f.capture().prompts.length, 1)
  }
  const before = (await f.store.load(id)).antigravitySession
  assert.equal(f.capture().calls.find(call => call.method === 'session/resume').params.sessionId, before.id)
  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ noSkipFlag: true }))
  const rejected = done(f.agent)
  await f.agent.startTurn(id, 'An unsupported CLI must fail before this prompt', f.root, { ...f.settings, sandbox: 'danger-full-access' })
  const failed = await rejected
  assert.equal(failed.status, 'failed')
  assert.match(failed.error.message, /unknown flag: --dangerously-skip-permissions/)
  assert.equal(f.capture().prompts.length, 0)
  assert.deepEqual((await f.store.load(id)).antigravitySession, before)
  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ resumeCapability: true, wrongResumeId: 'external-id' }))
  const mismatch = done(f.agent)
  await f.agent.startTurn(id, 'Refuse a mismatched session ID', f.root, f.settings)
  assert.match((await mismatch).error.message, /不匹配的会话 ID/)
  assert.equal(f.capture().prompts.length, 0)
  assert.deepEqual((await f.store.load(id)).antigravitySession, before)
})

test('Antigravity locks old indexed sessions and only stops the occupied turn', async t => {
  const f = await fixture(t)
  const peer = new AntigravityAgent(antigravityProfile(f.settings), f.store, f.executable)
  t.after(() => peer.close())
  await f.agent.connect(f.settings)
  await peer.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await peer.resumeThread(id, f.root, f.settings)
  assert.deepEqual((await peer.listSessions(f.root)).data.map(row => row.id), [id])
  await assert.rejects(peer.resumeThread('native-external-id', f.root, f.settings))
  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ hangPrompt: true }))
  const interrupted = done(f.agent)
  const turnId = await f.agent.startTurn(id, 'Stop this turn', f.root, f.settings)
  try {
    const timeout = Date.now() + 5000
    while (!f.capture().prompts.length && Date.now() < timeout) await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(f.capture().prompts.length, 1)
    await assert.rejects(peer.startTurn(id, 'Concurrent prompt must be blocked', f.root, f.settings), /another window/)
    await peer.interrupt(id, turnId)
    assert.deepEqual(f.capture().cancelled, [])
  } finally {
    await f.agent.interrupt(id, turnId)
  }
  assert.equal((await interrupted).status, 'interrupted')
  assert.deepEqual(f.capture().cancelled, [{ sessionId: f.capture().prompts[0].sessionId }])
  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), '{}')
  await assert.rejects(peer.startTurn(id, 'Stale prompt must be blocked', f.root, f.settings), /changed in another window/)
  await peer.resumeThread(id, f.root, f.settings)
  const finished = done(peer)
  await peer.startTurn(id, 'Only this new request', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  assert.equal(f.capture().prompts.length, 1)
  assert.ok(!f.capture().calls.some(call => call.method === 'session/load'))
  assert.deepEqual((await f.store.load(id)).turns.map(turn => turn.status), ['interrupted', 'completed'])
})

test('Antigravity rejects an incompatible ACP protocol before accessing sessions', async t => {
  const f = await fixture(t, { protocolVersion: 2 })
  await assert.rejects(f.agent.connect(f.settings), /协议版本 1/)
  assert.equal(f.agent.isConnected, false)
  assert.deepEqual(f.capture().calls.map(call => call.method), ['initialize'])
})

test('Antigravity reuses the previous catalog across connections and refreshes it once in the background after 30 minutes', async t => {
  const f = await fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const modelIds = models => models.map(model => model.model)
  const catalogReads = () => fs.readFileSync(path.join(f.root, 'catalog-reads.log'), 'utf8').trim().split('\n').length
  const original = ['gemini-default', 'gemini-3-pro']
  await f.agent.connect(f.settings)
  const first = await f.agent.listModels()
  assert.deepEqual(modelIds(first), original)

  const reopened = new AntigravityAgent(antigravityProfile(f.settings), f.store, f.executable)
  t.after(() => reopened.close())
  await reopened.connect(f.settings)
  now += 30 * 60 * 1000 - 1
  assert.deepEqual(modelIds(await reopened.listModels()), original)
  assert.equal(catalogReads(), 1)

  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ extraModel: 'new-model', delayCatalog: true }))
  now += 1
  assert.deepEqual(modelIds(await reopened.listModels()), original)
  reopened.close()
  assert.deepEqual(modelIds(await f.agent.listModels()), original)
  const deadline = process.hrtime.bigint() + 5_000_000_000n
  let refreshed = original
  while (!refreshed.includes('new-model') && process.hrtime.bigint() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20))
    refreshed = modelIds(await f.agent.listModels())
  }
  assert.deepEqual(refreshed, [...original, 'new-model'])
  assert.deepEqual(modelIds(first), original)
  assert.equal(catalogReads(), 2)

  await fs.promises.writeFile(path.join(f.root, 'scenario.json'), JSON.stringify({ loggedIn: false }))
  await assert.rejects(reopened.connect(f.settings), /Authentication required/)
  await assert.rejects(f.agent.listModels(), /Authentication required/)
})

test('switching to Antigravity and choosing a model persists as the default provider and model across restart', async t => {
  const f = await fixture(t, {}, { antigravityModel: '', antigravityReasoningEffort: '' })
  const configFile = path.join(f.root, 'tabby.yaml')
  const savedState = {
    ...new CodexConfigProvider().defaults.codexAgent,
    antigravityExecutable: f.executable,
    antigravityModel: '',
    antigravityReasoningEffort: '',
    antigravityThreads: {},
    threads: {},
    tabToolThreads: {},
    apiProfiles: [],
    defaultProfileId: '',
  }
  let persisted = JSON.parse(JSON.stringify(savedState))
  const config = {
    store: { codexAgent: savedState },
    save: async () => { persisted = JSON.parse(JSON.stringify(savedState)) },
  }
  const codexStub = { client: Object.assign(new (require('node:events').EventEmitter)(), { isConnected: false, close () {} }) }
  const zone = { run: fn => fn() }
  const tabTools = { releaseOwner () {}, controls$: { value: [] } }
  const factory = new AgentBackendFactory(config, codexStub, { read: async () => '' }, { getConfigPath: () => configFile })
  const panel = new CodexPanelComponent(config, codexStub, zone, {}, tabTools, factory)
  t.after(() => panel.ngOnDestroy())
  panel.cwd = f.root
  panel.loading = false

  assert.equal(panel.profileId, '')
  await panel.selectConnection('antigravity')
  assert.equal(panel.connectionError, '')
  assert.equal(panel.profileId, 'antigravity')
  assert.equal(panel.connected, true)
  assert.equal(persisted.defaultProfileId, 'antigravity')

  await panel.openModelPicker()
  await panel.selectModel('gemini-3-pro')
  assert.equal(persisted.antigravityModel, 'gemini-3-pro')
  await panel.openModelPicker()
  await panel.selectReasoningEffort('high')
  assert.equal(panel.modelError, '')
  assert.equal(panel.currentModel, 'gemini-3-pro')
  assert.equal(panel.currentReasoningEffort, 'high')
  assert.equal(persisted.defaultProfileId, 'antigravity')
  assert.equal(persisted.antigravityModel, 'gemini-3-pro')
  assert.equal(persisted.antigravityReasoningEffort, 'high')

  // Simulate a fresh restart reading only persisted configuration.
  const restartedConfig = { store: { codexAgent: JSON.parse(JSON.stringify(persisted)) }, save: async () => {} }
  const restartedFactory = new AgentBackendFactory(restartedConfig, codexStub, { read: async () => '' }, { getConfigPath: () => configFile })
  const restarted = new CodexPanelComponent(restartedConfig, codexStub, zone, {}, tabTools, restartedFactory)
  t.after(() => restarted.ngOnDestroy())
  restarted.cwd = f.root
  assert.equal(restarted.profileId, 'antigravity')
  assert.equal(restarted.antigravityMode, true)
  assert.equal(restarted.currentModel, 'gemini-3-pro')
  assert.equal(restarted.currentReasoningEffort, 'high')
  assert.equal(await restarted.reconnect(), true)
  assert.equal(restarted.profileId, 'antigravity')
  assert.equal(restarted.currentModel, 'gemini-3-pro')
  assert.equal(restarted.currentReasoningEffort, 'high')
})

test('settings allow setting Antigravity as default and select it when reopening settings', () => {
  const settings = { apiProfiles: [{ id: 'api-1', name: 'DeepSeek', provider: 'deepseek', model: 'ds' }], defaultProfileId: '' }
  let saves = 0
  const config = { store: { codexAgent: settings }, save: async () => { saves++ } }
  const component = new CodexSettingsComponent(config, {}, { run: fn => fn() })
  component.setDefault('antigravity')
  assert.equal(settings.defaultProfileId, 'antigravity')
  assert.equal(saves, 1)
  const reopened = new CodexSettingsComponent(config, {}, { run: fn => fn() })
  assert.equal(reopened.selectedProfileId, 'antigravity')
  assert.equal(reopened.antigravitySelected, true)
  assert.equal(reopened.selectedProfile, undefined)
  const template = fs.readFileSync(path.join(__dirname, '..', 'src', 'settings.pug'), 'utf8')
  const defaultSelect = template.match(/select#agent-default-profile[\s\S]*?(?=\n\s+\.settings-default)/)?.[0] || ''
  assert.match(defaultSelect, /option\(value='antigravity'\)/)
})

test('Antigravity /fast reads back speed for the current model only and restores it after one prompt', async t => {
  for (const rejectSpeed of [false, true]) {
    const f = await fixture(t, { speed: true, rejectSpeed, reply: 'Verified' }, { antigravityModel: '', antigravityReasoningEffort: '' })
    await f.agent.connect(f.settings)
    const [model, other] = await f.agent.listModels()
    assert.deepEqual(model.serviceTiers, [{ id: 'fast' }])
    assert.equal(other.serviceTiers, undefined)
    const id = await f.agent.openThread(f.root, f.settings)
    const result = done(f.agent)
    await f.agent.startTurn(id, 'Use Fast', f.root, { ...f.settings, turnSpeed: { threadId: id, model: model.model, tier: 'fast' } })
    assert.equal((await result).status, rejectSpeed ? 'failed' : 'completed')
    const captured = f.capture()
    assert.deepEqual(captured.calls.filter(c => c.method === 'session/set_config_option').map(c => c.params.value), ['fast', 'standard'])
    assert.equal(captured.prompts.length, rejectSpeed ? 0 : 1)
  }
})

test('Antigravity uses the Tabby MCP fallback without enabling unrestricted native permissions', async t => {
  const f = await fixture(t, {
    permissionChecks: [{
      id: 'perm-web',
      toolCall: { name: 'mcp_tabby_web_fetch', kind: 'other' },
      mcpCall: { name: 'web_fetch', arguments: { url: 'https://example.org/docs' } },
    }],
  }, { sandbox: 'read-only' })
  const read = t.mock.method(web, 'readWeb', async () => JSON.stringify({ content: 'PUBLIC' }))
  const approvals = []
  f.agent.on('event', e => {
    if (e.method.endsWith('/requestApproval')) {
      approvals.push(e.params.reason)
      f.agent.respond(e.id, { decision: 'decline' })
    }
  })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  for (const webPrefs of [{}, { webAutoApprove: false }, { webEnabled: false }]) {
    const result = done(f.agent)
    await f.agent.startTurn(id, 'Verify the docs', f.root, { ...f.settings, nativeWeb: { antigravity: webPrefs } })
    assert.equal((await result).status, 'completed')
    const captured = f.capture()
    assert.ok(!captured.args.includes('--dangerously-skip-permissions'))
    assert.equal(read.mock.callCount(), 1)
    if (webPrefs.webEnabled === false) {
      assert.equal(captured.clientReplies[0].result.outcome.outcome, 'cancelled')
      assert.equal(captured.mcpReplies, undefined)
    } else {
      assert.match(JSON.stringify(captured.calls), /Prefer your permitted native search/)
      assert.equal(captured.mcpReplies[0].reply.result.isError, webPrefs.webAutoApprove === false)
    }
  }
  assert.equal(approvals.length, 1)
  assert.ok(approvals[0].includes('https://example.org/docs'))
})
