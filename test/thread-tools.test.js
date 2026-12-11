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
