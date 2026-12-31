import type { AppService, BaseTabComponent } from 'tabby-core'
import type { TerminalTaskObservation } from './terminal-tasks'
import { BehaviorSubject, Subscription } from 'rxjs'
import { TerminalTextFilter } from './terminal-stream'
import { redactMemory } from './task-memory'

export interface TaskScreen {
  title: string
  history: { command?: string; output: string }[]
  command?: string
  host?: string
  cwd?: string
  output: string
  running: boolean
  fullScreen?: boolean
  exitCode?: number | null
  unavailable?: boolean
  startedAt: number
}

interface View {
  tab: BaseTabComponent
  // A private routed shell can outlive control of its source tab. A released
  // route (null) still streams progress. Independent tasks have no route owner.
  routeOwner?: string | null
  screen?: BehaviorSubject<TaskScreen>
  monitor?: AbortController
  inline?: boolean
  unmount?: () => void
  closed: Subscription
}

interface Launch {
  workspace: string
  routeOwner?: string
  id: string
  title: string
  command?: string
  source?: BaseTabComponent
  existingPane?: BaseTabComponent
  initial?: TerminalTaskObservation
}

const clean = (text: string) => new TerminalTextFilter().feed(text).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')

// A foreground view observes the guarded task channel without attaching a
// writable client, displacing a user, or taking ownership of the source PTY.
export class TerminalTaskViews {
  private views = new Map<string, View>()
  private destroyed = false

  constructor (
    private app: AppService,
    private open: (screen: BehaviorSubject<TaskScreen>) => BaseTabComponent,
    private read: (workspace: string, id: string, signal: AbortSignal) => Promise<TerminalTaskObservation>,
    private refreshBadges: () => void,
    private mount?: (tab: BaseTabComponent, screen: BehaviorSubject<TaskScreen>, dismiss: () => void) => () => void,
  ) {}

  * runningTabs (): IterableIterator<BaseTabComponent> {
    for (const view of this.views.values()) if (view.monitor && view.routeOwner !== null) yield view.tab
  }

  releaseRoutes (owner: string, target?: { workspace: string; id: string }): void {
    const key = target && JSON.stringify([target.workspace, target.id])
    let changed = false
    for (const [id, view] of this.views) {
      if (view.routeOwner !== owner || (key && id !== key)) continue
      view.routeOwner = null
      changed = true
    }
    if (changed) this.refreshBadges()
  }

  show ({ workspace, id, title, command, source, existingPane, initial, routeOwner }: Launch): void {
    if (this.destroyed) return
    const key = JSON.stringify([workspace, id])
    let saved = this.views.get(key)
    if (source && saved?.inline && saved.tab !== source) {
      this.remove(key)
      saved = undefined
    }
    const previous = saved?.screen?.value
    const history = previous && !initial && !previous.unavailable
      ? [...previous.history, { command: previous.command, output: previous.output.slice(-4000) }].slice(-5) : []
    const screen: TaskScreen = {
      history, title: clean(title), command: command && redactMemory(clean(command), 2000),
      output: '', running: true, startedAt: initial?.createdAt || Date.now(),
    }
    if (!saved) {
      const stream = existingPane ? undefined : new BehaviorSubject(screen)
      const tab = existingPane || source || this.open(stream!)
      saved = { tab, screen: stream, inline: !!source, closed: new Subscription() }
      this.views.set(key, saved)
      saved.closed.add(tab.destroyed$?.subscribe(() => this.remove(key)))
    }
    const view = saved
    if (view.inline && view.screen && !view.unmount) {
      // Only one panel per terminal. Other tasks keep running and retain their badges.
      for (const [otherKey, other] of this.views) {
        if (other === view || other.tab !== view.tab) continue
        if (other.inline && !other.monitor) this.remove(otherKey)
        else this.dismiss(other)
      }
      view.unmount = this.mount?.(view.tab, view.screen, () => this.dismiss(view))
    }
    const target = view.tab.topmostParent || view.tab
    if (this.app.activeTab !== target) this.app.selectTab(target)
    if (target !== view.tab && 'focus' in target && typeof target.focus === 'function') target.focus(view.tab)
    if (initial && view.monitor) return
    if (!initial) view.routeOwner = routeOwner
    view.monitor?.abort()
    const monitor = view.monitor = new AbortController()
    view.screen?.next(screen)
    this.refreshBadges()

    const update = async (snapshot?: TerminalTaskObservation) => {
      let frame: TaskScreen
      try {
        const current = snapshot || await this.read(workspace, id, monitor.signal)
        if (monitor.signal.aborted) return
        if (current.state !== 'running' && current.state !== 'exited' ||
            current.managedShell && current.commandOwner !== id) throw new Error('Task unavailable')
        const exitCode = current.commandExit ?? current.exitCode
        frame = { ...screen, cwd: current.paneCwd || current.cwd, host: current.ssh?.host,
          output: clean(current.output), fullScreen: current.fullScreen, exitCode, running: current.state === 'running' &&
            (!current.managedShell || !!current.pending && current.commandExit === undefined) }
      } catch {
        if (monitor.signal.aborted) return
        frame = { ...screen, unavailable: true, running: false }
      }
      if (view.screen) {
        const { command, history } = view.screen.value
        view.screen.next({ ...frame, command, history })
      }
      if (!frame.running) {
        view.monitor = undefined
        this.refreshBadges()
        if (!view.screen) this.remove(key)
        return
      }
      const active = this.app.activeTab === (view.tab.topmostParent || view.tab)
      timer = setTimeout(() => void update(), active ? (frame.host ? 750 : 400) : 2000)
      timer.unref?.()
    }
    let timer: ReturnType<typeof setTimeout>
    monitor.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    void update(initial)
  }

  hideCommands (): void {
    for (const { screen } of this.views.values()) {
      if (screen) screen.next({ ...screen.value, command: undefined, history: screen.value.history.map(({ output }) => ({ output })) })
    }
  }

  private dismiss (view: View): void {
    view.unmount?.()
    view.unmount = undefined
  }

  hideIn (tab: BaseTabComponent): void {
    for (const view of this.views.values()) if (view.tab === tab) this.dismiss(view)
  }

  detach (tab: BaseTabComponent): void {
    for (const [key, view] of this.views) if (view.tab === tab) this.remove(key)
  }

  private remove (key: string): void {
    const view = this.views.get(key)
    if (!view) return
    this.views.delete(key)
    view.monitor?.abort()
    this.dismiss(view)
    view.closed.unsubscribe()
    view.screen?.complete()
    this.refreshBadges()
  }

  destroy (): void {
    this.destroyed = true
    for (const key of this.views.keys()) this.remove(key)
  }
}
