const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const Module = require('node:module')
const ts = require('typescript')

const originalLoad = Module._load
const originalTsLoader = require.extensions['.ts']
Module._load = function (request, parent, isMain) {
  if (request === '@angular/core') return { Component: () => target => target, Input: () => () => {}, Output: () => () => {}, ViewChild: () => () => {}, EventEmitter: class {} }
  if (request === 'tabby-core') return { ConfigService: class {} }
  if (request === 'tabby-terminal') return { BaseTerminalTabComponent: class {} }
  if (request === './codex.service' || request === './terminal-output.service' || request === './tab-tools' || request === './agent-backend.service') return {}
  if (request.endsWith('.pug') || request.endsWith('.css')) return ''
  return originalLoad.call(this, request, parent, isMain)
}
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true } }).outputText
  module._compile(output, filename)
}
const { CodexPanelComponent } = require('../src/codex-panel.component.ts')
const { answersComplete, formatAnswers, isUserInputMethod } = require('../src/user-input.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTsLoader
const fakeTabTools = { releaseOwner: () => {}, getControl: () => undefined, controls$: { value: [] } }

test('API panels bind independent connections and keep model and history settings scoped to their profile', async () => {
  const { EventEmitter } = require('node:events')
  const profiles = [
    { id: 'one', name: 'DeepSeek', model: 'deepseek-test', reasoningEffort: '', threads: {} },
    { id: 'two', name: 'Claude', model: 'claude-test', reasoningEffort: '', threads: {} },
  ]
  const settings = { model: 'codex-model', threads: { '/project': 'codex-thread' }, apiProfiles: profiles }
  const closed = []
  const factory = { defaultProfileId: 'one', create: id => ({ profile: { ...profiles.find(profile => profile.id === id) },
    client: Object.assign(new EventEmitter(), { close: () => closed.push(id) }) }) }
  const config = { store: { codexAgent: settings } }
  const first = new CodexPanelComponent(config, {}, { run: fn => fn() }, {}, fakeTabTools, factory)
  const second = new CodexPanelComponent(config, {}, { run: fn => fn() }, {}, fakeTabTools, factory)
  first.loading = false
  first.cwd = '/project'
  first.reconnect = async () => { first.settings.threads[first.cwd] = 'api-thread-two' }
  first.settings.threads['/project'] = 'api-thread-one'
  assert.equal(first.currentModel, 'deepseek-test')
  await first.selectConnection('two')
  assert.equal(first.currentModel, 'claude-test')
  assert.equal(second.currentModel, 'deepseek-test')
  assert.equal(settings.defaultProfileId, 'two')
  assert.equal(settings.threads['/project'], 'codex-thread')
  assert.equal(profiles[0].threads['/project'], 'api-thread-one')
  assert.equal(profiles[1].threads['/project'], 'api-thread-two')
  assert.deepEqual(closed, ['one'])
  first.busy = true
  await first.selectConnection('one')
  assert.equal(first.profileId, 'two', 'connection cannot change during a turn')
  assert.equal(settings.defaultProfileId, 'two', 'blocked switch must keep defaultProfileId')
})

test('switching API connections imports the active conversation before releasing its backend', async () => {
  const { EventEmitter } = require('node:events')
  const profiles = [{ id: 'one', threads: {} }, { id: 'two', threads: { '/project': 'old-target-thread' } }]
  const context = { cwd: '/project', messages: [{ role: 'user', content: 'Original task' }] }
  const steps = []
  const backends = profiles.map(profile => ({ profile,
    client: Object.assign(new EventEmitter(), { close: () => steps.push('close-' + profile.id) }),
    connect: async () => steps.push('connect-' + profile.id),
    exportContext: async id => { assert.equal(id, 'active-thread'); steps.push('export'); return context },
    importContext: async (value, cwd) => { assert.equal(value, context); assert.equal(cwd, '/project'); steps.push('import'); return 'transferred-thread' },
  }))
  const factory = { defaultProfileId: 'one', create: id => backends[profiles.findIndex(profile => profile.id === id)] }
  const panel = new CodexPanelComponent({ store: { codexAgent: { apiProfiles: profiles } } }, {}, { run: fn => fn() }, {}, fakeTabTools, factory)
  panel.loading = false
  panel.cwd = '/project'
  panel.threadId = 'active-thread'
  panel.reconnect = async () => {
    assert.equal(panel.settings.threads['/project'], 'transferred-thread', 'current context replaces an older conversation on the target connection')
    steps.push('restore')
  }
  await panel.selectConnection('two')
  assert.deepEqual(steps, ['export', 'connect-two', 'import', 'restore', 'close-one'])
  assert.equal(panel.loading, false)
  assert.equal(panel.profileId, 'two')
})

test('failed API context migration preserves the current conversation and connection', async () => {
  const { EventEmitter } = require('node:events')
  const profiles = [{ id: 'one', threads: {} }, { id: 'two', threads: {} }]
  const closed = []
  const backends = profiles.map(profile => ({ profile,
    client: Object.assign(new EventEmitter(), { close: () => closed.push(profile.id) }),
    connect: async () => {}, exportContext: async () => ({}),
    importContext: async () => { throw new Error('Cannot save transferred context') },
  }))
  const factory = { defaultProfileId: 'one', create: id => backends[profiles.findIndex(profile => profile.id === id)] }
  const panel = new CodexPanelComponent({ store: { codexAgent: { apiProfiles: profiles } } }, {}, { run: fn => fn() }, {}, fakeTabTools, factory)
  panel.loading = false
  panel.connected = true
  panel.threadId = 'active-thread'
  panel.entries = [{ id: 'one', kind: 'user', text: 'Keep my task' }]
  await panel.selectConnection('two')
  assert.equal(panel.profileId, 'one')
  assert.equal(panel.threadId, 'active-thread')
  assert.equal(panel.entries[0].text, 'Keep my task')
  assert.equal(panel.connected, true)
  assert.equal(panel.loading, false)
  assert.match(panel.connectionError, /Cannot save transferred context/)
  assert.deepEqual(closed, ['two'])
})

test('a failed restore after API migration rolls back the panel and saved thread index', async () => {
  const { EventEmitter } = require('node:events')
  const profiles = [{ id: 'one', threads: { '/project': 'active-thread' } }, { id: 'two', threads: { '/project': 'older-target' } }]
  const closed = []
  const backends = profiles.map(profile => ({ profile,
    client: Object.assign(new EventEmitter(), { close: () => closed.push(profile.id) }),
    connect: async () => {}, exportContext: async () => ({}), importContext: async () => 'transferred-thread',
  }))
  const factory = { defaultProfileId: 'one', create: id => backends[profiles.findIndex(profile => profile.id === id)] }
  const settings = { apiProfiles: profiles, defaultProfileId: 'one' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, {}, { run: fn => fn() }, {}, fakeTabTools, factory)
  panel.loading = false
  panel.connected = true
  panel.cwd = '/project'
  panel.threadId = 'active-thread'
  panel.entries = [{ id: 'one', kind: 'user', text: 'Keep this context' }]
  panel.reconnect = async () => { panel.connected = false; panel.status = '会话恢复失败：disk error'; return false }
  await panel.selectConnection('two')
  assert.equal(panel.profileId, 'one')
  assert.equal(settings.defaultProfileId, 'one', 'failed switch must roll back defaultProfileId')
  assert.equal(panel.threadId, 'active-thread')
  assert.equal(panel.entries[0].text, 'Keep this context')
  assert.equal(panel.connected, true)
  assert.equal(panel.loading, false)
  assert.equal(profiles[1].threads['/project'], 'older-target')
  assert.match(panel.connectionError, /disk error/)
  assert.deepEqual(closed, ['two'])
})

test('top model summary resolves defaults and keeps the running model until the next turn', () => {
  const settings = { model: '', reasoningEffort: '' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings } }, {
    client: {}, getThreadConfiguration: id => id === 'current' ? { model: 'resolved', reasoningEffort: 'high' } : undefined,
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'current'
  assert.equal(panel.currentModel, 'resolved')
  assert.equal(panel.currentReasoningEffort, 'high')
  panel.busy = true
  settings.model = 'next'
  settings.reasoningEffort = 'ultra'
  assert.equal(panel.currentModel, 'resolved')
  assert.equal(panel.currentReasoningEffort, 'high')
  panel.busy = false
  assert.equal(panel.currentModel, 'next')
  assert.equal(panel.currentReasoningEffort, 'ultra')
  panel.threadId = 'other'
  settings.model = settings.reasoningEffort = ''
  assert.equal(panel.currentModel, 'Codex 默认')
  assert.equal(panel.currentReasoningEffort, '默认')
})

test('localized labels preserve configured model IDs, connection names and remote approval text', t => {
  const { setLanguage } = require('../src/i18n.ts')
  const en = require('../src/locales/en.json')
  setLanguage('en')
  t.after(() => setLanguage('en'))
  const settings = { model: 'Codex 默认', reasoningEffort: '默认', apiProfiles: [{ id: 'custom', name: '任务已完成' }] }
  const backend = { client: {} }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings } }, backend, { run: fn => fn() }, {}, fakeTabTools)
  assert.equal(panel.modelLabel, 'Codex 默认')
  assert.equal(panel.reasoningLabel, '默认')
  assert.equal(panel.scheduledConnectionLabel({ profileId: 'custom' }), '任务已完成')
  settings.model = settings.reasoningEffort = ''
  assert.equal(panel.modelLabel, en['Codex 默认'])
  assert.equal(panel.reasoningLabel, en['默认'])
  backend.profile = { id: 'custom', model: '任务已完成', reasoningEffort: '' }
  settings.reasoningEffort = 'high'
  assert.equal(panel.modelLabel, '任务已完成')
  assert.equal(panel.reasoningLabel, en['服务商默认'])
  panel.threadId = 'current'
  panel.handleEvent({ id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: 'current', reason: '任务已完成' } })
  assert.equal(panel.request.title, '任务已完成')
  assert.equal(panel.request.translateTitle, false)
  panel.handleEvent({ id: 2, method: 'item/commandExecution/requestApproval', params: { threadId: 'current' } })
  assert.equal(panel.request.translateTitle, true)
})

