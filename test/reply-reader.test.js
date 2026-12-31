const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')
const Module = require('node:module')

const load = Module._load
const extension = require.extensions['.ts']
const decorator = () => () => {}
Module._load = function (request, ...args) {
  if (request === '@angular/core') return {
    Component: decorator, Injectable: decorator, Input: decorator, Output: decorator, ViewChild: decorator,
    EventEmitter: class {}, ChangeDetectionStrategy: { OnPush: 0 },
  }
  if (['tabby-core', 'tabby-terminal', './codex.service', './terminal-output.service', './tab-tools', './agent-backend.service'].includes(request)) return {}
  if (request.endsWith('.css') || request.endsWith('.pug')) return ''
  return load.call(this, request, ...args)
}
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true },
}).outputText, filename)
const { fitReader, initialReader, resizeReader, wideReader } = require('../src/reply-reader-layout.ts')
const { CodexPanelComponent } = require('../src/codex-panel.component.ts')
const { ReplyReaderComponent } = require('../src/reply-reader.component.ts')
const { CodexSidebarService } = require('../src/sidebar.service.ts')
Module._load = load
require.extensions['.ts'] = extension

function panel (turns = []) {
  const client = { request: async method => {
    assert.equal(method, 'thread/read')
    return { thread: { turns } }
  } }
  const instance = new CodexPanelComponent({ store: { codexAgent: {} } }, { client }, { run: fn => fn() }, {}, {})
  instance.threadId = 'session'
  return instance
}

const reply = (id, text = 'Done') => ({ type: 'agentMessage', id, text })

test('live and restored reports keep explicit result and truncation labels separate from progress', async () => {
  for (const truncated of [false, true]) {
    const phase = truncated ? 'truncated' : 'final_answer'
    const items = [
      { ...reply('progress', 'Progress'), status: 'completed' },
      { type: 'commandExecution', id: 'check', command: 'read_tab' },
      { ...reply('answer', 'Report'), phase, status: truncated ? 'incomplete' : 'completed' },
    ]
    const p = panel([{ id: 'a', status: truncated ? 'failed' : 'completed', items }])
    const check = () => {
      assert.deepEqual(p.entries.map(entry => entry.id), ['progress', 'check', 'answer'])
      assert.equal(p.entries[0].replyPhase, undefined)
      assert.equal(p.entries[2].replyPhase, phase)
      assert.equal(p.entries[2].text, 'Report')
      assert.equal(p.entries[2].replyReady, !truncated)
    }
    for (const item of items) {
      if (item.text) p.handleEvent({ method: 'item/agentMessage/delta', params: { threadId: 'session', turnId: 'a', itemId: item.id, delta: item.text } })
      p.handleEvent({ method: 'item/completed', params: { threadId: 'session', turnId: 'a', item } })
    }
    check()
    await p.loadHistory()
    check()
  }
})

test('restored and legacy assistant messages are readable even while another turn is streaming', async () => {
  const p = panel([
    { id: 'legacy', items: [reply('short')] },
    { id: 'closed', status: 'completed', items: [reply('plan', '## Steps\n1. Check'), reply('blank', ' \n'),
      { id: 'user', type: 'userMessage', content: [] }, { id: 'think', type: 'reasoning', summary: ['Working'] },
      { id: 'tool', type: 'dynamicToolCall', tool: 'read' }] },
    { id: 'cancelled', status: 'interrupted', items: [reply('partial')] },
    { id: 'live', status: 'inProgress', items: [{ ...reply('earlier'), status: 'completed' }, reply('delta')] },
  ])
  await p.loadHistory()
  assert.equal(p.busy, true)
  assert.deepEqual(p.entries.filter(e => e.replyReady).map(e => e.id), ['short', 'plan', 'earlier'])
  p.handleEvent({ method: 'item/completed', params: { threadId: 'session', turnId: 'live', item: reply('delta', 'Complete') } })
  assert.equal(p.entries.at(-1).replyReady, true)
})

test('a stream becomes readable on completion, and a snapshot stays scoped to the original session and text', () => {
  const p = panel()
  const send = (method, data) => p.handleEvent({ method, params: { threadId: 'session', turnId: 'a', ...data } })
  send('item/agentMessage/delta', { itemId: 'one', delta: 'Text' })
  const item = p.entries[0]
  assert.equal(item.replyReady, false)
  send('item/completed', { item: reply('one', '') })
  assert.equal(item.text, 'Text')
  assert.equal(item.replyReady, true)
  p.setReading(item)
  assert.equal(p.isReading({ ...item }), true)
  for (const changes of [{ sourceThreadId: 'inherited' }, { turnId: 'b' }, { text: 'Different' }, { id: 'two' }]) {
    assert.equal(p.isReading({ ...item, ...changes }), false)
  }
  p.threadId = 'other'
  assert.equal(p.readerButton(), undefined)
  p.threadId = 'session'
  p.profileId = 'other'
  assert.equal(p.isReading(item), false)
  p.profileId = ''
  send('item/agentMessage/delta', { itemId: 'one', delta: ' changed' })
  assert.equal(p.isReading(item), false)
  assert.equal(item.replyReady, false)
})

