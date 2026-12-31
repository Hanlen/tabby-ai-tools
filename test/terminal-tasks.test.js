const assert = require('node:assert/strict')
const { execFileSync, spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { Subject } = require('rxjs')
const ts = require('typescript')

const load = require.extensions['.ts']
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(require('node:fs').readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
}).outputText, filename)
const { TerminalTasks } = require('../src/terminal-tasks.ts')
const taskRoute = require('../src/terminal-task-route.ts')
require.extensions['.ts'] = load

const hasTmux = process.platform !== 'win32' && spawnSync('tmux', ['-V']).status === 0

function session (task, ...args) {
  const socket = task.attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)[1]
  return spawnSync('tmux', ['-L', socket, ...args], {
    env: { ...process.env, TMUX: '', TMUX_TMPDIR: '/tmp' }, encoding: 'utf8',
  })
}

function assertStopped (task) {
  const check = session(task, 'list-sessions')
  assert.notEqual(check.status, 0)
  assert.match(check.stderr, /no server running|No such file or directory|Connection refused/)
}

async function fixture (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tabby-task-test-'))
  const workspace = await fs.mkdtemp(path.join(root, "workspace '; "))
  const state = path.join(root, 'state')
  const context = { workspace, ssh: () => undefined }
  const tasks = new TerminalTasks(state)
  const call = (name, args, extra) => tasks.call('terminal_task_' + name, args, { ...context, ...extra })
  t.after(async () => {
    const { tasks: saved } = await call('list', {})
    for (const { attachCommand } of saved) {
      const socket = attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)?.[1]
      if (!socket) continue
      spawnSync('tmux', ['-L', socket, 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: '/tmp', TMUX: '' } })
    }
    await fs.rm(root, { force: true, recursive: true })
  })
  return { workspace, state, context, call }
}

async function until (read, predicate) {
  const end = Date.now() + 5000
  let value
  do {
    value = await read()
    if (predicate(value)) return value
    await delay(30)
  } while (Date.now() < end)
  assert.fail('The pane did not reach the expected state: ' + JSON.stringify(value))
}

test('tmux task recovers the original process, passes literal input once and retains the exit result', { skip: !hasTmux }, async t => {
  const { workspace, state, context, call } = await fixture(t)
  const args = { key: 'check', title: 'Run checks', command: `printf 'start\\n' >> starts; printf 'waiting %s\\n' "$PWD"; IFS= read -r line; printf 'received [%s]\\n' "$line"; sleep .1; exit 23` }
  const [a, b] = await Promise.all([call('start', args), call('start', args)])
  assert.deepEqual([a.state, b.state].sort(), ['already_recorded', 'started'])
  const { id } = a
  const recovered = new TerminalTasks(state)
  assert.equal((await recovered.call('terminal_task_list', {}, context)).tasks[0].id, id)
  const read = () => recovered.call('terminal_task_read', { id }, context)
  const initial = await until(read, value => value.output?.includes('waiting'))
  assert.match(initial.output, /waiting .*workspace/)
  assert.equal(initial.state, 'running')
  const write = () => recovered.call('terminal_task_input', { id, observation: initial.observation, text: "你好 ; 'literal' #", submit: true }, context)
  const results = await Promise.allSettled([write(), write()])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1, JSON.stringify(results.map(result => result.reason?.message)))
  const ended = await until(read, value => value.state === 'exited')
  assert.match(ended.output, /received \[你好 ; 'literal' #\]/)
  assert.equal(ended.exitCode, 23)
  assert.equal(ended.archived, true)
  assert.equal(ended.attachCommand, '')
  assertStopped(initial)
  assert.deepEqual(await read(), JSON.parse(JSON.stringify(ended)))
  assert.equal(ended.pid, initial.pid)
  assert.equal(await fs.readFile(path.join(workspace, 'starts'), 'utf8'), 'start\n')
  assert.equal((await call('close', { id })).state, 'closed')
  assert.equal((await read()).state, 'missing')
  assert.equal((await call('start', args)).state, 'already_recorded')
})

test('task scope and cancellation protect unrelated panes', { skip: !hasTmux }, async t => {
  const { workspace, call } = await fixture(t)
  const runId = 'a'.repeat(24)
  const task = await call('start', { key: 'paused', title: 'Wait', command: 'sleep 30' }, { runId })
  assert.equal(task.state, 'started')
  assert.equal((await call('list', {}, { runId: 'b'.repeat(24) })).total, 0)
  assert.equal((await call('list', {})).total, 1)
  await assert.rejects(call('read', { id: task.id }, { runId: 'b'.repeat(24) }), /outside this scheduled run/)
  await assert.rejects(call('read', { id: task.id }, { workspace: path.dirname(workspace) }), { code: 'ENOENT' })
  const live = await call('read', { id: task.id })
  await assert.rejects(call('close', { id: task.id }), /exited pane/)
  await assert.rejects(call('input', { id: task.id, observation: live.observation, key: 'C-c' }, { signal: AbortSignal.abort() }), /abort/i)
  assert.equal((await call('read', { id: task.id })).state, 'running')
  await call('input', { id: task.id, observation: live.observation, key: 'C-c' })
  assert.equal((await until(() => call('read', { id: task.id }), value => value.state === 'exited')).state, 'exited')
})

test('an exited tmux server leaves the saved task reserved without starting it again', { skip: !hasTmux }, async t => {
  const { call } = await fixture(t)
  const args = { key: 'server-exit', title: 'Server exit', command: 'sleep 30' }
  const start = await call('start', args)
  const socket = start.attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)[1]
  execFileSync('tmux', ['-L', socket, 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: '/tmp', TMUX: '' } })
  assert.equal((await call('read', { id: start.id })).state, 'missing')
  assert.equal((await call('start', args)).state, 'already_recorded')
})