test('late tool results reply to the original backend after a connection switch', async () => {
  let finishTool
  const responses = []
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: { respond: id => responses.push(['old', id]) },
  }, { run: callback => callback() }, {}, { call: () => new Promise(resolve => { finishTool = resolve }) })
  panel.threadId = 'old-thread'
  panel.handleEvent({ id: 1, method: 'item/tool/call', params: { threadId: 'old-thread', namespace: 'tabby_tabs', tool: 'read_tab', arguments: { tabId: 'one' } } })
  panel.codex = { client: { respond: id => responses.push(['new', id]) } }
  panel.threadId = 'new-thread'
  finishTool({ text: 'old output' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(responses, [['old', 1]])
})

test('a rejected send shows quota guidance, restores the prompt and permits retry', async () => {
  let reject = true
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: {}, setGoal: async () => {}, startTurn: async () => {
      if (reject) throw new Error('You have hit your usage limit. Try again later.')
      return 'retry-turn'
    },
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.threadId = 'current'
  panel.ensureSource = async () => {}
  panel.readOutput = () => ({ cursor: 0, length: 0, message: '' })
  panel.prompt = 'My question'
  await panel.send()
  assert.match(panel.sendNotice, /限流.*用量限制/)
  assert.match(panel.sendNotice, /usage limit/)
  assert.equal(panel.prompt, 'My question')
  assert.equal(panel.busy, false)
  assert.equal(panel.turnId, '')
  assert.equal(panel.entries.at(-1).kind, 'system')
  assert.equal(panel.entries.at(-1).text, panel.sendNotice)
  reject = false
  await panel.send()
  assert.equal(panel.sendNotice, '')
  assert.equal(panel.prompt, '')
  assert.equal(panel.turnId, 'retry-turn')
})

test('asynchronous quota failures show reset information, release control and avoid duplicate messages', () => {
  const released = []
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, {
    ...fakeTabTools, releaseOwner: owner => released.push(owner),
  })
  panel.threadId = 'current'
  panel.turnId = 'turn-1'
  panel.busy = true
  panel.handleEvent({ method: 'account/rateLimits/updated', params: { rateLimits: {
    limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 2000000000 },
  } } })
  // Sparse updates retain the previously reported reset time.
  panel.handleEvent({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: null } } })
  const error = { message: 'Request denied', codexErrorInfo: 'usageLimitExceeded' }
  panel.handleEvent({ method: 'error', params: { threadId: 'other', error, willRetry: false } })
  assert.equal(panel.sendNotice, '')
  panel.handleEvent({ method: 'error', params: { threadId: 'current', turnId: 'turn-1', error, willRetry: false } })
  assert.match(panel.sendNotice, /限流.*用量限制/)
  assert.match(panel.sendNotice, /重置/)
  assert.equal(panel.busy, false)
  assert.equal(panel.turnId, '')
  assert.deepEqual(released, ['current'])
  panel.handleEvent({ method: 'turn/completed', params: { threadId: 'current', turn: { id: 'turn-1', status: 'failed', error } } })
  assert.equal(panel.entries.length, 1)
  assert.match(panel.entries[0].text, /Request denied/)
})

test('retryable errors keep the turn active and clear the notice when an answer arrives', () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'current'
  panel.turnId = 'turn-1'
  panel.busy = true
  panel.handleEvent({ method: 'error', params: { threadId: 'current', turnId: 'turn-1', error: { message: '429 rate limit exceeded' }, willRetry: true } })
  assert.match(panel.sendNotice, /自动重试/)
  assert.equal(panel.busy, true)
  assert.equal(panel.turnId, 'turn-1')
  panel.handleEvent({ method: 'item/agentMessage/delta', params: { threadId: 'current', itemId: 'answer', delta: 'Recovered' } })
  assert.equal(panel.sendNotice, '')
})

test('failed turns explain context and budget limits even without a separate error event', () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'current'
  for (const [info, expected] of [['contextWindowExceeded', /上下文.*\/new/], ['sessionBudgetExceeded', /预算上限/], ['other', /Specific backend failure/]]) {
    panel.handleEvent({ method: 'turn/started', params: { threadId: 'current', turn: { id: info } } })
    panel.handleEvent({ method: 'turn/completed', params: { threadId: 'current', turn: {
      id: info, status: 'failed', error: { message: 'Specific backend failure', codexErrorInfo: info },
    } } })
    assert.match(panel.sendNotice, expected)
  }
})

test('a rejected steer shows the failure without releasing the running turn', async () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: {}, steer: async () => { throw new Error('This turn cannot accept input') },
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.threadId = 'current'
  panel.turnId = 'running'
  panel.busy = true
  panel.ensureSource = async () => {}
  panel.prompt = 'Extra instruction'
  await panel.send()
  assert.match(panel.sendNotice, /cannot accept input/)
  assert.equal(panel.prompt, 'Extra instruction')
  assert.equal(panel.busy, true)
  assert.equal(panel.turnId, 'running')
})

