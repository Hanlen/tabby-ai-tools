const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const ts = require('typescript')
const original = Module._load
Module._load = function (name, parent, main) {
  if (name === '@angular/core') return { Component: () => x => x, Injectable: () => x => x }
  if (name === 'tabby-core' || name === 'tabby-terminal') return {}
  if (name === 'tabby-settings') return { SettingsTabProvider: class {} }
  return original.call(this, name, parent, main)
}
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true, experimentalDecorators: true } }).outputText, filename)
require.extensions['.pug'] = module => { module.exports = '' }
require.extensions['.css'] = module => { module.exports = '' }
const { CodexSettingsComponent } = require('../src/settings.ts')
const { validatePiProfile, piModels } = require('../src/pi-config.ts')
const { profileFingerprint } = require('../src/agent-store.ts')
Module._load = original
const profile = { id: 'existing', name: 'existing', provider: 'custom', baseUrl: 'http://localhost:1234/v1', model: 'fixture', keySource: 'direct', apiKey: 'saved-secret', thinking: 'default', reasoningEffort: '', contextWindow: 8000, maxOutputTokens: 512, maxIterations: 0, threads: { '/project': 'history' } }
function fixture () {
  let saves = 0, fail = false
  const config = { store: { codexAgent: { defaultProfileId: 'existing', apiProfiles: [structuredClone(profile)] } }, save: async () => { saves++; if (fail) throw new Error('disk') } }
  const component = new CodexSettingsComponent(config, { read: async () => '' }, { run: fn => fn() })
  return { component, config, saves: () => saves, fail: () => { fail = true } }
}
test('connection edits and provider changes remain drafts; switching back retains drafts; discard restores history and credentials', () => {
  const f = fixture(), c = f.component
  c.selectedProfile.baseUrl = 'https://different.example/v1'; c.draftChanged(c.selectedProfile)
  c.addProfile()
  assert.equal(c.selectedProfile.runtime, 'pi'); assert.equal(c.selectedProfile.piConnection.mode, 'native')
  assert.equal(f.config.store.codexAgent.apiProfiles.length, 1)
  c.discardDraft(c.selectedProfile)
  c.selectProfile('existing')
  assert.equal(c.selectedProfile.baseUrl, 'https://different.example/v1')
  c.discardDraft(c.selectedProfile)
  assert.deepEqual(c.selectedProfile, profile); assert.equal(f.saves(), 0)
})
test('saving writes a detached connection; failure retains draft and original configuration', async () => {
  const f = fixture(), c = f.component
  c.selectedProfile.name = 'saved name'; await c.saveDraft(c.selectedProfile)
  assert.equal(f.config.store.codexAgent.apiProfiles[0].name, 'saved name')
  c.selectedProfile.name = 'draft after save'
  assert.equal(f.config.store.codexAgent.apiProfiles[0].name, 'saved name')
  f.fail(); await c.saveDraft(c.selectedProfile)
  assert.equal(f.config.store.codexAgent.apiProfiles[0].name, 'saved name')
  assert.equal(c.selectedProfile.name, 'draft after save'); assert.match(c.draftNotice, /retained/)
})
test('local web preferences default on and explicit opt-outs survive saving the connection', async () => {
  const { component: c, config } = fixture()
  assert.ok(c.isLocalModelEndpoint(c.selectedProfile))
  assert.ok(c.selectedProfile.webEnabled !== false && c.selectedProfile.webAutoApprove !== false)
  for (const [webEnabled, webAutoApprove] of [[true, false], [false, false], [true, true]]) {
    Object.assign(c.selectedProfile, { webEnabled, webAutoApprove })
    c.draftChanged(c.selectedProfile)
    await c.saveDraft(c.selectedProfile)
    assert.deepEqual(c.draftErrors, [])
    assert.match(c.draftNotice, /联网设置从下一轮生效/)
    const saved = config.store.codexAgent.apiProfiles[0]
    assert.equal(saved.webEnabled, webEnabled)
    assert.equal(saved.webAutoApprove, webAutoApprove)
  }
  c.ngOnDestroy()
})
test('custom connections save HTTP LAN addresses in direct, legacy Pi and Pi custom modes', async () => {
  for (const mode of [{}, { runtime: 'pi' }, { runtime: 'pi', piConnection: { version: 1, mode: 'custom', api: 'openai-completions', maxTokens: 1024 } }]) {
    const { component: c, config } = fixture()
    const draft = Object.assign(c.selectedProfile, mode, { baseUrl: 'http://192.168.1.9:8080/v1' })
    await c.saveDraft(draft)
    assert.deepEqual(c.draftErrors, [])
    assert.equal(config.store.codexAgent.apiProfiles[0].baseUrl, draft.baseUrl)
    c.ngOnDestroy()
  }
})
test('copy isolates ID, history and test status; SDK catalog needs no credential or HTTP request', async () => {
  const { component: c, config } = fixture()
  c.connectionTests.existing = { running: false, notice: 'previous success' }
  c.copyProfile(c.selectedProfile)
  assert.notEqual(c.selectedProfile.id, 'existing'); assert.deepEqual(c.selectedProfile.threads, {})
  assert.equal(c.connectionTests[c.selectedProfile.id], undefined)
  c.changeRuntime(c.selectedProfile, 'pi'); c.changePiMode(c.selectedProfile, 'native')
  c.selectedProfile.model = 'gemini-2.5-flash'
  await c.fetchModels(c.selectedProfile)
  assert.ok(c.modelLists[c.selectedProfile.id].models.some(m => m.model === 'gemini-2.5-flash'))
  assert.equal(config.store.codexAgent.apiProfiles.length, 1)
})
test('native capabilities validate output and reasoning; unknown/manual models require explicit protocol and limits', () => {
  const p = { ...profile, runtime: 'pi', baseUrl: '', model: 'gemini-2.5-flash', piConnection: { version: 1, mode: 'native', providerId: 'google' } }
  validatePiProfile(p)
  assert.ok(piModels(p).length)
  assert.throws(() => validatePiProfile({ ...p, maxOutputTokens: 1000000 }), /budget/)
  assert.throws(() => validatePiProfile({ ...p, reasoningEffort: 'nonsense' }), /thinking/)
  assert.throws(() => validatePiProfile({ ...p, model: 'new-model' }), /protocol/)
  assert.throws(() => validatePiProfile({ ...p, baseUrl: 'http://example.com' }), /HTTPS/)
  assert.throws(() => validatePiProfile({ ...p, piConnection: { version: 1, mode: 'native', providerId: 'google-vertex' } }), /identity/)
})
test('legacy fingerprint is stable, native protocol/provider identity is distinct, credentials do not remove history', () => {
  const { createHash } = require('node:crypto')
  const old = createHash('sha256').update(JSON.stringify([profile.id, profile.provider, profile.baseUrl, profile.model, 'chat-completions'])).digest('hex')
  assert.equal(profileFingerprint(profile), old)
  const p = { ...profile, runtime: 'pi', piConnection: { version: 1, mode: 'custom', api: 'google-generative-ai' } }
  assert.notEqual(profileFingerprint(p), profileFingerprint({ ...p, piConnection: { ...p.piConnection, api: 'anthropic-messages' } }))
  assert.equal(profileFingerprint(p), profileFingerprint({ ...p, apiKey: 'changed' }))
})

