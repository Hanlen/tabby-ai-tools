import * as os from 'os'
import * as path from 'path'
import { executableFile, environmentValue, normalizeExecutable, ExecutableContext } from './codex-executable'
import { AcpClient, AcpClientOptions, AcpInitializeResult, AcpRpcError, AcpSessionResult } from './acp-client'
import { isNativeAuthenticationError } from './cli-auth'

export { AcpInitializeResult, AcpRpcError, AcpSessionResult, acpSelectOption, acpSelectValues } from './acp-client'

export class WorkBuddyAuthError extends Error {
  readonly code = 'authentication_required'
  readonly category = 'auth'
  constructor (message = 'WorkBuddy CLI 未登录；请先在本机终端运行 codebuddy 完成登录后重试。') {
    super(message)
    this.name = 'WorkBuddyAuthError'
  }
}

export function classifyWorkBuddyError (error: unknown): Error {
  if (error instanceof WorkBuddyAuthError) return error
  if (error instanceof AcpRpcError && ((error.code === -32000 && error.category === 'auth') || isNativeAuthenticationError(error))) {
    const detail = error.message && error.message !== 'Authentication required' ? `（${error.message}）` : ''
    return new WorkBuddyAuthError(`WorkBuddy CLI 未登录或认证已失效${detail}；请先在本机终端运行 codebuddy 完成登录后重试。`)
  }
  return error instanceof Error ? error : new Error(String(error))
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
  constructor (options: Omit<AcpClientOptions, 'name' | 'args' | 'env' | 'includeRemoteDiagnostics'> & {
    systemPromptFile?: string
  }) {
    const { systemPromptFile, ...client } = options
    super({
      ...client,
      name: 'WorkBuddy',
      env: workbuddyEnvironment(),
      args: workbuddyLaunchArgs(systemPromptFile),
      includeRemoteDiagnostics: true,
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

export async function inspectWorkBuddy (
  configured: string,
  cwd: string,
  signal?: AbortSignal,
  overrides?: Pick<WorkBuddyClientStartOptions, 'resolveExecutable' | 'createClient' | 'platform'>,
): Promise<{ executable: string; info: AcpInitializeResult; session: AcpSessionResult }> {
  if (signal?.aborted) throw new Error('请求已停止')
  const { executable, client, info } = await startWorkBuddyClient({ configured, cwd, signal, ...overrides })
  const abort = () => { void client.close() }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    if (signal?.aborted) throw new Error('请求已停止')
    const session: AcpSessionResult = await client.request('session/new', { cwd, mcpServers: [] }, 15000)
    if (typeof session?.sessionId !== 'string' || !session.sessionId.trim()) {
      throw new Error('WorkBuddy ACP 未返回有效的会话 ID')
    }
    if (info.agentCapabilities?.sessionCapabilities?.close) {
      await client.request('session/close', { sessionId: session.sessionId }, 3000).catch(() => undefined)
    }
    if (signal?.aborted) throw new Error('请求已停止')
    return { executable, info, session }
  } catch (error) {
    if (signal?.aborted) throw new Error('请求已停止')
    throw classifyWorkBuddyError(error)
  } finally {
    signal?.removeEventListener('abort', abort)
    await client.close()
  }
}
