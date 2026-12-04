const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const { AsyncSubject, Subject } = require('rxjs')
const ts = require('typescript')

const originalLoad = Module._load
const originalTsLoader = require.extensions['.ts']
Module._load = function (request, parent, isMain) {
  if (request === '@angular/core') return { Injectable: () => target => target }
  if (request === 'tabby-core') return {}
  return originalLoad.call(this, request, parent, isMain)
}
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true } }).outputText
  module._compile(output, filename)
}
const { CodexRuntimeService } = require('../src/codex-runtime.service.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTsLoader

function setup (t) {
  const window = new EventTarget()
  t.mock.method(global, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay }
    timers.add(timer)
    return timer
  })
  t.mock.method(global, 'clearTimeout', timer => timers.delete(timer))
  const previousWindow = global.window
  global.window = window
  const timers = new Set()
  const config = { ready$: new AsyncSubject(), changed$: new Subject(), store: { codexAgent: { executable: 'codex', cliSessionSpaces: { codex: { mode: 'system' } } } } }
  const calls = []
  const notifications = []
  const client = new EventEmitter()
  client.close = () => { calls.push('close'); client.emit('disconnected', new Error('closed')) }
  const codex = { client, connect: async settings => { calls.push(settings.executable); client.emit('connected') } }
  const runtime = new CodexRuntimeService(config, codex, { error: (...args) => notifications.push(args) })
  t.after(() => {
    runtime.ngOnDestroy()
    if (previousWindow === undefined) delete global.window
    else global.window = previousWindow
  })
  const ready = () => { config.ready$.next(true); config.ready$.complete() }
  const tick = async () => {
    const timer = timers.values().next().value
    assert.ok(timer, 'Expected a reconnect timer')
    timers.delete(timer)
    timer.callback()
    await new Promise(resolve => setImmediate(resolve))
    return timer.delay
  }
  return { runtime, window, config, calls, notifications, client, codex, timers, ready, tick }
}

test('legacy system-space startup waits for configuration and starts once without opening a panel', async t => {
  const env = setup(t)
  env.runtime.start()
  env.runtime.start()
  assert.deepEqual(env.calls, [])
  env.ready()
  assert.deepEqual(env.calls, ['codex'])
  env.config.changed$.next()
  assert.deepEqual(env.calls, ['codex'])
  env.config.store.codexAgent.executable = '/custom/codex'
  env.config.changed$.next()
  assert.deepEqual(env.calls, ['codex', '/custom/codex'])
  env.runtime.ngOnDestroy()
  env.config.changed$.next()
  assert.deepEqual(env.calls, ['codex', '/custom/codex', 'close'])
  assert.equal(env.timers.size, 0)
})

test('private-space startup never launches the shared server in the system home', t => {
  const env = setup(t)
  delete env.config.store.codexAgent.cliSessionSpaces
  env.runtime.start(); env.ready()
  assert.deepEqual(env.calls, [])
  assert.equal(env.notifications.length, 0)
  env.runtime.ngOnDestroy()
  assert.equal(env.timers.size, 0)
})

test('shared-login scoped startup never launches the eager legacy server', t => {
  const env = setup(t)
  env.config.store.codexAgent.cliSessionSpaces = { codex: { mode: 'system' } }
  env.config.store.codexAgent.codexSystemLoginSpace = 'a'.repeat(32)
  env.runtime.start(); env.ready()
  assert.deepEqual(env.calls, [])
  assert.equal(env.notifications.length, 0)
  env.runtime.ngOnDestroy()
  assert.equal(env.timers.size, 0)
})

test('startup failures retry with capped backoff and report once until recovery', async t => {
  const env = setup(t)
  env.codex.connect = async () => { env.calls.push('failed'); throw new Error('CLI missing') }
  env.runtime.start()
  env.ready()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(env.notifications.length, 1)
  assert.match(env.notifications[0][1], /CLI missing/)
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    assert.equal(await env.tick(), delay)
    assert.equal(env.notifications.length, 1)
    assert.equal(env.timers.size, 1)
  }
  env.codex.connect = async () => { env.calls.push('recovered'); env.client.emit('connected') }
  await env.tick()
  assert.equal(env.timers.size, 0)
  env.client.emit('disconnected', new Error('crash'))
  assert.equal(await env.tick(), 1000)
  assert.equal(env.calls.at(-1), 'recovered')
})

test('window unload cancels retries, closes the server and removes all listeners', async t => {
  const env = setup(t)
  env.runtime.start()
  env.ready()
  env.client.emit('disconnected', new Error('crash'))
  assert.equal(env.timers.size, 1)
  env.window.dispatchEvent(new Event('unload'))
  assert.equal(env.timers.size, 0)
  assert.equal(env.client.listenerCount('connected'), 0)
  assert.equal(env.client.listenerCount('disconnected'), 0)
  env.runtime.ngOnDestroy()
  env.runtime.start()
  assert.deepEqual(env.calls, ['codex', 'close'])
})

