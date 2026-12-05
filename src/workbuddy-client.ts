import * as os from 'os'
import * as path from 'path'
import { executableFile, environmentValue, normalizeExecutable, ExecutableContext } from './codex-executable'
import { AcpClient, AcpClientOptions, AcpInitializeResult, AcpRpcError, AcpSessionResult, acpSelectOption, acpSelectValues } from './acp-client'
import { isNativeAuthenticationError } from './cli-auth'

export { AcpInitializeResult, AcpRpcError, AcpSessionResult, acpSelectOption, acpSelectValues } from './acp-client'

export class WorkBuddyAuthError extends Error {
  readonly code = 'authentication_required'
  readonly category = 'auth'
  constructor (message = 'WorkBuddy CLI 未登录或登录已过期。') {
    super(message)
    this.name = 'WorkBuddyAuthError'
  }
}

const loginRequired = /\b(?:please (?:log|sign) ?in|(?:log|sign) ?in required|not logged in)\b|请先登录|未登录|登录已过期/i

export function classifyWorkBuddyError (error: unknown): Error {
  if (error instanceof WorkBuddyAuthError) return error
  if (error instanceof AcpRpcError && (isNativeAuthenticationError(error) || loginRequired.test(error.message))) {
    return new WorkBuddyAuthError()
  }
  return error instanceof Error ? error : new Error(String(error))
}

function formatWorkBuddyRpcError (error: AcpRpcError, data: unknown): Error {
  if (error.method !== 'session/prompt' || (error.code === -32000 && error.category === 'auth') || loginRequired.test(error.message)) return error

  // The CLI can put the provider's error in data while the JSON-RPC message is just "Internal error".
  const provider = data as { message?: unknown; details?: unknown; code?: unknown; type?: unknown; statusCode?: unknown; requestId?: unknown } | undefined
  const evidence = [provider?.code, provider?.type, provider?.message, provider?.details, error.message]
    .filter((value): value is string => typeof value === 'string')
    .map(value => value.slice(0, 2_000).replace(/[_-]+/g, ' ')).join('\n')
  const status = typeof provider?.statusCode === 'number' || typeof provider?.statusCode === 'string' ? String(provider.statusCode) : ''
  const credential = '(?:api (?:key|token)|access token|token)'
  const uncertainCredential = /\bmissing or (?:invalid|expired)\b|\b(?:invalid|expired) or missing\b|缺失或无效|无效或缺失/i.test(evidence)
  let message = 'WorkBuddy 未能完成模型请求，无法确认 Token 或额度状态。'
  if (/\binsufficient (?:quota|balance|credits?|tokens)\b|\b(?:quota|credits?|balance) (?:exceeded|exhausted|depleted)\b|\bexceeded (?:your )?(?:current )?quota\b|\bout of (?:quota|credits|tokens)\b|\b(?:no|not enough) (?:remaining )?(?:credits|tokens|balance)\b|(?:额度|配额|积分|余额|token)(?:已)?\s*(?:不足|耗尽|用完)|欠费/i.test(evidence)) {
    message = '当前 WorkBuddy 模型额度不足。请到服务商处查看剩余额度。'
  } else if (!uncertainCredential && new RegExp(`\\b(?:missing|no) ${credential}\\b|\\b${credential} (?:is )?(?:missing|required|not (?:set|configured|provided))\\b|(?:未配置|缺少)\\s*(?:API\\s*(?:Key|Token|密钥)|Token)|(?:API\\s*(?:Key|Token|密钥)|Token)\\s*(?:未配置|缺失)`, 'i').test(evidence)) {
    message = '当前 WorkBuddy 模型缺少 API Token。请检查模型的密钥配置。'
  } else if (!uncertainCredential && new RegExp(`\\b(?:invalid|incorrect|expired|revoked) ${credential}\\b|\\b${credential} (?:is )?(?:invalid|expired|revoked)\\b|(?:API\\s*(?:Key|Token|密钥)|Token)\\s*(?:无效|已过期|过期)`, 'i').test(evidence)) {
    message = '当前 WorkBuddy 模型的 API Token 无效或已过期。请检查模型的密钥配置。'
  } else if (uncertainCredential || status === '401' || /\bHTTP 401\b|\bunauthorized\b|\bauthentication (?:failed|error|required)\b/i.test(evidence)) {
    message = '当前 WorkBuddy 模型鉴权失败。请检查 API Token 和模型权限。'
  } else if (/\bmodel (?:not found|not available|access denied)\b|\b(?:no|do not have) access to (?:this|the) model\b|模型(?:不存在|不可用|无权访问)/i.test(evidence)) {
    message = '当前 WorkBuddy 模型不可用。请检查模型名称和账号权限。'
  } else if (status === '429' || /\bHTTP 429\b|\brate limit(?:ed| exceeded)?\b|\btoo many requests\b|请求限流/i.test(evidence)) {
    message = '当前 WorkBuddy 模型触发请求限流。可以稍后再试。'
  }

  // Show only protocol metadata. Provider text can contain keys, URLs or request bodies.
  const details = [`ACP ${error.method}`, `RPC ${error.code}`]
  if (/^[45]\d{2}$/.test(status)) details.push(`HTTP ${status}`)
  if (typeof provider?.requestId === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(provider.requestId)) details.push(`request ID ${provider.requestId}`)
  return Object.assign(new Error(message), { code: 'workbuddy_model_error', additionalDetails: details.join(' · ') })
}