test('SIGKILL and replacement on the same socket cannot recover or control the replacement pane', { skip: !hasTmux }, async t => {
  const { call } = await fixture(t)
  const args = { key: 'server-kill', title: 'Server kill', command: 'echo original; sleep 30' }
  const start = await call('start', args)
  const socket = start.attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)[1]
  const env = { ...process.env, TMUX_TMPDIR: '/tmp', TMUX: '' }
  const tmux = (...flags) => execFileSync('tmux', ['-L', socket, ...flags], { env, encoding: 'utf8' }).trim()
  const original = await call('read', { id: start.id })
  process.kill(Number(tmux('display-message', '-pt', '%0', '#{pid}')), 'SIGKILL')
  const lost = await until(() => call('read', { id: start.id }), value => value.state === 'missing')
  assert.equal(lost.hostFingerprint, start.hostFingerprint)
  tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'task', '/bin/sh -c "echo replacement; sleep 30"')
  const replacement = await call('read', { id: start.id })
  assert.equal(replacement.reason, 'instance_changed')
  assert.equal(replacement.output, undefined)
  await assert.rejects(call('input', { id: start.id, observation: original.observation, key: 'C-c' }), /pane changed/i)
  assert.equal((await call('close', { id: start.id })).state, 'missing')
  assert.equal(tmux('has-session', '-t', '=task'), '')
  assert.equal((await call('start', args)).state, 'already_recorded')
})

test('a managed shell can draw its first prompt after the initial blank snapshot', { skip: !hasTmux }, async t => {
  const { workspace, state, context, call } = await fixture(t)
  const route = { ...context, managedShell: true }
  const { id } = await call('start', { key: 'startup', title: 'Delayed prompt',
    command: 'while [ ! -f ready ]; do sleep .02; done; exec /bin/sh -i' }, route)
  const manager = new TerminalTasks(state)
  const read = manager.read.bind(manager)
  // Let the real prompt appear precisely between the first capture and input.
  manager.read = async (...args) => {
    manager.read = read
    const blank = await read(...args)
    assert.equal(blank.output, '')
    await fs.writeFile(path.join(workspace, 'ready'), '')
    await until(() => read(...args), snapshot => snapshot.output)
    return blank
  }
  await manager.call('terminal_task_run_command', { id, command: 'echo once >> count' }, route)
  await until(() => call('read', { id }), value => value.commandExit === 0)
  assert.equal(await fs.readFile(path.join(workspace, 'count'), 'utf8'), 'once\n')
})

test('tmux submits the whole wrapper with a leading space so zsh can filter AI commands', {
  skip: !hasTmux || spawnSync('zsh', ['--version']).status !== 0,
}, async t => {
  const { workspace, call } = await fixture(t)
  const route = { managedShell: true }
  const task = await call('start', { key: 'history', title: 'History',
    command: 'export HOME="$PWD" ZDOTDIR="$PWD"; exec zsh -dfi -o HIST_IGNORE_SPACE' }, route)
  const id = task.id
  await call('run_command', { id, command: 'print -r -- from-ai > result' }, route)
  await until(() => call('read', { id }), value => value.commandExit === 0)
  assert.equal(await fs.readFile(path.join(workspace, 'result'), 'utf8'), 'from-ai\n')
  // With startup files disabled zsh defaults to SAVEHIST=0.
  const file = path.join(workspace, 'history')
  await fs.writeFile(file, '')
  assert.equal(session(task, 'send-keys', '-t', '%0', 'print -r -- manual', 'Enter', 'SAVEHIST=30; fc -W history', 'Enter').status, 0)
  const history = await until(() => fs.readFile(file, 'utf8'), text => text.includes('manual'))
  assert.doesNotMatch(history, /from-ai|TABBY_TASK_BEGIN_/)
})

test('commands in one managed shell retain working directory and environment', { skip: !hasTmux }, async t => {
  const { workspace, call } = await fixture(t)
  await fs.mkdir(path.join(workspace, 'child'))
  const route = { managedShell: true }
  const { id } = await call('start', { key: 'steps', title: 'Workflow', command: 'exec /bin/sh -i' }, route)
  const read = () => call('read', { id })
  await call('run_command', { id, command: 'cd child; export TABBY_TEST_STEP=preserved' }, route)
  const first = await until(read, value => value.commandExit === 0)
  assert.equal(await fs.realpath(first.paneCwd), await fs.realpath(path.join(workspace, 'child')))
  await call('run_command', { id, command: 'printf "%s %s\\n" "$TABBY_TEST_STEP" "$PWD"; false' }, route)
  const second = await until(read, value => value.commandExit === 1)
  assert.match(second.output, /preserved .*\/child/)
  assert.equal(second.pid, first.pid)
})

test('long and multiline managed commands keep their receipt, exact content and shell state', { skip: !hasTmux }, async t => {
  const { workspace, call } = await fixture(t)
  const route = { managedShell: true }
  const task = await call('start', { key: 'large', title: 'Long command', command: 'exec /bin/sh -i' }, route)
  const { id } = task
  const body = "TASK_HEREDOC_测试' \\ $HOME ".repeat(220)
  const command = [
    "cat >> result <<'END_DATA'", body, 'END_DATA',
    "export TABBY_AFTER_PASTE=kept", "printf 'finished\\n'", 'false',
  ].join('\n')
  await call('run_command', { id, command }, route)
  const read = () => call('read', { id })
  const first = await until(read, row => row.commandExit !== undefined)
  assert.equal(first.commandExit, 1)
  assert.equal(first.output.trim(), 'finished')
  assert.equal(await fs.readFile(path.join(workspace, 'result'), 'utf8'), body + '\n')
  const pane = session(task, 'capture-pane', '-p', '-t', '%0', '-S', '-200')
  assert.equal(pane.status, 0)
  assert.doesNotMatch(pane.stdout, /TASK_HEREDOC_/)
  assert.equal(session(task, 'list-buffers').stdout.trim(), '')
  await call('run_command', { id, command: 'echo "$TABBY_AFTER_PASTE"' }, route)
  const second = await until(read, row => row.commandExit === 0)
  assert.equal(second.pid, first.pid)
  assert.equal(second.output.trim(), 'kept')
})

