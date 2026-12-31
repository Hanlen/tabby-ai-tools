const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { Subject } = require('rxjs')
const { execFileSync, spawnSync } = require('node:child_process')

class FakeTab {
  constructor (title) { this.title = title; this.topmostParent = null; this.hostView = { rootNodes: [{ textContent: 'Settings content' }] } }
}
class FakeTerminal extends FakeTab {
  constructor (title, lines) {
    super(title)
    this.profile = { type: 'local' }
    this.sent = []
    this.children = []
    this.session = { open: true, output$: new Subject(), getChildProcesses: async () => this.children }
    this.sessionChanged$ = new Subject()
    this.frontend = { xterm: { buffer: { active: { length: lines.length, getLine: i => ({ translateToString: () => lines[i] }) } } } }
  }
  sendInput (value) { this.sent.push(value); if (value === '\x03') this.children = [] }
}
class FakeSplit extends FakeTab {
  constructor (tabs) { super('Split'); this.tabs = tabs; tabs.forEach(tab => { tab.topmostParent = this }) }
  getAllTabs () { return this.tabs }
  getFocusedTab () { return this.focused || this.tabs[0] }
  focus (tab) { this.focused = tab }
}

const originalLoad = Module._load
const originalTsLoader = require.extensions['.ts']
Module._load = function (request, parent, isMain) {
  if (request === '@angular/core') return { Injectable: () => target => target }
  if (request === 'tabby-core') return { SplitTabComponent: FakeSplit }
  if (request === 'tabby-terminal') return { BaseTerminalTabComponent: FakeTerminal }
  if (request === 'tabby-settings') return { SettingsTabComponent: FakeTab }
  return originalLoad.call(this, request, parent, isMain)
}
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true } }).outputText
  module._compile(output, filename)
}
const { TerminalTaskViews } = require('../src/terminal-task-views.ts')
const taskRoute = require('../src/terminal-task-route.ts')
const { TabbyTabToolsService, TAB_TOOLS } = require('../src/tab-tools.ts')
const { CodexTerminalOutputService } = require('../src/terminal-output.service.ts')
const { ScheduledTaskStore } = require('../src/scheduled-tasks.ts')
const { ScheduledWorkflowRunner } = require('../src/scheduled-workflow-runner.ts')
const { observationFingerprint } = require('../src/task-memory.ts')
Module._load = originalLoad
require.extensions['.ts'] = originalTsLoader

test('Tabby tools list, read, select, and operate every open terminal pane', async () => {
  const first = new FakeTerminal('Local', ['first output', 'second output'])
  const second = new FakeTerminal('Remote', ['remote output'])
  const settings = new FakeTab('Settings')
  const button = { tagName: 'BUTTON', textContent: 'Save', getAttribute: () => null, click () { this.clicked = true } }
  settings.hostView.rootNodes = [{ textContent: 'Settings content', querySelectorAll: () => [button], matches: () => false }]
  const split = new FakeSplit([first, second])
  const tabsChanged$ = new Subject()
  const activeTabChange$ = new Subject()
  const app = { tabs: [split, settings], activeTab: split, tabsChanged$, activeTabChange$, selectTab (tab) { this.activeTab = tab } }
  const watched = new Set()
  const output = { watch: tab => watched.add(tab), unwatch: tab => watched.delete(tab), cursor: () => 0, readSince: () => ({ text: '', truncated: false }) }
  const tools = new TabbyTabToolsService(app, output)
  try {
    assert.deepEqual(watched, new Set([first, second]))
    const listed = await tools.call('list_tabs', {})
    assert.deepEqual(listed.map(tab => tab.title), ['Local', 'Remote', 'Settings'])
    assert.equal((await tools.call('read_tab', { tabId: listed[1].id })).text, 'remote output')
    const settingsView = await tools.call('read_tab', { tabId: listed[2].id })
    assert.equal(settingsView.text, 'Settings content')
    assert.equal(settingsView.controls[0].label, 'Save')
    await tools.call('interact_tab', { tabId: listed[2].id, controlId: settingsView.controls[0].id, action: 'click' })
    assert.equal(button.clicked, true)
    await tools.call('select_tab', { tabId: listed[1].id })
    assert.equal(split.focused, second)
    await tools.call('send_input', { tabId: listed[1].id, text: 'pwd', submit: true })
    assert.deepEqual(second.sent, [' pwd\r'])
    assert.equal(tools.controls$.value[0].tabId, listed[1].id)
    second.sendInput('user input')
    assert.deepEqual(second.sent, [' pwd\r'])
    tools.releaseOwner('legacy')
    second.sendInput('user input')
    assert.deepEqual(second.sent, [' pwd\r', 'user input'])
    await assert.rejects(tools.call('send_input', { tabId: listed[2].id, text: 'pwd' }), /not a terminal/)
    app.tabs = [settings]
    tabsChanged$.next()
    assert.equal(watched.size, 0)
    await assert.rejects(tools.call('read_tab', { tabId: listed[1].id }), /no longer open/)
  } finally { tools.ngOnDestroy() }
})

test('tab2 resolves the second header after reordering and subsequent input stays on the observed pane', async t => {
  const [a, b, c] = ['A', 'B', 'C'].map(title => new FakeTerminal(title, [title]))
  const app = { tabs: [a, b, c], activeTab: a, tabsChanged$: new Subject(), activeTabChange$: new Subject(), selectTab (tab) { this.activeTab = tab } }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  t.after(() => tools.ngOnDestroy())
  const context = { owner: 'test', terminalContext: () => a, canBindTerminal: () => true }
  const original = await tools.call('list_tabs', {}, context)
  assert.ok(original.every(row => !/^tab-?\d+$/i.test(row.id)))
  app.tabs = [b, c, a]
  app.tabsChanged$.next()
  const listed = await tools.call('list_tabs', {}, context)
  assert.deepEqual(listed.map(row => [row.tabNumber, row.id]), [[1, original[1].id], [2, original[2].id], [3, original[0].id]])
  const read = await tools.call('read_tab', { tabId: 'tab2', mode: 'terminal' }, context)
  assert.equal(read.tabId, original[2].id)
  assert.equal(read.text, 'C')
  assert.equal(app.activeTab, a)
  await assert.rejects(tools.call('read_tab', { tabId: 'tab-2' }, context), /list_tabs/)
  app.tabs = [c, b, a]
  app.tabsChanged$.next()
  await assert.rejects(tools.call('send_input', { tabId: 'tab2', text: 'wrong', submit: true }, context), /list_tabs/)
  await tools.call('send_input', { tabId: read.tabId, mode: 'terminal_input', text: 'right' }, context)
  assert.deepEqual([a.sent, b.sent, c.sent], [[], [], ['right']])
  assert.equal((await tools.call('select_tab', { tabId: 'Tab 2' }, context)).selected, original[1].id)
  assert.equal(app.activeTab, b)
  app.tabs = [b, a]
  app.tabsChanged$.next()
  await assert.rejects(tools.call('read_tab', { tabId: read.tabId }, context), /no longer open/)
  assert.equal((await tools.call('read_tab', { tabId: 'TAB2' }, context)).text, 'A')
})

test('tab numbers count split groups once and preserve settings and unavailable header positions', async t => {
  const [a, b, c] = ['A', 'B', 'C'].map(title => new FakeTerminal(title, [title]))
  const split = new FakeSplit([a, b])
  const settings = new FakeTab('Settings')
  const app = { tabs: [split, settings, { taskScreen: {} }, c], activeTab: split, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  t.after(() => tools.ngOnDestroy())
  const listed = await tools.call('list_tabs', {})
  assert.deepEqual(listed.map(row => [row.tabNumber, row.paneNumber, row.title]), [[1, 1, 'A'], [1, 2, 'B'], [2, 1, 'Settings'], [4, 1, 'C']])
  await assert.rejects(tools.call('read_tab', { tabId: 'tab1' }), /split.*list_tabs/i)
  assert.equal((await tools.call('read_tab', { tabId: listed[1].id })).text, 'B')
  assert.equal((await tools.call('read_tab', { tabId: 'tab2' })).title, 'Settings')
  for (const tabId of ['tab0', 'tab3', 'tab5', 'tab2.txt']) await assert.rejects(tools.call('read_tab', { tabId }), /list_tabs/)
  assert.equal((await tools.call('read_tab', { tabId: 'tab4' })).text, 'C')
})

test('a split tab shares one compact input lock badge even with Tabby profile icon styles', async t => {
  const css = require.resolve('../src/terminal-tab-lock-badges.css')
  const previousDocument = global.document
  const previousStyle = require.cache[css]
  require.cache[css] = { exports: fs.readFileSync(css, 'utf8'), loaded: true }
  t.after(() => {
    if (previousDocument === undefined) delete global.document
    else global.document = previousDocument
    if (previousStyle) require.cache[css] = previousStyle
    else delete require.cache[css]
  })
  const name = {}
  const header = {
    querySelector: selector => selector === ':scope > .name' ? name : null,
    insertBefore (badge, sibling) {
      assert.equal(sibling, name)
      assert.ok(!this.badge)
      this.badge = badge
      badge.parentElement = this
      badge.nextElementSibling = sibling
    },
  }
  const strip = { querySelector: () => null, querySelectorAll: () => [header] }
  const doc = {
    head: { appendChild (style) { this.style = style } },
    querySelector: selector => selector.endsWith('.tab-bar > .tabs') ? strip : null,
    createElement: () => ({ remove () { delete doc.head.style } }),
    createElementNS: () => ({
      setAttribute (key, value) { this[key] = value },
      append (path) { this.path = path },
      remove () { delete header.badge },
    }),
  }
  header.ownerDocument = global.document = doc
  const panes = [new FakeTerminal('A', []), new FakeTerminal('B', [])]
  const app = { tabs: [new FakeSplit(panes)], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  t.after(() => tools.ngOnDestroy())
  tools.lock(panes[0], 'a', 'first')
  tools.lock(panes[1], 'b', 'second')
  await Promise.resolve()
  const badge = header.badge
  assert.equal(badge.class, 'tabby-ai-terminal-lock-badge')
  assert.equal(badge.width, '16')
  assert.equal(badge.height, '16')
  // Tabby's global svg { width: 100%; height: 100% } overrides both attributes.
  const rule = doc.head.style.textContent.match(/svg\.tabby-ai-terminal-lock-badge\s*\{([^}]+)\}/)[1]
  assert.match(rule, /max-width:\s*16px/)
  assert.match(rule, /max-height:\s*16px/)
  tools.releaseOwner('a')
  await Promise.resolve()
  assert.equal(header.badge, badge)
  tools.releaseOwner('b')
  await Promise.resolve()
  assert.equal(header.badge, undefined)
})

test('Codex dynamic tool definitions contain the Tabby operations', () => {
  assert.equal(TAB_TOOLS[0].name, 'tabby_tabs')
  const names = TAB_TOOLS[0].tools.map(tool => tool.name)
  for (const name of ['list_tabs', 'read_tab', 'select_tab', 'send_input', 'release_tab', 'interact_tab', 'get_capabilities', 'read_skill', 'open_profile', 'run_command', 'split_tab']) assert.ok(names.includes(name))
  assert.equal(names.length, new Set(names).size)
})

function idleTaskPrompt (tab) {
  tab.session.output$.next('\x1b]133;C\x07\x1b]133;D;0\x07\x1b]133;A\x07\x1b]133;B\x07')
}

function originalShell (t, line = 'user@host:~$ ') {
  const tab = new FakeTerminal('Target', [])
  tab.session.middleware = { outputToSession$: new Subject() }
  const buffer = tab.frontend.xterm.buffer.active
  const draw = (text, cursorX = text.length) => Object.assign(buffer, {
    baseY: 0, cursorY: 0, cursorX, length: 1, getLine: i => i === 0
      ? { translateToString: (trim, start = 0, end) => text.slice(start, end) } : undefined,
  })
  draw(line)
  const app = { tabs: [tab], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  const context = { owner: 'turn', preferTmux: false, terminalContext: () => tab }
  const tabId = tools.attachmentTabId(tab)
  const send = (text, args = {}, caller = context) => tools.call('send_input', { tabId, text, submit: true, ...args }, caller)
  const read = (args = {}) => tools.call('read_tab', { tabId, waitMs: 0, ...args }, context)
  t.after(() => tools.ngOnDestroy())
  return { tab, tools, context, tabId, send, read, draw }
}

test('only submitted shell commands get a leading space and here-document content stays literal', async t => {
  const { tab, send, tools, context } = originalShell(t, 'me@mac ~ % ')
  await send('draft', { submit: false })
  for (const text of [' pwd', '  pwd', '', "cat <<'EOF'\n  indented\nplain\nEOF"]) {
    await send(text, { mode: 'command' })
    assert.equal(tools.getControl(context.owner).command, text)
    tools.releaseOwner(context.owner)
  }
  assert.deepEqual(tab.sent, ['draft', ' pwd\r', '  pwd\r', '\r', " cat <<'EOF'\n  indented\nplain\nEOF\r"])
  await send("\r\n  \ncat <<'EOF'\nraw\nEOF")
  assert.equal(tab.sent.at(-1), " \r\n  \n cat <<'EOF'\nraw\nEOF\r")
})

test('direct shell submissions distinguish commands from literal replies on local, native SSH and manual SSH panes', async t => {
  const tool = TAB_TOOLS[0].tools.find(item => item.name === 'send_input')
  assert.equal(tool.inputSchema.properties.shellCommand.type, 'boolean')
  for (const target of ['local', 'ssh', 'manual']) {
    const { tab, send, read, draw } = originalShell(t, '$ ')
    if (target === 'ssh') {
      tab.profile.type = 'ssh'
      tab.sshSession = { open: true }
    }
    if (target === 'manual') {
      tab.children = [{ pid: 123, command: 'ssh host' }]
      const blocked = await send('hostname')
      assert.equal(blocked.blocked, true)
      assert.match(blocked.reason, /shellCommand=true/)
    }
    const mode = 'terminal_input'
    const direct = { mode, shellCommand: true }
    const observe = () => read({ mode: 'terminal' })
    const command = 'hostname; printf %s ' + 'x'.repeat(400)
    await observe()
    assert.equal((await send(command, { mode })).sent, false)
    assert.deepEqual(tab.sent, [])
    assert.equal((await send(command, direct)).shellCommand, true)
    assert.equal(tab.sent[0], ' ' + command + '\r')
    await assert.rejects(send(command, direct), /fresh read_tab/)
    tab.frontend.xterm.modes = { bracketedPasteMode: true }
    await observe()
    await send("cat <<'EOF'\nplain\n  indent\nEOF", direct)
    await observe()
    await send('  pwd', direct)
    await observe()
    await send('literal', { mode, shellCommand: false })
    draw('Password: ')
    await observe()
    await send('unchanged', { mode })
    assert.deepEqual(tab.sent.slice(1), [
      "\x1b[200~ cat <<'EOF'\nplain\n  indent\nEOF\x1b[201~\r",
      '\x1b[200~  pwd\x1b[201~\r', '\x1b[200~literal\x1b[201~\r', '\x1b[200~unchanged\x1b[201~\r',
    ])
  }
})

test('direct commands cannot silently type a draft or follow a changed observation', async t => {
  const { tab, send, read, draw } = originalShell(t, 'host% ')
  const direct = { mode: 'terminal_input', shellCommand: true }
  await read({ mode: 'terminal' })
  await assert.rejects(send('pwd', { ...direct, submit: false }), /submit=true/)
  await assert.rejects(send('pwd', { ...direct, shellCommand: 'true' }), /boolean/)
  tab.session.output$.next('prompt changed')
  await assert.rejects(send('pwd', direct), /fresh terminal snapshot/)
  draw('host% unfinished')
  await read({ mode: 'terminal' })
  await assert.rejects(send('pwd', direct), /empty shell prompt/)
  draw('host% ')
  tab.alternateScreenActive = true
  await read({ mode: 'terminal' })
  await assert.rejects(send('pwd', direct), /empty shell prompt/)
  assert.deepEqual(tab.sent, [])
})

test('tmux off retains one input lock across commands, preserves completion waits and releases on task end', async t => {
  const { tab, tools, context, send, read } = originalShell(t)
  const original = tab.sendInput
  await send('pwd')
  const locked = tab.sendInput
  const counts = []
  const sub = tools.controls$.subscribe(entries => counts.push(entries.length))
  t.after(() => sub.unsubscribe())
  const base = await read({ mode: 'delta' })
  const waiting = read({ mode: 'delta', cursor: base.nextCursor, waitFor: 'completion', waitMs: 2000 })
  idleTaskPrompt(tab)
  assert.equal((await waiting).wakeReason, 'completion')
  const first = await read({ waitMs: 2000 })
  assert.equal(first.wakeReason, 'completion')
  assert.equal(first.controlledByAI, true)
  assert.equal(first.commandState, 'prompt')
  tab.sendInput('user edit')
  await assert.rejects(send('other', {}, { ...context, owner: 'second' }), /another Codex session/)
  await assert.rejects(send('answer', { mode: 'stdin' }), /no running command/)
  assert.equal((await send('date')).sent, true)
  assert.equal(tab.sendInput, locked)
  assert.equal(tools.getControl(context.owner).command, 'date')
  assert.equal((await read({ waitMs: 10 })).wakeReason, 'timeout')
  assert.equal((await send('too early')).blocked, true)
  idleTaskPrompt(tab)
  assert.ok(counts.every(n => n === 1))
  tools.releaseOwner(context.owner)
  assert.equal(tab.sendInput, original)
  tab.sendInput('manual')
  assert.deepEqual(tab.sent, [' pwd\r', ' date\r', 'manual'])
})

test('original shell without OSC needs fresh output and an owner snapshot of the returned prompt', async t => {
  const { tab, tools, context, tabId, send, read, draw } = originalShell(t)
  await send('pwd')
  tab.session.output$.next('pwd\r\n')
  await read()
  assert.equal((await send('too early')).blocked, true)
  draw('Password: ')
  tab.session.output$.next('Password: ')
  await read()
  assert.equal((await send('still early')).blocked, true)
  draw('user@host:~$ ')
  tab.session.output$.next('\r\nuser@host:~$ ')
  assert.equal((await send('before snapshot')).blocked, true)
  assert.equal((await read()).commandState, 'unknown')
  assert.equal((await send('date')).sent, true)
  assert.deepEqual(tab.sent, [' pwd\r', ' date\r'])
  assert.equal((await tools.call('release_tab', { tabId }, context)).released, true)
})

test('original shell does not treat a busy shell, partial batch or alternate screen as an editable prompt', async t => {
  const { tab, send, draw } = originalShell(t, '$ stale')
  tab.session.output$.next('\x1b]133;C\x07')
  assert.equal((await send('busy')).blocked, true)
  tab.session.output$.next('\x1b]133;D;0\x07\x1b]133;A\x07')
  tab.frontend.xterm.buffer.active.type = 'alternate'
  assert.equal((await send('tui')).blocked, true)
  tab.frontend.xterm.buffer.active.type = 'normal'
  tab.sendInput = data => {
    tab.sent.push(data)
    if (data === '\x05\x15') draw('user@mac ~ % ')
  }
  draw('user@mac ~ % stale')
  await send('pwd\nsleep 1')
  idleTaskPrompt(tab)
  assert.equal((await send('intermediate')).blocked, true)
  assert.deepEqual(tab.sent, ['\x05\x15', ' pwd\nsleep 1\r'])
})

test('a concurrent command cannot reuse the same completion twice or reclaim a manually released lock', async t => {
  const { tab, tools, context, tabId, send } = originalShell(t)
  await send('first')
  idleTaskPrompt(tab)
  const attempts = await Promise.allSettled([send('left'), send('right')])
  assert.equal(attempts.filter(item => item.value?.sent).length, 1)
  idleTaskPrompt(tab)
  tab.session.getWorkingDirectory = async () => { tools.releaseTab(context.owner, tabId); return '/tmp' }
  await assert.rejects(send('late'), /Terminal changed/)
  assert.equal(tab.sent.length, 2)
  assert.equal(tools.getControl(context.owner), undefined)
})

test('tmux off clears both sides of the cursor, checks the redraw and never clears stdin or typed text', async t => {
  const { tab, send, draw } = originalShell(t)
  idleTaskPrompt(tab)
  tab.session.middleware.outputToSession$.next(Buffer.from('残留 abc'))
  draw('user@host:~$ 残留 abc', 15)
  tab.sendInput = data => {
    tab.sent.push(data)
    tab.session.middleware.outputToSession$.next(Buffer.from(data))
    if (data === '\x05\x15') setTimeout(() => draw('user@host:~$ '), 40)
  }
  assert.equal((await send('pwd')).sent, true)
  assert.deepEqual(tab.sent, ['\x05\x15', ' pwd\r'])
  draw('user@host:~$ answer')
  await send('raw', { mode: 'stdin' })
  assert.deepEqual(tab.sent, ['\x05\x15', ' pwd\r', 'raw\r'])
  const typed = originalShell(t, '$ unfinished')
  await typed.send(' only type', { submit: false })
  assert.deepEqual(typed.tab.sent, [' only type'])
  const direct = originalShell(t, '$ message')
  await direct.read({ mode: 'terminal' })
  await direct.send('literal', { mode: 'terminal_input' })
  assert.deepEqual(direct.tab.sent, ['literal\r'])
})

test('an unverifiable redraw or release during cleanup never submits a new command', async t => {
  const { tab, tools, context, send } = originalShell(t, '$ stale')
  const pending = send('pwd')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(tab.sent, ['\x05\x15'])
  tools.releaseOwner(context.owner)
  await assert.rejects(pending, /not sent/)
  assert.deepEqual(tab.sent, ['\x05\x15'])
  const stuck = originalShell(t, 'PS C:\\work> garbage')
  await assert.rejects(stuck.send('date'), /clean shell prompt/)
  assert.deepEqual(stuck.tab.sent, ['\x1b'])
  assert.equal(stuck.tools.controls$.value.length, 0)
})

async function submitAfterZshRedraw (t, inputs, rows, cols) {
  const { tab, send, draw } = originalShell(t, 'me@mac ~ % ')
  for (const text of inputs) tab.session.middleware.outputToSession$.next(Buffer.from(text))
  const xterm = tab.frontend.xterm
  xterm.cols = cols
  Object.assign(xterm.buffer.active, { cursorY: rows.length - 1, cursorX: rows.at(-1).length, length: rows.length,
    getLine: row => rows[row] && { isWrapped: false, getCell: col => ({ getChars: () => rows[row][col] }),
      translateToString: (_, start = 0, end) => rows[row].slice(start, end) } })
  tab.sendInput = data => {
    tab.sent.push(data)
    if (data === '\x05\x15') draw('me@mac ~ % ')
  }
  await send('pwd')
  return tab.sent
}

test('a Zsh redraw can span physical rows without xterm wrap flags, but unrelated scrollback is ignored', async t => {
  const rows = ['me@mac ~ % left', 'over']
  assert.deepEqual(await submitAfterZshRedraw(t, ['leftover'], rows, rows[0].length), ['\x05\x15', ' pwd\r'])
  assert.deepEqual(await submitAfterZshRedraw(t, [], rows, rows[0].length), [' pwd\r'])
})

test('typeahead before a zsh redraw cannot join manual text to the next AI command', async t => {
  const rows = ['me@mac ~ % echo first', 'first', 'me@mac ~ % unfinished']
  const sent = await submitAfterZshRedraw(t, ['echo first\r', 'unfinished'], rows, 80)
  assert.deepEqual(sent, ['\x05\x15', ' pwd\r'])
})

test('tmux-enabled shell fallback retains its single-command behavior and sends no editing keys', async t => {
  const { tab, tools, context, send } = originalShell(t, '$ untouched')
  await send('pwd', {}, { ...context, preferTmux: true, terminalTaskScope: undefined })
  idleTaskPrompt(tab)
  assert.deepEqual(tab.sent, [' pwd\r'])
  assert.equal(tools.getControl(context.owner), undefined)
})

test('task routing never probes a local shell with an unfinished input line or a running builtin', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-unverified-prompt-'))
  const tab = new FakeTerminal('Target', [])
  tab.session.middleware = { outputToSession$: new Subject() }
  const app = { tabs: [tab], activeTab: tab, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app), undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  t.after(() => { tools.ngOnDestroy(); fs.rmSync(root, { force: true, recursive: true }) })
  const args = { key: 'unsafe-probe', title: 'Check', command: 'echo result' }
  const context = { workspace: root, owner: 'task-run' }
  idleTaskPrompt(tab)
  tab.session.middleware.outputToSession$.next('echo pending')
  await assert.rejects(tools.call('terminal_task_start', args, context), /prompt cannot be verified/)
  const direct = { ...context, terminalTaskScope: 'sidebar', preferTmux: false }
  const command = { tabId: tools.attachmentTabId(tab), text: 'echo unsafe', submit: true }
  await assert.rejects(tools.call('terminal_task_start', args, direct), /prompt cannot be verified/)
  await assert.rejects(tools.call('send_input', command, direct), /prompt cannot be verified/)
  assert.equal((await tools.call('terminal_task_list', {}, context)).total, 0)
  idleTaskPrompt(tab)
  tab.session.output$.next('\x1b]133;C\x07')
  await assert.rejects(tools.call('terminal_task_start', args, context), /prompt cannot be verified/)
  await assert.rejects(tools.call('send_input', command, direct), /prompt cannot be verified/)
  idleTaskPrompt(tab)
  tab.session.getChildProcesses = async () => {
    tab.session.middleware.outputToSession$.next('typed during process check')
    return []
  }
  assert.equal((await tools.call('send_input', command, direct)).blocked, true)
  assert.deepEqual(tab.sent, [])
})

test('SSH submit with no reported cwd verifies one foreground shell, even after cd, without typing a probe', {
  skip: process.platform !== 'linux' || spawnSync('tmux', ['-V']).status !== 0,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-ssh-cwd-'))
  const working = path.join(root, 'after cd')
  fs.mkdirSync(working)
  const tab = new FakeTerminal('SSH', [])
  tab.profile = { type: 'ssh', id: 'remote', options: { host: 'fixture', user: 'operator', cwd: '/stale' } }
  tab.session.getWorkingDirectory = async () => null
  tab.sshSession = { open: true }
  const app = { tabs: [tab], activeTab: tab, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app), undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  const context = { workspace: root, owner: 'ssh-sidebar' }
  const shell = require('node:child_process').spawn('/bin/sh', ['-c', 'exec sleep 60'], { cwd: working })
  t.after(() => shell.kill())
  t.after(async () => {
    tools.ngOnDestroy()
    for (const task of (await tools.call('terminal_task_list', {}, context)).tasks) {
      const socket = task.attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)?.[1]
      if (socket) spawnSync('tmux', ['-L', socket, 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: '/tmp', TMUX: '' } })
    }
    fs.rmSync(root, { force: true, recursive: true })
  })
  const [{ id: tabId }] = await tools.call('list_tabs', {})
  const submit = () => tools.call('send_input', { tabId, submit: true, text: 'pwd; echo started >> count' }, context)
  const executor = tools.terminalTasks.executor.bind(tools.terminalTasks)
  let processes = ''
  tools.terminalTasks.executor = (signal, ssh) => {
    assert.equal(ssh.profileId, 'remote')
    const run = executor(signal)
    // Model only the connection parent and PTY ownership. Use a real process
    // cwd, real host checks and a real tmux server for the rest of dispatch.
    return script => run([
      'cd "' + root + '" || exit 1',
      'cat() { case "$1" in /proc/*/comm) echo sshd-session ;; *) command cat "$@" ;; esac; }',
      'ps() { test "$1" = -u || exit 1; printf "%s\\n" "' + processes.replaceAll('$$', String(shell.pid)).replace(/.+/g, '$& $tabby_parent') + '"; }',
      script,
    ].join('\n'))
  }
  for (processes of ['', '$$ pts/1 22 33 bash', '$$ pts/1 22 22 bash\n1234 pts/2 44 44 zsh']) {
    await assert.rejects(submit(), /unique foreground shell directory/)
    await assert.rejects(tools.call('terminal_task_start', { tabId, cwd: root, key: 'wrong-host', title: 'Explicit cwd',
      command: 'echo do-not-run' }, context), /unique foreground shell directory/)
  }
  assert.equal((await tools.call('terminal_task_list', {}, context)).total, 0)
  processes = '$$ pts/1 22 22 bash\n1234 ? 44 -1 sh'
  const sent = await submit()
  assert.equal(sent.execution, 'tmux')
  const result = await tools.call('read_tab', { tabId, waitMs: 2000 }, context)
  assert.equal(result.exitCode, 0)
  assert.equal(result.server.cwd, working)
  assert.equal(fs.readFileSync(path.join(working, 'count'), 'utf8'), 'started\n')
  assert.equal(fs.existsSync(path.join(root, 'count')), false)
  assert.deepEqual(tab.sent, [])
})

