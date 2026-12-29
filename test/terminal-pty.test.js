const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { spawn, spawnSync } = require('node:child_process')
const { Subject } = require('rxjs')
class Terminal {}
const load = Module._load, extension = require.extensions['.ts']
Module._load = function (request, ...args) {
  if (request === '@angular/core') return { Injectable: () => target => target }
  if (request === 'tabby-core') return { SplitTabComponent: class {} }
  if (request === 'tabby-terminal') return { BaseTerminalTabComponent: Terminal }
  if (request === 'tabby-settings') return {}
  return load.call(this, request, ...args)
}
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS, experimentalDecorators: true },
}).outputText, file)
const { TabbyTabToolsService } = require('../src/tab-tools.ts')
const { CodexTerminalOutputService } = require('../src/terminal-output.service.ts')
Module._load = load; require.extensions['.ts'] = extension

const available = process.platform === 'linux' && ['script', 'bash', 'less'].every(name => spawnSync('which', [name], { stdio: 'ignore' }).status === 0)
test('real Linux PTY bash/less stays operable with unavailable enumeration and releases on command completion', { skip: available ? false : 'Requires Linux util-linux script, bash and less; not a Tabby/SSH E2E test', timeout: 10000 }, async t => {
  // Bash versions may discard an inherited PS1. Set the fixture's prompt in a
  // private rc file so the test does not depend on the runner's Bash defaults.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-pty-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const rcfile = path.join(directory, 'bashrc')
  fs.writeFileSync(rcfile, "PS1='PTY_PROMPT> '\n")
  const quotedRcfile = "'" + rcfile.replace(/'/g, "'\\''") + "'"
  const child = spawn('script', ['-qefc', `stty rows 24 cols 80; exec bash --noprofile --rcfile ${quotedRcfile} -i`, '/dev/null'], {
    detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, TERM: 'xterm-256color', LESS: '', PS0: '\x1b]133;C\x07', PROMPT_COMMAND: "printf '\\033]133;D;0\\007\\033]133;A\\007'" },
  })
  const terminal = new Terminal()
  const session = { open: true, output$: new Subject(), closed$: new Subject(), getChildProcesses: async () => [] }
  Object.assign(terminal, { title: 'Real local PTY / simulated SSH enumeration', profile: { type: 'ssh' }, session, sessionChanged$: new Subject(),
    sendInput: text => child.stdin.write(text), frontend: { xterm: { buffer: { active: { type: 'normal' } } } } })
  let output = ''
  child.stdout.on('data', chunk => {
    const text = chunk.toString()
    output += text
    // This test has no xterm renderer: expose only its alternate-buffer flag.
    if (text.includes('\x1b[?1049h')) terminal.frontend.xterm.buffer.active.type = 'alternate'
    if (text.includes('\x1b[?1049l')) terminal.frontend.xterm.buffer.active.type = 'normal'
    session.output$.next(text)
  })
  child.on('exit', () => { session.open = false; session.closed$.next() })
  const app = { tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  t.after(async () => {
    tools.ngOnDestroy()
    child.stdin.write('\x03exit\r')
    await new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve()
      const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL') } catch {} resolve() }, 1000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
    })
  })
  const waitFor = async predicate => {
    for (let i = 0; i < 300; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
    assert.fail('PTY did not reach expected state: ' + JSON.stringify(output.slice(-1500)))
  }
  await waitFor(() => output.includes('PTY_PROMPT> '))
  const tabId = (await tools.call('list_tabs', {}))[0].id
  const context = { owner: 'pty-task', terminalContext: () => undefined }
  terminal.sendInput('echo PERSONAL_BEFORE\r')
  await waitFor(() => output.includes('\x1b]133;C\x07PERSONAL_BEFORE\r\n'))
  const initial = await tools.call('read_tab', { tabId }, context)
  assert.equal(initial.outputScope, 'metadata')
  assert.equal(initial.text, '')
  assert.equal((await tools.call('send_input', { tabId, text: "printf 'pager fixture\\n' | less", submit: true }, context)).userInputLocked, true)
  await waitFor(() => output.includes('(END)'))
  await new Promise(resolve => setTimeout(resolve, 1200))
  assert.ok(tools.getControl(context.owner))
  assert.equal((await tools.call('read_tab', { tabId, waitMs: 0 })).runningProcesses, null)
  await tools.call('send_input', { tabId, mode: 'stdin', text: 'q', submit: false }, context)
  await waitFor(() => !tools.getControl(context.owner))
  assert.equal(terminal.frontend.xterm.buffer.active.type, 'normal')
  const before = output.length
  await tools.call('send_input', { tabId, text: 'sleep 0.3; printf "REAL_COMMAND_FINISHED\\n"', submit: true }, context)
  assert.ok(tools.getControl(context.owner))
  await waitFor(() => !tools.getControl(context.owner))
  assert.match(output.slice(before), /REAL_COMMAND_FINISHED/)
  await tools.call('send_input', { tabId, text: 'sleep 0.1; read -r answer; printf "READ_RESULT=%s\\n" "$answer"', submit: true }, context)
  await new Promise(resolve => setTimeout(resolve, 1200))
  assert.ok(tools.getControl(context.owner), 'a shell builtin is still waiting without child processes')
  await tools.call('send_input', { tabId, mode: 'stdin', text: 'fixture-answer', submit: true }, context)
  await waitFor(() => !tools.getControl(context.owner))
  assert.match(output, /READ_RESULT=fixture-answer/)
  terminal.sendInput('echo PERSONAL_AFTER\r')
  await waitFor(() => output.includes('\x1b]133;C\x07PERSONAL_AFTER\r\n'))
  const snapshot = await tools.call('read_tab', { tabId }, context)
  const delta = await tools.call('read_tab', { tabId, mode: 'delta' }, context)
  for (const result of [snapshot, delta]) {
    assert.match(result.text, /READ_RESULT=fixture-answer/)
    assert.doesNotMatch(result.text, /PERSONAL_(BEFORE|AFTER)/)
  }
  assert.equal(session.open, true)
})

