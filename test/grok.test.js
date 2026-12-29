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

const { GrokAgent, grokProfile } = require('../src/grok-agent.ts')
const { grokPermission, resolveGrokExecutable } = require('../src/grok-client.ts')
const { isNativeAuthenticationError } = require('../src/cli-auth.ts')
const { AgentStore } = require('../src/agent-store.ts')
const { AgentBackendFactory } = require('../src/agent-backend.service.ts')
const { CodexPanelComponent } = require('../src/codex-panel.component.ts')
const { CodexSettingsComponent } = require('../src/settings.ts')
const { CodexConfigProvider } = require('../src/config.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTsLoader

function fixture (t, options = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby grok-'))
  const script = path.join(cwd, 'grok-acp.cjs')
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'grok-acp.cjs'), script)
  const windows = process.platform === 'win32'
  const executable = path.join(cwd, windows ? 'grok.cmd' : 'grok')
  fs.writeFileSync(executable, windows ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
  const settings = { ...new CodexConfigProvider().defaults.codexAgent, grokExecutable: executable, cwd, grokThreads: {}, ...options }
  const store = new AgentStore(path.join(cwd, 'index'))
  const agent = new GrokAgent(grokProfile(settings), store)
  t.after(() => { agent.close(); fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 4 }) })
  const scenario = value => fs.writeFileSync(path.join(cwd, 'scenario.json'), JSON.stringify(value))
  scenario({})
  const events = () => fs.readFileSync(path.join(cwd, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  const prompts = () => events().filter(e => e.method === 'session/prompt')
  async function turn (id, text, files) {
    const result = done(agent)
    await agent.startTurn(id, text, cwd, settings, '', files)
    return result
  }
  return { cwd, executable, settings, store, agent, scenario, events, prompts, turn }
}
const done = agent => new Promise(resolve => {
  const onEvent = e => { if (e.method === 'turn/completed') { agent.off('event', onEvent); resolve(e.params.turn) } }
  agent.on('event', onEvent)
})

test('Grok discovery handles native updates, PATH, Windows npm launchers and explicit paths', t => {
  const { cwd, executable } = fixture(t)
  const context = { cwd, home: cwd, env: { PATH: cwd } }
  assert.equal(resolveGrokExecutable('', context), executable)
  const bin = path.join(cwd, '.grok', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const installed = path.join(bin, path.basename(executable))
  fs.renameSync(executable, installed)
  assert.equal(resolveGrokExecutable('grok', context), installed)
  assert.throws(() => resolveGrokExecutable(executable, context), /找不到 Grok CLI/)
  assert.throws(() => resolveGrokExecutable('my-grok', context), /找不到 Grok CLI/)
  const win = { ...context, platform: 'win32', paths: path, env: { APPDATA: cwd } }
  fs.rmSync(installed)
  fs.mkdirSync(path.join(cwd, 'npm'))
  const cmd = path.join(cwd, 'npm', 'grok.cmd')
  fs.writeFileSync(cmd, '')
  assert.equal(resolveGrokExecutable('', win), cmd)
  assert.equal(resolveGrokExecutable('"' + cmd + '"', win), cmd)
})

test('Grok login is checked without inference, loads advertised models, and fails closed on unsupported tools', async t => {
  const f = fixture(t)
  f.scenario({ signedOut: true })
  await assert.rejects(f.agent.connect(f.settings), isNativeAuthenticationError)
  f.scenario({ noHttp: true })
  await assert.rejects(f.agent.connect(f.settings), e => !isNativeAuthenticationError(e) && /HTTP MCP/.test(e.message))
  f.scenario({ unsafe: true })
  await f.agent.connect(f.settings)
  assert.equal(f.agent.runtimeInfo, 'Grok ACP fixture')
  const models = await f.agent.listModels()
  assert.deepEqual(models[1].supportedReasoningEfforts.map(l => l.reasoningEffort), ['low'])
  assert.ok(models[0].isDefault)
  const id = await f.agent.openThread(f.cwd, f.settings)
  assert.match((await f.turn(id, 'do not submit')).error.message, /工具配置/)
  assert.equal(f.prompts().length, 0)
  for (const e of f.events().filter(e => e.args)) assert.deepEqual(e.args, ['agent', '--no-leader', 'stdio'])
})

test('Grok streams only the active session, sends attachments, applies model and effort and resumes without replay', async t => {
  const f = fixture(t, { grokModel: 'another', grokReasoningEffort: 'low' })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.cwd, f.settings)
  const deltas = [], calls = []
  f.agent.on('event', e => {
    if (e.method === 'item/agentMessage/delta') deltas.push(e.params.delta)
    if (e.method === 'item/tool/call') {
      calls.push(e.params.tool)
      f.agent.respond(e.id, { success: true, contentItems: [{ type: 'inputText', text: 'one terminal' }] })
    }
  })
  f.scenario({ tool: { name: 'list_tabs', arguments: {} } })
  assert.equal((await f.turn(id, 'first', [{ kind: 'image', name: 'a.png', mime: 'image/png', data: 'AQ==' }, { kind: 'text', name: 'a.md', text: 'note' }])).status, 'completed')
  assert.deepEqual(f.events().filter(e => e.value).map(e => e.value), ['another', 'low'])
  const initial = f.events().find(e => e.withTools)
  assert.equal(initial.rules, true)
  assert.deepEqual(initial.profile.toolConfig.tools.map(t => t.id), ['GrokBuild:search_tool', 'GrokBuild:use_tool'])
  assert.equal(initial.profile.injectDefaultTools, false)
  assert.equal(f.events().find(e => e.permission).permission.optionId, 'once')
  assert.match(f.prompts()[0].prompt[0].text, /note/)
  assert.equal(f.prompts()[0].prompt[1].data, 'AQ==')
  f.scenario({})
  await f.agent.resumeThread(id, f.cwd, f.settings)
  assert.equal((await f.turn(id, 'second')).status, 'completed')
  f.scenario({ load: true })
  assert.equal((await f.turn(id, 'third')).status, 'completed')
  assert.deepEqual(f.events().filter(e => e.withTools).map(e => e.method), ['session/new', 'session/resume', 'session/load'])
  assert.deepEqual(f.prompts().map(p => p.sessionId), Array(3).fill(initial.sessionId))
  assert.doesNotMatch(f.prompts()[1].prompt[0].text, /first|one terminal|note/)
  assert.deepEqual(calls, ['list_tabs'])
  assert.deepEqual(deltas, ['完成', '完成', '完成'])
  const saved = await f.store.load(id)
  assert.equal(saved.totalTokens, 126)
  assert.deepEqual(saved.nativeContextUsage, { usedTokens: 230, windowTokens: 8192 })
  assert.equal(saved.grokSession.messageCount, saved.messages.length)
  f.scenario({ mismatch: true })
  assert.match((await f.turn(id, 'wrong id')).error.message, /不匹配/)
  const other = await f.agent.openThread(f.cwd, f.settings)
  const foreign = await f.store.load(other)
  foreign.grokSession = { id: initial.sessionId, messageCount: 0 }
  await f.store.save(foreign)
  await f.agent.resumeThread(other, f.cwd, f.settings)
  assert.match((await f.turn(other, 'foreign')).error.message, /不属于/)
  assert.equal(f.prompts().length, 3)
  await assert.rejects(f.agent.resumeThread(initial.sessionId, f.cwd, f.settings))
})

test('Grok refuses foreign tools, native commands, title spoofing, persistent grants and mismatched requesting sessions', () => {
  const allowed = new Set(['list_tabs'])
  const params = { sessionId: 's', toolCall: { kind: 'other', title: 'tabby__list_tabs',
    rawInput: { variant: 'UseTool', tool_name: 'tabby__list_tabs' },
    _meta: { 'x.ai/requestingSessionId': 's', 'x.ai/tool': { name: 'use_tool', kind: 'use_tool', namespace: 'grok_build' } } },
    options: [{ kind: 'allow_always', optionId: 'all' }, { kind: 'allow_once', optionId: 'yes' }] }
  assert.equal(grokPermission(params, 's', allowed), 'yes')
  assert.equal(grokPermission(params, 'other', allowed), undefined)
  const legacy = { ...params, toolCall: { ...params.toolCall, _meta: undefined } }
  assert.equal(grokPermission(legacy, 's', allowed, '0.1.218'), 'yes')
  assert.equal(grokPermission(legacy, 's', allowed, '1.0.122'), undefined)
  assert.equal(grokPermission(legacy, 'other', allowed, '0.1.218'), undefined)
  assert.equal(grokPermission({ ...params, options: params.options.slice(0, 1) }, 's', allowed), undefined)
  for (const patch of [{ kind: 'execute' }, { rawInput: {} }, { rawInput: { variant: 'UseTool', tool_name: 'other__list_tabs' } },
    { rawInput: { variant: 'UseTool', tool_name: 'tabby__send_input' } }, { _meta: { ...params.toolCall._meta, 'x.ai/requestingSessionId': 'foreign' } }]) {
    assert.equal(grokPermission({ ...params, toolCall: { ...params.toolCall, ...patch } }, 's', allowed), undefined)
  }
})

test('Grok MCP preserves Tabby approval, read-only filtering, cancellation, and per-conversation locking', { timeout: 20000 }, async t => {
  const f = fixture(t, { sandbox: 'workspace-write', approvalPolicy: 'on-request' })
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.cwd, f.settings)
  const peer = new GrokAgent(grokProfile(f.settings), f.store)
  t.after(() => peer.close())
  await peer.connect(f.settings)
  await peer.resumeThread(id, f.cwd, f.settings)
  let approvals = 0, calls = 0, waiting
  const waitingForReply = new Promise(resolve => { waiting = resolve })
  f.agent.on('event', e => {
    if (e.method === 'item/commandExecution/requestApproval') {
      assert.match(e.params.reason, /Grok/)
      approvals++
      f.agent.respond(e.id, { decision: 'decline' })
    }
    if (e.method === 'item/tool/call') { calls++; f.agent.respond(e.id, { success: true }) }
    if (e.method === 'item/agentMessage/delta' && e.params.delta === 'waiting') waiting()
  })
  f.scenario({ tool: { name: 'send_input', arguments: { tabId: 'tab-1', text: 'echo hi', submit: true } } })
  assert.equal((await f.turn(id, 'ask')).status, 'completed')
  assert.equal(approvals, 1)
  assert.equal(f.events().find(e => e.toolResult).toolResult.isError, true)
  f.settings.sandbox = 'read-only'
  assert.equal((await f.turn(id, 'read')).status, 'completed')
  assert.ok(!f.events().filter(e => e.tools).at(-1).tools.includes('send_input'))
  assert.equal(f.events().filter(e => e.permission).at(-1).permission.outcome, 'cancelled')
  assert.equal(calls, 0)
  await peer.resumeThread(id, f.cwd, f.settings)
  f.scenario({ hang: true })
  const result = done(f.agent)
  const turn = await f.agent.startTurn(id, 'stop me', f.cwd, f.settings)
  await waitingForReply
  await assert.rejects(peer.startTurn(id, 'busy', f.cwd, f.settings), /another window/)
  await peer.interrupt(id, turn)
  await f.agent.interrupt(id, turn)
  assert.equal((await result).status, 'interrupted')
  assert.deepEqual(f.events().filter(e => e.method === 'session/cancel').map(e => e.sessionId), [f.prompts()[2].sessionId])
  f.scenario({})
  assert.equal((await f.turn(id, 'inspect only')).status, 'completed')
  assert.equal(f.prompts().length, 4)
  assert.equal(JSON.parse(f.prompts()[3].prompt[0].text).latestRequest.content, 'inspect only')
  assert.equal(calls, 0)
})

