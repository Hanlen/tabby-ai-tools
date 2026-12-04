const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const ts = require('typescript')
const Module = require('node:module')
const original = Module._load
Module._load = function (name, parent, main) {
  if (name === '@angular/core') return { Injectable: () => x => x, Component: () => x => x }
  if (name === 'tabby-core' || name === 'tabby-terminal') return {}
  if (name === 'tabby-settings') return { SettingsTabProvider: class {} }
  if (/\.(css|pug)$/.test(name)) return ''
  return original.call(this, name, parent, main)
}
require.extensions['.ts'] = (m, file) => m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true } }).outputText, file)
const { sessionSpaceConfig, resolveSessionSpace, resolveConfiguredSessionSpace, privateSpaceConfig, sharedLoginSpaceId, systemLoginSpaceId, nativeSpaceChoice, isScopedSessionSpace, isSharedLoginSessionSpace, prepareSessionSpace, initializeNativeAuth, sessionEnvironment, codexSpaceArgs, nativeLoginCommand, spaceThreads } = require('../src/session-space.ts')
const { CodexClient } = require('../src/codex-client.ts')
const { CodexService } = require('../src/codex.service.ts')
const { AgentBackendFactory } = require('../src/agent-backend.service.ts')
const { AgentStore } = require('../src/agent-store.ts')
const { ClaudeCodeAgent, claudeCodeProfile } = require('../src/claude-code-agent.ts')
const { CodexSettingsComponent } = require('../src/settings.ts')
Module._load = original
const config = () => ({ executable: 'codex', model: '', reasoningEffort: '', cwd: '', approvalPolicy: 'never', sandbox: 'read-only', threads: {}, tabToolThreads: {}, claudeThreads: {} })
async function temporary (t) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby space '))
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }))
  return root
}
async function launcher (root, name, source) {
  const script = path.join(root, name + '.cjs')
  await fs.promises.writeFile(script, source)
  const exe = path.join(root, process.platform === 'win32' ? name + '.cmd' : name)
  await fs.promises.writeFile(exe, process.platform === 'win32' ? `@"${process.execPath}" "${script}" %*\r\n` : `#!${process.execPath}\nrequire(${JSON.stringify(script)})\n`, { mode: 0o700 })
  return exe
}

test('unused engines get stable private spaces; legacy references and explicit choices retain their scope', async t => {
  const root = await temporary(t), settings = config()
  assert.equal(sessionSpaceConfig(settings, 'codex').mode, 'tabby')
  assert.deepEqual(sessionSpaceConfig(settings, 'codex'), sessionSpaceConfig(config(), 'codex'))
  assert.notDeepEqual(sessionSpaceConfig(settings, 'codex'), sessionSpaceConfig(settings, 'claude-code'))
  settings.tabToolThreads[root] = 'legacy'
  assert.equal(sessionSpaceConfig(settings, 'codex').mode, 'system')
  assert.equal(sessionSpaceConfig(settings, 'claude-code').mode, 'tabby')
  const space = resolveSessionSpace(root, 'codex', privateSpaceConfig('codex'))
  settings.cliSessionSpaces = { codex: privateSpaceConfig('codex') }
  assert.equal(sessionSpaceConfig(settings, 'codex').mode, 'tabby')
  spaceThreads(settings, 'codex', space)[root] = 'private'
  assert.equal(settings.tabToolThreads[root], 'legacy')
  assert.equal(settings.spaceThreads[space.key][root], 'private')
  await prepareSessionSpace(space); await prepareSessionSpace(space)
  const manifest = JSON.parse(await fs.promises.readFile(path.join(space.root, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest, { version: 1, engine: 'codex', spaceId: space.key })
  await assert.rejects(prepareSessionSpace({ ...space, engine: 'claude-code' }), /another connection/)
  assert.throws(() => resolveSessionSpace(undefined, 'codex', privateSpaceConfig('codex')), /data directory/)
})

test('owned environment and login commands isolate storage without changing parent variables or leaking API credentials', async t => {
  const root = await temporary(t), space = resolveSessionSpace(root, 'codex', privateSpaceConfig('codex'))
  const inherited = { CODEX_HOME: 'system', codex_sqlite_home: 'outside', OPENAI_API_KEY: 'not-copied', HTTPS_PROXY: 'https://proxy.invalid' }
  const env = sessionEnvironment(space, inherited)
  assert.equal(env.CODEX_HOME, space.native); assert.equal(env.CODEX_SQLITE_HOME, space.native)
  assert.equal(env.codex_sqlite_home, undefined); assert.equal(env.OPENAI_API_KEY, undefined)
  assert.equal(inherited.CODEX_HOME, 'system'); assert.equal(env.HTTPS_PROXY, inherited.HTTPS_PROXY)
  const claude = resolveSessionSpace(root, 'claude-code', privateSpaceConfig('claude-code'))
  const clean = sessionEnvironment(claude, { CLAUDE_CONFIG_DIR: 'outside', ANTHROPIC_API_KEY: 'secret', CLAUDE_CODE_USE_VERTEX: '1' })
  assert.equal(clean.CLAUDE_CONFIG_DIR, claude.native); assert.equal(clean.ANTHROPIC_API_KEY, undefined); assert.equal(clean.CLAUDE_CODE_USE_VERTEX, undefined)
  const cmd = nativeLoginCommand(space, "/tmp/it's a cli", false)
  assert.match(cmd, /--device-auth/); assert.match(cmd, /sqlite_home=/); assert.match(cmd, /'\\''/)
  assert.doesNotMatch(cmd, /not-copied/)
  const ps = nativeLoginCommand(claude, "C:\\it's a cli\\claude.exe", true)
  assert.match(ps, /\$env:CLAUDE_CONFIG_DIR/); assert.match(ps, /it''s/); assert.match(ps, /'auth' 'login'/)
})

test('an empty private Codex home inherits only the ChatGPT cache, once and with private permissions', async t => {
  const root = await temporary(t), home = path.join(root, 'user'), source = path.join(home, '.codex')
  await fs.promises.mkdir(source, { recursive: true })
  const cache = JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'fixture-access', refresh_token: 'fixture-refresh' } })
  await fs.promises.writeFile(path.join(source, 'auth.json'), cache)
  await fs.promises.writeFile(path.join(source, 'history.jsonl'), 'system-history')
  await fs.promises.writeFile(path.join(source, 'config.toml'), 'system-config')
  const space = resolveSessionSpace(root, 'codex', privateSpaceConfig('codex'))
  await prepareSessionSpace(space)
  const copied = await Promise.all(Array.from({ length: 4 }, () => initializeNativeAuth(space, {}, { home })))
  assert.equal(copied.filter(Boolean).length, 1)
  const target = path.join(space.native, 'auth.json')
  assert.equal(await fs.promises.readFile(target, 'utf8'), cache)
  assert.deepEqual((await fs.promises.readdir(space.native)).sort(), ['.tabby-codex-auth-import', 'auth.json'])
  if (process.platform !== 'win32') assert.equal((await fs.promises.stat(target)).mode & 0o777, 0o600)
  await fs.promises.writeFile(target, 'space-local-login')
  assert.equal(await initializeNativeAuth(space, {}, { home }), false)
  assert.equal(await fs.promises.readFile(target, 'utf8'), 'space-local-login')
  assert.equal(await fs.promises.readFile(path.join(source, 'auth.json'), 'utf8'), cache)
})