test('tmux off can dispatch through a verified SSH shell with exec disabled', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-ssh-original-shell-'))
  const tab = new FakeTerminal('SSH', [])
  tab.profile = { type: 'ssh', id: 'interactive-only', options: { host: 'fixture', user: 'operator' } }
  tab.session.middleware = { outputToSession$: new Subject() }
  let execCalls = 0
  tab.sshSession = { open: true, ssh: { openSessionChannel: async () => { execCalls++; throw new Error('exec disabled') } } }
  tab.session.getWorkingDirectory = async () => '/remote'
  const app = { tabs: [tab], activeTab: tab, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app), undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  t.after(() => { tools.ngOnDestroy(); fs.rmSync(root, { force: true, recursive: true }) })
  const [{ id: tabId }] = await tools.call('list_tabs', {})
  const context = { workspace: root, owner: 'operator', terminalTaskScope: 'run', preferTmux: false }
  idleTaskPrompt(tab)
  const routed = await tools.call('send_input', { tabId, text: 'echo workflow', submit: true }, context)
  assert.equal(routed.execution, 'shell')
  idleTaskPrompt(tab)
  assert.ok(tools.getControl(context.owner))
  const start = await tools.call('terminal_task_start', { tabId, key: 'direct', title: 'Direct', command: 'echo direct', cwd: '/remote' }, context)
  assert.equal(start.execution, 'shell')
  idleTaskPrompt(tab)
  const next = await tools.call('send_input', { tabId, text: 'echo next', submit: true }, context)
  assert.equal(next.execution, 'shell')
  tools.releaseOwner(context.owner)
  assert.deepEqual(tab.sent, [' echo workflow\r', ' echo direct\r', ' echo next\r'])
  assert.equal(execCalls, 0)
})

