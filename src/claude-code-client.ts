import { spawn, ChildProcessWithoutNullStreams } from 'child_process'
import { spawn as spawnWindowsLauncher } from 'cross-spawn'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { executableFile, environmentValue, normalizeExecutable, ExecutableContext } from './codex-executable'
import { terminateCodexProcess } from './codex-process'
import { redactMemory } from './task-memory'

/** Resolve the user's own, unmodified CLI; never download a binary or read its credentials. */
export function resolveClaudeExecutable (configured = '', context: ExecutableContext = {}): string {
  const windows = (context.platform || process.platform) === 'win32'
  const paths = context.paths || (windows ? path.win32 : path.posix)
  const env = context.env || process.env
  const home = context.home || os.homedir()
  const cwd = context.cwd || process.cwd()
  let command = normalizeExecutable(configured) || 'claude'
  if (/^~[/\\]/.test(command)) command = paths.join(home, command.slice(2))
  const explicit = paths.isAbsolute(command) || /[/\\]/.test(command)
  const extensions = windows && !paths.extname(command) ? ['.exe', '.cmd', '.bat', '.com'] : ['']
  const directories = (environmentValue(env, 'PATH', windows) || '').split(windows ? ';' : ':').filter(Boolean)
  if (command === 'claude') directories.push(paths.join(home, '.local', 'bin'), paths.dirname(process.execPath),
    ...(windows ? [paths.join(environmentValue(env, 'APPDATA', true) || paths.join(home, 'AppData', 'Roaming'), 'npm')]
      : ['/opt/homebrew/bin', '/usr/local/bin', paths.join(home, '.npm-global', 'bin')]))
  const candidates = explicit ? [paths.resolve(cwd, command)] : directories.flatMap(directory => extensions.map(extension => paths.resolve(cwd, normalizeExecutable(directory), command + extension)))
  for (const candidate of candidates) {
    try { executableFile(candidate, context); return candidate } catch { /* Try the next installation. */ }
  }
  throw new Error('找不到 Claude Code CLI；请先安装官方 CLI，或在 Settings → AI Tools → Claude Code 中填写有效的可执行文件路径。')
}

export interface ClaudeProcessOptions {
  executable: string
  args: string[]
  cwd: string
  signal: AbortSignal
  input?: string
  timeoutMs?: number
  onLine?: (line: string) => void
  onSpawn?: () => void
  /** A normal nonzero exit can accompany a complete structured result. */
  acceptNonzeroExit?: (output: string) => boolean
  env?: NodeJS.ProcessEnv
  /** Only auth status exit 1 with explicit loggedIn=false JSON is accepted. */
  authStatus?: boolean
}

/** A bounded JSONL pipe with cancellation that waits for the owned process tree. */
export async function runClaudeProcess (options: ClaudeProcessOptions): Promise<string> {
  if (options.signal.aborted) throw new Error('请求已停止')
  const launch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(options.executable) ? spawnWindowsLauncher : spawn
  // Preserve official authentication choices, including API/cloud credentials. Never copy or parse tokens.
  const child = launch(options.executable, options.args, {
    cwd: options.cwd, env: options.env || process.env, stdio: ['pipe', 'pipe', 'pipe'], shell: false,
    windowsHide: true, detached: process.platform !== 'win32',
  }) as ChildProcessWithoutNullStreams
  let output = '', pending = '', stderr = '', closed = false, failure: Error | undefined
  let stopping: Promise<void> | undefined
  const stop = (error: Error) => {
    failure = failure || error
    if (!stopping) stopping = terminateCodexProcess(child, { closed }).catch(cleanup => { failure = cleanup })
  }
  const abort = () => stop(new Error('请求已停止'))
  options.signal.addEventListener('abort', abort, { once: true })
  const timer = options.timeoutMs ? setTimeout(() => stop(new Error('Claude Code CLI 响应超时')), options.timeoutMs) : undefined
  try {
    await new Promise<void>((resolve, reject) => {
      child.on('error', reject)
      if (options.onSpawn) child.once('spawn', options.onSpawn)
      // Short-lived help/auth commands can close stdin before the parent finishes.
      // Let the process exit status report EPIPE, as the Codex client does.
      child.stdin.on('error', (error: NodeJS.ErrnoException) => { if (!closed && error.code !== 'EPIPE') stop(error) })
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-8000) })
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        if (failure) return
        try {
          if (options.onLine) {
            pending += chunk
            if (Buffer.byteLength(pending) > 4 * 1024 * 1024) throw new Error('Claude Code 输出行过大')
            let newline: number
            while (!failure && (newline = pending.indexOf('\n')) >= 0) {
              const line = pending.slice(0, newline).trim()
              pending = pending.slice(newline + 1)
              if (line) options.onLine(line)
            }
          } else {
            output += chunk
            if (Buffer.byteLength(output) > 4 * 1024 * 1024) throw new Error('Claude Code 输出过大')
          }
        } catch (error: any) { stop(error) }
      })
      child.once('close', (code, signal) => {
        closed = true
        try {
          if (!failure && pending.trim()) options.onLine?.(pending.trim())
          let loggedOutStatus = false
          if (options.authStatus && code === 1) {
            try { loggedOutStatus = JSON.parse(output)?.loggedIn === false } catch { /* Not a verified auth result. */ }
          }
          if (!failure && code !== 0 && !loggedOutStatus && !(code !== null && options.acceptNonzeroExit?.(output))) {
            const detail = redactMemory(stderr, 2000).trim()
            failure = new Error(`Claude Code CLI 退出（${code ?? signal}）${detail ? `：${detail}` : ''}`)
          }
        } catch (error: any) { failure = error }
        resolve()
      })
      if (options.signal.aborted) abort()
      child.stdin.end(options.input || '')
    })
    if (stopping) await stopping
    if (failure) throw failure
    return output
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener('abort', abort)
    if (!closed) await terminateCodexProcess(child).catch(() => undefined)
  }
}