test('switching providers restores independent inputs and never carries a key into a new provider', () => {
  const { component: c } = fixture()
  const p = c.selectedProfile
  c.changeRuntime(p, 'pi'); c.changePiMode(p, 'native')
  p.model = 'gemini-2.5-flash'; p.apiKey = 'gemini-only'; p.baseUrl = 'https://gemini.example/v1beta'
  c.changePiProvider(p, 'openrouter')
  assert.equal(p.apiKey, ''); assert.equal(p.apiKeyEnv, '')
  p.model = 'openai/gpt-4o-mini'; p.apiKey = 'router-only'
  c.changePiProvider(p, 'google')
  assert.equal(p.apiKey, 'gemini-only'); assert.equal(p.model, 'gemini-2.5-flash'); assert.equal(p.baseUrl, 'https://gemini.example/v1beta')
  c.changePiProvider(p, 'openrouter')
  assert.equal(p.apiKey, 'router-only')
  c.discardDraft(p)
  c.changeRuntime(c.selectedProfile, 'pi'); c.changePiMode(c.selectedProfile, 'native')
  assert.equal(c.selectedProfile.apiKey, '')
})

test('a new custom API provider does not inherit a model ID or catalog from OpenAI', () => {
  const { component: c } = fixture()
  const p = { ...c.selectedProfile, provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'codex-fixture' }
  c.modelLists[p.id] = { models: [{ model: p.model }] }
  c.changeProvider(p, 'custom')
  assert.equal(p.model, '')
  assert.equal(c.modelLists[p.id], undefined)
  p.model = 'custom-fixture'
  c.changeProvider(p, 'openai')
  assert.equal(p.model, 'codex-fixture')
  c.changeProvider(p, 'custom')
  assert.equal(p.model, 'custom-fixture')
})