test('task dispatch falls back to the selected shell once when tmux is absent or disabled', { skip: process.platform === 'win32' }, async t => {
  t.mock.method(taskRoute, 'localTmuxPaths', () => [])
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-task-route-'))
  const limited = path.join(root, 'bin')
  fs.mkdirSync(limited)
  for (const command of ['uname', 'cat', 'id', 'tr', 'ps', 'awk', process.platform === 'darwin' ? 'shasum' : 'sha256sum']) {
    const executable = execFileSync('/bin/sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).trim()
    fs.symlinkSync(executable, path.join(limited, command))
  }
  const tab = new FakeTerminal('Target', [])
  tab.session.middleware = { outputToSession$: new Subject() }
  tab.session.getWorkingDirectory = async () => root
  let noTmux = true
  tab.sendInput = value => {
    if (value.startsWith(' /bin/sh /tmp/tabby-route-')) {
      execFileSync('/bin/sh', ['-c', value.trim()], { cwd: root, env: noTmux ? { ...process.env, PATH: limited, TMUX: '' } : { ...process.env, TMUX: '' } })
      idleTaskPrompt(tab)
    } else tab.sent.push(value)
  }
  const app = { tabs: [tab], activeTab: tab, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const output = new CodexTerminalOutputService(app)
  const tools = new TabbyTabToolsService(app, output, undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  t.after(() => { tools.ngOnDestroy(); fs.rmSync(root, { force: true, recursive: true }) })
  const workspace = root
  const context = { workspace, owner: 'task-run', preferTmux: true }
  const args = { key: 'fallback', title: 'Fallback', command: 'echo hello' }
  idleTaskPrompt(tab)
  const result = await tools.call('terminal_task_start', args, context)
  assert.equal(result.execution, 'shell')
  assert.match(result.reason, /unavailable/)
  tools.releaseOwner(context.owner)
  idleTaskPrompt(tab)
  assert.equal((await tools.call('terminal_task_start', args, context)).state, 'already_recorded')
  assert.deepEqual(tab.sent, [' echo hello\r'])
  noTmux = false
  const disabled = await tools.call('terminal_task_start', { ...args, key: 'disabled' }, { ...context, preferTmux: false })
  assert.equal(disabled.execution, 'shell')
  assert.deepEqual(tab.sent, [' echo hello\r', ' echo hello\r'])
  tools.releaseOwner(context.owner)
  const tabId = tools.attachmentTabId(tab)
  const submit = () => tools.call('send_input', { tabId, text: 'echo sidebar', submit: true }, context)
  noTmux = true
  idleTaskPrompt(tab)
  assert.equal((await submit()).execution, 'shell')
  tools.releaseOwner(context.owner)
  noTmux = false
  idleTaskPrompt(tab)
  // Probe failure after a successful fallback cannot authorize another raw command.
  tools.terminalTasks.probeShell = async () => { throw new Error('cannot verify target') }
  await assert.rejects(submit(), /cannot verify target/)
  assert.deepEqual(tab.sent, [' echo hello\r', ' echo hello\r', ' echo sidebar\r'])
})

test('foreground tmux view follows the current command without stealing input or resurrecting stale replies', async t => {
  const app = { activeTab: null, selectTab (tab) { this.activeTab = tab } }
  const tabs = [], reads = []
  let refreshes = 0
  const views = new TerminalTaskViews(app, screen => {
    const tab = { screen, destroyed$: new Subject() }
    tabs.push(tab)
    return tab
  }, (workspace, id, signal) => new Promise(resolve => reads.push({ resolve, signal })), () => refreshes++)
  t.after(() => views.destroy())
  const launch = { workspace: '/project', id: 'manual/test', title: 'Build', command: 'echo token=do-not-display' }
  const running = { state: 'running', output: 'step 1', ssh: { host: 'example.test' }, cwd: '/srv' }
  const advance = () => new Promise(resolve => setImmediate(resolve))
  views.show(launch)
  const [tab] = tabs
  assert.equal(app.activeTab, tab)
  assert.deepEqual([...views.runningTabs()], [tab])
  assert.doesNotMatch(tab.screen.value.command, /do-not-display/)
  views.show({ ...launch, command: 'run next' })
  assert.equal(reads[0].signal.aborted, true)
  assert.equal(tabs.length, 1)
  reads[1].resolve(running)
  reads[0].resolve({ state: 'exited', output: 'stale', exitCode: 1 })
  await advance()
  assert.equal(tab.screen.value.host, 'example.test')
  assert.equal(tab.screen.value.output, 'step 1')
  assert.equal(tab.screen.value.running, true)
  views.hideCommands()
  views.show({ ...launch, command: undefined })
  assert.equal(tab.screen.value.history.at(-1).output, 'step 1')
  assert.ok(tab.screen.value.history.every(entry => !entry.command))
  reads[2].resolve({ ...running, managedShell: true, commandOwner: launch.id, pending: 'marker', commandExit: 0, output: 'done' })
  await advance()
  assert.equal(tab.screen.value.output, 'done')
  assert.equal(tab.screen.value.exitCode, 0)
  assert.deepEqual([...views.runningTabs()], [])
  views.show(launch)
  tab.destroyed$.next()
  assert.equal(reads[3].signal.aborted, true)
  assert.deepEqual([...views.runningTabs()], [])
  assert.ok(refreshes > 0)
})

test('releasing a routed shell drops only its source badge even if its receipt never arrives', async t => {
  const tab = new FakeTerminal('Local', [])
  const app = { tabs: [tab], activeTab: tab, tabsChanged$: new Subject(), activeTabChange$: new Subject(),
    openNewTabRaw: () => assert.fail('must stay inline') }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  const reads = []
  tools.terminalTasks = {
    call: (_, { id }, { signal }) => new Promise(resolve => reads.push({ id, signal, resolve })),
    releaseOwner () {}, destroy () {},
  }
  t.after(() => tools.ngOnDestroy())
  const context = { workspace: '/repo', owner: 'turn', terminalTaskScope: 'scope' }
  const tabId = tools.attachmentTabId(tab)
  const id = 'manual/route-test'
  tools.routedTasks.set(tab, { id, session: tab.session, fingerprint: tools.routeFingerprint(tab, context) })
  const show = () => tools.foregroundTask(context.workspace, { id, title: 'Shell', routeOwner: context.owner }, 'cmd', tab)
  const badges = () => [...tools.taskViews.runningTabs()]
  show()
  tools.releaseOwner('another-turn')
  assert.deepEqual(badges(), [tab])
  assert.equal((await tools.call('release_tab', { tabId }, context)).released, true)
  assert.deepEqual(badges(), [])
  assert.equal(reads[0].signal.aborted, false, 'keep monitoring a potentially live command')
  reads[0].resolve({ state: 'running', managedShell: true, commandOwner: id, pending: 'lost', output: 'sh-3.2$' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(badges(), [])
  show()
  assert.deepEqual(badges(), [tab])
  tools.foregroundTask(context.workspace, { id: 'manual/build', title: 'Build' }, 'build', tab)
  assert.deepEqual(badges(), [tab, tab])
  tools.releaseOwner(context.owner)
  assert.deepEqual(badges(), [tab], 'an independent running task retains its badge')
  reads.at(-1).resolve({ state: 'exited', output: 'ok', exitCode: 0 })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(badges(), [])
  assert.deepEqual(tab.sent, [])
})

test('existing tmux panes get focus and keep their badge until the command finishes', async t => {
  const app = { activeTab: null, selectTab (tab) { this.activeTab = tab } }
  const pane = new FakeTerminal('Remote', [])
  pane.destroyed$ = new Subject()
  const other = new FakeTerminal('Other', [])
  const split = new FakeSplit([other, pane])
  let finish
  const views = new TerminalTaskViews(app, () => assert.fail('must reuse pane'), () => new Promise(resolve => { finish = resolve }), () => {})
  t.after(() => views.destroy())
  const id = 'manual/test'
  views.show({ workspace: '/project', id, title: 'Build', existingPane: pane })
  assert.equal(app.activeTab, split)
  assert.equal(split.getFocusedTab(), pane)
  assert.deepEqual([...views.runningTabs()], [pane])
  finish({ state: 'running', managedShell: true, commandOwner: id, pending: 'marker', commandExit: 0, output: 'ok' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([...views.runningTabs()], [])
})

test('a real tmux task stays interactive after closing and recovering its foreground view', {
  skip: process.platform === 'win32' || spawnSync('tmux', ['-V']).status !== 0,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-foreground-'))
  const task = { workspace: root, owner: 'sidebar-thread' }
  const app = { tabs: [], tabsChanged$: new Subject(), activeTabChange$: new Subject(),
    openNewTabRaw ({ inputs }) {
      const tab = { taskScreen: inputs.taskScreen, destroyed$: new Subject() }
      this.tabs.push(tab)
      return tab
    },
    selectTab (tab) { this.activeTab = tab },
  }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app), undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  tools.taskViews.open = taskScreen => app.openNewTabRaw({ inputs: { taskScreen } })
  const call = (tool, args) => tools.call('terminal_task_' + tool, args, task)
  const waitFor = async condition => {
    const deadline = Date.now() + 5000
    while (!condition() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 30))
    assert.ok(condition())
  }
  t.after(async () => {
    tools.ngOnDestroy()
    for (const entry of (await call('list', {})).tasks) {
      const socket = entry.attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)?.[1]
      if (socket) spawnSync('tmux', ['-L', socket, 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: '/tmp', TMUX: '' } })
    }
    fs.rmSync(root, { force: true, recursive: true })
  })
  const { id } = await call('start', { key: 'foreground', title: 'Verify', command: 'echo READY; read value; echo "RESULT $value"' })
  const first = app.activeTab
  assert.ok(first.taskScreen)
  assert.deepEqual(await tools.call('list_tabs', {}, task), [])
  await waitFor(() => first.taskScreen.value.output.includes('READY'))
  const before = await call('read', { id })
  assert.equal(before.attachedClients, 0)
  first.destroyed$.next()
  app.tabs.length = 0
  assert.deepEqual(await tools.recoverTerminalTasks(root, new AbortController().signal, true), [id])
  const restored = app.activeTab
  assert.notEqual(restored, first)
  assert.deepEqual([...tools.taskViews.runningTabs()], [restored])
  await call('input', { id, observation: before.observation, text: 'once', submit: true })
  await waitFor(() => !restored.taskScreen.value.running)
  assert.equal(restored.taskScreen.value.exitCode, 0)
  assert.match(restored.taskScreen.value.output, /RESULT once$/)
  assert.deepEqual([...tools.taskViews.runningTabs()], [])
  assert.equal((await call('read', { id })).pid, before.pid)
})

test('sidebar prefers tmux without OSC 133 and recovers the original pending command across Tabby restarts', {
  skip: process.platform === 'win32' || spawnSync('tmux', ['-V']).status !== 0,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-sidebar-tmux-'))
  const context = { workspace: root, owner: 'sidebar-thread' }
  const boot = async (restarted = false) => {
    const tab = new FakeTerminal('Local shell', [])
    tab.profile.id = 'local:default'
    tab.session.getWorkingDirectory = async () => root
    const tabs = restarted ? [new FakeTab('Settings'), tab] : [tab]
    const app = { tabs, activeTab: tab, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
    const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app), undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
    const tabId = (await tools.call('list_tabs', {}, context)).at(-1).id
    return { tools, tabId, tab, send: (text, mode = 'command') => tools.call('send_input', { tabId, text, mode, submit: true }, context),
      read: (waitMs = 0) => tools.call('read_tab', { tabId, waitMs }, context),
      recover: () => tools.recoverTerminalTasks(root, new AbortController().signal) }
  }
  let app = await boot()
  t.after(async () => {
    const { tasks } = await app.tools.call('terminal_task_list', {}, context)
    for (const task of tasks) {
      const socket = task.attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)?.[1]
      if (socket) spawnSync('tmux', ['-L', socket, 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: '/tmp', TMUX: '' } })
    }
    app.tools.ngOnDestroy()
    fs.rmSync(root, { force: true, recursive: true })
  })
  const first = await app.send('echo started >> starts; echo WAITING-$$; read answer; echo RESUMED-$answer-$$')
  assert.equal(first.execution, 'tmux')
  assert.deepEqual(app.tab.sent, [])
  const { taskId: id, tabId } = first
  const before = await app.tools.call('terminal_task_read', { id }, context)
  assert.match(before.hostFingerprint, /^[a-f0-9]{64}$/)
  assert.match(before.accountFingerprint, /^[a-f0-9]{64}$/)
  app.tools.ngOnDestroy()
  app = await boot(true)
  assert.notEqual(app.tabId, tabId)
  assert.deepEqual(await app.recover(), [id])
  await assert.rejects(app.send('echo replay >> starts'), /Read a fresh read_tab/)
  await assert.rejects(app.send('early', 'stdin'), /Read a fresh read_tab/)
  const current = await app.read(100)
  assert.equal(current.taskId, id)
  assert.equal(current.commandState, 'running')
  assert.ok(current.text.includes('WAITING-' + before.pid))
  assert.doesNotMatch(current.text, /TABBY_TASK_BEGIN|TABBY_TASK_EXIT/)
  const other = await app.tools.call('read_tab', { tabId: app.tabId }, { ...context, workspace: path.dirname(root) })
  assert.equal(other.taskId, undefined)
  assert.doesNotMatch(other.text, /WAITING/)
  await app.send('once', 'stdin')
  const after = await app.read(2000)
  assert.equal(after.exitCode, 0)
  assert.ok(after.text.includes('RESUMED-once-' + before.pid))
  assert.equal(fs.readFileSync(path.join(root, 'starts'), 'utf8'), 'started\n')
  assert.deepEqual(await app.recover(), [])
  assert.deepEqual(app.tab.sent, [])
  const prior = await app.tools.call('terminal_task_read', { id }, context)
  assert.equal(prior.archived, true)
  assert.equal(prior.exitCode, 0)
  const next = await app.send('echo next >> starts; echo next')
  assert.notEqual(next.taskId, id)
  assert.equal((await app.read(2000)).exitCode, 0)
  app.tools.ngOnDestroy()
  app = await boot(true)
  assert.deepEqual(await app.recover(), [])
  await assert.rejects(app.send('echo replay >> starts'), /Read a fresh read_tab/)
  const recovered = await app.read()
  assert.equal(recovered.text, 'next')
  assert.equal(recovered.taskId, next.taskId)
  assert.equal((await app.tools.call('terminal_task_read', { id }, context)).output, prior.output)
  assert.equal(fs.readFileSync(path.join(root, 'starts'), 'utf8'), 'started\nnext\n')
})

test('workflow and scheduled command scope uses the saved tmux route for reads and subsequent steps', {
  skip: process.platform === 'win32' || spawnSync('tmux', ['-V']).status !== 0,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-scoped-tmux-'))
  fs.mkdirSync(path.join(root, 'target'))
  const tab = new FakeTerminal('Target', [])
  tab.session.middleware = { outputToSession$: new Subject() }
  tab.session.getWorkingDirectory = async () => root
  tab.sendInput = value => {
    assert.match(value, /^ \/bin\/sh \/tmp\/tabby-route-/)
    execFileSync('/bin/sh', ['-c', value.trim()], { cwd: root, env: { ...process.env, TMUX: '', TMUX_PANE: '' } })
    idleTaskPrompt(tab)
  }
  const app = { tabs: [tab], activeTab: tab, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app), undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  const context = { workspace: root, owner: 'workflow', terminalTaskScope: 'workflow-execution', preferTmux: true }
  t.after(async () => {
    const saved = await tools.call('terminal_task_list', {}, context)
    for (const task of saved.tasks) {
      const socket = task.attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)?.[1]
      if (socket) spawnSync('tmux', ['-L', socket, 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: '/tmp', TMUX: '' } })
    }
    tools.ngOnDestroy()
    fs.rmSync(root, { force: true, recursive: true })
  })
  const [{ id: tabId }] = await tools.call('list_tabs', {})
  idleTaskPrompt(tab)
  const first = await tools.call('send_input', { tabId, text: 'cd target; echo first', submit: true }, context)
  assert.equal(first.execution, 'tmux')
  const read = () => tools.call('read_tab', { tabId, waitMs: 2000 }, context)
  const observed = await read()
  assert.equal(observed.commandState, 'prompt')
  assert.equal(fs.realpathSync(observed.server.cwd), fs.realpathSync(path.join(root, 'target')))
  await assert.rejects(tools.call('read_tab', { tabId, mode: 'delta' }, context), /Read a snapshot/)
  const next = await tools.call('send_input', { tabId, text: 'pwd; echo second', submit: true, verificationFor: 0 }, { ...context, preferTmux: false })
  assert.equal(next.taskId, first.taskId)
  assert.match((await read()).text, /second/)
  const live = await tools.call('terminal_task_read', { id: first.taskId }, context)
  assert.equal(live.state, 'running')
  tools.releaseOwner('unrelated')
  assert.equal((await tools.call('terminal_task_read', { id: first.taskId }, context)).state, 'running')
  tools.releaseOwner(context.owner)
  const third = await tools.call('send_input', { tabId, text: 'echo third', submit: true }, context)
  assert.notEqual(third.taskId, first.taskId)
  assert.equal((await read()).text, 'third')
  const old = await tools.call('terminal_task_read', { id: first.taskId }, context)
  assert.equal(old.archived, true)
  assert.match(old.output, /second/)
  const socket = live.attachCommand.match(/-L (tabby-task-[a-f0-9]+)/)[1]
  assert.notEqual(spawnSync('tmux', ['-L', socket, 'list-sessions'], { env: { ...process.env, TMUX_TMPDIR: '/tmp', TMUX: '' } }).status, 0)
  tab.session = { ...tab.session }
  await assert.rejects(tools.call('send_input', { tabId, text: 'echo unexpected', submit: true }, context), /terminal changed/i)
})

