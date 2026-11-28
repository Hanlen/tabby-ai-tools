#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const scenarioFile = path.join(__dirname, 'scenario.json')
const scenario = fs.existsSync(scenarioFile) ? JSON.parse(fs.readFileSync(scenarioFile, 'utf8')) : {}
const captureFile = path.join(__dirname, 'capture.json')
const catalogReads = path.join(__dirname, 'catalog-reads.log')
const captured = { calls: [], prompts: [], cancelled: [], clientReplies: [] }
const save = () => fs.writeFileSync(captureFile, JSON.stringify(captured, null, 2))
const send = msg => process.stdout.write(JSON.stringify(msg) + '\n')

let sessionCounter = 0
let currentModel = 'gemini-default'
let currentEffort = 'medium'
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
    { id: 'model', type: 'select', category: 'model', currentValue: currentModel, options: [{ value: 'gemini-default', name: 'Default' }, { value: 'gemini-3-pro', name: 'Gemini 3 Pro' }, ...(scenario.extraModel ? [{ value: scenario.extraModel, name: scenario.extraModel }] : [])] },
    { id: 'thought_level', type: 'select', category: 'thought_level', currentValue: currentEffort, options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
  ],
})
const rl = readline.createInterface({ input: process.stdin })
let promptId
rl.on('line', async line => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (!msg.method) {
    captured.clientReplies.push(msg)
    save()
    if (msg.id === 'permission') send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } })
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
          sessionCapabilities: { close: {}, ...(scenario.noListCapability ? {} : { list: {} }) },
        },
      },
    })
  } else if (['session/list', 'session/new'].includes(msg.method) && scenario.loggedIn === false) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } })
  } else if (msg.method === 'session/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessions: [] } })
  } else if (msg.method === 'session/new') {
    if (!msg.params.mcpServers.length) {
      fs.appendFileSync(catalogReads, 'new\n')
      if (scenario.delayCatalog) await new Promise(resolve => setTimeout(resolve, 400))
    }
    const sessionId = 'agy-session-' + (++sessionCounter)
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId, ...sessionOptions() } })
  } else if (msg.method === 'session/load') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params.sessionId, ...sessionOptions() } })
  } else if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'model') {
      if (msg.params.value === 'gemini-3-pro' || msg.params.value === 'gemini-3-pro-high') currentModel = 'gemini-3-pro'
      if (msg.params.value === 'gemini-3-pro-high') currentEffort = 'high'
    } else if (msg.params.configId === 'thought_level') currentEffort = msg.params.value
    send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: sessionOptions().configOptions } })
  } else if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
  } else if (msg.method === 'session/prompt') {
    captured.prompts.push(msg.params)
    save()
    if (scenario.requestPermission) {
      promptId = msg.id
      send({ jsonrpc: '2.0', id: 'filesystem', method: 'fs/read_text_file', params: {} })
      send({ jsonrpc: '2.0', id: 'permission', method: 'session/request_permission', params: {
        options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
      } })
      return
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'checking...' } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: scenario.reply || 'Antigravity ACP reply' } } } })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { totalTokens: 42 } } })
  } else if (msg.method === 'session/cancel') {
    captured.cancelled.push(msg.params)
    save()
  }
})