test('login initialization honors the discovered Codex home and leaves missing or non-ChatGPT caches alone', async t => {
  const root = await temporary(t), source = path.join(root, 'custom home')
  const space = resolveSessionSpace(root, 'codex', privateSpaceConfig('codex'))
  await prepareSessionSpace(space)
  await fs.promises.mkdir(source)
  const env = { CODEX_HOME: source, OPENAI_API_KEY: 'must-not-import' }
  assert.equal(await initializeNativeAuth(space, env, { home: root }), false)
  for (const cache of ['invalid fixture-private-data', 'null', JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'fixture-key' }), JSON.stringify({ tokens: {} })]) {
    await fs.promises.writeFile(path.join(source, 'auth.json'), cache)
    assert.equal(await initializeNativeAuth(space, env, { home: root }), false)
  }
  const cache = JSON.stringify({ tokens: { access_token: 'fixture-access' } })
  await fs.promises.writeFile(path.join(source, 'auth.json'), cache)
  assert.equal(await initializeNativeAuth(resolveSessionSpace(root, 'codex', { mode: 'system' }), env, { home: root }), false)
  assert.equal(await initializeNativeAuth(resolveSessionSpace(root, 'claude-code', privateSpaceConfig('claude-code')), env, { home: root }), false)
  assert.deepEqual(await fs.promises.readdir(space.native), [])
  assert.equal(await initializeNativeAuth(space, { CODEX_HOME: '"~/custom home"' }, { home: root }), true)
  assert.equal(await fs.promises.readFile(path.join(space.native, 'auth.json'), 'utf8'), cache)
})

test('Claude private authentication never imports or replaces a rotating system OAuth grant', async t => {
  const root = await temporary(t), source = path.join(root, 'system')
  const space = resolveSessionSpace(root, 'claude-code', privateSpaceConfig('claude-code'))
  await prepareSessionSpace(space)
  await fs.promises.mkdir(source)
  const system = JSON.stringify({ claudeAiOauth: { accessToken: 'system-token', refreshToken: 'rotating-grant' } })
  await fs.promises.writeFile(path.join(source, '.credentials.json'), system)
  const env = { CLAUDE_CONFIG_DIR: source }
  assert.equal(await initializeNativeAuth(space, env), false)
  assert.deepEqual(await fs.promises.readdir(space.native), [])
  const local = path.join(space.native, '.credentials.json')
  await fs.promises.writeFile(local, 'independent-login')
  for (const automatic of [false, true]) {
    assert.equal(await initializeNativeAuth(space, env, { replaceExisting: true, automatic }), false)
    assert.equal(await fs.promises.readFile(local, 'utf8'), 'independent-login')
  }
  assert.equal(await fs.promises.readFile(path.join(source, '.credentials.json'), 'utf8'), system)
})