test('clearing a legacy manual output field while editing keeps the input enabled until save', async () => {
  const { component: c, config } = fixture()
  const p = c.selectedProfile
  c.setOutputLimit(p, null)
  assert.equal(c.automaticOutput(p), false)
  c.setOutputLimit(p, 6144)
  assert.equal(c.outputLimit(p), 6144)
  assert.equal(config.store.codexAgent.apiProfiles[0].maxOutputTokens, 512)
  await c.saveDraft(p)
  assert.equal(config.store.codexAgent.apiProfiles[0].maxOutputTokens, 6144)
  assert.equal(config.store.codexAgent.apiProfiles[0].autoOutputTokens, false)
})

test('new custom Pi and direct profiles default to model limits, with an independent manual budget', async t => {
  const { component: c, config } = fixture()
  assert.equal(c.automaticOutput(c.selectedProfile), false)
  const server = require('node:http').createServer((_req, res) => res.end(JSON.stringify({ data: [
    { id: 'first', context_length: 65536, max_completion_tokens: 8192 }, { id: 'local', limit: { context: 98304, output: 98296 } },
  ] })))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { c.ngOnDestroy(); server.close() })
  for (const pi of [true, false]) {
    c.addProfile()
    const p = c.selectedProfile
    if (pi) c.changePiMode(p, 'custom')
    else c.changeRuntime(p, 'api')
    assert.equal(c.automaticOutput(p), true)
    p.baseUrl = `http://127.0.0.1:${server.address().port}/v1`
    p.keySource = 'none'
    p.maxOutputTokens = 1024
    p.model = 'first'
    await c.fetchModels(p)
    assert.equal(c.outputLimit(p), 8192)
    c.changeModel(p, 'local')
    assert.equal(c.outputLimit(p), 98296)
    assert.equal(p.contextWindow, 98304)
    if (pi) assert.equal(p.piConnection.maxTokens, 98296)
    c.setAutomaticOutput(p, false)
    await c.fetchModels(p, true)
    assert.equal(c.outputLimit(p), 1024)
    assert.equal(config.store.codexAgent.apiProfiles.length, 1)
  }
})

test('saving a connection draft preserves thread references created by another sidebar', async () => {
  const { component: c, config } = fixture()
  c.selectedProfile.name = 'new name'
  config.store.codexAgent.apiProfiles[0].threads['/new-project'] = 'created-while-editing'
  await c.saveDraft(c.selectedProfile)
  assert.equal(config.store.codexAgent.apiProfiles[0].threads['/new-project'], 'created-while-editing')
  assert.equal(c.dirty, false)
})

test('Pi output budgets follow SDK capabilities beyond the legacy API cap', () => {
  const { normalizeApiProfile } = require('../src/agent-types.ts')
  const { piCatalog } = require('../src/pi-config.ts')
  const provider = piCatalog.providers.find(p => !p.unavailableReason && p.models.some(m => m.maxTokens >= 200000))
  const model = provider.models.find(m => m.maxTokens >= 200000)
  const p = { ...profile, runtime: 'pi', baseUrl: '', model: model.id, maxOutputTokens: 200000, piConnection: { version: 1, mode: 'native', providerId: provider.id } }
  validatePiProfile(p)
  assert.equal(normalizeApiProfile(p).maxOutputTokens, 200000)
  assert.equal(normalizeApiProfile({ ...profile, maxOutputTokens: 200000 }).maxOutputTokens, 131072)
})