test('Grok is selectable as a default, rechecks sign-in without sending a draft and keeps its own model and thread settings', { timeout: 20000 }, async t => {
  const f = fixture(t, { model: 'codex-unchanged', threads: {}, tabToolThreads: {}, apiProfiles: [] })
  const config = { store: { codexAgent: f.settings }, save: async () => {} }
  const stub = { client: Object.assign(new (require('node:events').EventEmitter)(), { isConnected: false, close () {} }) }
  const zone = { run: fn => fn() }
  const factory = new AgentBackendFactory(config, stub, {}, { getConfigPath: () => path.join(f.cwd, 'config.yaml') })
  const panel = new CodexPanelComponent(config, stub, zone, { read: () => ({ cursor: 0, message: '' }) }, { releaseOwner () {}, controls$: { value: [] } }, factory)
  t.after(() => panel.ngOnDestroy())
  panel.cwd = f.cwd
  panel.loading = false
  panel.prompt = 'unsent'
  f.scenario({ signedOut: true })
  await panel.selectConnection('grok')
  assert.equal(panel.authAgentLabel, 'Grok')
  assert.equal(panel.grokAuthWarning, true)
  f.scenario({ tool: { name: 'agent_goal_update', arguments: { status: 'complete', evidence: 'test' } } })
  await panel.reconnectAfterCliLogin()
  assert.equal(panel.connected, true)
  assert.equal(panel.grokMode, true)
  assert.equal(panel.grokAuthWarning, false)
  assert.equal(f.settings.defaultProfileId, 'grok')
  assert.equal(panel.prompt, 'unsent')
  await panel.openModelPicker()
  await panel.selectModel('another')
  await panel.openModelPicker()
  await panel.selectReasoningEffort('low')
  assert.equal(f.settings.grokModel, 'another')
  assert.equal(f.settings.grokReasoningEffort, 'low')
  assert.equal(f.settings.model, 'codex-unchanged')
  assert.equal(f.prompts().length, 0)
  assert.ok(f.settings.grokThreads[f.cwd])
  assert.deepEqual(f.settings.threads, {})
  assert.equal(panel.autoTaskRouting, false)
  assert.ok(!factory.modelConnections().some(c => c.profileId === 'grok'))
  panel.ensureSource = async () => {}
  panel.readOutput = () => ({ cursor: 0, message: '' })
  const response = done(panel.codex)
  await panel.send()
  assert.equal((await response).status, 'completed')
  assert.equal(f.prompts().length, 1)
  const editor = new CodexSettingsComponent(config, {}, zone)
  assert.ok(editor.grokSelected)
  editor.setDefault('')
  editor.setDefault('grok')
  assert.equal(f.settings.defaultProfileId, 'grok')
})