test('a staged single line still accepts interactive input without mistaking a prompt for exit', {
  skip: !hasTmux || spawnSync('zsh', ['--version']).status !== 0,
}, async t => {
  const { call } = await fixture(t)
  const route = { managedShell: true }
  const task = await call('start', { key: 'large-read', title: 'Read', command: 'exec zsh -dfi' }, route)
  const { id } = task
  const command = "printf 'WAITING\\nsh-3.2$ '; IFS= read -r answer; echo result-$answer; : " + 'x'.repeat(9000)
  await call('run_command', { id, command }, route)
  const read = () => call('read', { id })
  const before = await until(read, row => row.output?.includes('WAITING'))
  assert.equal(before.commandExit, undefined)
  assert.equal(before.state, 'running')
  await call('input', { id, observation: before.observation, text: 'once', submit: true })
  const after = await until(read, row => row.commandExit !== undefined)
  assert.equal(after.commandExit, 0)
  assert.match(after.output, /result-once/)
})

test('a live existing tmux client keeps its original pane and receives the command there', {
  skip: !hasTmux || process.platform !== 'linux' || spawnSync('script', ['--version']).status !== 0,
}, async t => {
  const { workspace, state, call } = await fixture(t)
  const privateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tabby-existing-'))
  const socket = path.join(privateDir, 'socket')
  const env = { ...process.env, TMUX: '', TERM: 'xterm' }
  const tmux = (...flags) => execFileSync('tmux', ['-S', socket, ...flags], { env, encoding: 'utf8' }).trim()
  tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'existing', '-c', workspace, '/bin/sh', '-i')
  const client = spawn('script', ['-qefc', `tmux -S '${socket}' attach-session -t existing`, '/dev/null'], { env, stdio: ['pipe', 'ignore', 'ignore'] })
  t.after(async () => {
    if (client.exitCode === null && client.signalCode === null) client.kill()
    spawnSync('tmux', ['-S', socket, 'kill-server'], { env })
    await fs.rm(privateDir, { recursive: true, force: true })
  })
  await until(async () => tmux('list-clients', '-F', '#{client_pid}'), Boolean)
  const manager = new TerminalTasks(state)
  const selected = await manager.probeShell(undefined, command => {
    tmux('send-keys', '-lt', '%0', command)
    tmux('send-keys', '-t', '%0', 'Enter')
  })
  assert.equal(selected.existing.socket, socket)
  assert.equal(selected.existing.pane, '%0')
  const context = { existing: selected.existing, expectedHost: selected.hostIdentity }
  const start = await call('start', { key: 'original', title: 'Reuse original', command: 'echo captured-in-original', cwd: selected.cwd }, context)
  assert.equal(start.state, 'reused')
  tmux('send-keys', '-lt', '%0', 'echo private-before-start')
  tmux('send-keys', '-t', '%0', 'Enter')
  await until(async () => tmux('capture-pane', '-pt', '%0'), output => output.split('\n').includes('private-before-start'))
  const longCommand = 'i=0; while [ "$i" -lt 400 ]; do printf "task row %03d\\n" "$i"; i=$((i+1)); done; echo captured-in-original'
  await call('send_existing', { id: start.id, command: longCommand }, context)
  const live = await until(() => call('read', { id: start.id }), value => value.commandExit === 0)
  assert.match(live.output, /captured-in-original/)
  assert.match(live.output, /task row 399/)
  assert.doesNotMatch(live.output, /private-before-start/)
  const [workspaceKey] = await fs.readdir(state)
  const record = JSON.parse(await fs.readFile(path.join(state, workspaceKey, 'manual.original.json'), 'utf8'))
  t.after(() => fs.rm(`/tmp/${record.socket}-output-${live.pending}`, { force: true, recursive: true }))
  for (const command of ['echo private-after-task', 'i=0; while [ "$i" -lt 175 ]; do echo unrelated; i=$((i+1)); done']) {
    tmux('send-keys', '-lt', '%0', command)
    tmux('send-keys', '-t', '%0', 'Enter')
  }
  await until(async () => tmux('capture-pane', '-pt', '%0'), output => output.split('\n').includes('unrelated'))
  const later = await call('read', { id: start.id })
  assert.equal(later.commandExit, 0)
  assert.match(later.output, /task row 399[\s\S]*captured-in-original/)
  assert.doesNotMatch(later.output, /private-|unrelated/)
  assert.equal(tmux('list-sessions', '-F', '#{session_name}'), 'existing')
  await assert.rejects(call('close', { id: start.id }), /user tmux pane/)
})