test('shared server deltas stream into their own panels before turn completion', () => {
  const panel = id => {
    const instance = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
    instance.threadId = id
    instance.busy = true
    return instance
  }
  const first = panel('thread-1')
  const second = panel('thread-2')
  const broadcast = event => { first.handleEvent(event); second.handleEvent(event) }
  broadcast({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', itemId: 'message-1', delta: '你好' } })
  assert.equal(first.entries[0].text, '你好')
  assert.equal(first.busy, true)
  assert.deepEqual(second.entries, [])
  broadcast({ method: 'item/agentMessage/delta', params: { threadId: 'thread-2', itemId: 'message-2', delta: '另一个回复' } })
  broadcast({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', itemId: 'message-1', delta: '，正在处理' } })
  assert.equal(first.entries[0].text, '你好，正在处理')
  assert.equal(second.entries[0].text, '另一个回复')
  broadcast({ method: 'item/completed', params: { threadId: 'thread-1', item: { type: 'agentMessage', id: 'message-1', text: '你好，正在处理。' } } })
  assert.equal(first.entries.length, 1)
  assert.equal(first.entries[0].text, '你好，正在处理。')
})

test('disconnect clears pending approvals and questions before the server reconnects', () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'thread-1'
  panel.turnId = 'turn-1'
  panel.connected = true
  panel.busy = true
  panel.request = { id: 42, method: 'item/tool/requestUserInput' }
  panel.pendingQuestionReply = 'obsolete answer'
  panel.questionInterrupting = true
  panel.onDisconnect(new Error('process exited'))
  assert.equal(panel.request, undefined)
  assert.equal(panel.pendingQuestionReply, '')
  assert.equal(panel.questionInterrupting, false)
  assert.equal(panel.connected, false)
  assert.equal(panel.busy, false)
  assert.equal(panel.turnId, '')
})

test('user input protocol uses the app-server request name and preserves selected answers', () => {
  assert.equal(isUserInputMethod('item/tool/requestUserInput'), true)
  const questions = [{ id: 'choice', question: 'Pick one', options: [{ label: 'Yes' }, { label: 'No' }], isOther: true }]
  assert.equal(answersComplete(questions, {}, fakeTabTools), false)
  assert.equal(answersComplete(questions, { choice: '__other__' }, { choice: '  later  ' }), true)
  assert.deepEqual(formatAnswers(questions, { choice: '__other__' }, { choice: '  later  ' }), { choice: { answers: ['later'] } })
})

test('blocking request appears and is answered through the response channel', () => {
  const responses = []
  const client = { respond: (id, result) => responses.push({ id, result }) }
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client }, { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'thread-1'
  panel.busy = true
  panel.handleEvent({ id: 42, method: 'item/tool/requestUserInput', params: {
    threadId: 'thread-1', turnId: 'turn-1', isBlocking: true,
    questions: [{ id: 'choice', header: 'Decision', question: 'Continue?', isOther: false, options: [{ label: 'Yes', description: 'Proceed' }, { label: 'No', description: 'Stop' }] }],
  } })
  assert.equal(panel.request.questions[0].header, 'Decision')
  assert.equal(panel.status, '等待你选择答案…')
  assert.equal(panel.canSubmitRequest(), false)
  panel.request.answers.choice = 'Yes'
  panel.decide('accept')
  assert.deepEqual(responses, [{ id: 42, result: { answers: { choice: { answers: ['Yes'] } } } }])
  assert.equal(panel.request, undefined)
})

test('nonblocking protocol questions still answer their server request', () => {
  const responses = []
  const client = { respond: (id, result) => responses.push({ id, result }) }
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client }, { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'thread-1'
  panel.handleEvent({ id: 43, method: 'item/tool/requestUserInput', params: {
    threadId: 'thread-1', isBlocking: false,
    questions: [{ id: 'choice', question: 'Continue?', options: [{ label: 'Yes' }] }],
  } })
  panel.request.answers.choice = 'Yes'
  panel.decide('accept')
  assert.deepEqual(responses, [{ id: 43, result: { answers: { choice: { answers: ['Yes'] } } } }])
})

test('questions in a streamed answer pause the turn and continue after the user chooses', () => {
  const interrupted = []
  const sent = []
  const client = { respond: () => {} }
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client, interrupt: async (threadId, turnId) => { interrupted.push([threadId, turnId]) },
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'thread-1'
  panel.turnId = 'turn-1'
  panel.busy = true
  panel.send = async () => { sent.push(panel.prompt) }
  panel.handleEvent({ method: 'item/completed', params: {
    threadId: 'thread-1', item: { id: 'message-1', type: 'agentMessage', text: 'Choose a mode', questions: [{ title: 'Which mode?', options: ['Safe', 'Fast'] }] },
  } })
  assert.equal(panel.request.local, true)
  assert.deepEqual(interrupted, [['thread-1', 'turn-1']])
  panel.request.answers['question-0'] = 'Safe'
  panel.decide('accept')
  panel.handleEvent({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { status: 'interrupted' } } })
  assert.match(sent[0], /Safe/)
})

test('connection stays pending until the thread and history are ready', async () => {
  let finishThread
  const waitingForThread = new Promise(resolve => { finishThread = resolve })
  const settings = { cwd: '/tmp/project', threads: {} }
  const client = { isConnected: false }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, {
    client,
    connect: async () => { client.isConnected = true },
    openThread: () => waitingForThread,
    getGoal: async () => null,
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loadHistory = async () => {}
  panel.cwd = '/tmp/project'
  const reconnecting = panel.reconnect()
  assert.equal(panel.loading, true)
  assert.equal(panel.connected, false)
  assert.equal(panel.status, '正在连接 Codex…')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(panel.connected, false)
  assert.equal(panel.status, '正在恢复会话…')
  finishThread('thread-1')
  await reconnecting
  assert.equal(panel.loading, false)
  assert.equal(panel.connected, true)
  assert.equal(panel.threadId, 'thread-1')
})

function disconnectedCodexPanel () {
  const cwd = '/project'
  const threadId = 'saved-thread'
  const calls = []
  const state = { history: 'idle', account: { account: { type: 'chatgpt' } } }
  const settings = { executable: '', cwd, threads: { [cwd]: 'other-panel-thread' } }
  const client = {
    isConnected: false,
    async request (method, params) {
      calls.push(method)
      if (method === 'account/read') {
        assert.deepEqual(params, { refreshToken: false })
        if (state.accountError) throw state.accountError
        return state.account
      }
      if (method === 'thread/read') {
        assert.equal(params.threadId, threadId)
        if (state.historyError) throw state.historyError
        return { thread: { status: { type: state.history }, historyMode: 'paginated' } }
      }
      if (method === 'thread/turns/list') return { data: [] }
      assert.fail(`Unexpected RPC ${method}`)
    },
  }
  const backend = {
    client,
    sessionSpace: { engine: 'codex', key: 'private:codex', native: '/private/codex' },
    signIn: async () => assert.fail('No automatic sign-in'),
    connect: async () => {
      calls.push('connect')
      if (state.connectError) throw state.connectError
      client.isConnected = true
    },
    resumeExistingThread: async (id, directory, config) => {
      calls.push('resume')
      assert.equal(id, threadId)
      assert.equal(directory, cwd)
      assert.equal(config.executable, '')
      return id
    },
    getGoal: async () => null,
    setGoal: async () => calls.push('goal'),
    startTurn: async (id, text) => {
      calls.push('start')
      assert.equal(id, threadId)
      assert.equal(text, 'next task')
      return 'new-turn'
    },
    steer: async () => assert.fail('Recovery must never steer a restored turn'),
  }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, backend,
    { run: callback => callback() }, { findSource: async () => undefined }, fakeTabTools)
  Object.assign(panel, { loading: false, connected: true, threadId, cwd, prompt: 'next task' })
  return { panel, client, state, calls }
}

test('sending after transport loss reopens the panel thread and submits the draft once', async () => {
  const { panel, calls } = disconnectedCodexPanel()
  await Promise.all([panel.send(), panel.send()])
  assert.deepEqual(calls, ['connect', 'account/read', 'resume', 'thread/read', 'thread/turns/list', 'goal', 'start'])
  assert.equal(panel.turnId, 'new-turn')
  assert.equal(panel.prompt, '')
})

test('recovering an active Codex thread keeps the draft even without a current turn in history', async () => {
  const { panel, state, calls } = disconnectedCodexPanel()
  state.history = 'active'
  await panel.send()
  assert.equal(panel.connected, true)
  assert.equal(panel.busy, true)
  assert.equal(panel.turnId, '')
  assert.equal(panel.prompt, 'next task')
  assert.ok(!calls.includes('goal') && !calls.includes('start'))
})

test('send recovery distinguishes connection, account, and history failures and retains the exact draft', async () => {
  const { panel, state, calls } = disconnectedCodexPanel()
  panel.prompt = '  next task  '
  state.connectError = new Error('launcher unavailable')
  await panel.send()
  assert.equal(panel.status, '连接失败：launcher unavailable')
  delete state.connectError
  state.accountError = new Error('workspace routing discovery timed out')
  await panel.send()
  assert.equal(panel.status, 'Codex 账号状态检查失败：workspace routing discovery timed out')
  assert.equal(panel.authWarning, false)
  assert.ok(!calls.includes('resume'))
  delete state.accountError
  state.historyError = new Error('saved history unavailable')
  await panel.send()
  assert.equal(panel.status, '会话恢复失败：saved history unavailable')
  assert.equal(panel.threadId, 'saved-thread')
  assert.equal(panel.prompt, '  next task  ')
  assert.ok(!calls.includes('goal') && !calls.includes('start'))
})

test('reconnect renders recovered CLI status and real failures without waiting for a message', async () => {
  const settings = { executable: '', cwd: '/project', threads: { '/project': 'saved-thread' } }
  let failure
  const rendered = []
  const backend = {
    client: { isConnected: true },
    connect: async () => { if (failure) throw failure },
    openThread: async (cwd, config, saved) => { assert.equal(saved, 'saved-thread'); return saved },
    getGoal: async () => null,
  }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, backend,
    { run: callback => callback() }, {}, fakeTabTools, undefined,
    { detectChanges: () => rendered.push([panel.loading, panel.connected, panel.connectionError, panel.status]) })
  panel.connectionError = 'old CLI not found'
  panel.loadHistory = async () => {}
  await panel.reconnect()
  assert.deepEqual(rendered.at(-1), [false, true, '', '就绪'])
  failure = new Error('current CLI not found')
  await panel.reconnect()
  assert.equal(rendered.at(-1)[1], false)
  assert.match(rendered.at(-1)[2], /current CLI not found/)
})

test('automatic session fallback leaves the sidebar ready and preserves the unsent draft', async () => {
  const settings = { cwd: '/project', threads: { '/project': 'old' }, tabToolThreads: { '/project': 'old' } }
  const saved = []
  const backend = {
    client: { isConnected: true }, connect: async () => {}, getGoal: async () => null,
    openThread: async (cwd, config, id, onRecovery) => {
      assert.equal(id, 'old')
      config.tabToolThreads[cwd] = 'new'
      onRecovery('new-session')
      return 'new'
    },
  }
  let historyFailure = true
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => saved.push(settings.threads['/project']) },
    backend, { run: callback => callback() }, {}, fakeTabTools)
  panel.loadHistory = async () => { if (historyFailure) throw new Error('history unavailable') }
  panel.prompt = 'Keep this draft'
  assert.equal(await panel.reconnect(), false)
  assert.equal(panel.threadId, '')
  assert.equal(settings.threads['/project'], 'old')
  assert.equal(settings.tabToolThreads['/project'], 'old')
  assert.deepEqual(saved, [])
  historyFailure = false
  assert.equal(await panel.reconnect(), true)
  assert.equal(panel.connected, true)
  assert.equal(panel.threadId, 'new')
  assert.equal(panel.prompt, 'Keep this draft')
  assert.match(panel.sessionRecoveryNotice, /任务阻塞了恢复.*历史/)
  assert.equal(panel.status, '新会话已创建')
  assert.deepEqual(saved, ['new'])
})

