import * as os from 'os'
import * as path from 'path'
import { executableFile, environmentValue, normalizeExecutable, ExecutableContext } from './codex-executable'
import { AcpClient, AcpInitializeResult, AcpSessionResult, acpSelectOption, acpSelectValues } from './acp-client'

export function resolveAcpExecutable (name: 'WorkBuddy' | 'Grok', aliases: string[], configured: string, context: ExecutableContext): string {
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
      throw new Error(`找不到 ${name} CLI（${aliases.join(' / ')}）；请检查自定义可执行文件路径，或在 Settings → AI Tools → ${name} 中留空以自动查找。`)
    }
  }
  const automatic = !raw || aliases.includes(raw)
  const commands = !raw ? aliases : [raw]
  const pathDirs = (environmentValue(env, 'PATH', windows) || '')
    .split(windows ? ';' : ':')
    .map(entry => normalizeExecutable(entry))
    .filter(Boolean)
  const fallbackDirs: string[] = []
  if (automatic) {
    if (name === 'Grok') {
      const bin = environmentValue(env, 'GROK_BIN_DIR', windows)
      if (bin && paths.isAbsolute(bin)) fallbackDirs.push(bin)
      fallbackDirs.push(paths.join(home, '.grok', 'bin'))
    }
    if (windows) {
      const localAppData = environmentValue(env, 'LOCALAPPDATA', true) || paths.join(home, 'AppData', 'Local')
      const appData = environmentValue(env, 'APPDATA', true) || paths.join(home, 'AppData', 'Roaming')
      if (name === 'WorkBuddy') fallbackDirs.push(paths.join(localAppData, 'codebuddy', 'bin'))
      fallbackDirs.push(paths.join(appData, 'npm'))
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
  throw new Error(`找不到 ${name} CLI（${aliases.join(' / ')}）；请先安装官方 CLI，或在 Settings → AI Tools → ${name} 中填写有效的可执行文件路径。`)
}

/** Rediscover only after a proven spawn failure. No RPC or user turn is retried. */
export async function startLocalAcp<T extends AcpClient> (
  resolve: () => string, create: (executable: string) => T, automatic: boolean, signal?: AbortSignal,
): Promise<{ executable: string; client: T; info: AcpInitializeResult }> {
  let retriedSpawn = false

  for (;;) {
    if (signal?.aborted) throw new Error('请求已停止')
    const executable = resolve()
    const client = create(executable)
    const abort = () => { void client.close().catch(() => undefined) }
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    try {
      const info = await client.initialize()
      if (signal?.aborted) {
        await client.close()
        throw new Error('请求已停止')
      }
      return { executable, client, info }
    } catch (error: any) {
      await client.close()
      if (signal?.aborted) throw new Error('请求已停止')
      if (!retriedSpawn && !client.spawned && error?.code === 'ENOENT' && automatic) {
        retriedSpawn = true
        continue
      }
      throw error
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }
}

/** Validate and apply explicit model / thought_level strictly against ACP-advertised selectors. */
export async function applyAcpModel (name: string, client: AcpClient, sessionId: string, session: AcpSessionResult, model: string, effort: string): Promise<AcpSessionResult> {
  if (!model && !effort) return session
  const selector = acpSelectOption(session, 'model')
  let expectedModel = selector?.currentValue || ''
  if (selector) {
    if (model && model !== expectedModel) {
      const options = acpSelectValues(selector)
      if (!options.some(option => option.value === model)) throw new Error(`${name} CLI 无法选择模型：${model}`)
      session = await client.request('session/set_config_option', { sessionId, configId: selector.id, value: model }, 15000)
      if (acpSelectOption(session, 'model')?.currentValue !== model) throw new Error(`${name} CLI 无法选择模型：${model}`)
      expectedModel = model
    }
  } else if (model) {
    const legacy = session?.models
    if (!legacy) throw new Error(`${name} CLI 未提供模型选择能力，无法选择模型：${model}`)
    const available = Array.isArray(legacy.availableModels) ? legacy.availableModels : []
    if (model !== legacy.currentModelId) {
      if (!available.some(option => option.modelId === model)) throw new Error(`${name} CLI 无法选择模型：${model}`)
      await client.request('session/set_model', { sessionId, modelId: model }, 15000)
    }
  }
  if (effort) {
    const thinking = acpSelectOption(session, 'thought_level')
    if (!thinking) throw new Error(`${name} CLI 不支持推理强度设置：${effort}`)
    if (thinking.currentValue !== effort) {
      if (!acpSelectValues(thinking).some(level => level.value === effort)) throw new Error(`${name} CLI 不支持此推理强度：${effort}`)
      const updated = await client.request('session/set_config_option', { sessionId, configId: thinking.id, value: effort }, 15000)
      if (acpSelectOption(updated, 'thought_level')?.currentValue !== effort) throw new Error(`${name} CLI 不支持此推理强度：${effort}`)
      const afterModel = acpSelectOption(updated, 'model')
      if (selector && afterModel && afterModel.currentValue !== expectedModel) throw new Error(`${name} CLI 无法选择模型：${expectedModel}`)
      session = updated
    }
  }
  return session
}