test('a redraw during the write request prevents a response to the previous tmux prompt', {
  skip: !hasTmux || process.platform !== 'linux',
}, async t => {
  const { state, context, call } = await fixture(t)
  const start = await call('start', { key: 'redraw', title: 'Wait for input', command: 'echo ORIGINAL_PROMPT; read line; echo "received $line"; sleep 5' })
  const socket = start.attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)[1]
  const env = { ...process.env, TMUX_TMPDIR: '/tmp', TMUX: '' }
  const tmux = (...flags) => execFileSync('tmux', ['-L', socket, ...flags], { env, encoding: 'utf8' }).trim()
  const current = await until(() => call('read', { id: start.id }), value => value.output?.includes('ORIGINAL_PROMPT'))
  const manager = new TerminalTasks(state)
  const executor = manager.executor.bind(manager)
  manager.executor = (...args) => {
    const run = executor(...args)
    return async script => {
      if (script.includes('tabby_screen=$(')) {
        await fs.appendFile(tmux('display-message', '-pt', '%0', '#{pane_tty}'), '\nCHANGED_PROMPT\n')
        await until(async () => tmux('capture-pane', '-pt', '%0'), output => output.includes('CHANGED_PROMPT'))
      }
      return run(script)
    }
  }
  await assert.rejects(manager.call('terminal_task_input', {
    id: start.id, observation: current.observation, text: 'previous answer', submit: true,
  }, context), /pane changed before input/)
  assert.doesNotMatch(tmux('capture-pane', '-pt', '%0'), /previous answer/)
})

test('an exited pane can be closed when only its printed receipt reports an exit code', {
  skip: !hasTmux || process.platform !== 'linux',
}, async t => {
  const { state, call } = await fixture(t)
  const start = await call('start', { key: 'receipt-only', title: 'Close receipt', command: 'echo ready; exec sleep 30' })
  const socket = start.attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)[1]
  const env = { ...process.env, TMUX_TMPDIR: '/tmp', TMUX: '' }
  const tmux = (...flags) => execFileSync('tmux', ['-L', socket, ...flags], { env, encoding: 'utf8' }).trim()
  const [workspaceKey] = await fs.readdir(state)
  const { instance } = JSON.parse(await fs.readFile(path.join(state, workspaceKey, 'manual.receipt-only.json'), 'utf8'))
  const current = await until(() => call('read', { id: start.id }), value => value.output?.includes('ready'))
  await fs.appendFile(tmux('display-message', '-pt', '%0', '#{pane_tty}'), `\nTABBY_TASK_EXIT_${instance}:17\n`)
  await until(() => call('read', { id: start.id }), value => value.commandExit === 17)
  process.kill(-Number(current.pid), 'SIGKILL')
  const exited = await until(() => call('read', { id: start.id }), value => value.state === 'exited')
  assert.equal(exited.rawExitStatus, '')
  assert.equal(exited.exitCode, 17)
  assert.equal((await call('close', { id: start.id })).state, 'closed')
})

test('killing the launching process leaves the original PTY and pending interaction alive', { skip: !hasTmux }, async t => {
  const { workspace, state, call } = await fixture(t)
  // Frame the device names ourselves. Some tty implementations omit the
  // trailing newline and would join the device name to the next message.
  const args = { key: 'crash', title: 'PTY continuity', command:
    'printf "PTY=%s\\nready\\n" "$(tty)"; read line; printf "PTY=%s\\ndone %s\\n" "$(tty)" "$line"; exit 0' }
  const source = `
    const ts = require(${JSON.stringify(require.resolve('typescript'))});
    require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(require('fs').readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 }
    }).outputText, filename);
    const { TerminalTasks } = require(${JSON.stringify(require.resolve('../src/terminal-tasks.ts'))});
    const [state, workspace, args] = process.argv.slice(1);
    new TerminalTasks(state).call('terminal_task_start', JSON.parse(args), { workspace, ssh: () => undefined })
      .then(result => process.send(result), error => { throw error });
    process.on('message', () => {});
  `
  const child = spawn(process.execPath, ['-e', source, state, workspace, JSON.stringify(args)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  const [started] = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(10000) }),
    once(child, 'exit').then(() => assert.fail('Task launcher exited before acknowledgement')),
  ])
  assert.equal(started.state, 'started')
  const read = () => call('read', { id: started.id })
  const before = await until(read, value => value.output?.includes('ready'))
  const exited = once(child, 'exit')
  assert.equal(child.kill('SIGKILL'), true)
  assert.deepEqual(await exited, [null, 'SIGKILL'])
  const initial = await until(read, value => value.output?.includes('ready'))
  assert.equal(initial.pid, before.pid)
  await call('input', { id: started.id, observation: initial.observation, text: 'continued', submit: true })
  const finished = await until(read, value => value.state === 'exited' && value.exitCode === 0)
  const terminals = Array.from(finished.output.matchAll(/^PTY=(\/dev\/\S+)$/gm), match => match[1])
  assert.equal(terminals.length, 2)
  assert.equal(terminals[0], terminals[1])
  assert.equal(finished.exitCode, 0)
  assert.match(finished.output, /done continued/)
})

