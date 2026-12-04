import { promises as fs } from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createHash, randomBytes } from 'crypto'
import type { AgentSettings } from './config'
import { environmentValue, normalizeExecutable } from './codex-executable'

export type NativeEngine = 'codex' | 'claude-code'
export type SessionSpaceConfig = { mode: 'system' } | { mode: 'tabby'; spaceId: string }
export type NativeSpaceChoice = 'tabby' | 'system-scoped' | 'system'
export interface NativeSessionSpace {
  engine: NativeEngine
  key: string
  root?: string
  native?: string
}
/** True when Tabby isolates session ownership, thread references, locks and client lifecycle. */
export function isScopedSessionSpace (space?: NativeSessionSpace): boolean {
  return !!(space?.native || space?.root)
}
/** True when the CLI reuses its system home/login while isolating Tabby's session index. */
export function isSharedLoginSessionSpace (space?: NativeSessionSpace): boolean {
  return !!space?.root && !space.native
}
const codexCredentialKeys = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN']
const claudeCredentialKeys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']
const localCodexLoginFile = '.tabby-codex-local-login'

/** Missing settings preserve existing native references, while unused engines
 * start private. IDs depend on connection identity, never display names/cwd. */
export function sessionSpaceConfig (settings: AgentSettings, engine: NativeEngine): SessionSpaceConfig {
  const configured = settings.cliSessionSpaces?.[engine]
  if (configured) {
    if (configured.mode === 'system') return { mode: 'system' }
    if (configured.mode !== 'tabby' || !/^[a-f0-9]{32}$/.test(configured.spaceId)) throw new Error('Invalid session space configuration')
    return { mode: 'tabby', spaceId: configured.spaceId }
  }
  const references = engine === 'codex' ? { ...settings.threads, ...settings.tabToolThreads } : settings.claudeThreads
  if (Object.values(references || {}).some(value => typeof value === 'string' && value)) return { mode: 'system' }
  return privateSpaceConfig(engine)
}

export function privateSpaceConfig (engine: NativeEngine): { mode: 'tabby'; spaceId: string } {
  return { mode: 'tabby', spaceId: createHash('sha256').update('tabby-ai-tools:space:v1:' + engine).digest('hex').slice(0, 32) }
}

export function sharedLoginSpaceId (engine: NativeEngine = 'codex'): string {
  return createHash('sha256').update('tabby-ai-tools:shared-login-space:v1:' + engine).digest('hex').slice(0, 32)
}

export function systemLoginSpaceField (engine: NativeEngine): 'codexSystemLoginSpace' | 'claudeSystemLoginSpace' {
  return engine === 'codex' ? 'codexSystemLoginSpace' : 'claudeSystemLoginSpace'
}

export function systemLoginSpaceId (settings: AgentSettings, engine: NativeEngine): string | undefined {
  if (settings.cliSessionSpaces?.[engine]?.mode !== 'system') return undefined
  const raw = settings[systemLoginSpaceField(engine)]
  if (raw === undefined || raw === '') return undefined
  if (typeof raw !== 'string' || !/^[a-f0-9]{32}$/.test(raw) || raw === privateSpaceConfig(engine).spaceId) throw new Error('Invalid session space configuration')
  return raw
}

export function nativeSpaceChoice (settings: AgentSettings, engine: NativeEngine): NativeSpaceChoice {
  const config = sessionSpaceConfig(settings, engine)
  if (config.mode === 'tabby') return 'tabby'
  return systemLoginSpaceId(settings, engine) ? 'system-scoped' : 'system'
}

