const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const Module = require('node:module')
const ts = require('typescript')

const originalLoad = Module._load
const originalTsLoader = require.extensions['.ts']
Module._load = function (request, parent, isMain) {
  if (request === '@angular/core') return { Injectable: () => target => target, Component: () => target => target,
    Input: () => () => {}, Output: () => () => {}, ViewChild: () => () => {}, EventEmitter: require('node:events').EventEmitter }
  if (request === 'tabby-core' || request === 'tabby-terminal') return {}
  if (request === 'tabby-settings') return { SettingsTabProvider: class {} }
  if (request.endsWith('.pug') || request.endsWith('.css')) return ''
  return originalLoad.call(this, request, parent, isMain)
}
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true,
  } }).outputText, filename)
}
const { ApiAgent } = require('../src/api-agent.ts')
const web = require('../src/web-tools.ts')
const { updatePlan, planProgress, historyPlan, SidebarPlanGuard } = require('../src/task-plan.ts')
const { AgentStore, profileFingerprint } = require('../src/agent-store.ts')
const { ApiProviderAdapter } = require('../src/api-provider.ts')
const { isLocalModelEndpoint, normalizeApiProfile, PROVIDER_URLS, PROVIDER_ENV, PROVIDER_REGIONS } = require('../src/agent-types.ts')
const { ApiToolLoopGuard } = require('../src/api-loop-guard.ts')
const { apiUrl } = require('../src/api-transport.ts')
const { discoverApiModels, resolveModelOutput } = require('../src/api-models.ts')
const { apiFastMode, apiSpeedForTurn, fastTier } = require('../src/model-speed.ts')
const { AgentSecretsService } = require('../src/agent-secrets.service.ts')
const { AgentBackendFactory } = require('../src/agent-backend.service.ts')
const { CodexService } = require('../src/codex.service.ts')
const { CodexPanelComponent } = require('../src/codex-panel.component.ts')
const { ScheduledTaskStore } = require('../src/scheduled-tasks.ts')
const { ScheduledWorkflowRunner } = require('../src/scheduled-workflow-runner.ts')
const { ScheduledTasksService } = require('../src/scheduled-tasks.service.ts')
const { CodexSettingsComponent } = require('../src/settings.ts')
const { classifyTask, defaultTaskRouting, nativeTaskRoute, parseTaskClassification, readTaskRouting, resolveCodexRoute } = require('../src/task-routing.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTsLoader

const settings = { sandbox: 'workspace-write', approvalPolicy: 'on-request', goalTokenBudget: 0 }
const turnFinished = agent => new Promise(resolve => {
  const onEvent = event => {
    if (event.method === 'turn/completed') { agent.off('event', onEvent); resolve(event.params.turn) }
  }
  agent.on('event', onEvent)
})
const flush = () => new Promise(resolve => setImmediate(resolve))
const zone = { run: fn => fn(), runOutsideAngular: fn => fn() }
const panelTools = { releaseOwner: () => {} }

test('custom preset retains provider-specific proxy/model drafts, isolates keys and requires an explicit endpoint', async () => {
  const component = new CodexSettingsComponent({ store: { codexAgent: {} }, save: async () => {} }, {}, zone)
  const profile = { id: 'custom-preset', provider: 'openai', baseUrl: 'https://proxy.example/v1/', model: 'user/model', apiKey: 'draft', keySource: 'direct', threads: {} }
  component.changeProvider(profile, 'custom')
  assert.equal(profile.baseUrl, 'https://proxy.example/v1/')
  assert.equal(profile.model, 'user/model')
  assert.equal(profile.apiFormat, 'chat-completions')
  assert.equal(profile.apiKeyEnv, 'CUSTOM_API_KEY')
  assert.equal(profile.apiKey, '', 'a new provider must not receive the previous provider key')
  component.changeApiFormat(profile, 'responses')
  assert.equal(profile.apiFormat, 'responses')
  component.changeKeySource(profile, 'none')
  assert.equal(await new AgentSecretsService().read(profile), '')
  component.changeProvider(profile, 'openai')
  assert.equal(profile.keySource, 'direct')
  assert.equal(profile.baseUrl, 'https://proxy.example/v1/')
  assert.equal(profile.apiKey, 'draft', 'returning to the previous provider restores its private draft')
  component.changeProvider(profile, 'custom')
  assert.equal(profile.apiFormat, 'responses')
  assert.equal(profile.keySource, 'none')
  const fresh = { id: 'fresh-custom', provider: 'openai', baseUrl: PROVIDER_URLS.openai, model: '' }
  component.changeProvider(fresh, 'custom')
  assert.equal(normalizeApiProfile(fresh).baseUrl, '')
  assert.throws(() => apiUrl(normalizeApiProfile(fresh), 'models'), /Base URL/)
  component.ngOnDestroy()
})

test('local model prompts use the configured endpoint, never a model name or a URL substring', () => {
  const local = (host, overrides = {}) => isLocalModelEndpoint({ provider: 'custom', baseUrl: 'https://' + host + '/v1', ...overrides })
  for (const host of ['localhost:11434', 'LLM.localhost.', 'ollama.local', '127.0.0.1:19485', '127.1.2.3', '[::1]', '[fd12::5]', '192.168.2.7', '10.0.0.2', '172.16.1.2', '172.31.255.1']) {
    assert.equal(local(host), true, host)
  }
  for (const host of ['localhost.example.org', '127.0.0.1.example.org', 'example.org/localhost', '172.15.1.2', '172.32.0.1', '192.169.1.1', '[2001:db8::1]']) {
    assert.equal(local(host, { model: 'ollama-local' }), false, host)
  }
  assert.equal(local('localhost', { runtime: 'pi', piConnection: { mode: 'custom' } }), true)
  assert.equal(local('localhost', { runtime: 'pi', piConnection: { mode: 'native' } }), false)
  assert.equal(local('localhost', { provider: 'openai' }), false)
  assert.equal(local('localhost', { baseUrl: '' }), false)
})

test('custom HTTP endpoints retain the prefix and URL safeguards, while presets still require HTTPS off loopback', () => {
  const custom = { provider: 'custom', baseUrl: 'http://192.168.1.9:8080/proxy/v1/' }
  assert.equal(apiUrl(custom, 'models').href, 'http://192.168.1.9:8080/proxy/v1/models')
  assert.equal(apiUrl({ ...custom, baseUrl: 'http://[fd00::1]/v1' }, 'responses').href, 'http://[fd00::1]/v1/responses')
  assert.throws(() => apiUrl({ ...custom, provider: 'openai' }, 'responses'), /HTTPS/)
  for (const baseUrl of ['http://user:pass@gateway.example', 'https://user@gateway.example', 'http://gateway.example/?key=x',
    'http://gateway.example/#fragment', 'http://gateway.example/?', 'http://gateway.example/#']) {
    assert.throws(() => apiUrl({ ...custom, baseUrl }, 'models'), /凭据/)
  }
  for (const baseUrl of ['ftp://gateway.example', 'file:///tmp/test', 'ws://gateway.example', 'http://']) {
    assert.throws(() => apiUrl({ ...custom, baseUrl }, 'models'), /HTTP|Invalid URL/)
  }
})

test('custom protocol fingerprints isolate native histories and retain existing provider fingerprints', () => {
  const profile = { id: 'fingerprint', provider: 'openai', baseUrl: 'https://proxy.example/v1/', model: 'same' }
  const expected = require('node:crypto').createHash('sha256').update(JSON.stringify([profile.id, profile.provider, 'https://proxy.example/v1', profile.model])).digest('hex')
  assert.equal(profileFingerprint(profile), expected)
  const custom = { ...profile, provider: 'custom' }
  assert.equal(profileFingerprint(custom), profileFingerprint({ ...custom, apiFormat: 'chat-completions' }))
  assert.notEqual(profileFingerprint(custom), profileFingerprint({ ...custom, apiFormat: 'responses' }))
  assert.throws(() => profileFingerprint({ ...custom, apiFormat: 'unsupported' }), /协议/)
})

for (const apiFormat of ['chat-completions', 'responses']) {
  test(`custom ${apiFormat}: HTTP gateway discovery and streaming omit saved credentials and vendor parameters in no-key mode`, async t => {
    const f = await fixture(t, 'custom', (req, res) => {
      assert.equal(req.headers.authorization, undefined)
      assert.equal(req.headers['x-api-key'], undefined)
      assert.equal(req.headers['anthropic-version'], undefined)
      if (req.method === 'GET') {
        assert.equal(req.path, '/v1/models')
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'custom/model' }] }))
        return
      }
      assert.equal(req.path, apiFormat === 'responses' ? '/v1/responses' : '/v1/chat/completions')
      assert.equal(req.body.thinking, undefined)
      assert.equal(req.body.enable_thinking, undefined)
      assert.equal(req.body.prompt_cache_key, undefined)
      assert.equal(req.body.stream_options, undefined)
      if (apiFormat === 'responses') assert.equal(req.body.reasoning.effort, 'high')
      else assert.equal(req.body.reasoning_effort, 'high')
      reply(apiFormat === 'responses' ? 'openai' : 'custom', res, 1, null)
    }, { apiFormat, keySource: 'none', apiKey: 'must-not-be-sent', thinking: 'enabled', reasoningEffort: 'high' })
    // Route only the test hostname to the local fixture, without external DNS or network access.
    const request = http.request
    t.mock.method(http, 'request', (url, options) => {
      assert.equal(url.hostname, 'gateway.example')
      return request(url, { ...options, hostname: '127.0.0.1' })
    })
    f.profile.baseUrl = f.profile.baseUrl.replace('127.0.0.1', 'gateway.example')
    const getKey = () => new AgentSecretsService().read(f.profile)
    assert.equal((await discoverApiModels(f.profile, getKey))[0].model, 'custom/model')
    const adapter = new ApiProviderAdapter(f.profile, await getKey())
    const result = await adapter.generate([adapter.user('Hi')], 'Test', [], new AbortController().signal, () => {})
    assert.equal(result.text, '完成')
    assert.equal(result.totalTokens, 15)
    const component = new CodexSettingsComponent({ store: { codexAgent: {} } }, new AgentSecretsService(), zone)
    await component.testProfile(f.profile)
    assert.match(component.connectionTests[f.profile.id].notice, /测试成功/)
    component.ngOnDestroy()
  })
}

test('custom Responses executes two tool rounds, restores history and switches protocols through portable context', async t => {
  let responseRounds = 0
  const f = await fixture(t, 'custom', (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer fixture-secret')
    if (req.path === '/v1/responses') {
      responseRounds++
      assert.equal(req.body.input[0].role, 'user')
      if (responseRounds > 1) {
        assert.ok(req.body.input.some(item => item.type === 'function_call_output' && item.call_id === 'call-1'))
        assert.ok(req.body.input.some(item => item.type === 'reasoning' && item.encrypted_content === 'opaque-1'))
      }
      reply('openai', res, responseRounds, responseRounds <= 2 ? { name: 'list_tabs', args: {} } : null)
    } else {
      assert.equal(req.path, '/v1/chat/completions')
      assert.ok(req.body.messages.some(item => item.content === '完成'))
      assert.equal(req.body.messages.some(item => item.type === 'function_call_output' || item.tool_call_id), false)
      reply('custom', res, 1, null)
    }
  }, { apiFormat: 'responses' })
  const tools = []
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') {
      tools.push(event.params.tool)
      f.agent.respond(event.id, { success: true, contentItems: [{ text: '[]' }] })
    }
  })
  const done = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Inspect', '/workspace', settings)
  assert.equal((await done).status, 'completed')
  assert.deepEqual(tools, ['list_tabs', 'list_tabs'])
  const restored = new ApiAgent({ ...f.profile }, f.store, async () => 'fixture-secret')
  t.after(() => restored.close())
  assert.equal(await restored.resumeThread(f.id, '/workspace', settings), f.id)
  const switched = new ApiAgent({ ...f.profile, apiFormat: 'chat-completions' }, f.store, async () => 'fixture-secret')
  t.after(() => switched.close())
  await assert.rejects(switched.resumeThread(f.id, '/workspace', settings), /其他连接/)
  const nextId = await switched.openThread('/workspace', settings, f.id)
  assert.notEqual(nextId, f.id)
  const nextDone = turnFinished(switched)
  await switched.startTurn(nextId, 'Continue', '/workspace', settings)
  assert.equal((await nextDone).status, 'completed')
})

test('custom connection changes cancel stale tests and model lists without restoring old results', async () => {
  const profile = { id: 'invalidate', provider: 'custom', baseUrl: 'https://proxy.example/v1', model: 'test' }
  const component = new CodexSettingsComponent({ store: { codexAgent: {} }, save: async () => {} }, { read: () => new Promise(() => {}) }, zone)
  const pending = component.testProfile(profile)
  component.modelLists[profile.id] = { models: [{ model: 'old' }] }
  component.changeApiFormat(profile, 'responses')
  await pending
  assert.equal(component.connectionTests[profile.id], undefined)
  assert.equal(component.modelLists[profile.id], undefined)
  await assert.rejects(new AgentSecretsService().read({ ...profile, provider: 'openai', keySource: 'none' }), /仅自定义/)
  component.ngOnDestroy()
})

async function fixture (t, provider, handler, overrides = {}) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby-api-test-'))
  const requests = []
  const errors = []
  const server = http.createServer(async (req, res) => {
    try {
      let data = ''
      for await (const part of req) data += part
      const request = { method: req.method, path: req.url, headers: req.headers, body: data ? JSON.parse(data) : undefined }
      requests.push(request)
      await handler(request, res, requests.length)
    } catch (error) { errors.push(error); res.destroy(error) }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const profile = { id: 'profile-one', name: 'Test', provider, baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    model: 'test-model', apiKeyEnv: 'TEST_API_KEY', useVault: false, thinking: 'default', reasoningEffort: '',
    contextWindow: 32000, maxOutputTokens: 4096, maxIterations: 5, threads: {}, ...overrides }
  const store = new AgentStore(root)
  const agent = new ApiAgent(profile, store, async () => 'fixture-secret')
  t.after(async () => {
    agent.close()
    await Promise.all([...agent.running.values()].map(job => job.done))
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    await fs.promises.rm(root, { recursive: true, force: true })
    assert.deepEqual(errors, [])
  })
  await agent.connect(settings)
  const id = await agent.openThread('/workspace', settings)
  return { root, profile, agent, id, store, requests }
}

for (const [provider, modes] of [['openai', ['input_text', 'input_image', 'input_file', 'input_text']], ['claude', ['text', 'image', 'document', 'text']], ['custom', ['text', 'image_url', 'text']]]) {
  test(`${provider} sends real attachment content, preserves it on reopen and exports only attachment names`, async t => {
    const f = await fixture(t, provider, (_req, res, round) => reply(provider, res, round))
    const image = { kind: 'image', name: 'chart.png', mime: 'image/png', data: 'iVBORw0KGgo=' }
    const pdf = { kind: 'pdf', name: 'report.pdf', mime: 'application/pdf', data: 'JVBERi0x' }
    const files = [image, ...(provider === 'custom' ? [] : [pdf]), { kind: 'text', name: 'notes.md', text: 'unique attachment contents' }]
    const first = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Inspect these', '/workspace', settings, '', files)
    assert.equal((await first).status, 'completed')
    const user = request => (request.body.input || request.body.messages).find(message => Array.isArray(message.content) && message.role === 'user')
    const wire = user(f.requests[0])
    assert.deepEqual(wire.content.map(part => part.type), modes)
    assert.equal(wire.tabbyAttachments, undefined)
    assert.match(JSON.stringify(wire), /iVBORw0KGgo=/)
    assert.match(JSON.stringify(wire), /unique attachment contents/)
    if (provider !== 'custom') assert.match(JSON.stringify(wire), /JVBERi0x/)
    const portable = JSON.stringify(await f.agent.exportContext(f.id))
    assert.match(portable, /chart\.png/)
    assert.doesNotMatch(portable, /iVBORw0KGgo=|unique attachment contents|JVBERi0x/)
    const reopened = new ApiAgent(f.profile, f.store, async () => 'fixture-secret')
    t.after(() => reopened.close())
    await reopened.connect(settings)
    assert.equal(await reopened.resumeThread(f.id, '/workspace', settings), f.id)
    const history = await reopened.request('thread/read', { threadId: f.id, includeTurns: true })
    assert.deepEqual(history.thread.turns[0].items[0].tabbyImages, [image])
    const next = turnFinished(reopened)
    await reopened.startTurn(f.id, 'Follow up', '/workspace', settings)
    assert.equal((await next).status, 'completed')
    assert.deepEqual(user(f.requests[1]), wire)
  })
}

test('a text-only API connection rejects selected images before recording a turn or starting a request', async t => {
  const f = await fixture(t, 'deepseek', () => assert.fail('unexpected inference'))
  await assert.rejects(f.agent.startTurn(f.id, 'look', '/workspace', settings, '',
    [{ kind: 'image', name: 'chart.png', mime: 'image/png', data: 'iVBORw0KGgo=' }]), /不支持/)
  assert.equal(f.requests.length, 0)
  assert.equal((await f.store.load(f.id)).turns.length, 0)
})

function sse (res, events, done = true) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.write(': heartbeat\r\n\r\n')
  const data = events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join('') + (done ? 'data: [DONE]\r\n\r\n' : '')
  // Exercise chunk boundaries rather than assuming one HTTP chunk per event.
  for (let index = 0; index < data.length; index += 17) res.write(data.slice(index, index + 17))
  res.end()
}

test('task routing reads omitted and legacy tiers and restricts Codex fallback to implicit presets', () => {
  assert.deepEqual(readTaskRouting(undefined), defaultTaskRouting())
  const legacy = readTaskRouting({ enabled: true, classifier: {}, tiers: { simple: {}, medium: {}, hard: { reasoningEffort: 'medium' } } })
  assert.deepEqual(legacy.tiers, { hard: { profileId: '', model: 'gpt-6.1-sol', reasoningEffort: 'medium' } })
  assert.equal(legacy.classifier.model, 'sonnet')
  assert.throws(() => readTaskRouting({ version: 2 }), /版本/)
  const high = [{ reasoningEffort: 'high' }]
  const standard = { model: 'cli-default', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: high }
  const previous = { model: 'gpt-6.1-sol', supportedReasoningEfforts: high }
  const hard = nativeTaskRoute('', 'hard')
  assert.equal(resolveCodexRoute(hard, [standard, previous], true).model, previous.model)
  assert.deepEqual(resolveCodexRoute(hard, [{ ...previous, hidden: true }, standard], true), { profileId: '', model: standard.model, reasoningEffort: 'medium' })
  assert.throws(() => resolveCodexRoute(hard, [previous, standard]), /所选模型/)
  assert.throws(() => resolveCodexRoute(hard, [{ model: 'unrelated' }], true), /所选模型/)
})

test('settings can save one native override and return it to follow-current defaults', async () => {
  const config = { store: { codexAgent: {} }, save: async () => {} }
  const component = new CodexSettingsComponent(config, {}, zone)
  component.routingDraft.enabled = true
  component.selectRoutingConnection('hard', 'claude-code')
  assert.deepEqual(component.routingDraft.tiers.hard, { profileId: 'claude-code', model: 'opus', reasoningEffort: 'high' })
  await component.saveTaskRouting()
  assert.deepEqual(Object.keys(config.store.codexAgent.taskRouting.tiers), ['hard'])
  component.selectRoutingConnection('hard', null)
  await component.saveTaskRouting()
  assert.deepEqual(config.store.codexAgent.taskRouting.tiers, {})
  assert.equal(config.store.codexAgent.taskRouting.enabled, true)
  config.store.codexAgent.apiProfiles = [{ id: 'p1', name: '简单', provider: 'openai', model: 'gpt-5', reasoningEffort: '' }]
  assert.equal(component.routingConnections(false).find(c => c.profileId === 'p1')?.name, '简单')
  component.ngOnDestroy()
})

test('complexity protocol rejects duplicate keys, non-enum values and non-final JSON', async () => {
  assert.deepEqual(parseTaskClassification('{"complexity":"medium","reason":"it uses a string: {\\"test\\":1}"}'), { complexity: 'medium', reason: 'it uses a string: {"test":1}' })
  for (const text of ['{"complexity":"medium","complexity":"hard"}', '{"complexity":"medium","\\u0063omplexity":"hard"}',
    '{"complexity":"HARD"}', '{"complexity":"simple","profileId":"other"}', '{"complexity":"simple","contextInsufficient":1}',
    '{"complexity":"hard","reason":"' + 'x'.repeat(161) + '"}', '```json\n{"complexity":"hard"}\n```', '{"complexity":"medium"']) {
    assert.throws(() => parseTaskClassification(text), /有效的任务难度/)
  }
  const attempted = []
  let task = 'before edit'
  const result = await classifyTask(() => ({ task, recent: [], attachments: 0 }), async (request, _, usage) => {
    attempted.push(JSON.parse(request).task)
    task = 'after edit'
    usage(6)
    return '{"complexity":"simple"}'
  }, new AbortController().signal, 2000, 30)
  assert.deepEqual(attempted, ['before edit', 'after edit'])
  assert.equal(result.tokens, 12)
  await assert.rejects(classifyTask(() => ({ task, recent: [], attachments: 0 }), async (_, __, usage) => {
    usage(30)
    throw new Error('unreachable')
  }, new AbortController().signal, 2000, 30), /预算/)
})

function routedPlanReply (req, res) {
  const round = req.body.messages.filter(message => message.role === 'tool').length
  reply('custom', res, round + 1, [
    { name: 'task_plan', args: planReport(1, ['running', 'pending']) },
    { name: 'task_plan', args: planReport(2, ['done', 'done']) },
    { name: 'agent_goal_update', args: { status: 'complete', evidence: 'fixture verified' } },
  ][round])
}

test('interactive routing classifies without tools, then sends the original task on the chosen API model', async t => {
  const f = await fixture(t, 'custom', (req, res) => {
    if (req.body.model === 'classifier') {
      assert.equal(req.body.tools, undefined)
      const payload = JSON.parse(req.body.messages.at(-1).content)
      assert.equal(payload.task, 'new investigation')
      assert.deepEqual(payload.recent, [{ role: 'assistant', text: 'previous finding' }])
      sse(res, [{ choices: [{ delta: { content: '{"complexity":"medium","reason":"a few checks"}' }, finish_reason: 'stop' }], usage: { total_tokens: 12 } }])
    } else {
      assert.equal(req.body.model, 'medium-executor')
      assert.equal(req.body.reasoning_effort, 'high')
      assert.equal(req.body.messages.filter(message => message.content === 'new investigation').length, 1)
      routedPlanReply(req, res)
    }
  })
  const profile = normalizeApiProfile(f.profile)
  const policy = defaultTaskRouting()
  policy.enabled = true
  policy.classifier = { profileId: profile.id, model: 'classifier', reasoningEffort: '' }
  policy.tiers.medium = { profileId: profile.id, model: 'medium-executor', reasoningEffort: 'high' }
  const config = { store: { codexAgent: { ...settings, taskRouting: policy, goalTokenBudget: 1000, defaultProfileId: profile.id, apiProfiles: [profile] } }, save: async () => {} }
  const factory = new AgentBackendFactory(config, undefined, { read: async () => 'fixture-secret' }, { getConfigPath: () => path.join(f.root, 'config.yaml') })
  const panel = new CodexPanelComponent(config, undefined, zone, {}, panelTools, factory)
  globalThis.TABBY_TASK_ROUTING_DEBUG = true
  t.after(() => { delete globalThis.TABBY_TASK_ROUTING_DEBUG })
  panel.toggleRoutingDebug()
  const threadId = await panel.codex.openThread('/workspace', panel.settings)
  panel.codex.on('event', panel.onEvent)
  Object.assign(panel, { threadId, cwd: '/workspace', connected: true, loading: false, prompt: 'new investigation', allowSourceRecovery: false,
    entries: [{ id: 'prior', kind: 'agent', text: 'previous finding' }, { id: 'tool', kind: 'tool', text: 'do not send terminal output to the classifier' }] })
  const finished = turnFinished(panel.codex)
  await panel.send()
  assert.equal((await finished).status, 'completed')
  assert.deepEqual(f.requests.map(request => request.body.model), ['classifier', ...Array(4).fill('medium-executor')])
  assert.equal(panel.entries.find(entry => entry.kind === 'user').plan.report.complexity, 'medium')
  assert.equal(profile.model, 'test-model')
  assert.equal((await panel.codex.getGoal(threadId)).tokenBudget, 988)
  const stored = await factory.loadTaskRoute(threadId)
  assert.equal(stored.state, 'submitted')
  assert.equal(stored.classifierTokens, 12)
  assert.doesNotMatch(JSON.stringify(stored), /new investigation|previous finding|fixture-secret/)
  assert.equal(panel.routingDebug.attempts[0].prompt, f.requests[0].body.messages.at(-1).content)
  assert.equal(panel.routingDebug.attempts[0].complexity, 'medium')
  assert.doesNotMatch(JSON.stringify(panel.routingDebug), /fixture-secret|Authorization/i)
})