test('settings categories preserve connection, instruction and native-space drafts without saving or reconnecting', async () => {
  const f = fixture(), c = f.component
  c.selectedProfile.name = 'Unfinished connection edit'
  c.selectedProfile.apiKey = 'draft-secret'
  c.instructionDraft.mode = 'inline'
  c.instructionDraft.text = 'Keep my instruction draft'
  c.selectProfile('')
  c.changeNativeSpace('system')
  c.selectSection('general')
  assert.equal(c.settingsSection, 'general')
  c.selectSection('mcp')
  c.selectSection('tasks')
  assert.equal(c.memoryOpen, true)
  await c.openSchedules()
  c.selectSection('connections')
  assert.equal(c.selectedProfileId, '')
  assert.equal(c.nativeSpaceDraft.mode, 'system')
  c.selectProfile('existing')
  assert.equal(c.settingsSection, 'connections')
  assert.equal(c.memoryOpen, false)
  assert.equal(c.schedulesOpen, false)
  assert.equal(c.selectedProfile.name, 'Unfinished connection edit')
  assert.equal(c.selectedProfile.apiKey, 'draft-secret')
  assert.equal(c.instructionDraft.text, 'Keep my instruction draft')
  assert.deepEqual(f.config.store.codexAgent.apiProfiles[0], profile)
  assert.equal(f.saves(), 0)
})

test('Pi /fast uses native provider endpoints and compatible catalog pairs without network or key lookup', () => {
  const fast = (providerId, model, extra = {}) => piModels({ ...profile, runtime: 'pi', model, baseUrl: '',
    piConnection: { version: 1, mode: 'native', providerId }, ...extra }).find(entry => entry.model === model)?.apiFast
  assert.deepEqual(fast('google', 'gemini-3.8-flash'), { kind: 'google' })
  assert.equal(fast('google', 'gemini-2.5-flash'), undefined)
  assert.equal(fast('google', 'gemini-3.8-flash', { baseUrl: 'https://google-proxy.test' }), undefined)
  assert.deepEqual(fast('anthropic', 'claude-opus-5'), { kind: 'speed' })
  assert.equal(fast('openrouter', 'openai/gpt-4o-mini')?.model, 'openai/gpt-4o-mini:nitro')
  assert.equal(fast('zai', 'glm-5.3')?.model, 'glm-5.3-highspeed')
  assert.equal(fast('zai', 'glm-5.3-flash'), undefined)
  assert.equal(fast('zai', 'glm-5.3-highspeed'), undefined)
  assert.equal(fast('zai', 'glm-5.3', { baseUrl: 'https://proxy.test' }), undefined)
  assert.equal(fast('minimax', 'MiniMax-M2.7')?.model, 'MiniMax-M2.7-highspeed')
  assert.equal(fast('kimi-coding', 'kimi-for-coding')?.model, 'kimi-for-coding-highspeed')
  assert.equal(fast('kimi-coding', 'kimi-for-coding', { reasoningEffort: 'max' }), undefined)
  assert.equal(fast('moonshotai-cn', 'kimi-k2.7-code')?.model, 'kimi-k2.7-code-highspeed')
  assert.equal(fast('vercel-ai-gateway', 'anthropic/claude-opus-5.5')?.model, 'anthropic/claude-opus-5.5-fast')
  assert.equal(fast('fireworks', 'accounts/fireworks/models/kimi-k3')?.model, 'accounts/fireworks/routers/kimi-k3-fast')
  assert.equal(fast('fireworks', 'accounts/fireworks/routers/glm-latest')?.model, 'accounts/fireworks/routers/glm-fast-latest')
  const manual = { piConnection: { mode: 'custom', version: 1, api: 'openai-completions' }, baseUrl: 'https://api.groq.com/openai/v1' }
  assert.equal(fast('', 'my-model', manual)?.value, 'performance')
  assert.equal(fast('', 'my-model', { ...manual, baseUrl: 'https://proxy.test' }), undefined)
})

test('web preferences stay independent across native clients and API drafts', async () => {
  const { component: c, config } = fixture()
  const settings = config.store.codexAgent
  c.selectProfile('')
  assert.deepEqual(c.nativeWebPreferences, {})
  c.changeWebSetting(undefined, 'webEnabled', false)
  c.selectProfile('antigravity')
  c.changeWebSetting(undefined, 'webAutoApprove', false)
  c.selectProfile('claude-code')
  assert.deepEqual(c.nativeWebPreferences, {})
  assert.deepEqual(settings.nativeWeb, { codex: { webEnabled: false }, antigravity: { webAutoApprove: false } })
  c.selectProfile('existing')
  c.selectedProfile.baseUrl = 'https://api.example.org/v1'
  c.changeWebSetting(c.selectedProfile, 'webAutoApprove', false)
  assert.equal(settings.apiProfiles[0].webAutoApprove, undefined)
  await c.saveDraft(c.selectedProfile)
  assert.equal(settings.apiProfiles[0].webAutoApprove, false)
  c.ngOnDestroy()
})