test('sidebar tools expose only the bound pane or output captured while the current task used a pane', async t => {
  const bound = new FakeTerminal('Bound', ['bound screen'])
  const privatePane = new FakeTerminal('Personal', ['PRIVATE_SCROLLBACK'])
  const split = new FakeSplit([bound, privatePane])
  const app = { tabs: [split], activeTab: split, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const output = new CodexTerminalOutputService(app)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-output-scope-'))
  const tools = new TabbyTabToolsService(app, output, undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  t.after(async () => {
    tools.ngOnDestroy()
    await tools.logs.flush()
    fs.rmSync(root, { recursive: true, force: true })
  })
  const context = { owner: 'first', logScope: 'space:first', terminalContext: () => bound }
  const other = { owner: 'second', logScope: 'space:second', terminalContext: () => undefined }
  const [a, b] = await tools.call('list_tabs', {}, context)
  assert.deepEqual([a.outputScope, b.outputScope], ['bound', 'metadata'])
  assert.equal((await tools.call('read_tab', { tabId: a.id }, context)).text, 'bound screen')
  split.focus(privatePane)
  app.activeTabChange$.next()
  privatePane.session.output$.next('PRIVATE_BEFORE\n')
  const read = (args = {}, caller = context) => tools.call('read_tab', { tabId: b.id, ...args }, caller)
  const unbound = await read({ waitMs: 30000 })
  assert.equal(unbound.outputScope, 'metadata')
  assert.equal(unbound.text, '')
  assert.equal(unbound.waitedMs, 0)
  assert.equal(unbound.nextCursor, undefined)
  await assert.rejects(read({ mode: 'delta' }), /Terminal output is unavailable/)
  assert.equal((await tools.call('list_logs', {}, context)).length, 1, 'only the bound pane was logged')

  privatePane.frontend.xterm.buffer.active.type = 'alternate'
  await tools.call('send_input', { tabId: b.id, text: 'echo task', submit: true }, context)
  privatePane.session.output$.next('\x1b]133;C\x07TASK_RESULT\n')
  assert.equal((await read({ waitMs: 0 })).text, 'TASK_RESULT\n')
  assert.equal((await read({}, other)).text, '')
  const firstPage = await read({ mode: 'delta', maxChars: 8 })
  assert.equal(firstPage.text, '_RESULT\n')
  privatePane.frontend.xterm.buffer.active.type = 'normal'
  privatePane.session.output$.next('TASK_TAIL\n\x1b]133;D;0\x07\x1b]133;A\x07')
  assert.equal(tools.getControl(context.owner), undefined)
  privatePane.session.output$.next('PRIVATE_AFTER\n')
  assert.equal((await read()).text, 'TASK_RESULT\nTASK_TAIL\n')
  const finalPage = await read({ mode: 'delta', cursor: firstPage.nextCursor, waitMs: 30000 })
  assert.equal(finalPage.text, 'TASK_TAIL\n')
  assert.equal(finalPage.hasMore, false)
  const taskLog = (await tools.call('list_logs', {}, context)).find(log => log.status === 'sealed')
  assert.ok(taskLog)
  const saved = await tools.call('read_log', { logId: taskLog.logId }, context)
  assert.equal(saved.text, 'TASK_RESULT\nTASK_TAIL\n')

  tools.releaseOwner(context.owner)
  assert.equal((await read()).outputScope, 'metadata')
  await assert.rejects(read({ mode: 'delta', cursor: finalPage.nextCursor }), /Terminal output is unavailable/)
})

test('a sidebar read rechecks the binding after awaiting terminal metadata', async t => {
  const tab = new FakeTerminal('Personal', ['PRIVATE_SCREEN'])
  const app = { tabs: [tab], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  t.after(() => tools.ngOnDestroy())
  let source = tab
  let resume
  tab.session.getChildProcesses = () => new Promise(resolve => { resume = resolve })
  const context = { owner: 'task', terminalContext: () => source }
  const pending = tools.call('read_tab', { tabId: tools.attachmentTabId(tab) }, context)
  source = undefined
  resume([])
  await assert.rejects(pending, /access changed/)
})

test('sidebar window tools exclude terminal text and cannot activate the terminal binding control', async t => {
  const app = { tabs: [], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, {})
  t.after(() => tools.ngOnDestroy())
  const previous = global.document
  t.after(() => { global.document = previous })
  const settings = { tagName: 'BUTTON', textContent: 'Settings', closest: () => null, getAttribute: () => null }
  const toolbar = { ...settings, textContent: 'AI Tools', isConnected: true,
    querySelector: selector => selector === '.tabby-ai-tools-toolbar-icon' ? {} : null,
    click: () => assert.fail('sidebar tools must not bind a terminal through the toolbar') }
  const body = { innerText: 'Settings\nPRIVATE_TERMINAL_TEXT', querySelectorAll: () => [settings, toolbar] }
  global.document = { body, querySelectorAll: () => [] }
  const context = { owner: 'task', terminalContext: () => undefined }
  const result = await tools.call('read_window', {}, context)
  assert.equal(result.text, '')
  assert.deepEqual(result.controls.map(control => control.label), ['Settings'])
  const unrestricted = await tools.call('read_window', {})
  const controlId = unrestricted.controls.find(control => control.label === 'AI Tools').id
  await assert.rejects(tools.call('interact_window', { controlId, action: 'click' }, context), /unavailable to sidebar/)
})

test('tab headers show one robot until the last input lock in the tab is released', async t => {
  const first = new FakeTerminal('First pane', [])
  const second = new FakeTerminal('Second pane', [])
  const group = new FakeSplit([first, second])
  const other = new FakeTerminal(group.title, [])
  const app = { tabs: [group, other], activeTab: other, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const makeHeader = () => {
    const name = {}
    const children = [name]
    return { children, name, ownerDocument: document, querySelector: () => name, insertBefore (badge, child) {
      assert.equal(child, name)
      children.unshift(badge)
      badge.parentElement = this
      badge.nextElementSibling = name
      badge.remove = () => { children.splice(children.indexOf(badge), 1) }
    } }
  }
  const css = require.resolve('../src/terminal-tab-lock-badges.css')
  const previousStyle = require.cache[css]
  require.cache[css] = { exports: fs.readFileSync(css, 'utf8'), loaded: true }
  const previous = global.document
  global.document = {
    head: { appendChild () {} },
    querySelector: selector => selector === 'app-root .tab-bar > .tabs' ? strip : null,
    createElement: () => ({ remove () {} }),
    createElementNS: () => ({
      attributes: {}, append () {},
      setAttribute (key, value) { this.attributes[key] = value },
    }),
  }
  const groupHeader = makeHeader(), otherHeader = makeHeader()
  const strip = { querySelector: () => null, querySelectorAll: () => [groupHeader, otherHeader] }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  t.after(() => {
    tools.ngOnDestroy()
    global.document = previous
    if (previousStyle) require.cache[css] = previousStyle
    else delete require.cache[css]
  })
  const [a, b, c] = await tools.call('list_tabs', {})
  const context = { owner: 'test' }
  const lock = tabId => tools.call('send_input', { tabId, text: 'echo test', submit: true }, context)

  await lock(a.id)
  const [robot] = groupHeader.children
  assert.equal(robot.attributes.class, 'tabby-ai-terminal-lock-badge')
  assert.equal(robot.attributes.role, 'img')
  assert.deepEqual(otherHeader.children, [otherHeader.name])
  await lock(b.id)
  assert.deepEqual(groupHeader.children, [robot, groupHeader.name])

  await tools.call('release_tab', { tabId: a.id }, context)
  assert.deepEqual(groupHeader.children, [robot, groupHeader.name])
  second.session.output$.next('\x1b]133;C\x07\x1b]133;D;0\x07\x1b]133;A\x07')
  await Promise.resolve()
  assert.deepEqual(groupHeader.children, [groupHeader.name])

  await lock(c.id)
  assert.equal(otherHeader.children[0].attributes.class, 'tabby-ai-terminal-lock-badge')
  app.tabs = [group]
  app.tabsChanged$.next()
  await Promise.resolve()
  assert.deepEqual(otherHeader.children, [otherHeader.name])
})

test('submitted commands show only in their target pane and the toggle clears the notice without changing execution', async t => {
  const elements = []
  const document = {
    getElementById: id => elements.find(element => element.id === id),
    createElement (tag) {
      const element = {
        tag, ownerDocument: document, children: [], textContent: '',
        setAttribute () {},
        appendChild (child) { child.parent = this; this.children.push(child) },
        append (...children) { children.forEach(child => this.appendChild(child)) },
        remove () { this.parent.children = this.parent.children.filter(child => child !== this) },
      }
      elements.push(element)
      return element
    },
  }
  document.head = document.createElement('head')
  const stylesheet = document.createElement('style')
  stylesheet.id = 'tabby-ai-terminal-command-style'
  document.head.appendChild(stylesheet)
  const first = new FakeTerminal('Active pane', []), second = new FakeTerminal('Target pane', [])
  const panes = [first, second].map(terminal => {
    const content = document.createElement('div')
    terminal.hostView.rootNodes = [{ querySelector: () => content }]
    return content
  })
  const split = new FakeSplit([first, second])
  const app = { tabs: [split], activeTab: split, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const config = { store: { codexAgent: {} }, changed$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app), undefined, undefined, undefined, config)
  t.after(() => tools.ngOnDestroy())
  const [, target] = await tools.call('list_tabs', {})
  const run = async (text, submit = true) => tools.call('send_input', { tabId: target.id, text, submit }, { owner: 'review' })

  assert.equal((await run('echo draft', false)).sent, true)
  assert.deepEqual(panes[1].children, [])
  const command = 'DEMO_TOKEN=example-value printf "<demo>"'
  assert.equal((await run(command)).sent, true)
  assert.equal(second.sent.at(-1), ' ' + command + '\r')
  assert.equal(first.sent.length, 0)
  assert.equal(split.getFocusedTab(), first)
  assert.equal(panes[0].children.length, 0)
  const notice = panes[1].children[0]
  assert.equal(notice.className, 'tabby-ai-terminal-command')
  assert.match(notice.children[1].textContent, /^ DEMO_TOKEN=/)
  assert.match(notice.children[1].textContent, /printf "<demo>"/)
  assert.doesNotMatch(notice.children[1].textContent, /example-value/)
  tools.releaseOwner('review')
  assert.deepEqual(panes[1].children, [notice], 'fast commands stay visible briefly after release')

  config.store.codexAgent.showTerminalCommands = false
  config.changed$.next()
  assert.equal(panes[1].children.length, 0)
  assert.equal((await run('echo hidden')).sent, true)
  assert.equal(second.sent.at(-1), ' echo hidden\r')
  assert.equal(panes[1].children.length, 0)
  assert.equal(tools.controls$.value[0].tabId, target.id)
  tools.releaseOwner('review')

  config.store.codexAgent.showTerminalCommands = true
  config.changed$.next()
  assert.equal((await run('echo visible')).sent, true)
  assert.equal(panes[1].children.length, 1)
  second.session = { ...second.session, output$: new Subject() }
  second.sessionChanged$.next(second.session)
  assert.equal(panes[1].children.length, 0, 'no notice survives replacement of its terminal session')
})

function snapshotLatencyFixture (t) {
  const terminal = new FakeTerminal('Observe', ['ready'])
  let text = '', unmask
  const app = { tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const output = new CodexTerminalOutputService(app)
  const tools = new TabbyTabToolsService(app, output)
  const controller = new AbortController(), context = { owner: 'observer', signal: controller.signal }
  t.after(() => { controller.abort(); tools.ngOnDestroy() })
  return { terminal, output, tools, context, controller,
    suppress (value) { if (value) unmask = output.suppress(terminal); else unmask?.() },
    emit (value) {
      text += value
      terminal.frontend.xterm.buffer.active.getLine = () => ({ translateToString: () => text })
      terminal.session.output$.next(value)
    },
  }
}

test('SSH send_input uses the actual pane only after a current OSC prompt and no subsequent input', async t => {
  const terminal = new FakeTerminal('SSH', ['prompt'])
  terminal.profile.type = 'ssh'
  terminal.sshSession = { open: true }
  const input = new Subject()
  terminal.session.middleware = { outputToSession$: input }
  const app = { tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  t.after(() => tools.ngOnDestroy())
  const run = () => tools.callTerminal('send_input', { text: 'pwd', submit: true }, terminal, { owner: 'mcp:fixture', allowTakeover: false })
  const prompt = () => terminal.session.output$.next('\x1b]133;C\x07\x1b]133;D;0\x07\x1b]133;A\x07remote> \x1b]133;B\x07')
  assert.equal((await run()).blocked, true)
  terminal.session.output$.next('\x1b]133;C\x07')
  input.next(Buffer.from('typeahead'))
  terminal.session.output$.next('\x1b]133;D;0\x07\x1b]133;A\x07remote> \x1b]133;B\x07')
  assert.equal((await run()).blocked, true)
  prompt()
  input.next(Buffer.from('partial input'))
  assert.equal((await run()).blocked, true)
  prompt()
  assert.equal((await run()).sent, true)
  assert.deepEqual(terminal.sent, [' pwd\r'])
})

test('external Tabby management uses native APIs and omits renderer IDs and profile options', async t => {
  const terminal = new FakeTerminal('before', ['ready'])
  terminal.setTitle = title => { terminal.title = title }
  terminal.canClose = async () => true
  const app = { tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject(),
    emitTabsChanged () { this.tabsChanged$.next() },
    selectTab (tab) { this.activeTab = tab },
    duplicateTab: async () => new FakeTerminal('duplicate', []),
    closeTab: async () => { app.tabs = [] },
  }
  const capabilities = { call: async (name, _args, _tab, check) => {
    if (name === 'list_profiles') return [{ id: 'ssh-one', name: 'SSH', type: 'ssh', options: { secret: 'hidden' } }]
    check(); return { opened: true, title: 'new', tabId: 'renderer-secret' }
  } }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app), capabilities)
  t.after(() => tools.ngOnDestroy())
  const context = { owner: 'mcp:fixture', signal: new AbortController().signal, beforeInput () {}, onInput () {} }
  const run = (action, extra) => tools.callMcpOperation('manage_tab', { action, ...extra }, terminal, context)
  assert.deepEqual(await run('list_profiles'), { profiles: [{ id: 'ssh-one', name: 'SSH', type: 'ssh' }] })
  assert.deepEqual(await run('open_profile', { profileId: 'ssh-one' }), { opened: true })
  assert.deepEqual(await run('rename', { title: 'after' }), { title: 'after' })
  assert.deepEqual(await run('select'), { selected: true })
  assert.equal(app.activeTab, terminal)
  assert.deepEqual(await run('duplicate'), { opened: true })
  terminal.profile.type = 'ssh'; terminal.session.open = false; terminal.reconnectOffered = true
  terminal.reconnect = async () => { terminal.session = { open: true } }
  assert.deepEqual(await run('reconnect'), { reconnectRequested: true, connected: true })
  assert.deepEqual(await run('close'), { closed: true })
})

test('exit observation associates split shell events with this single submission', async t => {
  const { terminal, tools } = snapshotLatencyFixture(t)
  const send = terminal.sendInput.bind(terminal)
  terminal.sendInput = value => {
    send(value)
    terminal.session.output$.next('\x1b]133;D;99\x07\x1b]133;A\x07')
    terminal.session.output$.next('\x1b]133;C\x07\x1b]133;')
    terminal.session.output$.next('D;1\x1b\\\x1b]133;A\x07')
  }
  const result = await tools.callTerminal('send_input', { text: 'false', submit: true, waitForExitMs: 5000 }, terminal, { owner: 'mcp:fixture' })
  assert.equal(result.exitCode, 1)
  assert.equal(result.userInputLocked, false)
  assert.deepEqual(terminal.sent, [' false\r'])
})

test('waiting for a missing exit code returns null and leaves the command owned', async t => {
  const { terminal, tools } = snapshotLatencyFixture(t)
  const result = await tools.callTerminal('send_input', { text: 'sleep 1', submit: true, waitForExitMs: 10 }, terminal, { owner: 'mcp:fixture' })
  assert.equal(result.exitCode, null)
  assert.equal(result.userInputLocked, true)
  assert.deepEqual(terminal.sent, [' sleep 1\r'])
  tools.releaseOwner('mcp:fixture')
  terminal.sendInput('user')
  assert.deepEqual(terminal.sent, [' sleep 1\r', 'user'])
})

test('release settles a pending exit observation without sending more terminal input', async t => {
  const { terminal, tools } = snapshotLatencyFixture(t)
  let submitted
  const sent = new Promise(resolve => { submitted = resolve })
  const send = terminal.sendInput.bind(terminal)
  terminal.sendInput = value => { send(value); submitted() }
  const pending = tools.callTerminal('send_input', { text: 'sleep 10', submit: true, waitForExitMs: 5000 }, terminal, { owner: 'mcp:fixture' })
  await sent
  tools.releaseOwner('mcp:fixture')
  assert.equal((await pending).exitCode, null)
  assert.deepEqual(terminal.sent, [' sleep 10\r'])
})

test('POSIX exit observation runs the actual wrapper in sh and preserves quoting and exit status', { skip: process.platform === 'win32' }, async t => {
  const { terminal, tools } = snapshotLatencyFixture(t)
  const send = terminal.sendInput.bind(terminal)
  const outputs = []
  terminal.sendInput = value => {
    send(value)
    assert.match(value, /^ eval '/)
    const output = execFileSync('/bin/sh', ['-c', value.slice(0, -1)], { encoding: 'utf8' })
    outputs.push(output)
    terminal.session.output$.next(output)
  }
  for (const [text, exitCode] of [["printf '%s' \"a'b\"", 0], ['false', 1]]) {
    const result = await tools.callTerminal('send_input', { text, submit: true, waitForExitMs: 5000, exitCodeShell: 'posix' }, terminal, { owner: 'mcp:fixture' })
    assert.equal(result.exitCode, exitCode)
    tools.releaseOwner('mcp:fixture')
  }
  assert.match(outputs[0], /^a'b\x1b\]1337;TabbyAIExit=/)
  assert.equal(terminal.sent.length, 2)
})

for (const beforeRead of [false, true]) test(`snapshot wakes on unread output without shell integration (already arrived: ${beforeRead})`, { timeout: 3000 }, async t => {
  const f = snapshotLatencyFixture(t)
  const tabId = (await f.tools.call('list_tabs', {}))[0].id
  await f.tools.call('send_input', { tabId, text: 'pwd', submit: true }, f.context)
  if (beforeRead) f.emit('/workspace')
  const pending = f.tools.call('read_tab', { tabId, waitMs: 10000 }, f.context)
  if (!beforeRead) setTimeout(() => f.emit('/workspace'), 20)
  const view = await pending
  assert.equal(view.text, '/workspace')
  assert.equal(view.wakeReason, 'output')
  assert.ok(view.waitedMs < 1000)
  assert.equal(view.commandState, 'unknown')
  assert.equal(view.controlledByAI, true, 'output is not completion and must not release ownership')
  const quiet = await f.tools.call('read_tab', { tabId, waitMs: 100 }, f.context)
  assert.equal(quiet.wakeReason, 'timeout', 'already observed output cannot repeatedly wake a read')
  assert.ok(quiet.waitedMs >= 80)
  assert.equal(f.output.updates$.observers.length, 0)
  assert.deepEqual(f.terminal.sent, [' pwd\r'], 'observing never replays input')
})

test('multiline output returns promptly while retaining the batch lock after intermediate prompts', { timeout: 3000 }, async t => {
  const f = snapshotLatencyFixture(t)
  const tabId = (await f.tools.call('list_tabs', {}))[0].id
  await f.tools.call('send_input', { tabId, text: 'echo first\nsleep 3600', submit: true }, f.context)
  const pending = f.tools.call('read_tab', { tabId, waitMs: 10000 }, f.context)
  setTimeout(() => f.emit('\x1b]133;C\x07first\x1b]133;D;0\x07\x1b]133;A\x07'), 20)
  const view = await pending
  assert.equal(view.wakeReason, 'output')
  assert.ok(view.waitedMs < 1000)
  assert.equal(view.controlledByAI, true)
  assert.equal((await f.tools.call('send_input', { tabId, text: 'do not run', submit: true }, f.context)).blocked, true)
  assert.deepEqual(f.terminal.sent, [' echo first\nsleep 3600\r'])
})

test('continuous output has a bounded snapshot render delay', { timeout: 3000 }, async t => {
  const f = snapshotLatencyFixture(t)
  const tabId = (await f.tools.call('list_tabs', {}))[0].id
  await f.tools.call('send_input', { tabId, text: 'tail -f log', submit: true }, f.context)
  const pending = f.tools.call('read_tab', { tabId, waitMs: 10000 }, f.context)
  const timer = setInterval(() => f.emit('line\n'), 10)
  t.after(() => clearInterval(timer))
  const view = await pending
  clearInterval(timer)
  assert.equal(view.wakeReason, 'output')
  assert.ok(view.waitedMs < 800, 'continuous output must not indefinitely postpone the read')
  assert.equal(view.controlledByAI, true)
})

test('snapshot observation remains isolated by owner and rearms after stdin', { timeout: 3000 }, async t => {
  const f = snapshotLatencyFixture(t)
  const tabId = (await f.tools.call('list_tabs', {}))[0].id
  await f.tools.call('send_input', { tabId, text: 'read answer', submit: true }, f.context)
  f.emit('Question?')
  const other = await f.tools.call('read_tab', { tabId, waitMs: 20 }, { owner: 'other' })
  assert.equal(other.wakeReason, 'timeout', 'another observer must not inherit pending input output')
  const own = await f.tools.call('read_tab', { tabId, waitMs: 10000 }, f.context)
  assert.equal(own.wakeReason, 'output', 'another observer must not consume the owner baseline')
  await f.tools.call('send_input', { tabId, text: 'answer', mode: 'stdin', submit: true }, f.context)
  const quiet = await f.tools.call('read_tab', { tabId, waitMs: 20 }, f.context)
  assert.equal(quiet.wakeReason, 'timeout', 'a previous prompt cannot wake the next interaction')
  f.emit('Accepted')
  const next = await f.tools.call('read_tab', { tabId, waitMs: 10000 }, f.context)
  assert.equal(next.wakeReason, 'output')
  assert.deepEqual(f.terminal.sent, [' read answer\r', 'answer\r'])
})

test('private output cannot wake default snapshots and cancellation removes listeners', { timeout: 3000 }, async t => {
  const f = snapshotLatencyFixture(t)
  const tabId = (await f.tools.call('list_tabs', {}))[0].id
  await f.tools.call('send_input', { tabId, text: 'pwd', submit: true }, f.context)
  f.suppress(true)
  f.emit('private payload')
  const view = await f.tools.call('read_tab', { tabId, waitMs: 30 }, f.context)
  assert.equal(view.text.includes('private payload'), false)
  assert.equal(view.wakeReason, 'timeout')
  f.suppress(false)
  await f.tools.call('read_tab', { tabId, waitMs: 0 }, f.context)
  const controls = f.tools.controls$.observers.length, lifecycle = f.output.lifecycle$.observers.length
  const pending = f.tools.call('read_tab', { tabId, waitMs: 10000 }, f.context)
  f.controller.abort()
  await assert.rejects(pending, /stopped/)
  assert.equal(f.output.updates$.observers.length, 0)
  assert.equal(f.output.lifecycle$.observers.length, lifecycle)
  assert.equal(f.tools.controls$.observers.length, controls)
  assert.deepEqual(f.terminal.sent, [' pwd\r'])
})

test('snapshot reads cwd and process metadata concurrently', async t => {
  const f = snapshotLatencyFixture(t)
  const tabId = (await f.tools.call('list_tabs', {}))[0].id
  let finishCwd, finishProcesses
  f.terminal.session.getWorkingDirectory = () => new Promise(resolve => { finishCwd = resolve })
  f.terminal.session.getChildProcesses = () => new Promise(resolve => { finishProcesses = resolve })
  const pending = f.tools.call('read_tab', { tabId, waitMs: 0 }, f.context)
  try {
    assert.equal(typeof finishCwd, 'function')
    assert.equal(typeof finishProcesses, 'function', 'process inspection must start before cwd resolves')
  } finally { finishCwd?.('/workspace'); finishProcesses?.([]) }
  assert.equal((await pending).server.cwd, '/workspace')
})

test('a failed snapshot does not consume unread output', { timeout: 3000 }, async t => {
  const f = snapshotLatencyFixture(t)
  const tabId = (await f.tools.call('list_tabs', {}))[0].id
  await f.tools.call('send_input', { tabId, text: 'pwd', submit: true }, f.context)
  f.emit('workspace')
  const buffer = f.terminal.frontend.xterm.buffer.active, readLine = buffer.getLine
  buffer.getLine = () => { throw new Error('renderer temporarily unavailable') }
  await assert.rejects(f.tools.call('read_tab', { tabId, waitMs: 0 }, f.context), /temporarily unavailable/)
  buffer.getLine = readLine
  const recovered = await f.tools.call('read_tab', { tabId, waitMs: 10000 }, f.context)
  assert.equal(recovered.wakeReason, 'output')
  assert.equal(recovered.text, 'workspace')
  assert.deepEqual(f.terminal.sent, [' pwd\r'])
})

test('overlapping snapshots never move the observation baseline backwards', { timeout: 3000 }, async t => {
  const f = snapshotLatencyFixture(t)
  const tabId = (await f.tools.call('list_tabs', {}))[0].id
  await f.tools.call('send_input', { tabId, text: 'tail -f log', submit: true }, f.context)
  f.emit('first')
  let finishCwd
  f.terminal.session.getWorkingDirectory = () => new Promise(resolve => { finishCwd = resolve })
  const slow = f.tools.call('read_tab', { tabId, waitMs: 0 }, f.context)
  f.emit('second')
  f.terminal.session.getWorkingDirectory = async () => '/workspace'
  await f.tools.call('read_tab', { tabId, waitMs: 0 }, f.context)
  finishCwd('/workspace')
  await slow
  assert.equal((await f.tools.call('read_tab', { tabId, waitMs: 20 }, f.context)).wakeReason, 'timeout')
})

test('changing terminal sessions stops snapshot waits and discards old observation baselines', { timeout: 3000 }, async t => {
  const f = snapshotLatencyFixture(t)
  const tabId = (await f.tools.call('list_tabs', {}))[0].id
  await f.tools.call('send_input', { tabId, text: 'pwd', submit: true }, f.context)
  const pending = f.tools.call('read_tab', { tabId, waitMs: 10000 }, f.context)
  f.terminal.session = { open: true, output$: new Subject(), getChildProcesses: async () => [] }
  f.terminal.sessionChanged$.next(f.terminal.session)
  const view = await pending
  assert.equal(view.wakeReason, 'session_changed')
  await assert.rejects(f.tools.call('send_input', { tabId, text: 'stale', mode: 'terminal_input' }, f.context), /fresh read_tab/)
  assert.equal(view.controlledByAI, false)
  assert.equal(view.commandState, 'unknown')
  assert.equal(f.output.updates$.observers.length, 0)
  assert.deepEqual(f.terminal.sent, [' pwd\r'])
})

test('terminal transport sends a 10000-character command intact and rejects larger input before writing', async () => {
  const terminal = new FakeTerminal('Install', [])
  const app = { tabs: [terminal], activeTab: terminal, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const output = { watch () {}, unwatch () {}, cursor: () => 0, readSince: () => ({ text: '', truncated: false }) }
  const tools = new TabbyTabToolsService(app, output)
  try {
    const [{ id: tabId }] = await tools.call('list_tabs', {})
    const command = 'install-app ' + 'x'.repeat(10000 - 'install-app '.length)
    assert.equal((await tools.call('send_input', { tabId, text: command, submit: true })).submitted, true)
    assert.deepEqual(terminal.sent, [' ' + command + '\r'])
    await assert.rejects(tools.call('send_input', { tabId, text: command + 'x', submit: true }), /10,000/)
    assert.deepEqual(terminal.sent, [' ' + command + '\r'])
  } finally { tools.ngOnDestroy() }
})

test('stopping an API turn while process detection is pending prevents a late terminal command', async () => {
  const terminal = new FakeTerminal('Local', [])
  let finishDetection
  terminal.session.getChildProcesses = () => new Promise(resolve => { finishDetection = resolve })
  const tools = new TabbyTabToolsService({ tabs: [terminal], activeTab: terminal, tabsChanged$: new Subject(), activeTabChange$: new Subject() },
    { watch: () => 0, unwatch: () => {}, cursor: () => 0, readSince: () => ({ text: '' }) })
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id
    const controller = new AbortController()
    const sending = tools.call('send_input', { tabId, text: 'pwd', submit: true }, { owner: 'api-session', signal: controller.signal })
    controller.abort()
    finishDetection([])
    await assert.rejects(sending, /stopped/)
    assert.deepEqual(terminal.sent, [])
    assert.deepEqual(tools.controls$.value, [])
  } finally { tools.ngOnDestroy() }
})

test('read_tab waits for fresh output and can be stopped without reading the terminal', async () => {
  const terminal = new FakeTerminal('Build', ['building'])
  const tools = new TabbyTabToolsService({ tabs: [terminal], activeTab: terminal, tabsChanged$: new Subject(), activeTabChange$: new Subject() },
    { watch: () => 0, unwatch: () => {}, cursor: () => 0, readSince: () => ({ text: '' }) })
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id
    const reading = tools.call('read_tab', { tabId, waitMs: 30 })
    terminal.frontend.xterm.buffer.active.getLine = () => ({ translateToString: () => 'build passed' })
    assert.equal((await reading).text, 'build passed')

    let read = false
    terminal.frontend.xterm.buffer.active.getLine = () => { read = true; return { translateToString: () => '' } }
    const controller = new AbortController()
    const stopped = tools.call('read_tab', { tabId, waitMs: 30000 }, { owner: 'api-session', signal: controller.signal })
    controller.abort()
    await assert.rejects(stopped, /stopped/)
    assert.equal(read, false)

    const closed = tools.call('read_tab', { tabId, waitMs: 30 })
    tools.app.tabs = []
    await assert.rejects(closed, /no longer open/)
  } finally { tools.ngOnDestroy() }
})

for (const finishBeforeRead of [false, true]) test(`read_tab returns early on reliable completion (already finished: ${finishBeforeRead})`, { timeout: 4000 }, async t => {
  const terminal = new FakeTerminal('Local', ['working'])
  const tools = new TabbyTabToolsService({ tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() },
    { watch: () => 0, unwatch: () => {}, cursor: () => 0, readSince: () => ({ text: '' }) })
  const controller = new AbortController()
  t.after(() => { controller.abort(); tools.ngOnDestroy() })
  const tabId = (await tools.call('list_tabs', {}))[0].id
  await tools.call('send_input', { tabId, text: 'pwd', submit: true }, { owner: 'task' })
  terminal.session.output$.next('\x1b]133;C\x07')
  const finish = () => {
    terminal.session.output$.next('\x1b]133;D;0\x07\x1b]133;A\x07')
    // Simulate xterm consuming a queued final write after the completion notification.
    setTimeout(() => { terminal.frontend.xterm.buffer.active.getLine = () => ({ translateToString: () => '/workspace' }) }, 0)
  }
  if (finishBeforeRead) finish()
  const started = Date.now()
  const result = tools.call('read_tab', { tabId, waitMs: 30000 }, { signal: controller.signal })
  if (!finishBeforeRead) setTimeout(finish, 10)
  const view = await result
  assert.ok(Date.now() - started < 2000, 'must not wait out the 30-second timeout')
  assert.equal(view.text, '/workspace')
  assert.equal(view.commandState, 'prompt')
  assert.equal(view.controlledByAI, false)
  assert.equal(tools.controls$.observers.length, 0, 'completion subscription is removed')
})

test('new commands, unknown output and multiline prompts do not reuse an old completion', async t => {
  const terminal = new FakeTerminal('Local', ['output'])
  const tools = new TabbyTabToolsService({ tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() },
    { watch: () => 0, unwatch: () => {}, cursor: () => 0, readSince: () => ({ text: '' }) })
  const controller = new AbortController()
  t.after(() => { controller.abort(); tools.ngOnDestroy() })
  const tabId = (await tools.call('list_tabs', {}))[0].id
  await tools.call('send_input', { tabId, text: 'pwd', submit: true }, { owner: 'task' })
  terminal.session.output$.next('\x1b]133;C\x07\x1b]133;D;0\x07\x1b]133;A\x07')
  // A subsequent manually started command invalidates the earlier completion, including split OSC.
  terminal.session.output$.next('\x1b]133;')
  terminal.session.output$.next('C\x07')
  let resolved = false
  const reading = tools.call('read_tab', { tabId, waitMs: 30000 }, { signal: controller.signal }).then(() => { resolved = true })
  terminal.session.output$.next('some output\n$ looks like a prompt')
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(resolved, false)
  controller.abort()
  await assert.rejects(reading, /stopped/)
  assert.equal(tools.controls$.observers.length, 0)

  await tools.call('send_input', { tabId, text: 'pwd\nsleep 10', submit: true }, { owner: 'task' })
  terminal.session.output$.next('\x1b]133;C\x07\x1b]133;D;0\x07\x1b]133;A\x07')
  const multiline = new AbortController()
  const waiting = tools.call('read_tab', { tabId, waitMs: 30000 }, { signal: multiline.signal })
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(tools.controls$.observers.length, 1, 'an intermediate prompt must not complete the batch')
  multiline.abort()
  await assert.rejects(waiting, /stopped/)
})

test('existing foreground process is preserved when needed and unrelated tasks are interrupted automatically', async () => {
  const terminal = new FakeTerminal('Build', ['compiling'])
  terminal.children = [{ pid: 123, command: 'npm run build' }]
  const app = { tabs: [terminal], activeTab: terminal, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const output = { watch: () => 0, unwatch: () => {}, cursor: () => 0, readSince: () => ({ text: '' }) }
  const tools = new TabbyTabToolsService(app, output)
  const context = { owner: 'thread-1' }
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id
    const blocked = await tools.call('send_input', { tabId, text: 'pwd', submit: true }, context)
    assert.equal(blocked.blocked, true)
    assert.deepEqual(terminal.sent, [])
    const needed = await tools.call('send_input', { tabId, text: 'pwd', submit: true, foregroundTaskNeeded: true }, context)
    assert.equal(needed.blocked, true)
    assert.deepEqual(terminal.sent, [])
    const sent = await tools.call('send_input', { tabId, text: 'pwd', submit: true, foregroundTaskNeeded: false }, context)
    assert.equal(sent.sent, true)
    assert.deepEqual(terminal.sent, ['\x03', ' pwd\r'])
    assert.equal(tools.getControl('thread-1').title, 'Build')
    await tools.call('release_tab', { tabId }, context)
    assert.equal(tools.getControl('thread-1'), undefined)
  } finally { tools.ngOnDestroy() }
})

test('unknown remote terminal state takes over automatically and releases after the turn', async () => {
  const terminal = new FakeTerminal('SSH', [])
  delete terminal.session.getChildProcesses
  const app = { tabs: [terminal], activeTab: terminal, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const output = { watch: () => 0, unwatch: () => {}, cursor: () => 0, readSince: () => ({ text: '' }) }
  const tools = new TabbyTabToolsService(app, output)
  const context = { owner: 'thread-remote' }
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id
    const sent = await tools.call('send_input', { tabId, text: 'ls', submit: true, foregroundTaskNeeded: false, purpose: 'List files' }, context)
    assert.equal(sent.userInputLocked, true)
    terminal.sendInput('user input')
    assert.deepEqual(terminal.sent, [' ls\r'])
    await tools.call('send_input', { tabId, text: 'yes', submit: true, mode: 'stdin' }, context)
    assert.deepEqual(terminal.sent, [' ls\r', 'yes\r'])
    tools.releaseOwner('thread-remote')
    terminal.sendInput('user input')
    assert.deepEqual(terminal.sent, [' ls\r', 'yes\r', 'user input'])
  } finally { tools.ngOnDestroy() }
})

test('stopping during automatic interruption prevents a late command', async () => {
  const terminal = new FakeTerminal('Build', [])
  terminal.children = [{ pid: 123, command: 'build' }]
  const tools = new TabbyTabToolsService({ tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() },
    { watch () {}, unwatch () {}, cursor: () => 0 })
  try {
    const [{ id: tabId }] = await tools.call('list_tabs', {})
    const controller = new AbortController()
    const originalSend = terminal.sendInput.bind(terminal)
    terminal.sendInput = value => { originalSend(value); controller.abort() }
    await assert.rejects(tools.call('send_input', { tabId, text: 'pwd', submit: true, foregroundTaskNeeded: false }, {
      owner: 'task', signal: controller.signal,
    }), /stopped/)
    assert.deepEqual(terminal.sent, ['\x03'])
    assert.deepEqual(tools.controls$.value, [])
  } finally { tools.ngOnDestroy() }
})

test('local command waits for shell completion even after its child process exits', async () => {
  const terminal = new FakeTerminal('Local', [])
  const app = { tabs: [terminal], activeTab: terminal, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const output = { watch: () => 0, unwatch: () => {}, cursor: () => 0, readSince: () => ({ text: '' }) }
  const tools = new TabbyTabToolsService(app, output)
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id
    terminal.children = []
    await tools.call('send_input', { tabId, text: 'sleep 1', submit: true }, { owner: 'thread-1' })
    terminal.session.output$.next('\x1b]133;C\x07')
    terminal.children = [{ pid: 456, command: 'sleep 1' }]
    await new Promise(resolve => setTimeout(resolve, 550))
    assert.equal(tools.controls$.value.length, 1)
    terminal.children = []
    await new Promise(resolve => setTimeout(resolve, 1100))
    assert.equal(tools.controls$.value.length, 1, 'a childless shell builtin may still be waiting for input')
    await tools.call('send_input', { tabId, mode: 'stdin', text: 'answer', submit: true }, { owner: 'thread-1' })
    terminal.session.output$.next('\x1b]133;D;0\x07\x1b]133;A\x07')
    assert.equal(tools.controls$.value.length, 0)
    terminal.sendInput('user input')
    assert.deepEqual(terminal.sent, [' sleep 1\r', 'answer\r', 'user input'])
  } finally { tools.ngOnDestroy() }
})

function interactiveFixture () {
  const terminal = new FakeTerminal('Codex', ['Agent: press Shift+Left to choose a response'])
  terminal.children = [{ pid: 42, command: 'codex' }]
  const tools = new TabbyTabToolsService({ tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() },
    { watch: () => 0, unwatch: () => {}, cursor: () => 0, readSince: () => ({ text: '' }) })
  return { terminal, tools, context: { owner: 'supervisor' } }
}

test('supervisor attaches a running agent, presses Shift+Left, answers and checks the resulting screen', async () => {
  const { terminal, tools, context } = interactiveFixture()
  let screen = 'Agent: press Shift+Left to choose a response'
  const originalSend = terminal.sendInput
  terminal.sendInput = function(value) {
    originalSend.call(this, value)
    if (value === '\x1b[1;2D') screen = 'Selected: use test database. Press Enter.'
    else if (value === '\r') screen = 'Question: which environment?'
    else if (value === 'staging\r') screen = 'Agent finished; verified using staging.'
    else assert.fail('unexpected input: ' + JSON.stringify(value))
  }
  terminal.frontend.xterm.buffer.active.getLine = () => ({ translateToString: () => screen })
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id
    assert.match((await tools.call('read_tab', { tabId, waitMs: 0 })).text, /Shift\+Left/)
    const attached = await tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: '按用户要求控制这个 Agent 完成测试环境任务' }, context)
    assert.equal(attached.attached, true)
    assert.deepEqual(terminal.sent, [], 'attaching must never interrupt or restart the agent')
    await tools.call('send_keys', { tabId, key: 'Left', shift: true }, context)
    assert.match((await tools.call('read_tab', { tabId, waitMs: 0 })).text, /Selected/)
    await tools.call('send_keys', { tabId, key: 'Enter' }, context)
    assert.match((await tools.call('read_tab', { tabId, waitMs: 0 })).text, /which environment/)
    await tools.call('send_input', { tabId, mode: 'stdin', text: 'staging', submit: true }, context)
    assert.match((await tools.call('read_tab', { tabId, waitMs: 0 })).text, /verified using staging/)
    assert.deepEqual(terminal.sent, ['\x1b[1;2D', '\r', 'staging\r'])
  } finally { tools.ngOnDestroy() }
})

test('interactive keys require ownership, writable policy and an unchanged live agent', async () => {
  const { terminal, tools, context } = interactiveFixture()
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id
    await assert.rejects(tools.call('send_keys', { tabId, key: 'Enter' }, context), /owned/)
    await assert.rejects(tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: 'supervise' }, { ...context, readOnly: true }), /只读|read.only/i)
    await tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: 'supervise' }, context)
    await assert.rejects(tools.call('send_keys', { tabId, key: 'Enter' }, { owner: 'other-task' }), /owned/)
    await assert.rejects(tools.call('send_keys', { tabId, key: 'Enter' }, { ...context, readOnly: true }), /只读|read.only/i)
    terminal.children = []
    await assert.rejects(tools.call('send_keys', { tabId, key: 'Enter' }, context), /exited/)
    assert.deepEqual(terminal.sent, [])
    assert.equal(tools.controls$.value.length, 0)
  } finally { tools.ngOnDestroy() }
})

