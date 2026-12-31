const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const Module = require('node:module')
const ts = require('typescript')

const originalLoad = Module._load
const originalTsLoader = require.extensions['.ts']
Module._load = function (request, parent, isMain) {
  if (request === '@angular/core') return { Injectable: () => target => target, Component: () => target => target,
    Input: () => () => {}, Output: () => () => {}, ViewChild: () => () => {}, EventEmitter: class {} }
  if (['tabby-core', 'tabby-terminal', './terminal-output.service', './agent-backend.service'].includes(request)) return { ConfigProvider: class {} }
  if (request.endsWith('.pug') || request.endsWith('.css')) return ''
  if (request === './tab-tools') return { TAB_TOOLS: [{ type: 'namespace', name: 'tabby_tabs', tools: [] }] }
  return originalLoad.call(this, request, parent, isMain)
}
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true } }).outputText
  module._compile(output, filename)
}
const { CodexService } = require('../src/codex.service.ts')
const { CodexPanelComponent } = require('../src/codex-panel.component.ts')
const { CodexConfigProvider } = require('../src/config.ts')
const web = require('../src/web-tools.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTsLoader

test('old threads are upgraded and new threads retain Tabby tools on resume', async () => {
  const service = new CodexService()
  const calls = []
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    return { thread: { id: 'tool-thread' } }
  }
  const settings = { model: '', approvalPolicy: 'on-request', sandbox: 'workspace-write', threads: { '/project': 'old-thread' } }
  let persistedVersions
  Object.defineProperty(settings, 'tabToolVersions', {
    get: () => persistedVersions || {},
    set: value => { persistedVersions = value },
  })
  assert.equal(await service.openThread('/project', settings, 'old-thread'), 'tool-thread')
  assert.equal(calls[0].method, 'thread/start')
  assert.equal(calls[0].params.dynamicTools[0].name, 'tabby_tabs')
  assert.ok(calls[0].params.developerInstructions.includes(require('../src/tabby-knowledge.json').skill))
  assert.equal(calls[0].params.dynamicTools[1].name, 'tabby_tasks')
  assert.ok(calls[0].params.dynamicTools[1].tools.some(tool => tool.name === 'scheduled_task_create'))
  assert.equal(settings.tabToolThreads['/project'], 'tool-thread')
  assert.equal(persistedVersions['tool-thread'], 8)
  assert.equal(await service.openThread('/project', settings, 'tool-thread'), 'tool-thread')
  assert.equal(calls[1].method, 'thread/resume')
  assert.equal(calls[1].params.excludeTurns, true)
  assert.ok(calls[1].params.developerInstructions.includes(require('../src/tabby-knowledge.json').skill))
})

test('a saved thread without a rollout is replaced without starting inference', async () => {
  const service = new CodexService(), calls = []
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/resume') throw new Error('no rollout found for thread id unsent-thread')
    assert.equal(method, 'thread/start')
    return { thread: { id: 'replacement' } }
  }
  const settings = { model: 'chosen', reasoningEffort: 'high', approvalPolicy: 'never', sandbox: 'read-only',
    threads: { '/project': 'unsent-thread' }, tabToolThreads: { '/project': 'unsent-thread' } }
  assert.equal(await service.openThread('/project', settings, 'unsent-thread'), 'replacement')
  assert.deepEqual(calls.map(call => call.method), ['thread/resume', 'thread/start'])
  assert.equal(calls[1].params.model, 'chosen')
  assert.equal(calls[1].params.dynamicTools[0].name, 'tabby_tabs')
  assert.equal(settings.tabToolThreads['/project'], 'replacement')
})

test('CLI upgrade retains persisted thread IDs and only recreates a known unsent conversation', async () => {
  const service = new CodexService(), calls = []
  const settings = { model: 'chosen', approvalPolicy: 'never', sandbox: 'read-only' }
  let freshId = 'empty'
  service.client.request = async (method, params) => {
    calls.push(method)
    if (method === 'thread/start') return { thread: { id: freshId } }
    assert.equal(method, 'thread/resume')
    if (params.threadId === 'persisted') return { thread: { id: 'persisted' } }
    throw new Error('no rollout found for thread id ' + params.threadId)
  }
  assert.equal(await service.openThread('/project', settings), 'empty')
  service.client.generation++
  assert.equal(await service.resumeExistingThread('persisted', '/project', settings, true), 'persisted')
  await assert.rejects(service.resumeExistingThread('unknown', '/project', settings, true), /no rollout/)
  freshId = 'replacement'
  assert.equal(await service.resumeExistingThread('empty', '/project', settings, true), 'replacement')
  assert.deepEqual(calls, ['thread/start', 'thread/resume', 'thread/resume', 'thread/resume', 'thread/start'])
})

