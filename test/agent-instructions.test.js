const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const load = Module._load
Module._load = function (name, parent, main) {
  if (name === '@angular/core') return { Injectable: () => x => x, Component: () => x => x }
  if (name === 'tabby-core' || name === 'tabby-terminal') return {}
  if (name === 'tabby-settings') return { SettingsTabProvider: class {} }
  if (/\.(pug|css)$/.test(name)) return ''
  return load.call(this, name, parent, main)
}
require.extensions['.ts'] = (m, file) => m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true } }).outputText, file)
const { resolveInstructions, validateInstructionsSnapshot, instructionsText } = require('../src/agent-instructions.ts')
const { AgentStore, profileFingerprint } = require('../src/agent-store.ts')
const { ApiAgent } = require('../src/api-agent.ts')
const { CodexService } = require('../src/codex.service.ts')
const { CodexSettingsComponent } = require('../src/settings.ts')
const { DEFAULT_PLUGIN_AGENTS, pluginAgentsPath, readPluginRules, savePluginRules, taskInstructions } = require('../src/plugin-agents.ts')
Module._load = load

async function directory (t) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby instructions '))
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }))
  return root
}
const profile = () => ({ id: 'fixture', name: 'Fixture', provider: 'custom', baseUrl: 'http://localhost:1/v1', apiFormat: 'chat-completions', model: 'fixture', thinking: 'default', reasoningEffort: '', maxIterations: 0, maxOutputTokens: 512, threads: {} })
const settings = () => ({ executable: 'codex', model: '', reasoningEffort: '', approvalPolicy: 'never', sandbox: 'read-only', threads: {}, tabToolThreads: {}, defaultInstructions: { mode: 'inline', text: 'global rule' } })

function assertSingleReportTemplate (prompt) {
  assert.equal(prompt.split(DEFAULT_PLUGIN_AGENTS.trim()).length, 2)
  for (const title of ['机器访问记录', '关键资源访问记录', '自主发现的目标', '操作结果']) {
    assert.equal(prompt.split(`**${title}**`).length, 2, title)
  }
}

test('task reports always list accessed resources and gate only machine access and discovered targets on unspecified tabs', async t => {
  const prompt = await taskInstructions({})
  assert.match(prompt, /没有实际访问任何资源时，只写操作结果/)
  assert.match(prompt, /只要实际访问了关键资源，就必须输出\*\*关键资源访问记录\*\*.*只访问了用户指定的 Tab.*完全没有使用 Tab/)
  assert.match(prompt, /没有访问关键资源时省略这一项/)
  assert.match(prompt, /未直接指明的 Tab，才补充以下两项[\s\S]*1\. \*\*机器访问记录\*\*[^\n]*\n2\. \*\*自主发现的目标\*\*/)
  assert.match(prompt, /用户说“所有 Tab”不算直接指明具体 Tab/)
  assert.match(prompt, /指明了部分 Tab，只要还访问了其他 Tab，也要补充/)
  assert.match(prompt, /仅调用 `list_tabs` 时，记录该工具的使用，不把列表中出现的 Tab 算作已访问/)
  assert.doesNotMatch(prompt, /各项都要保留|Always keep four final report sections|默认只回复|give only the operation result/)

  const file = path.join(await directory(t), 'AGENTS.md')
  const saved = 'Only give the result for specified tabs.\nInclude the exit code.'
  await fs.promises.writeFile(file, saved)
  for (const options of [{}, { backgroundTask: 'run' }]) {
    const custom = await taskInstructions(options, file)
    assert.ok(custom.includes(saved))
    assert.ok(custom.indexOf('take precedence over conflicting report formats') > custom.indexOf(saved))
    assert.match(custom, /Always report key resources actually accessed.*even with only user-specified tabs or no tabs/)
    assert.match(custom, /Only when you actually access a tab the user did not directly specify, add machine access records and independently discovered targets/)
    assert.match(custom, /“All tabs” does not specify individual tabs/)
    assert.match(custom, /Never include passwords, private keys, tokens/)
  }
  assert.equal(await fs.promises.readFile(file, 'utf8'), saved)
})

