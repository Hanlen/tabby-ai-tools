// Offline CLI simulator: exercises real pipes and HTTP MCP without model requests.
const fs = require('node:fs')
const path = require('node:path')
const scenario = JSON.parse(fs.readFileSync(path.join(__dirname, 'scenario.json'), 'utf8'))
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log(scenario.version || '2.1.100 (Claude Code)'); process.exit(0) }
const flags = ['--settings', '--tools', '--strict-mcp-config', '--setting-sources', '--disable-slash-commands', '--append-system-prompt-file', '--include-partial-messages', '--system-prompt-snapshot', '--no-session-persistence', '--system-prompt', '--max-turns', '--safe-mode', '--disallowedTools', '--effort', '--input-format']
if (args[0] === '--help') {
  if (scenario.countHelp) { const counter = path.join(__dirname, 'help-count.json'); fs.writeFileSync(counter, JSON.stringify((fs.existsSync(counter) ? JSON.parse(fs.readFileSync(counter, 'utf8')) : 0) + 1)) }
  console.log(flags.filter(flag => flag !== scenario.missingFlag && flag !== scenario.hiddenFlag).join('\n')); process.exit(0) }
if (args.length === 2 && args[0] === '-p' && ['--append-system-prompt-file', '--max-turns'].includes(args[1])) {
  const [flag, value] = args[1] === '--max-turns' ? ['--max-turns', 'turns'] : ['--append-system-prompt-file', 'file']
  console.error(scenario.missingFlag === flag ? `error: unknown option '${flag}'` : `error: option '${flag} <${value}>' argument missing`)
  process.exit(1)
}
if (args[0] === 'auth') {
  if (args[1] === 'login' && scenario.requireLoginCache) {
    fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true })
    fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-claude-login' } }))
  }
  if (scenario.captureEnvironment) fs.writeFileSync(path.join(__dirname, 'auth-environment.json'), JSON.stringify({ configDir: process.env.CLAUDE_CONFIG_DIR, apiKeyPresent: !!process.env.ANTHROPIC_API_KEY }))
  let loggedIn = scenario.loggedIn !== false
  if (scenario.requireLoginCache) {
    try { loggedIn = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, '.credentials.json'))).claudeAiOauth.accessToken === 'fixture-claude-login' }
    catch { loggedIn = false }
  }
  console.log(JSON.stringify({ loggedIn, authMethod: 'claude.ai' })); process.exit(loggedIn ? 0 : 1)
}
const flag = name => args[args.indexOf(name) + 1]
const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
;(async () => {
  if (scenario.invocations) {
    const counter = path.join(__dirname, 'invocations.json')
    const index = fs.existsSync(counter) ? JSON.parse(fs.readFileSync(counter, 'utf8')) : 0
    Object.assign(scenario, scenario.invocations[Math.min(index, scenario.invocations.length - 1)])
    fs.writeFileSync(counter, JSON.stringify(index + 1))
  }
  let input = ''
  for await (const part of process.stdin) input += part
  if (scenario.classify) {
    fs.writeFileSync(path.join(__dirname, 'capture.json'), JSON.stringify({ args, input, configDir: process.env.CLAUDE_CONFIG_DIR }))
    if (scenario.classifyError) {
      // Like the official CLI: --output-format json prints the error result, then exits 1.
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: scenario.classifyError, usage: { input_tokens: 12, output_tokens: 0 } }))
      process.exitCode = 1
      return
    }
    emit({ type: 'result', subtype: 'success', is_error: false, result: '{"complexity":"hard"}', usage: { input_tokens: 12, output_tokens: 3 } })
    return
  }
  const config = JSON.parse(fs.readFileSync(flag('--mcp-config'), 'utf8')).mcpServers.tabby
  const capture = { args, input, pid: process.pid, config, configDir: process.env.CLAUDE_CONFIG_DIR, system: fs.readFileSync(flag('--append-system-prompt-file'), 'utf8'), calls: [] }
  const save = () => fs.writeFileSync(path.join(__dirname, 'capture.json'), JSON.stringify(capture))
  save()
  if (scenario.authenticationError) {
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '401 Unauthorized: OAuth token has expired' })
    process.exitCode = 1
    return
  }
  if (scenario.hang) { setInterval(() => {}, 1000); return }
  if (scenario.badJson) { process.stdout.write('{broken json\n'); setInterval(() => {}, 1000); return }
  const rpc = async (method, params) => {
    const response = await fetch(config.url, { method: 'POST', headers: { ...config.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: capture.calls.length, method, params }) })
    const value = await response.json()
    capture.calls.push({ method, params, response: value })
    save()
    return value.result
  }
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } })
  const { tools } = await rpc('tools/list')
  if (scenario.textNotice) process.stdout.write('A newer Claude Code version is available.\n')
  emit({ type: 'system', subtype: 'init', session_id: flag(args.includes('--resume') ? '--resume' : '--session-id') })
  const usage = { input_tokens: 12, cache_read_input_tokens: 3, output_tokens: 2 }
  const first = { id: 'msg1', model: 'claude-first', usage }
  if (!scenario.aggregateOnlyUsage) {
    emit({ type: 'stream_event', event: { type: 'message_start', message: first } })
    emit({ type: 'assistant', message: first })
    emit({ type: 'assistant', message: first }) // Duplicate must not double charge.
  }
  if (scenario.probe) {
    const confirm = tools.find(tool => tool.name === 'confirm')
    await rpc('tools/call', { name: 'confirm', arguments: { nonce: confirm.inputSchema.properties.nonce.enum[0] } })
  }
  if (scenario.preamble) emit({ type: 'stream_event', event: { delta: { type: 'text_delta', text: scenario.preamble } } })
  for (const operation of scenario.tools || []) {
    const pending = rpc('tools/call', { name: operation.name, arguments: operation.arguments || {} })
    if (scenario.exitDuringTool) { setTimeout(() => process.exit(0), 100); await new Promise(() => {}) }
    await pending
  }
  if (scenario.contextUsage) {
    const last = { id: 'msg2', model: 'claude-fallback', usage: { input_tokens: 25, cache_read_input_tokens: 5, cache_creation_input_tokens: 2, output_tokens: 0 } }
    emit({ type: 'stream_event', event: { type: 'message_start', message: last } })
    emit({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 3 } } })
    emit({ type: 'assistant', message: first }) // Late duplicate of an earlier model call.
    emit({ type: 'assistant', parent_tool_use_id: 'tool-parent', message: { id: 'subagent', model: 'claude-first', usage } })
  }
  emit({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Verified ' } } })
  emit({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'result' } } })
  if (scenario.noResult) { process.exitCode = scenario.exitCode || 0; return }
  emit({ type: 'result', subtype: scenario.resultSubtype || (scenario.resultError ? 'error_during_execution' : 'success'), is_error: !!scenario.resultError,
    result: scenario.resultError ? (scenario.resultDetail ?? 'Usage limit reached') : 'Verified result',
    usage: scenario.contextUsage ? { input_tokens: 37, cache_read_input_tokens: 8, cache_creation_input_tokens: 2, output_tokens: 5 } : usage,
    modelUsage: scenario.modelUsage,
    session_id: scenario.wrongSession ? '00000000-0000-0000-0000-000000000000' : flag(args.includes('--resume') ? '--resume' : '--session-id') })
  // The official CLI exits 1 after printing an error result.
  process.exitCode = scenario.resultError ? 1 : scenario.exitCode || 0
})().catch(error => { console.error(error.message); process.exitCode = 1 })
