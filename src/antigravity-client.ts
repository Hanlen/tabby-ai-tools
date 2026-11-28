import { spawn, ChildProcessWithoutNullStreams } from 'child_process'
import { spawn as spawnWindowsLauncher } from 'cross-spawn'
import * as os from 'os'
import * as path from 'path'
import * as readline from 'readline'
import { executableFile, environmentValue, normalizeExecutable, ExecutableContext } from './codex-executable'
import { terminateCodexProcess } from './codex-process'
import { redactMemory } from './task-memory'

const protocolVersion = 1
const clientInfo = { name: 'tabby-ai-tools', version: require('../package.json').version as string }

/** Resolve the user's own Antigravity CLI (`agy`); never download a binary or read credentials. */
export function resolveAntigravityExecutable (configured = '', context: ExecutableContext = {}): string {
  const windows = (context.platform || process.platform) === 'win32'
  const paths = context.paths || (windows ? path.win32 : path.posix)
  const env = context.env || process.env
  const home = context.home || os.homedir()
  const cwd = context.cwd || process.cwd()
  let command = normalizeExecutable(configured) || 'agy'
  if (/^~[/\\]/.test(command)) command = paths.join(home, command.slice(2))
  const explicit = paths.isAbsolute(command) || /[/\\]/.test(command)
  const extensions = windows && !paths.extname(command) ? ['.exe', '.cmd', '.bat', '.com'] : ['']
  const directories = (environmentValue(env, 'PATH', windows) || '').split(windows ? ';' : ':').filter(Boolean)
  if (command === 'agy') directories.push(
    paths.join(home, '.local', 'bin'),
    paths.dirname(process.execPath),
    ...(windows
      ? [paths.join(environmentValue(env, 'APPDATA', true) || paths.join(home, 'AppData', 'Roaming'), 'npm')]
      : ['/opt/homebrew/bin', '/usr/local/bin', paths.join(home, '.npm-global', 'bin')]),
  )
  const candidates = explicit
    ? [paths.resolve(cwd, command)]
    : directories.flatMap(directory => extensions.map(extension => paths.resolve(cwd, normalizeExecutable(directory), command + extension)))
  for (const candidate of candidates) {
    try { executableFile(candidate, context); return candidate } catch { /* Try the next installation. */ }
  }
  throw new Error('找不到 Antigravity CLI（agy）；请先安装官方 CLI，或在 Settings → AI Tools → Antigravity 中填写有效的可执行文件路径。')
}

export interface AcpInitializeResult {
  protocolVersion: number
  agentInfo?: { name?: string; version?: string }
  agentCapabilities?: Record<string, any>
}

interface AcpSelectValue { value: string; name: string; description?: string }
interface AcpSelectOption {
  id: string
  category?: string
  type: 'select'
  currentValue: string
  options: (AcpSelectValue | { options: AcpSelectValue[] })[]
}

export interface AcpSessionResult {
  sessionId?: string
  configOptions?: AcpSelectOption[]
  models?: {
    currentModelId?: string
    availableModels: { modelId: string; name: string; description?: string }[]
  }
}

export function acpSelectOption (session: AcpSessionResult, category: 'model' | 'thought_level'): AcpSelectOption | undefined {
  return session?.configOptions?.find(option => option.type === 'select' && (option.category === category || option.id === category))
}

export function acpSelectValues (option?: AcpSelectOption): AcpSelectValue[] {
  return (option?.options || []).flatMap(value => 'options' in value ? value.options : [value])
}

export interface AcpClientOptions {
  executable: string
  cwd: string
  env?: NodeJS.ProcessEnv
  args?: string[]
  onNotification?: (method: string, params: any) => void
  onPermissionRequest?: (params: any) => string | null | undefined
}

/** Minimal JSON-RPC 2.0 stdio client for `agy acp --stdio`. */
export class AntigravityAcpClient {
  private child: ChildProcessWithoutNullStreams
  private lines: readline.Interface
  private nextId = 0
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private closed = false
  private stopping?: Promise<void>
  private stderr = ''

