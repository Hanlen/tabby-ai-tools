const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')

const originalLoader = require.extensions['.ts']
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8')
  module._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText, filename)
}
const { AcpClient, AcpRpcError } = require('../src/acp-client.ts')
require.extensions['.ts'] = originalLoader

const server = String.raw`
const readline = require('node:readline')
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const result = (id, value) => send({ id, result: value })
const input = readline.createInterface({ input: process.stdin })
let promptId
input.on('line', line => {
  const message = JSON.parse(line)
  const { id, method, params } = message
  if (id === 'permission') result(promptId, message.result.outcome)
  if (method === 'initialize') {
    result(id, { protocolVersion: params.protocolVersion, agentInfo: { name: process.argv[1] },
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} }, mcpCapabilities: { http: true } },
      seenClientCapabilities: params.clientCapabilities })
  }
  if (method === 'session/prompt') {
    promptId = id
    process.stdout.write('CLI banner\n')
    const frame = Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: params.sessionId, text: '续聊' } }) + '\r\n')
    const split = frame.indexOf(Buffer.from('续')) + 1
    process.stdout.write(frame.subarray(0, split))
    setTimeout(() => {
      process.stdout.write(frame.subarray(split))
      send({ id: 'permission', method: 'session/request_permission', params })
    }, 20)
  }
  if (method === 'auth') send({ id, error: { code: -32000, message: 'Authentication required: private login details' } })
  if (method === 'late') setTimeout(() => result(id, 'late reply'), 200)
  if (method === 'echo') result(id, params)
  if (method === 'oversized') process.stdout.write(Buffer.alloc(16 * 1024 * 1024 + 1, 0x61))
})
`

function start (t, options = {}) {
  const client = new AcpClient({
    executable: process.execPath,
    args: ['-e', server, 'Example CLI'],
    cwd: process.cwd(),
    name: 'Example',
    ...options,
  })
  t.after(() => client.close())
  return client
}

test('ACP transports vendor arguments, negotiates capabilities and reads split UTF-8 frames', async t => {
  const updates = []
  const client = start(t, { onNotification: (method, params) => updates.push({ method, ...params }) })
  const info = await client.initialize({ terminal: false })
  assert.equal(info.agentInfo.name, 'Example CLI')
  assert.deepEqual(info.seenClientCapabilities, { terminal: false })
  assert.deepEqual(info.agentCapabilities.sessionCapabilities, { resume: {} })
  assert.equal(info.agentCapabilities.mcpCapabilities.http, true)
  assert.deepEqual(await client.request('session/prompt', { sessionId: 'thread' }), { outcome: 'cancelled' })
  assert.deepEqual(updates, [{ method: 'session/update', sessionId: 'thread', text: '续聊' }])
})

test('ACP preserves RPC error identity without exposing remote diagnostics by default', async t => {
  const client = start(t)
  await client.initialize()
  await assert.rejects(client.request('auth'), error => {
    assert.ok(error instanceof AcpRpcError)
    assert.equal(error.code, -32000)
    assert.equal(error.method, 'auth')
    assert.equal(error.message, 'Authentication required')
    return true
  })
  assert.deepEqual(await client.request('echo', { alive: true }), { alive: true })
})

test('ACP timeout leaves later requests usable and shutdown is scoped to the owning child', async t => {
  const client = start(t)
  const sibling = start(t)
  await Promise.all([client.initialize(), sibling.initialize()])
  await assert.rejects(client.request('late', {}, 25), /请求超时/)
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.deepEqual(await client.request('echo', { alive: true }), { alive: true })
  const pending = assert.rejects(client.request('never'), /已关闭/)
  const close = client.close()
  assert.equal(client.close(), close)
  await Promise.all([pending, close])
  assert.deepEqual(await sibling.request('echo', { sibling: true }), { sibling: true })
})

test('ACP closes the owned child when stdout exceeds the frame limit', async t => {
  const client = start(t)
  await client.initialize()
  await assert.rejects(client.request('oversized'), /输出行过大/)
  await assert.rejects(client.request('echo'), /输出行过大/)
  await client.close()
})
