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

const { WorkBuddyAgent, workbuddyProfile } = require('../src/workbuddy-agent.ts')
const {
  resolveWorkBuddyExecutable,
  inspectWorkBuddy,
  startWorkBuddyClient,
  workBuddyReasoningOptions,
  WorkBuddyAuthError,
} = require('../src/workbuddy-client.ts')
const { isNativeAuthenticationError } = require('../src/cli-auth.ts')
const { AgentStore } = require('../src/agent-store.ts')
const { AgentBackendFactory } = require('../src/agent-backend.service.ts')
const { ScheduledTasksService } = require('../src/scheduled-tasks.service.ts')
const { CodexPanelComponent } = require('../src/codex-panel.component.ts')
const { CodexSettingsComponent } = require('../src/settings.ts')
const { CodexConfigProvider } = require('../src/config.ts')
const { WorkBuddyLoginService, workBuddyLoginLaunch } = require('../src/workbuddy-login.service.ts')
const { isWorkBuddyLoginTerminal } = require('../src/workbuddy-profile.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTsLoader

async function writeLauncher (root, name, script) {
  const filename = process.platform === 'win32' ? path.join(root, `${name}.cmd`) : path.join(root, name)
  await fs.promises.mkdir(path.dirname(filename), { recursive: true })
  await fs.promises.writeFile(filename, process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
  return filename
}

async function fixture (t, scenario = {}, overrides = {}, clientOverrides = undefined) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby-workbuddy-'))
  t.after(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 }))
  const script = path.join(root, 'workbuddy-acp.cjs')
  await fs.promises.copyFile(path.join(__dirname, 'fixtures', 'workbuddy-acp.cjs'), script)
  await fs.promises.writeFile(path.join(root, 'scenario.json'), JSON.stringify(scenario))
  const executable = await writeLauncher(root, 'codebuddy', script)
  const settings = {
    workbuddyExecutable: executable,
    workbuddyModel: '',
    workbuddyReasoningEffort: '',
    workbuddyThreads: {},
    cwd: root,
    sandbox: 'workspace-write',
    approvalPolicy: 'on-request',
    goalTokenBudget: 0,
    ...overrides,
  }
  const store = new AgentStore(path.join(root, 'sessions'))
  const agent = new WorkBuddyAgent(workbuddyProfile(settings), store, executable, clientOverrides)
  t.after(() => agent.close())
  const capture = () => JSON.parse(fs.readFileSync(path.join(root, 'capture.json'), 'utf8'))
  const setScenario = next => fs.promises.writeFile(path.join(root, 'scenario.json'), JSON.stringify(next))
  return { root, script, executable, settings, store, agent, capture, setScenario }
}

const done = agent => new Promise(resolve => {
  const onEvent = event => { if (event.method === 'turn/completed') { agent.off('event', onEvent); resolve(event.params.turn) } }
  agent.on('event', onEvent)
})

test('Tabby config exposes WorkBuddy CLI, model, thought level and persistent thread fields without skip-permissions', () => {
  const settings = new CodexConfigProvider().defaults.codexAgent
  assert.equal(settings.workbuddyExecutable, '')
  assert.equal(settings.workbuddyModel, '')
  assert.equal(settings.workbuddyReasoningEffort, '')
  assert.deepEqual(settings.workbuddyThreads, { __nonStructural: true })
  assert.equal('workbuddySkipPermissions' in settings, false)
})