  constructor (private options: AcpClientOptions) {
    const launch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(options.executable) ? spawnWindowsLauncher : spawn
    this.child = launch(options.executable, ['acp', '--stdio', ...(options.args || [])], {
      cwd: options.cwd,
      env: options.env || process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
    }) as ChildProcessWithoutNullStreams
    this.child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk.toString('utf8')).slice(-8000) })
    this.child.stdin.on('error', (error: NodeJS.ErrnoException) => { if (!this.closed && error.code !== 'EPIPE') this.failAll(error) })
    this.child.on('error', error => this.failAll(error))
    this.child.once('close', (code, signal) => {
      this.closed = true
      this.failAll(new Error(`Antigravity ACP 退出（${code ?? signal}）${this.stderr.trim() ? `：${redactMemory(this.stderr.trim(), 1000)}` : ''}`))
    })
    this.lines = readline.createInterface({ input: this.child.stdout })
    this.lines.on('line', line => this.receive(line))
  }

  private failAll (error: Error): void {
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error) }
    this.pending.clear()
  }

  private send (message: object): void {
    if (this.closed || !this.child.stdin.writable) return
    this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  private receive (line: string): void {
    if (!line.trim()) return
    let message: any
    try { message = JSON.parse(line) } catch { return }
    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) pending.reject(new Error(redactMemory(String(message.error.message || 'Antigravity ACP error'), 2000)))
      else pending.resolve(message.result)
      return
    }
    if (message.method && message.id !== undefined) {
      // Only session-scoped Tabby MCP tools pass through ACP permission checks;
      // Tabby's own MCP tool handlers enforce sandbox and user approval policy.
      if (message.method === 'session/request_permission') {
        let optionId: string | null | undefined
        try { optionId = this.options.onPermissionRequest?.(message.params) } catch { optionId = undefined }
        this.send({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            outcome: typeof optionId === 'string' && optionId
              ? { outcome: 'selected', optionId }
              : { outcome: 'cancelled' },
          },
        })
      } else {
        this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not supported' } })
      }
      return
    }
    if (message.method) this.options.onNotification?.(message.method, message.params)
  }

  async initialize (): Promise<AcpInitializeResult> {
    const info = await this.request('initialize', { protocolVersion, clientInfo, clientCapabilities: {} }, 15000)
    if (info?.protocolVersion !== protocolVersion) throw new Error('Antigravity ACP 需要协议版本 1')
    return info
  }

  request (method: string, params: any = {}, timeoutMs = 120000): Promise<any> {
    if (this.closed || !this.child.stdin.writable) return Promise.reject(new Error('Antigravity ACP 进程不可用'))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Antigravity ACP 请求超时（${method}）`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify (method: string, params: any = {}): void {
    this.send({ jsonrpc: '2.0', method, params })
  }

  close (): Promise<void> {
    if (this.stopping) return this.stopping
    this.lines.close()
    this.failAll(new Error('Antigravity ACP 已关闭'))
    this.stopping = terminateCodexProcess(this.child, { closed: this.closed }).catch(() => undefined)
    return this.stopping
  }
}

export async function inspectAntigravity (configured: string, cwd: string, signal: AbortSignal | undefined, check: 'initialize' | 'authentication' | 'models' = 'initialize'): Promise<{ executable: string; info: AcpInitializeResult; session?: AcpSessionResult }> {
  if (signal?.aborted) throw new Error('请求已停止')
  const executable = resolveAntigravityExecutable(configured, { cwd })
  const client = new AntigravityAcpClient({ executable, cwd })
  const abort = () => { void client.close() }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const info = await client.initialize()
    if (signal?.aborted) throw new Error('请求已停止')
    if (check === 'initialize') return { executable, info }
    // The handshake also succeeds when logged out. Authenticated sessions
    // provide the catalog without sending a prompt or registering tools.
    const capabilities = info.agentCapabilities?.sessionCapabilities
    if (check === 'authentication' && capabilities?.list) {
      const page = await client.request('session/list', { cwd }, 15000)
      if (!Array.isArray(page?.sessions)) throw new Error('Antigravity ACP 会话列表返回无效响应')
      return { executable, info }
    }
    const session: AcpSessionResult = await client.request('session/new', { cwd, mcpServers: [] }, 15000)
    if (typeof session?.sessionId !== 'string' || !session.sessionId) throw new Error('Antigravity ACP 未返回有效的会话 ID')
    if (capabilities?.close) {
      await client.request('session/close', { sessionId: session.sessionId }, 3000).catch(() => undefined)
    }
    return { executable, info, session }
  } finally {
    signal?.removeEventListener('abort', abort)
    await client.close()
  }
}