export function isDefaultWorkBuddySelector (configured = ''): boolean {
  const value = normalizeExecutable(configured)
  return !value || value === 'codebuddy' || value === 'cbc'
}

/** Preserve the native login and make the injected MCP tools available on the first model request. */
export function workbuddyEnvironment (inherited: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const enforced = { CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS: '1', CODEBUDDY_DEFER_TOOL_LOADING: '0' }
  const environment = Object.fromEntries(Object.entries(inherited).filter(([key]) => !(key.toUpperCase() in enforced)))
  return { ...environment, ...enforced }
}

export function workbuddyLaunchArgs (systemPromptFile?: string): string[] {
  return [
    '--acp',
    '--agent', 'cli',
    '--tools', '',
    '--strict-mcp-config',
    '--permission-mode', 'default',
    '--setting-sources', 'user',
    '--settings', '{"disableAllHooks":true}',
    ...(systemPromptFile ? ['--system-prompt-file', systemPromptFile] : []),
  ]
}

/** Resolve the user's own WorkBuddy Code CLI (`codebuddy` / `cbc`); never invoke an arbitrary shell or read credentials. */
export function resolveWorkBuddyExecutable (configured = '', context: ExecutableContext = {}): string {
  const windows = (context.platform || process.platform) === 'win32'
  const paths = context.paths || (windows ? path.win32 : path.posix)
  const env = context.env || process.env
  const home = context.home || (windows ? environmentValue(env, 'USERPROFILE', true) : undefined) || os.homedir()
  const cwd = context.cwd || process.cwd()
  let raw = normalizeExecutable(configured)
  if (/^~[/\\]/.test(raw)) raw = paths.join(home, raw.slice(2))
  const explicit = !!raw && (paths.isAbsolute(raw) || /[/\\]/.test(raw) || (windows && /^[a-z]:/i.test(raw)))
  if (explicit) {
    const candidate = paths.resolve(cwd, raw)
    try { executableFile(candidate, context); return candidate } catch {
      throw new Error('找不到 WorkBuddy CLI（codebuddy / cbc）；请检查自定义可执行文件路径，或在 Settings → AI Tools → WorkBuddy 中留空以自动查找。')
    }
  }
  const automatic = !raw || raw === 'codebuddy' || raw === 'cbc'
  const commands = !raw ? ['codebuddy', 'cbc'] : [raw]
  const pathDirs = (environmentValue(env, 'PATH', windows) || '')
    .split(windows ? ';' : ':')
    .map(entry => normalizeExecutable(entry))
    .filter(Boolean)
  const fallbackDirs: string[] = []
  if (automatic) {
    if (windows) {
      const localAppData = environmentValue(env, 'LOCALAPPDATA', true) || paths.join(home, 'AppData', 'Local')
      const appData = environmentValue(env, 'APPDATA', true) || paths.join(home, 'AppData', 'Roaming')
      fallbackDirs.push(paths.join(localAppData, 'codebuddy', 'bin'), paths.join(appData, 'npm'))
    } else {
      fallbackDirs.push(
        paths.join(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        paths.join(home, '.npm-global', 'bin'),
      )
    }
  }
  const seenDirs = new Set<string>()
  const uniqueDirs = (dirs: string[]): string[] => dirs.filter(dir => {
    const resolved = paths.resolve(cwd, dir)
    const key = windows ? resolved.toLowerCase() : resolved
    if (seenDirs.has(key)) return false
    seenDirs.add(key)
    return true
  })
  const searchDirs = [...uniqueDirs(pathDirs), ...uniqueDirs(fallbackDirs)]
  for (const directory of searchDirs) {
    for (const command of commands) {
      const extensions = windows && !paths.extname(command) ? ['.exe', '.cmd', '.bat', '.com'] : ['']
      for (const extension of extensions) {
        const candidate = paths.resolve(cwd, directory, command + extension)
        try { executableFile(candidate, context); return candidate } catch { /* Try the next installation. */ }
      }
    }
  }
  throw new Error('找不到 WorkBuddy CLI（codebuddy / cbc）；请先安装官方 CLI，或在 Settings → AI Tools → WorkBuddy 中填写有效的可执行文件路径。')
}

export class WorkBuddyAcpClient extends AcpClient {
  constructor (options: Omit<AcpClientOptions, 'name' | 'args' | 'env' | 'includeRemoteDiagnostics' | 'formatRpcError'> & {
    systemPromptFile?: string
  }) {
    const { systemPromptFile, ...client } = options
    super({
      ...client,
      name: 'WorkBuddy',
      env: workbuddyEnvironment(),
      args: workbuddyLaunchArgs(systemPromptFile),
      includeRemoteDiagnostics: true,
      formatRpcError: formatWorkBuddyRpcError,
    })
  }

  close (): Promise<void> {
    return super.close().catch(() => undefined)
  }
}

export interface WorkBuddyClientStartOptions {
  configured: string
  cwd: string
  systemPromptFile?: string
  signal?: AbortSignal
  onNotification?: (method: string, params: any) => void
  onPermissionRequest?: (params: any) => string | null | undefined
  resolveExecutable?: (configured: string, context: ExecutableContext) => string
  createClient?: (options: ConstructorParameters<typeof WorkBuddyAcpClient>[0]) => WorkBuddyAcpClient
  platform?: NodeJS.Platform
}

/**
 * Resolve on every launch and initialize an owned WorkBuddy ACP process.
 * Retry only a failed spawn of an automatically discovered executable.
 */
export async function startWorkBuddyClient (options: WorkBuddyClientStartOptions): Promise<{
  executable: string
  client: WorkBuddyAcpClient
  info: AcpInitializeResult
}> {
  const resolve = options.resolveExecutable || resolveWorkBuddyExecutable
  const makeClient = options.createClient || (clientOptions => new WorkBuddyAcpClient(clientOptions))
  const platform = options.platform || process.platform
  let retriedSpawn = false

  for (;;) {
    if (options.signal?.aborted) throw new Error('请求已停止')
    const executable = resolve(options.configured, { cwd: options.cwd, platform })
    const client = makeClient({
      executable,
      cwd: options.cwd,
      systemPromptFile: options.systemPromptFile,
      onNotification: options.onNotification,
      onPermissionRequest: options.onPermissionRequest,
    })
    const abort = () => { void client.close() }
    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.signal?.aborted) abort()
    try {
      const info = await client.initialize()
      if (options.signal?.aborted) {
        await client.close()
        throw new Error('请求已停止')
      }
      return { executable, client, info }
    } catch (error: any) {
      await client.close()
      if (options.signal?.aborted) throw new Error('请求已停止')
      if (!retriedSpawn && !client.spawned && error?.code === 'ENOENT' && isDefaultWorkBuddySelector(options.configured)) {
        retriedSpawn = true
        continue
      }
      throw classifyWorkBuddyError(error)
    } finally {
      options.signal?.removeEventListener('abort', abort)
    }
  }
}