export function resolveSessionSpace (dataRoot: string | undefined, engine: NativeEngine, config: SessionSpaceConfig, systemLoginScope?: string): NativeSessionSpace {
  if (config.mode === 'system') {
    if (systemLoginScope) {
      if (!dataRoot) throw new Error('Cannot locate the Tabby data directory for Tabby-scoped sessions')
      if (!/^[a-f0-9]{32}$/.test(systemLoginScope)) throw new Error('Invalid session space ID')
      return { engine, key: systemLoginScope, root: path.join(dataRoot, 'spaces', systemLoginScope) }
    }
    return { engine, key: 'system:' + engine }
  }
  if (!dataRoot) throw new Error('Cannot locate the Tabby data directory for private sessions')
  if (!/^[a-f0-9]{32}$/.test(config.spaceId)) throw new Error('Invalid session space ID')
  const root = path.join(dataRoot, 'spaces', config.spaceId)
  return { engine, key: config.spaceId, root, native: path.join(root, 'native') }
}

export function resolveConfiguredSessionSpace (dataRoot: string | undefined, settings: AgentSettings, engine: NativeEngine): NativeSessionSpace {
  return resolveSessionSpace(dataRoot, engine, sessionSpaceConfig(settings, engine), systemLoginSpaceId(settings, engine))
}

export async function prepareSessionSpace (space: NativeSessionSpace): Promise<void> {
  if (!space.root) return
  await fs.mkdir(space.root, { recursive: true, mode: 0o700 })
  if ((await fs.lstat(space.root)).isSymbolicLink()) throw new Error('Private session directories must not link to another space')
  const storage = space.native ? 'private' : 'shared-login'
  const manifest = space.native
    ? { version: 1, engine: space.engine, spaceId: space.key }
    : { version: 1, engine: space.engine, spaceId: space.key, storage }
  const file = path.join(space.root, 'manifest.json')
  const existing = await readIfPresent(file)
  if (existing !== undefined || !await publishPrivateFile(file, JSON.stringify(manifest), false)) {
    const saved = JSON.parse(existing ?? await fs.readFile(file, 'utf8'))
    if (saved.version !== 1 || saved.engine !== space.engine || saved.spaceId !== space.key || (saved.storage || 'private') !== storage) {
      throw new Error('Session space belongs to another connection')
    }
  }
  if (space.native) {
    await fs.mkdir(space.native, { recursive: true, mode: 0o700 })
    if ((await fs.lstat(space.native)).isSymbolicLink()) throw new Error('Private session directories must not link to another space')
  }
}

function parseAuthCache (cache: string): any {
  try { return JSON.parse(cache) } catch { return undefined }
}

function codexLogin (auth: any): boolean {
  return !!auth && (!auth.auth_mode || auth.auth_mode === 'chatgpt') && typeof auth.tokens?.access_token === 'string' && !!auth.tokens.access_token
}

function tokenClaims (token: unknown): any {
  if (typeof token !== 'string') return undefined
  const payload = token.split('.')[1]
  return payload ? parseAuthCache(Buffer.from(payload, 'base64url').toString('utf8')) : undefined
}

function codexIdentity (auth: any): string | undefined {
  const access = tokenClaims(auth.tokens.access_token)
  const id = tokenClaims(auth.tokens.id_token)
  const claims = access?.['https://api.openai.com/auth']
  const user = claims?.chatgpt_user_id || id?.['https://api.openai.com/auth']?.chatgpt_user_id || access?.sub || id?.sub
  const account = auth.tokens.account_id || claims?.chatgpt_account_id
  if (typeof user === 'string' && user && typeof account === 'string' && account) return JSON.stringify([user, account])
}

function importedCredential (auth: any): string | undefined {
  const owner = auth?.tokens?.login_owner_id
  const token = auth?.tokens?.refresh_token
  // New Codex versions preserve the owner ID through token refreshes. Older
  // versions can prove provenance only while the imported refresh token matches.
  const proof = typeof owner === 'string' && owner ? ['owner', owner] : typeof token === 'string' && token ? ['refresh', token] : undefined
  if (proof) return createHash('sha256').update(JSON.stringify(proof)).digest('hex')
}

async function readIfPresent (file: string): Promise<string | undefined> {
  try { return await fs.readFile(file, 'utf8') }
  catch (error: any) { if (error.code !== 'ENOENT') throw error }
}

