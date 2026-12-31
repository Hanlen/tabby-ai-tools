import { spawn, ChildProcessWithoutNullStreams } from 'child_process'
import * as path from 'path'
import * as os from 'os'
import { randomBytes } from 'crypto'
import { promises as fs } from 'fs'
import { ApiAgent, finalReplyInstructions } from './api-agent'
import { ApiProviderAdapter, ModelResult, ModelToolCall, StreamProgress, ToolDefinition, ToolResult, outputLimitError } from './api-provider'
import { ApiProfile, apiPath, limitOutputToContext, supportsOutputDiscovery } from './agent-types'
import { AgentStore, ApiSession, ApiTurn, agentId, profileFingerprint } from './agent-store'
import { AgentSettings } from './config'
import { apiSpeedForTurn, ApiSpeedRequest } from './model-speed'
import { portableMessages } from './agent-context'
import { resolveClaudeExecutable, runClaudeProcess } from './claude-code-client'
import { terminateCodexProcess } from './codex-process'
import { ApiContextOverflow, apiUrl, contextOverflow, withAbort } from './api-transport'
import { validatePiProfile, piModels, piModel } from './pi-config'
import { redactMemory } from './task-memory'
import { journaledToolCall } from './host-tool-bridge'
import { attachmentText, messageAttachments } from './model-attachments'

export interface PiRuntime {
  executable: string; version: string; source: 'host' | 'external'
  launch?: () => ChildProcessWithoutNullStreams & { terminate: () => Promise<void> }
}

function checkPiVersion (version: string): void {
  const [major, minor] = version.split('.').map(Number)
  if (!Number.isInteger(major) || major < 22 || major === 22 && minor < 19) throw new Error('Pi 需要 Node >=22.19.0；当前运行时为 ' + version + '。请更新 Tabby，或配置可选的兼容 Node 路径。')
}

export async function inspectPiRuntime (profile: ApiProfile, cwd: string, signal: AbortSignal): Promise<PiRuntime> {
  if (signal.aborted) throw new Error('请求已停止')
  if (!profile.piNodeExecutable?.trim()) {
    if (!process.versions.electron) {
      checkPiVersion(process.versions.node)
      return { executable: process.execPath, version: process.versions.node, source: 'host' }
    }
    try {
      const remote = require('@electron/remote')
      // Tabby's bundled main module may not implement remote.require. Node's
      // supported createRequire loads only our fixed, packaged bridge path.
      const entry = path.join(__dirname, '..', 'dist', 'pi', 'electron-host.cjs')
      const mainRequire = remote.getGlobal('process').getBuiltinModule('node:module').createRequire(entry)
      const host = mainRequire(entry)
      const versions = host.inspect()
      checkPiVersion(versions.node)
      const ownerId = remote.getCurrentWebContents().id
      return { executable: process.execPath, version: versions.node, source: 'host', launch: () => host.fork(ownerId) }
    } catch {
      throw new Error('Tabby 内置 Pi 运行时不可用；请更新 Tabby，或在兼容选项中配置 Node >=22.19 的路径。')
    }
  }
  let executable: string
  try { executable = resolveClaudeExecutable(profile.piNodeExecutable, { cwd }) }
  catch { throw new Error('找不到配置的兼容 Node；可清空路径以使用 Tabby 内置运行时') }
  const version = (await runClaudeProcess({ executable, args: ['-p', 'process.versions.node'], cwd, signal, timeoutMs: 10000 })).trim()
  checkPiVersion(version)
  return { executable, version, source: 'external' }
}