test('attaching fails for an unverified process and cancelled process detection cannot claim ownership', async () => {
  const { terminal, tools, context } = interactiveFixture()
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id
    await assert.rejects(tools.call('attach_process', { tabId, expectedProcess: 'claude', purpose: 'supervise' }, context), /not running/)
    delete terminal.session.getChildProcesses
    await assert.rejects(tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: 'supervise' }, context), /Cannot verify/)
    let finish
    terminal.session.getChildProcesses = () => new Promise(resolve => { finish = resolve })
    const controller = new AbortController()
    const attaching = tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: 'supervise' }, { ...context, signal: controller.signal })
    controller.abort()
    finish([{ command: 'codex' }])
    await assert.rejects(attaching, /stopped/)
    assert.deepEqual(tools.controls$.value, [])
  } finally { tools.ngOnDestroy() }
})

test('scheduled supervisor operates an interactive agent through repeated prompts and logs keys and answers', async t => {
  const { EventEmitter } = require('node:events')
  const path = require('node:path'), os = require('node:os')
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby-supervised-agent-'))
  const { terminal, tools } = interactiveFixture()
  t.after(async () => { tools.ngOnDestroy(); await fs.promises.rm(root, { recursive: true, force: true }) })
  let screen = 'Codex: press Shift+Left to select the test environment'
  const originalSend = terminal.sendInput
  terminal.sendInput = function(value) {
    originalSend.call(this, value)
    if (value === '\x1b[1;2D') screen = 'Selected staging. Press Enter to confirm.'
    else if (value === '\r') screen = 'Codex asks: which branch should I test?'
    else if (value === 'release\r') screen = 'Codex completed: branch release tested successfully.'
    else assert.fail('Unexpected interactive input ' + JSON.stringify(value))
  }
  terminal.frontend.xterm.buffer.active.getLine = () => ({ translateToString: () => screen })
  const store = new ScheduledTaskStore(root)
  const settings = { executable: 'codex', model: '', reasoningEffort: '', approvalPolicy: 'never', sandbox: 'workspace-write', threads: {}, goalTokenBudget: 0 }
  const task = await store.create({ title: '控制 Codex 完成测试', instructions: '控制已运行的 codex，在 staging 测试 release 分支，回答过程中的常规问题并核对完成结果', scheduleType: 'interval', intervalMinutes: 5 }, '/project', '', settings)
  const { run } = await store.claim('window-owner', Date.now(), task.id, '/project')
  const client = new EventEmitter(), pending = new Map()
  let requestId = 0
  function ask(name, args, namespace = 'tabby_tabs') {
    const id = ++requestId
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      client.emit('event', { id, method: 'item/tool/call', params: { threadId: 'supervisor-thread', namespace, tool: name, arguments: args } })
    })
  }
  client.respond = (id, result) => { pending.get(id)?.resolve(result); pending.delete(id) }
  client.respondError = (id, message) => { pending.get(id)?.reject(new Error(message)); pending.delete(id) }
  const resultText = response => { assert.equal(response.success, true); return JSON.parse(response.contentItems[0].text) }
  const backend = { client, connect: async () => {}, openThread: async () => 'supervisor-thread', interrupt: async () => {}, startTurn: async () => {
    setImmediate(async () => {
      let error
      try {
        const [{ id: tabId }] = resultText(await ask('list_tabs', {}))
        assert.match(resultText(await ask('read_tab', { tabId, waitMs: 0 })).text, /Shift\+Left/)
        resultText(await ask('attach_process', { tabId, expectedProcess: 'codex', purpose: '控制 Codex 测试 staging 的 release 分支' }))
        resultText(await ask('send_keys', { tabId, key: 'Left', shift: true }))
        assert.match(resultText(await ask('read_tab', { tabId, waitMs: 0 })).text, /Selected staging/)
        resultText(await ask('send_keys', { tabId, key: 'Enter' }))
        assert.match(resultText(await ask('read_tab', { tabId, waitMs: 0 })).text, /which branch/)
        resultText(await ask('send_input', { tabId, mode: 'stdin', text: 'release', submit: true }))
        const final = resultText(await ask('read_tab', { tabId, waitMs: 0 })).text
        assert.match(final, /tested successfully/)
        resultText(await ask('scheduled_task_finish', { status: 'completed', evidence: final }, 'tabby_tasks'))
      } catch (caught) { error = { message: caught.message } }
      client.emit('event', { method: 'turn/completed', params: { threadId: 'supervisor-thread', turn: { id: 'turn', status: error ? 'failed' : 'completed', error } } })
    })
    return 'turn'
  } }
  await new ScheduledWorkflowRunner(store, task, run, backend, {
    call: (name, args, context) => tools.call(name, args, context), release: owner => tools.releaseOwner(owner), approval: () => {},
  }).execute()
  const record = (await store.read()).runs[0]
  assert.equal(record.status, 'completed', record.summary)
  assert.match(record.summary, /release tested successfully/)
  assert.ok(record.entries.some(entry => entry.kind === 'action' && /send_keys.*Left.*shift/.test(entry.text)))
  assert.ok(record.entries.some(entry => entry.kind === 'action' && /send_input.*release/.test(entry.text)))
  assert.ok(record.entries.some(entry => entry.kind === 'output' && /which branch/.test(entry.text)))
  assert.equal(tools.controls$.value.length, 0)
  assert.deepEqual(terminal.sent, ['\x1b[1;2D', '\r', 'release\r'])
})

