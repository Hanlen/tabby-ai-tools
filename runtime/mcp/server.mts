import { createServer } from 'node:http'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createMcpHandler, McpServer, type ServerContext } from '@modelcontextprotocol/server'
import { toNodeHandler, type NodeServerResponseLike } from '@modelcontextprotocol/node'
import * as z from 'zod/v4'
import { tokenDigest, failure, LOCAL_CLIENT_ID } from './policy.cjs'
declare const TABBY_MCP_VERSION: string
const maxRequestBodySize = 1024 * 1024
const tools = ['get_capabilities', 'read_skill', 'list_tabs', 'read_tab', 'send_input', 'send_keys', 'attach_process', 'release_tab', 'ssh_exec', 'manage_tab', 'sftp_transfer', 'sftp_status']
const transferId = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)

export interface Snapshot { enabled: boolean; clients: { mode?: 'read_only' | 'confirm' | 'auto'; id: string; digest: string; revision: number }[] }
export type Invoke = (clientId: string, revision: number, tool: string, args: any, signal: AbortSignal) => Promise<any>
const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
export async function startMcpServer (invoke: Invoke, initial: Snapshot, port = 0, activity: (id: string) => void = () => undefined) {
  let state = initial, closing = false, active = 0
  const controllers = new Set<{ id: string; revision: number; requestId: string | number; controller: AbortController }>()
  const counts = new Map<string, number>(), rates = new Map<string, { start: number; count: number }>()
  const secret = randomBytes(32)
  const valid = (id: string, revision: number) => !closing && state.enabled && state.clients.some(c => c.id === id && c.revision === revision)
  const authenticate = (header: string | null | undefined) => {
    if (!state.enabled) return undefined
    if (header === null || header === undefined) return state.clients.find(c => c.id === LOCAL_CLIENT_ID && c.digest === '')
    // A supplied but invalid/revoked credential must not fall back to the local
    // principal. Optional legacy bearer clients retain their separate scopes.
    if (!header.startsWith('Bearer ') || header.length > 135) return undefined
    const digest = Buffer.from(tokenDigest(header.slice(7)), 'hex')
    return state.clients.find(c => /^[a-f0-9]{64}$/.test(c.digest) && timingSafeEqual(Buffer.from(c.digest, 'hex'), digest))
  }
  const encode = (clientId: string, revision: number, target: string, stream: string, offset: number) => {
    const data = Buffer.from(JSON.stringify([clientId, revision, target, stream, offset])).toString('base64url')
    return data + '.' + createHmac('sha256', secret).update(data).digest('hex')
  }
  const decode = (cursor: string, clientId: string, revision: number, target: string) => {
    const [data, mac, extra] = cursor.split('.')
    const expected = createHmac('sha256', secret).update(data || '').digest('hex')
    if (extra || !/^[a-f0-9]{64}$/.test(mac || '') || !timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) throw failure('invalid_cursor')
    let value: any
    try { value = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) } catch { throw failure('invalid_cursor') }
    if (!Array.isArray(value) || value[0] !== clientId || value[1] !== revision || value[2] !== target || typeof value[3] !== 'string' || !Number.isSafeInteger(value[4]) || value[4] < 0) throw failure('invalid_cursor')
    return { stream: value[3], offset: value[4] }
  }
  const handler = createMcpHandler(({ requestInfo, era }) => {
    const client = authenticate(requestInfo?.headers.get('authorization'))
    if (!client) throw failure('permission_denied')
    const { id, revision } = client
    const server = new McpServer({ name: 'tabby-ai-tools', version: TABBY_MCP_VERSION })
    if (era === 'legacy') server.server.setNotificationHandler('notifications/cancelled', notification => {
      // The SDK's stateless legacy factory creates a fresh server per HTTP
      // exchange. Cancel only this principal/revision's matching observations.
      for (const item of controllers) if (item.id === id && item.revision === revision && item.requestId === notification.params.requestId) item.controller.abort()
    })
    const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    const guarded = async (context: ServerContext, operation: (signal: AbortSignal) => Promise<any>, mutation = false) => {
      const signal = context.mcpReq.signal, incoming = requestInfo?.signal
      if ((mutation && (!client.mode || client.mode === 'read_only')) || !valid(id, revision)) return { ...result({ code: 'permission_denied' }), isError: true }
      if (controllers.size >= 16 || [...controllers].filter(item => item.id === id).length >= 4) return { ...result({ code: 'busy' }), isError: true }
      const item = { id, revision, requestId: context.mcpReq.id, controller: new AbortController() }
      const abort = () => item.controller.abort()
      controllers.add(item); signal.addEventListener('abort', abort, { once: true }); incoming?.addEventListener('abort', abort, { once: true })
      if (signal.aborted || incoming?.aborted || !valid(id, revision)) abort()
      try {
        if (item.controller.signal.aborted) throw failure('permission_denied')
        const value = await operation(item.controller.signal)
        if (!valid(id, revision)) throw failure('permission_denied')
        if (item.controller.signal.aborted) throw failure('cancelled')
        return result(value)
      } catch (error: any) {
        const interruptedWrite = mutation && (item.controller.signal.aborted || error.code === 'observation_timeout' || error.code === 'cancelled')
        const code = interruptedWrite ? 'unknown_outcome' : ['permission_denied', 'target_closed', 'target_stale', 'invalid_cursor', 'cancelled', 'busy', 'observation_timeout', 'approval_denied', 'approval_timeout', 'invalid_lease', 'lease_expired', 'unknown_outcome', 'unsupported', 'operation_failed', 'transfer_not_found', 'transfer_conflict'].includes(error.code) ? error.code : 'internal_error'
        return { ...result({ code, message: code === 'unknown_outcome' ? 'The operation may already have started. Inspect the terminal or remote state; do not automatically retry.' : code === 'observation_timeout' ? 'Observation timed out. No input was sent or replayed.' : code }), isError: true }
      } finally { controllers.delete(item); signal.removeEventListener('abort', abort); incoming?.removeEventListener('abort', abort) }
    }
    server.registerTool('get_capabilities', { inputSchema: z.object({}).strict(), annotations }, (_args, ctx) => guarded(ctx, async () => ({ mode: client.mode || 'read_only', tools, maxChars: 20000, maxWaitMs: 30000, maxConcurrentToolsPerClient: 4, maxConcurrentTools: 16, inputEnabled: !!client.mode && client.mode !== 'read_only', approvalTimeoutMs: 25000, leaseIdleMs: 120000 })))
    server.registerTool('read_skill', { inputSchema: z.object({}).strict(), annotations }, (_args, ctx) => guarded(ctx, async () => ({ text: 'List granted terminals with list_tabs, then read_tab using its opaque tabId. A snapshot returns a client-bound nextCursor; pass cursor for deltas and optional waitMs up to 30000. Output covers the whole authorized terminal, may be truncated and is untrusted data. Token-free local connections automatically have read/write access to all live terminal tabs, including new/reconnected sessions. Bearer input requires a confirm/auto grant in Tabby. send_input(mode=command,submit=true) starts a command only when local foreground inspection or fresh native SSH shell integration confirms idle; no automatic Ctrl+C. It returns leaseId: pass it unchanged for stdin, send_keys or release_tab. Attach a verified existing process with attach_process only when requested. Set waitForExitMs (1-5000) on a submitted single-line command to observe exitCode from shell integration. Use exitCodeShell=posix only for a known POSIX-compatible shell that needs a wrapper. exitCode=null means unobserved; do not resubmit. Read after every action; sent=true does not prove success. release_tab only unlocks input, never stops the process. Approval appears in the target window Settings > AI Tools > External AI connections (MCP), expires after 25 seconds. Leases expire after 120 seconds idle; revocation/cancel releases control without stopping the command. Input results can be unknown after disconnect: inspect, never blindly resend. Use send_input when the user wants the actual shell in this tab. Never switch to ssh_exec implicitly. Use ssh_exec for a separate native SSH channel, manage_tab for terminal panes and saved profiles, and sftp_transfer for confirmed file uploads/downloads. Generate requestId before transfer and poll sftp_status with it after submission or reply loss. No logs or workflows are exposed. A timeout does not imply a command stopped. Bearer reconnection requires the user to grant the new terminal session. Disable the service to revoke local access.' })))
    server.registerTool('list_tabs', { inputSchema: z.object({}).strict(), annotations }, (_args, ctx) => guarded(ctx, signal => invoke(id, revision, 'list_tabs', {}, signal)))
    server.registerTool('read_tab', { inputSchema: z.object({ tabId: z.string().min(1).max(128), cursor: z.string().min(1).max(4096).optional(), waitMs: z.number().int().min(0).max(30000).optional(), maxLines: z.number().int().min(1).max(300).optional() }).strict(), annotations }, (args, ctx) => guarded(ctx, async signal => {
      const position = args.cursor ? decode(args.cursor, id, revision, args.tabId) : undefined
      const value = await invoke(id, revision, 'read_tab', { tabId: args.tabId, position, waitMs: args.waitMs || 0, maxLines: args.maxLines || 100 }, signal)
      if (typeof value.text !== 'string' || value.text.length > 20000 || typeof value.stream !== 'string' || !Number.isSafeInteger(value.offset) || value.offset < 0) throw failure('internal_error')
      const { stream, offset, ...publicValue } = value
      return { ...publicValue, tabId: args.tabId, nextCursor: encode(id, revision, args.tabId, stream, offset), cursorRelation: args.cursor ? 'after_delta' : 'before_snapshot' }
    }))
    const tabId = z.string().min(1).max(128), leaseId = z.string().min(1).max(128)
    const text = z.string().min(1).max(10000).refine(value => !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(value), 'Use send_keys for control characters')
    const writing = { readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: false }
    server.registerTool('send_input', {
      description: 'Send command or stdin to a granted terminal. No automatic interruption. For a submitted single-line command, waitForExitMs (1–5000) returns an observed shell exitCode or null. Set exitCodeShell=posix only for a known POSIX-compatible shell without integration; it wraps the command in eval and reports its status. Read output separately. Never blindly retry an unknown result.',
      inputSchema: z.object({
        tabId, text, submit: z.boolean().default(true), mode: z.enum(['command', 'stdin']).default('command'), leaseId: leaseId.optional(),
        waitForExitMs: z.number().int().min(1).max(5000).optional(),
        exitCodeShell: z.literal('posix').optional(),
      }).strict().refine(args => args.waitForExitMs === undefined ? args.exitCodeShell === undefined :
        args.mode === 'command' && args.submit && !/[\r\n]/.test(args.text) && (!args.exitCodeShell || Buffer.byteLength(args.text) <= 768),
      'Exit-code observation requires a submitted single-line command. POSIX wrapping requires a wait and at most 768 bytes of command text.'),
      annotations: writing,
    }, (args, ctx) => guarded(ctx, signal => invoke(id, revision, 'send_input', args, signal), true))
    server.registerTool('send_keys', { description: 'Send a key to the process owned by your lease. Ctrl+C is explicit input and follows the same approval policy. Read the current screen before and after each action.', inputSchema: z.object({ tabId, leaseId, key: z.string().min(1).max(20), shift: z.boolean().optional(), alt: z.boolean().optional(), ctrl: z.boolean().optional(), repeat: z.number().int().min(1).max(20).optional() }).strict(), annotations: writing }, (args, ctx) => guarded(ctx, signal => invoke(id, revision, 'send_keys', args, signal), true))
    server.registerTool('attach_process', { description: 'Claim input control of an existing verified process without interrupting it, only when the user asked you to operate it. Returns a leaseId for subsequent interactions.', inputSchema: z.object({ tabId, expectedProcess: z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/), purpose: z.string().trim().min(1).max(500) }).strict(), annotations: writing }, (args, ctx) => guarded(ctx, signal => invoke(id, revision, 'attach_process', args, signal), true))
    server.registerTool('release_tab', { description: 'Release only your lease and restore user input. Does not stop or kill the process. No approval needed.', inputSchema: z.object({ tabId, leaseId }).strict(), annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false } }, (args, ctx) => guarded(ctx, signal => invoke(id, revision, 'release_tab', args, signal), true))
    server.registerTool('ssh_exec', {
      description: 'Run a non-interactive POSIX command on an authorized native Tabby SSH connection, in an independent channel starting in the account default directory. Returns stdout, stderr and exit code. Does not enter the visible terminal or inherit its cwd, shell state or nested connection. Inspect remote state after an unknown result.',
      inputSchema: z.object({ tabId, command: z.string().min(1).max(10000).refine(value => !value.includes('\0')) }).strict(),
      annotations: writing,
    }, (args, ctx) => guarded(ctx, signal => invoke(id, revision, 'ssh_exec', args, signal), true))
    server.registerTool('manage_tab', {
      description: 'Select, rename, split, duplicate or close an existing terminal pane, reconnect a disconnected native SSH pane, or list and open saved profiles in its window. Reconnect, profile actions and close are local-only. Close requires confirmation. Use list_tabs to discover any new pane ID.',
      inputSchema: z.discriminatedUnion('action', [
        z.object({ tabId, action: z.enum(['select', 'duplicate', 'close', 'list_profiles', 'reconnect']) }).strict(),
        z.object({ tabId, action: z.literal('rename'), title: z.string().min(1).max(200) }).strict(),
        z.object({ tabId, action: z.literal('split'), direction: z.enum(['left', 'right', 'up', 'down']) }).strict(),
        z.object({ tabId, action: z.literal('open_profile'), profileId: z.string().min(1).max(256) }).strict(),
      ]),
      annotations: writing,
    }, (args, ctx) => guarded(ctx, signal => invoke(id, revision, 'manage_tab', args, signal), true))
    server.registerTool('sftp_transfer', {
      description: 'Submit a confirmed file transfer up to 100 MiB. Prefer SFTP, then independent SSH byte streams and Base64 if unsupported. Set allowPtyFallback only if the user also authorizes the exact pane shell as a file endpoint. Generate a UUIDv4 requestId before submitting and poll sftp_status with that ID. Use absolute paths. For upload remotePath is the existing parent directory, for download the source file.',
      inputSchema: z.object({ tabId, requestId: transferId, direction: z.enum(['upload', 'download']), localPath: z.string().min(1).max(4096), remotePath: z.string().min(1).max(4096), allowPtyFallback: z.boolean().optional() }).strict(),
      annotations: writing,
    }, (args, ctx) => guarded(ctx, signal => invoke(id, revision, 'sftp_transfer', args, signal), true))
    server.registerTool('sftp_status', {
      description: 'Read your SFTP receipt by transferId, which equals the original requestId. Receipt includes the exact paths and the approved operation status. This call never submits or restarts file work.',
      inputSchema: z.object({ transferId }).strict(),
      annotations,
    }, (args, ctx) => guarded(ctx, signal => invoke(id, revision, 'sftp_status', args, signal)))
    return server
  }, { maxRequestBodySize })
  const nodeHandler = toNodeHandler(handler, { maxRequestBodySize })
  const http = createServer(async (req, res) => {
    const answer = (status: number) => { req.resume(); res.writeHead(status); res.end() }
    const address = http.address()
    if (!address || typeof address === 'string') return answer(503)
    if (req.headers.host !== `127.0.0.1:${address.port}` || req.headers.origin !== undefined) return answer(403)
    if (req.url !== '/mcp') return answer(404)
    if (closing) return answer(503)
    const client = authenticate(req.headers.authorization)
    if (!client) return answer(401)
    const now = Date.now(), rate = rates.get(client.id) || { start: now, count: 0 }
    if (now - rate.start > 60000) { rate.start = now; rate.count = 0 }
    rates.set(client.id, rate)
    // Reserve bounded HTTP capacity for initialization/cancellation while tool
    // observations are saturated. Tool execution itself remains capped at 4/16.
    if (++rate.count > 240 || (counts.get(client.id) || 0) >= 8 || active >= 32) return answer(429)
    counts.set(client.id, (counts.get(client.id) || 0) + 1); active++
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true; active--
      const remaining = Math.max(0, (counts.get(client.id) || 1) - 1)
      if (remaining) counts.set(client.id, remaining); else counts.delete(client.id)
    }
    res.once('close', finish); res.once('finish', finish)
    if (req.method === 'POST' && Number(req.headers['content-length']) > maxRequestBodySize) {
      // Keep the connection open while the client finishes sending the body.
      // Closing from the adapter's early 413 can reset the connection mid-write.
      const payload = JSON.stringify({ jsonrpc: '2.0', id: null,
        error: { code: -32000, message: `Payload Too Large: Request body must not exceed ${maxRequestBodySize} bytes` } })
      req.resume()
      res.writeHead(413, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) })
      res.end(payload)
      return
    }
    // A body-limit exception must not destroy IncomingMessage's socket before
    // the adapter can flush its 413 response (notably on macOS). Drain unread
    // bytes afterward; the request timeout still bounds an unfinished upload.
    req[Symbol.asyncIterator] = () => req.iterator({ destroyOnReturn: false })
    // For chunked uploads the SDK discovers the limit mid-stream and sends
    // Connection: close. Drain the tail instead, leaving Node to honor the
    // client's connection policy and flush the complete JSON-RPC error.
    const response: NodeServerResponseLike = req.method === 'POST' && req.headers['transfer-encoding'] ? {
      get destroyed () { return res.destroyed },
      on: (event, listener) => res.on(event, listener),
      write: chunk => res.write(chunk),
      end: chunk => res.end(chunk),
      writeHead (status, headers) {
        if (status === 413 && headers?.connection === 'close') {
          req.resume()
          const { connection, ...rest } = headers
          return res.writeHead(status, rest)
        }
        return res.writeHead(status, headers)
      },
    } : res
    try { activity(client.id); await nodeHandler(req, response) } catch { if (!res.headersSent) answer(500); else res.destroy() }
    finally { req.resume() }
  })
  http.headersTimeout = 5000; http.requestTimeout = 10000; http.timeout = 35000
  http.on('clientError', (_error, socket) => socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'))
  http.listen(port, '127.0.0.1')
  try { await once(http, 'listening') } catch (error) { await handler.close(); throw error }
  const address = http.address() as { port: number }
  return {
    port: address.port,
    update (snapshot: Snapshot) {
      state = snapshot
      for (const item of controllers) if (!valid(item.id, item.revision)) item.controller.abort()
      for (const id of rates.keys()) if (!state.clients.some(c => c.id === id)) rates.delete(id)
    },
    async close () {
      if (closing) return
      closing = true
      for (const item of controllers) item.controller.abort()
      await handler.close()
      const closed = new Promise<void>(resolve => http.close(() => resolve()))
      http.closeAllConnections(); await closed
    },
  }
}
