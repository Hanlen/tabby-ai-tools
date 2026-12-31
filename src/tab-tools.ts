import { Injectable, Injector, OnDestroy } from '@angular/core'
import { AppService, BaseTabComponent, SplitTabComponent, PlatformService, ConfigService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'
import { BehaviorSubject, Subscription } from 'rxjs'
import { CodexTerminalOutputService } from './terminal-output.service'
import { TabbyCapabilitiesService } from './tabby-capabilities.service'
import * as os from 'os'
import * as path from 'path'
import { StreamTokens } from './terminal-stream'
import { TerminalLogStore } from './terminal-log-store'
import { isIP } from 'net'
import { WorkflowTarget, redactMemory, observationFingerprint } from './task-memory'
import { SudoWorkflowLease } from './sudo-workflow'
import { TABBY_MUTATIONS, TABBY_OPERATIONS, TERMINAL_CONTEXT_TOOLBAR_ICON } from './tabby-operations'
import { matchesProcess, terminalKeySequence, terminalInteractionState } from './terminal-keys'
import { AttachmentTransferService } from './attachment-transfer.service'
import { AttachmentError } from './attachments'
import { TransferTarget } from './attachment-transport'
import { runAttachmentPty } from './attachment-pty'
import { RemoteProcessIdentity, verifyRemoteProcess } from './remote-process'
import { isWorkBuddyLoginTerminal } from './workbuddy-profile'
import { TERMINAL_INPUT_MAX_LENGTH } from './terminal-limits'
import { createHash, randomBytes } from 'crypto'
import { mcpSftpTransfer, mcpSshExec } from './mcp-ssh'
import { TerminalCommandNotices } from './terminal-command-notices'
import { prefixShellCommand, shellLine, ShellLine } from './terminal-command-line'
import { idleHopPrompt } from './terminal-hop'
import { isSSHClient, localSSH } from './local-ssh'
import { TerminalTaskViews } from './terminal-task-views'
import { TerminalTabLockBadges } from './terminal-tab-lock-badges'
import { TerminalTasks, TerminalTaskObservation, TerminalTaskSSH } from './terminal-tasks'
import type { ExistingTmuxPane, TerminalRouteProbe } from './terminal-task-route'
import { activeRun, ScheduledTaskStore } from './scheduled-tasks'

export interface ControlledTab { tabId: string; title: string; owner: string; command: string; startedAt: number }
export interface TabToolContext {
  owner: string
  logScope?: string
  signal?: AbortSignal
  readOnly?: boolean
  sudoLease?: boolean
  beforeInput?: () => void
  allowTakeover?: boolean
  onInput?: () => void
  workspace?: string
  scheduledRunId?: string
  terminalTaskScope?: string
  preferTmux?: boolean
  /** An internal observation check must not count as the caller's next read. */
  recheckingInput?: boolean
  /** A fresh shell-integration prompt is required in this exact session. */
  verifiedShell?: BaseTerminalTabComponent<any>['session']
  /** Default pane for this turn. Only the sidebar grants per-read binding. */
  terminalContext?: () => BaseTerminalTabComponent<any> | undefined
  canBindTerminal?: () => boolean
}

interface TaskOutput {
  owner: string
  scope: string
  stream: string
  session: BaseTerminalTabComponent<any>['session']
  start: number
  end?: number
  attached: boolean
  startedInAlternateScreen: boolean
}

interface TerminalTarget {
  session: BaseTerminalTabComponent<any>['session']
  stream?: string
  ssh?: unknown
  profile: string
}

function profileTarget (tab: BaseTerminalTabComponent<any>): unknown[] {
  const profile = tab.profile as any
  const options = profile?.options || {}
  return [profile?.type, profile?.id, options.host, options.port, options.user || options.username]
}

type SSHHop = string | RemoteProcessIdentity

function sameSSHClient (left: SSHHop, right?: SSHHop | null): boolean {
  if (typeof left === 'string') return left === right
  return !!right && typeof right !== 'string' && left.pid === right.pid && left.tty === right.tty &&
    left.started === right.started && left.executable === right.executable
}

interface ControlState extends ControlledTab {
  tab: BaseTerminalTabComponent<any>
  originalSendInput: BaseTerminalTabComponent<any>['sendInput']
  allowInput: boolean
  session: BaseTerminalTabComponent<any>['session']
  emptyChecks: number
  observedProcess: boolean
  observedCursor: number
  completion?: 'running' | 'ended' | 'prompt'
  exitObservation?: { marker?: string; exitCode?: number; complete: (code: number | null) => void }
  automaticCompletion: boolean
  /** Only the original shell with tmux explicitly off keeps ownership across commands. */
  shellTask?: {
    phase: 'preparing' | 'sent' | 'ready'
    start: number
    observed?: { cursor: number; prompt: string }
  }
  subscriptions: Subscription
  hopMarker?: string
  localHop?: string
  hopReceipt?: (output: string) => void
  expectedProcess?: string
  remoteProcess?: RemoteProcessIdentity
  directTarget?: TerminalTarget
  timer?: ReturnType<typeof setTimeout>
}

export { TAB_TOOLS } from './tab-tool-definitions'

@Injectable()
export class TabbyTabToolsService implements OnDestroy {
  readonly controls$ = new BehaviorSubject<ControlledTab[]>([])
  private readonly commandNotices = new TerminalCommandNotices()
  private streamTokens = new StreamTokens()
  private logs?: TerminalLogStore
  private terminalTasks?: TerminalTasks
  private taskSchedules?: ScheduledTaskStore
  private routedTasks = new WeakMap<BaseTerminalTabComponent<any>, {
    fingerprint: string
    id: string
    session: BaseTerminalTabComponent<any>['session']
    existing?: ExistingTmuxPane
    needsRead?: boolean
    observation?: string
  }>()
  private observedHops = new WeakMap<BaseTerminalTabComponent<any>, { session: TerminalTarget['session']; owner: string; hop: SSHHop }>()
  private hopSnapshots = new WeakMap<BaseTerminalTabComponent<any>, { session: any; owner: string; cursor: number }>()
  private terminalSnapshots = new WeakMap<BaseTerminalTabComponent<any>, { owner: string; scope?: string; target: TerminalTarget; cursor: number }>()
  private hopExits = new WeakMap<BaseTerminalTabComponent<any>, { session: any; owner: string; code: number }>()
  private shellIntegration = new WeakMap<BaseTerminalTabComponent<any>, 'busy' | 'prompt'>()
  private routingTabs = new WeakSet<BaseTerminalTabComponent<any>>()
  private captures = new Map<string, { owner: string; tab: BaseTerminalTabComponent<any>; stream: string; logId: string; canCapture: () => boolean }>()
  private taskOutputs = new WeakMap<BaseTerminalTabComponent<any>, TaskOutput>()
  private sudoLeases = new Map<string, Map<BaseTerminalTabComponent<any>, { lease: SudoWorkflowLease; session: any }>>()
  private controlled = new Map<BaseTerminalTabComponent<any>, ControlState>()
  private readonly taskViews: TerminalTaskViews = new TerminalTaskViews(this.app,
    taskScreen => this.app.openNewTabRaw({ type: require('./terminal-task-tab.component').TerminalTaskTabComponent, inputs: { taskScreen } }),
    (workspace, id, signal) => this.terminalTasks!.call('terminal_task_read', { id },
      this.taskPorts({ workspace, signal, owner: 'terminal-task-view', readOnly: true })),
    () => this.tabLockBadges.refresh(),
    (tab, screen, dismiss) => this.injector && require('./terminal-task-tab.component').mountTaskScreen(this.injector, tab, screen, dismiss))
  private readonly tabLockBadges: TerminalTabLockBadges = new TerminalTabLockBadges(() => this.app.tabs, () =>
    [...this.controlled.keys(), ...this.taskViews.runningTabs()])
  private completionRevisions = new WeakMap<BaseTerminalTabComponent<any>, number>()
  private completedCommands = new WeakMap<BaseTerminalTabComponent<any>, any>()
  private sshPrompts = new WeakMap<BaseTerminalTabComponent<any>, any>()
  private lastInput = new WeakMap<BaseTerminalTabComponent<any>, { editingPrompt: boolean; editRow?: number }>()
  private completionWatchers = new Map<BaseTerminalTabComponent<any>, Subscription>()
  private ids = new WeakMap<BaseTabComponent, string>()
  private controlIds = new WeakMap<Element, string>()
  private nextControlId = 0
  private windowControls = new Map<string, { element: Element; root: Element }>()
  private tracked = new Set<BaseTerminalTabComponent<any>>()
  private subscriptions = new Subscription()

  constructor (private app: AppService, private output: CodexTerminalOutputService, private capabilities?: TabbyCapabilitiesService, private attachments?: AttachmentTransferService, platform?: PlatformService, private config?: ConfigService, private injector?: Injector) {
    const configPath = platform?.getConfigPath()
    if (configPath) {
      this.logs = new TerminalLogStore(path.join(path.dirname(configPath), 'tabby-terminal-logs'))
      this.terminalTasks = new TerminalTasks(path.join(path.dirname(configPath), 'tabby-terminal-tasks'))
      this.taskSchedules = new ScheduledTaskStore(path.join(path.dirname(configPath), 'tabby-agent-schedules'))
    }
    if (this.output.chunks$) this.subscriptions.add(this.output.chunks$.subscribe(chunk => {
      if (this.config?.store?.codexAgent?.terminalLogsEnabled === false) {
        for (const capture of this.captures.values()) this.logs?.finish(capture.logId, 'partial', 'Saving disabled')
        this.captures.clear(); return
      }
      for (const [key, capture] of this.captures) if (capture.tab === chunk.terminal && capture.stream === chunk.streamId) {
        if (capture.canCapture()) this.logs?.append(capture.logId, chunk.text)
        else { this.logs?.finish(capture.logId); this.captures.delete(key) }
      }
    }))
    if (this.output.lifecycle$) this.subscriptions.add(this.output.lifecycle$.subscribe(tab => {
      for (const [key, capture] of this.captures) if (capture.tab === tab && (capture.stream !== this.output.streamId(tab) || this.output.isClosed?.(tab))) { this.logs?.finish(capture.logId, 'interrupted', 'Terminal session changed'); this.captures.delete(key) }
    }))
    this.refresh()
    this.subscriptions.add(this.app.tabsChanged$.subscribe(() => this.refresh()))
    this.subscriptions.add(this.app.activeTabChange$.subscribe(() => this.refresh()))
    this.subscriptions.add(this.config?.changed$?.subscribe(() => {
      if (this.config?.store?.codexAgent?.showTerminalCommands === false) {
        this.commandNotices.clear()
        this.taskViews.hideCommands()
      }
    }))
  }

  private tabEntries () {
    // Number headers before expanding splits or hiding panes that tools cannot access.
    return this.app.tabs.flatMap((header, index) => {
      const panes = header instanceof SplitTabComponent ? header.getAllTabs() : [header]
      return panes.map((tab, pane) => ({ tab, tabNumber: index + 1, paneNumber: pane + 1, paneCount: panes.length }))
    }).filter(({ tab }) => !isWorkBuddyLoginTerminal(tab) && !('taskScreen' in tab))
  }

  private allTabs (): BaseTabComponent[] {
    return this.tabEntries().map(entry => entry.tab)
  }

  private id (tab: BaseTabComponent): string {
    let id = this.ids.get(tab)
    if (!id) { id = `pane-${randomBytes(8).toString('hex')}`; this.ids.set(tab, id) }
    return id
  }

  private paneAt (tabNumber: number): string {
    const entry = this.tabEntries().find(item => item.tabNumber === tabNumber)
    if (!entry) throw new Error(`Tab position ${tabNumber} is unavailable. Check tabNumber in list_tabs. Do not substitute another tab.`)
    if (entry.paneCount > 1) throw new Error(`Tab ${tabNumber} is split. Use list_tabs to identify the requested pane by id or ask which pane.`)
    return this.id(entry.tab)
  }

  private refresh (): void {
    const current = new Set(this.allTabs().filter((tab): tab is BaseTerminalTabComponent<any> => tab instanceof BaseTerminalTabComponent))
    for (const terminal of current) if (!this.tracked.has(terminal)) {
      this.output.watch(terminal)
      this.tracked.add(terminal)
      const watcher = new Subscription()
      let sessionWatcher: Subscription | undefined
      const attach = (session = terminal.session) => {
        sessionWatcher?.unsubscribe()
        this.terminalSnapshots.delete(terminal)
        this.taskViews.detach(terminal)
        this.shellIntegration.delete(terminal)
        if (this.routedTasks.get(terminal)?.session !== session) this.routedTasks.delete(terminal)
        this.commandNotices.remove(terminal)
        this.completedCommands.delete(terminal)
        this.sshPrompts.delete(terminal)
        this.lastInput.delete(terminal)
        let pending = ''
        sessionWatcher = new Subscription()
        const ended = () => {
          this.terminalSnapshots.delete(terminal)
          this.taskViews.detach(terminal)
          this.commandNotices.remove(terminal)
          this.completedCommands.delete(terminal)
          this.sshPrompts.delete(terminal)
          sessionWatcher?.unsubscribe()
        }
        sessionWatcher.add(session?.closed$?.subscribe(ended))
        sessionWatcher.add(session?.destroyed$?.subscribe(ended))
        if (session?.middleware?.outputToSession$) {
          let phase = '', tail = ''
          sessionWatcher.add(session.middleware.outputToSession$.subscribe(data => {
            // A shell can consume typeahead into the next prompt after D/A/B.
            // Keep a separate hint for plain edits at a verified prompt. Never
            // use it to authorize a tmux probe, MCP write or file transfer.
            const previous = this.lastInput.get(terminal)
            const editing = !this.controlled.has(terminal) && !/[\x00-\x07\x09-\x1f]/.test(String(data).replace(/\x1b\[[CDHF]/g, ''))
            const buffer = (terminal.frontend as any)?.xterm?.buffer?.active
            this.lastInput.set(terminal, {
              editingPrompt: editing && (this.sshPrompts.get(terminal) === session || !!previous?.editingPrompt),
              editRow: editing && buffer ? previous?.editRow ?? buffer.baseY + buffer.cursorY : undefined,
            })
            this.sshPrompts.delete(terminal)
            this.terminalSnapshots.delete(terminal)
            this.hopSnapshots.delete(terminal)
            this.hopExits.delete(terminal)
            phase = ''
          }))
          sessionWatcher.add(session?.output$?.subscribe(chunk => {
            tail += chunk
            const marks = /\x1b\]133;([ABCD])(?:;[^\x07\x1b]*)?(?:\x07|\x1b\\)/g
            let match: RegExpExecArray | null, consumed = 0
            while ((match = marks.exec(tail))) {
              consumed = marks.lastIndex
              const mark = match[1]
              this.shellIntegration.set(terminal, mark === 'C' || mark === 'D' ? 'busy' : 'prompt')
              this.lastInput.delete(terminal)
              if (mark === 'C') { this.sshPrompts.delete(terminal); phase = 'C' }
              else if (mark === 'D' && phase === 'C') phase = 'D'
              else if (mark === 'A' && phase === 'D') phase = 'A'
              else if (mark === 'B' && phase === 'A') { this.sshPrompts.set(terminal, session); phase = '' }
              else phase = ''
            }
            tail = tail.slice(Math.max(consumed, tail.length - 1024))
          }))
        }
        sessionWatcher.add(session?.output$?.subscribe(chunk => {
          pending = (pending + chunk).slice(-1024)
          if (/\x1b\]133;C(?:;[^\x07\x1b]*)?(?:\x07|\x1b\\)/.test(pending)) {
            this.completedCommands.delete(terminal)
            pending = ''
          }
        }))
      }
      watcher.add(terminal.sessionChanged$?.subscribe(attach))
      watcher.add(() => sessionWatcher?.unsubscribe())
      attach()
      this.completionWatchers.set(terminal, watcher)
    }
    for (const terminal of this.tracked) if (!current.has(terminal)) {
      this.release(terminal)
      this.terminalSnapshots.delete(terminal)
      this.taskOutputs.delete(terminal)
      this.commandNotices.remove(terminal)
      this.output.unwatch(terminal)
      this.completionWatchers.get(terminal)?.unsubscribe()
      this.completionWatchers.delete(terminal)
      this.completedCommands.delete(terminal)
      this.sshPrompts.delete(terminal)
      this.tracked.delete(terminal)
    }
    for (const state of this.controlled.values()) {
      if (state.tab.session !== state.session || !state.tab.session?.open ||
        state.directTarget && !this.sameTerminal(state.tab, state.directTarget)) this.release(state.tab)
    }
    this.tabLockBadges.refresh()
  }

  private publishControls (): void {
    this.tabLockBadges.refresh()
    this.controls$.next(Array.from(this.controlled.values(), ({ tabId, title, owner, command, startedAt }) => ({ tabId, title, owner, command, startedAt })))
  }

  getControl (owner: string): ControlledTab | undefined {
    return this.controls$.value.find(control => control.owner === owner)
  }

  releaseOwner (owner: string): void {
    this.taskViews.releaseRoutes(owner)
    void this.terminalTasks?.releaseOwner(owner)
    for (const [key, capture] of this.captures) if (capture.owner === owner) { this.logs?.finish(capture.logId); this.captures.delete(key) }
    this.stopSudoLeases(owner)
    for (const state of Array.from(this.controlled.values())) if (state.owner === owner) this.release(state.tab)
    for (const tab of this.tracked) {
      if (this.terminalSnapshots.get(tab)?.owner === owner) this.terminalSnapshots.delete(tab)
      if (this.hopSnapshots.get(tab)?.owner === owner) this.hopSnapshots.delete(tab)
      if (this.observedHops.get(tab)?.owner === owner) this.observedHops.delete(tab)
      const output = this.taskOutputs.get(tab)
      if (output && output.owner === owner) this.taskOutputs.delete(tab)
    }
  }

  private stopSudoLeases (owner: string): void {
    const leases = this.sudoLeases.get(owner)
    this.sudoLeases.delete(owner)
    for (const [tab, entry] of leases || []) {
      const state = this.controlled.get(tab)
      const cleanup = () => {
        if (tab.session !== entry.session || !entry.session?.open) return
        if (this.controlled.has(tab)) return
        tab.sendInput(prefixShellCommand(entry.lease.cleanup()) + '\r')
      }
      // Never put cleanup text into a foreground process or a different SSH session.
      if (state?.completion === 'prompt') { this.release(tab); cleanup(); continue }
      void this.processes(tab).then(processes => {
        if (!state && processes !== null && !processes.length && !this.controlled.has(tab)) cleanup()
        else {
          let pending = ''
          let completion = state?.completion
          const subscription = entry.session?.output$?.subscribe((chunk: string) => {
            pending = (pending + chunk).slice(-1024)
            const sequence = /\x1b\]133;([ACD])(?:;[^\x07\x1b]*)?(?:\x07|\x1b\\)/g
            let match: RegExpExecArray | null, consumed = 0
            while ((match = sequence.exec(pending))) {
              consumed = sequence.lastIndex
              if (match[1] === 'C') completion = 'running'
              else if (match[1] === 'D' && completion === 'running') completion = 'ended'
              else if (match[1] === 'A' && completion === 'ended') {
                subscription?.unsubscribe()
                cleanup()
                break
              }
            }
            if (consumed) pending = pending.slice(consumed)
          })
          // An unavailable shell prompt cannot safely accept injected cleanup. The lease
          // also stops on terminal exit/authentication failure and has a 12-hour ceiling.
          const timer = setTimeout(() => subscription?.unsubscribe(), 60000)
          ;(timer as any).unref?.()
        }
      }).catch(() => undefined)
    }
  }

  releaseTab (owner: string, tabId: string): boolean {
    const state = Array.from(this.controlled.values()).find(item => item.owner === owner && item.tabId === tabId)
    if (!state) return false
    this.release(state.tab)
    return true
  }

  private release (tab: BaseTerminalTabComponent<any>): void {
    const state = this.controlled.get(tab)
    if (!state) return
    if (state.timer) clearTimeout(state.timer)
    state.subscriptions.unsubscribe()
    tab.sendInput = state.originalSendInput
    this.controlled.delete(tab)
    this.terminalSnapshots.delete(tab)
    if (state.shellTask?.phase !== 'ready') this.finishCommand(state)
    this.publishControls()
  }

  private finishCommand (state: ControlState): void {
    const tab = state.tab
    const taskOutput = this.taskOutputs.get(tab)
    if (taskOutput && taskOutput.end === undefined) taskOutput.end = this.output.cursor(tab)
    for (const [key, capture] of this.captures) if (capture.tab === tab && !capture.canCapture()) {
      this.logs?.finish(capture.logId); this.captures.delete(key)
    }
    this.commandNotices.finish(tab, state)
    if (state.completion === 'prompt' && state.automaticCompletion && tab.session === state.session && state.session?.open) {
      this.completedCommands.set(tab, state.session)
      this.completionRevisions.set(tab, (this.completionRevisions.get(tab) || 0) + 1)
    }
  }

  private atPrompt (state: ControlState): void {
    if (!state.shellTask) return this.release(state.tab)
    if (state.shellTask.phase !== 'sent') return
    state.shellTask.phase = 'ready'
    this.finishCommand(state)
    this.publishControls()
  }

  private canContinueShell (state: ControlState, context?: TabToolContext): boolean {
    const task = state.shellTask
    if (context?.preferTmux !== false || context.owner !== state.owner || !task || task.phase === 'preparing' ||
        !state.automaticCompletion || this.alternateScreen(state.tab)) return false
    if (task.phase === 'ready') return state.completion === 'prompt'
    // Without OSC 133 only the owner can proceed, after reading the returned
    // prompt. A childless process or elapsed time alone never makes it ready.
    if (state.completion || !task.observed || task.observed.cursor !== this.output.cursor(state.tab)) return false
    const line = shellLine(state.tab)
    return line?.prompt === task.observed.prompt && !line.dirty
  }

  private lock (tab: BaseTerminalTabComponent<any>, owner: string, command: string): ControlState {
    this.release(tab)
    this.terminalSnapshots.delete(tab)
    this.taskOutputs.delete(tab)
    this.completedCommands.delete(tab)
    const state: ControlState = {
      tab, tabId: this.id(tab), title: tab.title, owner, command, startedAt: Date.now(),
      originalSendInput: tab.sendInput, allowInput: false, session: tab.session, emptyChecks: 0, observedProcess: false, automaticCompletion: true, subscriptions: new Subscription(),
      observedCursor: this.output.cursor(tab),
    }
    tab.sendInput = (data: string | Buffer) => {
      if (state.allowInput) state.originalSendInput.call(tab, data)
    }
    this.controlled.set(tab, state)
    // Session lifecycle and shell integration provide evidence independent of process enumeration.
    const ended = () => { if (this.controlled.get(tab) === state) this.release(tab) }
    state.subscriptions.add(state.session?.closed$?.subscribe(ended))
    state.subscriptions.add(state.session?.destroyed$?.subscribe(ended))
    state.subscriptions.add(tab.sessionChanged$?.subscribe(session => { if (session !== state.session) ended() }))
    let pending = ''
    state.subscriptions.add(state.session?.output$?.subscribe(chunk => {
      // OSC 133 C -> D -> A: command started, ended, then shell prompt.
      // Require the sequence after ownership began; a bare prompt-like line proves nothing.
      pending += chunk
      state.hopReceipt?.(String(chunk))
      const sequence = /\x1b\](?:133;([ACD])(?:;([^\x07\x1b]*))?|(?:1337;TabbyAIExit=|777;tabby-hop-exit;)([a-f0-9]{32}):(\d{1,3}))(?:\x07|\x1b\\)/g
      let match: RegExpExecArray | null, consumed = 0
      while ((match = sequence.exec(pending))) {
        consumed = sequence.lastIndex
        const observation = state.exitObservation
        if (match[3] && state.hopMarker === match[3] && Number(match[4]) <= 255) {
          this.hopExits.set(tab, { session: state.session, owner, code: Number(match[4]) })
          state.completion = 'prompt'
          state.automaticCompletion = true
          ended()
          break
        }
        if (match[3] && observation?.marker === match[3] && Number(match[4]) <= 255) {
          observation.complete(Number(match[4]))
        } else if (match[1] === 'C') {
          state.completion = 'running'
          if (observation) observation.exitCode = undefined
        } else if (match[1] === 'D' && state.completion === 'running') {
          state.completion = 'ended'
          if (observation && /^\d{1,3}$/.test(match[2] || '') && Number(match[2]) <= 255) observation.exitCode = Number(match[2])
        } else if (match[1] === 'A' && state.completion === 'ended') {
          state.completion = 'prompt'
          if (observation && !observation.marker) observation.complete(observation.exitCode ?? null)
          if (state.automaticCompletion && !this.alternateScreen(tab)) {
            this.atPrompt(state)
            if (!state.shellTask) break
          }
        }
      }
      pending = pending.slice(Math.max(consumed, pending.length - 1024))
    }))
    this.publishControls()
    this.pollControl(state)
    return state
  }

  private observeExit (state: ControlState, waitMs: number, marker: string | undefined, signal?: AbortSignal): Promise<number | null> {
    return new Promise(resolve => {
      const complete = (code: number | null) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', stopped)
        state.subscriptions.remove(stopped)
        state.exitObservation = undefined
        resolve(code)
      }
      const stopped = () => complete(null)
      const timer = setTimeout(stopped, waitMs)
      state.exitObservation = { marker, complete }
      state.subscriptions.add(stopped)
      signal?.addEventListener('abort', stopped, { once: true })
    })
  }

  private sendControlled (state: ControlState, data: string, context?: TabToolContext, beginOutput = false): void {
    context?.beforeInput?.()
    if (context?.signal?.aborted) throw new Error('Input cancelled before send')
    if (this.controlled.get(state.tab) !== state || state.tab.session !== state.session || !state.session?.open ||
        state.shellTask?.phase === 'ready' ||
        state.directTarget && !this.sameTerminal(state.tab, state.directTarget)) throw new Error('The terminal session or input owner changed; input was not sent')
    // Include output that arrives between sending input and the model's next read.
    state.observedCursor = this.output.cursor(state.tab)
    this.terminalSnapshots.delete(state.tab)
    this.sshPrompts.delete(state.tab)
    this.lastInput.delete(state.tab)
    if (state.shellTask) state.shellTask.observed = undefined
    state.allowInput = true
    try {
      context?.onInput?.()
      if (beginOutput && context?.terminalContext) this.trackTaskOutput(state, context, false)
      state.tab.sendInput(data)
    } catch (error) {
      if (beginOutput && context?.terminalContext) this.taskOutputs.delete(state.tab)
      throw error
    } finally { state.allowInput = false }
  }

  private async clearShellLine (state: ControlState, line: ShellLine, context: TabToolContext): Promise<void> {
    const tab = state.tab
    const target = this.terminalTarget(tab)
    // Move to the end before killing the line so text to the right of the
    // cursor cannot survive. Never use Enter or an interrupt as a reset.
    this.sendControlled(state, line.clear, context)
    const input = this.lastInput.get(tab)
    const deadline = Date.now() + 1500
    do {
      await new Promise(resolve => setTimeout(resolve, 20))
      if (context.signal?.aborted || this.controlled.get(tab) !== state || !this.sameTerminal(tab, target) ||
          this.lastInput.get(tab) !== input || state.completion || this.alternateScreen(tab)) break
      const current = shellLine(tab)
      if (current?.prompt === line.prompt && !current.dirty) return
    } while (Date.now() < deadline)
    throw new Error('Could not verify a clean shell prompt. The command was not sent. Read the terminal again.')
  }

  private async verifyInteraction (tab: BaseTerminalTabComponent<any>, owner: string, checkStopped: () => void): Promise<ControlState> {
    const state = this.controlled.get(tab)
    if (!state || state.owner !== owner) throw new Error('Interactive input requires a process owned by this task; launch it or use attach_process first')
    if (state.shellTask && state.shellTask.phase !== 'sent') throw new Error('There is no running command to receive interactive input')
    if (state.directTarget) throw new Error('Use terminal_input with a fresh read_tab snapshot for this terminal')
    if (state.expectedProcess) {
      if (state.localHop) {
        if (await localSSH(state.session) !== state.localHop) throw new Error('The SSH destination changed. No input was sent.')
      } else if (state.remoteProcess) {
        const identity = await this.remoteProcess(tab, state.expectedProcess, state.remoteProcess)
        checkStopped()
        if (!identity) throw new Error('Remote foreground process identity could not be revalidated; input was not sent. Read the terminal and retry inspection, or release control.')
      } else {
        const processes = await this.processes(tab)
        checkStopped()
        if (processes === null) throw new Error('Process inspection is unavailable; interactive input was not sent. Retry inspection or release the tab.')
        if (!matchesProcess(processes, state.expectedProcess)) {
          this.release(tab)
          throw new Error('The attached agent exited or process inspection failed; interactive input was not sent')
        }
      }
    }
    checkStopped()
    if (!tab.session?.open || tab.session !== state.session || this.controlled.get(tab) !== state) throw new Error('The terminal session or input owner changed; interactive input was not sent')
    return state
  }
  private async verifyObservation (args: any, context?: TabToolContext, liveTerminal = false): Promise<any> {
    if (args.expectedObservation === undefined) return
    if (typeof args.expectedObservation !== 'string' || !/^[a-f0-9]{64}$/.test(args.expectedObservation)) throw new Error('Invalid observation fingerprint')
    const current = await this.call('read_tab', { tabId: args.tabId, mode: liveTerminal ? 'terminal' : 'snapshot', maxLines: 100, waitMs: 0 },
      context && { ...context, recheckingInput: true })
    if ((!liveTerminal && current.commandState === 'prompt') || observationFingerprint(current) !== args.expectedObservation) throw new Error('交互现场或进程已经变化，未发送旧回答')
    return current
  }

  private terminalTarget (tab: BaseTerminalTabComponent<any>): TerminalTarget {
    return { session: tab.session, stream: this.output.streamId?.(tab), ssh: (tab as any).sshSession, profile: JSON.stringify(profileTarget(tab)) }
  }

  private sameTerminal (tab: BaseTerminalTabComponent<any>, target: TerminalTarget): boolean {
    const current = this.terminalTarget(tab)
    return !!current.session?.open && current.session === target.session && current.stream === target.stream &&
      current.ssh === target.ssh && (tab as any).sshSession?.open !== false && current.profile === target.profile && !this.output.isClosed?.(tab)
  }

  private showShellCommand (state: ControlState, text: string): void {
    const tab = state.tab
    if (tab.session !== state.session || !tab.session?.open || this.config?.store?.codexAgent?.showTerminalCommands === false) return
    try {
      // Keep wrappers out of the preview. Show the same leading space as the shell.
      this.commandNotices.show(tab, state, prefixShellCommand(text), this.controlled.get(tab) === state && state.shellTask?.phase !== 'ready')
    } catch { /* A display error must never cause a retry after dispatch. */ }
  }

  // Direct writes stay in the observed PTY. A prompt can resemble a program's
  // question, so never infer that literal input can safely be rewritten.
  private async sendTerminalInput (tab: BaseTerminalTabComponent<any>, name: string, args: any, context?: TabToolContext): Promise<any> {
    if (!context?.owner || context.sudoLease) throw new Error('Direct terminal input is unavailable in this context')
    const existing = this.controlled.get(tab)
    if (existing && (existing.owner !== context.owner || !existing.directTarget) || this.routingTabs.has(tab) || this.output.isSuppressed?.(tab)) {
      throw new Error('The terminal is already controlled by another operation')
    }
    const snapshot = this.terminalSnapshots.get(tab)
    if (!snapshot || snapshot.owner !== context.owner || snapshot.scope !== context.logScope || !this.sameTerminal(tab, snapshot.target)) {
      throw new Error('Read a fresh read_tab(mode=terminal) snapshot of this tab before direct input')
    }
    if (args.expectedObservation !== undefined) {
      await this.verifyObservation(args, context, true)
      if (this.terminalSnapshots.get(tab) !== snapshot || !this.sameTerminal(tab, snapshot.target) || this.controlled.get(tab) !== existing || context.signal?.aborted) {
        throw new Error('The terminal or input owner changed during verification')
      }
    }
    const keys = name === 'send_keys'
    const command = args.mode === 'terminal_input' && args.shellCommand === true
    const xterm = (tab.frontend as any)?.xterm
    let data: string
    if (keys) {
      data = terminalKeySequence(args, !!xterm?.modes?.applicationCursorKeysMode)
      if (data.includes('\x03')) throw new Error('Direct terminal input does not send Ctrl+C')
    } else {
      if (typeof args.text !== 'string' || args.text.length > TERMINAL_INPUT_MAX_LENGTH || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(args.text)) {
        throw new Error('Use plain text of at most 10,000 characters or send_keys for a key')
      }
      if (args.submit !== undefined && typeof args.submit !== 'boolean') throw new Error('submit must be a boolean')
      let text = args.text.replace(/\r\n?/g, '\n')
      if (!text && !args.submit) throw new Error('Supply text or submit=true')
      if (args.mode === 'terminal_input' && args.submit && text.trim()) {
        const line = shellLine(tab)
        if (args.shellCommand === undefined && (this.sshPrompts.get(tab) === tab.session || line && !line.dirty)) {
          return { sent: false, blocked: true, reason: 'Possible shell prompt. No input sent. Set shellCommand=true for a shell command or false for a literal program reply.' }
        }
        if (command) {
          if (this.alternateScreen(tab) || line?.dirty || snapshot.cursor !== this.output.cursor(tab)) {
            throw new Error('Read a fresh terminal snapshot and verify an empty shell prompt before submitting a command. No input sent.')
          }
          text = prefixShellCommand(text)
        }
      }
      const paste = text && (tab.frontend?.supportsBracketedPaste?.() ?? xterm?.modes?.bracketedPasteMode)
      data = (paste ? '\x1b[200~' + text + '\x1b[201~' : text) + (args.submit ? '\r' : '')
    }
    this.hopSnapshots.delete(tab)
    const state = existing || this.lock(tab, context.owner, '[terminal input]')
    state.directTarget = snapshot.target
    state.automaticCompletion = false
    try {
      this.sendControlled(state, data, context, !existing)
    } catch (error) {
      if (this.controlled.get(tab) === state) this.release(tab)
      throw error
    }
    if (command) this.showShellCommand(state, args.text)
    return { sent: true, tabId: state.tabId, mode: 'terminal_input', userInputLocked: this.controlled.get(tab) === state,
      ...(!keys && args.submit && { shellCommand: command }),
      ...(keys ? { key: args.key, repeat: args.repeat ?? 1 } : { submitted: !!args.submit }),
      note: 'Read this tab again to verify the result before further input. Do not replay unconfirmed input. Call release_tab when done.' }
  }

  private async serverIdentity (tab: BaseTerminalTabComponent<any>): Promise<WorkflowTarget> {
    const profile = tab.profile as any
    const options = profile?.options || {}
    const local = profile?.type === 'local'
    const host = local ? os.hostname() : typeof options.host === 'string' ? options.host : ''
    let cwd = ''
    try { cwd = await tab.session?.getWorkingDirectory() || '' } catch { /* Unknown paths require live verification. */ }
    const clean = (value: any, limit = 300) => redactMemory(typeof value === 'string' ? value : '', limit)
    return { type: clean(profile?.type, 40), profileId: clean(profile?.id), serverId: clean(profile?.id) || (local ? 'local:' + os.hostname() : ''),
      host: clean(host), ip: local ? '127.0.0.1' : isIP(host) ? host : '',
      port: Number.isInteger(options.port) && options.port > 0 && options.port <= 65535 ? options.port : local ? 0 : profile?.type === 'ssh' ? 22 : 0,
      username: clean(options.user || options.username, 100), cwd: clean(cwd, 1000) }
  }

  private async processes (tab: BaseTerminalTabComponent<any>): Promise<string[] | null> {
    const session = tab.session as any
    // getChildProcesses is a local PTY API, not a BaseSession remote-process contract.
    // Remote/unknown adapters may return a placeholder []; treat that as unavailable.
    if (tab.profile?.type !== 'local' || typeof session?.getChildProcesses !== 'function') return null
    try {
      const children = await session.getChildProcesses()
      if (!Array.isArray(children) || !children.length && this.alternateScreen(tab)) return null
      return children.map(child => String(child.command || `PID ${child.pid}`))
    } catch { return null }
  }

  private async remoteProcess (tab: BaseTerminalTabComponent<any>, expected: string, previous?: RemoteProcessIdentity): Promise<RemoteProcessIdentity | null> {
    const ssh = (tab as any).sshSession, session = tab.session
    if (tab.profile?.type !== 'ssh' || !ssh?.open || !session?.open) return null
    return verifyRemoteProcess({ tabId: this.id(tab), title: tab.title, tab, ssh, session,
      valid: () => this.allTabs().includes(tab) && tab.session === session && (tab as any).sshSession === ssh && !!session.open && !!ssh.open }, expected, previous)
  }

  private alternateScreen (tab: BaseTerminalTabComponent<any>): boolean {
    return !!tab.alternateScreenActive || (tab.frontend as any)?.xterm?.buffer?.active?.type === 'alternate'
  }

  private pollControl (state: ControlState): void {
    state.timer = setTimeout(async () => {
      if (this.controlled.get(state.tab) !== state) return
      if (state.tab.session !== state.session || !state.tab.session?.open) { this.release(state.tab); return }
      if (state.directTarget) {
        if (!this.sameTerminal(state.tab, state.directTarget)) this.release(state.tab)
        else this.pollControl(state)
        return
      }
      if (state.automaticCompletion && state.completion === 'prompt' && !this.alternateScreen(state.tab)) {
        this.atPrompt(state)
        if (this.controlled.get(state.tab) === state) this.pollControl(state)
        return
      }
      try {
        const processes = await this.processes(state.tab)
        if (this.controlled.get(state.tab) !== state) return
        // Child absence proves an attached executable exited. It does not prove a
        // submitted shell command ended: shell builtins such as `read` have no child.
        if (state.automaticCompletion && state.expectedProcess && processes !== null && !this.alternateScreen(state.tab)) {
          if (processes.length) state.observedProcess = true
          state.emptyChecks = processes.length ? 0 : state.observedProcess ? state.emptyChecks + 1 : 0
          if (state.emptyChecks >= 2) { this.release(state.tab); return }
        } else state.emptyChecks = 0
      } catch { /* Keep the lock if process inspection fails. */ }
      if (this.controlled.get(state.tab) === state) this.pollControl(state)
    }, 500)
  }

  private find (tabId: string): BaseTabComponent {
    const tab = this.allTabs().find(item => this.id(item) === tabId)
    if (!tab) throw new Error(`Tab ${tabId} is no longer open; call list_tabs again.`)
    return tab
  }

  attachmentTabId (tab: BaseTerminalTabComponent<any>): string { return this.id(tab) }

  private foregroundTask (workspace: string, task: { id: string; title: string; routeOwner?: string }, command?: string,
    source?: BaseTabComponent, initial?: TerminalTaskObservation, existing = false): void {
    if (!this.app.openNewTabRaw) return
    try {
      this.taskViews.show({ workspace, id: task.id, title: task.title, routeOwner: existing ? undefined : task.routeOwner,
        source: existing ? undefined : source, existingPane: existing ? source : undefined, initial,
        command: this.config?.store?.codexAgent?.showTerminalCommands === false ? undefined : command })
    } catch (error) {
      // A display error after dispatch must never cause a duplicate launch.
      console.warn('Could not open the tmux task tab', error)
    }
  }

  showTerminalTask (workspace: string, current: TerminalTaskObservation): void {
    if (current.state !== 'running' && current.state !== 'exited') return
    if (current.managedShell && current.commandOwner !== current.id) return
    const active = this.app.activeTab
    const selected = active instanceof SplitTabComponent ? active.getFocusedTab() : active
    const candidates = [...this.tracked].filter(tab => {
      if (!tab.session?.open) return false
      if (!current.ssh) return !current.viaPane && this.routedTasks.get(tab)?.id === current.id
      const profile = tab.profile as any
      return profile?.type === 'ssh' && profile.id === current.ssh.profileId && profile.options?.host === current.ssh.host &&
        (profile.options.port || 22) === current.ssh.port && (profile.options.user || profile.options.username || '') === current.ssh.username
    })
    const source = candidates.length === 1 ? candidates[0] : candidates.find(tab => tab === selected)
    if (!source && (current.state === 'exited' || current.commandExit !== undefined)) return
    this.foregroundTask(workspace, current, undefined, source, current)
  }

  async recoverTerminalTasks (workspace: string, signal: AbortSignal, foreground = false): Promise<string[]> {
    if (!workspace || !this.terminalTasks) return []
    return this.terminalTasks.recover(this.taskPorts({ workspace, signal, owner: 'terminal-task-panel', readOnly: true }),
      foreground ? task => this.showTerminalTask(workspace, task) : undefined)
  }

  private taskPorts (context: TabToolContext) {
    if (!this.terminalTasks || !context.workspace) throw new Error('Terminal tasks require an active workspace')
    return { workspace: context.workspace, owner: context.owner, runId: context.scheduledRunId, signal: context.signal,
      ssh: (tabId?: string, expected?: Omit<TerminalTaskSSH, 'target'>) => this.taskSSH(context.owner, tabId, expected) }
  }

  private async holdTaskPane<T> (tab: BaseTerminalTabComponent<any>, session: BaseTerminalTabComponent<any>['session'],
    context: TabToolContext, action: () => Promise<T>): Promise<T> {
    if (tab.session !== session || !session?.open || this.controlled.has(tab) || context.signal?.aborted) {
      throw new Error('The selected terminal changed or is already controlled')
    }
    const state = this.lock(tab, context.owner, '[tmux task]')
    state.automaticCompletion = false
    try { return await action() }
    finally { if (this.controlled.get(tab) === state) this.release(tab) }
  }

  private editablePrompt (tab: BaseTerminalTabComponent<any>, context?: TabToolContext): boolean {
    const input = this.lastInput.get(tab)
    return context?.preferTmux === false && !!input?.editingPrompt && !!shellLine(tab, input.editRow)?.dirty
  }

  private checkTaskPrompt (tab: BaseTerminalTabComponent<any>, session: BaseTerminalTabComponent<any>['session'], context?: TabToolContext): asserts session is NonNullable<typeof session> {
    const state = this.controlled.get(tab)
    if (!session?.open || tab.session !== session || state && !this.canContinueShell(state, context) ||
        (this.shellIntegration.has(tab) && this.sshPrompts.get(tab) !== session && !this.editablePrompt(tab, context))) {
      throw new Error('The target shell is busy or its prompt cannot be verified. Inspect the tab or continue its existing process.')
    }
  }

  private async probeTaskShell (tab: BaseTerminalTabComponent<any>, context: TabToolContext, cwd?: string): Promise<TerminalRouteProbe> {
    const session = tab.session
    this.checkTaskPrompt(tab, session)
    const prompt = this.sshPrompts.get(tab)
    const ssh = tab.profile?.type === 'ssh' ? this.taskSSH(context.owner, this.id(tab)) : undefined
    if (tab.profile?.type === 'ssh' && !ssh) throw new Error('The selected native SSH connection is unavailable')
    if (prompt !== session) {
      const busy = !ssh && (await this.processes(tab))?.length !== 0
      if (busy || this.alternateScreen(tab) || context.preferTmux === false) {
        throw new Error('The target shell is busy or its prompt cannot be verified. Inspect the tab or continue its existing process.')
      }
      let directory = cwd
      if (!directory) {
        try { directory = await session.getWorkingDirectory?.() || undefined } catch { /* SSH can still verify the pane independently. */ }
      }
      if (!directory && !ssh) throw new Error('Verify the absolute working directory and supply it to terminal_task_start')
      const route = await this.terminalTasks!.probeDetached(ssh, directory, context.signal)
      if (tab.session !== session || !session.open || this.controlled.has(tab) || this.alternateScreen(tab)) {
        throw new Error('The terminal changed during the execution check')
      }
      return route
    }
    return this.holdTaskPane(tab, session, context, async () => {
      const state = this.controlled.get(tab)!
      const route = await this.terminalTasks!.probeShell(ssh, probe => {
        if (this.sshPrompts.get(tab) !== prompt) throw new Error('The selected shell prompt changed before the execution check')
        this.sendControlled(state, probe + '\r', context)
      }, context.signal)
      if (tab.session !== session || !session.open || this.alternateScreen(tab) && !route.existing) throw new Error('The target tmux pane or shell could not be verified')
      return route
    })
  }

  // undefined means no hop. null means the native SSH channel could not
  // establish a direct shell or a nested client. Never restore a detached
  // route on that evidence, even when recovery finds it later on disk.
  private async nestedSSH (tab: BaseTerminalTabComponent<any>, context: TabToolContext): Promise<SSHHop | undefined | null> {
    if (tab.profile?.type === 'local') return localSSH(tab.session)
    if (tab.profile?.type === 'ssh') {
      const ssh = this.taskSSH(context.owner, this.id(tab))
      if (ssh && await this.terminalTasks!.directSSHShell(ssh, context.signal)) return undefined
      return this.remoteProcess(tab, 'ssh')
    }
    return undefined
  }

  private checkDestination (tab: BaseTerminalTabComponent<any>, context: TabToolContext, hop?: SSHHop | null): void {
    const observed = this.observedHops.get(tab)
    if (observed?.owner === context.owner && (observed.session !== tab.session || !sameSSHClient(observed.hop, hop))) {
      throw new Error('The SSH destination changed. Read a fresh snapshot of the selected terminal before continuing.')
    }
  }

  private async launchNested (tab: BaseTerminalTabComponent<any>, hop: SSHHop, args: any, context: TabToolContext): Promise<any> {
    const session = tab.session
    const snapshot = this.hopSnapshots.get(tab)
    const terminal = this.terminalTarget(tab)
    const valid = () => this.tracked.has(tab) && this.sameTerminal(tab, terminal) && !this.controlled.has(tab) &&
      !this.alternateScreen(tab) && !context.signal?.aborted && context.canBindTerminal?.() !== false &&
      (this.sshPrompts.get(tab) === session || snapshot && snapshot === this.hopSnapshots.get(tab) && snapshot.session === session &&
        snapshot.owner === context.owner && snapshot.cursor === this.output.cursor(tab) && idleHopPrompt(tab))
    if (!session) throw new Error('The nested SSH terminal has closed')
    if (context.sudoLease) throw new Error('Verify sudo in the final SSH terminal before resuming this workflow')
    const tabId = this.id(tab)
    const task = await this.terminalTasks!.call('terminal_task_start', { ...args, tabId: undefined }, {
      ...this.taskPorts(context),
      beforePaneLaunch: () => {
        if (!valid()) throw new Error('Nested SSH is active. Read a fresh read_tab snapshot of the selected idle shell before submitting. Do not run on the jump host.')
      },
      launchInPane: async (line, instance) => {
        const current = typeof hop === 'string' ? await localSSH(session) : await this.remoteProcess(tab, 'ssh', hop)
        if (!sameSSHClient(hop, current) || !valid()) throw new Error('The nested SSH terminal changed before dispatch. No input was sent.')
        const target = tab.topmostParent || tab
        if (this.app.activeTab !== target) this.app.selectTab(target)
        if (target instanceof SplitTabComponent) target.focus(tab)
        this.taskViews.hideIn(tab)
        const state = this.lock(tab, context.owner, args.command.slice(0, 120))
        state.automaticCompletion = false
        state.expectedProcess = 'ssh'
        if (typeof hop === 'string') state.localHop = hop
        else state.remoteProcess = hop
        this.observedHops.set(tab, { owner: context.owner, session, hop })
        state.hopMarker = instance
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { state.hopReceipt = undefined; resolve(undefined) }, 5000)
          state.subscriptions.add(() => { clearTimeout(timer); resolve(undefined) })
          let data = ''
          const receipt = new RegExp('\\x1b\\]777;tabby-hop;' + instance + ';(shell|[a-f0-9:]+)(?:;([A-Za-z0-9+/=]+))?\\x07')
          state.hopReceipt = chunk => {
            data += chunk
            const match = receipt.exec(data)
            if (match) {
              state.hopReceipt = undefined
              clearTimeout(timer)
              resolve(match[1] === 'shell' ? {} : { hostIdentity: match[1], cwd: Buffer.from(match[2] || '', 'base64').toString().replace(/\n$/, '') })
            }
            data = data.slice(-8192)
          }
          try { this.sendControlled(state, line + '\r', context, true) }
          catch (error) { reject(error); this.release(tab) }
        })
      },
    })
    return { ...task, tabId, taskId: task.id, submitted: !!task.sent }
  }

  private async startTerminalTask (args: any, context: TabToolContext): Promise<any> {
    const ports = this.taskPorts(context)
    if (args?.tabId !== undefined && (typeof args.tabId !== 'string' || !args.tabId)) throw new Error('Invalid target tab')
    const named = args?.tabId ? this.find(args.tabId) : undefined
    const active = this.app.activeTab
    const selected = named || context.terminalContext?.() || (active instanceof SplitTabComponent ? active.getFocusedTab() : active)
    // Omission cannot authorize a new local task on behalf of an SSH tab.
    if (!named && selected instanceof BaseTerminalTabComponent && selected.profile?.type === 'ssh') {
      throw new Error('This terminal is connected through SSH. Verify the final destination and provide its explicit tabId.')
    }
    const tab = selected instanceof BaseTerminalTabComponent && (named || selected.profile?.type === 'local') ? selected : undefined
    if (named && !tab) throw new Error('Select a terminal tab for this task')
    const prefer = context.preferTmux !== false
    if (!tab) {
      if (!prefer) throw new Error('Select the target terminal to use its default shell')
      const task = await this.terminalTasks!.call('terminal_task_start', args, ports)
      if (task.state === 'started') this.foregroundTask(ports.workspace, task, args.command)
      return task
    }
    const session = tab.session
    const tabId = this.id(tab)
    const contextForTab = { ...context, allowTakeover: false }
    const dispatch = async (probe?: TerminalRouteProbe) => {
      if (tab.session !== session || !session?.open) throw new Error('The target terminal changed before dispatch')
      const desiredCwd = args.cwd
      const actualCwd = probe && this.shellIntegration.has(tab) ? probe.cwd : (await this.serverIdentity(tab)).cwd
      if (desiredCwd && (!actualCwd || path.posix.resolve(desiredCwd) !== path.posix.resolve(actualCwd))) throw new Error('Select the requested working directory in the target shell first')
      return this.call('send_input', { tabId, text: args.command, submit: true }, { ...contextForTab, terminalTaskScope: undefined, verifiedShell: probe && this.shellIntegration.has(tab) ? session : undefined })
    }
    const fallback = async (reason: string, probe?: TerminalRouteProbe) => {
      // Windows and disabled tmux skip the probe. Check before reserving the
      // key so a partial line or a shell builtin cannot consume the command.
      this.checkTaskPrompt(tab, session, context)
      const cwd = args.cwd || probe?.cwd || (await this.serverIdentity(tab)).cwd || context.workspace
      const task = await this.terminalTasks!.call('terminal_task_start', { ...args, cwd, tabId: tab.profile?.type === 'ssh' ? tabId : undefined },
        { ...ports, shellFallback: true, expectedHost: probe?.hostIdentity })
      if (task.state !== 'shell_reserved') return task
      return { ...task, ...(await dispatch(probe)), state: 'shell', execution: 'shell', reason }
    }
    if (!prefer) return fallback('tmux preference is off')
    const hop = await this.nestedSSH(tab, context)
    if (session !== tab.session) throw new Error('The terminal changed while checking the SSH destination')
    this.checkDestination(tab, context, hop)
    if (hop && !named) throw new Error('This terminal is connected through SSH. Verify the final destination and provide its explicit tabId.')
    if (hop) return this.launchNested(tab, hop, args, context)
    if (tab.profile?.type !== 'local' && tab.profile?.type !== 'ssh' || process.platform === 'win32' && tab.profile?.type === 'local') {
      return fallback('tmux is unavailable for this terminal')
    }
    const probe = await this.probeTaskShell(tab, context, args.cwd)
    if (!probe.available) return fallback('tmux is unavailable on the target host', probe)
    if (probe.existing && args.cwd && path.posix.resolve(args.cwd) !== probe.cwd) throw new Error('Select the requested working directory in the tmux pane before sending the command')
    const targetArgs = { ...args, tabId: tab.profile?.type === 'ssh' ? tabId : undefined, cwd: args.cwd ?? probe.cwd }
    const task = await this.terminalTasks!.call('terminal_task_start', targetArgs, { ...ports, expectedHost: probe.hostIdentity, existing: probe.existing, tmuxExecutable: probe.tmux })
    if (task.state === 'started') this.foregroundTask(ports.workspace, task, args.command, tab)
    if (task.state !== 'reused') return { ...task, execution: 'tmux' }
    const sent = await this.holdTaskPane(tab, session, context, () =>
      this.terminalTasks!.call('terminal_task_send_existing', { id: task.id, command: args.command }, { ...ports, existing: probe.existing }))
    this.foregroundTask(ports.workspace, task, args.command, tab, undefined, true)
    return { ...task, ...sent, execution: 'existing_tmux' }
  }

  private routeFingerprint (tab: BaseTerminalTabComponent<any>, context: TabToolContext): string {
    const target = profileTarget(tab)
    return createHash('sha256').update(JSON.stringify([path.resolve(context.workspace!), context.terminalTaskScope, target])).digest('hex')
  }

  private async restoreTaskRoute (tab: BaseTerminalTabComponent<any>, context: TabToolContext, fingerprint: string): Promise<void> {
    if (!this.terminalTasks || !context.workspace || this.routedTasks.get(tab)?.fingerprint === fingerprint ||
        !tab.session?.open || this.controlled.has(tab) || this.routingTabs.has(tab)) return
    const session = tab.session
    const primary = (context.scheduledRunId || 'manual') + '/route-' + fingerprint.slice(0, 32)
    const id = await this.terminalTasks.savedRoute(context.workspace, primary, fingerprint)
    if (!id) return
    if (this.routedTasks.get(tab)?.fingerprint === fingerprint) return
    if (tab.session !== session || !session.open || this.controlled.has(tab) || this.routingTabs.has(tab)) {
      throw new Error('Terminal changed while recovering its tmux task')
    }
    const others = [...this.tracked].filter(other => other !== tab && this.routeFingerprint(other, context) === fingerprint)
    if (others.some(other => this.routedTasks.get(other)?.id === id)) return
    if (others.length) throw new Error(`Multiple tabs match tmux task ${id}. Inspect it with terminal_task_read before continuing.`)
    // Reading verifies the live machine, account and instance. A retry after a
    // crash must never turn into an implicit replay of the original submission.
    this.routedTasks.set(tab, { fingerprint, id, session, needsRead: true })
  }

  private async routeTaskCommand (tab: BaseTerminalTabComponent<any>, args: any, context: TabToolContext): Promise<any> {
    if (this.routingTabs.has(tab)) throw new Error('This terminal is already routing a task command')
    this.routingTabs.add(tab)
    try {
      const ports = { ...this.taskPorts(context), managedShell: true }
      const routeFingerprint = this.routeFingerprint(tab, context)
      const route = this.routedTasks.get(tab)
      const session = tab.session
      const tabId = this.id(tab)
      const submit = (id: string, existing?: ExistingTmuxPane, freshPane = false) => {
        // A fresh tmux PTY cannot inherit the selected tab's sudo timestamp.
        // Check it in the executing pane and never ask the model for a password.
        const command = context.sudoLease
          ? `if sudo -n -v; then eval '${args.text.replace(/'/g, "'\\''")}'; else printf '%s\\n' 'Tabby: attach to this tmux task, run sudo -v, then detach before retrying.' >&2; false; fi`
          : args.text
        const execute = () => this.terminalTasks!.call('terminal_task_run_command', { id, command }, { ...ports, existing, freshPane })
        return existing ? this.holdTaskPane(tab, session, context, execute) : execute()
      }
      const normal = (probe?: TerminalRouteProbe) => this.call('send_input', args,
        { ...context, terminalTaskScope: undefined, allowTakeover: false, verifiedShell: probe && this.shellIntegration.has(tab) ? session : undefined })
      const originalShell = async (probe: TerminalRouteProbe | undefined, reason: string) => {
        this.checkTaskPrompt(tab, session, context)
        return { ...(await normal(probe)), execution: 'shell', executionReason: reason }
      }
      let nextKey: string | undefined
      if (route?.fingerprint === routeFingerprint) {
        if (route.session !== session) throw new Error('The terminal changed. Inspect the saved tmux task before continuing.')
        route.observation = undefined
        const sent = await submit(route.id, route.existing)
        if (sent.state !== 'closed') {
          this.foregroundTask(ports.workspace, { id: route.id, title: tab.title, routeOwner: context.owner }, args.text, tab, undefined, !!route.existing)
          return { ...sent, tabId, submitted: true, execution: route.existing ? 'existing_tmux' : 'tmux', taskId: route.id }
        }
        // Only a confirmed retirement permits a new reservation. Missing or
        // ambiguous launches still fail above without dispatching anything.
        const [, base, index] = /\/(route-[a-f0-9]{32})(?:-(\d+))?$/.exec(route.id)!
        nextKey = base + '-' + (Number(index || 0) + 1)
      }
      if (context.preferTmux === false) return originalShell(undefined, 'tmux preference is off')
      if (tab.profile?.type !== 'local' && tab.profile?.type !== 'ssh' || process.platform === 'win32' && tab.profile?.type === 'local') {
        return originalShell(undefined, 'tmux is unavailable for this terminal')
      }
      const probe = await this.probeTaskShell(tab, context)
      if (!probe.available) return originalShell(probe, 'tmux is unavailable on the target host')
      const primary = 'route-' + routeFingerprint.slice(0, 32)
      const inUse = [...this.tracked].some(other => other !== tab && this.routedTasks.get(other)?.fingerprint === routeFingerprint)
      const key = nextKey || (inUse ? 'route-' + randomBytes(16).toString('hex') : primary)
      const shell = probe.shell ? "'" + probe.shell.replace(/'/g, "'\\''") + "'" : '/bin/sh'
      const task = await this.terminalTasks!.call('terminal_task_start', { key, title: `Task in ${tab.title}`.slice(0, 120), command: `exec ${shell} -i`,
        cwd: probe.cwd, tabId: tab.profile?.type === 'ssh' ? tabId : undefined }, { ...ports, routeFingerprint, expectedHost: probe.hostIdentity, existing: probe.existing, tmuxExecutable: probe.tmux })
      if (task.state !== 'started' && task.state !== 'reused') throw new Error(`The tmux task ${task.id} is already reserved. Inspect its progress before continuing.`)
      this.routedTasks.set(tab, { fingerprint: routeFingerprint, id: task.id, session, existing: probe.existing })
      const sent = await submit(task.id, probe.existing, true)
      this.foregroundTask(ports.workspace, { id: task.id, title: tab.title, routeOwner: context.owner }, args.text, tab, undefined, !!probe.existing)
      return { ...sent, tabId, submitted: true, execution: probe.existing ? 'existing_tmux' : 'tmux', taskId: task.id }
    } finally { this.routingTabs.delete(tab) }
  }

  private taskSSH (owner: string, tabId?: string, expected?: Omit<TerminalTaskSSH, 'target'>): TerminalTaskSSH | undefined {
    const tabs = tabId ? [this.find(tabId)] : this.allTabs()
    for (const tab of tabs) {
      if (!(tab instanceof BaseTerminalTabComponent) || tab.profile?.type !== 'ssh' || !tab.session?.open || !(tab as any).sshSession?.open) continue
      const { id: profileId, options } = tab.profile as { id: string; options?: { host?: string; user?: string; username?: string; port?: number } }
      const { host, port = 22 } = options || {}
      const username = options?.user || options?.username || ''
      if (!profileId || !host || expected && (expected.username !== username || !tabId && (expected.profileId !== profileId || expected.host !== host || expected.port !== port))) continue
      return { profileId, host, username, port, target: this.attachmentTarget(this.id(tab), owner) }
    }
    return undefined
  }

  attachmentTarget (tabId: string, owner: string, external?: TabToolContext): TransferTarget {
    const tab = this.find(tabId) as BaseTerminalTabComponent<any> & { sshSession?: any }
    if (!(tab instanceof BaseTerminalTabComponent) || tab.profile?.type !== 'ssh' || !tab.session?.open || !tab.sshSession?.open) throw new Error('Select a connected native Tabby SSH terminal for file transfer')
    const ssh = tab.sshSession, session = tab.session
    const options = (tab.profile as any)?.options || {}
    const target: TransferTarget = { tabId, tab, ssh, session, title: `${tab.title} (${options.user || ''}@${options.host || ''}:${options.port || 22})`, valid: () => this.allTabs().includes(tab) && tab.session === session && tab.sshSession === ssh && !!session.open && !!ssh.open }
    target.hideOutput = marker => this.output.hideAttachmentOutput?.(tab, marker)
    // A remote process list is not available. Only a fresh reliable Shell completion
    // permits the PTY fallback; SFTP/exec never require claiming terminal input.
    const prompt = () => (external ? this.sshPrompts : this.completedCommands).get(tab) === session && !this.alternateScreen(tab)
    if (external || prompt() && !this.controlled.has(tab)) target.pty = async (script, signal, sink, input) => {
      external?.beforeInput?.()
      if (!target.valid() || !prompt() || this.controlled.has(tab)) throw new AttachmentError('UNSUPPORTED', 'PTY fallback requires the same verified idle shell')
      const suppress = this.output.suppress?.(tab)
      const state = this.lock(tab, owner, '[attachment transfer]'); state.automaticCompletion = false
      let completed = false, first = true
      try {
        await runAttachmentPty(target, script, signal, text => {
          if (external && first && !prompt()) throw new AttachmentError('UNSUPPORTED', 'The approved shell prompt is no longer idle')
          this.sendControlled(state, text, external)
          first = false
        }, sink, input)
        completed = true
      }
      finally {
        if (first || completed || state.completion === 'prompt') suppress?.()
        else if (suppress) this.output.holdUntilShellPrompt?.(tab, suppress)
        if (first || completed) this.release(tab)
      }
    }
    return target
  }

  private trackTaskOutput (state: ControlState, context: TabToolContext, attached: boolean): void {
    const tab = state.tab
    this.taskOutputs.set(tab, { owner: context.owner, scope: context.logScope || context.owner,
      stream: this.output.streamId(tab), session: state.session, start: this.output.cursor(tab), attached,
      startedInAlternateScreen: this.alternateScreen(tab) })
    this.capture(tab, context)
  }

  private canBind (tab: BaseTerminalTabComponent<any>, context?: TabToolContext): boolean {
    const state = this.controlled.get(tab)
    return !!context?.canBindTerminal?.() && (!state || state.owner === context.owner) &&
      this.output.isCurrent(tab, this.output.streamId(tab))
  }

  // An explicit sidebar read binds only that request to the live pane. Log
  // capture deliberately uses the original scope, never this temporary grant.
  private readAccess (tab: BaseTerminalTabComponent<any>, context?: TabToolContext, binding?: TerminalTarget): TaskOutput | false | undefined {
    if (binding) {
      if (!this.canBind(tab, context) || !this.sameTerminal(tab, binding)) throw new Error('Terminal output access changed during observation')
      return undefined
    }
    if (!context?.terminalContext || context.terminalContext() === tab) return undefined
    const access = this.taskOutputs.get(tab)
    return access && access.owner === context.owner && access.scope === (context.logScope || context.owner) && access.session === tab.session &&
      tab.session?.open && access.stream === this.output.streamId(tab) ? access : false
  }

  private outputScope (tab: BaseTerminalTabComponent<any>, context: TabToolContext): string {
    const access = this.readAccess(tab, context)
    if (access !== undefined && this.canBind(tab, context)) return 'on_demand'
    return access === false ? 'metadata' : access ? 'task' : 'bound'
  }

  private capture (tab: BaseTerminalTabComponent<any>, context?: TabToolContext): string | undefined {
    if (!this.logs || !context?.logScope || this.config?.store?.codexAgent?.terminalLogsEnabled === false) return undefined
    const canCapture = () => {
      const access = this.readAccess(tab, context)
      return access === undefined || !!access && access.end === undefined
    }
    if (!canCapture()) return undefined
    const stream = this.output.streamId(tab), key = context.logScope + ':' + stream
    const prior = this.captures.get(key)
    if (prior) return prior.logId
    let logId: string
    try { logId = this.logs.start(context.logScope, stream) } catch { return undefined }
    this.captures.set(key, { owner: context.owner, tab, stream, logId, canCapture })
    return logId
  }

  private async readStream (tab: BaseTerminalTabComponent<any>, args: any, context?: TabToolContext, access?: TaskOutput, binding?: TerminalTarget): Promise<any> {
    const startedAt = Date.now()
    const scope = context?.logScope || context?.owner
    if (!scope) throw new Error('Delta reads require an active session')
    if (args.maxLines !== undefined) throw new Error('maxLines is only valid for snapshot')
    const stream = this.output.streamId(tab), session = tab.session
    const max = Math.max(2, Math.min(20000, Number(args.maxChars) || 8000))
    const baselineRevision = args.cursor ? this.streamTokens.inspect(args.cursor, scope).revision : undefined
    const cursor = args.cursor ? this.streamTokens.decode(args.cursor, scope, stream) : (access?.end ?? this.output.cursor(tab)) - max
    const start = Math.max(access?.start ?? 0, cursor)
    const wait = Math.max(0, Math.min(30000, Number(args.waitMs) || 0))
    const mode = args.waitFor || 'either'
    if (!['output', 'completion', 'either'].includes(mode)) throw new Error('Invalid waitFor')
    let reason = 'immediate'
    if (args.cursor && access?.end === undefined && !this.output.readSince(tab, start, max).text && wait) reason = await this.waitStream(tab, start, wait, mode, context?.signal, baselineRevision, access)
    if (session !== tab.session || stream !== this.output.streamId(tab)) throw new Error('cursor_session_changed: read the current terminal again')
    if (this.readAccess(tab, context, binding) !== access) throw new Error('Terminal output access changed during observation')
    const logId = this.capture(tab, context)
    if (this.output.isSuppressed(tab)) return { tabId: args.tabId, text: '[Attachment payload omitted]', wakeReason: reason }
    const end = access?.end ?? this.output.cursor(tab)
    const offset = Math.min(start, end)
    const slice = this.output.readSince(tab, offset, Math.min(max, end - offset))
    if (slice.truncated && args.cursor) return { tabId: args.tabId, status: 'cursor_expired', truncated: true, logRef: logId ? { logId } : undefined }
    const next = Math.min(end, slice.cursor)
    return { tabId: args.tabId, mode: 'delta', streamId: stream, text: slice.text,
      nextCursor: this.streamTokens.encode(scope, stream, next, this.completionRevisions.get(tab) || 0), hasMore: next < end, truncated: false,
      startPolicy: args.cursor ? undefined : 'tail', wakeReason: reason, waitedMs: Date.now() - startedAt, controlledByAI: this.controlled.has(tab),
      commandState: this.controlled.get(tab)?.completion || (this.completedCommands.get(tab) === session ? 'prompt' : 'unknown'),
      logRef: logId ? { logId, saveState: 'writing' } : undefined }
  }

  private waitStream (tab: BaseTerminalTabComponent<any>, start: number, ms: number, mode: string, signal?: AbortSignal, sinceRevision?: number, access?: TaskOutput): Promise<string> {
    const session = tab.session, stream = this.output.streamId(tab)
    const baselineRevision = sinceRevision ?? (this.completionRevisions.get(tab) || 0)
    return new Promise((resolve, reject) => {
      const subscriptions = new Subscription()
      let done = false, settle: ReturnType<typeof setTimeout> | undefined
      let firstOutput = 0
      const deadline = Date.now() + ms
      const finish = (reason: string) => { if (done) return; done = true; clearTimeout(timer); if (settle) clearTimeout(settle); subscriptions.unsubscribe(); signal?.removeEventListener('abort', abort); reason === 'abort' ? reject(new Error('Agent task was stopped')) : resolve(reason) }
      const timer = setTimeout(() => finish('timeout'), ms)
      const abort = () => finish('abort')
      const check = () => {
        if (tab.session !== session || this.output.streamId(tab) !== stream) finish('session_changed')
        else if (!session?.open) finish('session_closed')
        else if (access?.end !== undefined) finish(mode !== 'output' && this.completedCommands.get(tab) === session ? 'completion' : 'released')
        else if (mode !== 'completion' && this.output.cursor(tab) > start && !this.output.isSuppressed(tab)) {
          if (!firstOutput) firstOutput = Date.now()
          if (settle) clearTimeout(settle)
          settle = setTimeout(() => finish('output'), Math.max(0, Math.min(50, 200 - (Date.now() - firstOutput), deadline - Date.now())))
        }
        else if (mode !== 'output' && (this.completionRevisions.get(tab) || 0) > baselineRevision && this.completedCommands.get(tab) === session) finish('completion')
      }
      signal?.addEventListener('abort', abort, { once: true })
      subscriptions.add(this.output.updates$.subscribe(check))
      subscriptions.add(this.controls$.subscribe(check))
      subscriptions.add(tab.sessionChanged$.subscribe(check))
      subscriptions.add(session?.closed$?.subscribe(() => finish('session_closed')))
      subscriptions.add(session?.destroyed$?.subscribe(() => finish('session_closed')))
      subscriptions.add(this.output.lifecycle$.subscribe(check))
      if (done) subscriptions.unsubscribe()
      if (signal?.aborted) abort(); else check()
    })
  }

  private async waitForTerminal (tab: BaseTabComponent, waitMs: number, signal?: AbortSignal, sinceCursor?: number, access?: TaskOutput): Promise<string> {
    const terminal = tab instanceof BaseTerminalTabComponent ? tab : undefined
    const session = terminal?.session
    const start = sinceCursor ?? (terminal ? this.output.cursor(terminal) : 0)
    const completed = () => !!terminal && !!session?.open && terminal.session === session && this.completedCommands.get(terminal) === session
    return new Promise<string>((resolve, reject) => {
      const subscriptions = new Subscription()
      let done = false, firstOutput: number | undefined, lastCursor = start
      let settleTimer: ReturnType<typeof setTimeout> | undefined
      const finish = (reason: string) => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (settleTimer) clearTimeout(settleTimer)
        subscriptions.unsubscribe()
        signal?.removeEventListener('abort', abort)
        if (reason === 'abort') reject(new Error('Agent task was stopped'))
        else resolve(reason)
      }
      const abort = () => finish('abort')
      const deadline = Date.now() + waitMs
      const timer = setTimeout(() => finish('timeout'), waitMs)
      const check = () => {
        if (done) return
        if (terminal && terminal.session !== session) { finish('session_changed'); return }
        if (terminal && !session?.open) { finish('session_closed'); return }
        if (access?.end !== undefined) { finish(completed() ? 'completion' : 'released'); return }
        const cursor = terminal ? this.output.cursor(terminal) : start
        const hasOutput = !!terminal && cursor > start && !this.output.isSuppressed?.(terminal)
        if (hasOutput && firstOutput === undefined) firstOutput = Date.now()
        if ((completed() || hasOutput) && (!settleTimer || cursor !== lastCursor)) {
          if (settleTimer) clearTimeout(settleTimer)
          lastCursor = cursor
          // Let xterm render; coalesce bursts without waiting out a long waitMs.
          const delay = Math.max(0, Math.min(50, firstOutput === undefined ? 50 : 200 - (Date.now() - firstOutput), deadline - Date.now()))
          settleTimer = setTimeout(() => {
            settleTimer = undefined
            if (completed()) finish('completion')
            else if (terminal && this.output.cursor(terminal) > start && !this.output.isSuppressed?.(terminal)) finish('output')
          }, delay)
        }
      }
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) { abort(); return }
      subscriptions.add(this.controls$.subscribe(check))
      subscriptions.add(this.output.updates$?.subscribe(check))
      subscriptions.add(this.output.lifecycle$?.subscribe(check))
      subscriptions.add(terminal?.sessionChanged$?.subscribe(check))
      subscriptions.add(session?.closed$?.subscribe(() => finish('session_closed')))
      subscriptions.add(session?.destroyed$?.subscribe(() => finish('session_closed')))
      if (done) subscriptions.unsubscribe()
      else check()
    })
  }

  private controls (tab: BaseTabComponent): Element[] {
    const nodes: Node[] = (tab.hostView as any)?.rootNodes || []
    const selector = 'button,input,textarea,select,a[href],[role="button"]'
    return nodes.flatMap(node => {
      if (typeof (node as Element).querySelectorAll !== 'function') return []
      const root = node as Element
      return [ ...(root.matches?.(selector) ? [root] : []), ...Array.from(root.querySelectorAll(selector)) ]
    })
  }

  private controlId (element: Element): string {
    let id = this.controlIds.get(element)
    if (!id) { id = `control-${++this.nextControlId}`; this.controlIds.set(element, id) }
    return id
  }

  private windowRoot (): Element {
    if (typeof document === 'undefined') throw new Error('Tabby application DOM is unavailable')
    const dialogs = Array.from(document.querySelectorAll('ngb-modal-window,[role="dialog"]')).filter(element => this.visibleControl(element))
    return dialogs[dialogs.length - 1] || document.body
  }

  private visibleControl (element: Element): boolean {
    return !element.closest('[hidden],[aria-hidden="true"],codex-agent-panel,.codex-agent-sidebar') &&
      (!(element as HTMLElement).getClientRects || !!(element as HTMLElement).getClientRects().length)
  }

  private sidebarWindowControl (element: Element): boolean {
    return !element.closest('.xterm') && !element.querySelector?.('.' + TERMINAL_CONTEXT_TOOLBAR_ICON)
  }

  private interactControl (element: Element, args: any): void {
    if ((element as HTMLInputElement).disabled || element.getAttribute('aria-disabled') === 'true') throw new Error('Control is disabled')
    if (args.action === 'click') (element as HTMLElement).click()
    else if (args.action === 'set_value') {
      if (typeof args.value !== 'string' || args.value.length > 10000) throw new Error('value must be a string of at most 10,000 characters')
      if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)) throw new Error('Control is not a form field')
      if ((element as HTMLInputElement).readOnly) throw new Error('Control is read-only')
      element.value = args.value
      element.dispatchEvent(new Event('input', { bubbles: true }))
      element.dispatchEvent(new Event('change', { bubbles: true }))
    } else throw new Error('Unknown action')
  }

  /** Internal terminal reference; external protocols never receive renderer tab IDs. */
  callTerminal (name: string, args: any, terminal: BaseTerminalTabComponent<any>, context: TabToolContext): Promise<any> {
    if (args?.mode === 'terminal_input') return Promise.reject(new Error('Direct input is not available through external terminal tools'))
    if (!['send_input', 'send_keys', 'attach_process', 'release_tab'].includes(name) || !this.allTabs().includes(terminal)) return Promise.reject(new Error('Terminal unavailable'))
    return this.call(name, { ...args, tabId: this.id(terminal) }, context)
  }

  async callMcpOperation (name: string, args: any, terminal: BaseTerminalTabComponent<any>, context: TabToolContext & { signal: AbortSignal; beforeInput: () => void; onInput: () => void }): Promise<any> {
    context.beforeInput()
    if (!this.allTabs().includes(terminal)) throw new Error('Terminal unavailable')
    const tabId = this.id(terminal)
    if (name === 'ssh_exec' || name === 'sftp_transfer') {
      const usePane = name === 'sftp_transfer' && args.allowPtyFallback === true
      const target = this.attachmentTarget(tabId, context.owner, usePane ? context : undefined)
      const checked = { ...target, valid: () => {
        try { context.beforeInput(); return target.valid() } catch { return false }
      }, pty: usePane ? target.pty : undefined }
      context.onInput()
      return name === 'ssh_exec' ? mcpSshExec(checked, args.command, context.signal) : mcpSftpTransfer(checked, args, context.signal)
    }
    if (name !== 'manage_tab') throw new Error('Unknown external operation')
    if (args.action === 'list_profiles') {
      if (!this.capabilities) throw new Error('Profile provider unavailable')
      const profiles = await this.capabilities.call('list_profiles', {}, terminal, context.beforeInput)
      return { profiles: profiles.filter((profile: any) => !profile.isTemplate && typeof profile.id === 'string').slice(0, 200).map((profile: any) => ({
        id: profile.id.slice(0, 256), name: String(profile.name || '').slice(0, 160), type: String(profile.type || '').slice(0, 32),
      })) }
    }
    if (args.action === 'open_profile') {
      if (!this.capabilities) throw new Error('Profile provider unavailable')
      const result = await this.capabilities.call('open_profile', { profileId: args.profileId }, terminal, () => { context.beforeInput(); context.onInput() })
      return { opened: result.opened }
    }
    if (args.action !== 'select' && this.controlled.has(terminal)) throw Object.assign(new Error('The pane has an active input owner'), { code: 'busy' })
    if (args.action === 'reconnect') {
      const ssh = terminal as BaseTerminalTabComponent<any> & { reconnect?: () => Promise<void>; reconnectOffered?: boolean }
      if (terminal.profile?.type !== 'ssh' || terminal.session?.open || !ssh.reconnectOffered || typeof ssh.reconnect !== 'function') {
        throw Object.assign(new Error('No disconnected SSH reconnection prompt is available'), { code: 'target_closed' })
      }
      context.onInput()
      await ssh.reconnect()
      return { reconnectRequested: true, connected: terminal.session?.open === true }
    }
    if (args.action === 'close') {
      if (!await terminal.canClose()) return { closed: false }
      context.beforeInput()
      if (this.controlled.has(terminal)) throw Object.assign(new Error('The pane has an active input owner'), { code: 'busy' })
      context.onInput()
      if (this.app.tabs.includes(terminal)) await this.app.closeTab(terminal, false)
      else terminal.destroy()
      return { closed: !this.allTabs().includes(terminal) }
    }
    context.onInput()
    if (args.action === 'rename') {
      const result = await this.call('rename_tab', { tabId, title: args.title }, context)
      return { title: result.title }
    }
    if (args.action === 'select') {
      await this.call('select_tab', { tabId }, context)
      return { selected: true }
    }
    const direction: Record<string, string> = { left: 'l', right: 'r', up: 't', down: 'b' }
    const result = args.action === 'split'
      ? await this.call('split_tab', { tabId, direction: direction[args.direction] }, context)
      : await this.call('duplicate_tab', { tabId }, context)
    return { opened: result.opened }
  }

  async call (name: string, args: any, context?: TabToolContext): Promise<any> {
    if (context?.workspace && context.owner && !('terminalTaskScope' in context) && context.preferTmux !== false) {
      context = { ...context, terminalTaskScope: context.scheduledRunId || JSON.stringify(['sidebar', context.logScope || context.owner]) }
    }
    const checkStopped = () => { if (context?.signal?.aborted) throw new Error('Agent task was stopped; command was not sent'); context?.beforeInput?.() }
    checkStopped()
    if (context?.readOnly && TABBY_MUTATIONS.has(name)) throw new Error('只读模式禁止 Tabby 修改操作')
    this.refresh()
    if (name.startsWith('terminal_task_')) {
      if (!this.terminalTasks || !context?.workspace || !context.owner) throw new Error('Terminal tasks require an active workspace')
      if (name === 'terminal_task_start') return this.startTerminalTask(args, context)
      if (!context.scheduledRunId && (name === 'terminal_task_input' || name === 'terminal_task_close')) {
        const runId = typeof args?.id === 'string' ? /^([a-f0-9]{24})\//.exec(args.id)?.[1] : undefined
        if (runId && (await this.taskSchedules?.read())?.runs.some(run => run.id === runId && activeRun(run) && run.leaseUntil > Date.now())) {
          throw new Error('This terminal task is still controlled by its scheduled run. Inspect progress or stop the run before continuing.')
        }
      }
      return this.terminalTasks.call(name, args, this.taskPorts(context))
    }
    if (['list_logs', 'read_log', 'search_log'].includes(name)) {
      if (!this.logs || !context?.logScope) throw new Error('Logs unavailable')
      const scope = context.logScope
      if (name === 'list_logs') return this.logs.list(scope)
      const id = args.logId
      if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw new Error('Log unavailable')
      if (name === 'search_log' && (typeof args.query !== 'string' || !args.query.length || args.query.length > 256)) throw new Error('query must contain 1..256 characters')
      const cursorKey = scope + ':' + id + ':' + (name === 'search_log' ? args.query : '')
      const token = args.cursor ? this.streamTokens.inspect(args.cursor, cursorKey) : undefined
      const offset = token?.offset || 0
      const high = token && token.stream !== 'follow' ? Number(token.stream) : undefined
      if (high !== undefined && (!Number.isSafeInteger(high) || high < offset)) throw new Error('Cursor unavailable')
      const limit = name === 'search_log' ? 65536 : Math.max(2, Math.min(20000, Number(args.maxChars) || 8000))
      const result = await this.logs.read(scope, id, offset, limit, high, context.signal)
      checkStopped()
      if (name === 'search_log') {
        const hits = []; let responseChars = 0; let index = result.text.indexOf(args.query)
        while (index >= 0 && hits.length < 50 && responseChars < 8000) {
          const at = offset + Math.max(0, index - 80)
          responseChars += args.query.length + 160
          hits.push({ text: result.text.slice(Math.max(0, index - 80), index + args.query.length + 80), cursor: this.streamTokens.encode(scope + ':' + id + ':', String(result.readEnd), at) })
          index = result.text.indexOf(args.query, index + 1)
        }
        const partial = result.hasMore || index >= 0
        const next = index >= 0 ? offset + index : result.hasMore ? result.offset - Math.min(args.query.length - 1, result.text.length - 1) : result.offset
        return { hits, partial, nextCursor: partial ? this.streamTokens.encode(cursorKey, String(result.readEnd), next) : undefined, logState: result.logState, reason: result.reason, scannedRange: [offset, result.offset] }
      }
      return { ...result, followCursor: this.streamTokens.encode(cursorKey, 'follow', result.readEnd), nextCursor: result.hasMore ? this.streamTokens.encode(cursorKey, String(result.readEnd), result.offset) : undefined }
    }
    if (name.startsWith('attachment_')) {
      if (!this.attachments || !context?.owner) throw new Error('Attachments require an active session')
      const owner = context.owner
      if (name === 'attachment_list') return this.attachments.list(owner)
      if (name === 'attachment_status') return this.attachments.wait(owner, args.operationId, Math.max(0, Math.min(10000, Number(args.waitMs) || 0)))
      if (name === 'attachment_cancel') return this.attachments.cancel(owner, args.operationId)
      if (name === 'attachment_upload' || name === 'attachment_download') {
        const target = this.attachmentTarget(args.tabId, owner)
        const operation = this.attachments.start(owner, target, name === 'attachment_upload' ? 'upload' : 'download', args)
        return this.attachments.wait(owner, operation.operationId)
      }
      throw new Error('Unknown attachment operation')
    }
    if (name === 'list_tabs') return this.tabEntries().map(({ tab, tabNumber, paneNumber, paneCount }) => ({
      tabNumber, paneNumber, paneCount, id: this.id(tab), title: tab.title, type: tab instanceof BaseTerminalTabComponent ? 'terminal' : 'other',
      active: tab === this.app.activeTab || (tab.topmostParent === this.app.activeTab && this.app.activeTab instanceof SplitTabComponent && this.app.activeTab.getFocusedTab() === tab),
      terminalOpen: tab instanceof BaseTerminalTabComponent ? !!tab.session?.open : undefined,
      profileType: tab instanceof BaseTerminalTabComponent ? tab.profile?.type : undefined,
      sshTarget: tab instanceof BaseTerminalTabComponent && tab.profile?.type === 'ssh' ? `${(tab.profile as any)?.options?.user || ''}@${(tab.profile as any)?.options?.host || ''}:${(tab.profile as any)?.options?.port || 22}` : undefined,
      controlledByAI: tab instanceof BaseTerminalTabComponent ? this.controlled.has(tab) : undefined,
      outputScope: tab instanceof BaseTerminalTabComponent && context?.terminalContext ? this.outputScope(tab, context) : undefined,
    }))
    if (name === 'read_window') {
      const root = this.windowRoot()
      this.windowControls.clear()
      const elements = Array.from(root.querySelectorAll('button,input,textarea,select,a[href],[role="button"],[role="tab"],[role="checkbox"]')).filter(element => this.visibleControl(element) && (!context?.terminalContext || this.sidebarWindowControl(element))).slice(0, 150)
      const controls = elements.map(element => {
        const id = this.controlId(element)
        this.windowControls.set(id, { element, root })
        const field = element as HTMLInputElement
        return { id, tag: element.tagName.toLowerCase(), label: element.getAttribute('aria-label') || element.getAttribute('title') || element.getAttribute('placeholder') || (element.textContent || '').trim().slice(0, 150),
          value: field.type === 'password' ? undefined : field.value, checked: field.type === 'checkbox' ? field.checked : undefined, disabled: !!field.disabled }
      })
      // The window body can include xterm accessibility text and sidebar history.
      const text = context?.terminalContext && root === document.body ? '' : (root as HTMLElement).innerText || ''
      return { dialog: root !== document.body, text: text.slice(0, 20000), truncated: text.length > 20000, controls }
    }
    if (name === 'interact_window') {
      const entry = this.windowControls.get(args?.controlId)
      if (!entry || !entry.element.isConnected || entry.root !== this.windowRoot() || !this.visibleControl(entry.element)) throw new Error('Application control is stale; call read_window again')
      if (context?.terminalContext && !this.sidebarWindowControl(entry.element)) throw new Error('This control is unavailable to sidebar tools')
      this.interactControl(entry.element, args)
      return { done: true, next: 'Call read_window or read_tab to verify the resulting state.' }
    }
    if (TABBY_OPERATIONS.some(tool => tool.name === name) && !['close_tab', 'duplicate_tab', 'rename_tab', 'split_tab', 'layout_tabs'].includes(name)) {
      if (!this.capabilities) throw new Error('Tabby capability service is unavailable')
      return this.capabilities.call(name, args || {}, args?.tabId ? this.find(args.tabId) : undefined, checkStopped)
    }
    if (!args || typeof args.tabId !== 'string') throw new Error('tabId is required')
    // Resolve once before any await. Writes and subsequent checks require a stable pane ID.
    const position = /^tab\s*(\d+)$/i.exec(args.tabId.trim())
    if (position) {
      if (name !== 'read_tab' && name !== 'select_tab') throw new Error('Use the exact pane id from list_tabs or read_tab for this operation. Tab positions can change.')
      args = { ...args, tabId: this.paneAt(Number(position[1])) }
    }
    const tab = this.find(args.tabId)
    const direct = tab instanceof BaseTerminalTabComponent && this.controlled.get(tab)?.directTarget
    if (name === 'send_input' || name === 'send_keys') {
      if (args.shellCommand !== undefined && (typeof args.shellCommand !== 'boolean' || name !== 'send_input' ||
          args.mode !== 'terminal_input' || args.shellCommand && (args.submit !== true || typeof args.text !== 'string' || !args.text.trim()))) {
        throw new Error('shellCommand is a boolean for terminal_input. A shell command requires text and submit=true.')
      }
      if (args.mode === 'terminal_input' || direct && (name === 'send_keys' || args.mode === 'stdin')) {
        if (!(tab instanceof BaseTerminalTabComponent)) throw new Error('This tab is not a terminal')
        return this.sendTerminalInput(tab, name, args, context)
      }
      if (direct) throw new Error('Direct terminal input owns this tab. Verify the result and release_tab before starting a command.')
    }
    const binding = name === 'read_tab' && tab instanceof BaseTerminalTabComponent &&
      context?.terminalContext && context.terminalContext() !== tab && this.canBind(tab, context)
      ? this.terminalTarget(tab) : undefined
    const liveTerminal = direct || name === 'read_tab' && args.mode === 'terminal'
    const fingerprint = !liveTerminal && context?.terminalTaskScope && context.workspace && tab instanceof BaseTerminalTabComponent
      ? this.routeFingerprint(tab, context) : undefined
    const command = name === 'send_input' && args.submit === true && args.mode !== 'stdin'
    const ownedHop = tab instanceof BaseTerminalTabComponent && this.controlled.get(tab)?.hopMarker
    if (ownedHop && command) throw new Error('The nested SSH command still owns the terminal. Read it and use stdin to respond.')
    let candidateRoute = !liveTerminal && !ownedHop && tab instanceof BaseTerminalTabComponent ? this.routedTasks.get(tab) : undefined
    let hop: SSHHop | undefined | null
    if (fingerprint && context && tab instanceof BaseTerminalTabComponent && !ownedHop && ['send_input', 'send_keys', 'read_tab'].includes(name)) {
      const session = tab.session
      // An outer profile may name a saved shell (or several identical tabs).
      // Establish the live destination before resolving that profile's task.
      if (context.preferTmux !== false) {
        try {
          hop = await this.nestedSSH(tab, context)
        } catch (error) {
          if (name !== 'read_tab') throw error
          // Process inspection may be unavailable. Keep the live screen readable.
          hop = null
        }
        checkStopped()
        if (session !== tab.session) throw new Error('The terminal changed while checking the SSH destination')
        if (name !== 'read_tab') this.checkDestination(tab, context, hop)
      }
      if (hop) {
        candidateRoute = undefined
        if (command) {
          if (args.mode && args.mode !== 'command') throw new Error('Unknown input mode')
          return this.launchNested(tab, hop, { key: 'hop-' + randomBytes(16).toString('hex'),
            title: `SSH · ${tab.title}`.slice(0, 120), command: args.text }, context)
        }
      } else {
        await this.restoreTaskRoute(tab, context, fingerprint)
        checkStopped()
        candidateRoute = this.routedTasks.get(tab)
        if (hop === null && candidateRoute?.fingerprint === fingerprint && !candidateRoute?.existing) {
          if (name !== 'read_tab') throw new Error('The current SSH destination is unknown. Inspect the saved task by ID before continuing.')
          candidateRoute = undefined
        }
      }
    }
    const managedRoute = candidateRoute?.fingerprint === fingerprint ? candidateRoute : undefined
    if (name === 'read_tab' && managedRoute && (args.mode === 'delta' || args.cursor || args.maxChars !== undefined)) {
      throw new Error('Delta reads are unavailable on a managed tmux route. Read a snapshot of this tab for task output.')
    }
    const observation = { wakeReason: 'immediate', waitedMs: 0 }
    let access: TaskOutput | false | undefined
    let readSession: BaseTerminalTabComponent<any>['session'] | undefined = undefined
    if (name === 'read_tab' && !managedRoute) {
      const current = tab
      const waitMs = Math.max(0, Math.min(30000, Number(args.waitMs ?? (current instanceof BaseTerminalTabComponent && this.controlled.has(current) ? 1000 : 0)) || 0))
      if (!['snapshot', 'terminal', 'delta', undefined].includes(args.mode)) throw new Error('Invalid read mode')
      if (current instanceof BaseTerminalTabComponent) {
        readSession = current.session
        access = this.readAccess(current, context, binding)
        if (access !== false) this.capture(current, context)
        if (args.mode === 'delta') {
          if (access === false) throw new Error('Terminal output is unavailable. Check the current session and input owner with list_tabs.')
          return this.readStream(current, { ...args, waitMs }, context, access, binding)
        }
        if (args.cursor || args.maxChars !== undefined) throw new Error('cursor/maxChars require delta mode')
        const canWait = access !== false && access?.end === undefined
        if (args.waitFor) {
          if (!['output', 'completion', 'either'].includes(args.waitFor)) throw new Error('Invalid waitFor')
          if (waitMs && canWait) {
            const started = Date.now()
            observation.wakeReason = await this.waitStream(current, this.output.cursor(current), waitMs, args.waitFor, context?.signal, undefined, access || undefined)
            observation.waitedMs = Date.now() - started
          }
        } else if (waitMs && canWait) {
          const state = this.controlled.get(current)
          const sinceCursor = state?.owner === (context?.owner || 'legacy') ? state.observedCursor : undefined
          const started = Date.now()
            observation.wakeReason = await this.waitForTerminal(current, waitMs, context?.signal, sinceCursor, access || undefined)
          observation.waitedMs = Date.now() - started
        }
      } else {
        if (args.mode === 'delta' || args.mode === 'terminal' || args.cursor || args.waitFor) throw new Error('Terminal parameters require a terminal')
        if (waitMs) await this.waitForTerminal(current, waitMs, context?.signal)
      }
      checkStopped()
      this.find(args.tabId)
    }
    if (!ownedHop && context?.terminalTaskScope && tab instanceof BaseTerminalTabComponent) {
      const route = managedRoute
      if (route && !['list_tabs', 'select_tab'].includes(name)) {
        if (route.session !== tab.session) throw new Error('The target terminal changed. Read the saved tmux task to recover it.')
        if (route.needsRead && (name === 'send_input' || name === 'send_keys')) throw new Error(`Recovered tmux task ${route.id}. Read a fresh read_tab snapshot before continuing. Do not replay the previous command.`)
        const ports = { ...this.taskPorts(context), managedShell: true, existing: route.existing }
        const id = route.id
        if (name === 'read_tab') {
          if (args.mode !== undefined && args.mode !== 'snapshot') throw new Error('Invalid read mode')
          let current: TerminalTaskObservation | undefined
          const end = Date.now() + Math.min(Math.max(0, Number(args.waitMs) || 0), 10000)
          do {
            current = await this.terminalTasks!.call('terminal_task_read', { id }, ports)
            if (current!.state !== 'running' || !('pending' in current!) || !current.pending || current.commandExit !== undefined || Date.now() >= end) break
            await new Promise(resolve => setTimeout(resolve, 125))
          } while (!context.signal?.aborted)
          checkStopped()
          if (current?.state === 'missing' && current.closed) {
            if (binding) this.readAccess(tab, context, binding)
            // Explicitly discarded results have no output left to inspect.
            route.needsRead = false
            this.observedHops.delete(tab)
            return { tabId: args.tabId, title: tab.title, commandState: 'ended', taskId: id, text: '', closed: true }
          }
          if (!current || current.state !== 'running' && current.state !== 'exited' || current.commandOwner !== id) {
            throw new Error(`The saved tmux task ${id} is unavailable. The original command may have run; inspect its record.`)
          }
          const server = await this.serverIdentity(tab)
          if (binding) this.readAccess(tab, context, binding)
          if (tab.session !== route.session || !tab.session?.open) throw new Error('Terminal changed while inspecting the recovered task')
          route.needsRead = false
          this.observedHops.delete(tab)
          route.observation = current.observation
          return { tabId: args.tabId, title: tab.title, server: { ...server, cwd: current.paneCwd || current.cwd }, controlledByAI: true,
            text: current.output, commandState: current.state === 'exited' ? 'ended' : current.pending && current.commandExit === undefined ? 'running' : 'prompt',
            exitCode: current.commandExit ?? current.exitCode, taskId: id, taskObservation: current.observation }
        }
        if (name === 'send_input' && args.mode === 'stdin' || name === 'send_keys') {
          const verified = await this.verifyObservation(args, context)
          const observation = verified?.taskObservation ?? route.observation
          if (!observation) throw new Error('Read a fresh read_tab snapshot before answering the tmux task')
          const current: TerminalTaskObservation = await this.terminalTasks!.call('terminal_task_read', { id }, ports)
          if (current.state !== 'running' || current.commandOwner !== id || !current.pending || current.commandExit !== undefined) throw new Error('The tmux command is no longer running')
          const input = name === 'send_input' ? { text: args.text, submit: !!args.submit } :
            { key: (args.ctrl ? 'C-' : '') + (args.alt ? 'M-' : '') + (args.shift ? 'S-' : '') +
              (args.key === 'Backspace' ? 'BSpace' : args.key === 'Delete' ? 'DC' : args.ctrl && typeof args.key === 'string' ? args.key.toLowerCase() : args.key), repeat: args.repeat }
          route.observation = undefined
          const send = () => this.terminalTasks!.call('terminal_task_input', { id, observation, ...input }, ports)
          return route.existing ? this.holdTaskPane(tab, route.session, context, send) : send()
        }
        if (name === 'release_tab') {
          this.taskViews.releaseRoutes(context.owner, { workspace: ports.workspace, id })
          return { released: true, taskId: id }
        }
        if (name === 'attach_process') throw new Error('Use read_tab and send_input(stdin) for the managed tmux task')
      }
      if (name === 'send_input' && args.submit === true && args.mode !== 'stdin' && typeof args.text === 'string') {
        if (args.mode && args.mode !== 'command') throw new Error('Unknown input mode')
        if (!args.text.trim() || args.text.length > TERMINAL_INPUT_MAX_LENGTH || args.text.includes('\0')) throw new Error('A valid shell command is required')
        return this.routeTaskCommand(tab, args, context)
      }
    }
    if (name === 'close_tab') {
      if (this.app.tabs.includes(tab)) await this.app.closeTab(tab, true)
      else {
        // AppService.closeTab only accepts top-level tabs; leaf panes must use
        // their own close check and destruction lifecycle.
        if (!await tab.canClose()) return { closed: false, tabId: args.tabId }
        checkStopped()
        tab.destroy()
      }
      return { closed: !this.allTabs().includes(tab), tabId: args.tabId }
    }
    if (name === 'duplicate_tab') {
      const opened = await this.app.duplicateTab(tab)
      return { opened: !!opened, tabId: opened ? this.id(opened) : undefined }
    }
    if (name === 'rename_tab') {
      if (typeof args.title !== 'string' || args.title.length > 200) throw new Error('title must be a string of at most 200 characters')
      tab.customTitle = args.title
      tab.setTitle(args.title)
      this.app.emitTabsChanged()
      return { tabId: args.tabId, title: tab.title }
    }
    if (name === 'split_tab' || name === 'layout_tabs') {
      let parent = tab.topmostParent
      if (!(parent instanceof SplitTabComponent) && name === 'split_tab') {
        if (!['r', 'l', 't', 'b'].includes(args.direction)) throw new Error('Invalid split direction')
        this.app.removeTab(tab)
        parent = this.app.wrapAndAddTab(tab)
      }
      if (!(parent instanceof SplitTabComponent)) throw new Error('This pane is not inside a split container')
      if (name === 'split_tab') {
        if (!['r', 'l', 't', 'b'].includes(args.direction)) throw new Error('Invalid split direction')
        const opened = await parent.splitTab(tab, args.direction)
        return { opened: !!opened, tabId: opened ? this.id(opened) : undefined }
      }
      if (args.action === 'equalize') parent.equalize()
      else if (args.action === 'maximize') parent.maximize(tab)
      else if (args.action === 'restore') parent.maximize(null)
      else if (args.action === 'explode') this.app.explodeTab(parent)
      else throw new Error('Unknown layout action')
      return { done: true, next: 'Call list_tabs to inspect the layout.' }
    }
    if (name === 'release_tab') {
      if (!context?.owner) throw new Error('No active Codex session owns this tab')
      return { released: this.releaseTab(context.owner, args.tabId), tabId: args.tabId }
    }
    if (name === 'select_tab') {
      const top = tab.topmostParent || tab
      this.app.selectTab(top)
      if (top instanceof SplitTabComponent) top.focus(tab)
      return { selected: args.tabId, title: tab.title }
    }
    if (name === 'read_tab') {
      const maxLines = Math.max(1, Math.min(300, Number(args.maxLines) || 100))
      if (tab instanceof BaseTerminalTabComponent) {
        if (context?.terminalContext && readSession !== tab.session) throw new Error('Terminal session changed during observation')
        const target = this.terminalTarget(tab), observedStream = target.stream
        const scope = context?.logScope || context?.owner
        const baseline = this.output.cursor(tab)
        const [server, runningProcesses] = await Promise.all([this.serverIdentity(tab), liveTerminal ? null : this.processes(tab)])
        if (target.session !== tab.session || observedStream !== this.output.streamId?.(tab)) throw new Error('Terminal session changed during observation')
        checkStopped()
        if (this.readAccess(tab, context, binding) !== access) throw new Error('Terminal output access changed during observation')
        const state = this.controlled.get(tab)
        if (context?.owner && !context.recheckingInput && readSession === tab.session && (!state || state.directTarget && state.owner === context.owner) &&
            !this.output.isSuppressed?.(tab) && this.sameTerminal(tab, target)) {
          this.terminalSnapshots.set(tab, { owner: context.owner, scope: context.logScope, target, cursor: baseline })
        }
        const commandState = state?.completion || (this.completedCommands.get(tab) === tab.session ? 'prompt' : 'unknown')
        const hopExit = this.hopExits.get(tab)
        const identity = { tabId: args.tabId, title: tab.title, server,
          ...(hop || state?.hopMarker ? { execution: 'nested_ssh', serverScope: 'outer' } : {}),
          commandState: state?.hopMarker ? 'running' : commandState,
          ...observation, runningProcesses, controlledByAI: !!state,
          ...(!state && hopExit && hopExit.session === tab.session && hopExit.owner === context?.owner && { exitCode: hopExit.code }) }
        if (access === false) return { ...identity, outputScope: 'metadata', text: '', note: 'This pane is unavailable to this read. Check the current session and input owner with list_tabs.' }
        this.capture(tab, context)
        if (this.output.isSuppressed?.(tab)) return { ...identity, text: '[Attachment transfer in progress; payload omitted. Use attachment_status.]', commandState: 'running' }
        const observedCursor = access?.end ?? this.output.cursor(tab)
        const nextCursor = scope && observedStream ? this.streamTokens.encode(scope, observedStream, Math.min(baseline, observedCursor), this.completionRevisions.get(tab) || 0) : undefined
        const observed = () => {
          if (state?.owner !== (context?.owner || 'legacy')) return
          state.observedCursor = Math.max(state.observedCursor, observedCursor)
          const task = state.shellTask
          if (task?.phase === 'sent' && !state.completion && !context?.recheckingInput &&
              !runningProcesses?.length && observedCursor > task.start && !this.shellIntegration.has(tab)) {
            const current = shellLine(tab)
            // xterm may still be showing the old prompt while the echo of
            // the command is arriving. Match the tail of the new output too.
            const tail = this.output.readSince(tab, Math.max(task.start, observedCursor - 1024), 1024).text.trimEnd()
            if (current && !current.dirty && tail.endsWith(current.prompt)) {
              task.observed = { cursor: observedCursor, prompt: current.prompt }
            }
          }
        }
        const xterm = (tab.frontend as any)?.xterm
        const buffer = xterm?.buffer?.active
        const taskScreen = access && access.end === undefined &&
          (access.attached || !access.startedInAlternateScreen && buffer?.type === 'alternate' && observedCursor > access.start)
        if (buffer && typeof buffer.getLine === 'function' && (!access || taskScreen)) {
          const start = Math.max(access ? buffer.baseY ?? 0 : 0, buffer.length - maxLines)
          const lines: string[] = []
          for (let i = start; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) || '')
          const text = lines.join('\n'), safeText = this.output.sanitizeView?.(tab, text) ?? text
          if (!access && !state && context?.owner && safeText === text) {
            if (hop) this.observedHops.set(tab, { owner: context.owner, session: tab.session, hop })
            else if (hop === undefined && fingerprint) this.observedHops.delete(tab)
            if (idleHopPrompt(tab)) this.hopSnapshots.set(tab, { owner: context.owner, cursor: baseline, session: tab.session })
          }
          const interaction = safeText === text ? terminalInteractionState(xterm, start) : undefined
          observed()
          return { ...identity, text: safeText.slice(-20000), truncated: start > 0 || text.length > 20000, nextCursor, cursorRelation: 'before_snapshot', interaction }
        }
        const start = Math.max(access?.start ?? 0, observedCursor - 20000)
        const slice = this.output.readSince(tab, start, observedCursor - start)
        observed()
        const lines = slice.text.split('\n')
        return { ...identity, text: access ? lines.slice(-maxLines).join('\n') : slice.text, truncated: slice.truncated || !!access && (lines.length > maxLines || start > access.start), nextCursor,
          cursorRelation: 'before_snapshot', note: access ? 'Output from this task’s command.' : '终端界面尚未就绪，仅有插件启动后的输出。' }
      }
      const nodes: Node[] = (tab.hostView as any)?.rootNodes || []
      const text = nodes.map(node => node.textContent || '').join('\n').trim()
      const controls = this.controls(tab).slice(0, 100).map(element => {
        const field = element as HTMLInputElement
        return {
          id: this.controlId(element), tag: element.tagName.toLowerCase(),
          label: element.getAttribute('aria-label') || element.getAttribute('title') || element.getAttribute('placeholder') || (element.textContent || '').trim().slice(0, 100),
          value: field.type === 'password' ? undefined : field.value,
          checked: field.type === 'checkbox' ? field.checked : undefined,
        }
      })
      return { tabId: args.tabId, title: tab.title, text: text.slice(0, 20000), truncated: text.length > 20000, controls }
    }
    if (name === 'send_input') {
      if (!(tab instanceof BaseTerminalTabComponent)) throw new Error('This tab is not a terminal')
      if (!tab.session?.open) throw new Error('The terminal session is closed')
      if (!context?.terminalContext) this.capture(tab, context)
      if (typeof args.text !== 'string' || args.text.length > TERMINAL_INPUT_MAX_LENGTH) throw new Error('text must be a string of at most 10,000 characters')
      const owner = context?.owner || 'legacy'
      const existing = this.controlled.get(tab)
      if (existing && existing.owner !== owner) throw new Error(`Tab ${args.tabId} is controlled by another Codex session`)
      if (args.mode === 'stdin') {
        await this.verifyObservation(args, context)
        const state = await this.verifyInteraction(tab, owner, checkStopped)
        checkStopped()
        this.sendControlled(state, args.text + (args.submit ? '\r' : ''), context)
        return { sent: true, tabId: args.tabId, submitted: !!args.submit, mode: 'stdin' }
      }
      if (args.mode && args.mode !== 'command') throw new Error('Unknown input mode')
      const original = context?.preferTmux === false && args.submit === true
      const input = this.lastInput.get(tab)
      const previous = existing?.shellTask
      if (existing && (!original || !this.canContinueShell(existing, context))) return { sent: false, blocked: true, reason: 'A command already owns this tab. Use stdin mode to interact with it, or wait for it to finish before starting another command.' }
      const changed = () => this.controlled.get(tab) !== existing || existing?.shellTask !== previous ||
        !!existing && !this.canContinueShell(existing, context)
      const session = tab.session
      const running = await this.processes(tab)
      checkStopped()
      const routedPrompt = context?.verifiedShell === session
      const verifiedPrompt = () => this.sshPrompts.get(tab) === session || original && this.editablePrompt(tab, context)
      const lostTaskPrompt = () => (routedPrompt || context?.allowTakeover === false && this.shellIntegration.has(tab)) && !verifiedPrompt()
      const sameSshShell = context?.allowTakeover === false && tab.profile?.type === 'ssh' && !!(tab as any).sshSession?.open &&
        verifiedPrompt() && !this.alternateScreen(tab)
      if (!routedPrompt && (running?.length || running === null && !sameSshShell)) {
        if (running?.some(isSSHClient)) return { sent: false, blocked: true, reason: 'Preserved the SSH connection. Read the destination with read_tab(mode=terminal). Use mode=terminal_input with submit=true and shellCommand=true for a command at the remote shell prompt, or shellCommand=false for a literal program reply.' }
        if (existing && running?.length) return { sent: false, blocked: true, reason: 'A foreground process is running. Read the terminal again.' }
        if (context?.allowTakeover === false) return { sent: false, blocked: true, reason: 'Foreground process is running or cannot be verified idle; no automatic interruption is allowed.' }
        if (args.foregroundTaskNeeded === true) return { sent: false, blocked: true, reason: 'Existing foreground task is needed; wait for it or interact using stdin mode if this session owns it.', runningProcesses: running }
        if (running?.length && args.foregroundTaskNeeded !== false) return { sent: false, blocked: true, reason: 'Inspect the existing process and decide whether the current task needs it before sending a new command.', runningProcesses: running }
        // The task authorizes takeover. Unknown enumeration (common over SSH)
        // is not a reason to ask the user, nor evidence that Ctrl+C is needed.
        if (running?.length) {
          if (tab.session !== session || this.controlled.has(tab)) throw new Error('The terminal changed before takeover')
          tab.sendInput('\x03')
          let remaining: string[] | null = running
          for (let attempt = 0; attempt < 6; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 300))
            checkStopped()
            if (tab.session !== session || !session.open || this.controlled.has(tab)) throw new Error('The terminal changed during takeover')
            remaining = await this.processes(tab)
            checkStopped()
            if (remaining === null || !remaining.length) break
          }
          if (remaining === null || remaining.length) throw new Error('The previous process could not be confirmed stopped after Ctrl+C; command was not sent')
        }
      }
      checkStopped()
      if (changed()) throw new Error('The terminal was taken by another command during takeover')
      if (tab.session !== session) throw new Error('The terminal session changed before the command was sent')
      if (!tab.session?.open) throw new Error('The terminal session closed before the command was sent')
      const server = await this.serverIdentity(tab)
      checkStopped()
      if (tab.session !== session || changed()) throw new Error('Terminal changed while reading its identity')
      if (original && (this.alternateScreen(tab) || !running?.length && this.lastInput.get(tab) !== input)) {
        return { sent: false, blocked: true, reason: 'The terminal is in an interactive screen or received other input. Read it again before sending a command.' }
      }
      const sshPromptValid = () => verifiedPrompt() && !this.alternateScreen(tab) && !!(tab as any).sshSession?.open
      if (sameSshShell && !sshPromptValid()) {
        return { sent: false, blocked: true, reason: 'The target shell prompt is no longer verified idle.' }
      }
      if (lostTaskPrompt()) return { sent: false, blocked: true, reason: 'The target shell prompt is no longer verified idle.' }
      if (original && (this.shellIntegration.get(tab) === 'busy' || input?.editingPrompt && !verifiedPrompt())) {
        return { sent: false, blocked: true, reason: 'Cannot verify that the current line belongs to the shell. No input was sent.' }
      }
      const command = args.text.slice(0, 120)
      const state = existing || this.lock(tab, owner, command)
      if (original) {
        state.shellTask = { phase: 'preparing', start: this.output.cursor(tab) }
        if (existing) {
          this.completedCommands.delete(tab)
          state.completion = undefined
          state.command = command
          state.startedAt = Date.now()
          this.publishControls()
        }
      }
      // A prompt between pasted lines does not prove the entire batch finished.
      // Multiline submissions require explicit release after inspecting their results.
      state.automaticCompletion = !/[\r\n]/.test(args.text)
      let commandText = args.text
      const exitMarker = args.exitCodeShell === 'posix' ? randomBytes(16).toString('hex') : undefined
      if (exitMarker) {
        const quotedCommand = args.text.replace(/'/g, "'\\''")
        commandText = `eval '${quotedCommand}'; command printf '\\033]1337;TabbyAIExit=${exitMarker}:%s\\007' "$?"`
      }
      if (context?.sudoLease && args.submit) {
        let leases = this.sudoLeases.get(owner)
        if (!leases) { leases = new Map(); this.sudoLeases.set(owner, leases) }
        let entry = leases.get(tab)
        if (!entry || entry.session !== tab.session) { entry = { lease: new SudoWorkflowLease(), session: tab.session }; leases.set(tab, entry) }
        commandText = entry.lease.wrap(commandText)
        state.automaticCompletion = false
      }
      const exit = args.waitForExitMs ? this.observeExit(state, args.waitForExitMs, exitMarker, context?.signal) : undefined
      if (sameSshShell && !sshPromptValid() || lostTaskPrompt()) {
        if (this.controlled.get(tab) === state) this.release(tab)
        return { sent: false, blocked: true, reason: 'The target shell prompt is no longer verified idle.' }
      }
      try {
        if (original && context && state.shellTask) {
          const line = shellLine(tab, input?.editRow)
          if (line?.dirty) await this.clearShellLine(state, line, context)
          state.shellTask.phase = 'sent'
          state.shellTask.start = this.output.cursor(tab)
        }
        this.sendControlled(state, args.submit ? prefixShellCommand(commandText) + '\r' : commandText, context, !!args.submit)
      } catch (error) {
        if (this.controlled.get(tab) === state) this.release(tab)
        throw error
      }
      if (args.submit) this.showShellCommand(state, args.text)
      if (!args.submit) this.release(tab)
      if (!exit) return { sent: true, tabId: args.tabId, server, submitted: !!args.submit, userInputLocked: !!args.submit,
        ...(original && { note: 'Read the result and verify the prompt. Keep control for the next command in this task without release_tab. Input unlocks at task end.' }) }
      const exitCode = await exit
      return { sent: true, tabId: args.tabId, server, submitted: true, userInputLocked: this.controlled.get(tab) === state, exitCode }
    }
    if (name === 'attach_process') {
      if (!(tab instanceof BaseTerminalTabComponent) || !tab.session?.open) throw new Error('An open terminal is required')
      if (!context?.owner || typeof args.purpose !== 'string' || !args.purpose.trim() || typeof args.expectedProcess !== 'string') throw new Error('An active task, expectedProcess and purpose are required')
      if (this.controlled.has(tab)) throw new Error('This terminal is already controlled; inspect its owner before attaching')
      const session = tab.session
      const processes = await this.processes(tab)
      checkStopped()
      const remote = processes === null ? await this.remoteProcess(tab, args.expectedProcess) : null
      checkStopped()
      if (processes === null && !remote) throw new Error('Cannot verify the existing agent process in this terminal: independent SSH exec, Linux /proc and an exact foreground PTY identity are required. Input was not sent; the agent was preserved. Inspect the connection capabilities; do not restart it merely because it is waiting for input.')
      if (processes !== null && !matchesProcess(processes, args.expectedProcess)) throw new Error('The expected agent process is not running locally. For direct interaction with the specified terminal, including manual SSH, use read_tab(mode=terminal) then send_input or send_keys with mode=terminal_input.')
      if (tab.session !== session || !session.open || this.controlled.has(tab)) throw new Error('The terminal changed while inspecting the process')
      const state = this.lock(tab, context.owner, `交互：${args.expectedProcess}`)
      if (context.terminalContext) this.trackTaskOutput(state, context, true)
      state.expectedProcess = args.expectedProcess
      state.remoteProcess = remote || undefined
      state.observedProcess = true
      return { attached: true, tabId: args.tabId, expectedProcess: args.expectedProcess, userInputLocked: true, note: 'Existing process preserved; use send_keys or send_input(mode=stdin), then read_tab to verify.' }
    }
    if (name === 'send_keys') {
      if (!(tab instanceof BaseTerminalTabComponent)) throw new Error('This tab is not a terminal')
      await this.verifyObservation(args, context)
      const state = await this.verifyInteraction(tab, context?.owner || 'legacy', checkStopped)
      checkStopped()
      const sequence = terminalKeySequence(args, !!(tab.frontend as any)?.xterm?.modes?.applicationCursorKeysMode)
      this.sendControlled(state, sequence, context)
      return { sent: true, tabId: args.tabId, key: args.key, shift: !!args.shift, alt: !!args.alt, ctrl: !!args.ctrl, repeat: args.repeat ?? 1, note: 'Read the terminal to verify the effect before the next action.' }
    }
    if (name === 'interact_tab') {
      if (tab instanceof BaseTerminalTabComponent) throw new Error('Use send_input for terminal tabs')
      const element = this.controls(tab).find(item => this.controlId(item) === args.controlId)
      if (!element) throw new Error('Control is no longer available; call read_tab again')
      this.interactControl(element, args)
      return { tabId: args.tabId, controlId: args.controlId, action: args.action, done: true }
    }
    throw new Error(`Unknown Tabby tool: ${name}`)
  }

  ngOnDestroy (): void {
    for (const watcher of this.completionWatchers.values()) watcher.unsubscribe()
    this.completionWatchers.clear()
    for (const owner of Array.from(this.sudoLeases.keys())) this.stopSudoLeases(owner)
    for (const capture of this.captures.values()) this.logs?.finish(capture.logId, 'interrupted')
    this.captures.clear()
    this.subscriptions.unsubscribe()
    for (const tab of Array.from(this.controlled.keys())) this.release(tab)
    this.commandNotices.destroy()
    this.taskViews.destroy()
    this.terminalTasks?.destroy()
    this.tabLockBadges.destroy()
    for (const terminal of this.tracked) this.output.unwatch(terminal)
    this.tracked.clear()
  }
}