test('resolveWorkBuddyExecutable supports codebuddy/cbc aliases, PATH priority, official dirs, npm dirs, spaces, and strict custom selectors', async t => {
  const f = await fixture(t)
  const pathDir = path.join(f.root, 'path bin')
  const home = path.join(f.root, 'User Home')
  const localBin = path.join(home, '.local', 'bin')
  const npmBin = path.join(home, '.npm-global', 'bin')
  await fs.promises.mkdir(pathDir, { recursive: true })
  await fs.promises.mkdir(localBin, { recursive: true })
  await fs.promises.mkdir(npmBin, { recursive: true })

  // POSIX: ~/.local/bin fallback when PATH is empty, then PATH wins over ~/.local/bin, cbc alias supported.
  const localCodebuddy = path.join(localBin, 'codebuddy')
  await fs.promises.writeFile(localCodebuddy, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const posixCtx = { platform: 'linux', paths: path, home, cwd: f.root, env: { PATH: pathDir } }
  assert.equal(resolveWorkBuddyExecutable('', posixCtx), localCodebuddy)
  assert.equal(resolveWorkBuddyExecutable('codebuddy', posixCtx), localCodebuddy)

  const pathCbc = path.join(pathDir, 'cbc')
  await fs.promises.writeFile(pathCbc, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  assert.equal(resolveWorkBuddyExecutable('', posixCtx), pathCbc, 'PATH takes precedence over ~/.local/bin')
  assert.equal(resolveWorkBuddyExecutable('cbc', posixCtx), pathCbc)

  const pathCodebuddy = path.join(pathDir, 'codebuddy')
  await fs.promises.writeFile(pathCodebuddy, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  assert.equal(resolveWorkBuddyExecutable('', posixCtx), pathCodebuddy, 'codebuddy beats cbc in the same PATH directory')

  // npm fallback on POSIX when neither PATH nor ~/.local/bin has it.
  await fs.promises.rm(pathDir, { recursive: true, force: true })
  await fs.promises.rm(localBin, { recursive: true, force: true })
  const npmCbc = path.join(npmBin, 'cbc')
  await fs.promises.writeFile(npmCbc, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  assert.equal(resolveWorkBuddyExecutable('', posixCtx), npmCbc)
  assert.equal(resolveWorkBuddyExecutable(`"${npmCbc}"`, posixCtx), npmCbc)

  // Custom command name searches PATH only; missing explicit path fails without falling back.
  assert.throws(() => resolveWorkBuddyExecutable('custom-wb', posixCtx), /找不到 WorkBuddy CLI/)
  assert.throws(() => resolveWorkBuddyExecutable(path.join(f.root, 'missing dir', 'codebuddy'), posixCtx), /找不到 WorkBuddy CLI/)

  // Windows: PATH -> %LOCALAPPDATA%\codebuddy\bin -> %APPDATA%\npm, supporting spaces and .cmd/.exe.
  const localAppData = path.join(f.root, 'Local AppData')
  const appData = path.join(f.root, 'Roaming AppData')
  const winOfficial = path.join(localAppData, 'codebuddy', 'bin', 'codebuddy.exe')
  const winNpm = path.join(appData, 'npm', 'cbc.cmd')
  for (const file of [winOfficial, winNpm]) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    await fs.promises.writeFile(file, '')
  }
  const winCtx = {
    platform: 'win32',
    paths: path,
    home,
    cwd: f.root,
    env: { Path: path.join(f.root, 'empty'), LocalAppData: localAppData, AppData: appData },
  }
  assert.equal(resolveWorkBuddyExecutable('', winCtx), winOfficial)
  assert.equal(resolveWorkBuddyExecutable('cbc', winCtx), winNpm)
  const winPathExe = path.join(f.root, 'Program Path', 'codebuddy.cmd')
  await fs.promises.mkdir(path.dirname(winPathExe), { recursive: true })
  await fs.promises.writeFile(winPathExe, '')
  assert.equal(resolveWorkBuddyExecutable('', { ...winCtx, env: { ...winCtx.env, Path: `"${path.dirname(winPathExe)}"` } }), winPathExe)
  assert.equal(resolveWorkBuddyExecutable(`"${winPathExe}"`, winCtx), winPathExe)
})

test('WorkBuddy refreshes default executable on each launch and retries once on proven pre-initialize spawn ENOENT without replay', async t => {
  const f = await fixture(t, { reply: 'Refreshed binary ok' })
  const dirA = path.join(f.root, 'install-a')
  const dirB = path.join(f.root, 'install-b')
  const binA = await writeLauncher(dirA, 'codebuddy', f.script)
  const binB = await writeLauncher(dirB, 'codebuddy', f.script)
  let current = binA
  let resolveCalls = 0
  const agent = new WorkBuddyAgent(
    workbuddyProfile({ ...f.settings, workbuddyExecutable: '' }),
    f.store,
    '',
    { resolveExecutable: () => { resolveCalls++; return current } },
  )
  t.after(() => agent.close())

  await agent.connect({ ...f.settings, workbuddyExecutable: '' })
  const id = await agent.openThread(f.root, f.settings)

  // Swap installation between connect and turn; agent re-resolves without holding stale path.
  current = binB
  const first = done(agent)
  await agent.startTurn(id, 'Use updated binary', f.root, f.settings)
  assert.equal((await first).status, 'completed')
  assert.ok(resolveCalls >= 2)

  // Proven pre-initialize spawn ENOENT race: first resolved path disappears before spawn, retry resolves binB once.
  const stalePath = path.join(f.root, 'disappeared', 'codebuddy')
  let attempts = 0
  const started = await startWorkBuddyClient({
    configured: '',
    cwd: f.root,
    resolveExecutable: () => (attempts++ === 0 ? stalePath : binB),
  })
  try {
    assert.equal(attempts, 2)
    assert.equal(started.executable, binB)
    assert.equal(started.info.protocolVersion, 1)
  } finally {
    // Windows holds the fixture directory open while the ACP child uses it as cwd.
    await started.client.close()
  }

  // Explicit custom path must NOT retry on ENOENT.
  let explicitAttempts = 0
  await assert.rejects(startWorkBuddyClient({
    configured: stalePath,
    cwd: f.root,
    resolveExecutable: () => { explicitAttempts++; return stalePath },
  }), error => error.code === 'ENOENT')
  assert.equal(explicitAttempts, 1)
})

test('WorkBuddy keeps login, narrows tools and loads system instructions from a private file', async t => {
  const previousMarker = process.env.WORKBUDDY_LOGIN_MARKER
  process.env.WORKBUDDY_LOGIN_MARKER = 'native-login-preserved'
  t.after(() => {
    if (previousMarker === undefined) delete process.env.WORKBUDDY_LOGIN_MARKER
    else process.env.WORKBUDDY_LOGIN_MARKER = previousMarker
  })

  const f = await fixture(t)
  await f.agent.connect(f.settings)
  assert.equal(f.agent.runtimeInfo, 'WorkBuddy ACP')
  const probe = f.capture()
  assert.equal(probe.env.CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS, '1')
  assert.equal(probe.env.CODEBUDDY_DEFER_TOOL_LOADING, '0')
  assert.equal(probe.env.WORKBUDDY_LOGIN_MARKER, 'native-login-preserved')
  assert.deepEqual(probe.args, ['--acp', '--agent', 'cli', '--tools', '', '--strict-mcp-config',
    '--permission-mode', 'default', '--setting-sources', 'user', '--settings', '{"disableAllHooks":true}'])
  assert.deepEqual(probe.calls.map(call => call.method), ['initialize', 'session/new'])
  assert.deepEqual(probe.prompts, [])

  await f.setScenario({ rejectSettingsFlag: true })
  await assert.rejects(inspectWorkBuddy(f.executable, f.root), /unknown option.*--settings/i)
  assert.ok(f.capture().args.includes('--settings'))

  await f.setScenario({ reply: 'System instructions applied' })
  const id = await f.agent.openThread(f.root, f.settings)
  const turn = done(f.agent)
  await f.agent.startTurn(id, 'Check the system instructions', f.root, f.settings)
  assert.equal((await turn).status, 'completed')
  const capture = f.capture()
  const promptPath = capture.args[capture.args.indexOf('--system-prompt-file') + 1]
  assert.ok(path.isAbsolute(promptPath))
  assert.equal(capture.systemIncludesInstructions, true)
  assert.equal(capture.systemIncludesTaskReport, true)
  if (process.platform !== 'win32') assert.equal(capture.systemMode, 0o600)
  assert.equal(fs.existsSync(promptPath), false)
  const request = JSON.parse(capture.prompts[0].prompt[0].text)
  assert.equal(request.latestRequest.content, 'Check the system instructions')
})

test('WorkBuddy classifies RPC -32000 data.category=auth without mislabeling process, path, protocol or internal errors', async t => {
  const f = await fixture(t, { loggedIn: false, authMessage: 'Sign in required' })
  await assert.rejects(f.agent.connect(f.settings), error => {
    assert.ok(error instanceof WorkBuddyAuthError)
    assert.equal(error instanceof WorkBuddyAuthError, true)
    assert.equal(isNativeAuthenticationError(error), true)
    return true
  })
  assert.equal(f.agent.isConnected, false)

  await f.setScenario({ nonAuthRpcError: true })
  await assert.rejects(f.agent.connect(f.settings), error => {
    assert.equal(error instanceof WorkBuddyAuthError, false)
    assert.equal(isNativeAuthenticationError(error), false)
    assert.match(error.message, /Internal workspace failure/)
    return true
  })

  await f.setScenario({ protocolVersion: 2 })
  await assert.rejects(f.agent.connect(f.settings), error => {
    assert.equal(error instanceof WorkBuddyAuthError, false)
    assert.equal(isNativeAuthenticationError(error), false)
    assert.match(error.message, /协议版本 1/)
    return true
  })

  await f.setScenario({ exitBeforeInit: true, exitMessage: 'segfault' })
  await assert.rejects(f.agent.connect(f.settings), error => {
    assert.equal(error instanceof WorkBuddyAuthError, false)
    assert.equal(isNativeAuthenticationError(error), false)
    assert.match(error.message, /segfault/)
    return true
  })
})

test('WorkBuddy distinguishes model quota, credentials, access, rate limits and unknown failures without exposing provider data', async t => {
  const f = await fixture(t)
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const scenarios = [
    [{ statusCode: 429, type: 'insufficient_quota' }, /模型额度不足/],
    [{ statusCode: 401, message: 'No API key configured' }, /缺少 API Token/],
    [{ statusCode: 401, code: 'invalid_api_key' }, /API Token 无效或已过期/],
    [{ statusCode: 401, message: 'Missing or invalid API key' }, /模型鉴权失败/],
    [{ statusCode: 401 }, /模型鉴权失败/],
    [{ statusCode: 404, code: 'model_not_found' }, /模型不可用/],
    [{ statusCode: 429 }, /触发请求限流/],
    [{ statusCode: 503, details: 'apiKey=fixture-secret-token', headers: { Authorization: 'fixture-secret-header' } }, /无法确认 Token 或额度状态/],
  ]
  for (const [promptError, expected] of scenarios) {
    await f.setScenario({ promptError: { ...promptError, requestId: 'fixture-request-1' } })
    const finished = done(f.agent)
    await f.agent.startTurn(id, 'Check the selected model', f.root, f.settings)
    const turn = await finished
    assert.equal(turn.status, 'failed')
    assert.equal(turn.error.code, 'workbuddy_model_error')
    assert.match(turn.error.message, expected)
    assert.equal(turn.error.additionalDetails, `ACP session/prompt · RPC -32603 · HTTP ${promptError.statusCode} · request ID fixture-request-1`)
    assert.doesNotMatch(JSON.stringify(turn.error), /fixture-secret/)
    assert.equal(f.capture().prompts.length, 1)
    assert.equal(f.capture().cancelled.length, 0)
  }
})

test('login uses an ephemeral local terminal and focuses it for concurrent requests', async t => {
  const f = await fixture(t)
  const { Subject } = require('rxjs')
  const opened = [], focused = [], profiles = []
  const app = {
    openNewTabRaw ({ inputs }) {
      const tab = { ...inputs, destroyed$: new Subject() }
      opened.push(tab)
      return tab
    },
    selectTab: tab => focused.push(tab),
  }
  const login = new WorkBuddyLoginService(app, {
    async newTabParametersForProfile (profile) { profiles.push(profile); return { inputs: { profile } } },
  })

  await login.open(f.executable, f.root, () => false)
  assert.equal(opened.length, 0, 'ignore a stale auth warning')
  await Promise.all([login.open(f.executable, f.root), login.open(f.executable, f.root)])
  assert.equal(opened.length, 1)
  assert.deepEqual(focused, opened)
  assert.equal(profiles[0].type, 'local')
  assert.equal(profiles[0].options.cwd, f.root)
  assert.equal(profiles[0].options.runAsAdministrator, false)
  assert.deepEqual(workBuddyLoginLaunch('/opt/Official CLI/cbc', 'linux'), { command: '/opt/Official CLI/cbc', args: [] })
  const batch = workBuddyLoginLaunch("C:\\User's tools\\cbc.cmd", 'win32', { SystemRoot: 'D:\\Windows' })
  assert.match(batch.command, /^D:\\Windows\\.+\\powershell\.exe$/)
  assert.equal(Buffer.from(batch.args[3], 'base64').toString('utf16le'), "& 'C:\\User''s tools\\cbc.cmd'")
  assert.equal(isWorkBuddyLoginTerminal(opened[0]), true)
  assert.equal(await opened[0].getRecoveryToken(), null)
  opened[0].destroyed$.next()
  await login.open(f.executable, f.root)
  assert.equal(opened.length, 2)
})

test('WorkBuddy selects models from advertised configOptions or legacy models without name inference, and validates before prompting', async t => {
  // Default blank preserves custom-local:tabby-smoke without calling set_config_option.
  const f = await fixture(t, { reply: 'Default model ok' })
  await f.agent.connect(f.settings)
  const catalog = await f.agent.listModels()
  assert.deepEqual(catalog.map(m => m.model), ['custom-local:tabby-smoke', 'glm-4.7-workbuddy'])
  assert.equal(catalog[0].isDefault, true)
  assert.equal(catalog[0].defaultReasoningEffort, 'enabled')
  assert.deepEqual(catalog[0].supportedReasoningEfforts.map(e => e.reasoningEffort), ['enabled', 'disabled'])
  assert.deepEqual(catalog[1].supportedReasoningEfforts, [], 'must not infer thought levels from model name')

  const id = await f.agent.openThread(f.root, f.settings)
  const defaultTurn = done(f.agent)
  await f.agent.startTurn(id, 'Keep CLI default', f.root, f.settings)
  assert.equal((await defaultTurn).status, 'completed')
  assert.equal(f.capture().calls.some(c => c.method === 'session/set_config_option' || c.method === 'session/set_model'), false)

  // Explicit model & thought_level call session/set_config_option.
  f.settings.workbuddyModel = 'glm-4.7-workbuddy'
  f.settings.workbuddyReasoningEffort = 'disabled'
  const configuredTurn = done(f.agent)
  await f.agent.startTurn(id, 'Switch model and thought', f.root, f.settings)
  assert.equal((await configuredTurn).status, 'completed')
  assert.deepEqual(
    f.capture().calls.filter(c => c.method === 'session/set_config_option').map(c => [c.params.configId, c.params.value]),
    [['model', 'glm-4.7-workbuddy'], ['thought_level', 'disabled']],
  )

  // Invalid explicit model rejected before prompt; prior session ID preserved.
  const savedBefore = (await f.store.load(id)).workbuddySession
  f.settings.workbuddyModel = 'nonexistent-model'
  f.settings.workbuddyReasoningEffort = ''
  const invalidTurn = done(f.agent)
  await f.agent.startTurn(id, 'Must not send', f.root, f.settings)
  const failed = await invalidTurn
  assert.equal(failed.status, 'failed')
  assert.match(failed.error.message, /nonexistent-model/)
  assert.deepEqual(f.capture().prompts, [])
  assert.deepEqual((await f.store.load(id)).workbuddySession, savedBefore)

  // Legacy models fallback uses session/set_model ONLY when no configOptions model selector exists.
  const legacy = await fixture(t, { legacyModelsOnly: true, reply: 'Legacy ok' }, { workbuddyModel: 'legacy-model-b' })
  await legacy.agent.connect(legacy.settings)
  const legacyCatalog = await legacy.agent.listModels()
  assert.deepEqual(legacyCatalog.map(m => m.model), ['custom-local:tabby-smoke', 'legacy-model-b'])
  const legacyId = await legacy.agent.openThread(legacy.root, legacy.settings)
  const legacyTurn = done(legacy.agent)
  await legacy.agent.startTurn(legacyId, 'Use legacy set_model', legacy.root, legacy.settings)
  assert.equal((await legacyTurn).status, 'completed')
  assert.deepEqual(legacy.capture().calls.filter(c => c.method === 'session/set_model').map(c => c.params.modelId), ['legacy-model-b'])

  // Explicit thought_level without thought_level configOption fails cleanly (no name mangling).
  legacy.settings.workbuddyReasoningEffort = 'high'
  const badEffort = done(legacy.agent)
  await legacy.agent.startTurn(legacyId, 'Must reject effort', legacy.root, legacy.settings)
  assert.equal((await badEffort).status, 'failed')
  assert.deepEqual(legacy.capture().prompts, [])
})

test('WorkBuddy settings load only the selected model’s advertised reasoning choices and keep saved values', async t => {
  const f = await fixture(t, { alternateModelThought: true }, { workbuddyModel: 'glm-4.7-workbuddy', workbuddyReasoningEffort: 'disabled', defaultProfileId: 'workbuddy' })
  const config = { store: { codexAgent: f.settings }, save: async () => {} }
  const component = new CodexSettingsComponent(config, {}, { run: fn => fn() })
  t.after(() => component.ngOnDestroy())
  const defaults = await workBuddyReasoningOptions(f.executable, f.root, '')
  assert.deepEqual(defaults.options.map(item => item.value), ['enabled', 'disabled'])

  await component.loadWorkBuddyReasoning()
  assert.deepEqual(component.workBuddyReasoning.map(item => item.value), ['adaptive'])
  assert.equal(component.workBuddySavedReasoningUnavailable, true)
  assert.equal(f.settings.workbuddyReasoningEffort, 'disabled', 'keep older configured values until the user chooses')
  assert.deepEqual(f.capture().calls.find(call => call.method === 'session/set_config_option').params, { sessionId: 'wb-session-1', configId: 'model', value: 'glm-4.7-workbuddy' })
  assert.deepEqual(f.capture().prompts, [])

  await f.setScenario({ noThoughtOption: true })
  await component.loadWorkBuddyReasoning()
  assert.deepEqual(component.workBuddyReasoning, [])
  assert.equal(component.workBuddyReasoningError, '')
  assert.match(fs.readFileSync(path.join(__dirname, '../src/settings.pug'), 'utf8'), /select#workbuddy-effort\.form-control/)
})

test('the WorkBuddy sidebar keeps the saved model until an incompatible effort is changed explicitly', async t => {
  const f = await fixture(t, { alternateModelThought: true }, { workbuddyModel: 'custom-local:tabby-smoke', workbuddyReasoningEffort: 'disabled' })
  await f.agent.connect(f.settings)
  let saves = 0
  const config = { store: { codexAgent: f.settings }, save: async () => { saves++ } }
  const panel = new CodexPanelComponent(config, f.agent, { run: fn => fn() }, {}, { releaseOwner () {} })
  t.after(() => panel.ngOnDestroy())
  panel.cwd = f.root
  panel.profileId = panel.selectedConnectionId = 'workbuddy'
  panel.loading = false
  await panel.openModelPicker()
  const preview = panel.previewModel('glm-4.7-workbuddy')
  await panel.selectModel('glm-4.7-workbuddy')
  assert.equal(panel.effortLoading, false, 'model selection waits for the in-flight preview')
  await preview
  assert.equal(saves, 0)
  assert.equal(f.settings.workbuddyModel, 'custom-local:tabby-smoke')
  assert.equal(f.settings.workbuddyReasoningEffort, 'disabled')
  assert.equal(panel.effortModel.model, 'glm-4.7-workbuddy')
  assert.match(panel.modelError, /服务商默认/)
  assert.deepEqual(f.capture().prompts, [])
  await panel.selectReasoningEffort('')
  assert.equal(saves, 1)
  assert.equal(f.settings.workbuddyModel, 'glm-4.7-workbuddy')
  assert.equal(f.settings.workbuddyReasoningEffort, '')
  assert.deepEqual(f.capture().prompts, [])
})

test('WorkBuddy keeps ACP context snapshots separate from token totals and older history', async t => {
  const f = await fixture(t, { contextUpdates: [
    { used: 24000, size: 200000, cost: { amount: 22, currency: '' } },
    { used: 10, size: 1000, _meta: { 'codebuddy.ai/memberEvent': 'subagent' } },
  ] })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const usage = async () => (await f.agent.request('thread/read', { threadId: id })).thread.tokenUsage
  const legacy = await f.store.load(id)
  legacy.lastInputTokens = 999
  await f.store.save(legacy)
  await f.agent.resumeThread(id, f.root, f.settings)
  assert.equal((await usage()).last, null)
  const first = done(f.agent)
  await f.agent.startTurn(id, 'Read context', f.root, f.settings)
  assert.equal((await first).status, 'completed')
  assert.deepEqual(await usage(), { last: { totalTokens: 24000 }, modelContextWindow: 200000, total: { totalTokens: 0 } })
  await f.setScenario({ contextUpdates: [{ used: 0, size: 0 }], usage: { inputTokens: 61, outputTokens: 39, totalTokens: 100 } })
  const second = done(f.agent)
  await f.agent.startTurn(id, 'Refresh context', f.root, f.settings)
  assert.equal((await second).status, 'completed')
  assert.deepEqual(await usage(), { last: { totalTokens: 0 }, modelContextWindow: null, total: { totalTokens: 100 } })
  await f.setScenario({ usage: { totalTokens: 80 } })
  const third = done(f.agent)
  await f.agent.startTurn(id, 'Turn without a snapshot', f.root, f.settings)
  assert.equal((await third).status, 'completed')
  assert.deepEqual(await usage(), { last: null, modelContextWindow: null, total: { totalTokens: 180 } })
})

test('WorkBuddy streams current session, de-dups resumed history, handles max_tokens as unfinished with cursor persistence, and separates history on fresh session', async t => {
  const f = await fixture(t, { reply: 'First answer.', replayHistory: true, crossSessionUpdate: true, mcpBeforePrompt: true })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)

  // Turn 1 with text + image attachment, no usage reported.
  const t1 = done(f.agent)
  await f.agent.startTurn(id, 'Inspect first shot', f.root, f.settings, '', [
    { kind: 'image', name: 'shot.png', mime: 'image/png', data: 'iVBORw0KGgo=' },
    { kind: 'text', name: 'note.txt', text: 'first-note-body' },
  ])
  assert.equal((await t1).status, 'completed')
  assert.equal((await f.store.load(id)).totalTokens, 0, 'absent usage stays zero')

  // Turn 2 resumes via session/load (real 2.189.0 has loadSession=true, no resume), ignores replayHistory & crossSessionUpdate, rejects prePromptMcp.
  const t2 = done(f.agent)
  await f.agent.startTurn(id, 'Second request', f.root, f.settings)
  const t2Result = await t2
  assert.equal(t2Result.status, 'completed')
  const secondCapture = f.capture()
  assert.ok(secondCapture.calls.some(c => c.method === 'session/load'))
  assert.match(secondCapture.prePromptMcp.error.message, /停止或失败/)
  const secondPromptPayload = JSON.parse(secondCapture.prompts[0].prompt[0].text)
  assert.equal(secondPromptPayload.latestRequest.content, 'Second request')
  assert.equal(secondPromptPayload.history, undefined, 'resumed session does not duplicate earlier messages')
  assert.doesNotMatch(JSON.stringify(secondCapture.prompts[0]), /iVBORw0KGgo=|first-note-body|Inspect first shot/)
  const storedAfterT2 = await f.store.load(id)
  assert.doesNotMatch(JSON.stringify(storedAfterT2.turns), /replayed history chunk|foreign session text/)

  // Turn 3 ends with stopReason=max_tokens -> unfinished, keeps native binding with advanced cursor so Turn 3 input is not resent!
  await f.setScenario({ reply: 'Partial output...', stopReason: 'max_tokens', usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 } })
  const t3 = done(f.agent)
  await f.agent.startTurn(id, 'Third long prompt', f.root, f.settings)
  const t3Result = await t3
  assert.equal(t3Result.status, 'failed')
  assert.equal(t3Result.terminationReason, 'unfinished')
  const storedAfterT3 = await f.store.load(id)
  assert.equal(storedAfterT3.totalTokens, 30, 'optional usage recorded when present')
  assert.equal(storedAfterT3.workbuddySession.id, storedAfterT2.workbuddySession.id)

  // Turn 4 resumes same session; Turn 3's submitted prompt is NOT resent as live request.
  await f.setScenario({ reply: 'Fourth complete.' })
  const t4 = done(f.agent)
  await f.agent.startTurn(id, 'Fourth follow-up', f.root, f.settings)
  assert.equal((await t4).status, 'completed')
  const fourthPayload = JSON.parse(f.capture().prompts[0].prompt[0].text)
  assert.equal(fourthPayload.latestRequest.content, 'Fourth follow-up')
  assert.doesNotMatch(JSON.stringify(fourthPayload), /Third long prompt/)

  // An uncertain crash keeps the prior acknowledged binding. An older CLI without loading receives the history as reference data on the next turn.
  await f.setScenario({ crashOnPrompt: true })
  const t5 = done(f.agent)
  await f.agent.startTurn(id, 'Fifth crashed command', f.root, f.settings)
  assert.equal((await t5).status, 'failed')
  assert.equal((await f.store.load(id)).workbuddySession.id, storedAfterT3.workbuddySession.id)

  await f.setScenario({ reply: 'Recovered cleanly.', loadSession: false })
  const t6 = done(f.agent)
  await f.agent.startTurn(id, 'Sixth fresh request', f.root, f.settings)
  assert.equal((await t6).status, 'completed')
  const sixthCapture = f.capture()
  assert.ok(sixthCapture.calls.some(c => c.method === 'session/new'))
  assert.equal(sixthCapture.calls.some(c => c.method === 'session/load'), false)
  const sixthPayload = JSON.parse(sixthCapture.prompts[0].prompt[0].text)
  assert.equal(sixthPayload.latestRequest.content, 'Sixth fresh request')
  assert.ok(Array.isArray(sixthPayload.history) && sixthPayload.history.some(m => m.content.includes('Fifth crashed command')))
  assert.match(sixthPayload.notice, /never replay/i)
})

test('WorkBuddy prefers session/resume when advertised and gates HTTP MCP on advertised capability', async t => {
  const f = await fixture(t, { resumeCapability: true, reply: 'Resumed ok' })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  const t1 = done(f.agent)
  await f.agent.startTurn(id, 'First', f.root, f.settings)
  assert.equal((await t1).status, 'completed')
  const t2 = done(f.agent)
  await f.agent.startTurn(id, 'Second', f.root, f.settings)
  assert.equal((await t2).status, 'completed')
  assert.ok(f.capture().calls.some(c => c.method === 'session/resume'))

  // Without advertised HTTP MCP capability, turn fails before starting bridge or sending prompt.
  await f.setScenario({ httpMcp: false })
  const t3 = done(f.agent)
  await f.agent.startTurn(id, 'Requires HTTP MCP', f.root, f.settings)
  const failed = await t3
  assert.equal(failed.status, 'failed')
  assert.match(failed.error.message, /HTTP MCP/)
  assert.deepEqual(f.capture().prompts, [])
})

test('WorkBuddy strictly approves only reliably identified session-scoped Tabby MCP tools with allow_once, denies title-only/native/other requests, and enforces Tabby approvals', async t => {
  const f = await fixture(t, {
    permissionChecks: [
      {
        id: 'perm-goal',
        toolCall: { _meta: { 'codebuddy.ai/toolName': 'mcp__tabby__agent_goal_update' } },
        mcpCall: { name: 'agent_goal_update', arguments: { status: 'complete', evidence: 'Verified via Tabby MCP' } },
      },
      {
        id: 'perm-title-only',
        toolCall: { kind: 'other', title: 'Run mcp__tabby__agent_goal_update' },
      },
      {
        id: 'perm-native-kind',
        toolCall: { name: 'mcp__tabby__list_tabs', kind: 'execute', title: 'Spoofed execute' },
      },
      {
        id: 'perm-other-mcp',
        toolCall: { name: 'mcp__other__list_tabs', kind: 'other', title: 'Other MCP' },
      },
      {
        id: 'perm-wrong-session',
        sessionId: 'other-session',
        toolCall: { name: 'mcp__tabby__list_tabs', kind: 'other' },
      },
      {
        id: 'perm-readonly-mutation',
        toolCall: { name: 'mcp__tabby__send_input', kind: 'other' },
      },
      {
        id: 'perm-no-allow-once',
        toolCall: { name: 'mcp__tabby__list_tabs', kind: 'other' },
        options: [{ optionId: 'always', name: 'Allow always', kind: 'allow_always' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
      },
    ],
  }, { sandbox: 'read-only' })

  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'Verify strict permissions', 0)
  const turn = done(f.agent)
  await f.agent.startTurn(id, 'Verify strict permissions', f.root, f.settings)
  assert.equal((await turn).status, 'completed')
  assert.equal((await f.agent.getGoal(id)).status, 'complete')
  assert.deepEqual(f.capture().clientReplies.map(reply => [reply.id, reply.result]), [
    ['perm-goal', { outcome: { outcome: 'selected', optionId: 'allow' } }],
    ['perm-title-only', { outcome: { outcome: 'cancelled' } }],
    ['perm-native-kind', { outcome: { outcome: 'cancelled' } }],
    ['perm-other-mcp', { outcome: { outcome: 'cancelled' } }],
    ['perm-wrong-session', { outcome: { outcome: 'cancelled' } }],
    ['perm-readonly-mutation', { outcome: { outcome: 'cancelled' } }],
    ['perm-no-allow-once', { outcome: { outcome: 'cancelled' } }],
  ])

  // Even when ACP allows a Tabby mutation tool with allow_once, Tabby's approval policy still gates execution.
  const f2 = await fixture(t, {
    permissionChecks: [
      {
        id: 'perm-send',
        toolCall: { name: 'mcp__tabby__send_input', kind: 'other' },
        mcpCall: { name: 'send_input', arguments: { tabId: 'tab-1', text: 'printf fixture', submit: true } },
      },
      {
        id: 'perm-blocked',
        toolCall: { name: 'mcp__tabby__agent_goal_update', kind: 'other' },
        mcpCall: { name: 'agent_goal_update', arguments: { status: 'blocked', evidence: 'User rejected' } },
      },
    ],
  }, { sandbox: 'workspace-write', approvalPolicy: 'on-request' })
  await f2.agent.connect(f2.settings)
  const id2 = await f2.agent.openThread(f2.root, f2.settings)
  await f2.agent.setGoal(id2, 'Run command', 0)
  let approvals = 0
  let toolExecs = 0
  f2.agent.on('event', event => {
    if (event.method === 'item/commandExecution/requestApproval') {
      approvals++
      assert.match(event.params.reason, /WorkBuddy/)
      f2.agent.respond(event.id, { decision: 'decline' })
    } else if (event.method === 'item/tool/call') {
      toolExecs++
      f2.agent.respond(event.id, { success: true })
    }
  })
  const turn2 = done(f2.agent)
  await f2.agent.startTurn(id2, 'Run command', f2.root, f2.settings)
  assert.equal((await turn2).status, 'completed')
  assert.equal(approvals, 1)
  assert.equal(toolExecs, 0)
  assert.match(f2.capture().mcpReplies[0].reply.result.content[0].text, /用户拒绝/)
})

test('WorkBuddy requests one tool-free final report for the whole task when the first reply is missing or only progress', async t => {
  const observations = ['Build succeeded', 'One test failed']
  const permissionChecks = observations.map((_, index) => ({
    id: `perm-read-${index}`,
    toolCall: { name: 'mcp__tabby__read_tab', kind: 'other' },
    mcpCall: { name: 'read_tab', arguments: { tabId: `tab-${index}` } },
  }))
  const f = await fixture(t, { permissionChecks })
  await f.agent.connect(f.settings)
  let calls = 0
  const delivered = []
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') {
      calls++
      const index = Number(event.params.arguments.tabId.slice(4))
      f.agent.respond(event.id, { success: true, contentItems: [{ text: observations[index] }] })
    }
    if (event.method === 'item/agentMessage/delta') delivered.push(event.params.delta)
  })
  const report = 'The build succeeded. One test failed, so validation is incomplete.'
  const scenarios = [
    { reply: '', reportReply: report, loadSession: false, status: 'completed' },
    { reply: 'I checked the output.', reportReply: report, status: 'completed' },
    { reply: '## Task result\n\n' + report, status: 'completed', hasReport: true },
    { reply: '## Task result\n', reportReply: '', status: 'failed' },
    { reply: '', reportReply: '## Task result\n', status: 'failed' },
    { reply: '', stopReason: 'max_tokens', status: 'failed', incomplete: true },
  ]
  for (const [index, scenario] of scenarios.entries()) {
    await f.setScenario({ permissionChecks, preamble: 'I will build and test.', ...scenario })
    const id = await f.agent.openThread(f.root, f.settings)
    const finished = done(f.agent)
    await f.agent.startTurn(id, 'Build and run the tests', f.root, f.settings)
    const outcome = await finished
    assert.equal(outcome.status, scenario.status)
    const session = await f.store.load(id)
    const items = session.turns.at(-1).items
    const reports = items.filter(item => item.type === 'agentMessage' && item.text.includes(report))
    assert.equal(reports.length, scenario.status === 'completed' ? 1 : 0)
    assert.deepEqual(items.filter(item => item.type === 'commandExecution').map(item => item.aggregatedOutput).sort(), [...observations].sort())
    assert.equal(calls, (index + 1) * observations.length, 'operations execute once per task')
    const capture = f.capture()
    assert.equal(capture.prompts.length, 1)
    const prompt = JSON.parse(capture.prompts[0].prompt[0].text)
    assert.equal(capture.systemIncludesTaskReport, true)
    if (scenario.hasReport || scenario.incomplete) {
      assert.equal(capture.systemRequestsFinalAnswer, true)
      assert.equal(prompt.latestRequest.content, 'Build and run the tests')
    } else {
      assert.match(prompt.latestRequest.content, /entire task/)
      const sessionRequest = capture.calls.find(call => ['session/new', 'session/load'].includes(call.method))
      assert.deepEqual(sessionRequest.params.mcpServers, [])
      assert.deepEqual(capture.clientReplies, [{ jsonrpc: '2.0', id: 'report-permission', result: { outcome: { outcome: 'cancelled' } } }])
      if (scenario.loadSession === false) {
        for (const evidence of ['Build and run the tests', ...observations]) assert.ok(prompt.history.some(message => message.content.includes(evidence)))
      } else {
        assert.equal(sessionRequest.method, 'session/load')
        assert.equal(prompt.history, undefined)
      }
    }
    if (scenario.status === 'failed') assert.equal(outcome.terminationReason, 'unfinished')
    if (scenario.reportReply === '## Task result\n') assert.equal(session.workbuddySession.messageCount, session.messages.length - 1)
    assert.equal(items.some(item => item.type === 'agentMessage' && item.text.includes('did not provide a final report')), scenario.status === 'failed' && !scenario.incomplete)
  }
  assert.equal(delivered.filter(text => text === report).length, 2)
})