async function publishPrivateFile (target: string, content: string, replace: boolean, expected?: string): Promise<boolean> {
  const temporary = path.join(path.dirname(target), `.tabby-${randomBytes(16).toString('hex')}.tmp`)
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    try { await handle.writeFile(content) } finally { await handle.close() }
    if (replace) {
      if (expected !== undefined && await readIfPresent(target) !== expected) return false
      await fs.rename(temporary, target)
      return true
    }
    try { await fs.link(temporary, target); return true }
    catch (error: any) { if (error.code === 'EEXIST') return false; throw error }
  } finally {
    try { await fs.unlink(temporary) } catch (error: any) { if (error.code !== 'ENOENT') throw error }
  }
}

/** Codex cache imports require provenance. Claude owns its login entirely:
 * copied rotating OAuth grants can invalidate the original or private login. */
export async function initializeNativeAuth (space: NativeSessionSpace | undefined, inherited: NodeJS.ProcessEnv, options: { home?: string; replaceExisting?: boolean; automatic?: boolean } = {}): Promise<boolean> {
  if (!space?.native || space.engine !== 'codex') return false
  const filename = 'auth.json'
  const home = options.home || os.homedir()
  const target = path.join(space.native, filename)
  const importRecord = path.join(space.native, '.tabby-codex-auth-import')
  try {
    const existing = await fs.lstat(target).catch((error: any) => { if (error.code !== 'ENOENT') throw error })
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) return false
    const recordedImport = existing ? await readIfPresent(importRecord) : undefined
    if (existing && !options.replaceExisting && recordedImport) return false
    const localLogin = path.join(space.native, localCodexLoginFile)
    if (await readIfPresent(localLogin) !== undefined) return false
    let sourceHome = normalizeExecutable(environmentValue(inherited, 'CODEX_HOME', process.platform === 'win32') || path.join(home, '.codex'))
    if (/^~[/\\]/.test(sourceHome)) sourceHome = path.join(home, sourceHome.slice(2))
    const source = path.join(sourceHome, filename)
    if (path.resolve(source) === path.resolve(target)) return false
    const cache = await readIfPresent(source)
    if (!cache) return false
    const auth = parseAuthCache(cache)
    if (!codexLogin(auth)) return false
    const sourceImport = importedCredential(auth)
    const previousCache = existing ? await readIfPresent(target) : undefined
    if (existing && previousCache === undefined) return false
    if (previousCache !== undefined) {
      const previous = parseAuthCache(previousCache)
      const previousImport = importedCredential(previous)
      if (!options.replaceExisting) {
        // Recognize an older Tabby installation only when the grant still matches.
        if (sourceImport && sourceImport === previousImport) await publishPrivateFile(importRecord, sourceImport, false)
        return false
      }
      if (!codexLogin(previous) || previous.tokens.access_token === auth.tokens.access_token) return false
      if (options.automatic && (!previousImport || recordedImport !== previousImport)) return false
      const identity = codexIdentity(previous)
      if (!identity || identity !== codexIdentity(auth) || !(Date.parse(auth.last_refresh) > Date.parse(previous.last_refresh))) return false
    }
    const expiration = tokenClaims(auth.tokens.access_token)?.exp
    if (typeof expiration === 'number' && expiration * 1000 <= Date.now()) return false
    if (await readIfPresent(localLogin) !== undefined) return false
    const copied = await publishPrivateFile(target, cache, previousCache !== undefined, previousCache)
    if (copied && sourceImport) await publishPrivateFile(importRecord, sourceImport, true)
    return copied
  } catch (error: any) {
    // Do not include parser errors or file contents in a diagnostic.
    throw new Error(`Cannot initialize CLI login cache (${error.code || 'file error'}). Check selected-space login.`)
  }
}

/** Remember an explicit sign-in/sign-out choice. Do not revoke a potentially
 * shared grant when removing it from this local space. */