/** Validate and apply explicit model / thought_level strictly against ACP-advertised selectors. */
export async function applyWorkBuddyModel (client: WorkBuddyAcpClient, sessionId: string, session: AcpSessionResult, model: string, effort: string): Promise<AcpSessionResult> {
  if (!model && !effort) return session
  const selector = acpSelectOption(session, 'model')
  let expectedModel = selector?.currentValue || ''
  if (selector) {
    if (model && model !== expectedModel) {
      const options = acpSelectValues(selector)
      if (!options.some(option => option.value === model)) throw new Error(`WorkBuddy CLI 无法选择模型：${model}`)
      session = await client.request('session/set_config_option', { sessionId, configId: selector.id, value: model }, 15000)
      if (acpSelectOption(session, 'model')?.currentValue !== model) throw new Error(`WorkBuddy CLI 无法选择模型：${model}`)
      expectedModel = model
    }
  } else if (model) {
    const legacy = session?.models
    if (!legacy) throw new Error(`WorkBuddy CLI 未提供模型选择能力，无法选择模型：${model}`)
    const available = Array.isArray(legacy.availableModels) ? legacy.availableModels : []
    if (model !== legacy.currentModelId) {
      if (!available.some(option => option.modelId === model)) throw new Error(`WorkBuddy CLI 无法选择模型：${model}`)
      await client.request('session/set_model', { sessionId, modelId: model }, 15000)
    }
  }
  if (effort) {
    const thinking = acpSelectOption(session, 'thought_level')
    if (!thinking) throw new Error(`WorkBuddy CLI 不支持推理强度设置：${effort}`)
    if (thinking.currentValue !== effort) {
      if (!acpSelectValues(thinking).some(level => level.value === effort)) throw new Error(`WorkBuddy CLI 不支持此推理强度：${effort}`)
      const updated = await client.request('session/set_config_option', { sessionId, configId: thinking.id, value: effort }, 15000)
      if (acpSelectOption(updated, 'thought_level')?.currentValue !== effort) throw new Error(`WorkBuddy CLI 不支持此推理强度：${effort}`)
      const afterModel = acpSelectOption(updated, 'model')
      if (selector && afterModel && afterModel.currentValue !== expectedModel) throw new Error(`WorkBuddy CLI 无法选择模型：${expectedModel}`)
      session = updated
    }
  }
  return session
}