test('resume errors never replace a thread with recoverable context or unrelated failures', async () => {
  for (const message of ['permission denied', 'model not found', 'no rollout found for thread id saved']) {
    const service = new CodexService(), calls = []
    service.resumeThread = async () => { throw new Error(message) }
    service.client.request = async method => { calls.push(method); throw new Error('unexpected start') }
    service.setContextStore({ loadCodexContext: async () => message.startsWith('no rollout') ? { messages: [{ role: 'user', content: 'keep this' }] } : undefined })
    const settings = { tabToolThreads: { '/project': 'saved' } }
    await assert.rejects(service.openThread('/project', settings, 'saved'), { message })
    assert.deepEqual(calls, [])
    assert.equal(settings.tabToolThreads['/project'], 'saved')
  }
})

test('resume waits for a retiring writer without replacing history or submitting work', async () => {
  const service = new CodexService(), calls = []
  service.client.connected = true
  service.client.generation = 1
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    if (calls.length === 1) throw Object.assign(new Error('thread saved already has an active writer'), { rpcRejected: true, code: -32600 })
    return { thread: { id: 'saved', status: { type: 'idle' } } }
  }
  const settings = { model: 'chosen', reasoningEffort: 'high', approvalPolicy: 'never', sandbox: 'read-only', tabToolThreads: { '/project': 'saved' } }
  assert.equal(await service.openThread('/project', settings, 'saved'), 'saved')
  assert.deepEqual(calls.map(call => call.method), ['thread/resume', 'thread/resume'])
  assert.deepEqual(calls[0].params, calls[1].params)
  assert.equal(settings.tabToolThreads['/project'], 'saved')
})

test('writer recovery opens a fresh thread after bounded retries without touching the occupied thread', async () => {
  const service = new CodexService(), calls = [], notices = []
  service.client.connected = true
  const settings = { model: 'chosen', tabToolThreads: { '/project': 'saved' } }
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/resume') throw Object.assign(new Error('thread saved already has an active writer'), { rpcRejected: true, code: -32600 })
    assert.equal(method, 'thread/start')
    return { thread: { id: 'fresh' } }
  }
  assert.equal(await service.openThread('/project', settings, 'saved', notice => notices.push(notice)), 'fresh')
  assert.deepEqual(calls.map(call => call.method), ['thread/resume', 'thread/resume', 'thread/resume', 'thread/resume', 'thread/start'])
  assert.equal(calls.at(-1).params.model, 'chosen')
  assert.equal(settings.tabToolThreads['/project'], 'fresh')
  assert.deepEqual(notices, ['new-session'])
})

test('writer recovery leaves the saved thread alone on unknown transport results and unrelated errors', async () => {
  for (const failure of [
    new Error('thread saved already has an active writer: observation timed out'),
    Object.assign(new Error('permission denied'), { rpcRejected: true, code: -32600 }),
  ]) {
    const service = new CodexService(), calls = []
    service.client.connected = true
    service.client.request = async method => { calls.push(method); throw failure }
    const settings = { model: '', tabToolThreads: { '/project': 'saved' } }
    await assert.rejects(service.openThread('/project', settings, 'saved'), error => error === failure)
    assert.equal(calls.length, 1)
    assert.ok(calls.every(method => method === 'thread/resume'))
    assert.equal(settings.tabToolThreads['/project'], 'saved')
  }
})