test('destroying the plugin before configuration is ready prevents a late spawn', t => {
  const env = setup(t)
  env.runtime.start()
  env.runtime.ngOnDestroy()
  env.ready()
  assert.deepEqual(env.calls, ['close'])
})

test('an in-flight startup failure after destruction does not report or restart', async t => {
  const env = setup(t)
  let reject
  env.codex.connect = () => new Promise((resolve, failure) => { reject = failure })
  env.runtime.start()
  env.ready()
  env.runtime.ngOnDestroy()
  reject(new Error('late failure'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(env.notifications.length, 0)
  assert.equal(env.timers.size, 0)
})

test('API default never starts or retries Codex until a Codex panel is explicitly used', async t => {
  const env = setup(t)
  env.config.store.codexAgent.defaultProfileId = 'api-profile'
  env.runtime.start()
  env.ready()
  assert.deepEqual(env.calls, [])
  env.client.emit('disconnected', new Error('no CLI'))
  assert.equal(env.timers.size, 0)
  assert.equal(env.notifications.length, 0)
  // A user can still open Codex alongside an API panel.
  env.client.emit('connected')
  env.client.emit('disconnected', new Error('used CLI crashed'))
  assert.equal(await env.tick(), 1000)
  assert.deepEqual(env.calls, ['codex'])
})


test('a superseded startup cannot report failure or schedule retries after recovery', async t => {
  const env = setup(t)
  let rejectFirst
  env.codex.connect = () => new Promise((resolve, reject) => { rejectFirst = reject })
  env.runtime.start(); env.ready()
  env.config.store.codexAgent.executable = 'replacement'
  env.codex.connect = async () => { env.client.emit('connected') }
  env.config.changed$.next()
  // Returning to the same path must not let the original attempt report a failure.
  env.config.store.codexAgent.executable = 'codex'
  env.config.changed$.next()
  rejectFirst(new Error('Codex app-server was closed during CLI discovery'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(env.notifications.length, 0)
  assert.equal(env.timers.size, 0)
})

test('confirmed installation failure stops background reconnect timers and reports a complete-installation action', async t => {
  const env = setup(t)
  env.codex.connect = async () => { throw Object.assign(new Error('missing codex-code-mode-host.exe'), { installationFailure: true }) }
  env.runtime.start(); env.ready()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(env.timers.size, 0)
  assert.match(env.notifications[0][1], /恢复已停止/)
  env.client.installationRecoveryStopped = true
  env.client.emit('disconnected', new Error('installation recovery exhausted'))
  assert.equal(env.timers.size, 0)
})

test('a panel connection invalidates a late background startup failure for the same selector', async t => {
  const env = setup(t)
  let rejectStartup
  env.codex.connect = () => new Promise((resolve, reject) => { rejectStartup = reject })
  env.runtime.start(); env.ready()
  // A panel can replace the background startup without changing the setting.
  env.client.emit('connected')
  rejectStartup(new Error('old CLI path not found'))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(env.notifications, [])
  assert.equal(env.timers.size, 0)
})

test('invalid CLI setting is persisted without a second connection and newer edits are preserved', async t => {
  const env = setup(t)
  let saves = 0
  env.config.save = async () => { saves++; env.config.changed$.next() }
  env.config.store.codexAgent.executable = '/deleted/codex'
  env.runtime.start(); env.ready()
  env.client.emit('invalidExecutable', '/deleted/codex')
  assert.equal(env.config.store.codexAgent.executable, '')
  assert.equal(saves, 1)
  assert.deepEqual(env.calls, ['/deleted/codex'])
  env.config.store.codexAgent.executable = '/new/codex'
  env.client.emit('invalidExecutable', '/deleted/codex')
  assert.equal(env.config.store.codexAgent.executable, '/new/codex')
  assert.equal(saves, 1)
})

test('failure to save a cleared CLI selector keeps automatic discovery and reports persistence failure', async t => {
  const env = setup(t), diagnostics = []
  env.config.save = async () => { throw new Error('disk unavailable') }
  env.client.on('diagnostic', value => diagnostics.push(value))
  env.config.store.codexAgent.executable = '/deleted/codex'
  env.runtime.start(); env.ready()
  env.client.emit('invalidExecutable', '/deleted/codex')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(env.config.store.codexAgent.executable, '')
  assert.equal(env.calls.length, 1)
  assert.match(diagnostics.join(''), /Unable to save/)
})