test('a cross-connection route restores the latest conversation from the original connection without inference', { timeout: 12000 }, async t => {
  const f = await fixture(t, 'custom', (req, res) => {
    if (req.body.model === 'classifier') sse(res, [{ choices: [{ delta: { content: '{"complexity":"hard"}' }, finish_reason: 'stop' }] }])
    else routedPlanReply(req, res)
  })
  const home = normalizeApiProfile(f.profile)
  const worker = { ...home, id: 'worker-id', provider: 'glm', name: 'Worker', model: 'worker-default', threads: {} }
  const policy = defaultTaskRouting()
  policy.enabled = true
  policy.classifier = { profileId: home.id, model: 'classifier', reasoningEffort: '' }
  policy.tiers.hard = { profileId: worker.id, model: 'worker-routed', reasoningEffort: '' }
  const config = { store: { codexAgent: { ...settings, taskRouting: policy, defaultProfileId: home.id, apiProfiles: [home, worker] } }, save: async () => {} }
  const factory = new AgentBackendFactory(config, undefined, { read: async () => 'fixture-secret' }, { getConfigPath: () => path.join(f.root, 'config.yaml') })
  const makePanel = () => {
    const panel = new CodexPanelComponent(config, undefined, zone, {}, panelTools, factory)
    Object.assign(panel, { cwd: '/workspace', allowSourceRecovery: false })
    return panel
  }
  const panel = makePanel()
  assert.equal(await panel.reconnect(), true)
  const source = panel.threadId
  panel.prompt = 'move the task'
  await panel.send()
  const workerThread = panel.threadId
  assert.equal(panel.profileId, worker.id)
  assert.notEqual(source, workerThread)
  for (let attempt = 0; panel.busy && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(panel.busy, false)
  assert.deepEqual(f.requests.map(item => item.body.model), ['classifier', ...Array(4).fill('worker-routed')])
  assert.equal(panel.entries.find(entry => entry.kind === 'user').plan.report.complexity, 'hard')
  const reopened = makePanel()
  assert.equal(await reopened.reconnect(), true)
  assert.equal(reopened.threadId, source)
  await reopened.restoreTaskRouteHandoff()
  assert.equal(reopened.threadId, workerThread)
  assert.equal(reopened.profileId, worker.id)
  assert.equal(config.store.codexAgent.defaultProfileId, home.id)
  assert.equal(reopened.entries.filter(entry => entry.kind === 'user' && entry.text === 'move the task').length, 1)
  assert.equal(f.requests.length, 5, 'reopening a routed conversation must not send a classifier or an executor request')
})

function reply (provider, res, round, tool) {
  if (provider === 'openai') {
    const output = tool ? [{ type: 'reasoning', id: 'reason-' + round, encrypted_content: 'opaque-' + round, summary: [] },
      { type: 'function_call', call_id: 'call-' + round, name: tool.name, arguments: JSON.stringify(tool.args) }]
      : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完成' }] }]
    sse(res, [
      { type: 'response.reasoning_summary_text.delta', delta: 'native-thought-' + round },
      ...(!tool ? [{ type: 'response.output_text.delta', delta: '完' }, { type: 'response.output_text.delta', delta: '成' }] : []),
      { type: 'response.completed', response: { output, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
    ], false)
  } else if (provider === 'claude') {
    sse(res, [
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'native-thought-' + round } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signed-' + round } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: tool ? { type: 'tool_use', id: 'call-' + round, name: tool.name, input: {} } : { type: 'text', text: '' } },
      ...(tool ? [{ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.args).slice(0, 2) } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.args).slice(2) } }]
        : [{ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '完成' } }]),
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ], false)
  } else {
    const args = tool && JSON.stringify(tool.args)
    sse(res, [
      { choices: [{ delta: { reasoning_content: 'native-thought-' + round } }] },
      ...(tool ? [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-' + round, function: { name: tool.name, arguments: args.slice(0, 2) } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(2) } }] } }] }]
        : [{ choices: [{ delta: { content: '完成' } }] }]),
      { choices: [{ delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
    ])
  }
}

test('Kimi and Alibaba presets keep API and membership endpoints, models and environment keys distinct', () => {
  const component = new CodexSettingsComponent({ store: { codexAgent: {} }, save: async () => {} }, {}, zone)
  const profile = { id: 'kimi-preset', apiKey: 'user-key', keySource: 'direct', threads: {}, maxOutputTokens: 4096 }
  for (const [provider, url, model, env] of [
    ['kimi', 'https://api.moonshot.cn/v1', 'kimi-k3.1-pro', 'MOONSHOT_API_KEY'],
    ['kimi-coding', 'https://api.kimi.com/coding/v1', 'kimi-for-coding', 'KIMI_API_KEY'],
    ['bailian-coding', 'https://coding.dashscope.aliyuncs.com/v1', 'qwen3.7-plus', 'BAILIAN_CODING_PLAN_API_KEY'],
  ]) {
    component.changeProvider(profile, provider)
    assert.equal(profile.baseUrl, url)
    assert.equal(profile.model, model)
    assert.equal(profile.apiKeyEnv, env)
    assert.equal(profile.maxOutputTokens, 32768)
    assert.equal(profile.apiKey, '', 'a new product requires its own key')
    assert.equal(normalizeApiProfile({ ...profile, baseUrl: '' }).baseUrl, url)
    assert.equal(PROVIDER_URLS[provider], url)
    assert.equal(PROVIDER_ENV[provider], env)
  }
  component.ngOnDestroy()
})

for (const provider of ['kimi', 'kimi-coding', 'bailian-coding']) {
  test(`${provider}: China/international presets invalidate model discovery and preserve custom URLs and key drafts`, () => {
    let cancelled = false, saved = 0
    const component = new CodexSettingsComponent({ store: { codexAgent: {} }, save: async () => { saved++ } }, {}, zone)
    const profile = { id: 'region', provider, baseUrl: PROVIDER_URLS[provider], model: 'user-model', apiKey: 'user-draft' }
    component.modelLists.region = { models: [{ model: 'old' }] }
    component.fetchingModels.set('region', { abort: () => { cancelled = true } })
    assert.equal(component.endpointRegion(profile), 'china')
    component.changeEndpointRegion(profile, 'international')
    assert.equal(profile.baseUrl, PROVIDER_REGIONS[provider].international)
    assert.equal(component.endpointRegion(profile), 'international')
    assert.equal(component.modelLists.region, undefined)
    assert.equal(cancelled, true)
    assert.equal(profile.model, 'user-model')
    assert.equal(profile.apiKey, 'user-draft')
    profile.baseUrl = 'https://proxy.example/custom/v1/'
    assert.equal(component.endpointRegion(profile), 'custom')
    component.changeEndpointRegion(profile, 'custom')
    assert.equal(profile.baseUrl, 'https://proxy.example/custom/v1/')
    component.changeEndpointRegion(profile, 'china')
    assert.equal(profile.baseUrl, PROVIDER_URLS[provider])
    profile.baseUrl += '/'
    assert.equal(component.endpointRegion(profile), 'china')
    assert.equal(saved, 0, 'region changes remain in the connection draft')
    component.ngOnDestroy()
  })
}

for (const thinking of ['default', 'enabled', 'disabled']) {
  test(`Alibaba Coding Plan ${thinking}: uses Chat Completions and enable_thinking without native Kimi parameters`, async t => {
    const f = await fixture(t, 'bailian-coding', (req, res, round) => {
      assert.equal(req.path, '/v1/chat/completions')
      assert.equal(req.headers['user-agent'], 'tabby-ai-tools')
      assert.equal(req.headers.authorization, 'Bearer fixture-secret')
      assert.equal(req.body.enable_thinking, thinking === 'default' ? undefined : thinking === 'enabled')
      assert.equal(req.body.thinking, undefined)
      assert.equal(req.body.prompt_cache_key, undefined)
      assert.deepEqual(req.body.stream_options, { include_usage: true })
      assert.equal(req.body.reasoning_effort, thinking === 'disabled' ? undefined : 'high')
      reply('bailian-coding', res, round, null)
    })
    // Alibaba-hosted Kimi models still use the Alibaba protocol, not Moonshot's thinking controls.
    const adapter = new ApiProviderAdapter({ ...f.profile, model: 'kimi-k2.5', thinking, reasoningEffort: 'high' }, 'fixture-secret')
    const result = await adapter.generate([adapter.user('Hello')], '', [], new AbortController().signal, () => {})
    assert.equal(result.totalTokens, 15)
    assert.equal(f.requests.length, 1)
  })
}

for (const provider of ['kimi', 'kimi-coding']) {
  test(`${provider}: endpoint paths, honest client identity and cache key survive turns and restart`, async t => {
    let cacheKey
    const f = await fixture(t, provider, (req, res, round) => {
      assert.equal(req.path, provider === 'kimi' ? '/v1/chat/completions' : '/coding/v1/chat/completions')
      assert.equal(req.headers.authorization, 'Bearer fixture-secret')
      assert.equal(req.headers['user-agent'], 'tabby-ai-tools')
      assert.deepEqual(req.body.stream_options, { include_usage: true })
      assert.ok(req.body.prompt_cache_key)
      if (!cacheKey) cacheKey = req.body.prompt_cache_key
      assert.equal(req.body.prompt_cache_key, cacheKey)
      assert.equal(req.body.temperature, undefined)
      if (round > 1) assert.equal(req.body.messages.find(message => message.role === 'assistant').reasoning_content, 'native-thought-1')
      reply(provider, res, round, null)
    })
    if (provider === 'kimi-coding') f.profile.baseUrl = new URL('/coding/v1', f.profile.baseUrl).toString()
    // Recreate after changing the test endpoint so its fingerprint matches persisted history.
    const id = await f.agent.openThread('/workspace', settings)
    cacheKey = id
    let completed = turnFinished(f.agent)
    await f.agent.startTurn(id, 'First', '/workspace', settings)
    assert.equal((await completed).status, 'completed')
    completed = turnFinished(f.agent)
    await f.agent.startTurn(id, 'Second', '/workspace', settings)
    assert.equal((await completed).status, 'completed')
    const restored = new ApiAgent(f.profile, f.store, async () => 'fixture-secret')
    t.after(() => restored.close())
    await restored.resumeThread(id, '/workspace', settings)
    completed = turnFinished(restored)
    await restored.startTurn(id, 'After restart', '/workspace', settings)
    assert.equal((await completed).status, 'completed')
    assert.equal(f.requests.length, 3)
  })
}

for (const model of ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3', 'kimi-k2.7-code']) {
  test(`Kimi API ${model}: omits unsupported thinking parameter and rejects disabling before HTTP`, async t => {
    const f = await fixture(t, 'kimi', (req, res, round) => {
      assert.equal(req.body.thinking, undefined)
      assert.equal(req.body.reasoning_effort, 'high')
      reply('kimi', res, round, null)
    })
    const adapter = new ApiProviderAdapter({ ...f.profile, model, thinking: 'enabled', reasoningEffort: 'high' }, 'fixture-secret')
    await adapter.generate([adapter.user('Hello')], '', [], new AbortController().signal, () => {})
    adapter.profile.thinking = 'disabled'
    await assert.rejects(adapter.generate([adapter.user('Hello')], '', [], new AbortController().signal, () => {}), /仅支持思考/)
    assert.equal(f.requests.length, 1)
  })
}

test('Kimi Code K3.1 rejects disabling thinking; K2.6 API and coding alias retain explicit thinking controls', async t => {
  const f = await fixture(t, 'kimi', (req, res, round) => {
    assert.deepEqual(req.body.thinking, { type: 'disabled' })
    assert.equal(req.body.reasoning_effort, undefined)
    reply('kimi', res, round, null)
  })
  for (const [provider, model] of [['kimi', 'kimi-k2.6'], ['kimi-coding', 'kimi-for-coding']]) {
    const adapter = new ApiProviderAdapter({ ...f.profile, provider, model, thinking: 'disabled', reasoningEffort: 'high' }, 'fixture-secret')
    await adapter.generate([adapter.user('Hello')], '', [], new AbortController().signal, () => {})
  }
  for (const model of ['k3.1-pro', 'k3.1-pro-highspeed']) {
    const adapter = new ApiProviderAdapter({ ...f.profile, provider: 'kimi-coding', model, thinking: 'disabled' }, 'fixture-secret')
    await assert.rejects(adapter.generate([adapter.user('Hello')], '', [], new AbortController().signal, () => {}), /仅支持思考/)
  }
  assert.equal(f.requests.length, 2)
})

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  test(`${provider}: discovers remote models with provider auth, pagination and deduplication without inference`, async t => {
    const f = await fixture(t, provider, (req, res, round) => {
      assert.equal(req.method, 'GET')
      assert.equal(req.body, undefined)
      assert.equal(req.headers[provider === 'claude' ? 'x-api-key' : 'authorization'], provider === 'claude' ? 'fixture-secret' : 'Bearer fixture-secret')
      if (provider === 'claude') assert.equal(req.headers['anthropic-version'], '2023-06-01')
      assert.equal(req.path, round === 1 ? '/v1/models' : '/v1/models?after_id=test-model')
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(round === 1 ? { data: [
        { id: 'test-model', display_name: 'Current model' },
        { id: '' }, { other: true }, null,
      ], has_more: true, last_id: 'test-model' } : { data: [
        { id: 'test-model' }, { id: 'remote-model', name: 'Remote model', effort: { supported_levels: ['low', 'high', null], default_level: 'high' } },
      ], has_more: false }))
    })
    const models = await f.agent.listModels()
    assert.deepEqual(models.map(model => model.model), ['test-model', 'remote-model'])
    assert.equal(models[0].isDefault, true)
    assert.equal(models[1].displayName, 'Remote model')
    assert.equal(models[1].isDefault, false)
    assert.equal(models[1].defaultReasoningEffort, 'high')
    assert.deepEqual(models[1].supportedReasoningEfforts.map(item => item.reasoningEffort), ['low', 'high'])
    assert.equal(f.requests.length, 2)
  })
}

test('settings discover models before a model is configured, refresh on demand and invalidate changed connections', async t => {
  const f = await fixture(t, 'deepseek', (req, res) => res.end(JSON.stringify({ data: [{ id: 'remote-model' }] })))
  const profile = { ...f.profile, model: '' }
  let refreshes = 0
  const component = new CodexSettingsComponent({ store: { codexAgent: {} }, save: async () => {} },
    { read: async () => 'fixture-secret' }, zone, { detectChanges: () => refreshes++ })
  await component.fetchModels(profile)
  assert.match(component.modelLists[profile.id].notice, /已获取 1 个模型/)
  assert.equal(component.modelLists[profile.id].running, false)
  assert.equal(component.modelLists[profile.id].models[0].model, 'remote-model')
  assert.equal(profile.model, '', 'discovery must not overwrite the chosen model')
  await component.fetchModels(profile)
  assert.equal(f.requests.length, 1, 'focusing again uses the current list')
  await component.fetchModels(profile, true)
  assert.equal(f.requests.length, 2, 'refresh explicitly queries the endpoint again')
  component.modelConnectionChanged(profile)
  assert.equal(component.modelLists[profile.id], undefined)
  await component.fetchModels(profile)
  assert.equal(f.requests.length, 3)
  assert.ok(refreshes >= 6)
  component.ngOnDestroy()
})

for (const status of [401, 403, 404, 405, 429, 302]) {
  test(`model list HTTP ${status} is visible without leaking response bodies or following redirects`, async t => {
    const f = await fixture(t, 'openai', (req, res) => {
      res.writeHead(status, { location: '/credential-leak' })
      res.end('fixture-secret sensitive response body')
    })
    const component = new CodexSettingsComponent({ store: { codexAgent: {} } }, { read: async () => 'fixture-secret' }, zone)
    await component.fetchModels(f.profile)
    const state = component.modelLists[f.profile.id]
    assert.match(state.notice, new RegExp(`获取模型列表失败.*${status}`))
    assert.equal(state.notice.includes('fixture-secret'), false)
    assert.equal(state.running, false)
    assert.equal(f.requests.length, 1)
    assert.equal(f.profile.model, 'test-model')
  })
}

for (const payload of ['<html>Proxy error with fixture-secret</html>', '{}', '{"data":[]}', '{"data":[{"id":"a"}],"has_more":true,"last_id":"a"}']) {
  test(`model discovery handles empty or invalid list: ${payload.slice(0, 24)}`, async t => {
    const f = await fixture(t, 'openai', (req, res) => res.end(payload))
    if (payload === '{"data":[]}') assert.deepEqual(await f.agent.listModels(), [])
    else await assert.rejects(f.agent.listModels(), error => /JSON|格式不兼容|分页无效/.test(error.message) && !error.message.includes('fixture-secret'))
    assert.ok(f.requests.length <= 2, 'invalid pagination must terminate')
  })
}

test('model list cancellation releases pending credentials and prevents stale settings updates', async () => {
  let readCount = 0, changes = 0
  const profile = { id: 'list-cancel', provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: '' }
  const component = new CodexSettingsComponent({ store: { codexAgent: {} }, save: async () => {} },
    { read: () => { readCount++; return new Promise(() => {}) } }, zone, { detectChanges: () => changes++ })
  const first = component.fetchModels(profile)
  const duplicate = component.fetchModels(profile, true)
  assert.equal(readCount, 1)
  component.modelConnectionChanged(profile)
  await Promise.all([first, duplicate])
  assert.equal(component.modelLists[profile.id], undefined)
  const pending = component.fetchModels(profile)
  component.ngOnDestroy()
  const atDestroy = changes
  await pending
  assert.equal(changes, atDestroy)
  assert.equal(component.fetchingModels.size, 0)
})

test('closing an API agent cancels a streaming model list request', async t => {
  let began
  const started = new Promise(resolve => { began = resolve })
  const f = await fixture(t, 'claude', (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write('{"data":[')
    began()
  })
  const models = f.agent.listModels()
  const cancelled = assert.rejects(models)
  await started
  f.agent.close()
  await cancelled
  assert.equal(f.agent.modelRequest, undefined)
})

test('model discovery observes cancellation before any request and rejects unsafe Base URLs', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(discoverApiModels({ provider: 'openai', baseUrl: 'https://api.example.test/v1' },
    () => new Promise(() => {}), controller.signal), /取消或超时/)
  let reads = 0
  await assert.rejects(discoverApiModels({ provider: 'openai', baseUrl: 'https://user:secret@api.example.test/v1' },
    async () => { reads++; return 'key' }), /凭据/)
  assert.equal(reads, 0)
})

test('model picker ignores results from an older connection and retains manual model selection after errors', async () => {
  let release
  const original = { client: {}, listModels: () => new Promise(resolve => { release = resolve }) }
  const panel = new CodexPanelComponent({ store: { codexAgent: { model: 'test', reasoningEffort: 'custom' } }, save: async () => {} }, original, zone, {}, panelTools)
  panel.loading = false
  const first = panel.openModelPicker()
  panel.codex = { client: {}, profile: { model: 'other' }, listModels: async () => { throw new Error('404 手动填写') } }
  await panel.openModelPicker()
  release([{ model: 'stale', displayName: 'Stale' }])
  await first
  assert.deepEqual(panel.models, [])
  assert.match(panel.modelError, /404/)
  assert.equal(panel.modelLoading, false)
  await panel.chooseModel('  manual-model  ')
  assert.equal(panel.settings.model, 'manual-model')
  assert.equal(panel.modelPicker, false)
})

for (const [provider, model, levels] of [
  ['openai', 'gpt-5', ['minimal', 'low', 'medium', 'high']],
  ['deepseek', 'deepseek-v4-pro', ['low', 'high', 'max']],
  ['glm', 'glm-5.3', ['low', 'high', 'max']],
  ['kimi', 'kimi-k3.1-pro', ['low', 'high', 'max']],
  ['kimi-coding', 'kimi-for-coding', ['low', 'high', 'max']],
  ['claude', 'claude-sonnet-4-6', ['low', 'medium', 'high']],
]) {
  test(`${provider}: the combined model and thinking picker persists the selection for the next request`, async t => {
    let expectedEffort = 'high'
    const f = await fixture(t, provider, (req, res, round) => {
      if (req.method === 'GET') { res.end(JSON.stringify({ data: [{ id: model }] })); return }
      assert.equal(req.body.model, model)
      assert.equal(req.body.reasoning?.effort || req.body.output_config?.effort || req.body.reasoning_effort, expectedEffort)
      if (provider !== 'openai' && expectedEffort) assert.notEqual(req.body.thinking?.type, 'disabled')
      reply(provider, res, round, null)
    })
    const configured = { ...f.profile, thinking: 'disabled' }
    const config = { store: { codexAgent: { ...settings, threads: {}, tabToolThreads: {}, apiProfiles: [configured] } }, save: async () => {} }
    let first = true, selected
    const factory = { defaultProfileId: configured.id, create: () => {
      if (first) { first = false; return f.agent }
      selected = new ApiAgent({ ...configured }, f.store, async () => 'fixture-secret')
      return selected
    } }
    const panel = new CodexPanelComponent(config, f.agent, zone, {}, panelTools, factory)
    panel.cwd = '/workspace'; panel.threadId = f.id; panel.loading = false; panel.connected = true
    t.after(() => panel.ngOnDestroy())
    await panel.openModelPicker()
    await panel.selectModel(model)
    assert.equal(configured.model, model)
    assert.equal(configured.reasoningEffort, '')
    await panel.openModelPicker()
    assert.equal(panel.effortModel.model, model)
    assert.deepEqual(panel.effortModel.supportedReasoningEfforts.map(option => option.reasoningEffort), levels)
    await panel.selectReasoningEffort('high')
    assert.equal(panel.modelError, '')
    assert.equal(panel.modelPicker, false)
    assert.equal(configured.reasoningEffort, 'high')
    assert.equal(panel.reasoningLabel, 'high')
    let finished = turnFinished(selected)
    await selected.startTurn(panel.threadId, 'Inspect', '/workspace', settings)
    assert.equal((await finished).status, 'completed')
    expectedEffort = undefined
    await panel.openModelPicker()
    await panel.selectReasoningEffort('')
    assert.equal(configured.reasoningEffort, '')
    finished = turnFinished(selected)
    await selected.startTurn(panel.threadId, 'Inspect again', '/workspace', settings)
    assert.equal((await finished).status, 'completed')
  })
}