test('reconnecting a private Codex space reuses its writer and restores the icon without replay', async () => {
  const { EventEmitter } = require('node:events')
  const settings = { executable: '', cwd: '/project', threads: { '/project': 'saved-thread' } }
  const space = { engine: 'codex', key: 'private:codex', native: '/private/codex' }
  const calls = []
  const current = {
    sessionSpace: space,
    client: Object.assign(new EventEmitter(), { isConnected: true, close: () => assert.fail('must retain the current writer') }),
    connect: async () => calls.push('reuse'),
    openThread: async (cwd, config, id) => { assert.equal(id, 'saved-thread'); calls.push('resume'); return id },
    getGoal: async () => null,
  }
  const replacement = { sessionSpace: space, client: Object.assign(new EventEmitter(), { close: () => {} }),
    connect: async () => { throw new Error('thread saved-thread already has an active writer') } }
  let created = 0
  const factory = { defaultProfileId: '', create: () => created++ ? replacement : current }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, {},
    { run: fn => fn() }, {}, fakeTabTools, factory)
  Object.assign(panel, { loading: false, connected: false, cwd: '/project', threadId: 'saved-thread', prompt: 'Keep my draft', connectionError: 'old writer conflict' })
  panel.loadHistory = async () => calls.push('history')
  await panel.reconnectAgent()
  assert.equal(panel.codex, current)
  assert.deepEqual(calls, ['reuse', 'resume', 'history'])
  assert.equal(panel.connected, true)
  assert.equal(panel.connectionError, '')
  assert.equal(panel.threadId, 'saved-thread')
  assert.equal(panel.prompt, 'Keep my draft')
})

test('installation recovery clears the old connection alert and renders immediately without replay', () => {
  let renders = 0
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {}, { run: callback => callback() }, {}, fakeTabTools,
    undefined, { detectChanges: () => { renders++ } })
  panel.connectionError = 'Codex installation not found'
  panel.threadId = 'keep-thread'
  panel.prompt = 'keep draft'
  panel.onRecovered()
  assert.equal(panel.connectionError, '')
  assert.equal(panel.connected, true)
  assert.equal(panel.threadId, 'keep-thread')
  assert.equal(panel.prompt, 'keep draft')
  assert.equal(renders, 1)
})

function cliSettingsPanel (t, profile) {
  const { Subject } = require('rxjs')
  const { EventEmitter } = require('node:events')
  const settings = { executable: '/removed/codex', claudeExecutable: '/removed/claude', cwd: '/project', threads: { '/project': 'saved-thread' }, claudeThreads: { '/project': 'saved-thread' } }
  const config = { store: { codexAgent: settings }, changed$: new Subject(), save: async () => { config.changed$.next() } }
  const connections = []
  const restored = []
  const backend = { profile, sessionSpace: { native: true }, client: Object.assign(new EventEmitter(), { close: () => {} }),
    connect: async config => {
      const executable = profile?.runtime === 'claude-code' ? config.claudeExecutable : config.executable
      connections.push(executable)
      if (executable?.startsWith('/removed')) throw new Error('CLI not found: ' + executable)
    },
    openThread: async (cwd, config, saved) => { restored.push(saved); return saved },
    getGoal: async () => null,
  }
  const panel = new CodexPanelComponent(config, backend, { run: fn => fn() }, {},
    { ...fakeTabTools, controls$: new Subject() }, undefined, { detectChanges: () => {} })
  panel.profileId = profile?.id || ''
  panel.cwd = '/project'
  panel.loadHistory = async () => {}
  t.after(() => panel.ngOnDestroy())
  return { panel, settings, config, connections, restored, backend }
}

for (const profile of [undefined, { id: 'claude-code', runtime: 'claude-code' }]) {
  test(`${profile ? 'Claude local' : 'private Codex'}: saving automatic discovery recovers a failed panel without a user message`, async t => {
    const f = cliSettingsPanel(t, profile)
    await f.panel.ngOnInit()
    assert.match(f.panel.connectionError, /CLI not found/)
    f.panel.prompt = 'keep draft'
    f.settings[profile ? 'claudeExecutable' : 'executable'] = ''
    f.config.changed$.next()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(f.connections, [profile ? '/removed/claude' : '/removed/codex', ''])
    assert.deepEqual(f.restored, ['saved-thread'])
    assert.equal(f.panel.connectionError, '')
    assert.equal(f.panel.connected, true)
    assert.equal(f.panel.prompt, 'keep draft')
    f.config.changed$.next()
    assert.equal(f.connections.length, 2, 'unrelated saves must not reconnect')
    f.panel.ngOnDestroy()
    f.settings[profile ? 'claudeExecutable' : 'executable'] = '/another/cli'
    f.config.changed$.next()
    assert.equal(f.connections.length, 2, 'destroy unsubscribes configuration changes')
  })
}

test('a CLI setting saved during startup is checked when startup settles', async t => {
  const f = cliSettingsPanel(t)
  let rejectStartup
  f.backend.connect = config => {
    f.connections.push(config.executable)
    return config.executable ? new Promise((resolve, reject) => { rejectStartup = reject }) : Promise.resolve()
  }
  const startup = f.panel.ngOnInit()
  f.settings.executable = ''
  f.config.changed$.next()
  assert.equal(f.connections.length, 1, 'do not replace an in-flight connection')
  rejectStartup(new Error('old path missing'))
  await startup
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.connections, ['/removed/codex', ''])
  assert.equal(f.panel.connected, true)
  assert.equal(f.panel.connectionError, '')
})

test('CLI settings do not interrupt a live turn; refresh at the idle event boundary', async t => {
  const f = cliSettingsPanel(t)
  f.settings.executable = 'codex'
  await f.panel.ngOnInit()
  f.panel.busy = true
  f.panel.turnId = 'live-turn'
  f.settings.executable = '/new/codex'
  f.config.changed$.next()
  assert.equal(f.connections.length, 1)
  assert.equal(f.panel.turnId, 'live-turn')
  f.panel.onEvent({ method: 'turn/completed', params: { threadId: 'saved-thread', turn: { id: 'live-turn', status: 'interrupted' } } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.connections, ['codex', '/new/codex'])
  assert.equal(f.panel.threadId, 'saved-thread')
})

test('equivalent automatic selectors and API panels do not reconnect on CLI settings saves', async t => {
  const f = cliSettingsPanel(t)
  f.settings.executable = 'codex'
  await f.panel.ngOnInit()
  f.settings.executable = '  '
  f.config.changed$.next()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.connections, ['codex'])
  f.backend.profile = { id: 'api', threads: { '/project': 'api-thread' } }
  f.panel.profileId = 'api'
  f.settings.executable = '/new/codex'
  f.config.changed$.next()
  assert.deepEqual(f.connections, ['codex'])
})

test('unsupported turn history does not mark a usable session disconnected', async () => {
  const calls = []
  const settings = { cwd: '/tmp/project', threads: {} }
  const client = { isConnected: true, request: async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/read') return { thread: { historyMode: 'paginated' } }
    if (method === 'thread/turns/list') throw new Error('list_turns is not supported yet')
    throw new Error(`Unexpected ${method}`)
  } }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, {
    client, connect: async () => {}, openThread: async () => 'thread-1', getGoal: async () => null,
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.cwd = '/tmp/project'
  await panel.reconnect()
  assert.equal(panel.connected, true)
  assert.equal(panel.loading, false)
  assert.equal(panel.status, '就绪')
  assert.match(panel.historyNotice, /旧消息/)
  assert.equal(calls[0].params.includeTurns, false)
})

test('paginated history restores turns in chronological order', async () => {
  const pages = [
    { data: [{ id: 'turn-3', status: 'completed', items: [{ id: 'agent-3', type: 'agentMessage', text: 'Third' }] }, { id: 'turn-2', status: 'completed', items: [{ id: 'agent-2', type: 'agentMessage', text: 'Second' }] }], nextCursor: 'older' },
    { data: [{ id: 'turn-1', status: 'completed', items: [{ id: 'agent-1', type: 'agentMessage', text: 'First' }] }], nextCursor: null },
  ]
  const client = { request: async method => {
    if (method === 'thread/read') return { thread: { historyMode: 'paginated' } }
    if (method === 'thread/turns/list') return pages.shift()
    throw new Error(`Unexpected ${method}`)
  } }
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client }, { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'thread-1'
  await panel.loadHistory()
  assert.deepEqual(panel.entries.map(entry => entry.text), ['First', 'Second', 'Third'])
  assert.equal(panel.historyNotice, '')
})