for (const mode of ['interrupt', 'interrupt-fails', 'missing-turn-id', 'already-attached', 'server-changes', 'before-start', 'storage-error']) {
  test(`startup recovery handles a busy pre-upgrade Codex session (${mode})`, async () => {
    const service = new CodexService(), calls = [], notices = [], saved = new Map()
    service.client.connected = true
    service.client.generation = 1
    const settings = { model: 'chosen', tabToolThreads: { '/project': 'old' } }
    let status = 'inProgress'
    service.client.request = async (method, params, beforeSend) => {
      if (mode === 'before-start' && method === 'thread/start') service.client.generation++
      beforeSend?.()
      calls.push({ method, params })
      const thread = { id: 'old', cwd: '/project', status: { type: status === 'inProgress' ? 'active' : 'idle' }, historyMode: 'paginated' }
      if (method === 'thread/resume' || method === 'thread/read') return { thread }
      if (method === 'thread/turns/list') return { data: mode === 'missing-turn-id' ? [] : [{ id: 'old-turn', status,
        items: [{ id: 'question', type: 'userMessage', content: [{ type: 'text', text: 'original question' }] }] }] }
      if (method === 'turn/interrupt') {
        assert.deepEqual(params, { threadId: 'old', turnId: 'old-turn' })
        if (mode === 'interrupt-fails') throw new Error('Interrupt not available')
        if (mode === 'server-changes') service.client.generation++
        status = 'interrupted'
        service.client.emit('event', { method: 'turn/completed', params: { threadId: 'old' } })
        return {}
      }
      if (method === 'thread/goal/get') return { goal: null }
      if (method === 'thread/start') return { thread: { id: 'fresh' } }
      if (method === 'thread/unsubscribe') { assert.equal(params.threadId, 'old'); return {} }
      assert.fail(`Unexpected request ${method}`)
    }
    if (mode === 'already-attached') await service.resumeThread('old', '/project', settings)
    service.setContextStore({ loadCodexContext: async id => {
      if (mode === 'storage-error' && status === 'interrupted') throw new Error('disk permission denied')
      return saved.get(id)
    }, loadCodexContextRecord: async () => undefined,
      saveCodexContext: async (id, context) => saved.set(id, context) })
    const opened = service.openThread('/project', settings, 'old', notice => notices.push(notice))
    const failure = ['server-changes', 'before-start'].includes(mode) ? /connection changed/ : mode === 'storage-error' ? /disk permission denied/ : undefined
    if (failure) {
      await assert.rejects(opened, failure)
      assert.deepEqual(notices, [])
      assert.equal(settings.tabToolThreads['/project'], 'old')
    } else {
      assert.equal(await opened, 'fresh')
      assert.deepEqual(notices, [mode === 'interrupt' ? 'interrupted' : 'new-session'])
      assert.equal(settings.tabToolThreads['/project'], 'fresh')
    }
    assert.equal(calls.filter(call => call.method === 'turn/interrupt').length, ['missing-turn-id', 'already-attached'].includes(mode) ? 0 : 1)
    assert.equal(calls.filter(call => call.method === 'thread/start').length, failure ? 0 : 1)
    assert.equal(calls.filter(call => call.method === 'thread/unsubscribe').length, failure || mode === 'already-attached' ? 0 : 1)
    assert.equal(saved.get('fresh')?.messages[0].content, mode === 'interrupt' ? 'original question' : undefined)
    assert.equal(saved.get('fresh')?.turns[0].status, mode === 'interrupt' ? 'interrupted' : undefined)
  })
}

test('writer wait stops when its app-server is replaced', async () => {
  const service = new CodexService()
  service.client.connected = true
  let calls = 0
  const failure = Object.assign(new Error('thread saved already has an active writer'), { rpcRejected: true, code: -32600 })
  service.client.request = async () => {
    calls++
    setImmediate(() => { service.client.generation++ })
    throw failure
  }
  await assert.rejects(service.resumeThread('saved', '/project', { model: '' }), error => error === failure)
  assert.equal(calls, 1)
})

test('writer recovery does not retry over a known active turn', async () => {
  const service = new CodexService()
  service.client.connected = true
  service.client.emit('event', { method: 'turn/started', params: { threadId: 'saved' } })
  let calls = 0
  const failure = Object.assign(new Error('thread saved already has an active writer'), { rpcRejected: true, code: -32600 })
  service.client.request = async () => { calls++; throw failure }
  await assert.rejects(service.resumeThread('saved', '/project', { model: '' }), error => error === failure)
  assert.equal(calls, 1)
})

test('session history lists this plugin\'s sessions for the current directory', async () => {
  const service = new CodexService()
  const calls = []
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    return { data: [
      { id: 'plugin-1', cwd: '/project', originator: 'tabby_codex_agent', source: 'vscode', preview: 'A task' },
      { id: 'other-1', cwd: '/project', originator: 'another_app', preview: 'Other task' },
    ], nextCursor: 'next-page' }
  }
  const page = await service.listSessions('/project', 'first-page')
  assert.deepEqual(page.data.map(session => session.id), ['plugin-1'])
  assert.equal(page.nextCursor, 'next-page')
  assert.deepEqual(calls[0], { method: 'thread/list', params: {
    cwd: '/project', cursor: 'first-page', limit: 100, sortKey: 'updated_at', sortDirection: 'desc', sourceKinds: ['cli', 'vscode', 'appServer'],
  } })
})

test('session history skips pages from other clients and retains only Tabby sessions', async () => {
  const service = new CodexService()
  const cursors = []
  service.client.request = async (method, params) => {
    assert.equal(method, 'thread/list')
    cursors.push(params.cursor)
    return params.cursor === null
      ? { data: [{ id: 'cli-session', originator: 'codex_cli_rs' }], nextCursor: 'second' }
      : { data: [{ id: 'tabby-session', originator: 'tabby_codex_agent', source: 'vscode' }], nextCursor: null }
  }
  const page = await service.listSessions('/project')
  assert.deepEqual(page.data.map(session => session.id), ['tabby-session'])
  assert.deepEqual(cursors, [null, 'second'])
  assert.equal(page.nextCursor, null)
})