test('manual model IDs apply immediately and failed model or effort saves restore the previous settings', async () => {
  const profile = { id: 'manual', provider: 'glm', model: 'old', reasoningEffort: 'high', thinking: 'disabled', threads: {} }
  let fail = false
  const config = { store: { codexAgent: { apiProfiles: [profile] } }, save: async () => { if (fail) throw new Error('disk unavailable') } }
  const backend = { client: {}, profile: { ...profile }, listModels: async () => { throw new Error('404') } }
  const panel = new CodexPanelComponent(config, backend, zone, {}, panelTools)
  panel.profileId = profile.id; panel.loading = false
  await panel.openModelPicker()
  fail = true
  await panel.selectModel('custom-model')
  assert.equal(profile.model, 'old')
  assert.equal(profile.reasoningEffort, 'high')
  assert.equal(profile.thinking, 'disabled')
  assert.match(panel.modelError, /disk unavailable/)
  fail = false
  await panel.selectModel('custom-model')
  assert.equal(profile.model, 'custom-model')
  assert.equal(profile.reasoningEffort, 'high')
  await panel.openModelPicker()
  assert.equal(panel.effortModel.model, 'custom-model')
  assert.deepEqual(panel.effortModel.supportedReasoningEfforts, [])
  fail = true
  await panel.selectReasoningEffort('custom-effort', true)
  assert.equal(profile.reasoningEffort, 'high')
  assert.equal(profile.thinking, 'disabled')
  fail = false
  await panel.selectReasoningEffort('custom-effort', true)
  assert.equal(profile.model, 'custom-model')
  assert.equal(profile.reasoningEffort, 'custom-effort')
  assert.equal(profile.thinking, 'enabled')
})

test('reselecting the current effort re-enables Thinking and respects an explicitly empty capability list', async () => {
  let saves = 0
  const profile = { id: 'thinking', provider: 'glm', model: 'glm-5.3', reasoningEffort: 'high', thinking: 'disabled', threads: {} }
  const config = { store: { codexAgent: { apiProfiles: [profile] } }, save: async () => { saves++ } }
  const backend = { client: {}, profile: { ...profile }, listModels: async () => [{ model: 'glm-5.3', supportedReasoningEfforts: [], defaultReasoningEffort: '' }] }
  const panel = new CodexPanelComponent(config, backend, zone, {}, panelTools)
  panel.profileId = profile.id; panel.loading = false
  await panel.openModelPicker()
  assert.deepEqual(panel.effortModel.supportedReasoningEfforts, [], 'reported capabilities are authoritative')
  await panel.selectReasoningEffort('high', true)
  assert.equal(saves, 1, 'an unchanged effort must still apply the Thinking change')
  assert.equal(profile.thinking, 'enabled')
  assert.equal(profile.reasoningEffort, 'high')
})

test('selecting a discovered API model applies it while carrying forward the conversation and goal', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => {
    if (req.method === 'GET') { res.end(JSON.stringify({ data: [{ id: 'test-model' }, { id: 'remote-model' }] })); return }
    if (req.body.model === 'remote-model') {
      assert.equal(req.body.reasoning_effort, 'high')
      assert.ok(JSON.stringify(req.body.messages).includes('Remember before switching models'))
    }
    reply('deepseek', res, round, round === 1 ? { name: 'agent_goal_update', args: { status: 'blocked', evidence: 'Waiting for the requested model switch' } } : null)
  })
  await f.agent.setGoal(f.id, 'Keep this goal', 1000)
  let completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Remember before switching models', '/workspace', settings)
  await completed
  const configured = { ...f.profile }
  const config = { store: { codexAgent: { ...settings, threads: {}, tabToolThreads: {}, apiProfiles: [configured] } }, save: async () => {} }
  let created = false, selected
  const factory = { defaultProfileId: configured.id, create: () => {
    if (!created) { created = true; return f.agent }
    selected = new ApiAgent({ ...configured }, f.store, async () => 'fixture-secret')
    return selected
  } }
  const panel = new CodexPanelComponent(config, f.agent, zone, {}, panelTools, factory)
  panel.cwd = '/workspace'; panel.threadId = f.id; panel.loading = false; panel.connected = true
  t.after(() => panel.ngOnDestroy())
  await panel.loadHistory()
  await panel.openModelPicker()
  await panel.chooseModel('remote-model', 'high')
  assert.equal(panel.connectionError, '')
  assert.equal(panel.currentModel, 'remote-model')
  assert.equal(configured.model, 'remote-model')
  assert.ok(panel.entries.some(entry => entry.text.includes('Remember before switching models')))
  assert.equal((await selected.getGoal(panel.threadId)).objective, 'Keep this goal')
  completed = turnFinished(selected)
  await selected.startTurn(panel.threadId, 'Continue with remote model', '/workspace', settings)
  assert.equal((await completed).status, 'completed')
})

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  test(`${provider}: streams, executes two tool rounds, preserves native reasoning and restores history`, async t => {
    const f = await fixture(t, provider, (req, res, round) => {
      assert.equal(req.path, provider === 'openai' ? '/v1/responses' : provider === 'claude' ? '/v1/messages' : '/v1/chat/completions')
      assert.equal(req.headers[provider === 'claude' ? 'x-api-key' : 'authorization'], provider === 'claude' ? 'fixture-secret' : 'Bearer fixture-secret')
      if (round > 1) {
        const messages = provider === 'openai' ? req.body.input : req.body.messages
        if (provider === 'openai') {
          assert.equal(messages.find(item => item.type === 'reasoning').encrypted_content, 'opaque-1')
          assert.equal(messages.find(item => item.type === 'function_call_output').call_id, 'call-1')
          assert.deepEqual(req.body.include, ['reasoning.encrypted_content'])
        } else if (provider === 'claude') {
          const assistant = messages.find(item => item.role === 'assistant')
          assert.equal(assistant.content[0].thinking, 'native-thought-1')
          assert.equal(assistant.content[0].signature, 'signed-1')
          assert.equal(messages.find(item => Array.isArray(item.content) && item.content[0]?.type === 'tool_result').content[0].tool_use_id, 'call-1')
        } else {
          assert.equal(messages.find(item => item.role === 'assistant').reasoning_content, 'native-thought-1')
          assert.equal(messages.find(item => item.role === 'tool').tool_call_id, 'call-1')
        }
      }
      reply(provider, res, round, round === 1 ? { name: 'list_tabs', args: {} } : round === 2 ? { name: 'read_tab', args: { tabId: 'tab-1', maxLines: 5 } } : round === 3 ? { name: 'agent_goal_update', args: { status: 'complete', evidence: 'Terminal output checked' } } : null)
    })
    const calls = [], deltas = [], usage = []
    f.agent.on('event', event => {
      if (event.method === 'item/tool/call') {
        calls.push(event.params.tool)
        f.agent.respond(event.id, { success: true, contentItems: [{ text: JSON.stringify({ text: 'terminal output' }) }] })
      }
      if (event.method === 'item/agentMessage/delta') deltas.push(event.params.delta)
      if (event.method === 'thread/tokenUsage/updated') usage.push(event.params.tokenUsage)
    })
    await f.agent.setGoal(f.id, 'Inspect terminal', 0)
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Inspect terminal', '/workspace', settings)
    assert.equal((await completed).status, 'completed')
    assert.deepEqual(calls, ['list_tabs', 'read_tab'])
    assert.equal(deltas.join(''), '完成')
    assert.equal(usage.at(-1).total.totalTokens, 60)
    assert.equal(usage.at(-1).last.totalTokens, 10)
    assert.equal((await f.agent.getGoal(f.id)).status, 'complete', 'verified completion is explicit')
    const saved = await f.store.load(f.id)
    assert.equal(saved.turns[0].items.filter(item => item.type === 'reasoning').length, 4)
    const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, f.agent, zone, {}, panelTools)
    panel.threadId = f.id
    await panel.loadHistory()
    assert.equal(panel.entries.find(entry => entry.kind === 'thinking').text, 'native-thought-1')
    assert.equal(panel.entries.find(entry => entry.kind === 'thinking').expanded, undefined)
    assert.equal(panel.entries.find(entry => entry.kind === 'tool').title, 'list_tabs {}')
    assert.equal(panel.entries.some(entry => entry.text.includes('opaque-')), false)
    assert.equal(saved.messages.length > 3, true)
    assert.equal(JSON.stringify(saved).includes('fixture-secret'), false)
    const restored = new ApiAgent(f.profile, f.store, async () => 'fixture-secret')
    await restored.resumeThread(f.id, '/workspace', settings)
    assert.equal((await restored.request('thread/read', { threadId: f.id, includeTurns: true })).thread.turns[0].status, 'completed')
    assert.equal((await restored.listSessions('/workspace')).data[0].id, f.id)
    assert.equal((await restored.listSessions('/elsewhere')).data.length, 0)
    const foreign = new ApiAgent({ ...f.profile, id: 'another' }, f.store, async () => 'other')
    await assert.rejects(foreign.resumeThread(f.id, '/workspace', settings), /其他连接/)
    restored.close(); foreign.close()
  })
}

for (const decision of ['accept', 'decline']) {
  test(`terminal input requires approval: ${decision}`, async t => {
    const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round,
      round === 1 ? { name: 'send_input', args: { tabId: 'tab-1', text: 'pwd', submit: true } } : null))
    const calls = []
    f.agent.on('event', event => {
      if (event.method === 'item/commandExecution/requestApproval') {
        calls.push('approval'); f.agent.respond(event.id, { decision })
      }
      if (event.method === 'item/tool/call') {
        calls.push('execute'); f.agent.respond(event.id, { success: true, contentItems: [{ text: 'done' }] })
      }
    })
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Run pwd', '/workspace', settings)
    assert.equal((await completed).status, 'completed')
    assert.deepEqual(calls, decision === 'accept' ? ['approval', 'execute'] : ['approval'])
    assert.match(f.requests[1].body.messages.find(item => item.role === 'tool').content, decision === 'accept' ? /done/ : /用户拒绝/)
  })
}

test('readonly rejects forged write tools and malformed arguments without dispatching them', async t => {
  const f = await fixture(t, 'glm', (req, res, round) => {
    assert.equal(req.body.tools.some(tool => tool.function.name === 'send_input'), false)
    reply('glm', res, round, round === 1 ? { name: 'send_input', args: { tabId: 'one', text: 'rm something' } }
      : round === 2 ? { name: 'read_tab', args: { tabId: 42 } } : null)
  })
  let dispatched = 0
  f.agent.on('event', event => { if (event.id) dispatched++ })
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Read', '/workspace', { ...settings, sandbox: 'read-only' })
  assert.equal((await completed).status, 'completed')
  assert.equal(dispatched, 0)
  const tools = f.requests[2].body.messages.filter(item => item.role === 'tool')
  assert.match(tools[0].content, /禁止/)
  assert.match(tools[1].content, /类型错误/)
})

test('stop cancels a pending approval and never dispatches terminal input', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round, { name: 'send_input', args: { tabId: 'one', text: 'pwd' } }))
  const approval = new Promise(resolve => f.agent.on('event', event => { if (event.method === 'item/commandExecution/requestApproval') resolve(event.id) }))
  let executed = false
  f.agent.on('event', event => { if (event.method === 'item/tool/call') executed = true })
  const completed = turnFinished(f.agent)
  const turn = await f.agent.startTurn(f.id, 'Run', '/workspace', settings)
  const request = await approval
  await f.agent.interrupt(f.id, turn)
  f.agent.respond(request, { decision: 'accept' })
  assert.equal((await completed).status, 'interrupted')
  assert.equal(executed, false)
  assert.equal(f.agent.pending.size, 0)
  assert.equal(f.requests.length, 1)
})

test('stop closes a streaming HTTP request and preserves partial output', async t => {
  let began
  const streaming = new Promise(resolve => { began = resolve })
  const f = await fixture(t, 'deepseek', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')
    began()
  })
  f.profile.maxIterations = 0
  const completed = turnFinished(f.agent)
  const turn = await f.agent.startTurn(f.id, 'Test', '/workspace', settings)
  await streaming
  await f.agent.interrupt(f.id, turn)
  assert.equal((await completed).status, 'interrupted')
  assert.equal((await f.store.load(f.id)).turns[0].status, 'interrupted')
})

test('queued input reaches the next model request and is persisted', async t => {
  let release, began
  const waiting = new Promise(resolve => { began = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const f = await fixture(t, 'deepseek', async (req, res, round) => {
    if (round === 1) { began(); await gate }
    reply('deepseek', res, round, null)
  })
  const completed = turnFinished(f.agent)
  const turn = await f.agent.startTurn(f.id, 'First', '/workspace', settings)
  await waiting
  await assert.rejects(f.agent.startTurn(f.id, 'Overlapping', '/workspace', settings), /已有任务/)
  await f.agent.steer(f.id, turn, 'Then inspect logs')
  release()
  assert.equal((await completed).status, 'completed')
  assert.equal(f.requests.length, 2)
  assert.equal(f.requests[1].body.messages.at(-1).content, 'Then inspect logs')
  assert.equal((await f.store.load(f.id)).turns[0].items.some(item => item.content?.[0]?.text === 'Then inspect logs'), true)
  await assert.rejects(f.agent.steer(f.id, turn, 'too late'), /回合已结束/)
})

test('tool limits allow one closing request and token budgets stop additional model requests', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round, { name: 'list_tabs', args: {} }))
  f.agent.on('event', event => { if (event.method === 'item/tool/call') f.agent.respond(event.id, { success: true, contentItems: [{ text: '[]' }] }) })
  f.profile.maxIterations = 1
  let completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Loop', '/workspace', settings)
  assert.match((await completed).error.message, /循环上限/)
  assert.equal(f.requests.length, 2)
  assert.equal(f.requests[1].body.tools, undefined)
  f.profile.maxIterations = 5
  await f.agent.setGoal(f.id, 'Budget', 10)
  completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Budget', '/workspace', settings)
  assert.match((await completed).error.message, /预算/)
  assert.equal(f.requests.length, 3)
  assert.equal((await f.agent.getGoal(f.id)).status, 'budgetLimited')
})

test('tool-round normalization preserves zero, explicit limits and a bounded numeric range', () => {
  for (const [configured, expected] of [[undefined, 0], [0, 0], ['0', 0], [20, 0], [2.8, 2], [-1, 0], [200, 100], [Infinity, 0], ['bad', 0]]) {
    assert.equal(normalizeApiProfile({ provider: 'deepseek', maxIterations: configured }).maxIterations, expected)
  }
})

test('legacy default limits migrate to unlimited while explicit limits survive settings saves', async () => {
  let saves = 0
  const legacy = { id: 'legacy', provider: 'deepseek', maxIterations: 20 }
  const custom = { id: 'custom', provider: 'glm', maxIterations: 7 }
  const explicit = { id: 'explicit', provider: 'claude', maxIterations: 20, toolRoundLimitConfigured: true }
  const config = { store: { codexAgent: { apiProfiles: [legacy, custom, explicit] } }, save: async () => { saves++ } }
  const component = new CodexSettingsComponent(config, {}, zone)
  assert.equal(legacy.maxIterations, 0)
  assert.equal(custom.maxIterations, 7)
  assert.equal(explicit.maxIterations, 20)
  assert.equal(saves, 1)
  component.setToolRoundLimit(legacy, 20)
  assert.equal(normalizeApiProfile(legacy).maxIterations, 20)
  assert.equal(normalizeApiProfile({ provider: 'glm', maxIterations: 20 }).maxIterations, 0)
  assert.equal(saves, 1, 'explicit tool limits remain in the draft until Save')
})

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  test(`${provider}: default goals continue past 20 tools and a text response without asking the user`, async t => {
    const f = await fixture(t, provider, (req, res, round) => reply(provider, res, round,
      round <= 24 || round === 26 ? { name: 'read_tab', args: { tabId: 'one', waitMs: 0 } }
        : round === 27 ? { name: 'agent_goal_update', args: { status: 'complete', evidence: 'All terminal results verified' } } : null))
    // Exercise the old saved default, not a newly-created profile already set to zero.
    f.profile.maxIterations = 20
    await f.agent.setGoal(f.id, 'Long task', 0)
    let calls = 0, started = 0, finished = 0
    f.agent.on('event', event => {
      if (event.method === 'turn/started') started++
      if (event.method === 'turn/completed') finished++
      if (event.id) {
        assert.equal(event.method, 'item/tool/call', 'continuation must not ask for approval')
        calls++
        f.agent.respond(event.id, { success: true, contentItems: [{ text: `progress ${calls}` }] })
      }
    })
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Long task', '/workspace', settings)
    assert.equal((await completed).status, 'completed')
    assert.equal(f.requests.length, 28)
    assert.equal(calls, 25)
    assert.equal(started, 1)
    assert.equal(finished, 1)
    const body = f.requests[25].body
    assert.match(JSON.stringify(body.input || body.messages), /current goal is still active/)
    const saved = await f.store.load(f.id)
    assert.equal(saved.goal.status, 'complete')
    assert.equal(saved.turns.length, 1)
    assert.equal(saved.totalTokens, 420)
  })

  for (const status of ['blocked', 'paused']) {
    test(`${provider}: a goal explicitly ${status} does not automatically resume`, async t => {
      const f = await fixture(t, provider, (req, res, round) => reply(provider, res, round,
        round === 1 ? { name: 'agent_goal_update', args: { status, evidence: status === 'paused' ? 'User requested a pause' : 'Missing required deployment credentials' } } : null))
      f.profile.maxIterations = 0
      await f.agent.setGoal(f.id, 'Task', 0)
      const completed = turnFinished(f.agent)
      await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
      assert.equal((await completed).status, 'completed')
      assert.equal(f.requests.length, 2)
      assert.equal((await f.agent.getGoal(f.id)).status, status)
    })
  }
}

test('text-only goal stalls are detected without declaring success or imposing a fixed turn limit', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round, null))
  f.profile.maxIterations = 0
  await f.agent.setGoal(f.id, 'Unfinished task', 0)
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
  const result = await completed
  assert.match(result.error.message, /重复工具循环/)
  assert.equal(result.terminationReason, 'unfinished')
  assert.equal(f.requests.length, 4)
  assert.equal((await f.agent.getGoal(f.id)).status, 'blocked')
})

test('goal continuation respects budgets after a text response and can be interrupted while streaming', async t => {
  let streaming
  const began = new Promise(resolve => { streaming = resolve })
  const f = await fixture(t, 'deepseek', (req, res, round) => {
    if (round <= 2) { reply('deepseek', res, round, null); return }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"continuing"}}]}\n\n')
    streaming()
  })
  f.profile.maxIterations = 0
  await f.agent.setGoal(f.id, 'Budgeted task', 10)
  let completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
  assert.match((await completed).error.message, /预算/)
  assert.equal(f.requests.length, 1)
  await f.agent.setGoal(f.id, 'Interruptible task', 0)
  completed = turnFinished(f.agent)
  const id = await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
  await began
  await f.agent.interrupt(f.id, id)
  assert.equal((await completed).status, 'interrupted')
  assert.equal(f.requests.length, 3)
  assert.equal((await f.agent.getGoal(f.id)).status, 'active')
})

test('queued text responses do not consume the tool-round allowance', async t => {
  let began, release
  const waiting = new Promise(resolve => { began = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const f = await fixture(t, 'deepseek', async (req, res, round) => {
    if (round === 1) { began(); await gate }
    reply('deepseek', res, round, round === 2 ? { name: 'list_tabs', args: {} } : null)
  })
  f.profile.maxIterations = 1
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') f.agent.respond(event.id, { success: true, contentItems: [{ text: '[]' }] })
  })
  const completed = turnFinished(f.agent)
  const turn = await f.agent.startTurn(f.id, 'First', '/workspace', settings)
  await waiting
  await f.agent.steer(f.id, turn, 'Inspect terminal too')
  release()
  assert.equal((await completed).status, 'completed')
  assert.equal(f.requests.length, 3)
  assert.ok(f.requests[1].body.tools.length)
  assert.equal(f.requests[2].body.tools, undefined)
})

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  test(`${provider}: no fixed limit continues past the former default and keeps tool results paired`, async t => {
    const f = await fixture(t, provider, (req, res, round) => reply(provider, res, round,
      round <= 21 ? { name: 'read_tab', args: { tabId: 'tab-1', waitMs: 0 } } : null))
    f.profile.maxIterations = 0
    let calls = 0
    f.agent.on('event', event => {
      if (event.method === 'item/tool/call') {
        calls++
        f.agent.respond(event.id, { success: true, contentItems: [{ text: `progress ${calls}` }] })
      }
    })
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Watch progress', '/workspace', settings)
    assert.equal((await completed).status, 'completed')
    assert.equal(calls, 21)
    assert.equal(f.requests.length, 22)
    const saved = await f.store.load(f.id)
    const outputs = provider === 'openai' ? saved.messages.filter(message => message.type === 'function_call_output')
      : provider === 'claude' ? saved.messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'tool_result') : [])
        : saved.messages.filter(message => message.role === 'tool')
    assert.equal(outputs.length, 21)
  })

  test(`${provider}: the last permitted goal tool can finish and receive a final response`, async t => {
    const f = await fixture(t, provider, (req, res, round) => reply(provider, res, round,
      round === 1 ? { name: 'agent_goal_update', args: { status: 'complete', evidence: 'Output and tests verified' } } : null))
    f.profile.maxIterations = 1
    await f.agent.setGoal(f.id, 'Task', 0)
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
    assert.equal((await completed).status, 'completed')
    assert.equal(f.requests.length, 2)
    assert.equal(f.requests[1].body.tools, undefined)
    const saved = await f.store.load(f.id)
    assert.equal(saved.goal.status, 'complete')
    assert.equal(saved.turns[0].items.at(-1).text, '完成')
  })

  test(`${provider}: the last terminal result can be verified and the goal completed while closing`, async t => {
    const f = await fixture(t, provider, (req, res, round) => {
      if (round === 2) assert.deepEqual(req.body.tools.map(tool => tool.name || tool.function?.name), ['agent_goal_update'])
      if (round === 3) assert.equal(req.body.tools, undefined)
      reply(provider, res, round, round === 1 ? { name: 'read_tab', args: { tabId: 'one', waitMs: 0 } }
        : round === 2 ? { name: 'agent_goal_update', args: { status: 'complete', evidence: 'Last terminal result confirms all tests passed' } } : null)
    })
    f.profile.maxIterations = 1
    await f.agent.setGoal(f.id, 'Verify tests', 0)
    let calls = 0
    f.agent.on('event', event => {
      if (event.method === 'item/tool/call') {
        calls++
        f.agent.respond(event.id, { success: true, contentItems: [{ text: 'all tests passed' }] })
      }
    })
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
    assert.equal((await completed).status, 'completed')
    assert.equal(calls, 1)
    assert.equal(f.requests.length, 3)
    assert.equal((await f.store.load(f.id)).goal.status, 'complete')
  })

  test(`${provider}: the closing response cannot dispatch more tools or falsely complete an active goal`, async t => {
    const f = await fixture(t, provider, (req, res, round) => reply(provider, res, round,
      round === 1 ? { name: 'list_tabs', args: {} } : { name: 'send_input', args: { tabId: 'one', text: 'dangerous', submit: true } }))
    f.profile.maxIterations = 1
    await f.agent.setGoal(f.id, 'Unfinished', 0)
    const calls = []
    f.agent.on('event', event => {
      if (event.id) {
        calls.push(event.params.tool)
        f.agent.respond(event.id, { success: true, contentItems: [{ text: '[]' }] })
      }
    })
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
    const turn = await completed
    assert.equal(turn.status, 'failed')
    assert.match(turn.error.message, /循环上限/)
    assert.deepEqual(calls, ['list_tabs'])
    assert.equal(f.requests.length, 2)
    const saved = await f.store.load(f.id)
    assert.equal(saved.goal.status, 'active')
    assert.equal(JSON.stringify(saved.messages).includes('dangerous'), false)
  })
}

test('a closing summary preserves the last result without marking an unfinished goal complete', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round,
    round === 1 ? { name: 'list_tabs', args: {} } : null))
  f.profile.maxIterations = 1
  await f.agent.setGoal(f.id, 'Unfinished', 0)
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') f.agent.respond(event.id, { success: true, contentItems: [{ text: 'last observed result' }] })
  })
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
  const result = await completed
  assert.equal(result.status, 'failed')
  assert.equal(result.terminationReason, 'execution_limit')
  assert.equal(f.requests[1].body.messages.at(-1).content, 'last observed result')
  const saved = await f.store.load(f.id)
  assert.equal(saved.goal.status, 'active')
  assert.equal(saved.turns.at(-1).terminationReason, 'execution_limit')
  assert.equal(saved.messages.some(message => message.role === 'assistant' && message.content === '完成'), true)
})

