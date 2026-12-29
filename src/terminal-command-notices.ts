import type { BaseTabComponent } from 'tabby-core'
import { onLanguageChange, translate } from './i18n'
import { redactMemory } from './task-memory'
import { TerminalTextFilter } from './terminal-stream'

interface CommandNotice {
  token: object
  label: HTMLElement
  element: HTMLElement
  timeout?: ReturnType<typeof setTimeout>
}

export class TerminalCommandNotices {
  private readonly entries = new Map<BaseTabComponent, CommandNotice>()
  private readonly stopLanguageUpdates = onLanguageChange(() => {
    for (const entry of this.entries.values()) entry.label.textContent = translate('AI 提交的命令')
  })

  show (tab: BaseTabComponent, token: object, command: string, active: boolean): void {
    const roots: Node[] = (tab.hostView as any)?.rootNodes || []
    const host = roots.map(root => (root as Element).querySelector?.(':scope > .content')).find(node => !!node)
    if (!host) return
    const doc = host.ownerDocument
    const text = redactMemory(new TerminalTextFilter().feed(command).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ''), 1000).trimEnd()
    if (!text) return

    if (!doc.getElementById('tabby-ai-terminal-command-style')) {
      const style = doc.createElement('style')
      style.id = 'tabby-ai-terminal-command-style'
      style.textContent = require('./terminal-command-notices.css')
      doc.head.appendChild(style)
    }
    const element = doc.createElement('div')
    element.className = 'tabby-ai-terminal-command'
    element.setAttribute('role', 'status')
    const label = doc.createElement('strong')
    label.textContent = translate('AI 提交的命令')
    const code = doc.createElement('code')
    code.dir = 'ltr'
    code.textContent = text
    element.append(label, code)
    this.remove(tab)
    host.appendChild(element)
    this.entries.set(tab, { token, label, element })
    if (!active) this.finish(tab, token)
  }

  finish (tab: BaseTabComponent, token: object): void {
    const entry = this.entries.get(tab)
    if (!entry || entry.token !== token || entry.timeout) return
    entry.timeout = setTimeout(() => this.remove(tab), 5000)
    entry.timeout.unref?.()
  }

  remove (tab: BaseTabComponent): void {
    const entry = this.entries.get(tab)
    if (!entry) return
    clearTimeout(entry.timeout)
    entry.element.remove()
    this.entries.delete(tab)
  }

  clear (): void { for (const tab of this.entries.keys()) this.remove(tab) }

  destroy (): void {
    this.stopLanguageUpdates()
    this.clear()
  }
}