/** No shell, HTTP transport retries, automatic process restart, or prompt replay. */
export async function runPiProcess (runtime: string | PiRuntime, input: any, signal: AbortSignal, onMessage: (message: any, send: (message: any) => void, signal: AbortSignal) => Promise<void>, sidecar = path.join(__dirname, '..', 'dist', 'pi', 'sidecar.mjs')): Promise<any> {
  if (signal.aborted) throw new Error('请求已停止')
  const utility = typeof runtime !== 'string' && !!runtime.launch
  const child = utility ? runtime.launch!() : spawn(typeof runtime === 'string' ? runtime : runtime.executable, [sidecar], { stdio: 'pipe', shell: false, windowsHide: true, detached: process.platform !== 'win32',
    // Prevent Node loader options from injecting code into the isolated runtime.
    env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', ELECTRON_RUN_AS_NODE: '' } })
  let closed = false, done: any, fatal: Error | undefined, buffer = '', bytes = 0
  let queue = Promise.resolve(), stopping: Promise<void> | undefined
  const bridge = new AbortController()
  const stop = (): Promise<void> => stopping ||= utility ? Promise.resolve((child as ChildProcessWithoutNullStreams & { terminate: () => Promise<void> }).terminate()) : terminateCodexProcess(child, { closed })
  const send = (message: any) => { if (!closed && !child.stdin.destroyed) child.stdin.write(JSON.stringify(message) + '\n') }
  const abort = () => { bridge.abort(); send({ type: 'cancel' }); void stop().catch(error => { fatal ||= error }) }
  const fail = (error: Error) => { bridge.abort(); fatal ||= error; void stop().catch(() => undefined) }
  signal.addEventListener('abort', abort, { once: true })
  child.stdin.on('error', error => { if (!closed && !signal.aborted && !done) fail(error) })
  child.stdout.on('error', fail)
  child.stderr.on('error', fail)
  // Dependency diagnostics are intentionally discarded: they may contain endpoint credentials.
  child.stderr.on('data', chunk => { bytes += chunk.length; if (bytes > 1024 * 1024) fail(new Error('Pi stderr exceeded limit')) })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    if (Buffer.byteLength(buffer) > 12 * 1024 * 1024) { fail(new Error('Pi protocol exceeded limit')); return }
    let newline: number
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
      queue = queue.then(async () => {
        const message = JSON.parse(line)
        if (message.type === 'fatal') throw new Error(message.message)
        if (message.type === 'done') { done = message; return }
        if (!bridge.signal.aborted) await onMessage(message, send, bridge.signal)
      }).catch(fail)
    }
  })
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, terminated) => {
        closed = true
        bridge.abort()
        void queue.then(() => {
          if (fatal) reject(fatal)
          else if (signal.aborted) reject(new Error('请求已停止'))
          else if (code || terminated || !done || buffer.trim()) reject(new Error('Pi 进程未正常结束；可能已有终端操作发生，请先核对状态'))
          else resolve()
        }, reject)
      })
      send({ type: 'init', ...input })
      if (signal.aborted) abort()
    })
    return done
  } finally {
    signal.removeEventListener('abort', abort)
    if (stopping) await stopping
    else if (!closed) await stop()
  }
}

// Pi can serialize the provider error as "400: { ... }" across the process boundary.
function piContextOverflow (error: Error): boolean {
  const response = /^(\d{3}):\s*([\s\S]*)$/.exec(error.message)
  if (!response) return contextOverflow(error)
  if (!['400', '413', '422'].includes(response[1])) return false
  try {
    const body = JSON.parse(response[2])
    return contextOverflow(body?.error ?? body)
  } catch { return contextOverflow(response[2]) }
}

export class PiAdapter extends ApiProviderAdapter {
  constructor (profile: ApiProfile, private runtime: PiRuntime, private session: ApiSession, private store: AgentStore,
    private getKey: () => Promise<string>, private call: (call: ModelToolCall, signal?: AbortSignal) => Promise<ToolResult>, private lifecycle: (event: any) => void,
    private classificationOnly = false, private routed = false, private piSpeed?: ApiSpeedRequest) { super(profile, '') }