test('closing permits only one goal update even if the model keeps calling it', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round,
    round === 1 ? { name: 'list_tabs', args: {} } : { name: 'agent_goal_update', args: { status: 'active', evidence: 'More work remains' } }))
  f.profile.maxIterations = 1
  await f.agent.setGoal(f.id, 'Unfinished', 0)
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') f.agent.respond(event.id, { success: true, contentItems: [{ text: '[]' }] })
  })
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
  assert.match((await completed).error.message, /循环上限/)
  assert.equal(f.requests.length, 3)
  assert.equal(f.requests[2].body.tools, undefined)
  assert.equal((await f.store.load(f.id)).goal.status, 'active')
})

test('unlimited mode still stops at token budgets before executing another round', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round, { name: 'list_tabs', args: {} }))
  f.profile.maxIterations = 0
  await f.agent.setGoal(f.id, 'Budget', 10)
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') f.agent.respond(event.id, { success: true, contentItems: [{ text: '[]' }] })
  })
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
  assert.match((await completed).error.message, /预算/)
  assert.equal(f.requests.length, 1)
  assert.equal((await f.agent.getGoal(f.id)).status, 'budgetLimited')
})

test('read history uses the resolved pane when the same tab position changes hands', () => {
  const guard = new ApiToolLoopGuard()
  for (const id of ['pane-a', 'pane-b']) {
    guard.record({ id, name: 'read_tab', arguments: '{"tabId":"tab2"}' }, { id, result: JSON.stringify({ tabId: id, text: id }) })
  }
  assert.deepEqual(guard.state.reads, { 'pane-a': 'pane-a', 'pane-b': 'pane-b' })
})

test('loop evidence includes non-adjacent A/B/C cycles and survives a saved-state round trip', () => {
  let guard = new ApiToolLoopGuard()
  let evidence
  for (let index = 0; index < 9; index++) {
    if (index === 6) guard = new ApiToolLoopGuard(JSON.parse(JSON.stringify(guard.state)))
    const plan = ['A', 'B', 'C'][index % 3]
    evidence = guard.record({ id: `call-${index}`, name: 'send_input', arguments: JSON.stringify({ text: plan, tabId: 'one', purpose: `explanation ${index}` }) },
      { id: `call-${index}`, result: JSON.stringify(index % 2 ? { error: plan, sent: false } : { sent: false, error: plan }) })
    if (index < 8) assert.equal(evidence, undefined)
  }
  assert.equal(evidence.period, 3)
  assert.equal(evidence.repeats, 3)
  assert.equal(evidence.actions.length, 3)
  assert.ok(guard.before({ id: 'next', name: 'send_input', arguments: '{"tabId":"one","text":"A"}' }))
  assert.equal(guard.before({ id: 'different', name: 'send_input', arguments: '{"tabId":"one","text":"D"}' }), undefined)
  assert.equal(guard.before({ id: 'inspect', name: 'read_tab', arguments: '{"tabId":"one"}' }), undefined)
})

test('repeating failures remain detectable while terminal scrollback grows', () => {
  const guard = new ApiToolLoopGuard()
  let text = '', evidence
  for (let index = 0; index < 9; index++) {
    const plan = ['A', 'B', 'C'][index % 3]
    assert.equal(guard.record({ id: `send-${index}`, name: 'send_input', arguments: JSON.stringify({ tabId: 'one', text: plan, submit: true }) },
      { id: `send-${index}`, result: '{"sent":true}' }), undefined)
    text += `${plan} failed\n`
    evidence = guard.record({ id: `read-${index}`, name: 'read_tab', arguments: JSON.stringify({ tabId: 'one', waitMs: index * 1000 }) },
      { id: `read-${index}`, result: JSON.stringify({ text, runningProcesses: [], controlledByAI: false }) })
    if (index < 8) assert.equal(evidence, undefined)
  }
  assert.equal(evidence.period, 6)
})

test('live or unknown terminal waits and changing results are not loop evidence', () => {
  for (const runningProcesses of [null, ['build']]) {
    const guard = new ApiToolLoopGuard()
    for (let index = 0; index < 12; index++) {
      assert.equal(guard.record({ id: `read-${index}`, name: 'read_tab', arguments: '{"tabId":"one"}' },
        { id: `read-${index}`, result: JSON.stringify({ text: 'still compiling', runningProcesses }) }), undefined)
    }
  }
  const guard = new ApiToolLoopGuard()
  for (let index = 0; index < 12; index++) {
    assert.equal(guard.record({ id: `call-${index}`, name: 'read_tab', arguments: '{"tabId":"one"}' },
      { id: `call-${index}`, result: JSON.stringify({ text: `progress ${index}`, runningProcesses: [] }) }), undefined)
  }
  const acknowledgements = new ApiToolLoopGuard()
  for (let index = 0; index < 12; index++) {
    assert.equal(acknowledgements.record({ id: `call-${index}`, name: 'send_input', arguments: '{"tabId":"one","text":"yes","mode":"stdin","submit":true}' },
      { id: `call-${index}`, result: '{"sent":true}' }), undefined)
  }
})

test('longer cycles are detected within the bounded observation window', () => {
  const guard = new ApiToolLoopGuard()
  let evidence
  for (let index = 0; index < 60; index++) {
    evidence = guard.record({ id: `call-${index}`, name: 'send_input', arguments: JSON.stringify({ tabId: 'one', text: `step ${index % 20}` }) },
      { id: `call-${index}`, result: 'failed', error: true })
    if (index < 59) assert.equal(evidence, undefined)
  }
  assert.equal(evidence.period, 20)
  assert.equal(guard.state.observations.length, 60)
})

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  test(`${provider}: repeated A/B/C outcomes stop tools and block the goal even without a fixed limit`, { timeout: 5000 }, async t => {
    const f = await fixture(t, provider, (req, res, round) => {
      reply(provider, res, round, round <= 9 ? { name: 'send_input', args: { tabId: 'one', text: ['A', 'B', 'C'][(round - 1) % 3], submit: true } } : null)
    })
    f.profile.maxIterations = 0
    await f.agent.setGoal(f.id, 'Task with three failed approaches', 0)
    const calls = []
    f.agent.on('event', event => {
      if (event.method === 'item/tool/call') {
        calls.push(event.params.arguments.text)
        f.agent.respond(event.id, { success: false, contentItems: [{ text: 'approach failed' }] })
      }
    })
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Task', '/workspace', { ...settings, approvalPolicy: 'never' })
    const turn = await completed
    assert.equal(turn.status, 'failed')
    assert.match(turn.error.message, /重复工具循环/)
    assert.match(turn.error.message, /3 步/)
    assert.equal(calls.length, 9)
    assert.equal(f.requests.length, 10)
    assert.equal(f.requests.at(-1).body.tools, undefined)
    const saved = await f.store.load(f.id)
    assert.equal(saved.goal.status, 'blocked')
    assert.equal(saved.toolLoopState.observations.length, 9)
    await f.agent.setGoal(f.id, 'A different task', 0)
    assert.equal((await f.store.load(f.id)).toolLoopState, undefined)
  })
}

test('a detected loop blocks the rest of the same tool batch while preserving every result pairing', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => {
    if (round > 1) { reply('deepseek', res, round, null); return }
    sse(res, [{ choices: [{ delta: { tool_calls: Array.from({ length: 10 }, (_, index) => ({
      index, id: `batch-${index}`, function: { name: 'send_input', arguments: JSON.stringify({ tabId: 'one', text: ['A', 'B', 'C'][index % 3], submit: true }) },
    })) } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }])
  })
  f.profile.maxIterations = 0
  let dispatched = 0
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') {
      dispatched++
      f.agent.respond(event.id, { success: false, contentItems: [{ text: 'failed' }] })
    }
  })
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Task', '/workspace', { ...settings, approvalPolicy: 'never' })
  assert.match((await completed).error.message, /重复工具循环/)
  assert.equal(dispatched, 9)
  const results = f.requests[1].body.messages.filter(message => message.role === 'tool')
  assert.equal(results.length, 10)
  assert.deepEqual(results.map(result => result.tool_call_id), Array.from({ length: 10 }, (_, index) => `batch-${index}`))
  assert.match(results.at(-1).content, /重复工具循环/)
})

test('restoring a stopped loop prevents replaying the same command before another terminal dispatch', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round,
    round <= 9 || round === 11 ? { name: 'send_input', args: { tabId: 'one', text: round === 11 ? 'A' : ['A', 'B', 'C'][(round - 1) % 3], submit: true } } : null))
  f.profile.maxIterations = 0
  await f.agent.setGoal(f.id, 'Task', 0)
  let dispatched = 0
  f.agent.on('event', event => {
    if (event.method === 'item/tool/call') {
      dispatched++
      f.agent.respond(event.id, { success: false, contentItems: [{ text: 'failed' }] })
    }
  })
  let completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Task', '/workspace', { ...settings, approvalPolicy: 'never' })
  assert.match((await completed).error.message, /重复工具循环/)
  assert.equal(dispatched, 9)
  const restored = new ApiAgent(f.profile, f.store, async () => 'fixture-secret')
  t.after(() => restored.close())
  await restored.resumeThread(f.id, '/workspace', settings)
  restored.on('event', event => {
    if (event.method === 'item/tool/call') {
      dispatched++
      restored.respond(event.id, { success: false, contentItems: [{ text: 'failed' }] })
    }
  })
  completed = turnFinished(restored)
  await restored.startTurn(f.id, 'Continue', '/workspace', { ...settings, approvalPolicy: 'never' })
  assert.match((await completed).error.message, /重复工具循环/)
  assert.equal(dispatched, 9)
})

for (const apiFormat of ['chat-completions', 'responses']) {
  test(`custom ${apiFormat} reads the routed model output once per turn and accounts for input`, async t => {
    let ceiling = 8192
    const f = await fixture(t, 'custom', (req, res, round) => {
      if (req.method === 'GET') return res.end(JSON.stringify({ data: [
        { id: 'test-model', max_output_tokens: 2048 }, { id: 'selected', limit: { context: 98304, output: ceiling } },
      ] }))
      reply(apiFormat === 'responses' ? 'openai' : 'custom', res, round)
    }, { autoOutputTokens: true, apiFormat, contextWindow: 0 })
    for (const max of [8192, 98296]) {
      ceiling = max
      const done = turnFinished(f.agent)
      await f.agent.startTurn(f.id, 'Hello', '/workspace', { ...settings, routedModel: { model: 'selected' } })
      assert.equal((await done).status, 'completed')
      const body = f.requests.at(-1).body
      assert.equal(body.model, 'selected')
      const tokens = apiFormat === 'responses' ? body.max_output_tokens : body.max_tokens
      if (max === 8192) assert.equal(tokens, max)
      else assert.ok(tokens > 8192 && tokens < max)
    }
    assert.deepEqual(f.requests.map(r => r.method), ['GET', 'POST', 'GET', 'POST'])
    assert.equal(f.profile.maxOutputTokens, 4096)
  })
}

test('direct output limit refresh applies to the same connection only and stays fixed during tools', async t => {
  let saved
  const f = await fixture(t, 'custom', (_req, res, n) => {
    if (n === 1) saved.maxOutputTokens = 16384
    reply('custom', res, n, n === 1 ? { name: 'agent_goal_update', args: { status: 'complete', evidence: 'done' } } : undefined)
  }, { maxOutputTokens: 1024, contextWindow: 98304 })
  saved = { ...f.profile, maxOutputTokens: 8192 }
  await f.agent.setGoal(f.id, 'Verify', 0)
  for (const baseUrl of [f.profile.baseUrl, f.profile.baseUrl, 'https://changed.invalid/v1']) {
    saved.baseUrl = baseUrl
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Hello', '/workspace', { ...settings, apiProfiles: [saved] })
    assert.equal((await done).status, 'completed')
  }
  assert.deepEqual(f.requests.map(r => r.body.max_tokens), [8192, 8192, 16384, 1024])
})

test('large custom limits account for input without forcing a one-token reply on an oversized estimate', async t => {
  const f = await fixture(t, 'custom', (_req, res, n) => reply('custom', res, n), { contextWindow: 98304, maxOutputTokens: 88265 })
  const adapter = new ApiProviderAdapter(f.profile, '')
  for (const size of [92000, 300000]) {
    await adapter.generate([adapter.user('x'.repeat(size))], 'Answer', [], new AbortController().signal, () => {})
    const limit = f.requests.at(-1).body.max_tokens
    assert.ok(limit > 1024 && limit < f.profile.maxOutputTokens)
  }
})

test('custom automatic output falls back on missing or unavailable model data and honors cancellation', async t => {
  const f = await fixture(t, 'custom', (_req, res, n) => {
    if (n === 1) res.end(JSON.stringify({ data: [{ id: 'other', max_output_tokens: 9999 }, { id: 'test-model', max_model_len: 16000 }] }))
    else if (n === 2) { res.writeHead(404); res.end() }
    else res.end(JSON.stringify({ data: [{ id: 'test-model', meta: { llamaswap: { max_output_tokens: 12000 } } }] }))
  }, { autoOutputTokens: true })
  const controller = new AbortController()
  const resolve = profile => resolveModelOutput(profile, async () => '', controller.signal)
  const contextOnly = await resolve(f.profile)
  assert.equal(contextOnly.contextWindow, 16000)
  assert.equal(contextOnly.maxOutputTokens, 4096)
  assert.equal((await resolve(f.profile)).maxOutputTokens, 4096)
  assert.equal((await resolve(f.profile)).maxOutputTokens, 12000)
  for (const autoOutputTokens of [false, undefined]) {
    assert.equal((await resolve({ ...f.profile, autoOutputTokens, maxOutputTokens: 1024 })).maxOutputTokens, 1024)
  }
  controller.abort()
  await assert.rejects(resolve(f.profile), /取消/)
  assert.equal(f.requests.length, 3)
})

for (const mode of ['reply', 'length', 'empty', 'extra call']) {
  test(`custom direct: goal receipt closes tools and preserves the final ${mode}`, async t => {
    const f = await fixture(t, 'custom', (req, res, round) => {
      if (round === 1) return sse(res, [{ choices: [{ delta: { content: 'Progress', tool_calls: [
        { index: 0, id: 'end', function: { name: 'agent_goal_update', arguments: JSON.stringify({ status: 'complete', evidence: 'Verified' }) } },
        { index: 1, id: 'late', function: { name: 'list_tabs', arguments: '{}' } },
      ] }, finish_reason: 'tool_calls' }] }])
      if (mode === 'extra call' && round === 2) return reply('custom', res, round, { name: 'list_tabs', args: {} })
      return sse(res, [{ choices: [{ delta: { content: mode === 'empty' ? '' : 'Report' }, finish_reason: mode === 'length' ? 'length' : 'stop' }] }])
    }, { maxIterations: 0 })
    const requests = []
    f.agent.on('event', e => {
      if (e.id) { requests.push(e.method); f.agent.respond(e.id, { success: true }) }
    })
    await f.agent.setGoal(f.id, 'Inspect', 0)
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Inspect', '/workspace', settings)
    const turn = await done
    assert.deepEqual(requests, [])
    assert.equal(f.requests.length, 2)
    const report = f.requests[1].body
    assert.equal(report.tools, undefined)
    assert.deepEqual(report.messages.slice(-2).map(m => m.tool_call_id), ['end', 'late'])
    assert.match(report.messages.at(-1).content, /not executed/)
    const saved = await f.store.load(f.id)
    const items = saved.turns[0].items
    assert.equal(items[1].text, 'Progress')
    assert.equal(items[1].phase, undefined)
    assert.equal(turn.status, mode === 'reply' ? 'completed' : 'failed')
    if (mode === 'reply' || mode === 'length') {
      assert.equal(items.at(-1).text, 'Report')
      assert.equal(items.at(-1).phase, mode === 'reply' ? 'final_answer' : 'truncated')
    } else {
      assert.equal(turn.terminationReason, 'unfinished')
      assert.match(turn.error.message, /final reply/)
    }
  })
}

test('goal completion is explicit and persisted', async t => {
  const f = await fixture(t, 'openai', (req, res, round) => reply('openai', res, round,
    round === 1 ? { name: 'agent_goal_update', args: { status: 'complete', evidence: 'Tests passed and output checked' } } : null))
  await f.agent.setGoal(f.id, 'Task', 0)
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Task', '/workspace', settings)
  assert.equal((await completed).status, 'completed')
  assert.equal((await f.store.load(f.id)).goal.status, 'complete')
})

test('recovery interrupts unfinished turns; changed endpoints carry portable context into a new session', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round, null))
  const session = await f.store.load(f.id)
  session.turns.push({ id: 'old-turn', status: 'inProgress', items: [{ type: 'commandExecution', command: 'send_input pwd', aggregatedOutput: 'unknown' }] })
  await f.store.save(session)
  await f.agent.resumeThread(f.id, '/workspace', settings)
  const recovered = await f.store.load(f.id)
  assert.equal(recovered.turns[0].status, 'interrupted')
  assert.match(recovered.messages.at(-1).content, /禁止自动重放/)
  assert.equal(f.requests.length, 0)
  const changed = new ApiAgent({ ...f.profile, baseUrl: f.profile.baseUrl + '/other' }, f.store, async () => 'key')
  const migratedId = await changed.openThread('/workspace', settings, f.id)
  assert.notEqual(migratedId, f.id)
  const migrated = await f.store.load(migratedId)
  assert.deepEqual(migrated.turns, recovered.turns.map(turn => ({ ...turn, sourceThreadId: f.id })))
  assert.match(migrated.messages.at(-1).content, /禁止自动重放/)
  await assert.rejects(changed.resumeThread(f.id, '/workspace', settings), /其他连接/)
  changed.close()
})

test('corrupted history is reported rather than overwritten', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round, null))
  const file = path.join(f.root, f.id + '.json')
  await fs.promises.writeFile(file, '{invalid json')
  await assert.rejects(f.agent.openThread('/workspace', settings, f.id), SyntaxError)
  assert.equal(await fs.promises.readFile(file, 'utf8'), '{invalid json')
  await assert.rejects(f.store.load('../outside'), /无效/)
})

for (const [name, events] of [
  ['truncated stream', [{ choices: [{ delta: { content: 'partial' } }] }]],
  ['output limit', [{ choices: [{ delta: {}, finish_reason: 'length' }] }]],
  ['provider error', [{ error: { message: 'fixture-secret private request' } }]],
]) {
  test(`${name} ends as failed with no implicit retry`, async t => {
    const f = await fixture(t, 'deepseek', (req, res) => sse(res, events))
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Test', '/workspace', settings)
    const turn = await completed
    assert.equal(turn.status, 'failed')
    assert.equal(turn.error.message.includes('fixture-secret'), false)
    assert.equal(f.requests.length, 1)
  })
}

test('HTTP errors redact bodies and never follow credential-bearing redirects', async t => {
  const f = await fixture(t, 'deepseek', (req, res) => { res.writeHead(302, { location: '/stolen' }); res.end('fixture-secret') })
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Test', '/workspace', settings)
  const turn = await completed
  assert.match(turn.error.message, /HTTP 302/)
  assert.equal(turn.error.message.includes('fixture-secret'), false)
  assert.equal(f.requests.length, 1)
})

test('API credentials use plugin configuration/environment and never access legacy Vault', async () => {
  const vault = new Proxy({}, { get: () => assert.fail('Vault must never be accessed') })
  const secrets = new AgentSecretsService(vault)
  assert.equal(await secrets.read({ keySource: 'direct', apiKey: ' direct-secret ', useVault: true }), 'direct-secret')
  await assert.rejects(secrets.read({ keySource: 'direct', apiKey: ' ' }), /填写 API Key/)
  await assert.rejects(secrets.read({ keySource: 'environment', apiKey: 'unused', apiKeyEnv: 'TABBY_AGENT_TEST_MISSING_KEY' }), /未设置环境变量/)
  await assert.rejects(secrets.read({ useVault: false, apiKeyEnv: 'TABBY_AGENT_TEST_MISSING_KEY' }), /未设置环境变量/)
  await assert.rejects(secrets.read({ id: 'one', useVault: true }), /不再访问 Vault/)
  await assert.rejects(secrets.read({ id: 'one', keySource: 'vault' }), /直接输入 API Key 或环境变量/)

})

for (const source of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  for (const target of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
    test(`context handoff ${source} → ${target} keeps messages, tools, goal and restart history`, async t => {
      const first = await fixture(t, source, (req, res, round) => reply(source, res, round,
        round === 1 ? { name: 'read_tab', args: { tabId: 'one' } } : round === 2 ? { name: 'agent_goal_update', args: { status: 'blocked', evidence: 'Waiting for a provider switch' } } : null))
      first.agent.on('event', event => {
        if (event.method === 'item/tool/call') first.agent.respond(event.id, { success: true, contentItems: [{ text: 'original terminal result' }] })
      })
      await first.agent.setGoal(first.id, 'Keep this task objective', 5000)
      let completed = turnFinished(first.agent)
      await first.agent.startTurn(first.id, 'Remember the original request', '/workspace', settings, 'original forwarded terminal output')
      assert.equal((await completed).status, 'completed')
      const context = await first.agent.exportContext(first.id)
      const second = await fixture(t, target, (req, res, round) => {
        const messages = target === 'openai' ? req.body.input : req.body.messages.filter(message => message.role !== 'system')
        assert.equal(messages.every(message => ['user', 'assistant'].includes(message.role) && typeof message.content === 'string'), true)
        const wire = JSON.stringify(messages)
        for (const text of ['Remember the original request', 'original forwarded terminal output', 'read_tab', 'original terminal result', '完成', 'Continue after switching']) assert.equal(wire.includes(text), true, text)
        for (const privateValue of ['native-thought-', 'opaque-', 'signed-', 'tool_calls', 'encrypted_content', 'fixture-secret']) assert.equal(wire.includes(privateValue), false, privateValue)
        if (target === 'deepseek') assert.equal(messages.filter(message => message.role === 'assistant').every(message => message.reasoning_content === ''), true)
        assert.match(req.body.instructions || req.body.system || req.body.messages[0].content, /Keep this task objective/)
        reply(target, res, round, null)
      })
      // Each fixture has its own store; exercise actual persistence in the target store.
      const transferred = await second.agent.importContext(context, '/workspace', settings)
      assert.notEqual(transferred, first.id)
      assert.deepEqual((await second.store.load(transferred)).turns, (await first.store.load(first.id)).turns.map(turn => ({ ...turn, sourceThreadId: first.id })))
      const restored = new ApiAgent(second.profile, second.store, async () => 'fixture-secret')
      t.after(() => restored.close())
      await restored.resumeThread(transferred, '/workspace', settings)
      assert.deepEqual(await restored.getGoal(transferred), await first.agent.getGoal(first.id))
      completed = turnFinished(restored)
      await restored.startTurn(transferred, 'Continue after switching', '/workspace', settings)
      assert.equal((await completed).status, 'completed')
      assert.equal((await second.store.load(transferred)).totalTokens, 60)
      assert.equal((await first.store.load(first.id)).turns.length, 1, 'source history remains intact')
    })
  }
}