function ownershipFixture (type = 'ssh') {
  const terminal = new FakeTerminal('Terminal', ['(END)'])
  terminal.profile.type = type
  terminal.frontend.xterm.buffer.active.type = 'normal'
  terminal.session.closed$ = new Subject()
  terminal.session.destroyed$ = new Subject()
  const app = { tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, { watch () {}, unwatch () {}, cursor: () => 0, readSince: () => ({ text: '' }) })
  const context = { owner: 'task' }
  return { terminal, app, tools, context }
}

test('SSH placeholder [] allows commands without confirmation and cannot auto-attach an unknown agent', async () => {
  const f = ownershipFixture()
  try {
    const tabId = (await f.tools.call('list_tabs', {}))[0].id
    assert.equal((await f.tools.call('read_tab', { tabId })).runningProcesses, null)
    await assert.rejects(f.tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: 'inspect' }, f.context), /Cannot verify/)
    assert.equal((await f.tools.call('send_input', { tabId, text: 'pwd', submit: true }, { owner: 'task' })).sent, true)
    assert.deepEqual(f.terminal.sent, [' pwd\r'])
  } finally { f.tools.ngOnDestroy() }
})

for (const type of ['ssh', 'local']) {
  test(`${type} pager stays owned across repeated empty process lists, accepts q and releases at shell completion`, async () => {
    const f = ownershipFixture(type)
    const outputWatchers = f.terminal.session.output$.observers.length
    try {
      const tabId = (await f.tools.call('list_tabs', {}))[0].id
      const sent = await f.tools.call('send_input', { tabId, text: 'git log', submit: true }, f.context)
      assert.equal(sent.userInputLocked, true)
      // Local inspection sees a child once, then becomes empty while the pager is still open.
      const state = f.tools.controlled.get(f.terminal)
      state.observedProcess = true
      f.terminal.frontend.xterm.buffer.active.type = 'alternate'
      f.terminal.session.output$.next('\x1b]133;C\x07')
      await new Promise(resolve => setTimeout(resolve, 1200))
      assert.equal((await f.tools.call('read_tab', { tabId, waitMs: 0 })).controlledByAI, true)
      await assert.rejects(f.tools.call('send_keys', { tabId, key: 'Enter' }, { owner: 'other' }), /owned/)
      await f.tools.call('send_input', { tabId, mode: 'stdin', text: 'q', submit: false }, f.context)
      f.terminal.sendInput('blocked user input')
      assert.deepEqual(f.terminal.sent, [' git log\r', 'q'])
      // Leaving alternate screen is insufficient: the outer command may still be running.
      f.terminal.frontend.xterm.buffer.active.type = 'normal'
      f.terminal.session.output$.next('shell-like text $ \x1b]133;A\x07')
      assert.ok(f.tools.getControl('task'))
      f.terminal.session.output$.next('\x1b]133;D;0\x07\x1b]13')
      f.terminal.session.output$.next('3;A\x1b\\')
      assert.equal(f.tools.getControl('task'), undefined)
      f.terminal.sendInput('user input')
      assert.deepEqual(f.terminal.sent, [' git log\r', 'q', 'user input'])
      assert.equal(f.terminal.session.output$.observers.length, outputWatchers, 'only the terminal completion monitor remains')
    } finally { f.tools.ngOnDestroy() }
  })
}

for (const type of ['ssh', 'local']) {
  test(`${type} long silent command is not declared finished by elapsed time or initially empty enumeration`, async () => {
    const f = ownershipFixture(type)
    try {
      const tabId = (await f.tools.call('list_tabs', {}))[0].id
      await f.tools.call('send_input', { tabId, text: 'sleep 3600', submit: true }, f.context)
      f.tools.controlled.get(f.terminal).startedAt -= 3600000
      await new Promise(resolve => setTimeout(resolve, 1200))
      assert.ok(f.tools.getControl('task'))
      await f.tools.call('send_keys', { tabId, key: 'c', ctrl: true }, f.context)
      assert.deepEqual(f.terminal.sent, [' sleep 3600\r', '\x03'])
      assert.equal((await f.tools.call('release_tab', { tabId }, f.context)).released, true)
      await assert.rejects(f.tools.call('send_input', { tabId, mode: 'stdin', text: 'q' }, f.context), /owned/)
    } finally { f.tools.ngOnDestroy() }
  })
}

for (const lifecycle of ['user-release', 'owner-release', 'closed', 'destroyed', 'replace-session', 'close-tab']) {
  test(`SSH lock restores input and removes listeners on ${lifecycle}`, async () => {
    const f = ownershipFixture()
    const outputWatchers = f.terminal.session.output$.observers.length
    const lifecycleWatchers = f.terminal.session.closed$.observers.length
    try {
      const tabId = (await f.tools.call('list_tabs', {}))[0].id
      await f.tools.call('send_input', { tabId, text: 'agent', submit: true }, f.context)
      const session = f.terminal.session
      if (lifecycle === 'user-release') assert.equal(f.tools.releaseTab('task', tabId), true)
      if (lifecycle === 'owner-release') f.tools.releaseOwner('task')
      if (lifecycle === 'closed') { session.open = false; session.closed$.next() }
      if (lifecycle === 'destroyed') session.destroyed$.next()
      if (lifecycle === 'replace-session') { f.terminal.session = { open: true }; f.terminal.sessionChanged$.next(f.terminal.session) }
      if (lifecycle === 'close-tab') { f.app.tabs = []; f.app.tabsChanged$.next() }
      assert.equal(f.tools.getControl('task'), undefined)
      const monitoring = ['user-release', 'owner-release'].includes(lifecycle)
      assert.equal(session.output$.observers.length, monitoring ? outputWatchers : 0)
      assert.equal(session.closed$.observers.length, monitoring ? lifecycleWatchers : 0)
      f.terminal.sendInput('user input')
      assert.deepEqual(f.terminal.sent, [' agent\r', 'user input'])
    } finally { f.tools.ngOnDestroy() }
  })
}

test('attached local process inspection failure blocks input without discarding its owner', async () => {
  const { terminal, tools, context } = interactiveFixture()
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id
    await tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: 'supervise' }, context)
    const inspect = terminal.session.getChildProcesses
    terminal.session.getChildProcesses = async () => { throw new Error('temporary inspection error') }
    await assert.rejects(tools.call('send_keys', { tabId, key: 'Enter' }, context), /unavailable/)
    assert.ok(tools.getControl(context.owner))
    terminal.session.getChildProcesses = inspect
    await tools.call('send_keys', { tabId, key: 'Enter' }, context)
    assert.deepEqual(terminal.sent, ['\r'])
  } finally { tools.ngOnDestroy() }
})

test('shell completion tolerates asynchronous alternate-screen rendering but not a partial command batch', async () => {
  const f = ownershipFixture()
  try {
    const tabId = (await f.tools.call('list_tabs', {}))[0].id
    await f.tools.call('send_input', { tabId, text: 'less file', submit: true }, f.context)
    f.terminal.frontend.xterm.buffer.active.type = 'alternate'
    f.terminal.session.output$.next('\x1b]133;C\x07\x1b]133;D;0\x07\x1b]133;A\x07')
    assert.ok(f.tools.getControl('task'))
    f.terminal.frontend.xterm.buffer.active.type = 'normal'
    await new Promise(resolve => setTimeout(resolve, 550))
    assert.equal(f.tools.getControl('task'), undefined)
    await f.tools.call('send_input', { tabId, text: 'echo first\nsleep 3600', submit: true }, f.context)
    f.terminal.session.output$.next('\x1b]133;C\x07first\r\n\x1b]133;D;0\x07\x1b]133;A\x07')
    await new Promise(resolve => setTimeout(resolve, 550))
    assert.ok(f.tools.getControl('task'), 'the first prompt in a multiline paste cannot release the batch')
    assert.equal((await f.tools.call('release_tab', { tabId }, f.context)).released, true)
  } finally { f.tools.ngOnDestroy() }
})

test('unknown local enumeration does not require takeover confirmation or send Ctrl+C', async () => {
  const f = ownershipFixture('local')
  try {
    const tabId = (await f.tools.call('list_tabs', {}))[0].id
    f.terminal.frontend.xterm.buffer.active.type = 'alternate'
    assert.equal((await f.tools.call('send_input', { tabId, text: 'pwd', submit: true }, { owner: 'task' })).sent, true)
    assert.deepEqual(f.terminal.sent, [' pwd\r'])
  } finally { f.tools.ngOnDestroy() }
})

test('verified local attachment releases after the owned process actually disappears', async () => {
  const { terminal, tools, context } = interactiveFixture()
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id
    await tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: 'supervise' }, context)
    terminal.children = []
    await new Promise(resolve => setTimeout(resolve, 1100))
    assert.equal(tools.getControl(context.owner), undefined)
    await assert.rejects(tools.call('send_keys', { tabId, key: 'Enter' }, context), /owned/)
  } finally { tools.ngOnDestroy() }
})

test('sudo workflow preflight is injected into its target terminal and cleaned up on task release', async () => {
  const tab = new FakeTerminal('Local', [])
  const app = { tabs: [tab], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const output = { watch () {}, unwatch () {}, cursor: () => 0 }
  const tools = new TabbyTabToolsService(app, output)
  try {
    const [{ id }] = await tools.call('list_tabs', {})
    await tools.call('send_input', { tabId: id, text: 'sudo ls', submit: true }, { owner: 'sudo-task', sudoLease: true })
    assert.match(tab.sent[0], /^ if sudo -n -v; then/)
    assert.match(tab.sent[0], /sudo ls/)
    assert.match(tab.sent[0], /sleep 30/)
    tab.session.output$.next('\x1b]133;C\x07\x1b]133;D;0\x07\x1b]133;A\x07')
    tools.releaseOwner('sudo-task')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(tab.sent.length, 2)
    assert.match(tab.sent[1], /^ if .*unset __tabby_sudo_/)
  } finally { tools.ngOnDestroy() }
})

test('sudo cleanup waits for a remote shell prompt and never enters a foreground process', async () => {
  const tab = new FakeTerminal('Remote', [])
  tab.profile.type = 'ssh'
  const app = { tabs: [tab], tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, { watch () {}, unwatch () {}, cursor: () => 0 })
  try {
    const [{ id }] = await tools.call('list_tabs', {})
    await tools.call('send_input', { tabId: id, text: 'sudo ls', submit: true }, { owner: 'sudo-task', sudoLease: true })
    tools.releaseOwner('sudo-task')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(tab.sent.length, 1)
    tab.session.output$.next('still running')
    assert.equal(tab.sent.length, 1)
    tab.session.output$.next('\x1b]133;A\x07')
    assert.equal(tab.sent.length, 1, 'a bare prompt is insufficient')
    tab.session.output$.next('\x1b]133;C\x07\x1b]133;D;0\x07\x1b]133;A\x07')
    assert.equal(tab.sent.length, 2)
    assert.match(tab.sent[1], /^ if .*unset __tabby_sudo_/)
  } finally { tools.ngOnDestroy() }
})

test('terminal identity exposes stable connection IDs, IP and actual cwd without profile credentials', async () => {
  const tab = new FakeTerminal('Renamed terminal', [])
  tab.profile = { type: 'ssh', id: 'ssh-production', options: { host: '10.20.0.9', port: 2222, user: 'deploy', password: 'DO_NOT_EXPOSE', privateKey: 'PRIVATE_KEY_DATA', jumpHost: { password: 'NESTED_SECRET' } } }
  tab.session.getWorkingDirectory = async () => '/srv/application'
  const tools = new TabbyTabToolsService({ tabs: [tab], tabsChanged$: new Subject(), activeTabChange$: new Subject() }, { watch () {}, unwatch () {}, cursor: () => 0 })
  try {
    const [{ id }] = await tools.call('list_tabs', {})
    const result = await tools.call('read_tab', { tabId: id, waitMs: 0 })
    assert.deepEqual(result.server, { type: 'ssh', profileId: 'ssh-production', serverId: 'ssh-production', host: '10.20.0.9', ip: '10.20.0.9', port: 2222, username: 'deploy', cwd: '/srv/application' })
    assert.doesNotMatch(JSON.stringify(result.server), /DO_NOT_EXPOSE|PRIVATE_KEY_DATA|NESTED_SECRET/)
    tab.profile.options.host = 'app.internal'
    tab.session.getWorkingDirectory = async () => '/srv/new-directory'
    const changed = await tools.call('read_tab', { tabId: id, waitMs: 0 })
    assert.equal(changed.server.ip, '', 'a configured hostname is not an observed IP')
    assert.equal(changed.server.cwd, '/srv/new-directory')
    assert.notEqual(changed.server.serverId, id, 'pane IDs are not stable server IDs')
  } finally { tools.ngOnDestroy() }
})

test('delta waits for output, paginates without repeats, rejects stale and cross-owner cursors', async () => {
  const terminal = new FakeTerminal('Stream', [])
  let text = '', stream = 's1'
  const output = {
    watch: () => 0, unwatch: () => {}, streamId: () => stream, cursor: () => text.length,
    updates$: new Subject(), lifecycle$: new Subject(), isSuppressed: () => false,
    readSince: (_tab, cursor, max) => ({ text: text.slice(cursor, cursor + max), cursor: Math.min(text.length, cursor + max), hasMore: cursor + max < text.length, truncated: false }),
  }
  const tools = new TabbyTabToolsService({ tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() }, output)
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id, context = { owner: 'a' }
    const baseline = await tools.call('read_tab', { tabId, mode: 'delta' }, context)
    const waiting = tools.call('read_tab', { tabId, mode: 'delta', cursor: baseline.nextCursor, waitMs: 10000, maxChars: 2 }, context)
    text = 'abcd'; output.updates$.next(terminal)
    const first = await waiting
    assert.equal(first.text, 'ab'); assert.equal(first.wakeReason, 'output'); assert.equal(first.hasMore, true)
    const second = await tools.call('read_tab', { tabId, mode: 'delta', cursor: first.nextCursor, maxChars: 2 }, context)
    assert.equal(second.text, 'cd')
    await assert.rejects(tools.call('read_tab', { tabId, mode: 'delta', cursor: first.nextCursor }, { owner: 'b' }), /unavailable/)
    stream = 's2'
    await assert.rejects(tools.call('read_tab', { tabId, mode: 'delta', cursor: first.nextCursor }, context), /session_changed/)
    assert.equal(output.updates$.observers.length, 0)
  } finally { tools.ngOnDestroy() }
})

