import { spawn, ChildProcessWithoutNullStreams } from 'child_process'
import { spawn as spawnWindowsLauncher } from 'cross-spawn'
import { terminateCodexProcess } from './codex-process'
import { redactMemory } from './task-memory'
import { isNativeAuthenticationError } from './cli-auth'
import { ModelContextUsage, tokenCount } from './agent-types'

const protocolVersion = 1
const maxFrameBytes = 16 * 1024 * 1024
const clientInfo = { name: 'tabby-ai-tools', version: require('../package.json').version as string }

export interface AcpInitializeResult {
  protocolVersion: number
  agentInfo?: { name?: string; version?: string }
  authMethods?: { id: string; name: string; description?: string | null }[]
  agentCapabilities?: {
    loadSession?: boolean
    sessionCapabilities?: {
      list?: Record<string, unknown>
      resume?: Record<string, unknown>
      close?: Record<string, unknown>
    }
    mcpCapabilities?: { http?: boolean; sse?: boolean }
    promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean }
    metaPromptSupport?: boolean
    multitaskSupport?: boolean
  }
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

export function acpContextUsage (update: any): ModelContextUsage | undefined {
  if (update?.sessionUpdate !== 'usage_update') return undefined
  const usedTokens = tokenCount(update.used)
  const size = tokenCount(update.size)
  if (usedTokens === undefined || size === undefined) return undefined
  return { usedTokens, windowTokens: size || null }
}

export interface AcpClientOptions {
  executable: string
  cwd: string
  env?: NodeJS.ProcessEnv
  args: string[]
  name: string
  includeRemoteDiagnostics?: boolean
  formatRpcError?: (error: AcpRpcError, data: unknown) => Error
  onNotification?: (method: string, params: any) => void
  onPermissionRequest?: (params: any) => string | null | undefined
}

export class AcpRpcError extends Error {
  constructor (readonly code: number, readonly method: string, message: string, readonly category?: string) {
    super(message)
    this.name = 'AcpRpcError'
  }
}

interface PendingRequest {
  method: string
  resolve: (value: any) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** ACP v1 JSON-RPC over the owned child process. */
export class AcpClient {
  private readonly child: ChildProcessWithoutNullStreams
  private frame: Buffer[] = []
  private frameBytes = 0
  private failure?: Error
  private nextId = 0
  private readonly pending = new Map<number, PendingRequest>()
  private closed = false
  private didSpawn = false
  private stopping?: Promise<void>
  private stderr = ''

  get spawned (): boolean { return this.didSpawn }

  constructor (private readonly options: AcpClientOptions) {
    const launch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(options.executable) ? spawnWindowsLauncher : spawn
    this.child = launch(options.executable, options.args, {
      cwd: options.cwd,
      env: options.env || process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
    }) as ChildProcessWithoutNullStreams
    this.child.once('spawn', () => { this.didSpawn = true })
    this.child.stderr.on('data', chunk => { if (options.includeRemoteDiagnostics) this.stderr = (this.stderr + chunk.toString('utf8')).slice(-8000) })
    this.child.stdin.on('error', error => {
      if (!this.failure && !this.closed) {
        this.failAll(error)
        void this.close().catch(() => undefined)
      }
    })
    this.child.on('error', error => this.failAll(error))
    this.child.once('close', (code, signal) => {
      this.closed = true
      this.failAll(new Error(`${this.options.name} ACP 退出（${code ?? signal}）${this.stderr.trim() ? `：${redactMemory(this.stderr.trim(), 1000)}` : ''}`))
    })
    this.child.stdout.on('data', (chunk: Buffer) => this.receiveChunk(chunk))
    this.child.stdout.once('end', () => {
      if (this.frameBytes && !this.failure) this.parseFrame()
    })
  }

  private failAll (error: Error): void {
    if (this.failure) return
    this.failure = error
    this.frame = []
    this.frameBytes = 0
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error) }
    this.pending.clear()
  }

  private send (message: object): boolean {
    if (this.closed || this.failure || !this.child.stdin.writable) return false
    this.child.stdin.write(JSON.stringify(message) + '\n')
    return true
  }

  private receiveChunk (chunk: Buffer): void {
    for (let start = 0; start < chunk.length && !this.failure;) {
      const newline = chunk.indexOf(10, start)
      const end = newline < 0 ? chunk.length : newline
      this.frameBytes += end - start
      if (this.frameBytes > maxFrameBytes) {
        this.failAll(new Error(`${this.options.name} ACP 输出行过大`))
        void this.close().catch(() => undefined)
        return
      }
      if (end > start) this.frame.push(chunk.subarray(start, end))
      if (newline >= 0) this.parseFrame()
      start = end + 1
    }
  }

  private parseFrame (): void {
    if (!this.frameBytes) return
    const line = Buffer.concat(this.frame, this.frameBytes).toString('utf8')
    this.frame = []
    this.frameBytes = 0
    let message: any
    try { message = JSON.parse(line) } catch { return }
    if (message?.jsonrpc !== '2.0') return

    try { this.receiveMessage(message) } catch (error: any) {
      this.failAll(error)
      void this.close().catch(() => undefined)
    }
  }

  private receiveMessage (message: any): void {
    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      clearTimeout(pending.timer)
      if (message.error) {
        const code = Number.isInteger(message.error.code) ? message.error.code : -32603
        const category = typeof message.error.data?.category === 'string' ? message.error.data.category.trim().toLowerCase() : undefined
        const summary = `${this.options.name} ACP ${pending.method} 失败（${code}）`
        const isAuth = (code === -32000 && category === 'auth') || isNativeAuthenticationError(message.error)
        const messageText = this.options.includeRemoteDiagnostics ? redactMemory(String(message.error.message || summary), 2000)
          : isAuth ? 'Authentication required' : summary
        const error = new AcpRpcError(code, pending.method, messageText, category)
        pending.reject(this.options.formatRpcError?.(error, message.error.data) ?? error)
      } else pending.resolve(message.result)
      this.pending.delete(message.id)
      return
    }
    if (typeof message.method !== 'string') return
    if (typeof message.id === 'number' || typeof message.id === 'string') {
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
    this.options.onNotification?.(message.method, message.params)
  }

  async initialize (clientCapabilities: Record<string, unknown> = {}): Promise<AcpInitializeResult> {
    const info = await this.request<AcpInitializeResult>('initialize', { protocolVersion, clientInfo, clientCapabilities }, 15000)
    if (info?.protocolVersion !== protocolVersion) throw new Error(`${this.options.name} ACP 需要协议版本 1`)
    return info
  }

  request<T = any> (method: string, params: object = {}, timeoutMs = 120000): Promise<T> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.closed || !this.child.stdin.writable) return Promise.reject(new Error(`${this.options.name} ACP 进程不可用`))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${this.options.name} ACP 请求超时（${method}）`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer, method })
      try {
        if (!this.send({ jsonrpc: '2.0', id, method, params })) throw new Error(`${this.options.name} ACP 进程不可用`)
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(error)
      }
    })
  }

  notify (method: string, params: object = {}): void {
    this.send({ jsonrpc: '2.0', method, params })
  }

  close (): Promise<void> {
    if (this.stopping) return this.stopping
    this.failAll(new Error(`${this.options.name} ACP 已关闭`))
    this.stopping = terminateCodexProcess(this.child, { closed: this.closed })
    return this.stopping
  }
}
