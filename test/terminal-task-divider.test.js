const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')

const previous = require.extensions['.ts']
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 } }).outputText
  module._compile(output, filename)
}
const { mountTaskDivider } = require('../src/terminal-task-divider.ts')
require.extensions['.ts'] = previous

function pane (storage = new Map()) {
  let height = 600
  let update, captured
  const top = 70
  const margin = 15
  const attrs = {}
  const observers = new Set()
  global.window = { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } }
  global.getComputedStyle = () => ({ marginTop: margin + 'px', marginBottom: margin + 'px' })
  global.ResizeObserver = class {
    constructor (callback) { update = callback }
    observe (el) { observers.add(el) }
    disconnect () { observers.clear() }
  }
  const terminal = {}
  const parent = { getBoundingClientRect: () => ({ bottom: top + height + 2 * margin }) }
  const style = {}
  const size = () => parseFloat(style.flexBasis)
  const panel = { parentElement: parent, style, getBoundingClientRect: () => ({ top, bottom: top + size(), height: size() }) }
  const handle = Object.assign(new EventTarget(), {
    classList: { add () {}, remove () {} },
    setAttribute (name, value) { attrs[name] = value },
    setPointerCapture (id) { captured = id },
    hasPointerCapture (id) { return captured === id },
    releasePointerCapture (id) { assert.equal(id, captured); captured = undefined },
  })
  const dispose = mountTaskDivider(panel, terminal, handle)
  const fire = (type, fields = {}) => handle.dispatchEvent(Object.assign(new Event(type, { cancelable: true }),
    { pointerId: 3, button: 0, isPrimary: true, clientY: top + size() - 3 }, fields))
  return { size, attrs, fire, dispose, observers, captured: () => captured, resize (value) { height = value; update() } }
}

test('drag tracks the original grab point, ignores other pointers and persists the ratio', () => {
  const storage = new Map()
  const p = pane(storage)
  assert.equal(p.size(), 288)
  p.fire('pointerdown', { button: 2 })
  assert.equal(p.captured(), undefined)
  assert.equal(p.fire('pointerdown'), false)
  assert.equal(p.captured(), 3)
  p.fire('pointermove', { pointerId: 4, clientY: 81 })
  assert.equal(p.size(), 288)
  p.fire('pointermove', { clientY: 427 })
  assert.equal(p.size(), 360)
  assert.equal(p.attrs['aria-valuenow'], '360')
  p.fire('pointerup')
  assert.equal(p.captured(), undefined)
  p.fire('pointermove', { clientY: 300 })
  assert.equal(p.size(), 360)
  p.resize(400)
  assert.equal(p.size(), 240)
  p.dispose()
  const next = pane(storage)
  assert.equal(next.size(), 360)
  next.fire('dblclick')
  assert.equal(next.size(), 288)
  next.dispose()
})

test('keyboard and window resize keep both panes visible below the toolbar, excluding terminal margins', () => {
  const p = pane()
  assert.equal(p.fire('keydown', { key: 'ArrowUp' }), false)
  assert.equal(p.size(), 272)
  p.fire('keydown', { key: 'ArrowDown', shiftKey: true })
  assert.equal(p.size(), 320)
  p.fire('keydown', { key: 'Home' })
  assert.equal(p.size(), 96)
  p.fire('keydown', { key: 'End' })
  assert.equal(p.size(), 516)
  p.resize(150)
  assert.equal(p.size(), 90)
  assert.equal(p.attrs['aria-valuemin'], '60')
  assert.equal(p.attrs['aria-valuemax'], '90')
  p.resize(600)
  assert.equal(p.size(), 516)
  p.dispose()
})

test('cancellation, loss of capture and closing the pane stop the drag', () => {
  const p = pane()
  for (const end of ['pointercancel', 'lostpointercapture']) {
    p.fire('pointerdown')
    p.fire(end)
    p.fire('pointermove', { clientY: 400 })
    assert.equal(p.size(), 288)
  }
  p.fire('pointerdown')
  p.dispose()
  assert.equal(p.observers.size, 0)
  assert.equal(p.captured(), undefined)
  p.fire('pointermove', { clientY: 400 })
  p.fire('keydown', { key: 'End' })
  assert.equal(p.size(), 288)
})