export async function preferLocalCodexLogin (space: NativeSessionSpace, signOut = false): Promise<void> {
  if (space.engine !== 'codex' || !space.native) throw new Error('Select a private Codex space.')
  await publishPrivateFile(path.join(space.native, localCodexLoginFile), '1', false)
  if (signOut) {
    try { await fs.unlink(path.join(space.native, 'auth.json')) }
    catch (error: any) { if (error.code !== 'ENOENT') throw error }
  }
}

export async function requirePrivateCodexLogin (space?: NativeSessionSpace): Promise<void> {
  if (space?.engine !== 'codex' || !space.native) return
  if (await readIfPresent(path.join(space.native, localCodexLoginFile)) === undefined) return
  try { await fs.access(path.join(space.native, 'auth.json')) }
  catch (error: any) {
    if (error.code !== 'ENOENT') throw error
    throw new Error('Codex is not logged in to ChatGPT.')
  }
}

export function sessionEnvironment (space: NativeSessionSpace | undefined, inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...inherited }
  if (!space?.native) return env
  const owned = space.engine === 'codex' ? ['CODEX_HOME', 'CODEX_SQLITE_HOME', ...codexCredentialKeys] : ['CLAUDE_CONFIG_DIR', ...claudeCredentialKeys]
  for (const key of Object.keys(env)) if (owned.includes(key.toUpperCase())) delete env[key]
  if (space.engine === 'codex') { env.CODEX_HOME = space.native; env.CODEX_SQLITE_HOME = space.native }
  else env.CLAUDE_CONFIG_DIR = space.native
  return env
}

export function codexSpaceArgs (space?: NativeSessionSpace): string[] {
  return space?.native ? ['-c', 'sqlite_home=' + JSON.stringify(space.native), '-c', 'log_dir=' + JSON.stringify(path.join(space.native, 'logs')), '-c', 'cli_auth_credentials_store="file"'] : []
}

export function spaceThreads (settings: AgentSettings, engine: NativeEngine, space: NativeSessionSpace): Record<string, string> {
  if (!isScopedSessionSpace(space)) return engine === 'codex' ? settings.threads ||= {} : settings.claudeThreads ||= {}
  settings.spaceThreads ||= {}
  return settings.spaceThreads[space.key] ||= {}
}

/** Display/copy only. This string is never evaluated by the plugin. */
export function nativeLoginCommand (space: NativeSessionSpace, executable: string, windows = process.platform === 'win32'): string {
  const args = space.engine === 'codex' ? [...codexSpaceArgs(space), 'login', '--device-auth'] : ['auth', 'login']
  const quote = (value: string): string => windows ? "'" + value.replace(/'/g, "''") + "'" : "'" + value.replace(/'/g, "'\\''") + "'"
  const env = sessionEnvironment(space, {})
  const clear = space.native ? space.engine === 'codex' ? codexCredentialKeys : claudeCredentialKeys : []
  const command = [quote(executable), ...args.map(quote)].join(' ')
  if (windows) {
    const keys = [...clear, ...Object.keys(env)].map(quote).join(', ')
    const setup = [...clear.map(key => `Remove-Item Env:${key} -ErrorAction SilentlyContinue`), ...Object.entries(env).map(([key, value]) => `$env:${key} = ${quote(value!)}`), '& ' + command].join('\n')
    return `& {\n$tabbyLoginEnv = @{}\n$tabbyLoginKeys = @(${keys})\nforeach ($tabbyLoginKey in $tabbyLoginKeys) { $tabbyLoginEnv[$tabbyLoginKey] = [Environment]::GetEnvironmentVariable($tabbyLoginKey, 'Process') }\ntry {\n${setup}\n} finally {\nforeach ($tabbyLoginKey in $tabbyLoginKeys) { [Environment]::SetEnvironmentVariable($tabbyLoginKey, $tabbyLoginEnv[$tabbyLoginKey], 'Process') }\n}\n}`
  }
  return 'env ' + [...clear.flatMap(key => ['-u', key]), ...Object.entries(env).map(([key, value]) => key + '=' + quote(value!))].join(' ') + ' ' + command
}