test('delta cancellation cleans all wait listeners and sends no input', async () => {
  const terminal = new FakeTerminal('Quiet', [])
  const output = { watch: () => 0, unwatch: () => {}, streamId: () => 's', cursor: () => 0, updates$: new Subject(), lifecycle$: new Subject(), isSuppressed: () => false, readSince: () => ({ text: '', cursor: 0, hasMore: false, truncated: false }) }
  const tools = new TabbyTabToolsService({ tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() }, output)
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id, controller = new AbortController(), context = { owner: 'a', signal: controller.signal }
    const base = await tools.call('read_tab', { tabId, mode: 'delta' }, context)
    const waiting = tools.call('read_tab', { tabId, mode: 'delta', cursor: base.nextCursor, waitMs: 10000 }, context)
    controller.abort()
    await assert.rejects(waiting, /stopped/)
    assert.equal(output.updates$.observers.length, 0)
    assert.equal(output.lifecycle$.observers.length, 1) // the service retains its own lifecycle subscription
    assert.deepEqual(terminal.sent, [])
  } finally { tools.ngOnDestroy() }
})

test('task logs persist only scoped captured output and remain readable after owner release', async t => {
  const os = require('node:os'), path = require('node:path')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-log-tools-'))
  const terminal = new FakeTerminal('Task', [])
  let text = ''
  const output = { watch: () => 0, unwatch: () => {}, streamId: () => 's', cursor: () => text.length, chunks$: new Subject(), updates$: new Subject(), lifecycle$: new Subject(), isSuppressed: () => false, readSince: (_tab, cursor, max) => ({ text: text.slice(cursor, cursor + max), cursor: Math.min(text.length, cursor + max), hasMore: cursor + max < text.length, truncated: false }) }
  const tools = new TabbyTabToolsService({ tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() }, output, undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  t.after(async () => { tools.ngOnDestroy(); await tools.logs.flush(); fs.rmSync(root, { recursive: true, force: true }) })
  const tabId = (await tools.call('list_tabs', {}))[0].id, context = { owner: 'a', logScope: 'space:a' }
  output.chunks$.next({ terminal, streamId: 's', text: 'before capture' })
  await tools.call('read_tab', { tabId, mode: 'delta' }, context)
  text = 'first needle last'
  output.chunks$.next({ terminal, streamId: 's', text })
  await tools.logs.flush()
  const listed = await tools.call('list_logs', {}, context), logId = listed[0].logId
  const page = await tools.call('read_log', { logId, maxChars: 5 }, context)
  assert.equal(page.text, 'first')
  const hits = await tools.call('search_log', { logId, query: 'needle' }, context)
  assert.equal(hits.hits.length, 1); assert.equal(hits.partial, false)
  await assert.rejects(tools.call('read_log', { logId }, { owner: 'b', logScope: 'space:b' }), /unavailable/)
  tools.releaseOwner('a')
  output.chunks$.next({ terminal, streamId: 's', text: 'after task' })
  const remaining = await tools.call('read_log', { logId, cursor: page.nextCursor }, context)
  assert.equal(remaining.text, ' needle last')
  assert.equal(remaining.logState, 'sealed')
})

test('completion waits reject an old prompt and wake only for a newer completion', async () => {
  const terminal = new FakeTerminal('Completion', [])
  const output = { watch: () => 0, unwatch: () => {}, streamId: () => 's', cursor: () => 0, updates$: new Subject(), lifecycle$: new Subject(), isSuppressed: () => false, readSince: () => ({ text: '', cursor: 0, hasMore: false, truncated: false }) }
  const tools = new TabbyTabToolsService({ tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() }, output)
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id, context = { owner: 'a' }
    tools.completedCommands.set(terminal, terminal.session)
    tools.completionRevisions.set(terminal, 1)
    const base = await tools.call('read_tab', { tabId, mode: 'delta' }, context)
    const unchanged = await tools.call('read_tab', { tabId, mode: 'delta', cursor: base.nextCursor, waitFor: 'completion', waitMs: 10 }, context)
    assert.equal(unchanged.wakeReason, 'timeout')
    const waiting = tools.call('read_tab', { tabId, mode: 'delta', cursor: base.nextCursor, waitFor: 'completion', waitMs: 10000 }, context)
    tools.completionRevisions.set(terminal, 2); tools.controls$.next([])
    assert.equal((await waiting).wakeReason, 'completion')
    assert.deepEqual(terminal.sent, [])
  } finally { tools.ngOnDestroy() }
})

test('delta reads inherit controlled-terminal default wait and preserve explicit zero and uncontrolled defaults', async () => {
  const terminal = new FakeTerminal('Quiet', [])
  const output = { watch: () => 0, unwatch: () => {}, streamId: () => 's', cursor: () => 0, updates$: new Subject(), lifecycle$: new Subject(), isSuppressed: () => false, readSince: () => ({ text: '', cursor: 0, hasMore: false, truncated: false }) }
  const tools = new TabbyTabToolsService({ tabs: [terminal], tabsChanged$: new Subject(), activeTabChange$: new Subject() }, output)
  try {
    const tabId = (await tools.call('list_tabs', {}))[0].id, context = { owner: 'a' }
    const base = await tools.call('read_tab', { tabId, mode: 'delta' }, context)
    const waits = []
    tools.waitStream = async (_tab, _start, ms) => { waits.push(ms); return 'timeout' }
    const args = { tabId, mode: 'delta', cursor: base.nextCursor }
    assert.equal((await tools.call('read_tab', args, context)).wakeReason, 'immediate')
    tools.lock(terminal, 'a', 'quiet command')
    assert.equal((await tools.call('read_tab', args, context)).wakeReason, 'timeout')
    assert.deepEqual(waits, [1000])
    assert.equal((await tools.call('read_tab', { ...args, waitMs: 0 }, context)).wakeReason, 'immediate')
    await tools.call('read_tab', { ...args, waitMs: 2500 }, context)
    assert.deepEqual(waits, [1000, 2500])
    assert.equal(args.waitMs, undefined, 'resolved defaults must not mutate caller arguments')
    tools.release(terminal)
  } finally { tools.ngOnDestroy() }
})

test('verified SSH attachment revalidates before each answer and retains ownership across transient failures', async t => {
  const f = ownershipFixture('ssh')
  const identity = { pid: 20, tty: 'pts/3', started: '123', executable: '/opt/codex' }
  const calls = []
  t.mock.method(f.tools, 'remoteProcess', async (tab, expected, previous) => { calls.push(previous); return identity })
  try {
    const tabId = (await f.tools.call('list_tabs', {}))[0].id
    await f.tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: 'send the user message to this waiting Codex' }, f.context)
    assert.deepEqual(f.terminal.sent, [])
    await f.tools.call('send_input', { tabId, mode: 'stdin', text: 'the user request', submit: true }, f.context)
    assert.deepEqual(calls, [undefined, identity])
    assert.deepEqual(f.terminal.sent, ['the user request\r'])
    t.mock.method(f.tools, 'remoteProcess', async () => null)
    await assert.rejects(f.tools.call('send_keys', { tabId, key: 'Enter' }, f.context), /could not be revalidated/)
    assert.equal(f.tools.controls$.value.length, 1)
    assert.deepEqual(f.terminal.sent, ['the user request\r'])
    await assert.rejects(f.tools.call('send_keys', { tabId, key: 'Enter' }, { owner: 'unrelated' }), /owned/)
    await assert.rejects(f.tools.call('send_input', { tabId, mode: 'stdin', text: 'blocked' }, { ...f.context, readOnly: true }), /只读|read.only/i)
  } finally { f.tools.ngOnDestroy() }
})

test('a reconnect or stop while SSH proof is pending cannot claim input or send a late answer', async t => {
  const f = ownershipFixture('ssh'), controller = new AbortController()
  let finish
  t.mock.method(f.tools, 'remoteProcess', () => new Promise(resolve => { finish = resolve }))
  try {
    const tabId = (await f.tools.call('list_tabs', {}))[0].id
    const pending = f.tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: 'supervise' }, { ...f.context, signal: controller.signal })
    while (!finish) await new Promise(resolve => setImmediate(resolve))
    controller.abort(); finish({ pid: 20, tty: 'pts/3', started: '123', executable: '/opt/codex' })
    await assert.rejects(pending, /stopped/)
    assert.equal(f.tools.controls$.value.length, 0)
    assert.deepEqual(f.terminal.sent, [])
  } finally { f.tools.ngOnDestroy() }
})

test('MCP disables automatic takeover for both known foreground processes and unknown inspection', async () => {
  const { terminal, tools } = interactiveFixture()
  try {
    const context = { owner: 'mcp:lease', allowTakeover: false }
    const args = { text: 'pwd', submit: true, foregroundTaskNeeded: false }
    assert.equal((await tools.callTerminal('send_input', args, terminal, context)).blocked, true)
    terminal.profile.type = 'ssh'
    assert.equal((await tools.callTerminal('send_input', args, terminal, context)).blocked, true)
    assert.deepEqual(terminal.sent, [])
    assert.equal(tools.controls$.value.length, 0)
  } finally { tools.ngOnDestroy() }
})
test('MCP final permission check after lock publication blocks input and restores the terminal', async () => {
  const { terminal, tools } = interactiveFixture()
  terminal.children = []
  let authorized = true, attempts = 0
  const watcher = tools.controls$.subscribe(controls => { if (controls.length) authorized = false })
  try {
    await assert.rejects(tools.callTerminal('send_input', { text: 'pwd', submit: true }, terminal, { owner: 'mcp:lease', allowTakeover: false, beforeInput: () => { if (!authorized) throw new Error('permission revoked') }, onInput: () => { attempts++ } }), /permission revoked/)
    assert.equal(attempts, 0); assert.deepEqual(terminal.sent, []); assert.equal(tools.controls$.value.length, 0)
  } finally { watcher.unsubscribe(); tools.ngOnDestroy() }
})
test('MCP and the sidebar share atomic input ownership and explicit Ctrl+C never targets another owner', async () => {
  const { terminal, tools } = interactiveFixture()
  terminal.children = []
  try {
    await tools.callTerminal('send_input', { text: 'sleep 30', submit: true }, terminal, { owner: 'sidebar' })
    await assert.rejects(tools.callTerminal('send_input', { text: 'pwd', submit: true }, terminal, { owner: 'mcp:lease', allowTakeover: false }), /another/)
    await assert.rejects(tools.callTerminal('send_keys', { key: 'c', ctrl: true }, terminal, { owner: 'mcp:lease', allowTakeover: false }), /owned/)
    assert.deepEqual(terminal.sent, [' sleep 30\r'])
    tools.releaseOwner('sidebar')
    await tools.callTerminal('send_input', { text: 'read answer', submit: true }, terminal, { owner: 'mcp:lease', allowTakeover: false })
    await tools.callTerminal('send_keys', { key: 'c', ctrl: true }, terminal, { owner: 'mcp:lease', allowTakeover: false })
    assert.deepEqual(terminal.sent, [' sleep 30\r', ' read answer\r', '\x03'])
    tools.releaseOwner('mcp:lease');terminal.sendInput('manual');assert.equal(terminal.sent.at(-1),'manual')
  } finally { tools.ngOnDestroy() }
})

test('a targeted task shares its split pane, returns to the terminal and can show the next command there', async t => {
  const source = new FakeTerminal('Jump', [])
  const split = new FakeSplit([new FakeTerminal('Other', []), source])
  const app = { activeTab: null, selectTab (tab) { this.activeTab = tab } }
  const panels = []
  const views = new TerminalTaskViews(app, () => assert.fail('do not open a tab'), async () => ({
    state: 'running', output: 'ready', cwd: '/srv',
  }), () => {}, (tab, screen, dismiss) => {
    assert.equal(tab, source)
    const panel = { screen, dismiss }
    panels.push(panel)
    return () => { panel.removed = true }
  })
  t.after(() => views.destroy())
  const launch = { workspace: '/test', id: 'manual/job', title: 'Job', source, command: 'pwd' }
  views.show(launch)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(app.activeTab, split)
  assert.equal(split.getFocusedTab(), source)
  assert.equal(panels[0].screen.value.output, 'ready')
  panels[0].dismiss()
  assert.equal(panels[0].removed, true)
  assert.deepEqual([...views.runningTabs()], [source])
  views.show({ ...launch, command: 'date' })
  assert.equal(panels[1].screen.value.command, 'date')
  views.detach(source)
  assert.equal(panels[1].removed, true)
  assert.deepEqual([...views.runningTabs()], [])
  assert.deepEqual(source.sent, [])
})

function sshRouteFixture (t, native = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-ssh-route-'))
  const tab = new FakeTerminal('Outer', ['target$ '])
  if (native) {
    tab.profile = { type: 'ssh', id: 'jump', options: { host: 'gateway', user: 'operator' } }
    tab.sshSession = { open: true }
  }
  tab.session.middleware = { outputToSession$: new Subject() }
  tab.session.getWorkingDirectory = async () => root
  Object.assign(tab.frontend.xterm.buffer.active, { baseY: 0, cursorX: 8, cursorY: 0,
    getLine: () => ({ translateToString: (_, start = 0, end) => 'target$ '.slice(start, end) }) })
  const app = { tabs: [tab], activeTab: tab, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app), undefined, undefined, { getConfigPath: () => path.join(root, 'config.yaml') })
  t.after(() => { tools.ngOnDestroy(); fs.rmSync(root, { force: true, recursive: true }) })
  const context = { workspace: root, owner: 'turn', terminalContext: () => tab, terminalTaskScope: 'sidebar' }
  const tabId = tools.attachmentTabId(tab)
  const read = () => tools.call('read_tab', { tabId, waitMs: 0 }, context)
  const send = (text = 'pwd', mode = 'command') => tools.call('send_input', { tabId, text, submit: true, mode }, context)
  const start = (target = tabId, cwd) => tools.call('terminal_task_start', {
    key: 'target', title: 'Check destination', command: 'pwd', cwd, ...(target && { tabId: target }),
  }, context)
  const host = 'a'.repeat(64) + ':20:' + 'b'.repeat(64)
  let instance
  tab.sendInput = line => {
    tab.sent.push(line)
    if (!line.startsWith(' /bin/sh')) return
    assert.ok(!line.includes(root))
    instance = line.match(/tabby-hop-exit;([a-f0-9]{32})/)[1]
    tab.session.output$.next('\x1b]777;tabby-hop;' + instance + ';' + host + ';L2lubmVyCg==\x07')
  }
  const done = (code = 0) => {
    tab.session.output$.next('\x1b]777;tabby-hop-exit;' + instance + ':')
    tab.session.output$.next(code + '\x07')
  }
  tools.terminalTasks.executor = () => assert.fail('must not use a local or jump-host task executor')
  const cached = () => tools.routedTasks.set(tab, { fingerprint: tools.routeFingerprint(tab, context), session: tab.session, id: 'manual/outer' })
  return { tab, tools, read, send, start, done, cached, root, context, tabId, app }
}

test('the sidebar can read and operate tab-7 behind manual SSH without asking for a toolbar binding', async t => {
  const { tab, tools, app, context, done } = sshRouteFixture(t)
  const first = new FakeTerminal('First', ['unrelated'])
  app.tabs.unshift(first)
  app.activeTab = first
  app.selectTab = selected => { app.activeTab = selected }
  tools.ids.set(tab, 'tab-7')
  tab.children = [{ pid: 711, command: 'ssh inner' }]
  context.canBindTerminal = () => true
  context.terminalContext = () => first
  context.logScope = 'sidebar:turn'
  const [a, b] = await tools.call('list_tabs', {}, context)
  assert.deepEqual([a.outputScope, b.outputScope], ['bound', 'on_demand'])
  const snapshot = await tools.call('read_tab', { tabId: 'tab-7' }, context)
  assert.equal(snapshot.text, 'target$ ')
  assert.equal(snapshot.serverScope, 'outer')
  assert.equal(app.activeTab, first)
  assert.equal(tools.captures.size, 0, 'a one-off read does not start a background log')
  const task = await tools.call('send_input', { tabId: 'tab-7', text: 'uname', submit: true }, context)
  assert.equal(task.execution, 'nested_ssh')
  assert.equal(tab.sent.length, 1)
  done()
  assert.deepEqual(first.sent, [])
})