test('plugin rules survive package replacement and simultaneous initialization without reading workspace instructions', async t => {
  const root = await directory(t), plugins = path.join(root, 'plugins')
  const dist = path.join(plugins, 'node_modules', 'tabby-ai-tools', 'dist')
  const file = pluginAgentsPath(undefined, dist)
  assert.equal(file, path.join(plugins, 'tabby-ai-tools', 'AGENTS.md'))
  assert.equal(pluginAgentsPath(path.join(root, 'config.yaml'), root), file)
  assert.equal(pluginAgentsPath('config.yaml', root), undefined)
  assert.deepEqual(await readPluginRules(), { text: DEFAULT_PLUGIN_AGENTS })
  await fs.promises.writeFile(path.join(root, 'AGENTS.md'), 'workspace-only')
  await fs.promises.mkdir(dist, { recursive: true })
  const copies = await Promise.all(Array.from({ length: 4 }, () => readPluginRules(file)))
  assert.ok(copies.every(r => r.hash && r.hash === copies[0].hash && r.text === DEFAULT_PLUGIN_AGENTS))
  assert.doesNotMatch(copies[0].text, /workspace-only/)
  assert.deepEqual(await fs.promises.readdir(path.dirname(file)), ['AGENTS.md'])
  const custom = DEFAULT_PLUGIN_AGENTS + '\n- Show the exit code.'
  await savePluginRules(file, custom, copies[0].hash)
  await fs.promises.rm(path.join(plugins, 'node_modules'), { recursive: true })
  assert.equal((await readPluginRules(pluginAgentsPath(undefined, dist))).text, custom)
  for (const options of [{}, { backgroundTask: 'run' }]) {
    const prompt = await taskInstructions(options, file)
    assertSingleReportTemplate(prompt)
    assert.match(prompt, /Show the exit code/)
  }
  assert.equal(await taskInstructions({ decisionOnly: true }, file), '')
  assert.equal(await taskInstructions({ backgroundTask: 'input' }, file), '')
  const pending = await Promise.allSettled(['a', 'b'].map(draft => savePluginRules(file, draft, copies[0].hash)))
  assert.ok(pending.every(r => r.status === 'rejected'))
  const { hash } = await readPluginRules(file)
  const updates = await Promise.allSettled(['a', 'b'].map(draft => savePluginRules(file, draft, hash)))
  assert.equal(updates.filter(r => r.status === 'fulfilled').length, 1)
})

test('plugin rules reject malformed, oversize and linked files without overwriting them', async t => {
  const root = await directory(t), file = path.join(root, 'AGENTS.md')
  for (const bad of [Buffer.from([0xff]), Buffer.from('x'.repeat(32769)), Buffer.from('\0'), Buffer.from(' ')]) {
    await fs.promises.writeFile(file, bad)
    await assert.rejects(readPluginRules(file))
    assert.deepEqual(await fs.promises.readFile(file), bad)
  }
  await fs.promises.writeFile(file, '\uFEFFtest')
  const { text, hash } = await readPluginRules(file)
  assert.equal(text, 'test')
  for (const draft of ['', '  ', '\0', '字'.repeat(11000)]) await assert.rejects(savePluginRules(file, draft, hash))
  if (process.platform !== 'win32') {
    const linked = path.join(root, 'link')
    await fs.promises.symlink(file, linked)
    await assert.rejects(readPluginRules(linked), /path/)
    const dir = path.join(root, 'linked-dir')
    await fs.promises.symlink(root, dir)
    await assert.rejects(savePluginRules(path.join(dir, 'AGENTS.md'), 'new', hash), /directory/)
    assert.equal(fs.existsSync(path.join(root, 'locks')), false)
    assert.equal((await readPluginRules(file)).text, 'test')
  }
})