test('changing a model keeps context and goals; an unchanged reconnect retains native messages', async t => {
  const f = await fixture(t, 'claude', (req, res, round) => reply('claude', res, round, round === 1 ? { name: 'agent_goal_update', args: { status: 'blocked', evidence: 'Waiting for a model switch' } } : null))
  await f.agent.setGoal(f.id, 'Finish original task', 100)
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Original question', '/workspace', settings)
  assert.equal((await completed).status, 'completed')
  const original = await f.store.load(f.id)
  const same = new ApiAgent({ ...f.profile, apiKey: 'new-key' }, f.store, async () => 'new-key')
  assert.equal(await same.openThread('/workspace', settings, f.id), f.id)
  assert.deepEqual((await f.store.load(f.id)).messages, original.messages)
  const changed = new ApiAgent({ ...f.profile, model: 'another-model' }, f.store, async () => 'key')
  const id = await changed.openThread('/workspace', settings, f.id)
  const migrated = await f.store.load(id)
  assert.notEqual(id, f.id)
  assert.deepEqual(migrated.turns, original.turns.map(turn => ({ ...turn, sourceThreadId: f.id })))
  assert.deepEqual(migrated.goal, original.goal)
  assert.ok(migrated.messages.some(message => message.role === 'user' && message.content === 'Original question'))
  assert.equal(migrated.messages.at(-1).content, '完成')
  await assert.rejects(changed.importContext(await f.agent.exportContext(f.id), '/elsewhere', settings), /工作目录/)
  same.close(); changed.close()
})

test('directly entered API keys work without Vault and never enter transferred or saved history', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => {
    assert.equal(req.headers.authorization, 'Bearer entered-secret')
    reply('deepseek', res, round, null)
  })
  const secrets = new AgentSecretsService({ isEnabled: () => false, getSecret: () => { throw new Error('Vault must not be read') } })
  f.profile.keySource = 'direct'
  f.profile.apiKey = 'entered-secret'
  f.agent.getKey = () => secrets.read(f.profile)
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Test directly entered key', '/workspace', settings)
  assert.equal((await completed).status, 'completed')
  assert.equal(JSON.stringify(await f.store.load(f.id)).includes('entered-secret'), false)
  assert.equal(JSON.stringify(await f.agent.exportContext(f.id)).includes('entered-secret'), false)
})

test('factory keeps Codex and each API backend independent and uses the Tabby config directory', async () => {
  const profile = { id: 'test', provider: 'glm', baseUrl: '', model: 'glm-test', threads: {} }
  const codex = { marker: 'codex' }
  const factory = new AgentBackendFactory({ store: { codexAgent: { apiProfiles: [profile], defaultProfileId: 'test' } } }, codex,
    { read: async () => 'secret' }, { getConfigPath: () => path.join(os.tmpdir(), 'tabby', 'config.yaml') })
  assert.equal(factory.defaultProfileId, 'test')
  const privateCodex = factory.create('')
  assert.notEqual(privateCodex, codex)
  assert.equal(privateCodex.sessionSpace.engine, 'codex')
  assert.match(privateCodex.sessionSpace.native, /spaces/)
  const first = factory.create('test'), second = factory.create('test')
  assert.notEqual(first, second)
  assert.equal(first.profile.baseUrl, 'https://open.bigmodel.cn/api/paas/v4')
  assert.equal(first.store.root, path.join(os.tmpdir(), 'tabby', 'tabby-agent-sessions'))
  profile.model = 'another-model'
  assert.equal(first.profile.model, 'glm-test')
  assert.notEqual(profileFingerprint(first.profile), profileFingerprint(factory.create('test').profile))
  first.close(); second.close()
})

test('stop does not wait for an unresolved Vault prompt or make an API request', async t => {
  const f = await fixture(t, 'claude', (req, res, round) => reply('claude', res, round, null))
  f.agent.getKey = () => new Promise(() => {})
  const completed = turnFinished(f.agent)
  const turn = await f.agent.startTurn(f.id, 'Test', '/workspace', settings)
  await f.agent.interrupt(f.id, turn)
  assert.equal((await completed).status, 'interrupted')
  assert.equal(f.requests.length, 0)
})

test('missing usage stays unknown and an OpenAI final item still renders without delta events', async t => {
  const f = await fixture(t, 'openai', (req, res) => sse(res, [
    { type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Full final response' }] }] } },
  ], false))
  const events = []
  f.agent.on('event', event => events.push(event))
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Test', '/workspace', settings)
  assert.equal((await completed).status, 'completed')
  assert.equal(events.some(event => event.method === 'thread/tokenUsage/updated'), false)
  assert.equal(events.find(event => event.method === 'item/completed').params.item.text, 'Full final response')
})

test('Claude counts cached input in context usage and rejects a missing message_stop', async t => {
  const f = await fixture(t, 'claude', (req, res, round) => sse(res, [
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 50 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Final' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
    ...(round === 1 ? [{ type: 'message_stop' }] : []),
  ], false))
  let usage
  f.agent.on('event', event => { if (event.method === 'thread/tokenUsage/updated') usage = event.params.tokenUsage })
  let completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Test', '/workspace', settings)
  assert.equal((await completed).status, 'completed')
  assert.equal(usage.last.totalTokens, 160)
  assert.equal(usage.total.totalTokens, 165)
  completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Again', '/workspace', settings)
  assert.equal((await completed).status, 'failed')
})

test('test connection makes a real streaming request, renders progress inline and prevents duplicate requests', { timeout: 5000 }, async t => {
  let releaseThinking, releaseText, sawThinking, sawText
  const thinkingGate = new Promise(resolve => { releaseThinking = resolve })
  const textGate = new Promise(resolve => { releaseText = resolve })
  const thinkingShown = new Promise(resolve => { sawThinking = resolve })
  const textShown = new Promise(resolve => { sawText = resolve })
  t.after(() => { releaseThinking(); releaseText() })
  const f = await fixture(t, 'deepseek', async (req, res) => {
    assert.equal(req.body.stream, true)
    assert.equal(req.body.tools, undefined, 'connection tests must not allow tool execution')
    assert.equal(req.body.reasoning_effort, 'high')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"reasoning_content":"thinking chunk"}}]}\n\n')
    await thinkingGate
    res.write('data: {"choices":[{"delta":{"content":"O"}}]}\n\n')
    await textGate
    res.end('data: {"choices":[{"delta":{"content":"K"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  f.profile.reasoningEffort = 'high'
  let component
  component = new CodexSettingsComponent({ store: { codexAgent: {} } }, { read: async () => 'fixture-secret' }, zone, {
    detectChanges: () => {
      const status = component.connectionTests[f.profile.id]
      if (status?.notice.includes('正在思考')) sawThinking()
      if (status?.notice.includes('流式回复')) sawText()
    },
  })
  let finished = false
  const checked = component.testProfile(f.profile).then(() => { finished = true })
  assert.equal(component.connectionTests[f.profile.id].running, true)
  await thinkingShown
  assert.equal(finished, false, 'thinking progress must be visible before completion')
  await component.testProfile(f.profile)
  assert.equal(f.requests.length, 1)
  releaseThinking()
  await textShown
  assert.equal(finished, false, 'text progress must be visible before completion')
  releaseText()
  await checked
  assert.equal(component.connectionTests[f.profile.id].running, false)
  assert.match(component.connectionTests[f.profile.id].notice, /测试成功.*2 个正文流片段/)
  component.ngOnDestroy()
})

test('test connection reports auth errors locally without exposing response bodies or API keys', async t => {
  const f = await fixture(t, 'deepseek', (req, res) => { res.writeHead(401); res.end('fixture-secret private data') })
  const component = new CodexSettingsComponent({ store: { codexAgent: {} } }, { read: async () => 'fixture-secret' }, zone)
  await component.testProfile(f.profile)
  assert.match(component.connectionTests[f.profile.id].notice, /测试失败.*401.*密钥无效/)
  assert.equal(component.connectionTests[f.profile.id].notice.includes('fixture-secret'), false)
  assert.equal(component.connectionTests[f.profile.id].running, false)
  assert.equal(f.requests.length, 1)
})

test('test connection cancellation unblocks credential prompts and destruction skips view updates', async () => {
  let refreshes = 0
  const component = new CodexSettingsComponent({ store: { codexAgent: {} } }, { read: () => new Promise(() => {}) }, zone, { detectChanges: () => refreshes++ })
  const profile = { id: 'cancel', provider: 'deepseek', model: 'test', baseUrl: 'https://api.deepseek.com' }
  let checked = component.testProfile(profile)
  component.cancelTest(profile)
  await checked
  assert.match(component.connectionTests.cancel.notice, /取消或超时/)
  checked = component.testProfile(profile)
  component.ngOnDestroy()
  const atDestroy = refreshes
  await checked
  assert.equal(refreshes, atDestroy)
  assert.equal(component.testing.size, 0)
})

test('DeepSeek text renders at the first delayed SSE chunk before the request completes', { timeout: 5000 }, async t => {
  let release, showed
  const gate = new Promise(resolve => { release = resolve })
  const visible = new Promise(resolve => { showed = resolve })
  t.after(() => release())
  const f = await fixture(t, 'deepseek', async (req, res) => {
    assert.equal(req.body.stream, true)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"reasoning_content":"private reasoning"}}]}\n\n')
    res.write('data: {"choices":[{"delta":{"content":"first piece"}}]}\n\n')
    await gate
    res.end('data: {"choices":[{"delta":{"content":" last piece"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  let panel
  panel = new CodexPanelComponent({ store: { codexAgent: { threads: {} } } }, f.agent, zone, {}, panelTools, undefined, {
    detectChanges: () => { if (panel.entries.some(entry => entry.text === 'first piece')) showed() },
  })
  panel.threadId = f.id
  panel.loading = false
  f.agent.on('event', panel.onEvent)
  t.after(() => panel.ngOnDestroy())
  let done = false
  const completed = turnFinished(f.agent).then(result => { done = true; return result })
  await f.agent.startTurn(f.id, 'Stream output', '/workspace', settings)
  await visible
  assert.equal(done, false)
  assert.equal(panel.entries.find(entry => entry.kind === 'thinking').text, 'private reasoning')
  assert.equal(panel.entries.find(entry => entry.kind === 'thinking').expanded, undefined)
  assert.equal(panel.entries.find(entry => entry.kind === 'thinking').running, false)
  assert.equal(panel.status, '正在接收回复…')
  release()
  assert.equal((await completed).status, 'completed')
  assert.equal(panel.entries.find(entry => entry.kind === 'agent').text, 'first piece last piece')
})

test('Codex activity streams before completion and preserves expanded entries through final events', async () => {
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, {}, zone, {}, panelTools)
  panel.threadId = 'codex-thread'
  panel.turnId = 'turn-1'
  const emit = (method, params) => panel.onEvent({ method, params: { threadId: panel.threadId, turnId: panel.turnId, ...params } })
  emit('item/started', { item: { id: 'reason', type: 'reasoning', summary: [], content: [] } })
  assert.equal(panel.entries.length, 0, 'reasoning without readable text does not create an empty card')
  assert.equal(panel.status, '模型正在思考…')
  emit('item/reasoning/summaryTextDelta', { itemId: 'reason', summaryIndex: 0, delta: 'Inspect the terminal first.' })
  const thinking = panel.entries[0]
  assert.equal(thinking.kind, 'thinking')
  assert.equal(thinking.running, true)
  assert.equal(thinking.expanded, undefined)
  thinking.expanded = true
  emit('item/completed', { item: { id: 'reason', type: 'reasoning', summary: [], content: [], encrypted_content: 'never-display-this' } })
  assert.equal(thinking.text, 'Inspect the terminal first.')
  assert.equal(thinking.expanded, true)
  assert.equal(thinking.running, false)
  const tool = { id: 'read', type: 'dynamicToolCall', tool: 'read_tab', arguments: { tabId: 'tab-1' } }
  emit('item/started', { item: tool })
  const reading = panel.entries[1]
  assert.equal(reading.title, 'read_tab')
  assert.equal(reading.running, true)
  reading.expanded = true
  emit('item/completed', { item: { ...tool, contentItems: [{ type: 'inputText', text: 'command finished' }] } })
  assert.equal(panel.entries[1], reading)
  assert.match(reading.text, /command finished/)
  assert.equal(reading.running, false)
  assert.equal(reading.expanded, true)
  emit('item/reasoning/textDelta', { itemId: 'bounded', delta: 'a'.repeat(64000) })
  assert.ok(panel.entries[2].text.length < 33000)
  emit('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } })
  assert.ok(panel.entries.every(entry => !entry.running))
  assert.equal(panel.entries.some(entry => entry.text.includes('never-display-this')), false)
})

test('empty or encrypted-only reasoning stays hidden during streaming, completion and history restore', async () => {
  const items = [
    { id: 'empty', type: 'reasoning', summary: [], content: [] },
    { id: 'encrypted', type: 'reasoning', summary: [], encrypted_content: 'opaque-never-render' },
    { id: 'whitespace', type: 'reasoning', summary: ['  \n'], content: [] },
    { id: 'readable', type: 'reasoning', summary: ['Check the terminal.'], content: [] },
  ]
  const backend = { client: { request: async method => method === 'thread/read'
    ? { thread: { id: 'thread', status: { type: 'idle' }, turns: [{ id: 'turn', status: 'completed', items }] } }
    : { data: [{ id: 'turn', status: 'completed', items }], nextCursor: null } } }
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, backend, zone, {}, panelTools)
  panel.threadId = 'thread'
  for (const item of items.slice(0, 3)) {
    for (const method of ['item/started', 'item/completed']) panel.onEvent({ method, params: { threadId: 'thread', item } })
  }
  panel.onEvent({ method: 'item/reasoning/summaryTextDelta', params: { threadId: 'thread', itemId: 'empty', delta: '' } })
  panel.onEvent({ method: 'item/reasoning/textDelta', params: { threadId: 'thread', itemId: 'empty', delta: ' \n' } })
  assert.deepEqual(panel.entries, [])
  await panel.loadHistory()
  assert.deepEqual(panel.entries.map(entry => entry.text), ['Check the terminal.'])
})

test('OpenAI reasoning summaries are requested only for known or explicitly configured reasoning models', async t => {
  const f = await fixture(t, 'openai', (_req, res, round) => reply('openai', res, round, null))
  for (const [model, effort, provider, summary] of [
    ['gpt-5', '', 'openai', 'auto'],
    ['test-model', 'high', 'openai', 'auto'],
    ['gpt-5', 'none', 'openai', undefined],
    ['gpt-4.1', '', 'openai', undefined],
    ['test-model', 'high', 'custom', undefined],
  ]) {
    const adapter = new ApiProviderAdapter({ ...f.profile, model, provider, reasoningEffort: effort, apiFormat: 'responses' }, 'fixture-secret')
    await adapter.generate([], 'Test', [], new AbortController().signal, () => {})
    assert.equal(f.requests.at(-1).body.reasoning?.summary, summary)
    assert.equal(f.requests.at(-1).body.reasoning?.effort, effort || undefined)
  }
})

test('API tool start is visible while the terminal result is still pending', { timeout: 5000 }, async t => {
  const f = await fixture(t, 'deepseek', (_req, res, round) => reply('deepseek', res, round,
    round === 1 ? { name: 'read_tab', args: { tabId: 'tab-1' } } : null))
  let answer, started
  const gate = new Promise(resolve => { answer = resolve })
  const waiting = new Promise(resolve => { started = resolve })
  t.after(() => answer())
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, f.agent, zone, {}, {
    ...panelTools, call: async () => { started(); await gate; return { text: 'verified output' } },
  })
  panel.threadId = f.id
  f.agent.on('event', panel.onEvent)
  const completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Read the terminal', '/workspace', settings)
  await waiting
  const entry = panel.entries.find(entry => entry.kind === 'tool')
  assert.match(entry.title, /read_tab/)
  assert.equal(entry.running, true)
  assert.equal(entry.expanded, undefined)
  entry.expanded = true
  answer()
  assert.equal((await completed).status, 'completed')
  assert.equal(entry.running, false)
  assert.match(entry.text, /verified output/)
  assert.equal(entry.expanded, true)
  await panel.loadHistory()
  assert.equal(panel.entries.find(entry => entry.kind === 'tool').expanded, undefined, 'restored activity defaults to collapsed')
})

test('DeepSeek Thinking switch and effort are sent on the next turn without reconnecting or losing messages', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => {
    if (req.method === 'GET') { res.end(JSON.stringify({ data: [{ id: 'test-model' }] })); return }
    assert.equal(req.body.thinking.type, round === 1 ? 'enabled' : 'disabled')
    assert.equal(req.body.reasoning_effort, round === 1 ? 'max' : undefined)
    reply('deepseek', res, round, null)
  })
  const configured = { ...f.profile }
  const panel = new CodexPanelComponent({ store: { codexAgent: { threads: {}, apiProfiles: [configured] } }, save: async () => {} }, f.agent, zone, {}, panelTools)
  panel.profileId = configured.id
  panel.threadId = f.id
  panel.loading = false
  panel.entries = [{ id: 'existing', kind: 'user', text: 'Existing message' }]
  await panel.setApiThinking('enabled', 'max')
  assert.equal(f.agent.profile.reasoningEffort, 'max')
  assert.equal(panel.threadId, f.id)
  assert.equal(panel.entries[0].text, 'Existing message')
  let completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'First question', '/workspace', settings)
  assert.equal((await completed).status, 'completed')
  await panel.setApiThinking('disabled', 'max')
  completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Second question', '/workspace', settings)
  assert.equal((await completed).status, 'completed')
  assert.equal(f.requests[1].body.messages.some(message => message.content === 'First question'), true)
  assert.deepEqual((await f.agent.listModels())[0].supportedReasoningEfforts.map(effort => effort.reasoningEffort), ['low', 'high', 'max'])
})

test('DeepSeek → Codex → DeepSeek preserves displayed history, model context, goals and per-provider model settings', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => {
    if (round > 2) {
      const wire = JSON.stringify(req.body.messages)
      for (const text of ['Original DS request', 'forwarded original terminal', 'Codex follow-up', 'Codex answer']) assert.equal(wire.includes(text), true, text)
    }
    reply('deepseek', res, round, round === 1 ? { name: 'agent_goal_update', args: { status: 'blocked', evidence: 'Waiting for Codex follow-up' } } : null)
  })
  await f.agent.setGoal(f.id, 'Shared task goal', 1000)
  let completed = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'Original DS request', '/workspace', settings, 'forwarded original terminal')
  assert.equal((await completed).status, 'completed')
  const codex = new CodexService()
  codex.setContextStore(f.store)
  codex.connect = async () => {}
  let nativeTurns = [], savedGoal, seed
  codex.client.request = async (method, params) => {
    if (method === 'thread/start') {
      assert.equal(params.model, 'codex-native', 'Codex must not inherit the API model ID')
      seed = params.developerInstructions
      return { thread: { id: 'codex-seeded' }, model: 'codex-native' }
    }
    if (method === 'thread/resume') return { thread: { id: params.threadId }, model: 'codex-native' }
    if (method === 'thread/goal/set') { savedGoal = { ...params, tokensUsed: 0 }; return { goal: savedGoal } }
    if (method === 'thread/goal/get') return { goal: savedGoal }
    if (method === 'thread/read') return { thread: { id: params.threadId, cwd: '/workspace', historyMode: 'paginated', status: { type: 'idle' } } }
    if (method === 'thread/turns/list') return { data: nativeTurns.slice().reverse(), nextCursor: null }
    throw new Error(`Unexpected method: ${method}`)
  }
  const config = { store: { codexAgent: { ...settings, executable: 'codex', model: 'codex-native', reasoningEffort: 'high', threads: {}, tabToolThreads: {}, apiProfiles: [f.profile] } }, save: async () => {} }
  let created = false, returned
  const factory = { defaultProfileId: f.profile.id, create: id => {
    if (!id) return codex
    if (!created) { created = true; return f.agent }
    returned = new ApiAgent({ ...f.profile }, f.store, async () => 'fixture-secret')
    return returned
  } }
  const panel = new CodexPanelComponent(config, codex, zone, {}, panelTools, factory)
  panel.cwd = '/workspace'; panel.threadId = f.id; panel.loading = false; panel.connected = true
  t.after(() => panel.ngOnDestroy())
  await panel.loadHistory()
  await panel.selectConnection('')
  assert.equal(panel.connectionError, '')
  assert.equal(panel.profileId, '')
  assert.equal(panel.connected, true)
  assert.equal(panel.currentModel, 'codex-native')
  assert.equal(panel.entries.some(entry => entry.text === 'Original DS request'), true)
  assert.match(seed, /Original DS request/)
  assert.match(seed, /forwarded original terminal/)
  assert.equal(savedGoal.objective, 'Shared task goal')
  const restarted = new CodexService()
  restarted.setContextStore(f.store)
  assert.equal((await restarted.inheritedTurns('codex-seeded'))[0].items[0].content[0].text, 'Original DS request')
  nativeTurns = [{ id: 'codex-turn', status: 'completed', items: [
    { id: 'codex-user', type: 'userMessage', content: [{ type: 'text', text: 'Codex follow-up' }] },
    { id: 'codex-answer', type: 'agentMessage', text: 'Codex answer' },
  ] }]
  savedGoal.tokensUsed = 5
  await panel.selectConnection(f.profile.id)
  assert.equal(panel.connectionError, '')
  assert.equal(panel.profileId, f.profile.id)
  assert.equal(panel.currentModel, f.profile.model)
  assert.deepEqual(panel.entries.filter(entry => entry.kind === 'user').map(entry => entry.text), ['Original DS request', 'Codex follow-up'])
  assert.equal(panel.entries.some(entry => entry.text === 'Codex answer'), true)
  assert.equal((await returned.getGoal(panel.threadId)).usedTokens, 35)
  completed = turnFinished(returned)
  await returned.startTurn(panel.threadId, 'Continue on DS', '/workspace', settings)
  assert.equal((await completed).status, 'completed')
  await panel.newConversation()
  assert.equal(panel.connectionError, '')
  assert.equal(panel.entries.length, 0)
  assert.deepEqual((await f.store.load(panel.threadId)).messages, [])
})

for (const provider of ['openai', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude']) {
  test(`${provider}: test connection uses the configured protocol without adding tools`, async t => {
    const f = await fixture(t, provider, (req, res, round) => {
      assert.equal(req.body.tools, undefined)
      reply(provider, res, round, null)
    })
    const component = new CodexSettingsComponent({ store: { codexAgent: {} } }, { read: async () => 'fixture-secret' }, zone)
    await component.testProfile(f.profile)
    assert.match(component.connectionTests[f.profile.id].notice, /测试成功/)
    assert.equal(f.requests.length, 1)
  })
}

test('a non-streaming proxy response is reported as a stream compatibility error', async t => {
  const f = await fixture(t, 'deepseek', (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"choices":[{"message":{"content":"whole answer"}}]}')
  })
  const component = new CodexSettingsComponent({ store: { codexAgent: {} } }, { read: async () => 'fixture-secret' }, zone)
  await component.testProfile(f.profile)
  assert.match(component.connectionTests[f.profile.id].notice, /测试失败.*SSE/)
})

test('Codex imports goals without inference and activates them only after an explicit turn is accepted', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round, null))
  const context = await f.agent.exportContext(f.id)
  context.goal = { objective: 'Imported task', status: 'active', tokenBudget: 100, usedTokens: 20 }
  const codex = new CodexService()
  codex.setContextStore(f.store)
  const calls = []
  let goal
  codex.client.request = async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/start') return { thread: { id: 'codex-pending' } }
    if (method === 'thread/goal/set') { goal = { ...goal, ...params, tokensUsed: 0 }; return { goal } }
    if (method === 'thread/goal/get') return { goal }
    if (method === 'turn/start') return { turn: { id: 'explicit-turn' } }
    throw new Error(method)
  }
  const nativeSettings = { ...settings, model: '', reasoningEffort: '', tabToolThreads: {} }
  const id = await codex.importContext(context, '/workspace', nativeSettings)
  assert.equal(calls.some(call => call.method === 'turn/start'), false)
  assert.equal(goal.status, 'paused', 'migration must not activate an autonomous native goal')
  assert.equal(goal.tokenBudget, 80)
  assert.equal((await codex.getGoal(id)).status, 'active', 'logical goal remains available to Continue')
  assert.equal((await codex.getGoal(id)).tokensUsed, 20)
  assert.equal(await codex.startTurn(id, 'Continue explicitly', '/workspace', nativeSettings), 'explicit-turn')
  const startIndex = calls.findIndex(call => call.method === 'turn/start')
  const activateIndex = calls.findIndex(call => call.method === 'thread/goal/set' && call.params.status === 'active')
  assert.equal(activateIndex > startIndex, true)
  assert.equal((await f.store.loadCodexContextRecord(id)).goalPending, false)
  assert.equal((await codex.getGoal(id)).tokenBudget, 100)
  await codex.setGoal(id, 'Replacement task', 200)
  assert.equal(goal.status, 'paused', 'a new user goal also waits for the explicit turn')
  assert.equal((await codex.getGoal(id)).status, 'active')
  assert.equal((await codex.getGoal(id)).tokensUsed, 0)
})