test('selecting a saved session restores it and remembers the choice', async () => {
  const calls = []
  const settings = { cwd: '/project', threads: { '/project': 'current' }, tabToolThreads: { '/project': 'current' } }
  const client = { isConnected: true, request: async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/read') return { thread: { turns: [{ id: 'turn-1', status: 'completed', items: [{ id: 'reply-1', type: 'agentMessage', text: 'Earlier reply' }] }] } }
    return {}
  } }
  const service = {
    client, connect: async () => {}, resumeThread: async id => id, getGoal: async () => ({ status: 'active' }),
  }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, service, { run: callback => callback() }, {}, fakeTabTools)
  panel.cwd = '/project'
  panel.threadId = 'current'
  panel.connected = true
  panel.loading = false
  panel.historyOpen = true
  panel.contextUsedTokens = 500
  panel.contextWindowTokens = 1000
  await panel.selectSession({ id: 'old-session', cwd: '/project', originator: 'tabby_codex_agent', updatedAt: 1 })
  assert.equal(panel.threadId, 'old-session')
  assert.equal(settings.threads['/project'], 'old-session')
  assert.equal(settings.tabToolThreads['/project'], 'old-session')
  assert.deepEqual(panel.entries.map(entry => entry.text), ['Earlier reply'])
  assert.equal(panel.goalStatus, 'active')
  assert.equal(panel.historyOpen, false)
  assert.equal(panel.connected, true)
  assert.equal(panel.contextUsedTokens, null)
  assert.equal(panel.contextWindowTokens, null)
  assert.ok(calls.some(call => call.method === 'thread/unsubscribe' && call.params.threadId === 'current'))
})

test('/resume opens and closes the history list, which can load more sessions', async () => {
  const pages = [
    { data: [{ id: 'first', cwd: '/project', originator: 'tabby_codex_agent', updatedAt: 2 }], nextCursor: 'more' },
    { data: [{ id: 'second', cwd: '/project', originator: 'tabby_codex_agent', updatedAt: 1 }], nextCursor: null },
  ]
  const requested = []
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: { isConnected: true }, listSessions: async (cwd, cursor) => { requested.push([cwd, cursor]); return pages.shift() },
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.cwd = '/project'
  panel.loading = false
  panel.prompt = '/resume'
  await panel.send()
  assert.equal(panel.historyOpen, true)
  assert.deepEqual(panel.sessions.map(session => session.id), ['first'])
  await panel.loadSessions()
  assert.deepEqual(panel.sessions.map(session => session.id), ['first', 'second'])
  assert.deepEqual(requested, [['/project', null], ['/project', 'more']])
  panel.prompt = '/resume'
  await panel.send()
  assert.equal(panel.historyOpen, false)
})

test('failed session selection preserves the current conversation', async () => {
  const settings = { cwd: '/project', threads: { '/project': 'current' }, tabToolThreads: { '/project': 'current' } }
  const client = { isConnected: true }
  const service = { client, connect: async () => {}, resumeThread: async () => { throw new Error('resume failed') } }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings } }, service, { run: callback => callback() }, {}, fakeTabTools)
  panel.cwd = '/project'
  panel.threadId = 'current'
  panel.entries = [{ id: 'message-1', kind: 'agent', text: 'Current reply' }]
  panel.connected = true
  panel.loading = false
  panel.status = '就绪'
  await panel.selectSession({ id: 'old-session', cwd: '/project', originator: 'tabby_codex_agent', updatedAt: 1 })
  assert.equal(panel.threadId, 'current')
  assert.equal(settings.threads['/project'], 'current')
  assert.deepEqual(panel.entries.map(entry => entry.text), ['Current reply'])
  assert.equal(panel.connected, true)
  assert.equal(panel.status, '就绪')
  assert.match(panel.historyError, /resume failed/)
})

test('an interrupted historical turn does not block resume when the server reports idle', async () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: { request: async () => ({ thread: {
      status: { type: 'idle' },
      turns: [{ id: 'stale-turn', status: 'inProgress', items: [] }],
    } }) },
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'thread-1'
  await panel.loadHistory()
  assert.equal(panel.busy, false)
  assert.equal(panel.turnId, '')
})

test('resume does not accept sessions created by another client', async () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: {}, resumeThread: async () => { throw new Error('Should not resume another client') },
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.cwd = '/project'
  panel.loading = false
  await panel.selectSession({ id: 'other', cwd: '/project', originator: 'codex_cli_rs' })
  assert.match(panel.historyError, /Tabby AI Tools/)
})

test('resume supports arrow selection and Enter while empty prompt remains unsent', () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.historyOpen = true
  panel.sessions = [{ id: 'first' }, { id: 'second' }]
  panel.entries = [{ kind: 'user', text: 'Previous prompt' }]
  const selected = []
  panel.selectSession = async session => { selected.push(session.id) }
  const event = key => ({ key, preventDefault: () => {}, isComposing: false })
  panel.onPromptKeydown(event('ArrowDown'))
  assert.equal(panel.sessionSelection, 1)
  panel.onPromptKeydown(event('Enter'))
  assert.deepEqual(selected, ['second'])
  panel.onPromptKeydown(event('ArrowUp'))
  assert.equal(panel.sessionSelection, 0)
  panel.onPromptKeydown(event('Escape'))
  assert.equal(panel.historyOpen, false)
  assert.equal(panel.prompt, '')
})

test('prompt arrows browse sent messages, stop at the oldest and restore the draft', async () => {
  const sent = []
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: {}, steer: async (thread, turn, text) => { sent.push(text) },
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.threadId = 'thread-1'
  panel.turnId = 'turn-1'
  panel.busy = true
  panel.ensureSource = async () => {}
  panel.onPromptChanged('First prompt')
  await panel.send()
  panel.entries.push({ kind: 'agent', text: 'Reply' })
  panel.onPromptChanged('Second prompt')
  await panel.send()
  panel.onPromptChanged('Unsent draft')
  let prevented = 0
  const key = key => panel.onPromptKeydown({ key, preventDefault: () => { prevented++ } })
  key('ArrowUp')
  assert.equal(panel.prompt, 'Second prompt')
  key('ArrowUp')
  assert.equal(panel.prompt, 'First prompt')
  key('ArrowUp')
  assert.equal(panel.prompt, 'First prompt')
  key('ArrowDown')
  assert.equal(panel.prompt, 'Second prompt')
  key('ArrowDown')
  assert.equal(panel.prompt, 'Unsent draft')
  key('ArrowDown')
  assert.equal(prevented, 5)
  assert.deepEqual(sent, ['First prompt', 'Second prompt'])
  key('ArrowUp')
  panel.onPromptChanged('Edited recalled message')
  key('ArrowDown')
  assert.equal(panel.prompt, 'Edited recalled message')
  await panel.send()
  key('ArrowUp')
  assert.equal(panel.prompt, 'Edited recalled message')
  key('ArrowDown')
  assert.equal(panel.prompt, '')
})

test('prompt history preserves multiline cursor movement, selections and modified arrows', async () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.entries = [{ kind: 'user', text: 'Older\nmessage' }]
  panel.onPromptChanged('Draft\nsecond line')
  let prevented = 0
  const input = { value: panel.prompt, selectionStart: 7, selectionEnd: 7, setSelectionRange (start, end) { this.selectionStart = start; this.selectionEnd = end } }
  const key = (key, extra = {}) => panel.onPromptKeydown({ key, target: input, preventDefault: () => { prevented++ }, ...extra })
  key('ArrowUp')
  assert.equal(prevented, 0)
  input.selectionStart = input.selectionEnd = 0
  for (const modifier of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey', 'isComposing']) key('ArrowUp', { [modifier]: true })
  input.selectionEnd = 2
  key('ArrowUp')
  assert.equal(prevented, 0)
  input.selectionEnd = 0
  key('ArrowUp')
  assert.equal(panel.prompt, 'Older\nmessage')
  input.value = panel.prompt
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(input.selectionStart, 0)
  key('ArrowDown')
  assert.equal(prevented, 1)
  input.selectionStart = input.selectionEnd = input.value.length
  key('ArrowDown')
  assert.equal(panel.prompt, 'Draft\nsecond line')
  input.value = panel.prompt
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(input.selectionStart, input.value.length)
  assert.equal(prevented, 2)
})

test('prompt history works after restoring a session and resets when the session changes', async () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: { request: async () => ({ thread: { turns: [{ items: [
      { id: 'user-1', type: 'userMessage', content: [{ type: 'text', text: 'Restored prompt' }] },
      { id: 'agent-1', type: 'agentMessage', text: 'Restored reply' },
    ] }] } }) },
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.threadId = 'restored-session'
  await panel.loadHistory()
  const key = key => panel.onPromptKeydown({ key, preventDefault: () => {} })
  key('ArrowUp')
  assert.equal(panel.prompt, 'Restored prompt')
  panel.applyHistory({ entries: [{ kind: 'user', text: 'Another session' }], busy: false, turnId: '', notice: '' })
  key('ArrowUp')
  assert.equal(panel.prompt, 'Another session')
})

test('creating a new session leaves the previous goal available for later reuse', async () => {
  const calls = []
  const settings = { cwd: '/project', threads: { '/project': 'old-session' }, tabToolThreads: { '/project': 'old-session' } }
  const client = { request: async (method, params) => { calls.push({ method, params }); return {} } }
  const service = { client, connect: async () => {}, openThread: async () => 'new-session' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, service, { run: callback => callback() }, {}, fakeTabTools)
  panel.cwd = '/project'
  panel.threadId = 'old-session'
  panel.goalStatus = 'active'
  await panel.newConversation()
  assert.equal(panel.threadId, 'new-session')
  assert.equal(settings.threads['/project'], 'new-session')
  assert.equal(calls.some(call => call.method === 'thread/goal/clear'), false)
})