test('one independent reader spans the workspace, survives hiding, and releases old snapshots on replacement and teardown', () => {
  const active = [], destroyed = []
  const service = new CodexSidebarService({
    attachView: view => active.push(view), detachView: view => active.splice(active.indexOf(view), 1),
  }, { resolveComponentFactory: () => ({ create: () => ({
    instance: { reveal () { this.revealed = true } }, hostView: {}, changeDetectorRef: { detectChanges () {} },
    location: { nativeElement: { remove () {} } }, destroy () { destroyed.push(this.instance.text) },
  }) }) }, {})
  let mounted = 0
  service.workspace = { appendChild () { mounted++ }, querySelector: () => null, remove () {} }
  service.host = { hidden: false, remove () {} }
  const p = panel(), other = panel()
  const item = { id: 'one', kind: 'agent', replyReady: true, text: 'First' }
  p.entries = [item]
  other.entries = [{ ...item, text: 'Second' }]
  service.openReader('a', p, { ...item })
  assert.equal(active.length, 0)
  service.openReader('a', p, item)
  service.hide()
  assert.equal(active.length, 1)
  service.openReader('a', p, item)
  assert.equal(service.reader.view.instance.revealed, true)
  assert.equal(mounted, 1)
  item.text = 'Updated'
  assert.equal(service.reader.view.instance.text, 'First')
  assert.equal(service.reader.view.instance.locate(), false)
  service.openReader('b', other, other.entries[0])
  assert.equal(active.length, 1)
  assert.equal(mounted, 2)
  assert.equal(p.reading, undefined)
  service.ngOnDestroy()
  assert.equal(active.length, 0)
  assert.deepEqual(destroyed, ['First', 'Second'])
  assert.equal(other.reading, undefined)
})

test('reader layout uses the entire workspace, including across the sidebar, with in-place collapse and bounded resizing', () => {
  const space = { width: 1366, height: 750 }
  const normal = initialReader(space, 2000)
  assert.ok(normal.x > 420 && normal.width > 420)
  assert.ok(initialReader(space, 170, true).height < normal.height)
  const moved = fitReader(space, { ...normal, x: 220 })
  const wide = wideReader(space, moved)
  assert.ok(wide.x < 420 && wide.width > 1100)
  assert.deepEqual(fitReader(space, moved, true), { ...moved, height: 44 })
  const resized = resizeReader(space, moved, 5000, 5000)
  assert.equal(resized.x, moved.x)
  assert.ok(resized.x + resized.width <= space.width)
  for (const width of [256, 320, 480, 800, 1366]) {
    for (const height of [150, 450, 820]) {
      const rect = fitReader({ width, height }, { ...resized, x: -900, y: 9000 })
      assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= height)
    }
  }
})

test('unfinished restored text becomes readable only on successful completion of its own turn', async () => {
  const turns = [
    { id: 'before', status: 'interrupted', items: [reply('cancelled')] },
    { id: 'active', status: 'inProgress', items: [reply('snapshot')] },
  ]
  for (const completed of [false, true]) {
    const p = panel(turns)
    await p.loadHistory()
    assert.ok(p.entries.every(entry => !entry.replyReady))
    p.finishActivities(completed ? 'active' : undefined)
    assert.equal(p.entries[0].replyReady, false)
    assert.equal(p.entries[1].replyReady, completed)
  }
})

test('asynchronous Markdown headings enter the Angular zone and teardown disconnects the observer', t => {
  let observe, disconnected = false, marked = 0, inside = true
  const previous = global.ResizeObserver
  t.after(() => { global.ResizeObserver = previous })
  global.ResizeObserver = class {
    constructor (fn) { observe = fn }
    observe () {}
    disconnect () { disconnected = true }
  }
  const zone = { run: fn => { inside = true; fn(); inside = false }, runOutsideAngular: fn => { inside = false; fn() } }
  const host = { nativeElement: { clientWidth: 1280, clientHeight: 720, addEventListener () {}, removeEventListener () {} } }
  const reader = new ReplyReaderComponent(host, { markForCheck () { assert.ok(inside); marked++ } }, {}, zone)
  reader.frame = { nativeElement: { style: {} } }
  reader.body = { nativeElement: { focus () {} } }
  reader.paper = { nativeElement: { offsetHeight: 500, querySelectorAll: () => [{ textContent: 'Plan' }, { textContent: 'Result' }] } }
  reader.ngAfterViewInit()
  observe()
  observe()
  assert.deepEqual(reader.chapters, ['Plan', 'Result'])
  assert.equal(marked, 1)
  reader.ngOnDestroy()
  observe()
  assert.ok(disconnected)
  assert.equal(marked, 1)
})