test('session history rejects repeating cursors instead of looping forever', async () => {
  const service = new CodexService()
  service.client.request = async () => ({ data: [], nextCursor: 'repeat' })
  await assert.rejects(service.listSessions('/project'), /重复分页游标/)
})

test('selected reasoning effort reaches new threads, resumed threads and subsequent turns', async () => {
  const service = new CodexService()
  const calls = []
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    return { thread: { id: 'thread-1' }, turn: { id: 'turn-1' } }
  }
  const settings = { model: 'model-a', reasoningEffort: 'ultra', sandbox: 'workspace-write', approvalPolicy: 'on-request' }
  await service.openThread('/project', settings)
  await service.resumeThread('thread-1', '/project', settings)
  await service.startTurn('thread-1', 'Task', '/project', settings)
  assert.equal(calls[0].params.config.model_reasoning_effort, 'ultra')
  assert.equal(calls[1].params.config.model_reasoning_effort, 'ultra')
  assert.equal(calls[2].params.effort, 'ultra')
  assert.equal(calls[2].params.model, 'model-a')
  assert.equal(calls[2].params.summary, 'auto')
})

test('the Codex sidebar passes its selected model, thinking level and default permissions to the next turn', async () => {
  const service = new CodexService()
  const calls = []
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    if (method === 'account/read') return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
    if (method === 'model/list') return { data: [{ model: 'chosen-model', displayName: 'Chosen', defaultReasoningEffort: 'medium',
      supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] }] }
    assert.equal(method, 'turn/start')
    return { turn: { id: 'next-turn' } }
  }
  const settings = new CodexConfigProvider().defaults.codexAgent
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, service,
    { run: fn => fn() }, {}, {})
  panel.loading = false
  panel.threadId = 'existing-thread'
  panel.prompt = '/model chosen-model'
  await panel.send()
  assert.equal(settings.model, 'chosen-model')
  assert.equal(settings.reasoningEffort, '')
  await panel.openModelPicker()
  await panel.selectReasoningEffort('high')
  assert.equal(calls.some(call => call.method === 'turn/start'), false)
  await service.startTurn(panel.threadId, 'Do a task', '/project', panel.settings)
  const { params } = calls.at(-1)
  assert.equal(params.threadId, 'existing-thread')
  assert.equal(params.model, 'chosen-model')
  assert.equal(params.effort, 'high')
  assert.deepEqual(params.sandboxPolicy, { type: 'workspaceWrite', writableRoots: ['/project'], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false })
  assert.equal(params.approvalPolicy, 'on-request')
})

test('resolved model and reasoning defaults are tracked per thread and updated by accepted turns', async () => {
  const service = new CodexService()
  service.client.request = async method => method === 'turn/start'
    ? { turn: { id: 'turn-1' } }
    : { thread: { id: method === 'thread/start' ? 'one' : 'two' }, model: 'resolved-default', reasoningEffort: 'high' }
  const settings = { model: '', reasoningEffort: '', sandbox: 'read-only', approvalPolicy: 'never' }
  await service.openThread('/project', settings)
  await service.resumeThread('two', '/project', settings)
  assert.deepEqual(service.getThreadConfiguration('one'), { model: 'resolved-default', reasoningEffort: 'high' })
  await service.startTurn('one', 'Task', '/project', { ...settings, model: 'chosen', reasoningEffort: 'ultra' })
  assert.deepEqual(service.getThreadConfiguration('one'), { model: 'chosen', reasoningEffort: 'ultra' })
  assert.deepEqual(service.getThreadConfiguration('two'), { model: 'resolved-default', reasoningEffort: 'high' })
  service.client.request = async () => { throw new Error('Usage limit exceeded') }
  await assert.rejects(service.startTurn('one', 'Task', '/project', { ...settings, model: 'rejected' }))
  assert.equal(service.getThreadConfiguration('one').model, 'chosen')
})

test('model list includes visible models across pages and chosen model reaches the next turn', async () => {
  const service = new CodexService()
  const calls = []
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    if (method === 'account/read') return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
    if (method === 'model/list') return params.cursor
      ? { data: [{ model: 'model-b', displayName: 'B', hidden: false }], nextCursor: null }
      : { data: [{ model: 'model-a', displayName: 'A', hidden: false }, { model: 'hidden', hidden: true }], nextCursor: 'page-2' }
    return { turn: { id: 'turn-1' } }
  }
  assert.deepEqual((await service.listModels()).map(model => model.model), ['model-a', 'model-b'])
  await service.startTurn('thread-1', 'Do a task', '/project', { sandbox: 'workspace-write', approvalPolicy: 'on-request', model: 'model-b' })
  assert.equal(calls.at(-1).params.model, 'model-b')
})