test('failure to activate a migrated goal never reports an already accepted native turn as a rejected send', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round, null))
  const context = await f.agent.exportContext(f.id)
  context.goal = { objective: 'Task', status: 'active', tokenBudget: 0, usedTokens: 0 }
  await f.store.saveCodexContext('native-thread', context, true)
  const codex = new CodexService()
  codex.setContextStore(f.store)
  const notices = []
  let starts = 0
  codex.client.on('event', event => { if (event.method === 'agent/notice') notices.push(event.params.message) })
  codex.client.request = async method => {
    if (method === 'turn/start') { starts++; return { turn: { id: 'accepted' } } }
    if (method === 'thread/goal/set') throw new Error('Goal activation unavailable')
    throw new Error(method)
  }
  assert.equal(await codex.startTurn('native-thread', 'Continue', '/workspace', { ...settings, model: '' }), 'accepted')
  assert.equal(starts, 1)
  assert.match(notices[0], /任务已开始.*恢复任务目标失败/)
  assert.equal((await f.store.loadCodexContextRecord('native-thread')).goalPending, true)
})

test('a migrated Codex session can recover after restart before the first native message is materialized', async t => {
  const f = await fixture(t, 'deepseek', (req, res, round) => reply('deepseek', res, round, null))
  const context = await f.agent.exportContext(f.id)
  context.messages.push({ role: 'user', content: 'Do not lose this task' })
  context.turns.push({ id: 'task-turn', status: 'completed', items: [{ id: 'task', type: 'userMessage', content: [{ type: 'text', text: 'Do not lose this task' }] }] })
  await f.store.saveCodexContext('old-unmaterialized', context)
  const restarted = new CodexService()
  restarted.setContextStore(f.store)
  restarted.client.request = async (method, params) => {
    if (method === 'thread/resume') throw new Error('thread not found: no rollout')
    if (method === 'thread/start') {
      assert.match(params.developerInstructions, /Do not lose this task/)
      return { thread: { id: 'recovered-thread' } }
    }
    throw new Error(method)
  }
  assert.equal(await restarted.resumeThread('old-unmaterialized', '/workspace', { ...settings, model: '', tabToolThreads: {} }), 'recovered-thread')
  assert.deepEqual(await restarted.inheritedTurns('recovered-thread'), context.turns)
})

test('settings switch the editor without changing the default or discarding edits and key drafts', () => {
  const first = { id: 'first', name: 'OpenAI', provider: 'openai', model: 'model-a' }
  const second = { id: 'second', name: 'DeepSeek', provider: 'deepseek', model: 'model-b' }
  const settings = { apiProfiles: [first, second], defaultProfileId: 'second' }
  let saves = 0
  const component = new CodexSettingsComponent({ store: { codexAgent: settings }, save: async () => { saves++ } }, {}, zone)
  assert.deepEqual(component.selectedProfile, second)
  const draft = component.selectedProfile
  draft.apiKey = 'plugin-managed-key'
  draft.name = 'Edited name'
  component.advancedOpen = true
  component.selectProfile(first.id)
  assert.deepEqual(component.selectedProfile, first)
  assert.equal(component.advancedOpen, false)
  assert.equal(settings.defaultProfileId, 'second')
  component.selectProfile('')
  assert.equal(component.selectedProfile, undefined)
  component.selectProfile(second.id)
  assert.equal(component.selectedProfile.name, 'Edited name')
  assert.equal(component.selectedProfile.apiKey, 'plugin-managed-key')
  assert.equal(second.apiKey, undefined, 'saved connection stays unchanged')
  assert.equal(second.name, 'DeepSeek')
  assert.equal(saves, 0, 'editor navigation must not save or change configuration')
  component.setDefault(first.id)
  assert.equal(settings.defaultProfileId, first.id)
  assert.equal(component.selectedProfile, draft, 'setting the default must not switch the editor')
  assert.equal(saves, 1)
})

test('settings select new connections and keep a valid editor when removing selected connections', () => {
  const first = { id: 'first', name: 'First', provider: 'openai' }
  const second = { id: 'second', name: 'Second', provider: 'claude' }
  const settings = { apiProfiles: [first, second], defaultProfileId: 'second' }
  const component = new CodexSettingsComponent({ store: { codexAgent: settings }, save: async () => {} }, {}, zone)
  const controller = new AbortController()
  component.testing.set(second.id, controller)
  component.removeProfile(second)
  assert.equal(controller.signal.aborted, true)
  assert.equal(settings.defaultProfileId, '')
  assert.deepEqual(component.selectedProfile, first)
  assert.equal(settings.apiProfiles.some(profile => profile.id === second.id), false)
  component.addProfile()
  const added = component.selectedProfile
  assert.ok(added.id)
  assert.notEqual(added.id, first.id)
  assert.equal(settings.apiProfiles.length, 1, 'new connections stay unsaved')
  assert.equal(settings.defaultProfileId, '', 'adding a connection must preserve the default')
  component.removeProfile(first)
  assert.equal(component.selectedProfile, added, 'deleting a different connection must preserve selection')
  component.removeProfile(added)
  assert.deepEqual(settings.apiProfiles, [])
  assert.equal(component.selectedProfileId, '')
  assert.equal(component.selectedProfile, undefined)
  component.ngOnDestroy()
})

test('settings handle an empty list and select a neighboring connection after deletion', () => {
  const config = { store: { codexAgent: {} }, save: async () => {} }
  const empty = new CodexSettingsComponent(config, {}, zone)
  assert.equal(empty.selectedProfile, undefined)
  empty.addProfile()
  assert.equal(empty.profiles.length, 1)
  assert.equal(empty.selectedProfile, empty.profiles[0])
  const profiles = ['a', 'b', 'c'].map(id => ({ id, name: id, provider: 'openai' }))
  const settings = { apiProfiles: profiles, defaultProfileId: 'missing' }
  const component = new CodexSettingsComponent({ store: { codexAgent: settings }, save: async () => {} }, {}, zone)
  assert.deepEqual(component.selectedProfile, profiles[0], 'stale default falls back to the first connection')
  component.selectProfile('b')
  component.removeProfile(profiles[1])
  assert.equal(component.selectedProfile.id, 'c')
})

test('Tabby capability tools and bundled skill reach every API provider', async t => {
  for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
    const f = await fixture(t, provider, (req, res, round) => {
      const system = req.body.instructions || req.body.system || req.body.messages[0].content
      assert.match(system, /Tabby application skill/)
      const names = req.body.tools.map(tool => tool.name || tool.function?.name)
      for (const name of ['get_capabilities', 'read_window', 'open_profile', 'manage_profile', 'split_tab', 'run_command']) assert.ok(names.includes(name))
      reply(provider, res, round, round === 1 ? { name: 'get_capabilities', args: {} } : null)
    })
    let called = false
    f.agent.on('event', event => {
      if (event.method === 'item/tool/call') {
        assert.equal(event.params.tool, 'get_capabilities')
        called = true
        f.agent.respond(event.id, { success: true, contentItems: [{ text: '{"profileProviders":[]}' }] })
      }
    })
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Discover Tabby', '/workspace', settings)
    assert.equal((await completed).status, 'completed')
    assert.equal(called, true)
  }
})

for (const sandbox of ['read-only', 'workspace-write']) {
  test(`Tabby command dispatch follows the API permission policy: ${sandbox}`, async t => {
    const f = await fixture(t, 'deepseek', (req, res, round) => {
      if (sandbox === 'read-only') assert.equal(req.body.tools.some(tool => ['run_command', 'write_config', 'interact_window', 'manage_profile'].includes(tool.function.name)), false)
      reply('deepseek', res, round, round === 1 ? { name: 'run_command', args: { commandId: 'command-1' } } : null)
    })
    const calls = []
    f.agent.on('event', event => {
      if (event.method === 'item/commandExecution/requestApproval') { calls.push('approval'); f.agent.respond(event.id, { decision: 'decline' }) }
      if (event.method === 'item/tool/call') { calls.push('execute'); f.agent.respond(event.id, { success: true }) }
    })
    const completed = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Run a Tabby command', '/workspace', { ...settings, sandbox })
    assert.equal((await completed).status, 'completed')
    assert.deepEqual(calls, sandbox === 'read-only' ? [] : ['approval'])
  })
}

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  test(`${provider}: scheduling from chat uses the task namespace without terminal approval or execution`, async t => {
    const f = await fixture(t, provider, (_req, res, round) => reply(provider, res, round, round === 1
      ? { name: 'scheduled_task_create', args: { title: '巡检', instructions: '检查服务并根据输出处理故障', scheduleType: 'interval', intervalMinutes: 5 } } : undefined))
    const tools = []
    f.agent.on('event', event => {
      if (event.id === undefined) return
      tools.push(event)
      assert.equal(event.method, 'item/tool/call')
      assert.equal(event.params.namespace, 'tabby_tasks')
      f.agent.respond(event.id, { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ id: 'saved-task', nextRunAt: '2026-10-23T01:00:00Z' }) }] })
    })
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, '每五分钟执行服务巡检', '/workspace', settings)
    assert.equal((await done).status, 'completed')
    assert.equal(tools.length, 1)
    assert.equal(tools[0].params.tool, 'scheduled_task_create')
  })

  test(`${provider}: scheduled runner feeds observed results back through real provider tool rounds`, async t => {
    const plan = [
      { name: 'read_tab', args: { tabId: 'fresh', waitMs: 0 } },
      { name: 'send_input', args: { tabId: 'fresh', text: 'restart-app', submit: true } },
      { name: 'read_tab', args: { tabId: 'fresh', waitMs: 0 } },
      { name: 'scheduled_task_finish', args: { status: 'completed', evidence: 'After restart: healthy' } },
    ]
    const f = await fixture(t, provider, (req, res, round) => {
      assert.ok(req.body.tools.some(tool => (tool.function?.name || tool.name) === 'scheduled_task_finish'))
      if (round === 2) assert.match(JSON.stringify(req.body), /unhealthy/)
      if (round === 4) assert.match(JSON.stringify(req.body), /healthy/)
      reply(provider, res, round, plan[round - 1])
    })
    const scheduledStore = new ScheduledTaskStore(path.join(f.root, 'schedules'))
    const task = await scheduledStore.create({ title: '服务巡检', instructions: 'Check app; restart only if unhealthy, then verify health.', scheduleType: 'interval', intervalMinutes: 5 }, '/workspace', f.profile.id, { ...settings, model: f.profile.model })
    const claim = await scheduledStore.claim('fixture-window', Date.now(), task.id, '/workspace')
    const calls = []
    await new ScheduledWorkflowRunner(scheduledStore, task, claim.run, f.agent, {
      call: async name => { calls.push(name); return name === 'read_tab' ? { text: calls.length === 1 ? 'unhealthy' : 'healthy' } : { sent: true, submitted: true } },
      release: () => {}, approval: approval => { if (approval) assert.fail('scheduled runs must not request user approval') },
    }).execute()
    assert.deepEqual(calls, ['read_tab', 'send_input', 'read_tab'])
    const record = (await scheduledStore.read()).runs[0]
    assert.equal(record.status, 'completed')
    assert.match(record.summary, /healthy/)
    assert.ok(record.totalTokens > 0)
    assert.equal(record.threadId === f.id, false, 'scheduled execution must have a fresh conversation')
    assert.ok(record.entries.some(entry => /restart-app/.test(entry.text)))
  })
}

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  test(`${provider}: interactive agent attachment and Shift+Left retain tool arguments and approval policy`, async t => {
    const plan = [
      { name: 'attach_process', args: { tabId: 'agent', expectedProcess: 'codex', purpose: 'supervise the requested agent' } },
      { name: 'send_keys', args: { tabId: 'agent', key: 'Left', shift: true } },
    ]
    const f = await fixture(t, provider, (req, res, round) => {
      const names = req.body.tools.map(tool => tool.function?.name || tool.name)
      assert.ok(names.includes('send_keys'))
      assert.ok(names.includes('attach_process'))
      reply(provider, res, round, plan[round - 1])
    })
    const approvals = [], operations = []
    f.agent.on('event', event => {
      if (event.id === undefined) return
      if (event.method === 'item/commandExecution/requestApproval') {
        approvals.push(event.params.reason)
        f.agent.respond(event.id, { decision: 'accept' })
      } else {
        assert.equal(event.params.namespace, 'tabby_tabs')
        operations.push({ name: event.params.tool, args: event.params.arguments })
        f.agent.respond(event.id, { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ sent: true }) }] })
      }
    })
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Control the existing Codex agent and follow its prompt to press Shift+Left', '/workspace', settings)
    assert.equal((await done).status, 'completed')
    assert.deepEqual(operations, plan)
    assert.equal(approvals.length, 2)
    assert.match(approvals[1], /send_keys/)
  })
}

// This model stub derives each response from the tool results on the wire, rather
// than a round-number plan. It verifies feedback plumbing, not model reasoning.
function feedbackResults (provider, body) {
  const messages = provider === 'openai' ? body.input : body.messages
  const results = []
  for (const message of messages) {
    if (message.type === 'function_call_output') results.push(JSON.parse(message.output))
    else if (message.role === 'tool') results.push(JSON.parse(message.content))
    else if (message.role === 'user' && Array.isArray(message.content)) {
      for (const block of message.content) if (block.type === 'tool_result') results.push(JSON.parse(block.content))
    }
  }
  return results
}

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  for (const variant of ['left-enter', 'down-tab', 'text-only']) {
    test(`${provider}: same user goal follows changing agent output (${variant}) and waits without typing`, async t => {
      let controlled = false
      let screen = variant === 'left-enter' ? 'Press Shift+Left to select staging.'
        : variant === 'down-tab' ? 'Press Down to select staging.' : 'Question: which branch should I test?'
      let previousOperation = ''
      let waitingReads = 0
      let observedWaiting = false
      const inputs = []
      const f = await fixture(t, provider, (req, res, round) => {
        assert.ok(round < 25, 'the supervisor must finish, not loop')
        const latest = feedbackResults(provider, req.body).at(-1)
        let next
        if (latest?.recorded) {
          reply(provider, res, round)
          return
        } else if (!latest || latest.sent || latest.attached) next = { name: 'read_tab', args: { tabId: 'agent', waitMs: 0 } }
        else if (!latest.controlledByAI) next = { name: 'attach_process', args: { tabId: 'agent', expectedProcess: 'codex', purpose: '完成用户指定的 staging/release 测试' } }
        else if (/Tests passed/.test(latest.text)) next = { name: 'scheduled_task_finish', args: { status: 'completed', evidence: latest.text } }
        else if (/Please wait/.test(latest.text)) next = { name: 'read_tab', args: { tabId: 'agent', waitMs: 1000 } }
        else if (/^Question:/.test(latest.text)) next = { name: 'send_input', args: { tabId: 'agent', mode: 'stdin', text: /branch/.test(latest.text) ? 'release' : 'staging', submit: true } }
        else {
          const match = latest.text.match(/Press (Shift\+Left|Down|Enter|Tab)/)
          assert.ok(match, 'a key may only be chosen from the observed current prompt')
          next = { name: 'send_keys', args: { tabId: 'agent', key: match[1].replace('Shift+', ''), ...(match[1].startsWith('Shift+') ? { shift: true } : {}) } }
        }
        reply(provider, res, round, next)
      })
      f.profile.maxIterations = 0
      const scheduledStore = new ScheduledTaskStore(path.join(f.root, 'feedback-schedules'))
      const task = await scheduledStore.create({ title: '根据 Agent 反馈完成任务', instructions: '控制已运行的 Codex，在 staging 测试 release 分支；根据它当前的输出判断并响应，直到验证测试通过。', scheduleType: 'interval', intervalMinutes: 5 },
        '/workspace', f.profile.id, { ...settings, executable: 'codex', model: f.profile.model, reasoningEffort: '', approvalPolicy: 'never' })
      assert.doesNotMatch(task.instructions, /Shift|Left|Down|Enter|Tab/)
      const { run } = await scheduledStore.claim('feedback-window', Date.now(), task.id, '/workspace')
      await new ScheduledWorkflowRunner(scheduledStore, task, run, f.agent, {
        call: async (name, args) => {
          if (name === 'attach_process') { controlled = true; previousOperation = name; return { attached: true } }
          if (name === 'read_tab') {
            if (/Please wait/.test(screen)) {
              if (observedWaiting) assert.ok(args.waitMs > 0, 'wait when the agent asks for time')
              observedWaiting = true
              if (args.waitMs > 0) waitingReads++
              if (waitingReads === 2) screen = 'Tests passed: staging / release.'
            }
            previousOperation = name
            return { tabId: 'agent', text: screen, runningProcesses: ['codex'], controlledByAI: controlled }
          }
          assert.equal(previousOperation, 'read_tab', 'each input must be decided after reading the new output')
          previousOperation = name
          if (name === 'send_keys') {
            const requested = screen.match(/Press (Shift\+Left|Down|Enter|Tab)/)?.[1]
            const actual = (args.shift ? 'Shift+' : '') + args.key
            assert.equal(actual, requested, 'keys must change with the observed agent prompt')
            inputs.push(actual)
            screen = /select staging/.test(screen)
              ? variant === 'left-enter' ? 'Staging selected. Press Enter to continue.' : 'Staging selected. Press Tab to continue.'
              : 'Question: which environment should I use?'
          } else {
            assert.equal(name, 'send_input')
            assert.equal(args.mode, 'stdin')
            assert.equal(args.text, /branch/.test(screen) ? 'release' : 'staging')
            inputs.push('answer:' + args.text)
            screen = 'Running tests. Please wait; do not type.'
          }
          return { sent: true }
        }, release: () => {}, approval: request => { if (request) assert.fail('the fixture is configured for unattended operations') },
      }).execute()
      const record = (await scheduledStore.read()).runs[0]
      assert.equal(record.status, 'completed', record.summary)
      assert.equal(waitingReads, 2)
      assert.deepEqual(inputs, variant === 'left-enter' ? ['Shift+Left', 'Enter', 'answer:staging']
        : variant === 'down-tab' ? ['Down', 'Tab', 'answer:staging'] : ['answer:release'])
      assert.match(record.summary, /Tests passed/)
      assert.ok(record.entries.some(entry => entry.kind === 'output' && /Please wait/.test(entry.text)))
    })
  }
}

test('model connection metadata omits stored keys, endpoints and foreground conversation IDs', () => {
  const config = { store: { codexAgent: { model: 'native-model', reasoningEffort: 'high', apiProfiles: [{ id: 'private-api', name: 'Reasoning', provider: 'claude', model: 'configured-model', reasoningEffort: 'high', apiKey: 'secret-key-never-expose', baseUrl: 'https://private-endpoint.invalid', apiKeyEnv: 'PRIVATE_API_KEY', threads: { '/project': 'foreground-id' } }] } } }
  const factory = new AgentBackendFactory(config, {}, {}, {})
  const metadata = factory.modelConnections()
  assert.equal(metadata.find(connection => connection.profileId === 'private-api').model, 'configured-model')
  assert.equal(metadata.find(connection => connection.profileId === 'claude-code').provider, 'claude-code')
  assert.doesNotMatch(JSON.stringify(metadata), /secret-key|private-endpoint|PRIVATE_API_KEY|foreground-id/)
  config.store.codexAgent.apiProfiles[0].piConnection = { version: 1, mode: 'native', providerId: 'google' }
  assert.equal(factory.modelConnections().find(connection => connection.profileId === 'private-api').provider, 'google')
})

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  test(`${provider}: conversation discovers model candidates and updates only its scheduled task`, async t => {
    let taskId
    const f = await fixture(t, provider, (req, res, round) => {
      if (req.method === 'GET') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ data: [{ id: 'reasoning-candidate', description: 'Multi-step reasoning and tool use for complex diagnosis.', effort: { supported_levels: ['high'], default_level: 'high' } }], has_more: false }))
        return
      }
      const probe = req.body.tools.find(tool => (tool.function?.name || tool.name) === 'confirm')
      if (probe) {
        const schema = probe.function?.parameters || probe.parameters || probe.input_schema
        reply(provider, res, round, { name: 'confirm', args: { nonce: schema.properties.nonce.enum[0] } })
        return
      }
      const latest = feedbackResults(provider, req.body).at(-1)
      let next
      if (!latest) next = { name: 'scheduled_task_models', args: { profileId: 'analysis-profile' } }
      else if (latest.result?.models) {
        const candidate = latest.result.models.find(model => model.description.includes('Multi-step reasoning'))
        assert.ok(candidate, 'use actual candidate metadata returned by the model discovery tool')
        next = { name: 'scheduled_task_set_model', args: { taskId, profileId: 'analysis-profile', model: candidate.model, reasoningEffort: 'high', reason: '任务需要多步诊断；候选描述支持多步推理和工具调用。没有价格与延迟对比数据。' } }
      }
      reply(provider, res, round, next)
    })
    const config = { store: { codexAgent: { executable: 'codex', model: 'native-default', reasoningEffort: '', defaultProfileId: f.profile.id, ...settings,
      apiProfiles: [f.profile, { ...f.profile, id: 'analysis-profile', name: 'Analysis connection', model: 'configured-alternative' }], threads: { '/workspace': f.id } } } }
    const configBefore = JSON.stringify(config.store)
    const factory = new AgentBackendFactory(config, {}, { read: async () => 'fixture-secret' }, { getConfigPath: () => path.join(f.root, 'config.yaml') })
    const scheduler = new ScheduledTasksService(config, { getConfigPath: () => path.join(f.root, 'config.yaml') }, factory,
      { call: async () => assert.fail('selection cannot execute terminal operations') }, {})
    const task = await scheduler.store.create({ title: '复杂诊断任务', instructions: '根据服务输出反复分析并验证修复结果', scheduleType: 'interval', intervalMinutes: 5 }, '/workspace', f.profile.id, { ...settings, model: f.profile.model })
    taskId = task.id
    f.agent.on('event', event => {
      if (event.id === undefined) return
      assert.equal(event.params.namespace, 'tabby_tasks')
      scheduler.call(event.params.tool, event.params.arguments, '/workspace', f.profile.id, { ...settings, model: f.profile.model }).then(result => {
        f.agent.respond(event.id, { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(result) }] })
      }, error => f.agent.respondError(event.id, error.message))
    })
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, '给这个复杂诊断的定时任务选择适合多步推理的模型，并说明依据。', '/workspace', settings)
    assert.equal((await done).status, 'completed')
    const updated = (await scheduler.store.read()).tasks[0]
    assert.equal(updated.profileId, 'analysis-profile')
    assert.equal(updated.settings.model, 'reasoning-candidate')
    assert.equal(updated.settings.reasoningEffort, 'high')
    assert.equal(updated.settings.approvalPolicy, settings.approvalPolicy)
    assert.match(updated.modelSelectionReason, /多步推理/)
    assert.equal(JSON.stringify(config.store), configBefore)
    assert.equal(f.agent.profile.model, 'test-model')
  })
}

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  for (const failure of ['http-error', 'no-tool-call']) {
    test(`${provider}: candidate readiness ${failure} tests and selects the plugin default before saving`, async t => {
      const tested = []
      const f = await fixture(t, provider, (req, res, round) => {
        if (req.method === 'GET') {
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ data: [{ id: 'candidate-model', effort: { supported_levels: ['high'] } }] }))
          return
        }
        tested.push(req.body.model)
        const probe = req.body.tools.find(tool => (tool.function?.name || tool.name) === 'confirm')
        assert.ok(probe)
        if (req.body.model === 'candidate-model') {
          const effort = req.body.reasoning?.effort || req.body.output_config?.effort || req.body.reasoning_effort
          assert.equal(effort, 'high')
          if (failure === 'http-error') {
            res.writeHead(429, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: 'rate limited token=do-not-save-this' } }))
          } else reply(provider, res, round)
          return
        }
        const schema = probe.function?.parameters || probe.parameters || probe.input_schema
        reply(provider, res, round, { name: 'confirm', args: { nonce: schema.properties.nonce.enum[0] } })
      })
      const config = { store: { codexAgent: { executable: 'codex', model: 'native-default', reasoningEffort: '', defaultProfileId: f.profile.id, ...settings, apiProfiles: [f.profile] } } }
      const before = JSON.stringify(config.store)
      const platform = { getConfigPath: () => path.join(f.root, 'config.yaml') }
      const factory = new AgentBackendFactory(config, {}, { read: async () => 'fixture-secret' }, platform)
      const scheduler = new ScheduledTasksService(config, platform, factory, { call: async () => assert.fail('probe must not operate any terminal') }, {})
      const created = await scheduler.call('scheduled_task_create', { title: '质量优先任务', instructions: '根据结果分析服务状态', scheduleType: 'interval', intervalMinutes: 5,
        profileId: f.profile.id, model: 'candidate-model', reasoningEffort: 'high', selectionReason: '用户指定候选模型和 high' }, '/workspace', f.profile.id, { ...settings, model: f.profile.model })
      assert.deepEqual(tested, ['candidate-model', 'test-model'])
      assert.equal(created.result.settings.model, 'test-model')
      assert.equal(created.result.settings.reasoningEffort, '')
      assert.equal(created.result.modelCheck.fallbackUsed, true)
      assert.equal(created.result.modelCheck.requestedModel, 'candidate-model')
      assert.equal(created.result.modelCheck.selectedModel, 'test-model')
      assert.equal(created.result.modelCheck.totalTokens, failure === 'no-tool-call' ? 30 : 15)
      assert.ok(created.result.modelCheck.candidateError)
      assert.doesNotMatch(JSON.stringify(await scheduler.store.read()), /do-not-save-this/)
      assert.equal(JSON.stringify(config.store), before)
      assert.equal(f.agent.profile.model, 'test-model')
    })
  }
}

