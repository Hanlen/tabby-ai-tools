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
  if (request.startsWith('tabby-')) return { ConfigProvider: class {}, ConfigService: class {}, PlatformService: class {}, Injectable: () => () => {} }
  if (request.startsWith('@angular/')) return { Injectable: () => () => {}, Component: () => () => {} }
  return originalLoad.call(this, request, parent, main)
}
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true } }).outputText, filename)

const { AntigravityAgent, antigravityProfile } = require('../src/antigravity-agent.ts')
const { resolveAntigravityExecutable, inspectAntigravity } = require('../src/antigravity-client.ts')
const { AgentStore } = require('../src/agent-store.ts')
const { CodexConfigProvider } = require('../src/config.ts')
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
  return { root, executable, settings, store, agent, capture }
}

const done = agent => new Promise(resolve => {
  const onEvent = event => { if (event.method === 'turn/completed') { agent.off('event', onEvent); resolve(event.params.turn) } }
  agent.on('event', onEvent)
})

test('Tabby config exposes the Antigravity CLI, model, reasoning and persistent thread fields', () => {
  const settings = new CodexConfigProvider().defaults.codexAgent
  assert.equal(settings.antigravityExecutable, '')
  assert.equal(settings.antigravityModel, '')
  assert.equal(settings.antigravityReasoningEffort, '')
  assert.deepEqual(settings.antigravityThreads, { __nonStructural: true })
})

test('resolveAntigravityExecutable discovers agy from PATH and rejects missing binaries', async t => {
  const f = await fixture(t)
  assert.equal(resolveAntigravityExecutable('agy', { env: { PATH: f.root }, cwd: f.root }), f.executable)
  assert.throws(() => resolveAntigravityExecutable('agy', { env: { PATH: path.join(f.root, 'missing') }, home: path.join(f.root, 'missing'), cwd: f.root }), /找不到 Antigravity CLI/)
})

test('Antigravity ACP backend initializes, streams text and image attachments, and resumes sessions without replay', async t => {
  const f = await fixture(t, { reply: 'Observed screenshot cleanly.' })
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

  const second = done(f.agent)
  await f.agent.startTurn(id, 'Follow up', f.root, f.settings)
  assert.equal((await second).status, 'completed')
  const secondCapture = f.capture()
  assert.ok(secondCapture.calls.some(c => c.method === 'session/load'))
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