test('SSH recovery uses a fresh channel on the recorded profile and account', { skip: !hasTmux }, async t => {
  const { workspace, call } = await fixture(t)
  let channels = 0
  let differentHost = false
  const digest = path.join(workspace, 'sha256sum')
  await fs.writeFile(digest, '#!/bin/sh\ncat >/dev/null\nprintf "%064d  -\\n" 1\n', { mode: 0o700 })
  const connection = { profileId: 'staging', host: 'staging.example', port: 22, username: 'operator' }
  const ssh = (identity = connection) => ({
    ...identity,
    target: { valid: () => true, ssh: { ssh: {
      openSessionChannel: async () => ++channels,
      activateChannel: async () => {
        const data$ = new Subject(), extendedData$ = new Subject(), closed$ = new Subject()
        let child
        return { data$, extendedData$, closed$,
          requestExec: async command => {
            child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'], env: differentHost
              ? { ...process.env, PATH: workspace + path.delimiter + process.env.PATH } : process.env })
            child.stdout.on('data', bytes => data$.next(bytes))
            child.stderr.on('data', bytes => extendedData$.next([1, bytes]))
            child.on('close', () => closed$.next())
          },
          eof: async () => child.stdin.end(),
          close: async () => { if (child?.exitCode === null) child.kill() },
        }
      },
    } } },
  })
  const started = await call('start', {
    key: 'remote', title: 'SSH task', tabId: 'original-ssh-tab', cwd: workspace, command: 'echo remote-ready; read line; echo "resumed $line"',
  }, { ssh: tabId => tabId === 'original-ssh-tab' ? ssh() : undefined })
  assert.equal(started.state, 'started')
  const { id } = started
  await assert.rejects(call('read', { id }), /Reconnect the saved SSH profile staging/)
  await assert.rejects(call('read', { id }, { ssh: () => ssh({ ...connection, username: 'other' }) }), /Reconnect the saved SSH profile staging/)
  assert.equal(channels, 2)
  const reconnect = { ssh: (tabId, saved) => { assert.equal(tabId, undefined); assert.deepEqual(saved, connection); return ssh() } }
  const read = () => call('read', { id }, reconnect)
  const current = await until(read, value => value.output?.includes('remote-ready'))
  assert.match(current.hostFingerprint, /^[a-f0-9]{64}$/)
  const alias = await call('read', { id, tabId: 'explicit-alias' }, { ssh: tabId => {
    assert.equal(tabId, 'explicit-alias')
    return ssh({ ...connection, profileId: 'other-profile', host: 'alias.example' })
  } })
  assert.equal(alias.hostFingerprint, current.hostFingerprint)
  differentHost = true
  await assert.rejects(read(), /fingerprint.*changed/)
  await assert.rejects(call('input', { id, observation: current.observation, key: 'C-c' }, reconnect), /fingerprint.*changed/)
  await assert.rejects(call('close', { id }, reconnect), /fingerprint.*changed/)
  differentHost = false
  await call('input', { id, observation: current.observation, text: 'SSH', submit: true }, reconnect)
  const ended = await until(read, value => value.state === 'exited')
  assert.match(ended.output, /resumed SSH/)
  assert.equal(ended.archived, true)
  assertStopped(started)
  differentHost = true
  await assert.rejects(read(), /fingerprint.*changed/)
  differentHost = false
  assert.deepEqual(await read(), JSON.parse(JSON.stringify(ended)))
})

test('startup and manual recovery verify both machine and effective account, even when the UID is reused', { skip: !hasTmux }, async t => {
  const { state, call, context } = await fixture(t)
  const started = await call('start', { key: 'identity', title: 'Identity', command: 'echo waiting; read line; echo "$line"' })
  const { id, hostFingerprint, accountFingerprint } = started
  assert.match(accountFingerprint, /^[a-f0-9]{64}$/)
  assert.notEqual(accountFingerprint, hostFingerprint)
  const before = await until(() => call('read', { id }), row => row.output?.includes('waiting'))
  const manager = new TerminalTasks(state)
  const executor = manager.executor.bind(manager)
  let override = ''
  manager.executor = (...args) => {
    const run = executor(...args)
    return script => run(override + '\n' + script)
  }
  assert.deepEqual(await manager.recover(context), [id])
  for (override of [
    'id() { if [ "$1" = -un ]; then echo another-user; else command id "$@"; fi; }',
    'id() { if [ "$1" = -u ]; then echo 9876543; else command id "$@"; fi; }',
  ]) {
    assert.deepEqual(await manager.recover(context), [])
    await assert.rejects(manager.call('terminal_task_read', { id }, context), /account changed/)
    await assert.rejects(manager.call('terminal_task_input', { id, observation: before.observation, text: 'wrong', submit: true }, context), /account changed/)
    await assert.rejects(manager.call('terminal_task_close', { id }, context), /account changed/)
  }
  override = ''
  assert.equal((await call('read', { id })).observation, before.observation)
  const [folder] = await fs.readdir(state)
  const file = path.join(state, folder, 'manual.identity.json')
  const saved = JSON.parse(await fs.readFile(file, 'utf8'))
  // A v1 record can be inspected manually but never silently rebound on startup.
  saved.hostIdentity = saved.hostIdentity.split(':').slice(0, 2).join(':')
  await fs.writeFile(file, JSON.stringify(saved))
  assert.deepEqual(await manager.recover(context), [])
  assert.equal((await call('read', { id })).pid, before.pid)
})

test('a nested SSH task inherits its remote directory without recording the local workspace', async t => {
  const { call, workspace } = await fixture(t)
  const args = { key: 'inherit', title: 'Current remote directory', command: 'pwd' }
  let launches = 0
  const hop = { launchInPane: async line => {
    launches++
    assert.match(line, /^ \/bin\/sh -c /)
    assert.ok(!line.includes(workspace))
    return undefined
  } }
  for (const cwd of ['C:\\local\\folder', '../relative', '']) {
    await assert.rejects(call('start', { ...args, cwd }, hop), /absolute cwd/)
  }
  const started = await call('start', args, hop)
  assert.equal(launches, 1)
  assert.equal(started.state, 'start_unconfirmed')
  assert.equal(started.cwd, '')
  assert.equal((await call('list', {})).tasks[0].cwd, '')
})