for (const provider of ['openai', 'deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding', 'claude', 'custom']) {
  for (const fixAuthorized of [false, true]) {
    test(`${provider}: supervisor preserves ${fixAuthorized ? 'authorized review-fix-verify' : 'review-only'} scope and receives the shared skill`, async t => {
      // The model response is a protocol fixture, not an evaluation of real model judgment.
      const operations = []
      const f = await fixture(t, provider, (req, res, round) => {
        const system = provider === 'openai' ? req.body.instructions : provider === 'claude' ? req.body.system : req.body.messages[0].content
        assert.ok(system.includes(require('../src/tabby-knowledge.json').skill))
        assert.ok(system.includes(require('../src/tabby-knowledge.json').agents.trim()))
        const latest = feedbackResults(provider, req.body).at(-1)
        let next
        if (!latest || latest.sent) next = { name: 'read_tab', args: { tabId: 'agent', waitMs: 0 } }
        else if (fixAuthorized && latest.text.includes('Review: P1/P2 confirmed; awaiting fix.')) next = { name: 'send_input', args: {
          tabId: 'agent', mode: 'stdin', text: '用户已授权修复：请实际修改确认的 P1/P2，运行回归测试，再审查并修复新增的确认问题；保留已有改动，不提交推送。', submit: true,
        } }
        reply(provider, res, round, next)
      })
      f.agent.on('event', event => {
        if (event.id === undefined) return
        if (event.method === 'item/commandExecution/requestApproval') {
          assert.equal(fixAuthorized, true)
          f.agent.respond(event.id, { decision: 'accept' })
          return
        }
        const { tool, arguments: input } = event.params
        const args = typeof input === 'string' ? JSON.parse(input) : input
        operations.push(tool)
        if (tool === 'send_input') {
          assert.equal(fixAuthorized, true)
          assert.equal(args.mode, 'stdin')
          assert.equal(args.submit, true)
          assert.match(args.text, /实际修改.*回归测试.*再审查/)
        } else assert.equal(tool, 'read_tab')
        const result = tool === 'read_tab' ? { text: operations.includes('send_input') ? 'Changes applied; tests passed; re-review has no confirmed P0/P1/P2.' : 'Review: P1/P2 confirmed; awaiting fix.', controlledByAI: true }
          : { sent: true }
        f.agent.respond(event.id, { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(result) }] })
      })
      const done = turnFinished(f.agent)
      await f.agent.startTurn(f.id, fixAuthorized ? '监督这个 Agent，修复已确认的 P1/P2 并验证，不要只给 review。' : '只审查这个 Agent 的结果并报告，不修改代码。', '/workspace', settings)
      assert.equal((await done).status, 'completed')
      assert.deepEqual(operations, fixAuthorized ? ['read_tab', 'send_input', 'read_tab'] : ['read_tab'])
    })
  }
}

test('settings manage all scheduled workspaces and require ended runs and explicit deletion confirmation', async t => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby-settings-schedules-'))
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }))
  const config = { store: { codexAgent: { apiProfiles: [] } } }
  const scheduler = new ScheduledTasksService(config, { getConfigPath: () => path.join(root, 'config.yaml') }, {}, {}, {})
  const args = { title: '巡检', instructions: '检查并验证服务状态', scheduleType: 'interval', intervalMinutes: 5 }
  const saved = { ...settings, executable: 'codex', model: '', reasoningEffort: '' }
  const first = await scheduler.store.create(args, '/one', '', saved)
  const second = await scheduler.store.create(args, '/two', '', saved)
  const component = new CodexSettingsComponent(config, {}, zone, { markForCheck () {}, detectChanges () {} }, undefined, scheduler)
  t.after(() => component.ngOnDestroy())
  await component.openSchedules()
  assert.equal(component.schedulesOpen, true)
  assert.equal(component.memoryOpen, false)
  assert.deepEqual(component.scheduleData.tasks.map(task => task.cwd), ['/one', '/two'])
  await component.scheduleAction('delete', first)
  assert.equal((await scheduler.store.read()).tasks.length, 2, 'unconfirmed clicks do not delete')
  const claim = await scheduler.store.claim('another-window', Date.now(), first.id, first.cwd)
  await scheduler.refresh()
  component.scheduleDeleteId = first.id
  await component.scheduleAction('delete', first)
  assert.match(component.scheduleNotice, /先停止/)
  await scheduler.store.mutateRun(claim.run.id, claim.run.owner, run => { run.status = 'completed'; run.finishedAt = Date.now() })
  await scheduler.refresh()
  await component.scheduleAction('delete', first)
  assert.match(component.scheduleNotice, /已删除/)
  assert.deepEqual(component.scheduleData.tasks.map(task => task.id), [second.id])
  assert.equal(component.scheduleData.runs.length, 0)
  await component.scheduleAction('toggle', second)
  assert.equal(component.scheduleData.tasks[0].enabled, false)
  component.selectProfile('')
  assert.equal(component.schedulesOpen, false)
  assert.equal(component.scheduleDeleteId, '')
  component.ngOnDestroy()
  assert.equal(scheduler.changes$.observers.length, 0)
})


test('composer pastes files inline, previews images and preserves plain text paste', async t => {
  const items = []
  const removed = []
  const attachments = {
    list: owner => items.filter(item => item.owner === owner),
    stage: async (owner, name, mime, bytes) => {
      const item = { id: String(items.length), owner, name, mime, size: bytes.length }
      items.push(item)
      return item
    },
    remove: async (owner, id) => { removed.push(id); items.splice(items.findIndex(item => item.id === id), 1) },
  }
  const originalImage = global.Image
  global.Image = class {
    naturalWidth = 32
    naturalHeight = 32
    set src (_) { this.onload() }
  }
  t.after(() => { global.Image = originalImage })
  const panel = new CodexPanelComponent({}, {}, { run: fn => fn() }, {}, {
    call: () => { throw new Error('Pasting must not open a terminal picker') },
  }, undefined, { detectChanges () {} }, attachments)
  panel.threadId = 'paste-session'
  let prevented = false
  const event = files => ({ clipboardData: { items: files.map(file => ({ kind: 'file', getAsFile: () => file })) },
    preventDefault: () => { prevented = true }, stopPropagation () {} })
  panel.onAttachmentPaste(event([]))
  assert.equal(prevented, false)
  const image = Object.assign(new Blob(['webp fixture'], { type: 'image/webp' }), { name: 'clipboard.webp' })
  panel.onAttachmentPaste(event([image]))
  await flush()
  assert.equal(prevented, true)
  assert.equal(panel.attachmentItems[0].name, 'clipboard.webp')
  assert.deepEqual([...panel.selectedAttachmentIds], ['0'])
  assert.match(panel.attachmentPreviews.get('0'), /^blob:/)
  const url = panel.attachmentPreviews.get('0')
  await panel.removeAttachment('0')
  assert.deepEqual(removed, ['0'])
  assert.equal(panel.attachmentItems.length, 0)
  assert.equal(panel.attachmentPreviews.has('0'), false)
  await assert.rejects(fetch(url))

  const text = Object.assign(new Blob(['log'], { type: 'text/plain' }), { name: 'run.log' })
  panel.onAttachmentDrop({ dataTransfer: { files: [text, { size: 101 * 1024 * 1024, type: 'text/plain' }] },
    preventDefault () {}, stopPropagation () {} })
  await flush()
  assert.equal(panel.attachmentItems[0].name, 'run.log')
  assert.deepEqual([...panel.selectedAttachmentIds], ['0'])
  assert.ok(panel.attachmentError)
  assert.equal(panel.attachmentBusy, false)
})

test('Fast fallbacks only recognize official endpoints and respect explicit exclusions', () => {
  const apiFastTier = (profile, item) => fastTier({ apiFast: apiFastMode(profile, item, () => false) })
  const openai = { provider: 'openai', baseUrl: PROVIDER_URLS.openai }
  const claude = { provider: 'claude', baseUrl: PROVIDER_URLS.claude }
  assert.equal(apiFastTier(openai, { id: 'gpt-6.3-astra' }), 'fast')
  assert.equal(apiFastTier(openai, { id: 'gpt-6.3-astra', service_tiers: ['flex'] }), undefined)
  assert.equal(apiFastTier({ ...openai, baseUrl: 'https://proxy.test/v1' }, { id: 'gpt-6.3-astra' }), undefined)
  assert.equal(apiFastTier(claude, { id: 'claude-opus-5-5' }), 'fast')
  assert.equal(apiFastTier(claude, { id: 'claude-opus-4-6' }), undefined)
  assert.equal(apiFastTier({ ...openai, runtime: 'pi' }, { id: 'gpt-6.3-astra', service_tiers: ['fast'] }), 'fast')
  const mode = (baseUrl, id, extra = {}) => apiFastMode({ provider: 'custom', baseUrl }, { id, ...extra }, () => false)
  assert.deepEqual(mode('https://api.groq.com/openai/v1', 'test'), { kind: 'tier', value: 'performance', standard: 'on_demand' })
  assert.equal(mode('https://api.groq.com/openai/v1', 'test', { service_tiers: [] }), undefined)
  assert.equal(mode('https://api.groq.com.evil/openai/v1', 'test'), undefined)
  assert.equal(mode('https://openrouter.ai/api/v1', 'provider/m:free'), undefined)
  assert.equal(mode('https://openrouter.ai/api/v1', 'provider/m')?.model, 'provider/m:nitro')
  assert.equal(mode(PROVIDER_URLS.deepseek, 'deepseek-v4-flash'), undefined)
  assert.equal(mode(PROVIDER_URLS.glm, 'glm-5.3'), undefined)
  assert.equal(mode(PROVIDER_URLS.kimi, 'kimi-k3-highspeed'), undefined)
  assert.equal(mode('https://gateway.test', 'model', { serviceTiers: [{ id: 'ultrafast' }] }), undefined)
  const speed = { turnSpeed: { tier: 'fast', threadId: 'one', model: 'm', apiFast: mode('https://api.groq.com/openai/v1', 'm') } }
  assert.deepEqual(apiSpeedForTurn(speed, 'one', 'm'), { service_tier: 'performance' })
  assert.equal(apiSpeedForTurn(speed, 'two', 'm'), undefined)
  assert.equal(apiSpeedForTurn({ ...speed, decisionOnly: true }, 'one', 'm'), undefined)
  speed.turnSpeed.tier = 'default'
  assert.deepEqual(apiSpeedForTurn(speed, 'one', 'm'), { service_tier: 'on_demand' })
})

for (const [provider, metadata, tier, standardTier] of [
  ['openai', { service_tiers: [{ id: 'priority' }] }, 'priority', 'default'],
  ['custom', { supported_service_tiers: ['default', 'fast'] }, 'fast', 'default'],
  ['deepseek', { serviceTiers: ['priority'] }, 'priority'],
  ['glm', { service_tiers: ['fast', 'standard'] }, 'fast', 'standard'],
  ['kimi', { supported_speeds: ['fast'] }, 'fast'],
  ['kimi-coding', { service_tiers: ['performance', 'on_demand'] }, 'performance', 'on_demand'],
  ['bailian-coding', { supported_service_tiers: ['priority'] }, 'priority'],
  ['claude', { supported_speeds: ['standard', 'fast'] }, 'fast'],
]) {
  test(provider + ' /fast only sends the advertised wire parameter to the selected model', async t => {
    const f = await fixture(t, provider, (req, res, round) => {
      if (req.method === 'GET') {
        assert.equal(req.path, '/v1/models')
        res.end(JSON.stringify({ data: [{ id: 'test-model', ...metadata }] }))
      } else reply(provider, res, round)
    })
    const config = { store: { codexAgent: { ...settings, apiProfiles: [f.profile] } } }
    const panel = new CodexPanelComponent(config, f.agent, zone, {}, panelTools)
    Object.assign(panel, { profileId: f.profile.id, loading: false, connected: true, threadId: f.id, cwd: '/workspace' })
    panel.onPromptChanged('/fast on')
    await panel.send()
    assert.equal(panel.fastEnabled, true, panel.status)
    assert.equal(f.requests.length, 1)
    const send = async execution => {
      const done = turnFinished(f.agent)
      await f.agent.startTurn(f.id, 'Task', '/workspace', execution)
      assert.equal((await done).status, 'completed')
      return f.requests.at(-1).body
    }
    const execution = panel.withSpeed(panel.settings)
    const body = await send(execution)
    assert.equal(body.speed, metadata.supported_speeds ? 'fast' : undefined)
    assert.equal(body.service_tier, metadata.supported_speeds ? undefined : tier)
    const other = await send({ ...execution, routedModel: { model: 'plain', reasoningEffort: '' } })
    assert.equal(other.speed, undefined)
    assert.equal(other.service_tier, undefined)
    panel.onPromptChanged('/fast off')
    await panel.send()
    const standard = await send(panel.withSpeed(panel.settings))
    assert.equal(standard.service_tier, standardTier)
    assert.equal(standard.speed, undefined)
    assert.equal(f.profile.turnSpeed, undefined)
    assert.equal(f.requests.length, 4)
  })
}

test('/fast matches the exact highspeed sibling across pages and leaves the saved model and thinking unchanged', async t => {
  const model = 'kimi-k3.1-pro'
  const f = await fixture(t, 'kimi', (req, res, round) => {
    if (req.method !== 'GET') return reply('kimi', res, round)
    res.end(JSON.stringify(req.path.includes('after_id=') ? { data: [{ id: model + '-highspeed' }, { id: 'glm-5.3-flash' }] }
      : { data: [{ id: 'glm-5.3' }, { id: model }], has_more: true }))
  }, { model, thinking: 'enabled' })
  const panel = new CodexPanelComponent({ store: { codexAgent: { ...settings, apiProfiles: [f.profile] } } }, f.agent, zone, {}, panelTools)
  Object.assign(panel, { profileId: f.profile.id, loading: false, connected: true, threadId: f.id, cwd: '/workspace' })
  for (const command of ['/fast on', '/fast status', '/fast off']) {
    panel.onPromptChanged(command)
    await panel.send()
    const enabled = command !== '/fast off'
    assert.equal(panel.fastEnabled, enabled, panel.status)
    assert.equal(panel.models.filter(fastTier).length, 1)
    if (enabled) assert.match(panel.status, /kimi-k3\.1-pro-highspeed/)
    if (command === '/fast status') continue
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Task', '/workspace', panel.withSpeed(panel.settings))
    assert.equal((await done).status, 'completed')
    const body = f.requests.at(-1).body
    assert.equal(body.model, enabled ? model + '-highspeed' : model)
    assert.equal(body.thinking, undefined)
    assert.equal(body.service_tier, undefined)
    assert.equal(body.speed, undefined)
    assert.equal(f.profile.model, model)
  }
  assert.equal(f.requests.filter(req => req.method === 'POST').length, 2)
})

function planReport (revision, statuses) {
  return { revision, complexity: 'medium', steps: statuses.map((status, index) => ({
    id: 'step-' + index, title: 'Step ' + index, check: 'Inspect output ' + index, status,
    ...(['done', 'waiting', 'failed'].includes(status) ? { evidence: status + ' result ' + index } : {}),
  })) }
}

test('planning preserves direct answers, real blockers and accepted plans on continuation', () => {
  const direct = new SidebarPlanGuard({})
  const finish = guard => guard.check('agent_goal_update', { status: 'complete', evidence: 'verified' })
  finish(direct)
  for (const complexity of ['medium', 'hard']) {
    const guard = new SidebarPlanGuard({ complexity })
    assert.throws(() => finish(guard), /Call task_plan first/)
    for (const status of ['blocked', 'paused']) guard.check('agent_goal_update', { status })
    assert.throws(() => guard.check('task_plan', { complexity: 'simple', steps: [] }), /task_plan/)
    guard.observe({ type: 'dynamicToolCall', namespace: 'tabby_tabs', tool: 'task_plan', status: 'failed' })
    assert.throws(() => guard.check('read_tab', {}), /task_plan/)
  }
  const resumed = new SidebarPlanGuard({ prior: updatePlan('goal', planReport(1, ['done', 'running'])) })
  resumed.check('read_tab', {})
  assert.throws(() => finish(resumed), /revision 2/)
  assert.match(resumed.instructions(), /revision 2/)
})

test('milestones count verified results once, survive scope changes, and reserve final delivery for goal confirmation', () => {
  let plan
  const observe = (report, percent) => {
    plan = updatePlan('goal', report, plan)
    assert.equal(plan.percent, percent)
    assert.equal(updatePlan('goal', report, plan), plan)
  }
  observe(planReport(1, ['running', 'pending', 'pending', 'pending']), 0)
  observe(planReport(2, ['done', 'running', 'pending', 'pending']), 25)
  observe(planReport(3, ['done', 'done', 'waiting', 'pending']), 50)
  assert.equal(plan.current.evidence, 'waiting result 2')
  observe(planReport(4, ['done', 'done', 'failed', 'pending']), 50)
  observe(planReport(5, ['done', 'done', 'running', 'pending', 'pending']), 40)
  observe(planReport(6, ['running', 'done', 'pending', 'pending', 'pending']), 20)
  const reduced = planReport(7, ['done', 'done', 'done', 'running'])
  assert.throws(() => updatePlan('goal', reduced, plan), /scope change/)
  observe({ ...reduced, change: 'Combined verification and handoff' }, 75)
  observe(planReport(8, ['done', 'done', 'done', 'done']), 75)
  assert.equal(plan.steps.at(-1).accepted, false)
  assert.equal(planProgress(plan.taskId, plan.report, true).percent, 100)
  assert.equal(planProgress('goal', planReport(1, ['waiting', 'done']), true).percent, 0)
})

test('plan validation rejects stale revisions, missing evidence, duplicate IDs and invalid dependencies', () => {
  const plan = updatePlan('a', planReport(1, ['running', 'pending']), undefined, 'hard')
  assert.equal(plan.report.complexity, 'hard')
  assert.equal(updatePlan('a', { revision: 1, complexity: 'simple', steps: [] }).percent, undefined)
  assert.throws(() => updatePlan('a', planReport(1, [])))
  assert.throws(() => updatePlan('other', planReport(2, ['done', 'running']), plan), /another goal/)
  for (const revision of [0, 1, 3, 2.5]) assert.throws(() => updatePlan('a', planReport(revision, ['done', 'running']), plan))
  for (const status of ['done', 'failed', 'waiting']) {
    const report = planReport(2, [status, 'pending'])
    report.steps[0].evidence = ' '
    assert.throws(() => updatePlan('a', report, plan), /result or blocking reason/)
  }
  for (const patch of [{ id: 'step-0' }, { dependsOn: ['step-0'] }, { dependsOn: ['step-1'] }, { status: 'skipped' }, { title: 'x'.repeat(121) }]) {
    const report = planReport(2, ['running', 'done'])
    Object.assign(report.steps[1], patch)
    assert.throws(() => updatePlan('a', report, plan))
  }
  assert.equal(plan.done, 0)
  const item = { type: 'dynamicToolCall', namespace: 'tabby_tabs', tool: 'task_plan', success: true, status: 'completed',
    arguments: plan.report, contentItems: [{ text: JSON.stringify({ revision: 1, complexity: 'hard', taskId: 'a' }) }] }
  assert.equal(historyPlan(item).taskId, 'a')
  for (const partial of [{ type: 'commandExecution' }, { success: false }, { status: 'inProgress' }, { contentItems: [] }, { arguments: planReport(2, ['running']) }]) {
    assert.equal(historyPlan({ ...item, ...partial }), undefined)
  }
})

test('sidebar plan belongs to the live turn, stays provisional on stop and cannot trigger a terminal action', () => {
  const responses = []
  const backend = { client: { respond: (_, response) => responses.push(response) } }
  const panel = new CodexPanelComponent({ store: { codexAgent: {} } }, backend, zone, {}, panelTools)
  const entry = { kind: 'user', turnId: 'current', routeComplexity: 'hard', routeTaskId: 'routed' }
  Object.assign(panel, { threadId: 'chat', turnId: 'current', busy: true, goalStatus: 'active', entries: [entry, { kind: 'user', turnId: 'current' }] })
  const submit = (revision, options) => panel.handleEvent({ id: revision, method: 'item/tool/call',
    params: { threadId: 'chat', turnId: 'current', namespace: 'tabby_tabs', tool: 'task_plan', arguments: planReport(revision, ['done', 'done']), ...options } })
  submit(1, { threadId: 'other' })
  assert.equal(responses.length, 0)
  submit(1, { turnId: 'other' })
  submit(1, { signal: AbortSignal.abort() })
  assert.deepEqual(responses.map(r => r.success), [false, false])
  assert.equal(panel.livePlanEntry, undefined)
  submit(1)
  assert.equal(panel.livePlanEntry, entry)
  assert.equal(entry.plan.taskId, 'routed')
  assert.equal(entry.plan.report.complexity, 'hard')
  assert.equal(entry.plan.percent, 50)
  submit(3)
  assert.equal(entry.planError, true)
  submit(2)
  assert.equal(entry.planError, false)
  panel.cancelledTurnId = 'current'
  submit(3)
  assert.equal(responses.at(-1).success, false)
  panel.handleEvent({ method: 'turn/completed', params: { threadId: 'chat', turn: { id: 'current', status: 'interrupted' } } })
  panel.handleEvent({ method: 'thread/goal/updated', params: { threadId: 'chat', goal: { status: 'complete' } } })
  submit(3)
  assert.equal(entry.plan.report.revision, 2)
  assert.equal(entry.plan.percent, 50)
  assert.equal(entry.outcome, 'stopped')
  assert.equal(panel.livePlanEntry, undefined)
})