const fixtureEpoch = Math.floor(Date.now() / 1000)
function fixtureLogin (day, { user = 'same-user', account = 'same-workspace', owner = 'original-grant', expired = false } = {}) {
  const claims = { 'https://api.openai.com/auth': { chatgpt_user_id: user }, exp: fixtureEpoch + (expired ? -60 : 3600), jti: day }
  return { auth_mode: 'chatgpt', tokens: { access_token: 'jwt.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture',
    refresh_token: 'fixture-refresh-' + day, login_owner_id: owner, account_id: account }, last_refresh: `2026-01-0${day}T00:00:00Z` }
}

test('automatic Codex recovery requires a newer system cache for the imported user and workspace', async t => {
  const root = await temporary(t), source = path.join(root, 'original CLI directory')
  const space = resolveSessionSpace(root, 'codex', privateSpaceConfig('codex'))
  const target = path.join(space.native, 'auth.json'), system = path.join(source, 'auth.json')
  const env = { CODEX_HOME: source }, retry = { replaceExisting: true, automatic: true }
  await fs.promises.mkdir(source)
  await prepareSessionSpace(space)
  await fs.promises.writeFile(system, JSON.stringify(fixtureLogin(1)))
  assert.equal(await initializeNativeAuth(space, env), true)
  // Codex can rotate the private refresh token while retaining login ownership.
  await fs.promises.writeFile(target, JSON.stringify(fixtureLogin(2)))
  for (const invalid of [fixtureLogin(1), fixtureLogin(3, { user: 'another-user' }), fixtureLogin(3, { account: 'another-workspace' }), fixtureLogin(3, { expired: true })]) {
    await fs.promises.writeFile(system, JSON.stringify(invalid))
    assert.equal(await initializeNativeAuth(space, env, retry), false)
    assert.deepEqual(JSON.parse(await fs.promises.readFile(target, 'utf8')), fixtureLogin(2))
  }
  const newest = fixtureLogin(3, { owner: 'system-new-grant' })
  await fs.promises.writeFile(system, JSON.stringify(newest))
  assert.equal(await initializeNativeAuth(space, env, retry), true)
  assert.equal(await initializeNativeAuth(space, env, retry), false)
  await fs.promises.writeFile(target, JSON.stringify(fixtureLogin(2, { owner: 'independent-private-login' })))
  assert.equal(await initializeNativeAuth(space, env, retry), false)
  assert.deepEqual(JSON.parse(await fs.promises.readFile(system, 'utf8')), newest)
})

test('real app-server transport separates two persistent stores and restarts when the selected space changes', async t => {
  const root = await temporary(t)
  const source = path.join(root, 'shell Codex home')
  await fs.promises.mkdir(source)
  const system = path.join(source, 'auth.json')
  await fs.promises.writeFile(system, JSON.stringify(fixtureLogin(1)))
  // Discovery may get CODEX_HOME from a login shell rather than process.env.
  t.mock.method(require('../src/codex-discovery.ts'), 'resolveCodexLaunch', async executable => ({ executable, env: { ...process.env, CODEX_HOME: source } }))
  const executable = await launcher(root, 'fixture-codex', `
const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline')
const home = process.env.CODEX_HOME
const file = path.join(home, 'fixture-sessions.json')
readline.createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line)
  if (!msg.method || msg.id === undefined) return
  let result = {}
  if (msg.method === 'thread/start') {
    const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : []
    saved.push(msg.params.id); fs.writeFileSync(file, JSON.stringify(saved))
    result = { thread: { id: msg.params.id }, home, sqlite: process.env.CODEX_SQLITE_HOME, args: process.argv.slice(2) }
  }
  if (msg.method === 'thread/list') result = { data: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : [] }
  const auth = path.join(home, 'auth.json')
  if (msg.method === 'account/read') result = { account: fs.existsSync(auth) ? { type: 'chatgpt' } : null }
  if (msg.method === 'account/rateLimits/read' && fs.existsSync(path.join(home, 'reject-login'))) {
    return process.stdout.write(JSON.stringify({ id: msg.id, error: { code: 401, message: 'Unauthorized' } }) + '\\n')
  }
  if (msg.method === 'account/login/start') {
    result = { loginId: 'fixture-login', authUrl: 'https://auth.openai.com/authorize' }
    setTimeout(() => {
      fs.writeFileSync(auth, JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'private-login' } }))
      process.stdout.write(JSON.stringify({ method: 'account/login/completed', params: { loginId: 'fixture-login', success: true } }) + '\\n')
    }, 30)
  }
  process.stdout.write(JSON.stringify({ id: msg.id, result }) + '\\n')
})`)
  const a = resolveSessionSpace(root, 'codex', privateSpaceConfig('codex'))
  const b = resolveSessionSpace(root, 'codex', { mode: 'tabby', spaceId: 'b'.repeat(32) })
  const client = new CodexClient()
  t.after(() => client.close())
  await client.connect(executable, a)
  assert.equal((await client.request('account/read')).account.type, 'chatgpt')
  const started = await client.request('thread/start', { id: 'A', cwd: root })
  assert.equal(started.home, a.native); assert.equal(started.sqlite, a.native)
  assert.ok(started.args.some(arg => arg.startsWith('sqlite_home=')))
  const pid = client.process.pid
  await client.connect(executable, a); assert.equal(client.process.pid, pid)
  await client.connect(executable, b); assert.notEqual(client.process.pid, pid)
  assert.equal((await client.request('account/read')).account.type, 'chatgpt')
  assert.deepEqual((await client.request('thread/list')).data, [])
  await client.request('thread/start', { id: 'B', cwd: root })
  await client.close(); await client.connect(executable, a)
  assert.deepEqual((await client.request('thread/list')).data, ['A'])
  assert.deepEqual(JSON.parse(await fs.promises.readFile(path.join(b.native, 'fixture-sessions.json'))), ['B'])
  await fs.promises.writeFile(system, JSON.stringify(fixtureLogin(2)))
  await client.refreshAuthentication(executable, a, true)
  assert.equal((await client.request('account/read')).account.type, 'chatgpt')
  assert.deepEqual((await client.request('thread/list')).data, ['A'])
  await fs.promises.writeFile(system, JSON.stringify(fixtureLogin(3)))
  const denied = path.join(a.native, 'reject-login')
  await fs.promises.writeFile(denied, '')
  await assert.rejects(client.refreshAuthentication(executable, a, true), /Unauthorized/)
  await fs.promises.unlink(denied)
  await client.signOut(a)
  await client.connect(executable, a)
  assert.equal((await client.request('account/read')).account, null, 'sign-out persists without importing the system login')
  await assert.rejects(client.request('turn/start', { threadId: 'A' }), /not logged in/)
  let authUrl
  await client.signIn(executable, a, url => { authUrl = url }, new AbortController().signal)
  assert.equal(authUrl, 'https://auth.openai.com/authorize')
  assert.deepEqual((await client.request('thread/list')).data, ['A'])
  assert.deepEqual(JSON.parse(await fs.promises.readFile(system, 'utf8')), fixtureLogin(3))
  await assert.rejects(client.refreshAuthentication(executable, a), /没有可用的更新凭据/)
  assert.equal(JSON.parse(await fs.promises.readFile(path.join(a.native, 'auth.json'))).tokens.access_token, 'private-login')
})