test('Codex model discovery rejects a logged-out account before requesting the bundled catalog', async () => {
  const service = new CodexService()
  const calls = []
  let status = { account: null, requiresOpenaiAuth: true }
  service.client.request = async (method, params, beforeSend) => {
    beforeSend?.()
    calls.push(method)
    return method === 'account/read' ? status : { data: [{ model: 'fixture' }] }
  }
  await assert.rejects(service.listModels(), /not logged in/)
  assert.deepEqual(calls, ['account/read'])
  status = { unexpected: true }
  await assert.rejects(service.listModels(), /unsupported response/)
  assert.equal(calls.includes('model/list'), false)
  status = { account: null, requiresOpenaiAuth: false }
  assert.equal((await service.listModels())[0].model, 'fixture', 'a configured provider may explicitly require no OpenAI account')
  service.sessionSpace = { key: 'private:codex', engine: 'codex', native: '/private' }
  await assert.rejects(service.listModels(), /not logged in to ChatGPT/)
  status = { account: { type: 'apiKey' }, requiresOpenaiAuth: true }
  await assert.rejects(service.listModels(), /not logged in to ChatGPT/)
})

test('resuming a pre-capabilities thread preserves context and upgrades tools without inference', async () => {
  const service = new CodexService()
  const calls = [], saved = new Map()
  const transcript = [{ role: 'user', content: 'Keep the server running' }]
  const oldContext = { sourceThreadId: 'api-source', sourceFingerprint: 'api', cwd: '/project', messages: transcript, turns: [], totalTokens: 12 }
  service.setContextStore({
    loadCodexContext: async id => id === 'old' ? oldContext : saved.get(id)?.context,
    loadCodexContextRecord: async id => saved.get(id),
    saveCodexContext: async (id, context, goalPending) => saved.set(id, { context, goalPending }),
  })
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/resume') return { thread: { id: 'old', status: { type: 'idle' } } }
    if (method === 'thread/read') return { thread: { id: 'old', cwd: '/project', status: { type: 'idle' }, turns: [{ id: 'turn', status: 'completed', items: [{ id: 'answer', type: 'agentMessage', text: 'Server is running' }] }] } }
    if (method === 'thread/goal/get') return { goal: { objective: 'Inspect server', status: 'active', tokenBudget: 100, tokensUsed: 20 } }
    if (method === 'thread/start') return { thread: { id: 'upgraded' } }
    if (method === 'thread/goal/set') return {}
    throw new Error(`Unexpected request ${method}`)
  }
  const settings = { model: '', sandbox: 'workspace-write', approvalPolicy: 'on-request', tabToolThreads: { '/project': 'old' } }
  assert.equal(await service.resumeExistingThread('old', '/project', settings), 'old')
  assert.deepEqual(calls.map(call => call.method), ['thread/resume'])
  assert.equal(settings.tabToolThreads['/project'], 'old')
  assert.equal(saved.size, 0)
  calls.length = 0
  assert.equal(await service.resumeThread('old', '/project', settings), 'upgraded')
  assert.equal(saved.get('upgraded').context.messages[0].content, transcript[0].content)
  assert.ok(saved.get('upgraded').context.messages.some(m => m.content === 'Server is running'))
  assert.equal(saved.get('upgraded').goalPending, true)
  assert.equal(settings.tabToolVersions.upgraded, 8)
  assert.equal(settings.tabToolThreads['/project'], 'upgraded')
  assert.equal(calls.some(c => c.method === 'turn/start'), false)
  const start = calls.find(c => c.method === 'thread/start')
  assert.match(start.params.developerInstructions, /Tabby application skill/)
  assert.match(start.params.developerInstructions, /Keep the server running/)
  assert.equal(calls.find(c => c.method === 'thread/goal/set').params.status, 'paused')
})