test('foreground hop prints the result in the inner shell and closes its private tmux session', {
  skip: !hasTmux || process.platform !== 'linux' || spawnSync('script', ['--version']).status !== 0,
}, async t => {
  const { workspace, call } = await fixture(t)
  const args = { key: 'hop', title: 'Target', cwd: workspace,
    command: 'test -n "$TMUX" || exit 20; echo "$INNER" >> ran; echo "inner=[$INNER]"; exit 7;' }
  const result = await call('start', args, { launchInPane: async (line, instance) => {
    const text = execFileSync('script', ['-qec', line, '/dev/null'], {
      timeout: 5000, encoding: 'utf8', env: { ...process.env, SHELL: '/bin/sh', TERM: 'xterm', TMUX: '', TMUX_PANE: '', INNER: 'second' },
    })
    assert.ok(text.includes('\x1b]777;tabby-hop-exit;' + instance + ':7\x07'))
    assert.match(text, /inner=\[second\]/)
    const [, hostIdentity, encoded] = text.match(/\x1b\]777;tabby-hop;[a-f0-9]+;([a-f0-9:]+);(.*?)\x07/)
    return { hostIdentity, cwd: Buffer.from(encoded, 'base64').toString().trimEnd() }
  } })
  assert.equal(result.execution, 'nested_ssh')
  assert.match(result.hostFingerprint, /^[a-f0-9]{64}$/)
  assert.match(result.accountFingerprint, /^[a-f0-9]{64}$/)
  assert.equal((await call('read', { id: result.id })).state, 'shell')
  await assert.rejects(call('input', { id: result.id, text: 'echo' }), /direct SSH tab/)
  assertStopped(result)
  assert.equal(await fs.readFile(path.join(workspace, 'ran'), 'utf8'), 'second\n')
})

test('a finished private task exits after readback and cannot affect a subsequent task', { skip: !hasTmux }, async t => {
  const { workspace, call } = await fixture(t)
  const start = (key, command) => call('start', { key, title: key, command })
  const first = await start('earlier', 'echo previous; exit 9')
  const read = id => call('read', { id })
  await until(() => read(first.id), v => v.state === 'exited')
  assertStopped(first)
  const next = await start('next', 'pwd; echo "next step"; echo ok >> steps; read line; echo "$line"')
  assert.notEqual(next.attachCommand, first.attachCommand)
  const live = await until(() => read(next.id), v => v.output?.includes('next step'))
  assert.ok(live.output.includes(workspace.trimEnd()))
  const old = await read(first.id)
  assert.equal(old.archived, true)
  assert.equal(old.exitCode, 9)
  assert.equal(old.output, 'previous')
  await assert.rejects(call('input', { id: first.id, observation: live.observation, text: 'wrong' }), /finished/)
  assert.equal((await call('close', { id: first.id })).state, 'closed')
  assert.equal((await read(first.id)).state, 'missing')
  await call('input', { id: next.id, observation: live.observation, text: 'done', submit: true })
  const finished = await until(() => read(next.id), v => v.state === 'exited')
  assert.match(finished.output, /done/)
  assert.equal(await fs.readFile(path.join(workspace, 'steps'), 'utf8'), 'ok\n')
  assertStopped(next)
})

test('recovery saves a completed result before shutdown, survives interrupted cleanup and never replays', { skip: !hasTmux }, async t => {
  const { workspace, state, context, call } = await fixture(t)
  const args = { key: 'finished', title: 'After restart', command: 'echo run >> starts; echo recovered; exit 19' }
  const task = await call('start', args)
  const { id } = task
  await until(() => session(task, 'display-message', '-pt', '%0', '#{pane_dead}').stdout.trim(), value => value === '1')
  const [folder] = await fs.readdir(state)
  const archive = path.join(state, folder, 'manual.finished.json.result')
  // An unwritable result must never authorize destroying the last copy.
  await fs.mkdir(archive)
  const restart = new TerminalTasks(state)
  assert.deepEqual(await restart.recover(context), [])
  assert.equal(session(task, 'has-session').status, 0)
  await fs.rmdir(archive)
  const interrupted = new TerminalTasks(state)
  let attempts = 0
  interrupted.killSession = async () => { attempts++; throw new Error('connection lost') }
  assert.deepEqual(await interrupted.recover(context), [])
  assert.equal(attempts, 1)
  assert.equal(JSON.parse(await fs.readFile(archive, 'utf8')).result.output, 'recovered')
  assert.equal((await fs.stat(archive)).mode & 0o777, 0o600)
  assert.equal(session(task, 'has-session').status, 0)
  const back = new TerminalTasks(state)
  assert.deepEqual(await back.recover(context), [])
  assertStopped(task)
  const archived = await call('read', { id })
  assert.equal(archived.archived, true)
  assert.equal(archived.exitCode, 19)
  assert.equal(archived.output, 'recovered')
  assert.equal((await call('list', {})).tasks[0].attachCommand, '')
  assert.equal((await call('start', args)).state, 'already_recorded')
  assert.equal(await fs.readFile(path.join(workspace, 'starts'), 'utf8'), 'run\n')
})

