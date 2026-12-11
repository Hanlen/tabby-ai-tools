import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import { spawn as spawnWindowsLauncher } from 'cross-spawn'
import { codexEnvironment } from './codex-executable'
import { terminateCodexProcess } from './codex-process'

export interface VersionContext {
  signal?: AbortSignal
  versionTimeoutMs?: number
  cwd?: string
  validateCandidate?: (executable: string, version: Version | undefined) => void
}

export interface Version { core: number[]; prerelease?: string[] }
export interface VersionAttempt { version?: Version; reason?: string; detail?: string | number }
export interface VersionCandidate { executable: string; attempts: VersionAttempt[]; version?: Version; rejection?: string }
export interface VersionSelection { candidates: VersionCandidate[]; selected?: VersionCandidate }

export function formatVersion (version: Version): string {
  return version.core.join('.') + (version.prerelease ? '-' + version.prerelease.join('.') : '')
}

export function parseVersion (output: string): Version | undefined {
  const match = /^codex(?:-cli)?\s+(\d+)\.(\d+)\.(\d+)(?:-([\da-z.-]+))?(?:\+[\da-z.-]+)?$/i.exec(output.trim())
  if (!match) return undefined
  const core = match.slice(1, 4).map(Number)
  if (!core.every(Number.isSafeInteger)) return undefined
  return { core, prerelease: match[4]?.split('.') }
}

export function compareVersions (a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i]
  if (!a.prerelease || !b.prerelease) return a.prerelease ? -1 : b.prerelease ? 1 : 0
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i++) {
    const left = a.prerelease[i]; const right = b.prerelease[i]
    if (left === right) continue
    if (left === undefined) return -1
    if (right === undefined) return 1
    const ln = /^\d+$/.test(left); const rn = /^\d+$/.test(right)
    if (ln && rn) return left.length - right.length || (left < right ? -1 : 1)
    if (ln !== rn) return ln ? -1 : 1
    return left < right ? -1 : 1
  }
  return 0
}

/** Read-only --version probe. Never starts a model or runs an installer. */
async function probeVersion (executable: string, env: NodeJS.ProcessEnv, context: VersionContext, timeoutMs: number): Promise<VersionAttempt> {
  return new Promise(resolve => {
    const cancelled = { reason: '版本探测已取消' }
    if (context.signal?.aborted) return resolve(cancelled)
    const launchFailure = (error: NodeJS.ErrnoException): VersionAttempt => ({ reason: '无法启动版本探测（{0}）', detail: error.code || 'unknown' })
    const launch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable) ? spawnWindowsLauncher : spawn
    let child: ChildProcessWithoutNullStreams
    try {
      child = launch(executable, ['--version'], {
        cwd: context.cwd, env: codexEnvironment(env), shell: false, windowsHide: true,
        detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
      }) as ChildProcessWithoutNullStreams
    } catch (error: any) {
      resolve(launchFailure(error))
      return
    }
    let settled = false
    let output = ''
    let bytes = 0
    const finish = async (value: VersionAttempt, closed = false): Promise<void> => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      context.signal?.removeEventListener('abort', abort)
      if (!closed) {
        try { await terminateCodexProcess(child, { env, graceMs: 0, killTimeoutMs: 500 }) } catch { /* Discard this probe. */ }
      }
      child.stdout.destroy()
      child.stderr.destroy()
      resolve(value)
    }
    const abort = (): void => { void finish(cancelled) }
    const timer = setTimeout(() => { void finish({ reason: '版本探测超时（{0} 毫秒）', detail: timeoutMs }) }, timeoutMs)
    context.signal?.addEventListener('abort', abort, { once: true })
    child.stdin.on('error', () => {})
    const pipeError = () => { void finish({ reason: '读取版本探测输出失败' }) }
    child.stdout.on('error', pipeError)
    child.stderr.on('error', pipeError)
    child.on('error', error => { void finish(launchFailure(error)) })
    child.stdin.end()
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data: Buffer) => {
      bytes += data.length
      if (bytes > 16384) void finish({ reason: '版本探测输出超过 16 KiB' })
      else if (stream === child.stdout) output += data.toString('utf8')
    })
    child.on('close', (code, signal) => {
      if (code !== 0) return void finish({ reason: '版本探测退出（{0}）', detail: code ?? signal ?? 'unknown' }, true)
      const version = parseVersion(output)
      void finish(version ? { version } : { reason: '无法解析 Codex 版本号' }, true)
    })
    if (context.signal?.aborted) abort()
  })
}

/** Preserve discovery order on equal/unknown versions; never rank by file dates. */
export async function selectCodexVersion (candidates: string[], env: NodeJS.ProcessEnv, context: VersionContext = {}): Promise<VersionSelection> {
  const unique = [...new Set(candidates)]
  const results: VersionCandidate[] = new Array(unique.length)
  let cursor = 0
  await Promise.all(Array.from({ length: Math.min(4, unique.length) }, async () => {
    while (cursor < unique.length && !context.signal?.aborted) {
      const index = cursor++
      const executable = unique[index]
      const first = await probeVersion(executable, env, context, context.versionTimeoutMs ?? 1500)
      const attempts = [first]
      if (!first.version && !context.signal?.aborted) {
        attempts.push(await probeVersion(executable, env, context, context.versionTimeoutMs ?? 4500))
      }
      results[index] = { executable, attempts, version: attempts[attempts.length - 1].version }
    }
  }))
  if (context.signal?.aborted) throw new Error('Codex app-server was closed during CLI discovery')
  let selected: VersionCandidate | undefined
  for (const candidate of results) {
    try { context.validateCandidate?.(candidate.executable, candidate.version) } catch (error: any) {
      candidate.rejection = error.message
      continue
    }
    if (!selected || candidate.version && (!selected.version || compareVersions(candidate.version, selected.version) > 0)) selected = candidate
  }
  return { candidates: results, selected }
}