test('a failed new session keeps the current conversation visible', async () => {
  const settings = { cwd: '/project', threads: { '/project': 'old-session' }, tabToolThreads: { '/project': 'old-session' } }
  const client = { isConnected: true }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings } }, {
    client, connect: async () => {}, openThread: async () => { throw new Error('start failed') },
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.cwd = '/project'
  panel.threadId = 'old-session'
  panel.entries = [{ id: 'old-reply', kind: 'agent', text: 'Keep me' }]
  panel.connected = true
  await panel.newConversation()
  assert.equal(panel.threadId, 'old-session')
  assert.equal(settings.threads['/project'], 'old-session')
  assert.deepEqual(panel.entries.map(entry => entry.text), ['Keep me'])
  assert.equal(panel.connected, true)
})

test('/new waits until a starting turn has an id before replacing the session', async () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.busy = true
  panel.threadId = 'current'
  panel.prompt = '/new'
  await panel.send()
  assert.equal(panel.threadId, 'current')
  assert.equal(panel.prompt, '/new')
  assert.match(panel.status, /稍后/)
})

test('permission buttons persist the policies used by the next turn', async () => {
  let saved = 0
  const settings = { sandbox: 'workspace-write', approvalPolicy: 'on-request' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => { saved++ } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.status = '任务已完成'
  await panel.setSandbox('danger-full-access')
  await panel.setApprovalPolicy('never')
  assert.equal(settings.sandbox, 'danger-full-access')
  assert.equal(settings.approvalPolicy, 'never')
  assert.equal(saved, 2)
  assert.equal(panel.permissionNotice, '')
  assert.equal(panel.status, '任务已完成')
})

test('failed permission save restores the previous choice', async () => {
  const settings = { sandbox: 'workspace-write', approvalPolicy: 'on-request' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => { throw new Error('disk full') } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  await panel.setSandbox('danger-full-access')
  assert.equal(settings.sandbox, 'workspace-write')
  assert.match(panel.permissionNotice, /disk full/)
})

test('/model opens the picker and saves the selected model without sending a turn', async () => {
  let saved = 0
  const models = [{ model: 'model-a', displayName: 'Model A' }]
  const settings = { model: '', sandbox: 'workspace-write', approvalPolicy: 'on-request' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => { saved++ } }, {
    client: {}, listModels: async () => models,
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.prompt = '/model'
  await panel.send()
  assert.equal(panel.modelPicker, true)
  assert.deepEqual(panel.models, models)
  assert.equal(panel.prompt, '')
  await panel.chooseModel('model-a')
  assert.equal(settings.model, 'model-a')
  assert.equal(saved, 1)
  assert.equal(panel.modelPicker, false)
})

test('selecting Codex default saves its concrete model for an existing session', async () => {
  const settings = { model: 'old-model' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, {
    client: {}, listModels: async () => [{ model: 'new-default', displayName: 'Default', isDefault: true }],
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  await panel.openModelPicker()
  await panel.chooseModel('')
  assert.equal(settings.model, 'new-default')
  assert.equal(panel.modelPicker, false)
})

test('model preview writes nothing, model click preserves thinking, and an effort click applies the previewed pair', async () => {
  let saved = 0
  const model = { model: 'new-model', displayName: 'New', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [
    { reasoningEffort: 'medium', description: 'Default' }, { reasoningEffort: 'ultra', description: 'Thorough' },
  ] }
  const settings = { model: 'old-model', reasoningEffort: 'low' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => { saved++ } }, {
    client: {}, listModels: async () => [{ model: 'old-model', displayName: 'Old' }, model],
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  await panel.openModelPicker()
  assert.equal(panel.effortModel.model, 'old-model')
  await panel.previewModel('new-model')
  assert.equal(panel.effortModel, model)
  assert.equal(panel.modelPickerEffort, 'low')
  assert.equal(settings.model, 'old-model')
  assert.equal(saved, 0)
  await panel.selectModel('new-model')
  assert.equal(panel.modelPicker, false)
  assert.equal(settings.model, 'new-model')
  assert.equal(settings.reasoningEffort, 'low')
  assert.equal(saved, 1)
  await panel.openModelPicker()
  await panel.selectModel('old-model')
  await panel.openModelPicker()
  await panel.previewModel('new-model')
  await panel.selectReasoningEffort('ultra')
  assert.equal(settings.model, 'new-model')
  assert.equal(settings.reasoningEffort, 'ultra')
  assert.equal(saved, 3)
  assert.equal(panel.modelPicker, false)
})

test('thinking level can change for the current model and unsupported values are rejected', async () => {
  const settings = { model: 'current', reasoningEffort: 'medium' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => {} }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.models = [{ model: 'current', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] }]
  await panel.chooseModel('current', 'high')
  assert.equal(settings.reasoningEffort, 'high')
  await panel.chooseModel('current', 'ultra')
  assert.equal(settings.reasoningEffort, 'high')
  assert.match(panel.modelError, /不支持/)
})

test('failed model save restores both model and thinking level', async () => {
  const settings = { model: 'old', reasoningEffort: 'high' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings }, save: async () => { throw new Error('disk full') } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.models = [{ model: 'new', defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }]
  panel.modelPicker = true
  panel.loading = false
  await panel.selectModel('new')
  assert.equal(settings.model, 'old')
  assert.equal(settings.reasoningEffort, 'high')
  assert.equal(panel.modelPicker, true)
  assert.match(panel.modelError, /disk full/)
})

test('slash commands work with Enter and arrow keys while ordinary Enter remains a newline', () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  let prevented = 0
  const event = (key, extra = {}) => ({ key, preventDefault: () => { prevented++ }, isComposing: false, shiftKey: false, ctrlKey: false, metaKey: false, ...extra })
  panel.onPromptChanged('/')
  panel.onPromptKeydown(event('ArrowDown'))
  assert.equal(panel.slashSelection, 1)
  panel.onPromptKeydown(event('ArrowUp'))
  assert.equal(panel.slashSelection, 0)
  panel.onPromptChanged('/sta')
  panel.onPromptKeydown(event('Enter'))
  assert.equal(panel.statusOpen, true)
  assert.equal(panel.prompt, '')
  panel.onPromptChanged('ordinary message')
  panel.onPromptKeydown(event('Enter'))
  assert.equal(prevented, 3)
  panel.onPromptChanged('/status')
  panel.onPromptKeydown(event('Escape'))
  assert.deepEqual(panel.visibleSlashCommands, [])
  panel.onPromptKeydown(event('Enter', { isComposing: true }))
  panel.onPromptKeydown(event('Enter', { shiftKey: true }))
  panel.loading = true
  panel.onPromptKeydown(event('Enter'))
  assert.equal(panel.prompt, '/status')
  assert.equal(prevented, 4)
})

test('/status shows reported thread details and never sends a turn', async () => {
  const calls = []
  const settings = { model: 'next-model', sandbox: 'read-only', approvalPolicy: 'on-request' }
  const panel = new CodexPanelComponent({ store: { codexAgent: settings } }, {
    client: { request: async (method, params) => {
      calls.push(method)
      if (method === 'account/rateLimits/read') return { ordinaryUsageAllowed: false, rateLimits: { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: null }, secondary: null } }
      assert.equal(params.threadId, 'thread-1')
      return { thread: { model: 'current-model', reasoningEffort: 'high', status: { type: 'active' } } }
    } },
    getGoal: async () => ({ status: 'active' }),
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.connected = true
  panel.threadId = 'thread-1'
  panel.prompt = '/status'
  await panel.send()
  assert.equal(panel.statusOpen, true)
  assert.equal(panel.threadStatus.model, 'current-model')
  assert.equal(panel.threadStatus.reasoningEffort, 'high')
  assert.equal(panel.threadStateLabel, '活动中')
  assert.equal(panel.goalLabel, '进行中')
  assert.equal(panel.rateLimitLabel(panel.statusRateLimits.primary), '5 小时额度')
  assert.equal(panel.rateLimitValue(panel.statusRateLimits.primary), '已用 25%')
  assert.equal(panel.ordinaryUsageLabel, '不可用')
  assert.equal(settings.model, 'next-model')
  assert.deepEqual(calls, ['thread/read', 'account/rateLimits/read'])
})

test('/status shows thread details before a slow rate-limit response completes', async () => {
  let finishLimits
  const limits = new Promise(resolve => { finishLimits = resolve })
  const panel = new CodexPanelComponent({ store: { codexAgent: { model: '' } } }, {
    client: { request: async method => method === 'account/rateLimits/read' ? limits : { thread: { model: 'current', status: { type: 'idle' } } } },
    getGoal: async () => ({ status: 'active' }),
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.connected = true
  panel.threadId = 'thread-1'
  const opening = panel.openStatus()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(panel.threadStatus.model, 'current')
  assert.equal(panel.statusLoading, true)
  finishLimits({ ordinaryUsageAllowed: true, rateLimits: { primary: null, secondary: null } })
  await opening
  assert.equal(panel.statusLoading, false)
  assert.equal(panel.ordinaryUsageLabel, '可用')
})

test('context details render on click and on each asynchronous result without another UI event', async () => {
  let finishThread, finishGoal, failLimits
  const thread = new Promise(resolve => { finishThread = resolve })
  const goal = new Promise(resolve => { finishGoal = resolve })
  const limits = new Promise((resolve, reject) => { failLimits = reject })
  let rendered
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: { request: method => method === 'thread/read' ? thread : limits },
    getGoal: () => goal,
  }, { run: callback => {
    const result = callback()
    // Model the view refresh at an Angular zone boundary, with no scroll event.
    rendered = { open: panel.statusOpen, history: panel.historyOpen, loading: panel.statusLoading,
      model: panel.threadStatus?.model, goal: panel.goalStatus, error: panel.statusError }
    return result
  } }, {}, fakeTabTools)
  panel.connected = true
  panel.threadId = 'thread-1'
  panel.historyOpen = true
  const opening = panel.toggleStatus()
  assert.deepEqual(rendered, { open: true, history: false, loading: true, model: undefined, goal: '', error: '' })

  finishThread({ thread: { model: 'current' } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(rendered.model, 'current')
  assert.equal(rendered.loading, true)

  finishGoal({ status: 'active' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(rendered.goal, 'active')
  assert.equal(rendered.loading, true)

  failLimits(new Error('offline'))
  await opening
  assert.match(rendered.error, /读取额度失败：offline/)
  assert.equal(rendered.loading, false)

  await panel.toggleStatus()
  assert.equal(rendered.open, false)
})

test('successful rate limits refresh the view while other status queries are still pending', async () => {
  let finishThread
  const thread = new Promise(resolve => { finishThread = resolve })
  let rendered
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: { request: method => method === 'thread/read' ? thread : Promise.resolve({
      ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 25 }, secondary: null },
    }) },
    getGoal: async () => null,
  }, { run: callback => {
    const result = callback()
    rendered = { loading: panel.statusLoading, usage: panel.ordinaryUsageLabel, limits: panel.statusRateLimits }
    return result
  } }, {}, fakeTabTools)
  panel.connected = true
  panel.threadId = 'thread-1'
  const opening = panel.openStatus()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(rendered.loading, true)
  assert.equal(rendered.usage, '可用')
  assert.equal(rendered.limits.primary.usedPercent, 25)
  finishThread({ thread: {} })
  await opening
  assert.equal(rendered.loading, false)
})

test('/status reports a disconnected session as unavailable', async () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: { model: '' } } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.loading = false
  panel.prompt = '/status'
  await panel.send()
  assert.equal(panel.statusOpen, true)
  assert.equal(panel.connectionLabel, '未连接')
  assert.equal(panel.turnLabel, '不可用')
})

test('status and history panels are mutually exclusive', async () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: {}, listSessions: async () => ({ data: [], nextCursor: null }),
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.historyOpen = true
  await panel.openStatus()
  assert.equal(panel.statusOpen, true)
  assert.equal(panel.historyOpen, false)
  await panel.toggleHistory()
  assert.equal(panel.historyOpen, true)
  assert.equal(panel.statusOpen, false)
})

test('token usage events update the active session context gauge', () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'current'
  panel.handleEvent({ method: 'thread/tokenUsage/updated', params: { threadId: 'other', tokenUsage: { last: { totalTokens: 900 }, total: { totalTokens: 900 }, modelContextWindow: 1000 } } })
  assert.equal(panel.contextUsedTokens, null)
  panel.handleEvent({ method: 'thread/tokenUsage/updated', params: { threadId: 'current', tokenUsage: { last: { totalTokens: 250 }, total: { totalTokens: 2000 }, modelContextWindow: 1000 } } })
  assert.equal(panel.contextUsedTokens, 250)
  assert.equal(panel.contextWindowTokens, 1000)
  assert.equal(panel.sessionTotalTokens, 2000)
  assert.equal(panel.contextPercent, 25)
  const apply = tokenUsage => panel.handleEvent({ method: 'thread/tokenUsage/updated', params: { threadId: 'current', tokenUsage } })
  apply({ last: { totalTokens: null }, modelContextWindow: '10000', total: { totalTokens: 3000 } })
  assert.equal(panel.contextUsedTokens, 250)
  assert.equal(panel.contextWindowTokens, 1000)
  assert.equal(panel.sessionTotalTokens, 3000)
  apply({ last: { totalTokens: 0 }, modelContextWindow: null })
  assert.equal(panel.contextUsedTokens, 0)
  assert.equal(panel.contextWindowTokens, null)
  apply({ last: null, modelContextWindow: null })
  assert.equal(panel.contextUsedTokens, null)
  assert.equal(panel.sessionTotalTokens, 3000)
})

test('closing and reopening details ignores earlier in-flight status responses', async () => {
  const reads = []
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {
    client: { request: method => method === 'thread/read' ? new Promise(resolve => reads.push(resolve)) : Promise.resolve({}) },
    getGoal: async () => null,
  }, { run: callback => callback() }, {}, fakeTabTools)
  panel.connected = true
  panel.threadId = 'thread-1'
  panel.historyOpen = true
  const first = panel.toggleStatus()
  assert.equal(panel.historyOpen, false)
  await panel.toggleStatus()
  assert.equal(panel.statusOpen, false)
  const second = panel.toggleStatus()
  reads[1]({ thread: { model: 'new-snapshot' } })
  await second
  reads[0]({ thread: { model: 'stale-snapshot' } })
  await first
  assert.equal(panel.threadStatus.model, 'new-snapshot')
  assert.equal(panel.statusLoading, false)
})

