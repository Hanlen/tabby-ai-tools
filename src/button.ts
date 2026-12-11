import { Injectable, OnDestroy } from '@angular/core'
import { AppService, ConfigService, NotificationsService, SplitTabComponent, ToolbarButton, ToolbarButtonProvider } from 'tabby-core'
import { asyncScheduler, combineLatest, observeOn, Subscription, take } from 'rxjs'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { BaseTerminalTabComponent } from 'tabby-terminal'
import { CodexSidebarService } from './sidebar.service'
import { translate } from './i18n'
import { isWorkBuddyLoginTerminal } from './workbuddy-profile'
import { TERMINAL_CONTEXT_TOOLBAR_ICON } from './tabby-operations'
import { ROBOT_PATH } from './robot-icon'

@Injectable()
export class CodexToolbarButtonProvider extends ToolbarButtonProvider implements OnDestroy {
  private readonly startup: Subscription
  private destroyed = false

  constructor (private app: AppService, private config: ConfigService, private sidebar: CodexSidebarService, private notifications: NotificationsService) {
    super()
    // Defer until Tabby has rendered its ready state so the sidebar can mount.
    this.startup = combineLatest([this.config.ready$, this.app.ready$]).pipe(
      take(1),
      observeOn(asyncScheduler),
    ).subscribe(() => {
      if (this.config.store.codexAgent.openOnStartup !== false && !this.sidebar.isVisible) {
        void this.open(false).catch(error => console.error('Could not open AI Tools sidebar on startup:', error))
      }
    })
  }

  provide (): ToolbarButton[] {
    return [{ icon: `<svg class="${TERMINAL_CONTEXT_TOOLBAR_ICON}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="${ROBOT_PATH}"/></svg>`, title: 'AI Tools', weight: 8, click: () => { void this.open().catch(error => console.error("Could not open Codex sidebar:", error)) } }]
  }

  private async open (bindTerminal = true): Promise<void> {
    const configured = String(this.config.store.codexAgent.cwd || '').trim()
    let cwd = configured || os.homedir()
    const current = this.app.activeTab
    const active = current instanceof SplitTabComponent ? current.getFocusedTab() : current
    const sourceTerminal = active instanceof BaseTerminalTabComponent && !isWorkBuddyLoginTerminal(active) ? active : undefined
    if (!configured) {
      try {
        const possible = await sourceTerminal?.session?.getWorkingDirectory()
        if (possible && fs.existsSync(possible) && fs.statSync(possible).isDirectory()) cwd = possible
      } catch { /* The terminal may have closed while its directory was queried. */ }
    }
    cwd = path.resolve(cwd)
    if (this.destroyed) return
    try { this.sidebar.show(cwd, bindTerminal ? sourceTerminal : undefined) } catch (error: any) {
      this.notifications.error(translate('无法打开 AI Tools 侧栏'), translate(error?.message || error))
      throw error
    }
  }

  ngOnDestroy (): void {
    this.destroyed = true
    this.startup.unsubscribe()
  }
}