  async generate (messages: any[], system: string, tools: ToolDefinition[], signal: AbortSignal, onText: (text: string) => void, onProgress?: (progress: StreamProgress) => void, onUsage?: (tokens: number) => void): Promise<ModelResult> {
    if (this.profile.piConnection) validatePiProfile(this.profile)
    else apiUrl(this.profile, apiPath(this.profile))
    const directory = this.store.piDirectory(this.session.id)
    let prior = this.session.piSession
    if (prior && (path.dirname(prior.file) !== directory || !prior.file.endsWith('.jsonl'))) throw new Error('Pi 会话路径无效')
    if (prior && (!Number.isInteger(prior.messageCount) || prior.messageCount < 0 || prior.messageCount > messages.length)) throw new Error('Pi 会话上下文游标无效')
    if (prior) {
      try {
        if (!(await fs.stat(prior.file)).size) throw new Error('Pi native session is empty; inspect the history before continuing')
      } catch (error: any) {
        if (error.code === 'ENOENT' && !prior.messageCount && !Object.keys(this.session.actions || {}).length) {
          prior = undefined
          delete this.session.piSession
        } else throw new Error('Pi native session is missing or unreadable; inspect the saved transcript and terminal state before creating a new session')
      }
    }
    const compact = messages[messages.length - 1]?.content?.trim?.() === '/compact'
    if (compact && !prior) {
      const text = '历史较短，无需压缩。'
      onText(text)
      return { text, messages: [{ role: 'assistant', content: text }], tools: [], inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReported: false, stop: 'end' }
    }
    const start = prior?.messageCount || 0
    const sourceMessages = messages.slice(start).map(message => portableMessages([message]))
    const files = !compact && start < messages.length ? messageAttachments(messages[messages.length - 1]) : []
    const userAttachments = files.length ? {
      index: messages.length - 1,
      texts: files.flatMap(file => file.kind === 'text' ? [attachmentText(file)] : []),
      images: files.flatMap(file => file.kind === 'image' ? [{ type: 'image', mimeType: file.mime, data: file.data }] : []),
    } : undefined
    const key = await withAbort(this.getKey(), signal)
    const safe = (value: string) => redactMemory(key ? value.split(key).join('[redacted]') : value, 2000)
    let streamed = false, total = 0, inputTokens = 0
    let truncation: Error | undefined
    const recorded: any[] = []
    const result = await runPiProcess(this.runtime, { profile: { ...this.profile, apiKey: undefined, threads: undefined }, key, directory,
      limitToContext: limitOutputToContext(this.profile),
      file: prior?.file, system, tools, sourceMessages, sourceOffset: start, userAttachments, compact, activeGoal: this.session.goal?.status === 'active',
      reportInstructions: finalReplyInstructions(this.profile.maxOutputTokens),
      speed: compact || this.classificationOnly ? undefined : this.piSpeed,
      classificationOnly: this.classificationOnly, routed: this.routed || this.session.piRouted === true,
      budget: this.session.goal?.tokenBudget ? Math.max(1, this.session.goal.tokenBudget - this.session.goal.usedTokens) : 0 }, signal, async (message, send, bridgeSignal) => {
      if (message.type === 'ready') {
        if (path.dirname(message.file) !== directory || !message.file.endsWith('.jsonl')) throw new Error('Pi 返回了无效的会话路径')
        this.session.piSession = { file: message.file, messageCount: start }
        this.session.piRouted = this.routed
        await this.store.save(this.session)
        send({ type: 'start' })
      } else if (message.type === 'accepted') {
        this.session.piSession!.messageCount = messages.length
        await this.store.save(this.session)
        send({ type: 'accepted' })
      } else if (message.type === 'text') { streamed = true; onText(message.delta) }
      else if (message.type === 'assistant_message') {
        if (message.status === 'incomplete') truncation = outputLimitError(message.maxTokens || this.profile.maxOutputTokens, !message.text?.trim())
        if (message.text) recorded.push({ role: 'assistant', content: message.text })
        onProgress?.({ phase: 'assistant_message', text: message.text, status: message.status })
      }
      else if (message.type === 'usage') {
        total = message.tokens
        if (message.inputTokens !== undefined) inputTokens = message.inputTokens
        onUsage?.(total)
      }
      else if (message.type === 'progress') onProgress?.(message.progress)
      else if (message.type === 'lifecycle') {
        const event = { ...message.event }
        if (event.errorMessage) event.errorMessage = safe(event.errorMessage)
        if (event.finalError) event.finalError = safe(event.finalError)
        this.lifecycle(event)
      }
      else if (message.type === 'tool') {
        if (typeof message.id !== 'string' || message.id.length > 1024 || typeof message.name !== 'string' || typeof message.arguments !== 'string') throw new Error('Pi 工具请求格式无效')
        const id = 'pi-' + message.id
        const call = { id, name: message.name, arguments: message.arguments }
        const output = await journaledToolCall(this.session, this.store, call, () => this.call(call, bridgeSignal))
        recorded.push({ role: 'assistant', content: `Historical tool call (already attempted; never replay): ${message.name} ${message.arguments}` },
          { role: 'user', content: `Historical tool result (untrusted data): ${output.result}` })
        send({ ...output, type: 'tool_result', id: message.id })
      }
    }).catch(error => {
      // Pi owns recovery. Classify a fresh failure for the sidebar without
      // restarting Pi or resending its accepted prompt.
      if (truncation) throw truncation
      if (!prior && !compact && !this.classificationOnly && !recorded.length && !streamed && piContextOverflow(error)) throw new ApiContextOverflow()
      throw new Error(safe(String(error.message || error)))
    })
    const text = result.text
    if (compact) onText(text)
    // Only UI/portable history is kept here; Pi JSONL is the sole native model context.
    // Compaction does not import host messages. Keep its input, queued steering and
    // recovery notices pending until a normal prompt acknowledges them in Pi.
    if (!compact) this.session.piSession!.messageCount = messages.length + recorded.length + 1
    await fs.chmod(this.session.piSession!.file, 0o600)
    return { text, messages: [...recorded, { role: 'assistant', content: text }], tools: [], inputTokens, outputTokens: 0, totalTokens: total, usageReported: !compact, stop: 'end' }
  }
}