test('recovered process resumes the same private thread only for a new explicit turn, preserving model, cwd, instructions and permissions', async () => {
  const service = new CodexService(), calls = []
  service.sessionSpace = { key: 'private:test', native: '/private/codex', engine: 'codex' }
  service.setContextStore({
    loadNativeSession: async () => ({ spaceKey: 'private:test', cwd: '/project', instructions: { version: 1, source: 'connection:inline', hash: require('node:crypto').createHash('sha256').update('Retain this restriction').digest('hex'), text: 'Retain this restriction', createdAt: Date.now() } }),
    loadCodexContext: async () => ({ messages: [{ role: 'user', content: 'Prior commands have already run' }] }),
    loadCodexContextRecord: async () => undefined,
    lockNativeSession: async () => async () => {},
  })
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    return method === 'turn/start' ? { turn: { id: 'explicit-new-turn' } } : { thread: { id: 'original', status: { type: 'idle' } } }
  }
  const settings = { model: 'chosen-model', reasoningEffort: 'high', approvalPolicy: 'on-request', sandbox: 'read-only', tabToolVersions: { original: 8 } }
  service.client.generation = 1
  await service.resumeThread('original', '/project', settings)
  calls.length = 0
  service.client.generation = 2
  service.client.emit('recovered')
  assert.deepEqual(calls, [], 'connection recovery must not start or resume model work')
  await service.startTurn('original', 'Now inspect the actual terminal before proceeding', '/project', settings)
  assert.deepEqual(calls.map(x => x.method), ['thread/resume', 'turn/start'])
  assert.equal(calls[0].params.threadId, 'original')
  assert.equal(calls[0].params.cwd, '/project')
  assert.equal(calls[0].params.model, 'chosen-model')
  assert.equal(calls[0].params.sandbox, 'read-only')
  assert.equal(calls[0].params.approvalPolicy, 'on-request')
  assert.match(calls[0].params.developerInstructions, /Retain this restriction/)
  assert.match(calls[0].params.developerInstructions, /Prior commands have already run/)
  assert.equal(calls[1].params.sandboxPolicy.type, 'readOnly')
  assert.deepEqual(calls[1].params.input, [{ type: 'text', text: 'Now inspect the actual terminal before proceeding' }])
  assert.equal(service.sessionSpace.native, '/private/codex')
  service.client.emit('event', { method: 'turn/completed', params: { threadId: 'original' } })
})

test('disconnect cleanup releases private locks without cancelling the managed recovery controller', async () => {
  const service = new CodexService(), calls = []
  service.sessionLocks.set('active-before-failure', async () => { calls.push('release') })
  service.client.waitForCleanup = async () => { calls.push('cleanup') }
  service.client.close = async () => { assert.fail('disconnect must not abort an ongoing installation recovery') }
  service.client.emit('disconnected', new Error('recovering installation'))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['cleanup', 'release'])
})

function fastPanel (models, options = {}) {
  const service = new CodexService()
  const calls = []
  service.client.runningVersion = { core: options.version || [0, 177, 4] }
  Object.defineProperty(service.client, 'isConnected', { get: () => true })
  service.client.request = async (method, params) => {
    calls.push({ method, params })
    if (method === 'account/read') return { account: { type: 'chatgpt' } }
    if (method === 'model/list') return { data: models }
    if (method === 'thread/start' || method === 'thread/resume') return { thread: { id: 'chat' }, model: 'alpha', serviceTier: options.serviceTier ?? null }
    if (method === 'thread/goal/set') return {}
    assert.equal(method, 'turn/start')
    return { turn: { id: 'new-turn' } }
  }
  const settings = new CodexConfigProvider().defaults.codexAgent
  settings.reasoningEffort = 'high'
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, service, { run: fn => fn() }, {}, {})
  Object.assign(panel, { loading: false, connected: true, threadId: 'chat', cwd: '/project' })
  const command = async text => { panel.onPromptChanged(text); await panel.send() }
  return { panel, service, calls, settings, command }
}

test('/fast checks the resolved model, toggles without inference, and sends a non-sticky override on subsequent turns', async () => {
  const { command, panel, calls, settings, service } = fastPanel([
    { model: 'other', isDefault: true, serviceTiers: [] },
    { model: 'alpha', serviceTiers: [{ id: 'ultrafast' }, { id: 'priority', name: 'Fast' }], additionalSpeedTiers: ['fast'] },
  ])
  await service.openThread(panel.cwd, settings)
  panel.onPromptChanged('/fa')
  assert.deepEqual(panel.visibleSlashCommands.map(item => item.command), ['/fast'])
  await command('/help')
  assert.match(panel.status, /\/fast/)
  await command('/fast status')
  assert.equal(panel.fastEnabled, false)
  await command('/FAST')
  assert.equal(panel.fastEnabled, true)
  assert.match(panel.status, /额度/)
  await command('/fast on')
  await command('/fast status')
  assert.equal(panel.fastEnabled, true)
  assert.equal(panel.prompt, '')
  assert.equal(panel.entries.length, 0)
  assert.equal(calls.some(c => c.method === 'turn/start' || c.method === 'thread/goal/set'), false)
  assert.equal(settings.turnSpeed, undefined)
  assert.equal(settings.model, '')
  await command('do a task')
  assert.equal(calls.at(-1).method, 'turn/start', panel.status)
  const { params } = calls.at(-1)
  assert.equal(params.serviceTierForTurn, 'priority')
  assert.equal(params.serviceTier, undefined)
  assert.equal(params.effort, 'high')
  assert.equal(params.input.at(-1).text, 'do a task')
  await command('/fast off')
  assert.equal(panel.fastEnabled, true, 'busy guard must not steer or change a running turn')
  assert.equal(calls.at(-1).params, params)
  panel.busy = false
  panel.turnId = ''
  await command('/fast')
  assert.equal(panel.fastEnabled, false)
  await panel.continueTask()
  assert.equal(calls.at(-1).params.serviceTierForTurn, 'default')
  assert.equal(calls.filter(c => c.method === 'turn/start').length, 2)
})