test('plugin settings preserve unsaved drafts and external edits until explicit reload or save', async t => {
  const root = await directory(t), config = { store: { codexAgent: { ...settings(), apiProfiles: [] } }, save: () => assert.fail('rules must stay out of config') }
  const ui = new CodexSettingsComponent(config, {}, { run: fn => fn() }, undefined, undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  await ui.loadPluginRules()
  assert.equal(ui.pluginDraft, DEFAULT_PLUGIN_AGENTS)
  ui.pluginDraft += '\n- Extra rule.'
  await ui.loadPluginRules()
  assert.match(ui.pluginDraft, /Extra rule/)
  await ui.savePluginRules()
  assert.match((await readPluginRules(ui.pluginFile)).text, /Extra rule/)
  assert.doesNotMatch(JSON.stringify(config.store), /Extra rule/)
  ui.pluginDraft = 'unsaved'
  await fs.promises.writeFile(ui.pluginFile, 'external')
  await ui.savePluginRules()
  assert.match(ui.pluginNotice, /重新加载/)
  assert.equal(ui.pluginDraft, 'unsaved')
  await ui.loadPluginRules(true)
  assert.equal(ui.pluginDraft, 'external')
  ui.pluginDraft = ui.pluginDefaults
  assert.equal((await readPluginRules(ui.pluginFile)).text, 'external')
  await ui.savePluginRules()
  assert.equal((await readPluginRules(ui.pluginFile)).text, DEFAULT_PLUGIN_AGENTS)
  ui.ngOnDestroy()
})

test('instruction sources honor inheritance, explicit disable, BOM, UTF-8, limits and unreadable files', async t => {
  const root = await directory(t), file = path.join(root, '中文 AGENTS.md')
  await fs.promises.writeFile(file, '\uFEFFUse a harmless fixture.')
  const snapshot = await resolveInstructions({ mode: 'file', path: file })
  assert.equal(snapshot.text, 'Use a harmless fixture.'); assert.equal(snapshot.source, file); assert.ok(snapshot.modifiedAt)
  assert.equal((await resolveInstructions(undefined, { mode: 'inline', text: 'default' })).text, 'default')
  assert.equal((await resolveInstructions({ mode: 'none' }, { mode: 'inline', text: 'default' })).text, '')
  assert.equal((await resolveInstructions({ mode: 'inline', text: 'override' }, { mode: 'inline', text: 'default' })).text, 'override')
  await fs.promises.writeFile(file, Buffer.from([0xff, 0xfe]))
  await assert.rejects(resolveInstructions({ mode: 'file', path: file }), /UTF-8/)
  await fs.promises.writeFile(file, 'x'.repeat(32769))
  await assert.rejects(resolveInstructions({ mode: 'file', path: file }), /32 KiB/)
  await assert.rejects(resolveInstructions({ mode: 'inline', text: 'x'.repeat(32769) }), /32 KiB/)
  await assert.rejects(resolveInstructions({ mode: 'file', path: root }), /regular/)
  await assert.rejects(resolveInstructions({ mode: 'file', path: 'relative/AGENTS.md' }), /absolute/)
  await fs.promises.unlink(file)
  await assert.rejects(resolveInstructions({ mode: 'file', path: file }), /ENOENT/)
  assert.throws(() => validateInstructionsSnapshot({ ...snapshot, text: 'tampered' }), /Invalid/)
})

test('API sessions freeze custom instructions across file changes, missing files, restart and history listing', async t => {
  const root = await directory(t), file = path.join(root, 'AGENTS.md'), store = new AgentStore(path.join(root, 'store')), p = profile(), config = settings()
  p.instructions = { mode: 'file', path: file }
  await fs.promises.writeFile(file, 'frozen-rule')
  const agent = new ApiAgent(p, store, async () => ''), systems = []
  agent.pluginAgentsFile = pluginAgentsPath(path.join(root, 'config.yaml'))
  agent.createAdapter = async () => ({ generate: async (_messages, system) => { systems.push(system); return { text: 'done', messages: [{ role: 'assistant', content: 'done' }], tools: [], inputTokens: 0, outputTokens: 0, totalTokens: 0 } } })
  const id = await agent.openThread(root, config)
  await fs.promises.unlink(file)
  await readPluginRules(agent.pluginAgentsFile)
  await fs.promises.appendFile(agent.pluginAgentsFile, 'Extra plugin rule')
  await agent.resumeThread(id, root, config)
  const finished = new Promise(resolve => agent.once('event', function observe (event) { if (event.method === 'turn/completed') resolve(event); else agent.once('event', observe) }))
  await agent.startTurn(id, 'answer', root, config); await finished
  assert.match(systems[0], /Extra plugin rule/)
  assertSingleReportTemplate(systems[0])
  assert.match(systems[0], /frozen-rule/); assert.equal(systems[0].split('frozen-rule').length, 2)
  const restarted = new ApiAgent({ ...p, instructions: { mode: 'inline', text: 'new-rule' } }, store, async () => '')
  assert.equal(await restarted.resumeThread(id, root, config), id)
  assert.equal((await store.load(id)).instructions.text, 'frozen-rule')
  assert.equal((await restarted.listSessions(root)).data[0].id, id)
  assert.equal(profileFingerprint(p), profileFingerprint(restarted.profile))
  await assert.rejects(agent.openThread(root, config), /ENOENT/)
  agent.close(); restarted.close()
})

test('Codex app-server receives one custom layer and uses persisted snapshots on resume, rejecting cross-space IDs', async t => {
  const root = await directory(t), store = new AgentStore(root), service = new CodexService(), calls = [], config = settings()
  service.pluginAgentsFile = pluginAgentsPath(path.join(root, 'config.yaml'))
  service.sessionSpace = { engine: 'codex', key: 'private-fixture', native: path.join(root, 'native') }
  service.setContextStore(store)
  service.client.request = async (method, params) => { calls.push({ method, params }); return method === 'thread/list' ? { data: [{ id: 'owned', originator: 'tabby_codex_agent' }, { id: 'foreign', originator: 'tabby_codex_agent' }] } : { thread: { id: 'owned' } } }
  const id = await service.openThread(root, config)
  config.defaultInstructions.text = 'changed-default'
  await fs.promises.appendFile(service.pluginAgentsFile, 'Updated plugin rules')
  await service.resumeThread(id, root, config)
  const start = calls.find(c => c.method === 'thread/start').params.developerInstructions
  const resume = calls.find(c => c.method === 'thread/resume').params.developerInstructions
  assert.doesNotMatch(start, /Updated plugin rules/)
  assert.match(resume, /Updated plugin rules/)
  for (const prompt of [start, resume]) assertSingleReportTemplate(prompt)
  assert.match(start, /global rule/); assert.equal(start.split('global rule').length, 2)
  assert.match(resume, /global rule/); assert.doesNotMatch(resume, /changed-default/)
  assert.deepEqual((await service.listSessions(root)).data.map(s => s.id), [id])
  const count = calls.length
  await assert.rejects(service.resumeThread('foreign', root, config), /another space/)
  await assert.rejects(service.resumeThread(id, path.dirname(root), config), /workspace/)
  assert.equal(calls.length, count, 'foreign sessions must not reach the app-server')
})

test('Codex app-server receives a real image input and omits attachment bytes from portable history', async t => {
  const root = await directory(t), service = new CodexService(), config = settings()
  service.client.waitUntilReady = async () => {}
  let imageEnabled = false, turnInput
  service.client.request = async (method, params) => {
    if (method === 'account/read') return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
    if (method === 'model/list') return { data: [{ model: 'fixture', isDefault: true, inputModalities: imageEnabled ? ['text', 'image'] : ['text'] }] }
    if (method === 'turn/start') { turnInput = params.input; return { turn: { id: 'turn' } } }
    if (method === 'thread/read') return { thread: { id: 'thread', cwd: root, status: { type: 'idle' }, turns: [
      { id: 'turn', status: 'completed', items: [{ type: 'userMessage', content: turnInput }] },
    ] } }
    if (method === 'thread/goal/get') return { goal: null }
    throw new Error('Unexpected method ' + method)
  }
  const files = [{ kind: 'image', name: 'fixture.png', mime: 'image/png', data: 'iVBORw0KGgo=' },
    { kind: 'text', name: 'log.txt', text: 'private file contents' }]
  await assert.rejects(service.startTurn('thread', 'Inspect', root, config, '', files), /不支持图片/)
  assert.equal(turnInput, undefined)
  imageEnabled = true
  assert.equal(await service.startTurn('thread', 'Inspect', root, config, '', files), 'turn')
  assert.deepEqual(turnInput.find(part => part.type === 'image'), { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=' })
  assert.match(JSON.stringify(turnInput), /private file contents/)
  const exported = JSON.stringify(await service.exportContext('thread'))
  assert.match(exported, /fixture\.png/)
  assert.doesNotMatch(exported, /private file contents|iVBORw0KGgo=/)
})

test('instruction UI supports drafts, failure rollback, preview and explicit disable without model calls', async t => {
  const root = await directory(t), config = { store: { codexAgent: { ...settings(), apiProfiles: [] } }, save: async () => {} }
  const component = new CodexSettingsComponent(config, {}, { run: fn => fn() })
  component.instructionDraft.mode = 'inline'; component.instructionDraft.text = 'connection rule'; component.instructionChanged()
  assert.equal(config.store.codexAgent.codexInstructions, undefined)
  await component.previewInstructions(); assert.equal(component.instructionPreview.text, 'connection rule')
  await component.saveInstructions(); assert.deepEqual(config.store.codexAgent.codexInstructions, { mode: 'inline', text: 'connection rule' })
  component.instructionDraft.text = 'unsaved'
  config.save = async () => { throw new Error('disk') }
  await component.saveInstructions()
  assert.equal(config.store.codexAgent.codexInstructions.text, 'connection rule')
  assert.equal(component.instructionDraft.text, 'unsaved')
  component.discardInstructions(); assert.equal(component.instructionDraft.text, 'connection rule')
  component.instructionDraft.mode = 'file'; component.instructionDraft.path = path.join(root, 'missing.md')
  config.save = async () => {}
  await component.saveInstructions(); assert.equal(config.store.codexAgent.codexInstructions.mode, 'file')
  await component.previewInstructions(); assert.match(component.instructionNotice, /ENOENT/)
  component.ngOnDestroy()
})

test('Codex private sessions reject concurrent turns and reuse a completed context handoff without inference', async t => {
  const root = await directory(t), store = new AgentStore(root), config = settings(), calls = []
  const make = () => {
    const service = new CodexService()
    service.sessionSpace = { engine: 'codex', key: 'space', native: path.join(root, 'native') }
    service.setContextStore(store)
    service.client.request = async (method, params) => {
      calls.push(method)
      if (method === 'turn/start') return { turn: { id: 'turn' } }
      return { thread: { id: 'native', status: { type: 'idle' } } }
    }
    return service
  }
  const a = make(), b = make()
  const context = { sourceThreadId: 'source', sourceSpace: 'system:codex', sourceFingerprint: 'codex', cwd: root, messages: [{ role: 'user', content: 'preserve this context' }], turns: [], totalTokens: 0 }
  const id = await a.importContext(context, root, config)
  assert.equal(await b.importContext(context, root, config), id)
  assert.equal(calls.filter(method => method === 'thread/start').length, 1)
  assert.equal(calls.includes('turn/start'), false)
  await a.startTurn(id, 'start', root, config)
  await assert.rejects(b.startTurn(id, 'duplicate', root, config), /another window/)
  a.client.emit('event', { method: 'turn/completed', params: { threadId: id, turn: { id: 'turn' } } })
  await new Promise(resolve => setTimeout(resolve, 30))
  await b.startTurn(id, 'next', root, config)
  b.client.emit('event', { method: 'turn/completed', params: { threadId: id, turn: { id: 'turn' } } })
  await new Promise(resolve => setTimeout(resolve, 30))
})