test('Grok rejects incompatible models before prompting and never retries a failed or partial request', async t => {
  const f = fixture(t)
  await f.agent.connect(f.settings)
  const id = await f.agent.openThread(f.cwd, f.settings)
  f.agent.profile.reasoningEffort = 'unsupported'
  assert.match((await f.turn(id, 'invalid effort')).error.message, /推理强度/)
  assert.equal(f.prompts().length, 0)
  f.agent.profile.reasoningEffort = ''
  f.scenario({ error: true })
  const failure = await f.turn(id, 'rejected')
  assert.equal(failure.status, 'failed')
  assert.doesNotMatch(failure.error.message, /provider secret|authentication/i)
  assert.equal(f.prompts().length, 1)
  f.scenario({ stop: 'max_tokens' })
  const partial = await f.turn(id, 'partial')
  assert.equal(partial.terminationReason, 'unfinished')
  assert.equal(f.prompts().length, 2)
  assert.equal((await f.store.load(id)).grokSession, undefined)
  const foreign = await f.agent.openThread(f.cwd, f.settings)
  const saved = await f.store.load(foreign)
  saved.profileId = 'other'
  await f.store.save(saved)
  await assert.rejects(f.agent.exportContext(foreign), /another space/)
  assert.deepEqual((await f.agent.listSessions(f.cwd)).data.map(s => s.id), [id])
})