test('/fast honors the inherited thread tier and cannot opt into unadvertised or unrelated tiers', async () => {
  const { command, panel, calls, settings, service } = fastPanel([
    { model: 'alpha', additionalSpeedTiers: ['fast'] },
    { model: 'beta', serviceTiers: [{ id: 'flex' }], additionalSpeedTiers: ['fast'] },
    { model: 'gamma', serviceTiers: [{ id: 'ultrafast' }] },
  ], { serviceTier: 'priority' })
  await service.openThread(panel.cwd, settings)
  assert.equal(panel.fastEnabled, true)
  await command('/fast')
  assert.equal(panel.fastEnabled, false)
  await command('/fast on')
  assert.equal(panel.fastEnabled, true)
  assert.equal(panel.withSpeed({ model: 'beta' }).turnSpeed, undefined)
  assert.equal(panel.withSpeed(settings).turnSpeed.tier, 'fast')
  await command('/model beta')
  assert.equal(panel.fastEnabled, false)
  for (const model of ['beta', 'gamma', 'missing']) {
    settings.model = model
    await command('/fast on')
    assert.match(panel.status, /未提供 Fast/)
    assert.equal(panel.withSpeed(settings).turnSpeed, undefined)
  }
  await command('/fast on now')
  assert.match(panel.status, /\/fast \[on\|off\|status\]/)
  assert.ok(!calls.some(call => call.method === 'turn/start'))
})

test('older Codex uses serviceTier and clears only Tabby overrides on a different model or /fast off', async () => {
  const { command, panel, calls, settings, service } = fastPanel([{ model: 'alpha', additionalSpeedTiers: ['fast'] }], { version: [0, 125, 0] })
  await service.openThread(panel.cwd, settings)
  await command('/fast on')
  const turn = async (id, s) => {
    await service.startTurn(id, 'work', panel.cwd, s)
    return calls.at(-1).params
  }
  const accelerated = panel.withSpeed(settings)
  assert.equal((await turn('chat', accelerated)).serviceTier, 'fast')
  assert.equal((await turn('other', accelerated)).serviceTier, undefined)
  assert.equal((await turn('chat', { ...accelerated, model: 'plain' })).serviceTier, null)
  assert.equal((await turn('chat', { ...settings, model: 'plain' })).serviceTier, undefined)
  settings.model = 'alpha'
  await command('/fast off')
  assert.equal((await turn('chat', panel.withSpeed(settings))).serviceTier, null)
  await service.resumeThread('chat', panel.cwd, settings)
  assert.equal(calls.at(-1).params.serviceTier, null)
  assert.equal((await turn('chat', settings)).serviceTier, undefined)
  assert.ok(!calls.some(c => 'serviceTierForTurn' in c.params))
})

test('stale /fast discovery, unsupported connections and failed reads never send a prompt or change speed', async () => {
  const { command, panel, calls, settings, service } = fastPanel([])
  settings.model = 'alpha'
  let resolve
  service.listModels = () => new Promise(done => { resolve = done })
  const stale = command('/fast')
  panel.threadId = 'another'
  resolve([{ model: 'alpha', serviceTiers: [{ id: 'priority' }] }])
  await stale
  assert.equal(panel.fastEnabled, false)
  assert.equal(panel.modelSaving, false)
  service.listModels = async () => { throw new Error('offline') }
  await command('/fast')
  assert.match(panel.status, /offline/)
  service.profile = { id: 'deepseek-test', provider: 'deepseek', model: 'alpha' }
  panel.profileId = service.profile.id
  settings.apiProfiles = [service.profile]
  panel.workflows = [{ enabled: true, cwd: panel.cwd, alias: 'faster', title: 'Task' }]
  service.listModels = async () => [{ model: 'alpha' }]
  panel.onPromptChanged('/fast')
  assert.equal(panel.visibleSlashCommands[0].command, '/fast')
  await command('/fast on')
  assert.match(panel.status, /未提供 Fast/)
  assert.equal(calls.length, 0)
})

test('refreshing models drops stale Fast capability and an old workflow alias cannot toggle Fast', async () => {
  const models = [{ model: 'alpha', serviceTiers: [{ id: 'priority' }] }]
  const { command, panel, calls, settings, service } = fastPanel(models)
  await service.openThread(panel.cwd, settings)
  panel.useWorkflow({ alias: 'fast' })
  assert.match(panel.memoryNotice, /\/fast/)
  assert.equal(panel.prompt, '')
  await command('/fast on')
  assert.equal(panel.fastEnabled, true)
  models[0].serviceTiers = []
  await panel.openModelPicker()
  assert.equal(panel.fastEnabled, false)
  assert.equal(panel.withSpeed(settings).turnSpeed, undefined)
  assert.equal(calls.some(call => call.method === 'turn/start'), false)
})