test('summary release only releases terminals owned by this panel session', () => {
  const controls = [{ owner: 'thread-1', tabId: 'one' }, { owner: 'thread-2', tabId: 'two' }]
  const tabTools = { releaseOwner: owner => {
    for (let index = controls.length - 1; index >= 0; index--) if (controls[index].owner === owner) controls.splice(index, 1)
  } }
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {} }, { run: callback => callback() }, {}, tabTools)
  panel.threadId = 'thread-1'
  panel.releaseControlledTabs()
  assert.deepEqual(controls, [{ owner: 'thread-2', tabId: 'two' }])
})

test('returning to Codex after a missing Claude CLI dismisses only the failed switch without reconnect or replay', async () => {
  const { EventEmitter } = require('node:events')
  const closed = []
  let connects = 0, imports = 0
  const original = { client: Object.assign(new EventEmitter(), { close: () => closed.push('codex') }),
    exportContext: async () => ({ messages: [{ role: 'user', content: 'Keep my work' }] }) }
  const claude = { profile: { id: 'claude-code', runtime: 'claude-code', threads: {} },
    client: Object.assign(new EventEmitter(), { close: () => closed.push('claude') }),
    connect: async () => { connects++; throw new Error('Claude Code CLI not found') },
    importContext: async () => { imports++; return 'must-not-import' } }
  const factory = { defaultProfileId: '', create: id => id === 'claude-code' ? claude : original }
  const panel = new CodexPanelComponent({ store: { codexAgent: { threads: {} } } }, original, { run: fn => fn() }, {}, fakeTabTools, factory)
  Object.assign(panel, { loading: false, connected: true, cwd: '/project', threadId: 'codex-session', status: 'Ready',
    entries: [{ id: 'question', kind: 'user', text: 'Keep my work' }] })
  let reconnects = 0
  panel.reconnect = async () => { reconnects++; throw new Error('must not reconnect active Codex') }
  const entries = panel.entries
  await panel.selectConnection('claude-code')
  assert.match(panel.connectionError, /Claude Code CLI not found/)
  assert.equal(panel.selectedConnectionId, 'claude-code')
  assert.equal(panel.modelLabel, panel.t('未连接'))
  assert.equal(panel.profileId, '')
  assert.equal(panel.codex, original)
  await panel.selectConnection('')
  assert.equal(panel.connectionError, '')
  assert.equal(panel.selectedConnectionId, '')
  assert.equal(panel.threadId, 'codex-session')
  assert.equal(panel.entries, entries)
  assert.equal(panel.connected, true)
  assert.equal(panel.status, 'Ready')
  assert.equal(reconnects, 0)
  assert.equal(connects, 1)
  assert.equal(imports, 0)
  assert.deepEqual(closed, ['claude'])
  await panel.selectConnection('claude-code')
  assert.match(panel.connectionError, /Claude Code CLI not found/)
  panel.connectionError = 'Current Codex connection failed'
  await panel.selectConnection('')
  assert.equal(panel.connectionError, 'Current Codex connection failed', 'do not dismiss errors belonging to the active backend')
})