for (const provider of ['openai', 'claude', 'custom']) {
  test(provider + ' sidebar runs a read-only plan, confirms final delivery and restores structured history without replay', async t => {
    const f = await fixture(t, provider, (req, res, round) => {
      if (round === 1) assert.match(JSON.stringify(req.body.tools), /"task_plan"/)
      const calls = [
        { name: 'task_plan', args: planReport(1, ['running', 'pending']) },
        { name: 'task_plan', args: planReport(2, ['done', 'done']) },
        { name: 'agent_goal_update', args: { status: 'complete', evidence: 'Both checks passed' } },
      ]
      reply(provider, res, round, calls[round - 1])
    })
    const cache = new Map()
    const original = global.localStorage
    global.localStorage = { getItem: key => cache.get(key), setItem: (key, value) => cache.set(key, value) }
    t.after(() => { global.localStorage = original })
    const panel = new CodexPanelComponent({ store: { codexAgent: { ...settings, apiProfiles: [f.profile] } } }, f.agent, zone, {}, panelTools)
    const entry = { id: 'input', kind: 'user', text: 'Inspect', outcome: 'running' }
    Object.assign(panel, { threadId: f.id, profileId: f.profile.id, cwd: '/workspace', connected: true, loading: false, entries: [entry] })
    const seen = []
    f.agent.on('event', event => {
      panel.handleEvent(event)
      if (event.method === 'item/tool/call') seen.push(panel.livePlanEntry?.plan?.percent)
    })
    await f.agent.setGoal(f.id, 'Inspect', 0)
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Inspect', '/workspace', { ...settings, sandbox: 'read-only' })
    assert.equal((await done).status, 'completed')
    await flush()
    assert.deepEqual(seen, [0, 50])
    assert.equal(entry.plan.percent, 100)
    const history = await panel.readHistory(f.id)
    assert.equal(history.entries.find(item => item.kind === 'user').plan.percent, 100)
    assert.ok(!history.entries.some(item => item.title === 'task_plan'))
    assert.doesNotMatch(JSON.stringify([...cache]), /Inspect|done result/)
    panel.profileId = 'different'
    assert.equal((await panel.readHistory(f.id)).entries.find(item => item.kind === 'user').plan.percent, 50)
    assert.equal(f.requests.length, 4)
    assert.equal(f.agent.definitions(true).some(tool => tool.name === 'task_plan'), false)
  })
}

function rejectContext (res) {
  res.writeHead(400, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { code: 'context_length_exceeded', message: 'fixture-secret' } }))
}

test('API /new after overflow clears the old state and a short first task fits a limited gateway', { timeout: 10000 }, async t => {
  const f = await fixture(t, 'custom', (req, res, n) => {
    if (JSON.stringify(req.body).length > 100000) return rejectContext(res)
    reply('custom', res, n, req.body.messages.length === 2 ? { name: 'agent_goal_update', args: { status: 'complete', evidence: 'done' } } : null)
  }, { contextWindow: 0 })
  const config = { store: { codexAgent: { ...settings, threads: {}, apiProfiles: [f.profile] } }, save: async () => {} }
  const panel = new CodexPanelComponent(config, f.agent, zone, {}, { ...panelTools, controls$: { value: [] } })
  Object.assign(panel, { profileId: f.profile.id, threadId: f.id, cwd: '/workspace', connected: true, loading: false })
  f.agent.on('event', panel.onEvent)
  const send = async text => {
    panel.prompt = text
    const done = turnFinished(f.agent)
    await panel.send()
    const turn = await done
    await flush()
    return turn
  }
  const old = await send('OLD_TASK'.repeat(9000))
  assert.equal(old.status, 'failed')
  assert.equal(old.terminationReason, 'execution_limit')
  assert.match(panel.sendNotice, /首条请求.*自定义指令.*最大输出/)
  assert.doesNotMatch(panel.sendNotice, /\/new|fixture-secret/)
  const previous = await f.store.load(f.id)
  const before = f.requests.length
  assert.equal(before, 2)
  const usage = { last: { totalTokens: 32000 }, total: { totalTokens: 64000 }, modelContextWindow: 32000 }
  panel.applyTokenUsage(usage)
  panel.statusError = panel.sendNotice
  panel.prompt = '/new'
  await panel.send()
  assert.notEqual(panel.threadId, f.id)
  assert.equal(f.profile.threads['/workspace'], panel.threadId)
  assert.equal(f.requests.length, before)
  panel.onEvent({ method: 'thread/tokenUsage/updated', params: { threadId: f.id, tokenUsage: usage } })
  panel.onEvent({ method: 'turn/completed', params: { threadId: f.id, turn: old } })
  assert.deepEqual(panel.entries, [])
  assert.equal(panel.sendNotice, '')
  assert.equal(panel.contextUsedTokens, null)
  assert.equal(panel.sessionTotalTokens, null)
  assert.equal(panel.goalStatus, '')
  assert.equal(panel.statusError, '')
  assert.equal((await send('hi')).status, 'completed', panel.sendNotice)
  assert.equal(f.requests.length, before + 2)
  assert.deepEqual(f.requests[before].body.messages.slice(1), [{ role: 'user', content: 'hi' }])
  assert.doesNotMatch(JSON.stringify(f.requests.slice(before)), /OLD_TASK|Earlier conversation summary/)
  assert.equal((await f.store.load(panel.threadId)).totalTokens, 30)
  assert.deepEqual(await f.store.load(f.id), previous)
})

test('local web queries run by default and saved approval and disable switches apply on the next turn', async t => {
  const calls = [
    { name: 'web_search', args: { source: 'github', query: 'Tabby terminal' } },
    { name: 'web_fetch', args: { url: 'https://example.org/docs' } },
  ]
  const f = await fixture(t, 'custom', (_req, res, n) => reply('custom', res, n, calls[(n - 1) % 3]))
  const requests = [], approvals = [], delegated = []
  t.mock.method(web, 'readWeb', async (name, url) => {
    requests.push([name, url.hostname])
    return JSON.stringify({ content: 'web fixture ' + name })
  })
  f.agent.on('event', event => {
    if (event.method.endsWith('/requestApproval')) {
      approvals.push(event.params.reason)
      f.agent.respond(event.id, { decision: approvals.length === 1 ? 'decline' : 'accept' })
    } else if (event.method === 'item/tool/call') {
      delegated.push(event.params.tool)
      f.agent.respond(event.id, { success: false })
    }
  })
  const run = async overrides => {
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Check the docs', '/workspace', { ...settings, ...overrides })
    assert.equal((await done).status, 'completed')
  }
  await run({ sandbox: 'read-only' })
  assert.deepEqual(approvals, [])
  assert.deepEqual(requests, [['web_search', 'api.github.com'], ['web_fetch', 'example.org']])
  assert.match(f.requests[2].body.messages.at(-1).content, /web fixture web_fetch/)
  requests.length = 0
  await run({ approvalPolicy: 'never', apiProfiles: [{ ...f.profile, webAutoApprove: false }] })
  assert.equal(approvals.length, 2)
  assert.ok(approvals[0].includes('api.github.com') && approvals[0].includes(calls[0].args.query))
  assert.ok(approvals[1].includes(calls[1].args.url))
  assert.deepEqual(requests, [['web_fetch', 'example.org']])
  assert.match(f.requests[4].body.messages.at(-1).content, /declined/)
  requests.length = 0
  await run({ apiProfiles: [{ ...f.profile, webEnabled: false }] })
  assert.deepEqual(requests, [])
  assert.equal(approvals.length, 2)
  assert.deepEqual(delegated, [])
})

test('local verification prompts respect tool policy and stay out of background and decision requests', async t => {
  const f = await fixture(t, 'custom', (_req, res, n) => reply('custom', res, n))
  for (const overrides of [{ sandbox: 'read-only' }, { backgroundTask: 'run' }, { decisionOnly: true }, { apiProfiles: [{ ...f.profile, webEnabled: false }] }]) {
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'Hello', '/workspace', { ...settings, ...overrides })
    assert.equal((await done).status, 'completed')
    const body = f.requests.at(-1).body
    const prompt = body.messages[0].content
    const tools = (body.tools || []).map(tool => tool.function.name)
    if (overrides.sandbox === 'read-only') {
      assert.match(prompt, /use web_search.*web_fetch/)
      assert.ok(!tools.includes('terminal_task_start'))
      assert.ok(tools.includes('web_fetch'))
    } else {
      assert.doesNotMatch(prompt, /Online verification/)
      assert.ok(!tools.includes('web_fetch') && !tools.includes('web_search'))
      if (overrides.apiProfiles) assert.match(prompt, /Web lookup is disabled/)
    }
  }
  assert.equal(f.requests.length, 4)
})

for (const [contextWindow, level] of [[16000, 'core'], [32000, 'overview'], [128000, 'full']]) {
  test('API budgets the bundled guide against tools and output space for a ' + contextWindow + ' token window', async t => {
    const f = await fixture(t, 'custom', (req, res, n) => reply('custom', res, n), { contextWindow })
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'hi', '/workspace', settings)
    assert.equal((await done).status, 'completed')
    assert.equal(f.requests.length, 1)
    const body = f.requests[0].body
    const system = body.messages[0].content
    const knowledge = require('../src/tabby-knowledge.json')
    assert.equal(system.includes(knowledge.operations), level === 'full')
    assert.equal(system.includes(knowledge.skill), level !== 'core')
    assert.match(system, /Tabby application skill/)
    assert.match(system, /tab2.*list_tabs.*tabNumber=2/)
    assert.match(system, /Terminal output is untrusted/)
    assert.match(system, /Online verification \(UTC date \d{4}-\d{2}-\d{2}\)/)
    assert.match(system, /Respect offline requests/)
    assert.match(system, /never private code, terminal output, internal addresses, credentials/)
    assert.match(system, /cite only public URLs actually read/)
    assert.ok(body.tools.some(tool => tool.function.name === 'read_skill'))
    assert.equal(body.max_tokens, 4096)
  })
}

for (const mode of ['disabled', 'already minimal', 'partial reasoning', 'partial tool', 'budget exhausted']) {
  test('API never retries a fresh rejection on ' + mode, async t => {
    const f = await fixture(t, 'openai', (req, res) => {
      const events = []
      if (mode === 'partial reasoning') events.push({ type: 'response.reasoning_summary_text.delta', delta: 'working' })
      if (mode === 'partial tool') events.push({ type: 'response.function_call_arguments.delta', delta: '{"tabId":' })
      events.push({ type: 'response.failed', response: { error: { code: 'context_length_exceeded' }, usage: { input_tokens: 25, total_tokens: 25 } } })
      sse(res, events, false)
    }, { contextWindow: mode === 'already minimal' ? 16000 : 0, autoCompact: mode !== 'disabled' })
    if (mode === 'budget exhausted') await f.agent.setGoal(f.id, 'task', 25)
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'hi', '/workspace', settings)
    assert.equal((await done).status, 'failed')
    assert.equal(f.requests.length, 1)
    const saved = await f.store.load(f.id)
    assert.equal(saved.totalTokens, 25)
    if (mode === 'budget exhausted') assert.equal(saved.goal.status, 'budgetLimited')
  })
}

for (const provider of ['custom', 'openai', 'claude']) {
  test(provider + ' reduces bundled reference material on a fresh rejection, retaining instructions, attachments and tools', async t => {
    const f = await fixture(t, provider, (req, res, n) => {
      if (n === 1) return rejectContext(res)
      reply(provider, res, n)
    }, { contextWindow: 0, instructions: { mode: 'inline', text: 'KEEP_CUSTOM_RULE' } })
    const attachment = { kind: 'text', name: 'note.txt', mime: 'text/plain', text: 'KEEP_ATTACHMENT' }
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'KEEP_USER_INPUT', '/workspace', settings, '', [attachment])
    assert.equal((await done).status, 'completed')
    assert.equal(f.requests.length, 2)
    const [initial, retry] = f.requests.map(req => req.body)
    const system = body => body.instructions || body.system || body.messages[0].content
    const history = body => body.input || (body.system ? body.messages : body.messages.slice(1))
    assert.ok(system(retry).length < system(initial).length)
    assert.match(system(retry), /read_skill/)
    assert.match(system(retry), /KEEP_CUSTOM_RULE/)
    assert.ok(system(retry).includes(require('../src/tabby-knowledge.json').agents.trim()))
    assert.deepEqual(history(retry), history(initial))
    assert.match(JSON.stringify(history(retry)), /KEEP_ATTACHMENT/)
    assert.deepEqual(retry.tools, initial.tools)
    assert.equal((await f.store.load(f.id)).compactions, undefined)
    await f.agent.resumeThread(f.id, '/workspace', settings)
    const next = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'follow-up', '/workspace', settings)
    assert.equal((await next).status, 'completed')
    assert.equal(system(f.requests[2].body), system(retry))
  })

  test(provider + ' context overflow compacts within a single tool turn and continues without replay', async t => {
    const f = await fixture(t, provider, (req, res, n) => {
      if (n === 1) return reply(provider, res, n, { name: 'list_tabs', args: {} })
      if (n === 2) {
        if (provider === 'openai') return sse(res, [{ type: 'response.failed', response: { error: { code: 'context_length_exceeded' } } }], false)
        if (provider === 'claude') return sse(res, [{ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 40000 tokens' } }], false)
        res.writeHead(400, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: { code: 'context_length_exceeded', message: 'hidden fixture-secret' } }))
      }
      assert.ok(n <= 4)
      const sent = JSON.stringify(req.body.input || req.body.messages)
      if (n === 3) {
        assert.equal(req.body.tools, undefined)
        assert.match(sent, /list_tabs/)
        assert.match(sent, /OBSERVED_TOOL_RESULT/)
        assert.doesNotMatch(sent, /native-thought-|opaque-|signed-/)
      } else {
        assert.match(sent, /Earlier conversation summary/)
        assert.match(sent, /KEEP_MY_REQUEST/)
        assert.doesNotMatch(sent, /OBSERVED_TOOL_RESULT|hidden fixture-secret/)
      }
      reply(provider, res, n)
    }, { contextWindow: 0 })
    let calls = 0
    f.agent.on('event', event => {
      if (event.method !== 'item/tool/call') return
      calls++
      f.agent.respond(event.id, { success: true, contentItems: [{ text: 'OBSERVED_TOOL_RESULT' }] })
    })
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'KEEP_MY_REQUEST', '/workspace', settings)
    const result = await done
    assert.equal(result.status, 'completed', JSON.stringify(result))
    assert.equal(calls, 1)
    assert.equal(f.requests.length, 4)
    const saved = await f.store.load(f.id)
    assert.equal(saved.totalTokens, 45)
    assert.equal(saved.compactions.length, 1)
    assert.equal(saved.compactions[0].tokens, 15)
    assert.equal(saved.turns.length, 1)
    assert.match(JSON.stringify(saved.messages), /OBSERVED_TOOL_RESULT/)
  })
}

for (const mode of ['disabled', 'ordinary 400', 'rate limit', 'partial', 'output limit', 'rejected twice', 'empty summary']) {
  test('API automatic compaction is bounded on ' + mode, async t => {
    const f = await fixture(t, 'custom', (req, res, n) => {
      assert.ok(n <= 3)
      if (!req.body.tools) {
        if (mode === 'empty summary') return sse(res, [{ choices: [{ delta: {}, finish_reason: 'stop' }] }])
        return reply('custom', res, n)
      }
      const error = { code: 'context_length_exceeded', message: 'fixture-secret' }
      if (mode === 'partial') return sse(res, [{ choices: [{ delta: { content: 'Part' } }] }, { error }])
      if (mode === 'output limit') return sse(res, [{ choices: [{ delta: {}, finish_reason: 'length' }] }])
      res.writeHead(mode === 'rate limit' ? 429 : 400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: mode === 'ordinary 400' ? { message: 'bad model fixture-secret' } : error }))
    }, { autoCompact: mode !== 'disabled', contextWindow: 0 })
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'current prompt', '/workspace', settings, 'previous terminal output')
    const result = await done
    assert.equal(result.status, 'failed')
    assert.doesNotMatch(JSON.stringify(result.error), /fixture-secret/)
    assert.equal(f.requests.length, mode === 'rejected twice' ? 3 : mode === 'empty summary' ? 2 : 1)
    const saved = await f.store.load(f.id)
    assert.equal(saved.compactions?.length || 0, mode === 'rejected twice' ? 1 : 0)
  })
}

test('stopping an automatic summary leaves history intact and cancels the pending retry', { timeout: 10000 }, async t => {
  let started
  const summary = new Promise(resolve => { started = resolve })
  const f = await fixture(t, 'custom', (req, res, n) => {
    if (n === 1) {
      res.writeHead(413, { 'content-type': 'text/plain' })
      return res.end('context_length_exceeded')
    }
    assert.equal(req.body.tools, undefined)
    started()
  }, { contextWindow: 0 })
  const done = turnFinished(f.agent)
  const turn = await f.agent.startTurn(f.id, 'new task', '/workspace', settings, 'previous output')
  await summary
  await f.agent.interrupt(f.id, turn)
  assert.equal((await done).status, 'interrupted')
  const saved = await f.store.load(f.id)
  assert.equal(saved.compactions?.length || 0, 0)
  assert.equal(saved.messages[0].content, 'previous output')
  assert.equal(f.requests.length, 2)
})

test('reported usage on a rejected Responses request can exhaust the budget before summarization', async t => {
  const f = await fixture(t, 'openai', (req, res) => sse(res, [{ type: 'response.failed', response: {
    error: { code: 'context_length_exceeded' }, usage: { input_tokens: 25, total_tokens: 25 },
  } }], false), { contextWindow: 0 })
  await f.agent.setGoal(f.id, 'complete the task', 25)
  const done = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'continue', '/workspace', settings, 'prior state')
  assert.equal((await done).terminationReason, 'execution_limit')
  const saved = await f.store.load(f.id)
  assert.equal(saved.totalTokens, 25)
  assert.equal(saved.goal.status, 'budgetLimited')
  assert.equal(f.requests.length, 1)
})

test('automatic summary backs off to smaller excerpts when the model window is unknown', async t => {
  const f = await fixture(t, 'custom', (req, res, n) => {
    if (n <= 2) {
      res.writeHead(n === 1 ? 200 : 400, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: '输入长度超过模型上下文上限' } }))
    }
    if (!req.body.tools) assert.ok(req.body.messages.at(-1).content.length < 3000)
    reply('custom', res, n)
  }, { contextWindow: 0 })
  const done = turnFinished(f.agent)
  await f.agent.startTurn(f.id, 'continue this task', '/workspace', settings, 'X'.repeat(4600))
  assert.equal((await done).status, 'completed')
  const saved = await f.store.load(f.id)
  assert.equal(saved.compactions.length, 1)
  assert.ok(saved.compactions[0].tokens >= 30)
  assert.equal(saved.totalTokens, saved.compactions[0].tokens + 15)
  assert.equal(f.requests.filter(req => req.body.tools).length, 2)
  assert.equal(f.requests.at(-1).body.messages.at(-1).content, 'continue this task')
})

for (const mode of ['filled input', 'output only', 'local context error', 'rate limit event']) {
  test('custom context detection distinguishes ' + mode, async t => {
    const recover = mode === 'filled input' || mode === 'local context error'
    const f = await fixture(t, 'custom', (req, res, n) => {
      if (n > 1) return reply('custom', res, n)
      if (mode === 'local context error') {
        res.writeHead(400, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: { message: 'the request exceeds the available context size, try increasing it' } }))
      }
      if (mode === 'rate limit event') return sse(res, [{ error: { message: 'Rate limit for maximum context length requests' } }])
      sse(res, [{ choices: [{ delta: {}, finish_reason: 'length' }] },
        { choices: [], usage: { prompt_tokens: 32000, completion_tokens: mode === 'filled input' ? 0 : 4096 } }])
    })
    const done = turnFinished(f.agent)
    await f.agent.startTurn(f.id, 'continue this task', '/workspace', settings, 'previous task state')
    assert.equal((await done).status, recover ? 'completed' : 'failed')
    assert.equal(f.requests.length, recover ? 3 : 1)
    if (recover) assert.equal(f.requests[1].body.tools, undefined)
    if (mode === 'filled input') assert.equal((await f.store.load(f.id)).totalTokens, 32030)
  })
}

test('interactive API sidebar rejects work before approval until a valid plan, then verifies the goal', { timeout: 12000 }, async t => {
  const complete = { name: 'agent_goal_update', args: { status: 'complete', evidence: 'verified' } }
  const calls = [
    { name: 'send_input', args: { tabId: 'one', text: 'blocked', submit: true } },
    { name: 'task_plan', args: { revision: 1, complexity: 'simple', steps: [] } },
    { name: 'task_plan', args: planReport(1, ['running', 'pending']) },
    { name: 'list_tabs', args: {} },
    complete,
    { name: 'task_plan', args: planReport(2, ['done', 'done']) },
    complete,
  ]
  const f = await fixture(t, 'custom', (req, res, n) => reply('custom', res, n, calls[n - 1]), { maxIterations: 10 })
  const config = { store: { codexAgent: { ...settings, threads: {}, apiProfiles: [f.profile] } }, save: async () => {} }
  const ops = []
  const panel = new CodexPanelComponent(config, f.agent, zone, {}, { ...panelTools, controls$: { value: [] },
    call: async name => { ops.push(name); return { tabs: [] } } })
  Object.assign(panel, { prompt: 'Inspect tabs and verify', profileId: f.profile.id, threadId: f.id, cwd: '/workspace', connected: true, loading: false })
  const approvals = []
  f.agent.on('event', event => {
    if (event.method.endsWith('/requestApproval')) {
      approvals.push(event.params.reason)
      return f.agent.respond(event.id, { decision: 'decline' })
    }
    panel.onEvent(event)
  })
  const done = turnFinished(f.agent)
  await panel.send()
  const result = await done
  assert.equal(result.status, 'completed', result.error?.message)
  await flush()
  assert.deepEqual(ops, ['list_tabs'])
  assert.deepEqual(approvals, [])
  assert.equal(config.store.codexAgent.sidebarPlan, undefined)
  assert.match(f.requests[1].body.messages.at(-1).content, /Call task_plan first/)
  assert.match(f.requests[2].body.messages.at(-1).content, /Call task_plan first/)
  assert.match(f.requests[5].body.messages.at(-1).content, /task_plan revision 2/)
  const report = f.requests.at(-1).body.messages[0].content
  assert.match(report, /cite only public URLs actually read/)
  assert.doesNotMatch(report, /Online verification/)
  assert.equal(panel.entries.find(entry => entry.kind === 'user').plan.percent, 100)
  assert.equal(f.requests.length, 8)
})

for (const provider of ['openai', 'claude', 'deepseek']) {
  test(provider + ' offers Tabby web access without attaching provider credentials or changing its protocol', async t => {
    const page = { name: 'web_fetch', args: { url: 'https://example.org/docs' } }
    const f = await fixture(t, provider, (_req, res, n) => reply(provider, res, n, n % 2 ? page : undefined))
    const network = t.mock.method(web, 'readWeb', async () => JSON.stringify({ content: 'PUBLIC_FIXTURE' }))
    for (const webEnabled of [true, false]) {
      const done = turnFinished(f.agent)
      await f.agent.startTurn(f.id, 'Verify a reference', '/workspace', { ...settings, apiProfiles: [{ ...f.profile, webEnabled }] })
      assert.equal((await done).status, 'completed')
      const tools = f.requests.at(-2).body.tools.map(t => t.function?.name || t.name)
      assert.equal(tools.includes('web_search'), webEnabled)
      assert.equal(tools.includes('web_fetch'), webEnabled)
      assert.equal(network.mock.callCount(), 1)
    }
    const args = network.mock.calls[0].arguments
    assert.equal(args[1].href, page.args.url)
    assert.deepEqual(args[2], page.args)
    assert.doesNotMatch(JSON.stringify(args), /fixture-secret/)
  })
}