test('Codex browser login handles completion in the same stdout chunk as the start reply', async t => {
  const root = await temporary(t)
  t.mock.method(require('../src/codex-discovery.ts'), 'resolveCodexLaunch', async executable => ({ executable, env: { ...process.env, CODEX_HOME: root } }))
  const executable = await launcher(root, 'fixture-login', `
const readline = require('node:readline')
readline.createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line)
  if (msg.id === undefined) return
  const result = msg.method === 'account/login/start' ? { loginId: 'immediate', authUrl: 'https://auth.openai.com/authorize' } : msg.method === 'account/read' ? { account: { type: 'chatgpt' } } : {}
  const replies = [{ id: msg.id, result }]
  if (msg.method === 'account/login/start') replies.push({ method: 'account/login/completed', params: { loginId: 'immediate', success: true } })
  process.stdout.write(replies.map(value => JSON.stringify(value)).join('\\n') + '\\n')
})`)
  const client = new CodexClient(), controller = new AbortController()
  t.after(() => client.close())
  const deadline = setTimeout(() => controller.abort(), 15000)
  t.after(() => clearTimeout(deadline))
  const space = resolveSessionSpace(root, 'codex', privateSpaceConfig('codex'))
  let opened = 0
  await client.signIn(executable, space, () => opened++, controller.signal)
  assert.equal(opened, 1)
  assert.equal(controller.signal.aborted, false)
  assert.equal(await fs.promises.readFile(path.join(space.native, '.tabby-codex-local-login'), 'utf8'), '1')
  clearTimeout(deadline)
  const cancelled = new AbortController()
  const other = resolveSessionSpace(root, 'codex', { mode: 'tabby', spaceId: 'c'.repeat(32) })
  await assert.rejects(client.signIn(executable, other, () => cancelled.abort(), cancelled.signal), /cancelled/)
  assert.equal(fs.existsSync(path.join(other.native, '.tabby-codex-local-login')), false, 'cancellation wins even if completion was already received')
})