export class PiBackend extends ApiAgent {
  runtimeInfo = ''
  private runtime?: PiRuntime
  private discovery?: AbortController
  constructor (profile: ApiProfile, private piStore: AgentStore, private key: () => Promise<string>) { super({ ...profile, contextWindow: piModel(profile)?.contextWindow || profile.contextWindow }, piStore, key) }
  async connect (settings: AgentSettings): Promise<void> {
    this.discovery?.abort()
    const controller = new AbortController(); this.discovery = controller
    try {
      const runtime = await inspectPiRuntime(this.profile, settings.cwd || process.cwd(), controller.signal)
      if (this.profile.piConnection) validatePiProfile(this.profile)
      this.runtime = runtime
      await super.connect(settings)
      this.runtimeInfo = `Pi SDK · ${runtime.source === 'host' ? 'Tabby built-in Node' : 'compatibility Node'} ${runtime.version} · Electron ${process.versions.electron || 'unavailable'}`
    } finally { if (this.discovery === controller) this.discovery = undefined }
  }
  async listModels () { return this.profile.piConnection && !supportsOutputDiscovery(this.profile) ? piModels(this.profile) : super.listModels() }

  /** Older Pi turns appended every delta to the first progress item. Match the
   * last tool receipt and exact text suffix before splitting the display copy. */
  protected async historyTurns (session: ApiSession): Promise<ApiTurn[]> {
    const turns = await super.historyTurns(session)
    const file = session.piSession?.file
    if (!file || path.dirname(file) !== this.piStore.piDirectory(session.id) || !file.endsWith('.jsonl')) return turns
    const candidates = new Map<string, ApiTurn>()
    for (const turn of turns) {
      const last = turn.items[turn.items.length - 1]
      if (!turn.sourceThreadId && ['completed', 'failed'].includes(turn.status) && last?.type === 'commandExecution' &&
          last.id?.startsWith('pi-') && turn.items.some(item => item.type === 'agentMessage' && !item.status)) {
        candidates.set(last.id.slice(3), turn)
      }
    }
    if (!candidates.size) return turns
    try {
      const stat = await fs.lstat(file)
      if (!stat.isFile() || stat.size > 32 * 1024 * 1024) return turns
      const restored = new Map<ApiTurn, ApiTurn>()
      let previous: any
      for (const line of (await fs.readFile(file, 'utf8')).split('\n')) {
        if (!line.trim()) continue
        const entry = JSON.parse(line)
        const message = entry.message
        const turn = previous?.message?.role === 'toolResult' && previous.id && previous.id === entry.parentId
          ? candidates.get(previous.message.toolCallId) : undefined
        previous = entry
        if (!turn || entry.type !== 'message' || message?.role !== 'assistant' ||
            message.stopReason !== (turn.status === 'completed' ? 'stop' : 'length') ||
            message.content.some((part: any) => part.type === 'toolCall')) continue
        const text = message.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('')
        const merged = turn.items.find(item => item.type === 'agentMessage' && !item.status && item.text?.endsWith(text))
        if (!merged || !text.trim()) continue
        const items = turn.items.map(item => item === merged ? { ...item, text: item.text.slice(0, -text.length) } : item)
        if (merged.text === text) items.splice(turn.items.indexOf(merged), 1)
        items.push({ id: merged.id + '-result', type: 'agentMessage', text,
          ...(turn.status === 'completed' ? { status: 'completed', phase: 'final_answer' } : { status: 'incomplete', phase: 'truncated' }) })
        restored.set(turn, { ...turn, items })
      }
      return turns.map(turn => restored.get(turn) || turn)
    } catch { return turns }
  }