export async function inspectWorkBuddy (
  configured: string,
  cwd: string,
  signal?: AbortSignal,
  options?: Pick<WorkBuddyClientStartOptions, 'resolveExecutable' | 'createClient' | 'platform'> & { model?: string },
): Promise<{ executable: string; info: AcpInitializeResult; session: AcpSessionResult }> {
  if (signal?.aborted) throw new Error('请求已停止')
  const { executable, client, info } = await startWorkBuddyClient({ ...options, configured, cwd, signal })
  const abort = () => { void client.close() }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    if (signal?.aborted) throw new Error('请求已停止')
    const session: AcpSessionResult = await client.request('session/new', { cwd, mcpServers: [] }, 15000)
    const sessionId = session?.sessionId
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new Error('WorkBuddy ACP 未返回有效的会话 ID')
    }
    let selected = session
    try {
      if (options?.model) selected = await applyWorkBuddyModel(client, sessionId, session, options.model, '')
    } finally {
      if (!signal?.aborted && info.agentCapabilities?.sessionCapabilities?.close) {
        await client.request('session/close', { sessionId }, 3000).catch(() => undefined)
      }
    }
    if (signal?.aborted) throw new Error('请求已停止')
    return { executable, info, session: { ...selected, sessionId } }
  } catch (error) {
    if (signal?.aborted) throw new Error('请求已停止')
    throw classifyWorkBuddyError(error)
  } finally {
    signal?.removeEventListener('abort', abort)
    await client.close()
  }
}

export async function workBuddyReasoningOptions (configured: string, cwd: string, model: string, signal?: AbortSignal) {
  const selectedModel = model.trim()
  const { session } = await inspectWorkBuddy(configured, cwd, signal, { model: selectedModel })
  if (selectedModel && !acpSelectOption(session, 'model') && session.models?.currentModelId !== selectedModel) return { options: [] }
  const thinking = acpSelectOption(session, 'thought_level')
  return {
    defaultValue: thinking?.currentValue,
    options: acpSelectValues(thinking),
  }
}
