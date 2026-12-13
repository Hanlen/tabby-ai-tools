const HEIGHT_KEY = 'tabbyAiTaskHeightRatio'
const DEFAULT_RATIO = 0.48

/** Resize the inline task only. The terminal's own resize observer fits its PTY. */
export function mountTaskDivider (panel: HTMLElement, terminal: Element, handle: HTMLElement): () => void {
  const parent = panel.parentElement!
  let ratio = DEFAULT_RATIO
  let drag: { id: number; offset: number } | undefined
  try {
    const saved = Number(window.localStorage.getItem(HEIGHT_KEY))
    if (saved > 0 && saved < 1) ratio = saved
  } catch { /* Storage may be unavailable. */ }

  function save (): void {
    try { window.localStorage.setItem(HEIGHT_KEY, String(ratio)) } catch { /* Keep this pane's ratio. */ }
  }

  function layout (requestedHeight?: number): void {
    // Exclude the toolbar and Tabby's configurable margins around xterm.
    const style = getComputedStyle(terminal)
    const margins = parseFloat(style.marginTop) + parseFloat(style.marginBottom)
    const available = Math.floor(parent.getBoundingClientRect().bottom - panel.getBoundingClientRect().top - margins)
    if (available <= 0) return
    const min = Math.min(96, Math.floor(available * 0.4))
    const max = available - Math.min(84, Math.floor(available * 0.4))
    const height = Math.max(min, Math.min(max, Math.round(requestedHeight ?? ratio * available)))
    if (requestedHeight !== undefined) ratio = height / available
    const basis = height + 'px'
    if (panel.style.flexBasis !== basis) panel.style.flexBasis = basis
    handle.setAttribute('aria-valuemin', String(min))
    handle.setAttribute('aria-valuemax', String(max))
    handle.setAttribute('aria-valuenow', String(height))
  }

  const events = new AbortController()
  const options = { signal: events.signal }
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || drag) return
    event.preventDefault()
    event.stopPropagation()
    handle.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId, offset: event.clientY - panel.getBoundingClientRect().bottom }
    handle.classList.add('dragging')
  }, options)
  handle.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return
    layout(event.clientY - drag.offset - panel.getBoundingClientRect().top)
  }, options)
  function finish (event: PointerEvent): void {
    if (drag?.id !== event.pointerId) return
    drag = undefined
    handle.classList.remove('dragging')
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId)
    save()
  }
  handle.addEventListener('pointerup', finish, options)
  handle.addEventListener('pointercancel', finish, options)
  handle.addEventListener('lostpointercapture', finish, options)
  handle.addEventListener('dblclick', () => {
    ratio = DEFAULT_RATIO
    layout()
    save()
  }, options)
  handle.addEventListener('keydown', event => {
    const height = panel.getBoundingClientRect().height
    const step = event.shiftKey ? 48 : 16
    switch (event.key) {
      case 'ArrowUp': layout(height - step); break
      case 'ArrowDown': layout(height + step); break
      case 'Home': layout(0); break
      case 'End': layout(Infinity); break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    save()
  }, options)

  const observer = new ResizeObserver(() => layout())
  observer.observe(parent)
  observer.observe(terminal)
  layout()
  return () => {
    observer.disconnect()
    events.abort()
    if (drag && handle.hasPointerCapture(drag.id)) handle.releasePointerCapture(drag.id)
  }
}