test('Claude auth and inference use the same private space; restart resumes there and foreign IDs are rejected', async t => {
  const root = await temporary(t)
  await fs.promises.copyFile(path.join(__dirname, 'fixtures/claude-cli.cjs'), path.join(root, 'fixture.cjs'))
  await fs.promises.writeFile(path.join(root, 'scenario.json'), JSON.stringify({ captureEnvironment: true, requireLoginCache: true }))
  const sourceDirectory = path.join(root, 'original Claude directory')
  await fs.promises.mkdir(sourceDirectory)
  const originalCredentials = JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-claude-login' }, systemMarker: 'preserve-original' })
  await fs.promises.writeFile(path.join(sourceDirectory, '.credentials.json'), originalCredentials)
  const inherited = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = sourceDirectory
  t.after(() => { if (inherited === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = inherited })
  const executable = await launcher(root, 'fixture-claude', `require('./fixture.cjs')`)
  const settings = { ...config(), cwd: root, claudeExecutable: executable, claudeModel: 'sonnet', defaultInstructions: { mode: 'inline', text: 'private-rule' } }
  const space = resolveSessionSpace(root, 'claude-code', privateSpaceConfig('claude-code'))
  const store = new AgentStore(path.join(space.root, 'index'))
  const agent = new ClaudeCodeAgent(claudeCodeProfile(settings), store, executable, space)
  t.after(() => agent.close())
  await assert.rejects(agent.connect(settings), /not logged in/)
  assert.equal(fs.existsSync(path.join(space.native, '.credentials.json')), false, 'system login must not be copied')
  const command = await agent.authenticationCommand(settings)
  assert.match(command, /CLAUDE_CONFIG_DIR\s*=/)
  assert.match(command, /'auth' 'login'/)
  // Execute the generated command with the offline official-CLI simulator.
  if (process.platform === 'win32') {
    const { execFileSync } = require('node:child_process')
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { env: { ...process.env, ANTHROPIC_API_KEY: 'must-not-inherit' } })
  } else {
    require('node:child_process').execFileSync('/bin/sh', ['-c', command], { env: { ...process.env, ANTHROPIC_API_KEY: 'must-not-inherit' } })
  }
  assert.equal(await fs.promises.readFile(path.join(sourceDirectory, '.credentials.json'), 'utf8'), originalCredentials)
  assert.deepEqual(JSON.parse(await fs.promises.readFile(path.join(root, 'auth-environment.json'), 'utf8')), { configDir: space.native, apiKeyPresent: false })
  await agent.connect(settings)
  const id = await agent.openThread(root, settings)
  const source = { sourceThreadId: 'source', sourceSpace: 'system:claude-code', sourceFingerprint: 'old', cwd: root, messages: [{ role: 'user', content: 'handoff only' }], turns: [], totalTokens: 0 }
  const transferred = await agent.importContext(source, root, settings)
  assert.equal(await agent.importContext(source, root, settings), transferred)
  const done = new Promise(resolve => {
    const observe = event => { if (event.method === 'turn/completed') { agent.off('event', observe); resolve(event.params.turn) } }
    agent.on('event', observe)
  })
  await agent.startTurn(id, 'respond', root, settings)
  assert.equal((await done).status, 'completed')
  const capture = JSON.parse(await fs.promises.readFile(path.join(root, 'capture.json')))
  assert.equal(capture.configDir, space.native)
  assert.equal(JSON.parse(await fs.promises.readFile(path.join(root, 'auth-environment.json'))).configDir, space.native)
  assert.match(capture.system, /private-rule/)
  const restarted = new ClaudeCodeAgent(claudeCodeProfile(settings), store, executable, space)
  t.after(() => restarted.close())
  assert.equal(await restarted.resumeThread(id, root, settings), id)
  const foreign = new ClaudeCodeAgent(claudeCodeProfile(settings), store, executable, { ...space, key: 'foreign' })
  await assert.rejects(foreign.resumeThread(id, root, settings), /空间/)
  assert.equal((await foreign.listSessions(root)).data.length, 0)
  await fs.promises.writeFile(path.join(space.native, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'expired-fixture' } }))
  await assert.rejects(agent.connect(settings), /Claude Code.*登录|Claude Code.*logged in/)
  await assert.rejects(agent.refreshAuthentication(settings), /not logged in/)
  assert.equal(JSON.parse(await fs.promises.readFile(path.join(space.native, '.credentials.json'))).claudeAiOauth.accessToken, 'expired-fixture')
  await fs.promises.writeFile(path.join(space.native, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-claude-login' } }))
  await agent.refreshAuthentication(settings)
  assert.equal(JSON.parse(await fs.promises.readFile(path.join(space.native, '.credentials.json'))).claudeAiOauth.accessToken, 'fixture-claude-login')
  assert.equal(await agent.resumeThread(id, root, settings), id)
})