test('a timed-out legacy Fast request is never replayed and the next explicit send restores the native tier', async () => {
  const { command, panel, calls, settings, service } = fastPanel([{ model: 'alpha', additionalSpeedTiers: ['fast'] }],
    { version: [0, 125, 0], serviceTier: 'flex' })
  await service.openThread(panel.cwd, settings)
  await command('/fast on')
  const original = service.client.request
  let attempts = 0
  service.client.request = async (method, params) => {
    if (method === 'turn/start' && ++attempts === 1) throw new Error('timeout')
    return original(method, params)
  }
  await assert.rejects(service.startTurn('chat', 'first', panel.cwd, panel.withSpeed(settings)), /timeout/)
  assert.equal(attempts, 1)
  await service.startTurn('chat', 'second', panel.cwd, settings)
  assert.equal(attempts, 2)
  assert.equal(calls.at(-1).params.serviceTier, 'flex')
  assert.equal(calls.at(-1).params.input[0].text, 'second')
})

test('Codex offers a distinct fallback namespace on interactive threads only and leaves native web settings alone', async () => {
  const service = new CodexService(), calls = []
  service.client.request = async (method, params) => {
    calls.push(params)
    return { thread: { id: 'thread-' + calls.length } }
  }
  for (const options of [{}, { nativeWeb: { codex: { webEnabled: false } } }, { backgroundTask: 'run' }, { decisionOnly: true }]) {
    const settings = { ...new CodexConfigProvider().defaults.codexAgent, ...options }
    await service.openThread('/project', settings)
    const args = calls.at(-1)
    const group = args.dynamicTools.find(t => t.name === 'tabby_web')
    if (!Object.keys(options).length) {
      assert.deepEqual(group.tools.map(t => t.name), ['web_search', 'web_fetch'])
      assert.match(args.developerInstructions, /Prefer your permitted native search/)
      assert.match(args.developerInstructions, /Never switch tools after a user refusal/)
    } else {
      assert.equal(group, undefined)
      assert.doesNotMatch(args.developerInstructions, /Online verification/)
    }
    assert.equal(args.config?.web_search, options.decisionOnly ? 'disabled' : undefined)
  }
})

test('Codex web fallback checks the active turn, exact query and opt-out without authorizing terminal commands', async t => {
  const service = new CodexService(), replies = []
  const settings = new CodexConfigProvider().defaults.codexAgent
  const panel = new CodexPanelComponent({ store: { codexAgent: settings } }, service, { run: fn => fn() }, {}, {})
  Object.assign(panel, { busy: true, turnId: 'turn', threadId: 'thread', connected: true, loading: false })
  service.client.respond = (id, data) => replies.push({ id, ...data })
  const read = t.mock.method(web, 'readWeb', async (_name, url) => JSON.stringify({ url: url.href, content: 'PUBLIC' }))
  const request = (id, extra = {}) => panel.handleEvent({ method: 'item/tool/call', id, params: {
    namespace: 'tabby_web', tool: 'web_search', threadId: 'thread', turnId: 'turn', arguments: { query: 'public search' }, ...extra,
  } })
  const flush = () => new Promise(resolve => setImmediate(resolve))
  request(1)
  await flush()
  assert.equal(replies[0].success, true)
  assert.equal(JSON.parse(replies[0].contentItems[0].text).content, 'PUBLIC')
  assert.equal(panel.request, undefined)
  settings.nativeWeb = { codex: { webAutoApprove: false } }
  settings.approvalPolicy = 'never'
  request(2)
  assert.match(panel.request.title, /public search/)
  panel.decide('decline')
  await flush()
  assert.equal(replies[1].success, false)
  assert.equal(read.mock.callCount(), 1)
  request(3, { tool: 'web_fetch', arguments: { url: 'https://example.org/docs' } })
  assert.ok(panel.request.title.includes('https://example.org/docs'))
  panel.decide('accept')
  await flush()
  assert.equal(replies[2].success, true)
  request(4)
  panel.cancelWorkflowOperations()
  assert.equal(panel.request, undefined)
  await flush()
  settings.nativeWeb = {}
  request(5, { turnId: 'stale' })
  request(6, { arguments: { query: 'test', source: 'unsupported' } })
  request(7, { tool: 'send_input', arguments: { text: 'no' } })
  settings.nativeWeb = { codex: { webEnabled: false } }
  request(8)
  await flush()
  assert.equal(replies.length, 8)
  assert.ok(replies.slice(3).every(r => r.success === false))
  assert.equal(read.mock.callCount(), 2)
})