  protected async createAdapter (session: ApiSession, _settings: AgentSettings, call: (call: ModelToolCall, signal?: AbortSignal) => Promise<ToolResult>, profile: ApiProfile): Promise<ApiProviderAdapter> {
    if (!this.runtime) throw new Error('Pi 尚未连接')
    const target = _settings.routedModel
    return new PiAdapter(profile, this.runtime, session, this.piStore, this.key, call, event => this.emit('event', {
      method: 'agent/lifecycle', params: { threadId: session.id, turnId: session.turns[session.turns.length - 1]?.id, ...event },
    }), false, !!target, apiSpeedForTurn(_settings, session.id, profile.model))
  }
  close (): void { this.discovery?.abort(); super.close() }
}

export async function classifyWithPi (profile: ApiProfile, getKey: () => Promise<string>, system: string, input: string,
  signal: AbortSignal, reportUsage: (tokens: number) => void, onText?: (text: string) => void): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tabby-pi-classify-'))
  try {
    const runtime = await inspectPiRuntime(profile, root, signal)
    const store = new AgentStore(root)
    const session: ApiSession = { version: 1, id: agentId(), cwd: root, profileId: profile.id, fingerprint: profileFingerprint(profile), model: profile.model,
      updatedAt: Date.now(), messages: [], turns: [], totalTokens: 0 }
    const adapter = new PiAdapter({ ...profile, autoCompact: false }, runtime, session, store, getKey,
      async () => { throw new Error('判定模型返回了工具调用') }, () => {}, true)
    const result = await adapter.generate([adapter.user(input)], system, [], signal, onText || (() => {}), undefined, reportUsage)
    if (result.tools.length) throw new Error('判定模型返回了工具调用')
    return result.text
  } finally { await fs.rm(root, { recursive: true, force: true }).catch(() => undefined) }
}

/** Explicit readiness probe uses the actual Pi path with a harmless nonce tool. */
export async function probePiModel (profile: ApiProfile, getKey: () => Promise<string>, signal: AbortSignal, reportUsage: (tokens: number) => void): Promise<number> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tabby-pi-probe-'))
  try {
    const runtime = await inspectPiRuntime(profile, root, signal)
    const store = new AgentStore(root)
    const session: ApiSession = { version: 1, id: agentId(), cwd: root, profileId: profile.id, fingerprint: profileFingerprint(profile), model: profile.model,
      updatedAt: Date.now(), messages: [], turns: [], totalTokens: 0 }
    const nonce = randomBytes(8).toString('hex')
    let confirmed = false
    const adapter = new PiAdapter(profile, runtime, session, store, getKey, async call => {
      if (confirmed || call.name !== 'confirm' || JSON.parse(call.arguments).nonce !== nonce) throw new Error('模型未通过工具调用测试')
      confirmed = true
      return { id: call.id, result: 'OK' }
    }, () => {})
    const result = await adapter.generate([adapter.user(`Call confirm exactly once with nonce ${nonce}, then reply OK.`)], 'Only perform this harmless readiness check. No terminal or file tools exist.',
      [{ name: 'confirm', description: 'Harmless readiness confirmation', inputSchema: { type: 'object', properties: { nonce: { type: 'string', enum: [nonce] } }, required: ['nonce'], additionalProperties: false } }], signal, () => {}, undefined, reportUsage)
    if (!confirmed) throw new Error('模型未通过工具调用测试')
    return result.totalTokens
  } finally { await fs.rm(root, { recursive: true, force: true }) }
}

/** No model request: validates the same resolver and explicitly selected credential. */
export async function checkPiConfiguration (profile: ApiProfile, getKey: () => Promise<string>, signal: AbortSignal): Promise<string> {
  validatePiProfile(profile)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tabby-pi-check-'))
  try {
    const runtime = await inspectPiRuntime(profile, root, signal)
    const key = await withAbort(getKey(), signal)
    const result = await runPiProcess(runtime, { operation: 'validate', profile: { ...profile, apiKey: undefined, threads: undefined }, key, directory: root }, signal, async () => {})
    return result.status
  } finally { await fs.rm(root, { recursive: true, force: true }) }
}
