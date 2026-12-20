#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const scenarioFile = path.join(__dirname, 'scenario.json')
const scenario = fs.existsSync(scenarioFile) ? JSON.parse(fs.readFileSync(scenarioFile, 'utf8')) : {}
const captureFile = path.join(__dirname, 'capture.json')
const catalogReads = path.join(__dirname, 'catalog-reads.log')
const captured = {
  args: process.argv.slice(2),
  env: {
    CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS: process.env.CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS,
    CODEBUDDY_DEFER_TOOL_LOADING: process.env.CODEBUDDY_DEFER_TOOL_LOADING,
    WORKBUDDY_LOGIN_MARKER: process.env.WORKBUDDY_LOGIN_MARKER,
  },
  calls: [],
  prompts: [],
  cancelled: [],
  clientReplies: [],
}
const systemPromptIndex = captured.args.indexOf('--system-prompt-file')
if (systemPromptIndex >= 0) {
  const filename = captured.args[systemPromptIndex + 1]
  const system = fs.readFileSync(filename, 'utf8')
  captured.systemIncludesInstructions = system.includes('Use the tabby MCP tools for Tabby terminal operations.')
  captured.systemIncludesTaskReport = ['机器访问记录', '关键资源访问记录', '自主发现的目标', '操作结果',
    '只要实际访问了关键资源', '只有本次任务实际访问了至少一个用户未直接指明的 Tab'].every(label => system.includes(label))
  captured.systemRequestsFinalAnswer = system.includes('When the user\'s task ends, give a final answer')
  captured.reporting = system.startsWith('Give the user a final answer in their language for the entire task')
  captured.systemMode = fs.statSync(filename).mode & 0o777
}
const save = () => fs.writeFileSync(captureFile, JSON.stringify(captured, null, 2))
save()

if (scenario.rejectSettingsFlag && captured.args.includes('--settings')) {
  console.error("error: unknown option '--settings'")
  process.exit(2)
}
if (scenario.exitBeforeInit) {
  console.error(scenario.exitMessage || 'fatal startup crash')
  process.exit(1)
}

const send = msg => process.stdout.write(JSON.stringify(msg) + '\n')

let sessionCounter = 0
let speed = 'default'
let currentModel = scenario.defaultModel || 'custom-local:tabby-smoke'
let currentThought = scenario.defaultThought || 'enabled'
let tabbyMcp = null