test('recovery leaves copy mode, other windows and a replaced instance alone', { skip: !hasTmux }, async t => {
  const { state, context, call } = await fixture(t)
  const task = await call('start', { key: 'protected', title: 'Private', command: 'echo data' })
  const read = () => call('read', { id: task.id })
  const cmd = (...args) => {
    const result = session(task, ...args)
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  await until(() => cmd('display-message', '-pt', '%0', '#{pane_dead}'), value => value === '1')
  cmd('copy-mode', '-t', '%0')
  assert.equal((await read()).copyMode, true)
  cmd('send-keys', '-t', '%0', '-X', 'cancel')
  cmd('new-window', '-d', '-t', 'task', 'sleep 30')
  assert.equal((await read()).output, 'data')
  assert.equal(cmd('display-message', '-pt', '%0', '#{session_windows}'), '2')
  cmd('kill-window', '-t', 'task:1')
  const manager = new TerminalTasks(state)
  const close = manager.killSession.bind(manager)
  manager.killSession = (...args) => {
    cmd('set-option', '-g', '@tabby_task_instance', 'a'.repeat(32))
    return close(...args)
  }
  await manager.recover(context)
  assert.equal(cmd('display-message', '-pt', '%0', '#{@tabby_task_instance}'), 'a'.repeat(32))
  assert.equal((await read()).archived, true)
  assert.equal(cmd('has-session'), '')
  cmd('kill-server')
})

test('a completed managed command survives restart as a result without keeping an idle shell', { skip: !hasTmux }, async t => {
  const { context, state, call } = await fixture(t)
  const route = { managedShell: true, owner: 'turn' }
  const task = await call('start', { key: 'workflow', title: 'Workflow', command: 'exec /bin/sh -i' }, route)
  const { id } = task
  await call('run_command', { id, command: 'echo last-step; false' }, route)
  const active = await until(() => call('read', { id }), value => value.commandExit === 1)
  assert.equal(active.state, 'running')
  const restart = new TerminalTasks(state)
  assert.deepEqual(await restart.recover(context), [])
  assertStopped(task)
  const saved = await call('read', { id })
  assert.equal(saved.archived, true)
  assert.equal(saved.output, 'last-step')
  assert.equal(saved.exitCode, 1)
})

test('a second renderer leaves a live workflow alone and can collect its result after the first exits', { skip: !hasTmux }, async t => {
  const { state, context, call } = await fixture(t)
  const task = await call('start', { key: 'other-window', title: 'Workflow', command: 'exec /bin/sh -i' }, { managedShell: true })
  const { id } = task
  await call('run_command', { id, command: 'echo private-step' }, { managedShell: true })
  await until(() => call('read', { id }), value => value.commandExit === 0)
  const renderer = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  t.after(() => { if (!renderer.killed) renderer.kill() })
  const [folder] = await fs.readdir(state)
  const file = path.join(state, folder, 'manual.other-window.json')
  const saved = JSON.parse(await fs.readFile(file, 'utf8'))
  await fs.writeFile(file, JSON.stringify({ ...saved, rendererPid: renderer.pid }))
  const other = new TerminalTasks(state)
  await other.recover(context)
  assert.equal(session(task, 'has-session').status, 0)
  const exit = once(renderer, 'exit')
  renderer.kill()
  await exit
  await other.recover(context)
  assertStopped(task)
  assert.equal((await call('read', { id })).output, 'private-step')
})

test('interrupted shutdown cannot turn an archived shell into the target of new input', { skip: !hasTmux }, async t => {
  const { state, workspace, context, call } = await fixture(t)
  const task = await call('start', { key: 'interrupted', title: 'Workflow', command: 'exec /bin/sh -i' }, { managedShell: true })
  const { id } = task
  await call('run_command', { id, command: 'echo original' }, { managedShell: true })
  await until(() => call('read', { id }), value => value.commandExit === 0)
  const interrupted = new TerminalTasks(state)
  interrupted.killSession = async () => { throw new Error('shutdown interrupted') }
  await interrupted.recover(context)
  const back = new TerminalTasks(state)
  await assert.rejects(back.call('terminal_task_run_command', { id, command: 'echo replay > unexpected' },
    { ...context, managedShell: true }), /already has a saved result/)
  const archived = await back.call('terminal_task_read', { id }, context)
  assert.equal(archived.archived, true)
  assert.equal(archived.output, 'original')
  assertStopped(task)
  await assert.rejects(fs.stat(path.join(workspace, 'unexpected')), { code: 'ENOENT' })
})

test('a background read collects a private task even after the foreground view is gone', { skip: !hasTmux }, async t => {
  const { context, state, call } = await fixture(t)
  const service = new TerminalTasks(state)
  t.after(() => service.destroy())
  const task = await service.call('terminal_task_start', {
    key: 'dismissed', title: 'Dismiss', command: 'sleep .1; echo done',
  }, { ...context, owner: 'turn' })
  // No foreground reads and no recovery scan. Only observe saved metadata.
  const limit = Date.now() + 10000
  while (!(await call('list', {})).tasks[0].closed && Date.now() < limit) await delay(100)
  assertStopped(task)
  assert.equal((await call('read', { id: task.id })).output, 'done')
})

test('releasing a workflow preserves an unanswered command and never closes a shell with another job', {
  skip: !hasTmux || process.platform !== 'linux',
}, async t => {
  const { state, context, call } = await fixture(t)
  const manager = new TerminalTasks(state)
  t.after(() => manager.destroy())
  const route = { ...context, managedShell: true, owner: 'workflow' }
  const task = await manager.call('terminal_task_start', { key: 'waiting', title: 'Waiting', command: 'exec /bin/sh -i' }, route)
  const { id } = task
  await manager.call('terminal_task_run_command', { id, command: 'echo READY; read answer; sleep 30 & echo "$answer"' }, route)
  await manager.releaseOwner(route.owner)
  const read = () => call('read', { id })
  const live = await until(read, row => row.output?.includes('READY'))
  assert.equal(live.state, 'running')
  await call('input', { id, observation: live.observation, text: 'ok', submit: true })
  const done = await until(read, row => row.commandExit === 0)
  assert.equal(done.state, 'running')
  assert.equal(session(task, 'has-session').status, 0)
})

test('Homebrew fallback stays local to macOS, with the native prefix first', () => {
  const arm = '/opt/homebrew/bin/tmux', intel = '/usr/local/bin/tmux'
  assert.deepEqual(taskRoute.localTmuxPaths('darwin', 'arm64'), [arm, intel])
  assert.deepEqual(taskRoute.localTmuxPaths('darwin', 'x64'), [intel, arm])
  for (const platform of ['linux', 'win32', 'freebsd']) assert.deepEqual(taskRoute.localTmuxPaths(platform, 'x64'), [])
})

const locate = name => execFileSync('/bin/sh', ['-c', 'command -v ' + name], { encoding: 'utf8' }).trim()

async function guiPathWithoutTmux (workspace) {
  const bin = path.join(path.dirname(workspace), 'gui-bin')
  await fs.mkdir(bin)
  for (const name of ['sh', 'uname', 'awk', 'ps', 'cat', 'id', 'tr', 'mkdir', 'rmdir', 'rm', process.platform === 'darwin' ? 'shasum' : 'sha256sum']) {
    await fs.symlink(locate(name), path.join(bin, name))
  }
  return bin
}

test('the system shell finds an absolute Homebrew candidate even without tmux installed', { skip: process.platform === 'win32' }, async t => {
  const { workspace, state } = await fixture(t)
  const bin = await guiPathWithoutTmux(workspace)
  const candidate = path.join(workspace, 'brew', 'tmux')
  await fs.mkdir(path.dirname(candidate))
  await fs.symlink('/bin/sh', path.join(workspace, 'tmux'))
  await fs.symlink('/bin/sh', candidate)
  t.mock.method(taskRoute, 'localTmuxPaths', () => ['./tmux', candidate])
  const manager = new TerminalTasks(state)
  const route = await manager.probeShell(undefined, command => {
    execFileSync('/bin/sh', ['-c', command], { cwd: workspace, env: { ...process.env, PATH: bin, TMUX: '', TMUX_PANE: '' } })
  })
  assert.equal(route.tmux, candidate, 'ignore the relative candidate even if it is executable')
})

test('a GUI PATH without tmux supports Homebrew probing, launch, recovery, input, relocation and close', { skip: !hasTmux }, async t => {
  const { workspace, state, context } = await fixture(t)
  const bin = await guiPathWithoutTmux(workspace)
  const tmux = locate('tmux')
  const arm = path.join(workspace, 'opt/homebrew/bin/tmux')
  const intel = path.join(workspace, 'usr/local/bin/tmux')
  for (const candidate of [arm, intel]) await fs.mkdir(path.dirname(candidate), { recursive: true })
  t.mock.method(taskRoute, 'localTmuxPaths', () => [arm, intel])
  const service = () => {
    const tasks = new TerminalTasks(state)
    const executor = tasks.executor.bind(tasks)
    tasks.executor = (signal, ssh) => {
      const run = executor(signal)
      return script => {
        if (ssh) assert.fail('unexpected SSH')
        return run('PATH="' + bin + '"; export PATH; unset TMUX TMUX_PANE\n' + script)
      }
    }
    return tasks
  }
  const manager = service()
  const probe = () => manager.probeDetached(undefined, workspace)
  const shellProbe = () => manager.probeShell(undefined, command => {
    execFileSync('/bin/sh', ['-c', command], { cwd: workspace, env: { ...process.env, PATH: bin, TMUX: '', TMUX_PANE: '' } })
  })
  await fs.writeFile(arm, '#!/bin/sh\nexit 1\n', { mode: 0o600 })
  await fs.mkdir(intel)
  assert.equal((await probe()).available, false, 'skip directories and non-executable files')
  assert.equal((await shellProbe()).available, false)
  await fs.rm(arm)
  await fs.rmdir(intel)
  await fs.symlink(tmux, arm)
  const route = await probe()
  assert.equal(route.available, true)
  assert.equal(route.tmux, arm)
  assert.equal((await shellProbe()).tmux, arm)
  const viaPath = path.join(bin, 'tmux')
  await fs.symlink(tmux, viaPath)
  assert.equal((await probe()).tmux, viaPath, 'PATH has priority for new probes')
  const start = await manager.call('terminal_task_start', { key: 'brew', title: 'Brew', command: 'echo READY; read answer; echo "done $answer"' },
    { ...context, expectedHost: route.hostIdentity, tmuxExecutable: route.tmux })
  assert.equal(start.state, 'started')
  assert.ok(start.attachCommand.includes('opt/homebrew/bin/tmux'), 'the verified executable wins over a different PATH at launch')
  await fs.rm(viaPath)
  const recovered = service()
  const read = () => recovered.call('terminal_task_read', { id: start.id }, context)
  const ready = await until(read, value => value.output?.includes('READY'))
  assert.deepEqual(await recovered.recover(context), [start.id])
  await fs.rename(arm, intel)
  assert.equal((await probe()).tmux, intel)
  assert.ok((await read()).attachCommand.includes('usr/local/bin/tmux'))
  await recovered.call('terminal_task_input', { id: start.id, text: '继续', submit: true, observation: ready.observation }, context)
  const ended = await until(read, value => value.state === 'exited')
  assert.match(ended.output, /done 继续/)
  assert.equal(ended.pid, ready.pid)
  assert.equal((await recovered.call('terminal_task_close', { id: start.id }, context)).state, 'closed')
  const fresh = await recovered.call('terminal_task_start', { key: 'without-probe', title: 'No tab', command: 'echo ok' }, context)
  assert.equal(fresh.state, 'started')
  assert.ok(fresh.attachCommand.includes('usr/local/bin/tmux'))
})

test('SSH probes and preflight never use a Mac client Homebrew path', { skip: process.platform === 'win32' }, async t => {
  const { workspace, state } = await fixture(t)
  const manager = new TerminalTasks(state)
  t.mock.method(taskRoute, 'localTmuxPaths', () => assert.fail('local lookup on remote host'))
  manager.executor = (_, ssh) => script => {
    assert.ok(ssh)
    assert.doesNotMatch(script, /homebrew|usr\/local\/bin\/tmux/)
    return script.includes('tabby_ssh_directory')
      ? { code: 0, stdout: 'shell|/remote||||\n', stderr: '' }
      : { code: 127, stdout: '', stderr: 'tabby_tmux_unavailable\n' }
  }
  const remote = { profileId: 'remote' }
  assert.equal((await manager.probeDetached(remote, '/remote')).available, false)
  await assert.rejects(manager.call('terminal_task_start', { tabId: 'remote', cwd: '/remote', key: 'remote', title: 'Remote', command: 'pwd' },
    { workspace, ssh: () => remote }), /tmux is required on the execution host/)
})