test('WorkBuddy waits for the active goal to end before requesting its task report', async t => {
  const report = 'The active terminal was verified and the goal was completed.'
  const f = await fixture(t, {
    permissionChecks: [{
      id: 'perm-list', toolCall: { name: 'mcp__tabby__list_tabs', kind: 'other' },
      mcpCall: { name: 'list_tabs', arguments: {} },
    }],
    goalContinuationChecks: [{
      id: 'perm-goal', toolCall: { name: 'mcp__tabby__agent_goal_update', kind: 'other' },
      mcpCall: { name: 'agent_goal_update', arguments: { status: 'complete', evidence: 'One terminal found and verified' } },
    }],
    reply: '',
    reportReply: report,
  })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.root, f.settings)
  await f.agent.setGoal(id, 'Verify the active terminal', 0)
  const events = []
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') {
      events.push(event.params.tool)
      f.agent.respond(event.id, { success: true, contentItems: [{ text: 'One terminal found' }] })
    }
    if (event.method === 'thread/goal/updated') events.push(event.params.goal.status)
    if (event.method === 'item/agentMessage/delta') events.push(event.params.delta)
  })
  const finished = done(f.agent)
  await f.agent.startTurn(id, 'Verify the active terminal', f.root, f.settings)
  assert.equal((await finished).status, 'completed')
  assert.deepEqual(events, ['list_tabs', 'complete', report])
  const saved = await f.store.load(id)
  assert.equal(saved.totalTokens, 12)
  assert.equal(saved.goal.usedTokens, 12)
  assert.match(f.capture().prompts[0].prompt[0].text, /Recorded goal status: complete/)
})