const configOptions = () => [
  ...(scenario.speed ? [{ id: 'service_tier', type: 'select', currentValue: speed, options: [{ value: 'default' }, { value: 'priority' }] }] : []),
  {
    id: 'model',
    category: 'model',
    type: 'select',
    currentValue: currentModel,
    options: [
      { value: 'custom-local:tabby-smoke', name: 'Tabby Smoke Local' },
      { value: 'glm-4.7-workbuddy', name: 'GLM 4.7 WorkBuddy' },
      ...(scenario.extraModel ? [{ value: scenario.extraModel, name: scenario.extraModel }] : []),
    ],
  },
  ...(scenario.noThoughtOption ? [] : [{
    id: 'thought_level',
    category: 'thought_level',
    type: 'select',
    currentValue: scenario.alternateModelThought && currentModel === 'glm-4.7-workbuddy' ? 'adaptive' : currentThought,
    options: scenario.alternateModelThought && currentModel === 'glm-4.7-workbuddy' ? [{ value: 'adaptive', name: 'Adaptive' }] : [
      { value: 'enabled', name: 'Enabled' },
      { value: 'disabled', name: 'Disabled' },
    ],
  }]),
  { id: 'mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
  { id: 'sandbox', category: 'sandbox', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
]

const legacyModels = () => ({
  currentModelId: currentModel,
  availableModels: [
    { modelId: 'custom-local:tabby-smoke', name: 'Tabby Smoke Local' },
    { modelId: 'legacy-model-b', name: 'Legacy Model B' },
  ],
})

const sessionPayload = () => scenario.legacyModelsOnly
  ? { models: legacyModels() }
  : { configOptions: configOptions() }

const rl = readline.createInterface({ input: process.stdin })
let promptId
let promptSessionId
let pendingPermissions = 0
let permissionChecks = scenario.permissionChecks

async function callTabbyMcp (name, args) {
  const headers = { 'Content-Type': 'application/json', ...Object.fromEntries((tabbyMcp.headers || []).map(h => [h.name, h.value])) }
  const response = await fetch(tabbyMcp.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  return response.json()
}

rl.on('line', async line => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (!msg.method) {
    captured.clientReplies.push(msg)
    save()
    if (msg.id === 'report-permission') {
      if (scenario.reportReply) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: promptSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: scenario.reportReply } } } })
      send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 } } })
      return
    }
    if (permissionChecks && typeof msg.id === 'string' && msg.id.startsWith('perm-')) {
      const check = permissionChecks.find(item => item.id === msg.id)
      if (check?.mcpCall && msg.result?.outcome?.outcome === 'selected') {
        const mcpReply = await callTabbyMcp(check.mcpCall.name, check.mcpCall.arguments)
        captured.mcpReplies = captured.mcpReplies || []
        captured.mcpReplies.push({ id: msg.id, reply: mcpReply })
        save()
      }
      pendingPermissions--
      if (pendingPermissions === 0) {
        const reply = scenario.reply ?? '## Task result\n\nPermission flow done.'
        if (reply) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: promptSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } })
        send({ jsonrpc: '2.0', id: promptId, result: { stopReason: scenario.stopReason || 'end_turn', ...(scenario.usage ? { usage: scenario.usage } : {}) } })
      }
    }
    return
  }

  captured.calls.push({ method: msg.method, params: msg.params })
  save()

  if (msg.method === 'initialize') {
    const result = {
      protocolVersion: scenario.protocolVersion ?? 1,
      ...(scenario.agentInfo ? { agentInfo: scenario.agentInfo } : {}),
      agentCapabilities: {
        loadSession: scenario.loadSession ?? true,
        mcpCapabilities: { http: scenario.httpMcp ?? true, sse: true },
        promptCapabilities: { image: scenario.imageSupport ?? true, embeddedContext: true },
        metaPromptSupport: true,
        multitaskSupport: false,
        sessionCapabilities: {
          ...(scenario.resumeCapability ? { resume: {} } : {}),
          ...(scenario.closeCapability ? { close: {} } : {}),
        },
      },
    }
    send({ jsonrpc: '2.0', id: msg.id, result })
  } else if (['session/new', 'session/load', 'session/resume'].includes(msg.method) && scenario.loggedIn === false) {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      error: {
        code: -32000,
        message: scenario.authMessage || 'Please login to WorkBuddy first',
        data: { category: 'auth' },
      },
    })
  } else if (msg.method === 'session/new' && scenario.nonAuthRpcError) {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      error: {
        code: -32000,
        message: 'Internal workspace failure',
        data: { category: 'internal' },
      },
    })
  } else if (msg.method === 'session/new') {
    tabbyMcp = (msg.params.mcpServers || []).find(server => server.name === 'tabby') || null
    if (!(msg.params.mcpServers || []).length) {
      fs.appendFileSync(catalogReads, 'new\n')
    }
    const sessionId = 'wb-session-' + (++sessionCounter)
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId, ...sessionPayload() } })
  } else if (['session/load', 'session/resume'].includes(msg.method)) {
    tabbyMcp = (msg.params.mcpServers || []).find(server => server.name === 'tabby') || null
    if (scenario.replayHistory) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed history chunk' } } } })
    }
    if (scenario.mcpBeforePrompt && tabbyMcp) {
      captured.prePromptMcp = await callTabbyMcp('list_tabs', {})
      save()
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: scenario.wrongResumeId || msg.params.sessionId, ...sessionPayload() } })
  } else if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'service_tier' && !scenario.rejectSpeed) speed = msg.params.value
    if (msg.params.configId === 'model' && !scenario.keepModel) currentModel = msg.params.value
    if (msg.params.configId === 'thought_level') currentThought = msg.params.value
    send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: configOptions() } })
  } else if (msg.method === 'session/set_model') {
    currentModel = msg.params.modelId
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
  } else if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
  } else if (msg.method === 'session/prompt') {
    captured.prompts.push(msg.params)
    promptId = msg.id
    promptSessionId = msg.params.sessionId
    save()
    if (scenario.crashOnPrompt) {
      process.exit(1)
    }
    if (scenario.authErrorOnPrompt) {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Session expired', data: { category: 'auth' } } })
      return
    }
    if (scenario.promptError) {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'Internal error', data: scenario.promptError } })
      return
    }
    if (captured.reporting) {
      send({ jsonrpc: '2.0', id: 'report-permission', method: 'session/request_permission', params: {
        sessionId: promptSessionId,
        toolCall: { name: 'mcp__tabby__read_tab', kind: 'other' },
        options: [{ optionId: 'allow', kind: 'allow_once' }],
      } })
      return
    }
    if (scenario.hangPrompt) return
    if (scenario.callToolAndHang && tabbyMcp) {
      callTabbyMcp(scenario.callToolAndHang.name, scenario.callToolAndHang.arguments).then(reply => {
        captured.hangToolReply = reply
        save()
      }).catch(() => undefined)
      return
    }
    if (scenario.crossSessionUpdate) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'other-session-id', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'foreign session text' } } } })
    }
    if (scenario.goalContinuationChecks && msg.params.prompt[0].text.includes('The current goal is still active. Continue from the latest observed results')) {
      permissionChecks = scenario.goalContinuationChecks
    }
    if (permissionChecks) {
      if (scenario.preamble) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: scenario.preamble } } } })
      pendingPermissions = permissionChecks.length
      for (const check of permissionChecks) {
        send({
          jsonrpc: '2.0',
          id: check.id,
          method: 'session/request_permission',
          params: {
            sessionId: check.sessionId ?? msg.params.sessionId,
            toolCall: check.toolCall,
            options: check.options ?? [
              { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'deny', name: 'Reject', kind: 'reject_once' },
            ],
          },
        })
      }
      return
    }
    for (const update of scenario.contextUpdates || []) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'usage_update', ...update } } })
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking...' } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: scenario.reply || 'WorkBuddy ACP reply' } } } })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: scenario.stopReason || 'end_turn', ...(scenario.usage ? { usage: scenario.usage } : {}) } })
  } else if (msg.method === 'session/cancel') {
    captured.cancelled.push(msg.params)
    save()
    if (scenario.hangPrompt && !scenario.ignoreCancel && msg.params.sessionId === promptSessionId) {
      send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } })
    }
  }
})
