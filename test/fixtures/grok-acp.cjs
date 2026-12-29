// Minimal transcript of the Grok Build stdio transport. Do not log bridge URLs or headers.
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const file = name => path.join(__dirname, name)
const scenario = JSON.parse(fs.readFileSync(file('scenario.json'), 'utf8'))
const record = event => fs.appendFileSync(file('events.jsonl'), JSON.stringify(event) + '\n')
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
const reply = (id, result) => send({ id, result })
const fail = (id, code, message) => send({ id, error: { code, message } })
let sessionId, bridge, promptId
let model = 'default', effort = 'high'
function catalog () {
  return {
    models: { currentModelId: model, availableModels: [
      { modelId: 'default', name: 'Default' },
      { modelId: 'another', name: 'Another', _meta: { reasoningEfforts: [{ id: 'low', label: 'Low' }] } },
    ] },
    configOptions: [
      { id: 'model', type: 'select', currentValue: model, options: [{ value: 'default', name: 'Default' }, { value: 'another', name: 'Another' }] },
      { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: effort, options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }] },
    ],
  }
}
const update = (update, id = sessionId) => send({ method: 'session/update', params: { sessionId: id, update } })
const chunk = text => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
async function mcp (method, params) {
  const response = await fetch(bridge.url, {
    method: 'POST', headers: { ...Object.fromEntries(bridge.headers.map(h => [h.name, h.value])), 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return (await response.json()).result
}
function finish () {
  update(chunk('foreign'), 'other')
  update(chunk('完成'))
  update({ sessionUpdate: 'usage_update', used: 230, size: 8192 })
  reply(promptId, { stopReason: scenario.stop || 'end_turn', _meta: { sessionId }, usage: { totalTokens: 42 } })
}
async function handle ({ id, method, params, result }) {
  if (method === 'initialize') {
    record({ method, args: process.argv.slice(2) })
    reply(id, { protocolVersion: 1, _meta: { grokShell: true, agentVersion: 'fixture' }, agentCapabilities: {
      mcpCapabilities: { http: !scenario.noHttp }, promptCapabilities: { image: true }, loadSession: true,
      sessionCapabilities: { close: {}, resume: scenario.load ? undefined : {} },
    } })
  } else if (['session/new', 'session/load', 'session/resume'].includes(method)) {
    bridge = params.mcpServers[0]
    sessionId = params.sessionId || randomUUID()
    record({ method, sessionId, profile: params._meta.agentProfile, withTools: !!bridge, rules: params._meta.rules.includes('tabby__') })
    if (scenario.signedOut) return fail(id, -32000, 'Authentication required')
    if (bridge) {
      const { tools } = await mcp('tools/list', {})
      record({ tools: tools.map(t => t.name) })
      update(chunk('old reply'))
      update({ sessionUpdate: 'available_commands_update', _meta: { tools: scenario.unsafe ? ['run_terminal_command'] : ['search_tool', 'use_tool'] } })
    }
    reply(id, { ...catalog(), sessionId: params.sessionId ? undefined : sessionId,
      _meta: { 'x.ai/sessionDetail': { cwd: params.cwd, sessionId: scenario.mismatch && bridge ? 'other' : sessionId } } })
  } else if (method === 'session/close') reply(id, {})
  else if (method === 'session/set_config_option') {
    record({ method, ...params })
    if (params.configId === 'model') model = params.value
    if (params.configId === 'reasoning_effort') effort = params.value
    reply(id, catalog())
  } else if (method === 'session/prompt') {
    promptId = id
    record({ method, ...params })
    if (scenario.hang) return update(chunk('waiting'))
    if (scenario.error) return fail(id, -32603, 'provider secret')
    if (!scenario.tool) return finish()
    send({ id: 0, method: 'session/request_permission', params: {
      sessionId,
      toolCall: { kind: 'other', toolCallId: 'c1', rawInput: { variant: 'UseTool', tool_name: 'tabby__' + scenario.tool.name },
        _meta: { 'x.ai/requestingSessionId': sessionId, 'x.ai/tool': { name: 'use_tool', namespace: 'grok_build', kind: 'use_tool' } } },
      options: [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'once' }],
    } })
  } else if (method === 'session/cancel') {
    record({ method, ...params })
    reply(promptId, { stopReason: 'cancelled' })
  } else if (id === 0) {
    record({ permission: result.outcome })
    if (result.outcome.optionId === 'once') record({ toolResult: await mcp('tools/call', scenario.tool) })
    finish()
  } else fail(id, -32601, 'unsupported')
}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => handle(JSON.parse(line)).catch(() => process.exit(2)))
