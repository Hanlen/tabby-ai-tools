import * as os from 'os'
import * as path from 'path'
import { executableFile, environmentValue, normalizeExecutable, ExecutableContext } from './codex-executable'
import { AcpClient, AcpClientOptions, AcpInitializeResult, AcpSessionResult } from './acp-client'

export { AcpSessionResult, acpSelectOption, acpSelectValues } from './acp-client'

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
  if (command === 'agy') {
    if (windows) {
      const localAppData = environmentValue(env, 'LOCALAPPDATA', true) || paths.join(home, 'AppData', 'Local')
      directories.push(paths.join(localAppData, 'agy', 'bin'))
    }
    directories.push(
      paths.join(home, '.local', 'bin'),
      paths.dirname(process.execPath),
      ...(windows
        ? [paths.join(environmentValue(env, 'APPDATA', true) || paths.join(home, 'AppData', 'Roaming'), 'npm')]
        : ['/opt/homebrew/bin', '/usr/local/bin', paths.join(home, '.npm-global', 'bin')]),
    )
  }
  const candidates = explicit
    ? [paths.resolve(cwd, command)]
    : directories.flatMap(directory => extensions.map(extension => paths.resolve(cwd, normalizeExecutable(directory), command + extension)))
  for (const candidate of candidates) {
    try { executableFile(candidate, context); return candidate } catch { /* Try the next installation. */ }
  }
  throw new Error('找不到 Antigravity CLI（agy）；请先安装官方 CLI，或在 Settings → AI Tools → Antigravity 中填写有效的可执行文件路径。')
}

export class AntigravityAcpClient extends AcpClient {
  constructor (options: Omit<AcpClientOptions, 'name' | 'args' | 'includeRemoteDiagnostics'> & { skipPermissions?: boolean }) {
    const { skipPermissions, ...client } = options
    super({ ...client, name: 'Antigravity', args: ['acp', '--stdio', ...(skipPermissions ? ['--dangerously-skip-permissions'] : [])], includeRemoteDiagnostics: true })
  }

  close (): Promise<void> {
    return super.close().catch(() => undefined)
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