test('WorkBuddy cancellation cancels pending Tabby approval, enforces deadline cleanup, and preserves session lock isolation', async t => {
  const f = await fixture(t, {
    callToolAndHang: { name: 'send_input', arguments: { tabId: 'tab-1', text: 'echo wait', submit: true } },
  }, { sandbox: 'workspace-write', approvalPolicy: 'on-request' })
  const peer = new WorkBuddyAgent(workbuddyProfile(f.settings), f.store, f.executable)
  t.after(() => peer.close())
  await f.agent.connect(f.settings)
  await peer.connect(f.settings)

  const id = await f.agent.openThread(f.root, f.settings)
  await peer.resumeThread(id, f.root, f.settings)
  await assert.rejects(peer.resumeThread('arbitrary-global-wb-id', f.root, f.settings))

  let approvalRequested
  const approvalWait = new Promise(resolve => { approvalRequested = resolve })
  f.agent.on('event', event => {
    if (event.method === 'item/commandExecution/requestApproval') approvalRequested(event)
  })

  const interrupted = done(f.agent)
  const turnId = await f.agent.startTurn(id, 'Wait for approval then stop', f.root, f.settings)
  await approvalWait

  // Concurrent write from peer is rejected; peer.interrupt does not cancel owner's turn.
  await assert.rejects(peer.startTurn(id, 'Concurrent write', f.root, f.settings), /another window/)
  await peer.interrupt(id, turnId)
  assert.deepEqual(f.capture().cancelled, [])

  // Owner interrupt cancels pending Tabby approval and tears down process within bounded deadline.
  const stopStarted = Date.now()
  await f.agent.interrupt(id, turnId)
  const turnResult = await interrupted
  assert.equal(turnResult.status, 'interrupted')
  assert.ok(Date.now() - stopStarted < 5000)
  assert.deepEqual(f.capture().cancelled, [{ sessionId: f.capture().prompts[0].sessionId }])
})