test('zsh filters direct shell commands but retains manual entries in the same PTY', {
  skip: process.platform !== 'linux' || ['script', 'zsh'].some(cmd => spawnSync(cmd, ['--version']).status !== 0),
  timeout: 12000,
}, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-zsh-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  fs.writeFileSync(path.join(home, '.zshrc'), `
HISTFILE=$HOME/history
SAVEHIST=100
HISTSIZE=200
setopt HIST_IGNORE_SPACE SHARE_HISTORY
unsetopt HIST_REDUCE_BLANKS
bindkey -v
PROMPT='HISTORY_READY$ '
`)
  const child = spawn('script', ['-qefc', 'stty rows 24 cols 80; exec zsh -di', '/dev/null'], {
    cwd: home, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, ZDOTDIR: home, TERM: 'xterm-256color' },
  })
  const closed = new Promise(resolve => child.once('close', resolve))
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  })
  const tab = new Terminal()
  const session = { open: true, output$: new Subject(), getChildProcesses: async () => [{ command: 'ssh', pid: 123 }] }
  // Only the local child list is simulated. Commands run in an isolated real zsh.
  Object.assign(tab, { title: 'zsh', profile: { type: 'local' }, session, sessionChanged$: new Subject(),
    sendInput: text => child.stdin.write(text), frontend: { xterm: { modes: { bracketedPasteMode: true } } } })
  const app = { tabs: [tab], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  t.after(() => tools.ngOnDestroy())
  let output = ''
  child.stdout.on('data', chunk => {
    output += chunk.toString()
    session.output$.next(chunk.toString())
  })
  const prompt = async () => {
    for (let i = 0; i < 300; i++) {
      if (output.includes('HISTORY_READY$ ') && output.includes('\x1b[?2004h')) { output = ''; return }
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.fail('Did not receive the next zsh prompt and bracketed paste mode')
  }
  const tabId = tools.attachmentTabId(tab)
  const context = { owner: 'test', preferTmux: false, terminalContext: () => tab }
  await prompt()
  tab.sendInput('print manual_before\r')
  await prompt()
  const long = 'x'.repeat(400)
  for (const text of [`print ai_one >> result; print ${long} >> result`, "\nprint 'ai_two\n  body' >> result"]) {
    await tools.call('read_tab', { tabId, mode: 'terminal', waitMs: 0 }, context)
    const result = await tools.call('send_input', { tabId, mode: 'terminal_input', shellCommand: true, text, submit: true }, context)
    assert.equal(result.sent, true)
    await prompt()
  }
  tools.releaseOwner(context.owner)
  tab.sendInput('print manual_after\r')
  await prompt()
  tab.sendInput('exit\r')
  assert.equal(await closed, 0)
  assert.equal(fs.readFileSync(path.join(home, 'result'), 'utf8'), `ai_one\n${long}\nai_two\n  body\n`)
  const history = fs.readFileSync(path.join(home, 'history'), 'utf8')
  assert.match(history, /manual_before[\s\S]*manual_after/)
  assert.doesNotMatch(history, /ai_one|ai_two|body|result|x{20}/)
})