test('automatic read binding expires during a pending observation and cannot grant input in read-only mode', async t => {
  const { tab, context, tools, tabId } = sshRouteFixture(t)
  context.terminalContext = () => undefined
  let active = true
  context.canBindTerminal = () => active
  context.readOnly = true
  const read = () => tools.call('read_tab', { tabId, mode: 'terminal' }, context)
  assert.equal((await read()).text, 'target$ ')
  await assert.rejects(tools.call('send_input', { tabId, text: 'uname', submit: true }, context), /只读/)
  let finish
  tab.session.getWorkingDirectory = () => new Promise(resolve => { finish = resolve })
  const pending = read()
  active = false
  finish('/local')
  await assert.rejects(pending, /access changed/)
  active = true
  const reconnect = read()
  tab.session = { ...tab.session, output$: new Subject() }
  tab.sessionChanged$.next(tab.session)
  finish('/local')
  await assert.rejects(reconnect, /session changed/)
  assert.deepEqual(tab.sent, [])
})

test('a local PTY with an SSH foreground and no reported children bypasses local tmux including a saved route', {
  skip: process.platform !== 'linux' || spawnSync('script', ['--version']).status !== 0,
}, async t => {
  const { tab, cached, read, start, send, done } = sshRouteFixture(t)
  // A PTY restored while already in ssh can report only children of ssh.
  // A multicall sleep may reject an alias. Use shell builtins and report
  // the foreground PID only after its Linux process name is ready.
  const command = 'printf ssh > /proc/self/comm && echo $$ && read -r line'
  const child = require('node:child_process').spawn('script', ['-qec', command, '/dev/null'], {
    env: { ...process.env, SHELL: '/bin/sh' }, timeout: 20000,
  })
  t.after(() => child.stdin.end('\n'))
  const [line] = await require('node:events').once(child.stdout, 'data')
  const pid = Number(line.toString().trim())
  assert.ok(pid > 0)
  assert.equal(fs.readFileSync('/proc/' + pid + '/comm', 'utf8').trim(), 'ssh')
  tab.session.pty = { getPID: async () => pid }
  await read()
  const first = await send()
  assert.equal(first.execution, 'nested_ssh')
  assert.equal(first.cwd, '/inner')
  await send('answer', 'stdin')
  done()
  cached()
  tab.children = [{ pid: 1, command: 'background' }, { pid, command: './ssh' }]
  assert.equal((await read()).text, 'target$ ')
  assert.equal((await start()).execution, 'nested_ssh')
  assert.equal((await start()).state, 'already_recorded')
  done()
  assert.equal(tab.sent.length, 3)
  assert.equal(tab.sent[1], 'answer\r')
})

test('a manual SSH destination cannot turn into a cached local task or another SSH client between read and input', async t => {
  const { tab, cached, read, send, start } = sshRouteFixture(t)
  cached()
  tab.children = [{ pid: 81, command: '"C:\\Program Files\\OpenSSH\\ssh.exe" host' }]
  assert.equal((await read()).text, 'target$ ')
  await assert.rejects(start(null), /explicit tabId/)
  tab.children = []
  await assert.rejects(send(), /destination changed/)
  await assert.rejects(start(), /destination changed/)
  tab.children = [{ pid: 82, command: 'ssh host' }]
  await assert.rejects(send(), /destination changed/)
  await read()
  assert.equal((await send()).execution, 'nested_ssh')
  tab.children = [{ pid: 83, command: 'ssh other' }]
  await assert.rejects(send('answer', 'stdin'), /changed/)
  assert.equal(tab.sent.length, 1)
})

test('a replaced local SSH process during task reservation receives no input and the key cannot replay', async t => {
  const { tab, read, start } = sshRouteFixture(t)
  tab.children = [{ pid: 81, command: 'ssh original' }]
  await read()
  let checks = 0
  tab.session.getChildProcesses = async () => [{ pid: ++checks === 1 ? 81 : 82, command: 'ssh other' }]
  await assert.rejects(start(), /changed before dispatch/)
  await read()
  assert.equal((await start()).state, 'already_recorded')
  assert.deepEqual(tab.sent, [])
})

test('uncertain SSH inspection preserves the live screen and prevents dispatch through a restored route', async t => {
  const { tab, tools, read, send, cached } = sshRouteFixture(t, true)
  tools.terminalTasks.directSSHShell = async () => false
  tools.remoteProcess = async () => null
  tools.restoreTaskRoute = async () => cached()
  await assert.rejects(send(), /destination is unknown/)
  assert.equal((await read()).text, 'target$ ')
  assert.deepEqual(tab.sent, [])
})

test('a selected native SSH terminal cannot silently start a local task when tabId is omitted', async t => {
  const { start, tab } = sshRouteFixture(t, true)
  await assert.rejects(start(null), /explicit tabId/)
  assert.deepEqual(tab.sent, [])
})

test('SSH sharing the foreground group with the jump shell takes priority over a cached jump-host task', {
  skip: process.platform !== 'linux',
}, async t => {
  const { tools, tab, read, send, done, cached } = sshRouteFixture(t, true)
  const target = { pid: 312, tty: 'pts/1', started: '501', executable: '/usr/bin/ssh' }
  let connected = true
  tools.remoteProcess = async () => connected ? target : null
  tools.terminalTasks.executor = (_, ssh) => {
    assert.equal(ssh.host, 'gateway')
    return script => {
      assert.ok(script.includes('tabby_ssh_directory') && !script.includes('tmux'), 'only inspect the jump host')
      const stdout = spawnSync('/bin/sh', ['-c', [
        'cat() { case "$1" in /proc/*/comm) echo sshd-session ;; *) command cat "$@" ;; esac; }',
        'ps() { echo "' + process.pid + ' pts/1 42 42 bash $tabby_parent"; ' +
          (connected ? 'if [ "$1" != --ppid ]; then echo "312 pts/1 42 42 ssh ' + process.pid + '"; fi; ' : '') + '}',
        script,
      ].join('\n')], { encoding: 'utf8' })
      return { code: stdout.status, stdout: stdout.stdout, stderr: stdout.stderr }
    }
  }
  cached()
  assert.equal((await read()).execution, 'nested_ssh')
  assert.equal((await send()).execution, 'nested_ssh')
  done()
  connected = false
  await assert.rejects(send(), /destination changed/)
  assert.equal(tab.sent.length, 1)
})

test('a nested SSH login bypasses cached outer routes, releases the PTY on exit and never replays a named task', async t => {
  const { tab, tools, read, send, done, cached, app, tabId, start: named } = sshRouteFixture(t, true)
  app.openNewTabRaw = () => assert.fail('must not open a new tab')
  cached()
  tools.terminalTasks.directSSHShell = async () => false
  const hop = { pid: 22, tty: 'pts/1', started: '42', executable: '/usr/bin/ssh' }
  tools.remoteProcess = async () => hop
  const start = () => named(tabId, '/inner')
  await assert.rejects(start(), /Read a fresh/)
  assert.equal((await read()).text, 'target$ ')
  tab.session.middleware.outputToSession$.next('user input')
  await assert.rejects(start(), /Read a fresh/)
  await read()
  const result = await start()
  assert.equal(result.execution, 'nested_ssh')
  assert.equal(result.hostFingerprint, 'a'.repeat(64))
  assert.equal(result.cwd, '/inner')
  assert.equal((await start()).state, 'already_recorded')
  assert.equal((await read()).commandState, 'running')
  await assert.rejects(send('date'), /still owns/)
  await send('answer', 'stdin')
  assert.equal(tab.sent.length, 2)
  assert.equal(tab.sent[1], 'answer\r')
  done(7)
  assert.equal(tools.controls$.value.length, 0)
  assert.equal((await read()).exitCode, 7)
  assert.equal((await send('pwd')).execution, 'nested_ssh')
  done()
  tab.sendInput('manual')
  assert.equal(tab.sent.at(-1), 'manual')
  assert.equal(app.tabs.length, 1)
})

test('manual SSH accepts a Chinese task and terminal keys in the named split without probing, interrupting or routing a command', async t => {
  const modes = name => TAB_TOOLS[0].tools.find(tool => tool.name === name).inputSchema.properties.mode.enum
  assert.ok(modes('read_tab').includes('terminal'))
  for (const name of ['send_input', 'send_keys']) assert.ok(modes(name).includes('terminal_input'))
  const lines = ['Codex › ready']
  const target = new FakeTerminal('Linux', lines)
  target.children = [{ pid: 41, command: 'ssh' }]
  const local = new FakeTerminal('Local', ['local$ '])
  const split = new FakeSplit([local, target])
  const app = { tabs: [split], activeTab: split, tabsChanged$: new Subject(), activeTabChange$: new Subject() }
  const tools = new TabbyTabToolsService(app, new CodexTerminalOutputService(app))
  t.after(() => tools.ngOnDestroy())
  const context = { owner: 'sidebar', terminalContext: () => target, workspace: os.tmpdir(), preferTmux: true }
  const tabId = tools.attachmentTabId(target)
  const read = (mode = 'snapshot') => tools.call('read_tab', { tabId, mode, waitMs: 0 }, context)
  const send = (text, submit) => tools.call('send_input', { tabId, text, submit, mode: 'terminal_input' }, context)
  const key = key => tools.call('send_keys', { tabId, key }, context)
  assert.deepEqual((await read()).runningProcesses, ['ssh'])
  await assert.rejects(tools.call('attach_process', { tabId, expectedProcess: 'codex', purpose: 'task' }, context), /not running.*terminal_input/)
  const command = await tools.call('send_input', { tabId, text: 'do not interrupt', submit: true, foregroundTaskNeeded: false }, { ...context, preferTmux: false })
  assert.equal(command.blocked, true)
  assert.deepEqual(target.sent, [])
  target.session.getChildProcesses = () => assert.fail('must not inspect a process during direct input')
  tools.nestedSSH = tools.restoreTaskRoute = tools.remoteProcess = () => assert.fail('must not probe or route this input')
  tools.routedTasks.set(target, { fingerprint: tools.routeFingerprint(target, { ...context, terminalTaskScope: JSON.stringify(['sidebar', context.owner]) }),
    session: target.session, id: 'manual/outer' })
  target.frontend.xterm.modes = { bracketedPasteMode: true, applicationCursorKeysMode: true }
  const result = await send('请修复 macOS 下 tmux 路径探测问题\r\n然后运行测试', true)
  assert.equal(result.userInputLocked, true)
  assert.equal(result.submitted, true)
  assert.equal(result.mode, 'terminal_input')
  assert.deepEqual(target.sent, ['\x1b[200~请修复 macOS 下 tmux 路径探测问题\n然后运行测试\x1b[201~\r'])
  target.sendInput('manual typing while locked')
  await assert.rejects(send('duplicate', true), /fresh read_tab/)
  await assert.rejects(key('Enter'), /fresh read_tab/)
  await assert.rejects(tools.call('send_input', { tabId, text: 'bypass', mode: 'stdin' }, context), /fresh read_tab/)
  await assert.rejects(tools.call('send_input', { tabId, text: 'other command', submit: true }, context), /owns this tab/)
  lines[0] = 'Choose an option'
  assert.equal((await read()).text, lines[0])
  for (const [name, sequence] of [['Up', '\x1bOA'], ['Tab', '\t'], ['Escape', '\x1b'], ['Enter', '\r']]) {
    assert.equal((await key(name)).sent, true)
    assert.equal(target.sent.at(-1), sequence)
    await read('terminal')
  }
  assert.equal(target.sent.length, 5)
  assert.equal(target.sent.join('').includes('\x03'), false)
  assert.equal(target.session.open, true)
  assert.deepEqual(local.sent, [])
  assert.equal(split.getFocusedTab(), local)
  assert.equal((await tools.call('release_tab', { tabId }, context)).released, true)
  target.sendInput('back to user')
  assert.equal(target.sent.at(-1), 'back to user')
  assert.equal(tools.routedTasks.get(target).id, 'manual/outer')
})

test('direct input can start with a key on any writable terminal, with no process inspection or extra approval', async t => {
  const { terminal, tools, context, emit } = snapshotLatencyFixture(t)
  const tabId = tools.attachmentTabId(terminal)
  tools.processes = tools.remoteProcess = tools.nestedSSH = () => assert.fail('unexpected process authentication')
  const read = () => tools.call('read_tab', { tabId, mode: 'terminal', waitMs: 0 }, context)
  for (const type of ['local', 'ssh', 'serial', 'telnet']) {
    terminal.profile = { type }
    if (type === 'ssh') terminal.sshSession = { open: true }
    else delete terminal.sshSession
    await read()
    await tools.call('send_keys', { tabId, mode: 'terminal_input', key: 'Left' }, context)
    assert.equal(terminal.sent.at(-1), '\x1b[D')
    emit('ready for text')
    assert.match((await read()).text, /ready for text/)
    const result = await tools.call('send_input', { tabId, text: '中文 + ASCII', mode: 'terminal_input' }, context)
    assert.equal(result.submitted, false)
    assert.equal(terminal.sent.at(-1), '中文 + ASCII')
    await read()
    await tools.call('send_input', { tabId, text: '', submit: true, mode: 'terminal_input' }, context)
    assert.equal(terminal.sent.at(-1), '\r')
    tools.releaseOwner(context.owner)
  }
})

test('direct input respects ownership, read-only, cancellation and one fresh observation per write', async t => {
  const { terminal, tools, context, controller } = snapshotLatencyFixture(t)
  const tabId = tools.attachmentTabId(terminal)
  const read = () => tools.call('read_tab', { tabId, waitMs: 0 }, context)
  const send = (args = {}, caller = context) => tools.call('send_input', { tabId, mode: 'terminal_input', text: 'hello', ...args }, caller)
  await assert.rejects(send(), /fresh read_tab/)
  await read()
  await assert.rejects(send({}, { ...context, readOnly: true }), /只读/)
  await assert.rejects(send({}, { owner: 'other' }), /fresh read_tab/)
  await assert.rejects(send({}, { ...context, logScope: 'different' }), /fresh read_tab/)
  await assert.rejects(send({}, { ...context, beforeInput: () => { throw new Error('permission revoked') } }), /permission revoked/)
  await assert.rejects(tools.callTerminal('send_input', { mode: 'terminal_input', text: 'bad' }, terminal, context), /external/)
  for (const text of ['abc\x03', '\x1b[201~', '\x00', 'x'.repeat(10001)]) await assert.rejects(send({ text }), /plain text/)
  await assert.rejects(send({ submit: 'true' }), /boolean/)
  await assert.rejects(tools.call('send_keys', { mode: 'terminal_input', tabId, key: 'c', ctrl: true }, context), /Ctrl\+C/)
  assert.equal(tools.controls$.value.length, 0)
  const writes = await Promise.allSettled([send(), send()])
  assert.equal(writes.filter(result => result.status === 'fulfilled').length, 1)
  await read()
  await assert.rejects(send({}, { owner: 'other' }), /controlled/)
  await assert.rejects(tools.call('send_keys', { tabId, key: 'Enter' }, { ...context, readOnly: true }), /只读/)
  controller.abort()
  await assert.rejects(send(), /stopped/)
  tools.releaseOwner(context.owner)
  assert.deepEqual(terminal.sent, ['hello'])
  assert.equal(tools.controls$.value.length, 0)
})

test('a terminal snapshot cannot authorize a different session, profile, SSH connection, or intervening user input', async t => {
  const { terminal, tools, context } = snapshotLatencyFixture(t)
  const tabId = tools.attachmentTabId(terminal)
  const read = () => tools.call('read_tab', { tabId, mode: 'terminal', waitMs: 0 }, context)
  const send = () => tools.call('send_input', { tabId, text: 'once', mode: 'terminal_input', submit: true }, context)
  terminal.profile = { type: 'ssh', id: 'remote', options: { host: 'original' } }
  terminal.sshSession = { open: true }
  await read()
  terminal.profile.options.host = 'changed'
  await assert.rejects(send(), /fresh read_tab/)
  await read()
  await send()
  await read()
  terminal.sshSession = { open: true }
  await assert.rejects(send(), /fresh read_tab/)
  assert.equal(tools.getControl(context.owner), undefined)
  await read()
  terminal.session = { open: true, output$: new Subject(), middleware: { outputToSession$: new Subject() } }
  terminal.sessionChanged$.next(terminal.session)
  await assert.rejects(send(), /fresh read_tab/)
  await read()
  terminal.session.middleware.outputToSession$.next('user')
  await assert.rejects(send(), /fresh read_tab/)
  await read()
  await send()
  await read()
  terminal.session = { open: true, output$: new Subject() }
  terminal.sessionChanged$.next(terminal.session)
  await assert.rejects(send(), /fresh read_tab/)
  assert.equal(tools.getControl(context.owner), undefined)
  assert.deepEqual(terminal.sent, ['once\r', 'once\r'])
})

test('a guarded key checks the current screen without renewing a consumed direct input snapshot', async t => {
  const { terminal, tools, context, emit } = snapshotLatencyFixture(t)
  const tabId = tools.attachmentTabId(terminal)
  const read = () => tools.call('read_tab', { tabId, mode: 'terminal', waitMs: 0 }, context)
  const press = expectedObservation => tools.call('send_keys', { tabId, key: 'Down', mode: 'terminal_input', expectedObservation }, context)
  const previous = observationFingerprint(await read())
  emit('new options')
  await assert.rejects(press(previous), /交互现场/)
  assert.deepEqual(terminal.sent, [])
  await press(observationFingerprint(await read()))
  const current = observationFingerprint(await read())
  const pair = await Promise.allSettled([press(current), press(current)])
  assert.equal(pair.filter(x => x.status === 'fulfilled').length, 1)
  await assert.rejects(press(current), /fresh read_tab/)
  assert.deepEqual(terminal.sent, ['\x1b[B', '\x1b[B'])
})

test('direct input to an unbound tab preserves the output boundary before and after the action', async t => {
  const { terminal, tools, context, emit } = snapshotLatencyFixture(t)
  const caller = { ...context, terminalContext: () => undefined }
  const tabId = tools.attachmentTabId(terminal)
  const read = () => tools.call('read_tab', { tabId, mode: 'terminal', waitMs: 0 }, caller)
  emit('private history')
  assert.equal((await read()).text, '')
  await tools.call('send_input', { tabId, text: 'hello', submit: true, mode: 'terminal_input' }, caller)
  emit('task response')
  assert.equal((await read()).text, 'task response')
  await tools.call('release_tab', { tabId }, caller)
  emit('private user output')
  assert.equal((await read()).text, 'task response')
})