test('sidebar switching, model reconnect, both normal send paths, auth dialog label, settings default, and scheduled-task exclusion work for WorkBuddy', async t => {
  const goalCompleteScenario = {
    reply: '## Task result\n\nSidebar hello',
    permissionChecks: [{
      id: 'perm-goal',
      toolCall: { name: 'mcp__tabby__agent_goal_update', kind: 'other' },
      mcpCall: { name: 'agent_goal_update', arguments: { status: 'complete', evidence: 'Sidebar test verified' } },
    }],
  }
  const f = await fixture(t, goalCompleteScenario)
  const configFile = path.join(f.root, 'tabby.yaml')
  const savedState = {
    ...new CodexConfigProvider().defaults.codexAgent,
    workbuddyExecutable: f.executable,
    workbuddyModel: '',
    workbuddyReasoningEffort: '',
    workbuddyThreads: {},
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

  // WorkBuddy is excluded from scheduled-task modelConnections and probeModel.
  assert.equal(factory.modelConnections().some(c => c.profileId === 'workbuddy'), false)
  const probe = await factory.probeModel('workbuddy', savedState)
  assert.equal(probe.ok, false)
  assert.match(probe.error, /WorkBuddy/)

  const launchRequests = []
  const login = { async open (executable, cwd) { launchRequests.push({ executable, cwd }) } }
  const panel = new CodexPanelComponent(config, codexStub, zone, { read: () => ({ cursor: 0, message: '' }) }, tabTools, factory, undefined, undefined, undefined, login)
  t.after(() => panel.ngOnDestroy())
  panel.cwd = f.root
  panel.loading = false

  await f.setScenario({ loggedIn: false })
  panel.prompt = 'Unsent draft'
  await panel.selectConnection('workbuddy')
  assert.equal(panel.profileId, '', 'the earlier connection stays selected until login succeeds')
  assert.equal(panel.workBuddyAuthWarning, true)
  assert.deepEqual(launchRequests, [{ executable: f.executable, cwd: f.root }])
  await panel.reconnectWorkBuddyAfterLogin()
  assert.equal(panel.workBuddyAuthWarning, true)
  assert.equal(launchRequests.length, 1, 'rechecking a signed-out CLI does not reopen the terminal')
  await f.setScenario(goalCompleteScenario)
  await panel.reconnectWorkBuddyAfterLogin()
  assert.equal(panel.connectionError, '')
  assert.equal(panel.profileId, 'workbuddy')
  assert.equal(panel.workbuddyMode, true)
  assert.equal(panel.connected, true)
  assert.equal(panel.authAgentLabel, 'WorkBuddy')
  assert.equal(persisted.defaultProfileId, 'workbuddy')
  assert.equal(panel.workBuddyAuthWarning, false)
  assert.equal(panel.prompt, 'Unsent draft')
  assert.deepEqual(f.capture().prompts, [])

  // Selecting a model and thought_level reconnects and persists across restart.
  await panel.openModelPicker()
  await panel.selectModel('glm-4.7-workbuddy')
  assert.equal(persisted.workbuddyModel, 'glm-4.7-workbuddy')
  await panel.openModelPicker()
  assert.deepEqual(panel.effortModel.supportedReasoningEfforts.map(option => option.reasoningEffort), ['enabled', 'disabled'])
  await panel.selectReasoningEffort('disabled')
  assert.equal(panel.modelError, '')
  assert.equal(persisted.workbuddyModel, 'glm-4.7-workbuddy')
  assert.equal(persisted.workbuddyReasoningEffort, 'disabled')

  // Normal send() and continueTask() do not reject built-in WorkBuddy as a removed API connection.
  panel.ensureSource = async () => {}
  panel.readOutput = () => ({ cursor: 0, message: '' })
  const firstDone = done(panel.codex)
  panel.prompt = 'Hello WorkBuddy'
  await panel.send()
  assert.doesNotMatch(panel.status, /已移除/)
  assert.equal((await firstDone).status, 'completed')

  panel.busy = false
  const contDone = done(panel.codex)
  await panel.continueTask()
  assert.doesNotMatch(panel.status, /已移除/)
  assert.equal((await contDone).status, 'completed')

  // A model failure leaves the conversation in place and offers a manual model change.
  await f.setScenario({ promptError: { statusCode: 429, type: 'insufficient_quota', requestId: 'quota-request' } })
  const failed = done(panel.codex)
  const savedThread = panel.threadId
  panel.prompt = 'Use the selected model'
  await panel.send()
  assert.equal((await failed).error.code, 'workbuddy_model_error')
  assert.match(panel.sendNotice, /模型额度不足/)
  assert.match(panel.sendNotice, /切换模型|switch models/i)
  assert.match(panel.sendNotice, /quota-request/)
  assert.doesNotMatch(panel.sendNotice, /限流或用量限制|Internal error/)
  assert.equal(panel.workBuddyAuthWarning, false)
  assert.equal(launchRequests.length, 1)
  assert.equal(panel.threadId, savedThread)
  assert.equal(f.capture().prompts.length, 1)
  await f.setScenario(goalCompleteScenario)
  await panel.openModelPicker()
  await panel.chooseModel('custom-local:tabby-smoke', 'disabled')
  assert.equal(panel.modelError, '')
  assert.equal(persisted.workbuddyModel, 'custom-local:tabby-smoke')
  assert.ok(panel.entries.some(entry => entry.kind === 'user' && entry.text === 'Use the selected model'), 'the new model inherits the failed turn in conversation history')
  assert.deepEqual(f.capture().prompts, [], 'switching models does not submit the failed turn')
  const recovered = done(panel.codex)
  panel.prompt = 'Check the other model'
  await panel.send()
  assert.equal((await recovered).status, 'completed')
  assert.equal(f.capture().prompts.length, 1)
  await panel.openModelPicker()
  await panel.chooseModel('glm-4.7-workbuddy', 'disabled')

  // An expired login during a turn reaches the same recovery UI with the structured auth code.
  await f.setScenario({ authErrorOnPrompt: true })
  const expired = done(panel.codex)
  const threadBeforeExpiry = panel.threadId
  panel.prompt = 'Expires during a turn'
  await panel.send()
  assert.equal((await expired).error.code, 'authentication_required')
  assert.equal(panel.workBuddyAuthWarning, true)
  assert.equal(launchRequests.length, 2)
  assert.equal(panel.threadId, threadBeforeExpiry)
  await f.setScenario(goalCompleteScenario)
  await panel.reconnectWorkBuddyAfterLogin()
  assert.equal(panel.workBuddyAuthWarning, false)
  assert.equal(panel.threadId, threadBeforeExpiry)
  assert.deepEqual(f.capture().prompts, [])

  // Restart restores WorkBuddy default connection and model.
  await f.setScenario({ reply: 'Restarted ok' })
  const restartedConfig = { store: { codexAgent: JSON.parse(JSON.stringify(persisted)) }, save: async () => {} }
  const restartedFactory = new AgentBackendFactory(restartedConfig, codexStub, { read: async () => '' }, { getConfigPath: () => configFile })
  const restarted = new CodexPanelComponent(restartedConfig, codexStub, zone, {}, tabTools, restartedFactory)
  t.after(() => restarted.ngOnDestroy())
  restarted.cwd = f.root
  assert.equal(restarted.profileId, 'workbuddy')
  assert.equal(restarted.workbuddyMode, true)
  assert.equal(await restarted.reconnect(), true)

  // Settings allow setting WorkBuddy as default and select it on reopen.
  const settingsState = { apiProfiles: [{ id: 'api-1', name: 'DeepSeek', provider: 'deepseek', model: 'ds' }], defaultProfileId: '' }
  const settingsComp = new CodexSettingsComponent({ store: { codexAgent: settingsState }, save: async () => {} }, {}, zone)
  settingsComp.setDefault('workbuddy')
  assert.equal(settingsState.defaultProfileId, 'workbuddy')
  const reopenedSettings = new CodexSettingsComponent({ store: { codexAgent: settingsState }, save: async () => {} }, {}, zone)
  assert.equal(reopenedSettings.selectedProfileId, 'workbuddy')
  assert.equal(reopenedSettings.workbuddySelected, true)
  assert.equal(reopenedSettings.selectedProfile, undefined)
  const settingsTemplate = fs.readFileSync(path.join(__dirname, '..', 'src', 'settings.pug'), 'utf8')
  const defaultSelect = settingsTemplate.match(/select#agent-default-profile[\s\S]*?(?=\n\s+\.settings-default)/)?.[0] || ''
  assert.match(defaultSelect, /option\(value='workbuddy'\)/)

  // ScheduledTasksService with defaultProfileId === 'workbuddy' falls back cleanly to supported default ('') instead of failing.
  const schedRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby-wb-sched-'))
  t.after(() => fs.promises.rm(schedRoot, { recursive: true, force: true }))
  const probed = []
  const schedAgents = {
    defaultProfileId: 'workbuddy',
    modelConnections: () => [
      { profileId: '', name: 'Codex（本机登录）', provider: 'codex', model: 'codex-default', reasoningEffort: '' },
      { profileId: 'api-1', name: 'DeepSeek', provider: 'deepseek', model: 'ds', reasoningEffort: '' },
    ],
    create: () => ({
      client: { close () {} },
      connect: async () => {},
      listModels: async () => [{ model: 'codex-default', displayName: 'Codex Default' }, { model: 'ds', displayName: 'DeepSeek' }],
    }),
    probeModel: async (id, cfg) => {
      probed.push(id)
      return { ok: id === '', model: cfg.model, reasoningEffort: cfg.reasoningEffort, testedAt: Date.now(), totalTokens: 1, ...(id === '' ? {} : { error: 'candidate down' }) }
    },
  }
  const sched = new ScheduledTasksService(
    { ready$: new (require('rxjs').Subject)(), store: { codexAgent: { defaultProfileId: 'workbuddy' } } },
    { getConfigPath: () => path.join(schedRoot, 'config.yaml') },
    schedAgents,
    { call: async () => ({}), releaseOwner () {} },
    { error () {}, notice () {} },
  )
  t.after(() => {
    const previousWindow = global.window
    global.window = { removeEventListener () {} }
    try { sched.ngOnDestroy() } finally { global.window = previousWindow }
  })
  const modelsResp = await sched.call('scheduled_task_models', {}, f.root, 'workbuddy', savedState)
  assert.equal(modelsResp.result.profileId, '')
  const createdFallback = await sched.call('scheduled_task_create', {
    title: 'Check health',
    instructions: 'Check service',
    scheduleType: 'interval',
    intervalMinutes: 5,
    profileId: 'api-1',
    model: 'ds',
    selectionReason: 'Try api-1 then fallback to supported default',
  }, f.root, 'workbuddy', savedState)
  assert.deepEqual(probed, ['api-1', ''])
  assert.equal(createdFallback.result.profileId, '')
  assert.equal(createdFallback.result.modelCheck.fallbackUsed, true)
  await assert.rejects(sched.call('scheduled_task_create', {
    title: 'Plain schedule',
    instructions: 'Check disk',
    scheduleType: 'interval',
    intervalMinutes: 10,
  }, f.root, 'workbuddy', savedState), /请明确选择定时任务的模型连接/)
  assert.deepEqual(probed, ['api-1', ''])
})

test('WorkBuddy /fast reads back speed for the current model only and restores it after one prompt', async t => {
  for (const rejectSpeed of [false, true]) {
    const f = await fixture(t, { speed: true, rejectSpeed, reply: 'Verified' })
    await f.agent.connect(f.settings)
    const [model, other] = await f.agent.listModels()
    assert.deepEqual(model.serviceTiers, [{ id: 'fast' }])
    assert.equal(other.serviceTiers, undefined)
    const id = await f.agent.openThread(f.root, f.settings)
    const result = done(f.agent)
    await f.agent.startTurn(id, 'Use Fast', f.root, { ...f.settings, turnSpeed: { threadId: id, model: model.model, tier: 'fast' } })
    assert.equal((await result).status, rejectSpeed ? 'failed' : 'completed')
    const captured = f.capture()
    assert.deepEqual(captured.calls.filter(c => c.method === 'session/set_config_option').map(c => c.params.value), ['priority', 'default'])
    assert.equal(captured.prompts.length, rejectSpeed ? 0 : 1)
  }
})
