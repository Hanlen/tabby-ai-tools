import type { BaseTabComponent } from 'tabby-core'
import { onLanguageChange, translate } from './i18n'
import { ROBOT_PATH } from './robot-icon'

const SVG_NS = 'http://www.w3.org/2000/svg'

export class TerminalTabLockBadges {
  private readonly badges = new Map<BaseTabComponent, SVGSVGElement>()
  private style?: HTMLStyleElement
  private container: Element | null = null
  private strip: Element | null = null
  private observer?: MutationObserver
  private queued = false
  private destroyed = false
  private readonly stopLanguageUpdates = onLanguageChange(() => {
    for (const badge of this.badges.values()) badge.setAttribute('aria-label', translate('AI 正在控制终端输入'))
  })

  constructor (private tabs: () => readonly BaseTabComponent[], private lockedPanes: () => Iterable<BaseTabComponent>) {}

  refresh (): void {
    if (this.queued || this.destroyed || typeof document === 'undefined') return
    const doc = document
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      if (!this.destroyed) this.render(doc)
    })
  }

  private render (doc: Document): void {
    const tabs = this.tabs()
    const locked = new Set(Array.from(this.lockedPanes(), pane => pane.topmostParent ?? pane).filter(tab => tabs.includes(tab)))
    for (const [tab, badge] of this.badges) {
      if (!locked.has(tab)) {
        badge.remove()
        this.badges.delete(tab)
      }
    }
    if (!locked.size) {
      this.observe(null, null)
      return
    }

    const strip = doc.querySelector?.('app-root .tab-bar > .tabs') ?? null
    const container = strip?.parentElement?.parentElement ??
      doc.querySelector?.('app-root > .content, app-root > .window > .content, app-root .codex-agent-workspace > .content') ??
      doc.querySelector?.('app-root') ?? null
    this.observe(container, strip)
    if (!strip || strip.querySelector('.cdk-drag-placeholder')) return

    // Tabby renders a header for each top-level tab in app.tabs order.
    const headers = Array.from(strip.querySelectorAll(':scope > tab-header'))
    if (headers.length !== tabs.length) return
    for (const [index, tab] of tabs.entries()) {
      if (!locked.has(tab)) continue
      const header = headers[index]
      const name = header.querySelector(':scope > .name')
      if (!name) continue
      const badge = this.badges.get(tab) ?? this.createBadge(header.ownerDocument)
      this.badges.set(tab, badge)
      if (badge.parentElement !== header || badge.nextElementSibling !== name) header.insertBefore(badge, name)
    }
  }

  private observe (container: Element | null, strip: Element | null): void {
    if (container === this.container && strip === this.strip) return
    this.observer?.disconnect()
    this.container = container
    this.strip = strip
    const Observer = container?.ownerDocument.defaultView?.MutationObserver
    this.observer = Observer ? new Observer(() => this.refresh()) : undefined
    if (container) this.observer?.observe(container, { childList: true })
    if (strip?.parentElement) this.observer?.observe(strip.parentElement, { childList: true })
    if (strip) this.observer?.observe(strip, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
  }

  private createBadge (doc: Document): SVGSVGElement {
    if (!this.style) {
      this.style = doc.createElement('style')
      this.style.textContent = require('./terminal-tab-lock-badges.css')
      doc.head.appendChild(this.style)
    }
    const badge = doc.createElementNS(SVG_NS, 'svg')
    badge.setAttribute('class', 'tabby-ai-terminal-lock-badge')
    badge.setAttribute('viewBox', '0 0 24 24')
    badge.setAttribute('width', '16')
    badge.setAttribute('height', '16')
    badge.setAttribute('role', 'img')
    badge.setAttribute('aria-label', translate('AI 正在控制终端输入'))
    badge.setAttribute('focusable', 'false')
    const path = doc.createElementNS(SVG_NS, 'path')
    path.setAttribute('fill', 'currentColor')
    path.setAttribute('d', ROBOT_PATH)
    badge.append(path)
    return badge
  }

  destroy (): void {
    this.destroyed = true
    this.stopLanguageUpdates()
    this.observe(null, null)
    for (const badge of this.badges.values()) badge.remove()
    this.badges.clear()
    this.style?.remove()
  }
}