test('an unauthenticated provider stays selected, discards late models from Codex, and retries the same target without replay', async () => {
  const { EventEmitter } = require('node:events')
  let finishList
  let loggedIn = false, imports = 0, sends = 0, listCalls = 0
  const context = { messages: [{ role: 'user', content: 'Keep my work' }] }
  const original = {
    client: new EventEmitter(),
    listModels: () => { listCalls++; return new Promise(resolve => { finishList = resolve }) },
    exportContext: async () => context,
    startTurn: async () => { sends++ },
  }
  const antigravity = {
    profile: { id: 'antigravity', runtime: 'antigravity', model: '', threads: {} },
    client: Object.assign(new EventEmitter(), { close () {} }),
    connect: async () => { if (!loggedIn) throw new Error('Authentication required') },
    importContext: async value => { assert.equal(value, context); imports++; return 'new-thread' },
    listModels: async () => [{ model: 'gemini-model' }],
  }
  const factory = { defaultProfileId: '', create: id => id === 'antigravity' ? antigravity : original }
  const codexAgent = { threads: {}, model: 'codex-model', defaultProfileId: '' }
  const panel = new CodexPanelComponent({ store: { codexAgent } },
    original, { run: fn => fn() }, {}, fakeTabTools, factory)
  Object.assign(panel, { loading: false, connected: true, cwd: '/project', threadId: 'codex-session', prompt: 'Draft' })
  panel.reconnect = async id => { panel.threadId = id; return true }
  const oldList = panel.openModelPicker()
  const switching = panel.selectConnection('antigravity')
  assert.equal(panel.selectedConnectionId, 'antigravity')
  assert.equal(panel.modelLabel, panel.t('正在连接'))
  await switching
  assert.equal(panel.modelLabel, panel.t('未连接'))
  assert.equal(panel.authAgentLabel, 'Antigravity')
  assert.equal(panel.threadId, 'codex-session')
  assert.equal(codexAgent.defaultProfileId, '', 'failed auth switch must not change defaultProfileId')
  finishList([{ model: 'codex-model' }])
  await oldList
  await panel.openModelPicker()
  await panel.send()
  assert.equal(listCalls, 1)
  assert.equal(panel.modelPicker, false)
  assert.equal(panel.modelLoading, false)
  assert.deepEqual(panel.models, [])
  assert.equal(panel.prompt, 'Draft')
  assert.equal(sends, 0)
  assert.equal(imports, 0)
  loggedIn = true
  await panel.reconnectAgent()
  assert.equal(panel.profileId, 'antigravity')
  assert.equal(codexAgent.defaultProfileId, 'antigravity', 'reconnecting the selected target persists defaultProfileId')
  assert.equal(panel.modelLabel, panel.t('服务商默认'))
  assert.equal(imports, 1)
  assert.equal(sends, 0)
  await panel.openModelPicker()
  assert.deepEqual(panel.models, [{ model: 'gemini-model' }])
})

function navigationPanel (getGoal = async () => null) {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, { client: {}, getGoal },
    { run: callback => callback() }, {}, fakeTabTools)
  panel.threadId = 'current'; panel.turnId = 'turn-1'; panel.busy = true
  panel.entries = [{ id: 'q', kind: 'user', text: 'question', turnId: 'turn-1', outcome: 'running' }]
  return panel
}
const finishNavigationTurn = (panel, status, extra = {}) => panel.handleEvent({ method: 'turn/completed',
  params: { threadId: 'current', turn: { id: panel.turnId, status, ...extra } } })
const flushNavigation = () => new Promise(resolve => setImmediate(resolve))

test('question index waits for goal observation and distinguishes unfinished, blocked and completed tasks', async () => {
  for (const [goal, expected] of [[null, 'complete'], [{ status: 'active' }, 'incomplete'], [{ status: 'complete' }, 'complete'],
    [{ status: 'blocked', evidence: 'Tabby restart required' }, 'blocked'], [{ status: 'paused' }, 'blocked'],
    [{ status: 'budgetLimited' }, 'limited'], [new Error('offline'), 'unknown']]) {
    let resolveGoal
    const pending = new Promise((resolve, reject) => { resolveGoal = () => goal instanceof Error ? reject(goal) : resolve(goal) })
    const panel = navigationPanel(() => pending)
    finishNavigationTurn(panel, 'completed')
    assert.equal(panel.entries[0].outcome, 'running')
    resolveGoal(); await flushNavigation()
    assert.equal(panel.entries[0].outcome, expected)
    assert.equal(panel.busy, false)
  }
})

test('ordinary interruptions are separate from confirmed user stops and unclassified failures', () => {
  for (const [status, stop, extra, expected] of [
    ['interrupted', false, {}, 'interrupted'], ['interrupted', true, {}, 'stopped'],
    ['failed', false, {}, 'unknown'], ['failed', false, { terminationReason: 'execution_limit' }, 'limited'],
    ['failed', false, { terminationReason: 'unfinished' }, 'incomplete'],
    ['failed', false, { terminationReason: 'external' }, 'blocked'],
  ]) {
    const panel = navigationPanel()
    panel.goalStatus = 'complete'
    if (stop) panel.cancelledTurnId = 'turn-1'
    finishNavigationTurn(panel, status, extra)
    assert.equal(panel.entries[0].outcome, expected)
  }
})

test('clicking Stop stays running until interruption is observed, and a failed Stop does not mark red', async () => {
  const panel = navigationPanel()
  let rejectStop
  panel.codex.interrupt = () => new Promise((resolve, reject) => { rejectStop = reject })
  const stopping = panel.stop()
  assert.equal(panel.entries[0].outcome, 'running')
  rejectStop(new Error('stop rejected')); await stopping
  assert.equal(panel.cancelledTurnId, '')
  finishNavigationTurn(panel, 'interrupted')
  assert.equal(panel.entries[0].outcome, 'interrupted')
  const confirmed = navigationPanel()
  confirmed.codex.interrupt = async () => { finishNavigationTurn(confirmed, 'interrupted') }
  await confirmed.stop()
  assert.equal(confirmed.entries[0].outcome, 'stopped')
})

test('automatic continuation stays blue and late goal reads cannot recolor a newer turn', async () => {
  const reads = []
  const panel = navigationPanel(() => new Promise(resolve => reads.push(resolve)))
  panel.goalStatus = 'active'
  finishNavigationTurn(panel, 'completed')
  panel.handleEvent({ method: 'turn/started', params: { threadId: 'current', turn: { id: 'turn-2' } } })
  assert.equal(panel.entries[0].outcome, 'running')
  assert.equal(panel.entries[0].turnId, 'turn-2')
  finishNavigationTurn(panel, 'completed')
  reads[1]({ status: 'complete' }); await flushNavigation()
  reads[0]({ status: 'active' }); await flushNavigation()
  assert.equal(panel.entries[0].outcome, 'complete')
  assert.equal(panel.goalStatus, 'complete')
})

test('history preserves new cause snapshots and ordinary interruption, migrating legacy failed to unknown', async () => {
  const cases = [
    ['completed', 'unknown', 'complete'], ['completed', undefined, 'complete'],
    ['completed', 'interrupted', 'interrupted'], ['completed', 'failed', 'unknown'],
    ['failed', 'complete', 'unknown'], ['interrupted', 'complete', 'interrupted'],
    ['interrupted', 'stopped', 'stopped'], ['completed', 'incomplete', 'incomplete'],
    ['completed', 'blocked', 'blocked'], ['failed', 'limited', 'limited'],
    ['unexpected', undefined, 'unknown'], ['inProgress', 'complete', 'running'],
  ]
  for (const [status, saved, expected] of cases) {
    const panel = navigationPanel()
    panel.codex.client.request = async () => ({ thread: { turns: [{ id: 't', status, items: [
      { id: 'q', type: 'userMessage', content: [{ type: 'text', text: 'question' }] },
    ] }] } })
    panel.savedOutcomes = () => saved ? { t: saved } : {}
    const history = await panel.readHistory('current')
    assert.equal(history.entries[0].outcome, expected, JSON.stringify({ status, saved }))
  }
})

test('semantic snapshots persist across reload and include earlier automatic continuation turns', t => {
  const previous = global.localStorage, values = new Map()
  global.localStorage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) }
  t.after(() => { if (previous === undefined) delete global.localStorage; else global.localStorage = previous })
  const panel = navigationPanel()
  panel.entries[0].navigationTurnIds = ['turn-0']
  panel.markNavigation('turn-1', 'stopped')
  assert.deepEqual(panel.savedOutcomes(), { 'turn-0': 'stopped', 'turn-1': 'stopped' })
  const legacyKey = panel.navigationKey().replace('agent-navigation-v2:', 'agent-navigation-v1:')
  values.delete(panel.navigationKey()); values.set(legacyKey, JSON.stringify({ old: 'failed', interrupted: 'interrupted' }))
  assert.deepEqual(panel.savedOutcomes(), { old: 'failed', interrupted: 'interrupted' })
})


test('a newer goal event wins over an older goal request and old turn events cannot repaint a new turn', async () => {
  let resolveGoal
  const panel = navigationPanel(() => new Promise(resolve => { resolveGoal = resolve }))
  finishNavigationTurn(panel, 'completed')
  panel.handleEvent({ method: 'thread/goal/updated', params: { threadId: 'current', goal: { status: 'complete' } } })
  resolveGoal({ status: 'active' }); await flushNavigation()
  assert.equal(panel.entries[0].outcome, 'complete')
  assert.equal(panel.goalStatus, 'complete')
  panel.handleEvent({ method: 'turn/completed', params: { threadId: 'current', turn: { id: 'old-turn', status: 'failed' } } })
  assert.equal(panel.latestTurnStatus, 'completed')
  assert.equal(panel.entries[0].outcome, 'complete')
})