const BASE_FLAGS = ['--tools', '--strict-mcp-config', '--setting-sources', '--disable-slash-commands', '--append-system-prompt-file', '--include-partial-messages', '--system-prompt-snapshot']
const verifiedFlags = new Map<string, { identity: string, flags: Set<string> }>()

/**
 * Script launchers can delegate to a changing installation without changing themselves.
 * Cache only native executables and check both the resolved target and its file metadata.
 */
function capabilityKey (executable: string): string | undefined {
  try {
    const real = fs.realpathSync(executable)
    const stat = fs.statSync(real)
    if (!stat.isFile()) return undefined
    const head = Buffer.alloc(4)
    const fd = fs.openSync(real, 'r')
    try { if (fs.readSync(fd, head, 0, head.length, 0) !== head.length) return undefined } finally { fs.closeSync(fd) }
    const magic = head.toString('hex')
    if (magic !== '7f454c46' && !magic.startsWith('4d5a') && !/^(?:feedfac[ef]|c[ef]faedfe|cafebab[ef]|b[ef]bafeca)$/.test(magic)) return undefined
    return [real, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('\0')
  } catch { return undefined }
}

export function forgetClaudeCapabilities (executable: string): void { verifiedFlags.delete(executable) }

export async function inspectClaudeCode (configured: string, cwd: string, signal: AbortSignal, env?: NodeJS.ProcessEnv, requiredFlags: string[] = []): Promise<string> {
  const executable = resolveClaudeExecutable(configured)
  const run = (args: string[], authStatus = false) => runClaudeProcess({ executable, args, cwd, env, signal, timeoutMs: 15000, authStatus })
  const flags = [...new Set([...BASE_FLAGS, ...requiredFlags])]
  const identity = capabilityKey(executable)
  const cached = verifiedFlags.get(executable)
  const known = cached?.identity === identity ? cached?.flags : undefined
  if (!known || flags.some(flag => !known.has(flag))) {
    const help = await run(['--help'])
    const hasFlag = (flag: string) => new RegExp(`(?:^|[\\s,])${flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s,=\\[])`).test(help)
    for (const flag of flags) {
      if (known?.has(flag) || hasFlag(flag)) continue
      if (flag === '--append-system-prompt-file' || flag === '--max-turns') {
        // Recent official CLI builds omit these value-taking options from --help.
        // A missing argument stops in the parser before authentication or inference.
        const supported = await run(['-p', flag]).then(() => false, error => {
          if (signal.aborted) throw error
          return new RegExp(`${flag}[^\\r\\n]*argument missing`, 'i').test(String(error.message))
        })
        if (supported) continue
      }
      throw new Error(`Claude Code CLI 缺少 ${flag}；请更新官方 CLI 后重试。`)
    }
    // Re-key after the checks: the file must not have changed while it was being inspected.
    if (identity && capabilityKey(executable) === identity) {
      if (verifiedFlags.size >= 32 && !verifiedFlags.has(executable)) verifiedFlags.delete(verifiedFlags.keys().next().value)
      verifiedFlags.set(executable, { identity, flags: new Set([...(known || []), ...flags]) })
    }
  }
  let auth: any
  let status: string
  try { status = await run(['auth', 'status'], true) } catch (error: any) {
    if (signal.aborted) throw error
    throw new Error(`Claude Code CLI auth status probe failed before inference. CLI: ${executable}\n${redactMemory(String(error.message), 2000)}\nInspect the CLI installation and launcher; this failure does not establish that the account is logged out.`)
  }
  try { auth = JSON.parse(status) } catch {
    throw new Error(`Claude Code CLI auth status returned invalid JSON. CLI: ${executable}. Check CLI protocol compatibility; no inference was submitted.`)
  }
  if (typeof auth?.loggedIn !== 'boolean') throw new Error(`Claude Code CLI auth status returned an unsupported status schema. CLI: ${executable}. No inference was submitted.`)
  if (auth.loggedIn !== true) throw Object.assign(new Error(env?.CLAUDE_CONFIG_DIR ? 'Selected Claude Code configuration is not logged in. Run its official login command, then reconnect.' : 'Claude Code 尚未登录；请在本机终端运行 claude auth login 完成官方登录。'), { code: 'authentication_required' })
  return executable
}
