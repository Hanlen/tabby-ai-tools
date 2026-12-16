#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const scenarioFile = path.join(__dirname, 'scenario.json')
const scenario = fs.existsSync(scenarioFile) ? JSON.parse(fs.readFileSync(scenarioFile, 'utf8')) : {}
const captureFile = path.join(__dirname, 'capture.json')
const catalogReads = path.join(__dirname, 'catalog-reads.log')
const promptLog = path.join(__dirname, 'prompts.log')
const captured = { args: process.argv.slice(2), calls: [], prompts: [], cancelled: [], clientReplies: [] }
const pendingCapture = `${captureFile}.${process.pid}.tmp`
const save = () => {
  fs.writeFileSync(pendingCapture, JSON.stringify(captured, null, 2))
  fs.renameSync(pendingCapture, captureFile)
}
if (scenario.noSkipFlag && captured.args.includes('--dangerously-skip-permissions')) {
  save()
  console.error('unknown flag: --dangerously-skip-permissions')
  process.exit(2)
}
const send = msg => process.stdout.write(JSON.stringify(msg) + '\n')

let sessionCounter = 0
let speed = 'standard'
let currentModel = 'gemini-default'
let currentEffort = 'medium'
let tabbyMcp = null
const sessionOptions = () => ({
  models: {
    currentModelId: currentModel + '-' + currentEffort,
    availableModels: [
      { modelId: 'gemini-default-medium', name: 'Default (Medium)' },
      { modelId: 'gemini-3-pro-medium', name: 'Gemini 3 Pro (Medium)' },
      { modelId: 'gemini-3-pro-high', name: 'Gemini 3 Pro (High)' },
    ],
  },
  configOptions: [
    ...(scenario.speed ? [{ id: 'speed', type: 'select', currentValue: speed, options: [{ value: 'standard' }, { value: 'fast' }] }] : []),
    { id: 'model', type: 'select', category: 'model', currentValue: currentModel, options: [{ value: 'gemini-default', name: 'Default' }, { value: 'gemini-3-pro', name: 'Gemini 3 Pro' }, ...(scenario.extraModel ? [{ value: scenario.extraModel, name: scenario.extraModel }] : [])] },
    { id: 'thought_level', type: 'select', category: 'thought_level', currentValue: currentEffort, options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
  ],
})
const rl = readline.createInterface({ input: process.stdin })
let promptId
let promptSessionId
let pendingPermissions = 0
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
    if (msg.id === 'permission') send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } })
    if (scenario.permissionChecks && typeof msg.id === 'string' && msg.id.startsWith('perm-')) {
      const check = scenario.permissionChecks.find(item => item.id === msg.id)
      if (check?.mcpCall && msg.result?.outcome?.outcome === 'selected') {
        const mcpReply = await callTabbyMcp(check.mcpCall.name, check.mcpCall.arguments)
        captured.mcpReplies = captured.mcpReplies || []
        captured.mcpReplies.push({ id: msg.id, reply: mcpReply })
        save()
      }
      pendingPermissions--
      if (pendingPermissions === 0) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: promptSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: scenario.reply || 'Permission flow done.' } } } })
        send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn', usage: { totalTokens: 42 } } })
      }
    }
    return
  }
  captured.calls.push({ method: msg.method, params: msg.params })
  save()
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0', id: msg.id,
      result: {
        protocolVersion: scenario.protocolVersion ?? 1,
        agentInfo: { name: 'Antigravity ACP Fixture', version: '1.5.18-fixture' },
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true },
          sessionCapabilities: { close: {}, ...(scenario.noListCapability ? {} : { list: {} }), ...(scenario.resumeCapability ? { resume: {} } : {}) },
        },
      },
    })
  } else if (['session/list', 'session/new'].includes(msg.method) && scenario.loggedIn === false) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } })
  } else if (msg.method === 'session/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessions: [] } })
  } else if (msg.method === 'session/new') {
    tabbyMcp = (msg.params.mcpServers || []).find(server => server.name === 'tabby') || null
    if (!msg.params.mcpServers.length) {
      fs.appendFileSync(catalogReads, 'new\n')
      if (scenario.delayCatalog) await new Promise(resolve => setTimeout(resolve, 400))
    }
    const sessionId = 'agy-session-' + (++sessionCounter)
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId, ...sessionOptions() } })
  } else if (['session/load', 'session/resume'].includes(msg.method)) {
    tabbyMcp = (msg.params.mcpServers || []).find(server => server.name === 'tabby') || null
    if (scenario.replayHistory) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'historical message' } } } })
    if (scenario.mcpBeforePrompt) {
      captured.prePromptMcp = await callTabbyMcp('list_tabs', {})
      save()
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: scenario.wrongResumeId || msg.params.sessionId, ...sessionOptions() } })
  } else if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'speed' && !scenario.rejectSpeed) speed = msg.params.value
    if (msg.params.configId === 'model') {
      if (msg.params.value === 'gemini-3-pro' || msg.params.value === 'gemini-3-pro-high') currentModel = 'gemini-3-pro'
      if (msg.params.value === 'gemini-3-pro-high') currentEffort = 'high'
    } else if (msg.params.configId === 'thought_level') currentEffort = msg.params.value
    send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: sessionOptions().configOptions } })
  } else if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
  } else if (msg.method === 'session/prompt') {
    captured.prompts.push(msg.params)
    fs.appendFileSync(promptLog, 'prompt\n')
    promptId = msg.id
    promptSessionId = msg.params.sessionId
    save()
    if (scenario.hangPrompt) return
    for (const { sessionId = msg.params.sessionId, ...usage } of scenario.contextUpdates || []) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', ...usage } } })
    }
    if (scenario.crossSessionUpdate) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'foreign-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'foreign message' } } } })
    if (scenario.permissionChecks) {
      pendingPermissions = scenario.permissionChecks.length
      for (const check of scenario.permissionChecks) {
        send({
          jsonrpc: '2.0',
          id: check.id,
          method: 'session/request_permission',
          params: {
            sessionId: check.sessionId ?? msg.params.sessionId,
            toolCall: check.toolCall,
            options: check.options ?? [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          },
        })
      }
      return
    }
    if (scenario.requestPermission) {
      send({ jsonrpc: '2.0', id: 'filesystem', method: 'fs/read_text_file', params: {} })
      send({ jsonrpc: '2.0', id: 'permission', method: 'session/request_permission', params: {
        options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
      } })
      return
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'checking...' } } } })
    const replies = scenario.promptReplies
    const index = replies ? fs.readFileSync(promptLog, 'utf8').split('\n').length - 2 : 0
    for (const { sessionId = promptSessionId, ...update } of scenario.promptToolUpdates?.[index] || []) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', ...update } } })
    }
    const reply = replies?.[Math.min(index, replies.length - 1)] || scenario.reply || 'Antigravity ACP reply'
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { totalTokens: 42 } } })
  } else if (msg.method === 'session/cancel') {
    captured.cancelled.push(msg.params)
    save()
    if (scenario.hangPrompt && msg.params.sessionId === promptSessionId) send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } })
  }
})