test('session space settings retain drafts and roll back a failed save without moving legacy history', async t => {
  const root = await temporary(t), settings = { ...config(), threads: { [root]: 'system-session' } }
  const configService = { store: { codexAgent: settings }, save: async () => { throw new Error('disk full') } }
  const component = new CodexSettingsComponent(configService, {}, { run: fn => fn() }, undefined, undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  assert.equal(component.nativeSpaceDraft.mode, 'system')
  component.changeNativeSpace('tabby'); await component.saveNativeSpace()
  assert.equal(settings.cliSessionSpaces, undefined); assert.match(component.nativeNotice, /disk full/)
  assert.equal(component.nativeSpaceDraft.mode, 'tabby')
  configService.save = async () => {}; await component.saveNativeSpace()
  assert.equal(settings.cliSessionSpaces.codex.mode, 'tabby')
  assert.match(component.nativeNotice, /reuses the local login cache/)
  assert.equal(settings.threads[root], 'system-session')
  component.ngOnDestroy()
})

test('native session locks reject a second writer and release after the owner finishes', async t => {
  const store = new AgentStore(await temporary(t))
  const unlock = await store.lockNativeSession('same-native-id')
  await assert.rejects(store.lockNativeSession('same-native-id'), /another window/)
  await unlock()
  const second = await store.lockNativeSession('same-native-id'); await second()
})

test('Codex shared-login config stays backward-compatible, never affects Claude or private mode, and uses system env without copying auth', async t => {
  const root = await temporary(t)
  const settings = { ...config(), cliSessionSpaces: { codex: { mode: 'system' } }, codexSystemLoginSpace: sharedLoginSpaceId() }
  assert.equal(sessionSpaceConfig(settings, 'codex').mode, 'system', 'older parsers see system mode')
  assert.equal(nativeSpaceChoice(settings, 'codex'), 'system-scoped')
  assert.equal(nativeSpaceChoice(settings, 'claude-code'), 'tabby', 'Claude is unaffected')
  const space = resolveConfiguredSessionSpace(root, settings, 'codex')
  assert.equal(space.key, sharedLoginSpaceId())
  assert.notEqual(space.key, privateSpaceConfig('codex').spaceId)
  assert.equal(space.native, undefined)
  assert.ok(space.root)
  assert.equal(isScopedSessionSpace(space), true)
  assert.equal(isSharedLoginSessionSpace(space), true)
  await prepareSessionSpace(space)
  const manifest = JSON.parse(await fs.promises.readFile(path.join(space.root, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest, { version: 1, engine: 'codex', spaceId: space.key, storage: 'shared-login' })
  await assert.rejects(prepareSessionSpace({ ...space, native: path.join(space.root, 'native') }), /another connection/)
  assert.equal(fs.existsSync(path.join(space.root, 'native')), false)

  // Private selection ignores any stale codexSystemLoginSpace value.
  const privateSettings = { ...config(), cliSessionSpaces: { codex: privateSpaceConfig('codex') }, codexSystemLoginSpace: sharedLoginSpaceId() }
  assert.equal(systemLoginSpaceId(privateSettings, 'codex'), undefined)
  assert.equal(nativeSpaceChoice(privateSettings, 'codex'), 'tabby')
  assert.throws(() => systemLoginSpaceId({ ...config(), cliSessionSpaces: { codex: { mode: 'system' } }, codexSystemLoginSpace: 'invalid' }, 'codex'), /Invalid session space/)

  // Runtime environment and args stay unmodified; auth.json is never copied.
  const inherited = { CODEX_HOME: '/system/codex', CODEX_SQLITE_HOME: '/system/sqlite', OPENAI_API_KEY: 'keep-system-key' }
  assert.deepEqual(sessionEnvironment(space, inherited), inherited)
  assert.deepEqual(codexSpaceArgs(space), [])
  assert.equal(await initializeNativeAuth(space, inherited, { home: root }), false)

  // Separate per-cwd thread references from legacy and private spaces.
  settings.threads[root] = 'legacy-thread'
  spaceThreads(settings, 'codex', space)[root] = 'shared-thread'
  assert.equal(settings.threads[root], 'legacy-thread')
  assert.equal(settings.spaceThreads[space.key][root], 'shared-thread')
})

test('shared-login mode isolates list/read/resume/turn/steer/interrupt/goal with absent originator and blocks legacy leaks', async t => {
  const root = await temporary(t)
  const dataRoot = path.join(root, 'tabby-agent-sessions')
  const sharedSpace = resolveSessionSpace(dataRoot, 'codex', { mode: 'system' }, sharedLoginSpaceId())
  await prepareSessionSpace(sharedSpace)
  const scopedStore = new AgentStore(path.join(sharedSpace.root, 'index'))
  const rootStore = new AgentStore(dataRoot)

  const shared = new CodexService()
  shared.sessionSpace = sharedSpace
  shared.setContextStore(scopedStore)
  shared.setOwnershipStore(rootStore)
  const rpcCalls = []
  shared.client.request = async (method, params) => {
    rpcCalls.push({ method, params })
    if (method === 'thread/start') return { thread: { id: 'thr-shared-1' } }
    if (method === 'thread/list') return { data: [
      { id: 'thr-shared-1', updatedAt: 2 }, // Old servers may omit both originator and cwd.
      { id: 'thr-cli-foreign', cwd: root, updatedAt: 3 },
      { id: 'thr-legacy-1', cwd: root, originator: 'tabby_codex_agent', updatedAt: 1 },
    ], nextCursor: null }
    if (method === 'thread/resume') return { thread: { id: params.threadId, status: { type: 'idle' } } }
    if (method === 'thread/goal/get') throw Object.assign(new Error('Method not found'), { rpcRejected: true, code: -32601 })
    return {}
  }

  const settings = { ...config(), tabToolVersions: {} }
  const created = await shared.openThread(root, settings)
  assert.equal(created, 'thr-shared-1')

  // Lists only positively owned shared-login thread even when originator is absent.
  const page = await shared.listSessions(root)
  assert.deepEqual(page.data.map(s => [s.id, s.cwd]), [['thr-shared-1', root]])

  // Unknown-method RPC failure on thread/goal/get does not break getGoal; transport errors still fail.
  assert.equal(await shared.getGoal('thr-shared-1'), null)
  const origRequest = shared.client.request
  shared.client.request = async () => { throw new Error('transport disconnected') }
  await assert.rejects(shared.getGoal('thr-shared-1'), /transport disconnected/)
  shared.client.request = origRequest

  // Foreign IDs are rejected BEFORE any RPC.
  rpcCalls.length = 0
  for (const op of [
    () => shared.resumeThread('thr-cli-foreign', root, settings),
    () => shared.startTurn('thr-cli-foreign', 'hi', root, settings),
    () => shared.getGoal('thr-cli-foreign'),
    () => shared.setGoal('thr-cli-foreign', 'goal', 0),
    () => shared.steer('thr-cli-foreign', 'turn-1', 'more'),
    () => shared.interrupt('thr-cli-foreign', 'turn-1'),
    () => shared.exportContext('thr-cli-foreign'),
  ]) {
    await assert.rejects(op, /another space/)
  }
  assert.deepEqual(rpcCalls, [], 'no RPC may be sent for foreign thread IDs')

  // Legacy system mode filters out shared-login threads and rejects raw legacy attachment.
  const legacy = new CodexService()
  legacy.sessionSpace = { engine: 'codex', key: 'system:codex' }
  legacy.setContextStore(rootStore)
  const legacyCalls = []
  legacy.client.request = async (method, params) => {
    legacyCalls.push({ method, params })
    if (method === 'thread/list') return { data: [
      { id: 'thr-shared-1', cwd: root, originator: 'tabby_codex_agent', updatedAt: 2 },
      { id: 'thr-legacy-1', cwd: root, originator: 'tabby_codex_agent', updatedAt: 1 },
    ], nextCursor: null }
    return {}
  }
  const legacyPage = await legacy.listSessions(root)
  assert.deepEqual(legacyPage.data.map(s => s.id), ['thr-legacy-1'])
  legacyCalls.length = 0
  await assert.rejects(legacy.resumeThread('thr-shared-1', root, settings), /does not match|another space/)
  assert.deepEqual(legacyCalls, [], 'legacy system mode must reject shared-login thread before RPC')

  // If index persistence fails after creating a native thread, its ownership
  // still keeps legacy mode from offering it as a resumable system session.
  shared.client.request = async method => {
    assert.equal(method, 'thread/start')
    return { thread: { id: 'thr-failed-save' } }
  }
  t.mock.method(scopedStore, 'saveNativeSession', async () => { throw new Error('scoped index write failed') })
  await assert.rejects(shared.openThread(root, settings), /scoped index write failed/)
  assert.equal(settings.tabToolThreads[root], 'thr-shared-1')
  assert.equal((await rootStore.loadNativeSession('thr-failed-save')).spaceKey, sharedSpace.key)
  await assert.rejects(legacy.resumeThread('thr-failed-save', root, settings), /does not match/)
  assert.deepEqual(legacyCalls, [])
})

test('factory isolates owned Codex client for shared-login mode and settings save/rollback/read-only check stay coherent', async t => {
  const root = await temporary(t)
  const legacyCodex = { marker: 'legacy-singleton', client: { on: () => {} } }
  const settings = { ...config(), cliSessionSpaces: { codex: { mode: 'system' } }, codexSystemLoginSpace: sharedLoginSpaceId() }
  const factory = new AgentBackendFactory({ store: { codexAgent: settings } }, legacyCodex, {}, { getConfigPath: () => path.join(root, 'config.yaml') })
  const backend = factory.create('')
  assert.notEqual(backend, legacyCodex, 'shared-login mode must not reuse or mutate injected legacy CodexService')
  assert.equal(legacyCodex.sessionSpace, undefined)
  assert.equal(backend.sessionSpace.key, sharedLoginSpaceId())
  assert.equal(backend.sessionSpace.native, undefined)
  backend.client.close()

  // Settings save/rollback and read-only check for shared-login mode.
  const editSettings = { ...config(), threads: { [root]: 'legacy-id' } }
  const configService = { store: { codexAgent: editSettings }, save: async () => { throw new Error('disk full') } }
  const component = new CodexSettingsComponent(configService, {}, { run: fn => fn() }, undefined, undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  component.changeNativeSpace('system-scoped')
  assert.equal(component.nativeSpaceChoice, 'system-scoped')
  await component.saveNativeSpace()
  assert.equal(editSettings.cliSessionSpaces, undefined)
  assert.equal(editSettings.codexSystemLoginSpace, undefined)
  assert.match(component.nativeNotice, /disk full/)
  configService.save = async () => {}
  await component.saveNativeSpace()
  assert.equal(editSettings.cliSessionSpaces.codex.mode, 'system')
  assert.equal(editSettings.codexSystemLoginSpace, sharedLoginSpaceId())
  assert.match(component.nativeNotice, /system Codex login/)
  await component.checkNativeSpace(true)
  assert.equal(component.nativeCommand, '')
  assert.match(component.nativeNotice, /codex login/)

  const connect = t.mock.method(CodexClient.prototype, 'connect', async (selector, space) => {
    assert.equal(selector, 'codex')
    assert.deepEqual(space, { engine: 'codex', key: 'system:codex' })
  })
  let account
  const request = t.mock.method(CodexClient.prototype, 'request', async (method, params) => {
    assert.equal(method, 'account/read')
    assert.deepEqual(params, { refreshToken: false })
    return account
  })
  for (const [response, notice] of [
    [{ account: { type: 'chatgpt' }, requiresOpenaiAuth: true }, /login is available/],
    [{ account: null, requiresOpenaiAuth: false }, /does not require OpenAI login/],
    [{ account: null, requiresOpenaiAuth: true }, /is not logged in/],
    [{}, /unsupported response/],
  ]) {
    account = response
    await component.checkNativeSpace()
    assert.match(component.nativeNotice, notice)
  }
  assert.equal(connect.mock.callCount(), 4)
  assert.equal(request.mock.callCount(), 4)

  component.changeNativeSpace('tabby')
  await component.saveNativeSpace()
  assert.equal(editSettings.cliSessionSpaces.codex.mode, 'tabby')
  assert.equal(editSettings.codexSystemLoginSpace, '')
  component.ngOnDestroy()
})

test('Claude shared login keeps the CLI environment and isolates local history and references', async t => {
  const root = await temporary(t)
  const executable = await launcher(root, 'shared-claude', fs.readFileSync(path.join(__dirname, 'fixtures/claude-cli.cjs'), 'utf8'))
  await fs.promises.writeFile(path.join(root, 'scenario.json'), JSON.stringify({ captureEnvironment: true, requireLoginCache: true }))
  const cliHome = path.join(root, 'system-cli')
  await fs.promises.mkdir(cliHome)
  const login = JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-claude-login' } })
  await fs.promises.writeFile(path.join(cliHome, '.credentials.json'), login)
  const oldEnv = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = cliHome
  t.after(() => { if (oldEnv === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldEnv })
  const settings = { ...config(), claudeExecutable: executable, claudeModel: 'sonnet', cwd: root, claudeThreads: { [root]: 'legacy-reference' } }
  const configService = { store: { codexAgent: settings }, save: async () => { throw new Error('disk full') } }
  const platform = { getConfigPath: () => path.join(root, 'config.yaml') }
  const factory = new AgentBackendFactory(configService, {}, {}, platform)
  const legacy = factory.create('claude-code')
  t.after(() => legacy.close())
  const legacyId = await legacy.openThread(root, settings)
  const ui = new CodexSettingsComponent(configService, {}, { run: fn => fn() }, undefined, undefined, undefined, platform)
  t.after(() => ui.ngOnDestroy())
  ui.selectedProfileId = 'claude-code'
  assert.equal(ui.nativeSpaceChoice, 'system')
  ui.changeNativeSpace('system-scoped')
  await ui.saveNativeSpace()
  assert.equal(settings.claudeSystemLoginSpace, undefined)
  assert.equal(ui.nativeSpaceChoice, 'system-scoped')
  configService.save = async () => {}
  await ui.saveNativeSpace()
  assert.equal(nativeSpaceChoice(settings, 'claude-code'), 'system-scoped')
  assert.equal(nativeSpaceChoice(settings, 'codex'), 'tabby')
  assert.equal(settings.claudeSystemLoginSpace, sharedLoginSpaceId('claude-code'))
  assert.notEqual(settings.claudeSystemLoginSpace, sharedLoginSpaceId())
  await ui.checkNativeSpace()
  assert.match(ui.nativeNotice, /System Claude Code login is available/)
  await ui.checkNativeSpace(true)
  assert.match(ui.nativeCommand, /'auth' 'login'/)
  assert.doesNotMatch(ui.nativeCommand, /CLAUDE_CONFIG_DIR/)
  const agent = factory.create('claude-code')
  t.after(() => agent.close())
  const space = agent.sessionSpace
  assert.equal(isSharedLoginSessionSpace(space), true)
  await Promise.all(Array.from({ length: 8 }, () => prepareSessionSpace(space)))
  await agent.connect(settings)
  assert.equal(fs.existsSync(path.join(space.root, 'native')), false)
  await assert.rejects(agent.resumeThread(legacyId, root, settings), { code: 'ENOENT' })
  const id = await agent.openThread(root, settings)
  agent.sessionThreads[root] = id
  assert.equal(settings.claudeThreads[root], 'legacy-reference')
  assert.equal(settings.spaceThreads[space.key][root], id)
  const send = async (backend, text) => {
    const complete = new Promise(resolve => {
      const observe = event => {
        if (event.method !== 'turn/completed') return
        backend.off('event', observe)
        resolve(event.params.turn)
      }
      backend.on('event', observe)
    })
    await backend.startTurn(id, text, root, settings)
    assert.equal((await complete).status, 'completed')
    return JSON.parse(await fs.promises.readFile(path.join(root, 'capture.json'), 'utf8'))
  }
  const first = await send(agent, 'A shared login task')
  const restart = factory.create('claude-code')
  t.after(() => restart.close())
  await restart.connect(settings)
  await restart.resumeThread(id, root, settings)
  assert.deepEqual((await restart.listSessions(root)).data.map(row => row.id), [id])
  assert.deepEqual((await legacy.listSessions(root)).data.map(row => row.id), [legacyId])
  const legacyContext = await legacy.exportContext(legacyId)
  const importedId = await agent.importContext(legacyContext, root, settings)
  assert.equal(await restart.importContext(legacyContext, root, settings), importedId)
  assert.notEqual(importedId, legacyId)
  await assert.rejects(legacy.resumeThread(id, root, settings), { code: 'ENOENT' })
  const next = await send(restart, 'Another shared login task')
  assert.equal(next.configDir, cliHome)
  assert.equal(next.args[next.args.indexOf('--resume') + 1], first.args[first.args.indexOf('--session-id') + 1])
  assert.doesNotMatch(next.input, /A shared login task/)
  assert.equal(await fs.promises.readFile(path.join(cliHome, '.credentials.json'), 'utf8'), login)
})
