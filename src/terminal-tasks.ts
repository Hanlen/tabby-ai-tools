import { verifyRemoteProcess } from './remote-process'
import { hopLaunch } from './terminal-hop'
import { execFile } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import { promises as fs } from 'fs'
import * as path from 'path'
import { execStream } from './attachment-transport'
import type { TransferTarget } from './attachment-transport'
import { redactMemory } from './task-memory'
import { TERMINAL_INPUT_MAX_LENGTH } from './terminal-limits'
import { currentTaskHostPattern, taskHostPattern, terminalTaskHostProbe } from './terminal-task-host'
import { localTmuxPaths, parseTerminalRoute, sshPaneDirectoryProbe, terminalRouteProbe } from './terminal-task-route'
import type { ExistingTmuxPane, TerminalRouteProbe } from './terminal-task-route'
import { beginTaskOutput, captureTaskOutput, endTaskOutput, readTaskOutput, removeTaskOutput, taskCapturePath } from './terminal-task-capture'

interface SSHIdentity { profileId: string; host: string; username: string; port: number }
export interface TerminalTaskSSH extends SSHIdentity { target: TransferTarget }
interface Task {
  id: string
  title: string
  objective?: string
  cwd: string
  createdAt: number
  socket: string
  ssh?: SSHIdentity
  hostIdentity?: string
  instance?: string
  shell?: boolean
  existing?: ExistingTmuxPane
  shellFallback?: boolean
  viaPane?: boolean
  legacyServer?: string
  routeFingerprint?: string
  tmuxExecutable?: string
}
interface Context {
  workspace: string
  runId?: string
  signal?: AbortSignal
  ssh: (tabId?: string, expected?: SSHIdentity) => TerminalTaskSSH | undefined
  managedShell?: boolean
  reuseFinished?: boolean
  expectedHost?: string
  existing?: ExistingTmuxPane
  shellFallback?: boolean
  beforePaneLaunch?: () => void
  launchInPane?: (line: string, instance: string) => Promise<{ hostIdentity?: string; cwd?: string } | undefined>
  freshPane?: boolean
  routeFingerprint?: string
  tmuxExecutable?: string
}
interface Result { code: number; stdout: string; stderr: string }
type Run = (script: string) => Promise<Result>
export class TmuxUnavailableError extends Error {}

const keyPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/
const scopePattern = /^(manual|[a-f0-9]{24})$/
const socketPattern = /^tabby-task-[a-f0-9]{32}$/
const keyName = /^(?:C-)?(?:M-)?(?:S-)?(?:Enter|Tab|Escape|BSpace|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|DC|[a-z])$/
const random = () => randomBytes(16).toString('hex')
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'"
const safePath = (value: unknown): value is string => typeof value === 'string' && value.startsWith('/') && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value)
const sameSSH = (a: SSHIdentity, b: SSHIdentity) => a.profileId === b.profileId && a.host === b.host && a.username === b.username && a.port === b.port

// Evaluate on the execution host. A GUI-launched Mac may have only the system
// PATH. Keep Homebrew discovery local and leave the task's own PATH untouched.
function tmuxLookup (local: boolean, saved?: string): string {
  const candidates = ['"$(command -v tmux 2>/dev/null)"']
  if (safePath(saved)) candidates.unshift(quote(saved))
  if (local) candidates.push(...localTmuxPaths().map(quote))
  // macOS /bin/sh can parse a case pattern's ')' as the end of $(...).
  return `$(for exe in ${candidates.join(' ')}; do
  if [ "\${exe#/}" != "$exe" ] && [ -f "$exe" ] && [ -x "$exe" ]; then
    printf '%s' "$exe"
    exit 0
  fi
done; exit 1)`
}

function tmux (task: Task): string {
  const target = task.existing ? '-S ' + quote(task.existing.socket) : '-L ' + task.socket
  return `TMUX= TMUX_TMPDIR=/tmp "$tabby_tmux" -u ${target} -f /dev/null`
}
const taskPane = (task: Task) => task.existing?.pane || '%0'
const capturePane = (pane: string) => `capture-pane -pt ${pane} -S -120`
const activity = '#{pane_id}|#{pane_pid}|#{pane_dead}|#{pane_dead_status}|#{session_attached}|#{pane_in_mode}|#{@tabby_input_generation}'
const instanceGuard = (task: Task, condition: string) => task.existing
  ? `#{&&:#{==:#{pid}:#{start_time}:#{session_id},${task.existing.server}:${task.existing.session}},${condition}}`
  : task.instance ? `#{&&:#{==:#{@tabby_task_instance},${task.instance}},${condition}}`
    : task.legacyServer ? `#{&&:#{==:#{pid}:#{start_time},${task.legacyServer}},${condition}}` : condition

function taskFilename (id: unknown): string {
  if (typeof id !== 'string') throw new Error('Invalid terminal task ID')
  const [scope, key, extra] = id.split('/')
  if (extra !== undefined || !key || !scopePattern.test(scope) || !keyPattern.test(key)) throw new Error('Invalid terminal task ID')
  return `${scope}.${key}.json`
}

function publicTask ({ socket, hostIdentity, instance, shell, existing, legacyServer, tmuxExecutable, routeFingerprint, ...task }: Task) {
  const target = existing ? `-S ${quote(existing.socket)} attach-session -t ${quote(existing.session)}` : `-L ${socket} attach-session -t '=task'`
  const [hostFingerprint, , accountFingerprint] = hostIdentity?.split(':') || []
  return { ...task, hostFingerprint, accountFingerprint, managedShell: !!shell, attachCommand: task.shellFallback ? '' : `TMUX= TMUX_TMPDIR=/tmp ${tmuxExecutable ? quote(tmuxExecutable) : 'tmux'} ${target}` }
}
export type TerminalTaskSummary = ReturnType<typeof publicTask>
export type TerminalTaskObservation = TerminalTaskSummary & (
  { state: 'missing' | 'host_unverified' | 'shell'; reason?: 'instance_changed' | 'session_missing'; exitCode?: never; output?: never } |
  { state: 'running' | 'exited'; archived?: boolean; fullScreen?: boolean; exitCode?: number | null; rawExitStatus: string; attachedClients: number; copyMode: boolean; observation: string; screenHash: string; output: string; pid: string; generation: string; pending?: string; commandExit?: number; paneCwd?: string; commandOwner?: string }
)

function checked (result: Result): void {
  if (result.code !== 0) throw new Error(redactMemory(result.stderr.trim(), 600) || `tmux operation failed (${result.code})`)
}

function validPane (pane: ExistingTmuxPane): boolean {
  return !!pane && safePath(pane.socket) && /^\$\d+$/.test(pane.session) && /^%\d+$/.test(pane.pane) && /^\d+:\d+$/.test(pane.server)
}

function bindHost (run: Run, identity: string, task: Task): Run {
  if (!taskHostPattern.test(identity)) throw new Error('Invalid saved terminal task host fingerprint')
  const actual = currentTaskHostPattern.test(identity) ? '$tabby_task_identity' : '${tabby_task_identity%:*}'
  return async script => {
    const result = await run(`${terminalTaskHostProbe}
if [ "${actual}" != ${quote(identity)} ]; then
  printf '%s\\n' 'Terminal task host fingerprint or execution account changed. Reconnect to the original host and account.' >&2
  exit 73
fi
tabby_tmux=${tmuxLookup(!task.ssh && !task.viaPane, task.tmuxExecutable)} || { echo 'tmux is unavailable on the execution host' >&2; exit 127; }
${script}`)
    if (result.code === 73 || result.code === 74) checked(result)
    return result
  }
}

function localExec (script: string, signal: AbortSignal): Promise<Result> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    // In Tabby's renderer Zone.js mutates the frozen listener options passed
    // by Node's child_process signal handler. Manage cancellation ourselves.
    const cancel = () => child.kill()
    const child = execFile('/bin/sh', ['-c', script], { maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      signal.removeEventListener('abort', cancel)
      if (signal.aborted) { reject(signal.reason); return }
      if (error && typeof error.code !== 'number') { reject(error); return }
      resolve({ code: Number(error?.code || 0), stdout, stderr })
    })
    signal.addEventListener('abort', cancel)
  })
}

async function remoteExec (target: TransferTarget, script: string, signal: AbortSignal): Promise<Result> {
  const chunks: Buffer[] = []
  let code = -1, stderr = '', bytes = 0
  await execStream(target, script, signal, async chunk => {
    bytes += chunk.length
    if (bytes > 1024 * 1024) throw new Error('tmux output exceeds the capture limit')
    chunks.push(chunk)
  }, undefined, false, (exit, errors) => { code = exit; stderr = errors })
  return { code, stdout: Buffer.concat(chunks).toString('utf8'), stderr }
}

/** A durable task ID is reserved before launch. Only that first caller may create its tmux server. */
export class TerminalTasks {
  constructor (private root: string) {}

  // Recovery is read-only. Never use startup as the first trust decision for a
  // legacy record, start an SSH connection, or submit a command on a retry.
  async recover (context: Context, onRunning?: (task: TerminalTaskObservation) => void): Promise<string[]> {
    const directory = path.join(this.root, hash(path.resolve(context.workspace)))
    const { tasks } = await this.list(directory, context.runId, true)
    const candidates = tasks.filter(task => !task.shellFallback && task.accountFingerprint)
    const running: string[] = []
    for (let i = 0; i < candidates.length; i += 4) {
      context.signal?.throwIfAborted()
      await Promise.all(candidates.slice(i, i + 4).map(async ({ id }) => {
        try {
          const current: TerminalTaskObservation = await this.call('terminal_task_read', { id }, context)
          if (current.state === 'running' && (!current.managedShell ||
            current.commandOwner === id && current.pending && current.commandExit === undefined)) {
            running.push(id)
            if (!context.signal?.aborted) onRunning?.(current)
          }
        } catch {
          // A disconnected or mismatched host must not prevent other recoveries.
          // A manual read still reports its exact failure.
          context.signal?.throwIfAborted()
        }
      }))
    }
    return running
  }

  // Never infer ownership from the transient Tabby tab number or tmux socket alone.
  async savedRoute (workspace: string, id: string, fingerprint: string): Promise<boolean> {
    const directory = path.join(this.root, hash(path.resolve(workspace)))
    let task: Task
    try { task = await this.load(directory, id) }
    catch (error: any) { if (error.code === 'ENOENT') return false; throw error }
    if (!task.shell || (!task.instance && !task.existing) || task.routeFingerprint !== fingerprint ||
        !task.hostIdentity || !currentTaskHostPattern.test(task.hostIdentity)) {
      throw new Error(`Inspect saved tmux task ${id} before continuing. Its original pane cannot be rebound automatically.`)
    }
    return true
  }

  /** A shell without OSC 133 must never receive probe keystrokes. Use an
   * independent local process or the selected native SSH exec channel. */
  async probeDetached (ssh: TerminalTaskSSH | undefined, cwd: string | null | undefined, signal?: AbortSignal): Promise<TerminalRouteProbe> {
    if (!safePath(cwd) && (!ssh || cwd)) throw new Error('Verify the working directory before starting a detached task')
    const directory = cwd ? `cd ${quote(cwd)} || exit 1` : ''
    const controller = new AbortController()
    const cancel = () => controller.abort()
    const timer = setTimeout(cancel, 4500)
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      signal?.throwIfAborted()
      const result = await this.probePane(ssh, controller.signal, `${directory}
if tabby_tmux=${tmuxLookup(!ssh)}; then
  ${terminalTaskHostProbe}
  printf 'available|%s|%s||%s|\\n' "$(pwd -P)" "$tabby_task_identity" "$tabby_tmux"
else
  printf 'shell|%s||||\\n' "$(pwd -P)"
fi`)
      if (result.code === 75 && ssh) {
        throw new Error('SSH did not report a unique foreground shell directory. No command ran. Inspect the current terminal. Do not substitute the first SSH host, even with an explicit cwd or terminal_task_start.')
      }
      checked(result)
      const probe = parseTerminalRoute(result.stdout)
      if (!probe) throw new Error('The detached execution target could not be verified')
      return probe
    } finally {
      signal?.removeEventListener('abort', cancel)
      clearTimeout(timer)
    }
  }

  // Several terminal channels can share a single OpenSSH transport. Only
  // follow a foreground shell whose output-only marker reached this exact
  // Tabby session, then recheck its ancestry, tty and start time before cd.
  private async probePane (ssh: TerminalTaskSSH | undefined, signal: AbortSignal, script: string): Promise<Result> {
    const run = this.executor(signal, ssh)
    if (!ssh) return run(script)
    const first = await run(sshPaneDirectoryProbe() + '\n' + script)
    if (first.code !== 76) return first
    const unavailable = { code: 75, stdout: '', stderr: '' }
    if (!/^multiple(?: [1-9]\d*){1,16}$/.test(first.stdout.trim())) return unavailable
    const pids = new Set(first.stdout.trim().split(' ').slice(1).map(Number))
    const shell = await verifyRemoteProcess(ssh.target, ['sh', 'ash', 'bash', 'dash', 'zsh', 'ksh', 'mksh', 'fish'], undefined, execStream, pids)
    signal.throwIfAborted()
    if (!shell || !ssh.target.valid()) return unavailable
    return run(sshPaneDirectoryProbe(shell) + '\n' + script)
  }

  async directSSHShell (ssh: TerminalTaskSSH, signal?: AbortSignal): Promise<boolean> {
    const controller = new AbortController()
    const stop = () => controller.abort()
    const timer = setTimeout(stop, 4500)
    signal?.addEventListener('abort', stop, { once: true })
    try {
      signal?.throwIfAborted()
      const result = await this.probePane(ssh, controller.signal, '')
      return result.code === 0
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
    }
  }

  async probeShell (ssh: TerminalTaskSSH | undefined, send: (probe: string) => void, signal?: AbortSignal): Promise<TerminalRouteProbe> {
    const directory = '/tmp/tabby-route-' + random()
    const receipt = directory + '/result'
    const script = directory + '/probe.sh'
    const controller = new AbortController()
    const cancel = () => controller.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
    const timer = setTimeout(cancel, 4500)
    const run = this.executor(controller.signal, ssh)
    let prepared = false
    try {
      checked(await run(`umask 077; mkdir ${directory} && : > ${receipt} && printf '%s' ${quote(terminalRouteProbe(receipt, tmuxLookup(!ssh)))} > ${script}`))
      prepared = true
      controller.signal.throwIfAborted()
      send(`/bin/sh ${script}`)
      while (!controller.signal.aborted) {
        const result = await run(`if [ -s ${receipt} ]; then cat ${receipt}; fi`)
        checked(result)
        if (result.stdout.endsWith('\n')) {
          const route = parseTerminalRoute(result.stdout)
          if (!route) throw new Error('The active tmux pane or shell could not be verified')
          return route
        }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      throw new Error('The selected shell did not confirm its execution target')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (prepared) await this.executor(AbortSignal.timeout(1000), ssh)(`rm -f ${script} ${receipt}; rmdir ${directory}`).catch(() => undefined)
    }
  }

  async call (name: string, args: any, context: Context): Promise<any> {
    if (!path.isAbsolute(context.workspace) || context.runId && !/^[a-f0-9]{24}$/.test(context.runId)) throw new Error('A valid workspace is required for terminal tasks')
    const controller = new AbortController()
    const stop = () => controller.abort()
    const timer = setTimeout(stop, 12000)
    context.signal?.addEventListener('abort', stop, { once: true })
    if (context.signal?.aborted) stop()
    try { return await this.dispatch(name, args, context, controller.signal) }
    finally {
      clearTimeout(timer)
      context.signal?.removeEventListener('abort', stop)
    }
  }

  private async dispatch (name: string, args: any, context: Context, signal: AbortSignal): Promise<any> {
    const directory = path.join(this.root, hash(path.resolve(context.workspace)))
    signal.throwIfAborted()
    if (name === 'terminal_task_list') return this.list(directory, context.runId)
    if (name === 'terminal_task_start') return this.start(directory, args, context, signal)
    if (context.runId && (typeof args?.id !== 'string' || !args.id.startsWith(context.runId + '/'))) throw new Error('Terminal task is outside this scheduled run')
    const task = await this.load(directory, args?.id)
    if (task.viaPane && !args.tabId && !task.shellFallback) {
      if (name === 'terminal_task_read') return { ...publicTask(task), state: 'shell',
        detail: 'Use read_tab on the original nested SSH terminal. After reconnecting, pass a direct native SSH tabId for the final machine and account.' }
      throw new Error('A nested SSH task requires its original terminal or a direct SSH tab on its verified destination')
    }
    if (task.shellFallback) {
      if (name === 'terminal_task_read') return { ...publicTask(task), state: 'shell' }
      throw new Error('This task used the original shell. Use its terminal tab to inspect or continue it.')
    }
    const tabId = args?.tabId
    if (tabId !== undefined && (!task.ssh && !task.viaPane || typeof tabId !== 'string' || !tabId)) throw new Error('An SSH tab ID is only supported for a remote task')
    const ssh = (task.viaPane || task.ssh) ? context.ssh(tabId, task.ssh) : undefined
    if (task.viaPane && (!ssh || !task.hostIdentity)) throw new Error('Reconnect to the verified final SSH host and account first')
    if (task.ssh && (!ssh || ((!tabId || !task.hostIdentity) && !sameSSH(task.ssh, ssh)))) {
      const { profileId, username, host, port } = task.ssh
      throw new Error(`Reconnect the saved SSH profile ${profileId} (${username}@${host}:${port}) first`)
    }
    const exec = this.executor(signal, ssh)
    if (!task.hostIdentity) {
      const binding = await this.bindLegacyHost(directory, task, exec, signal)
      if (binding) Object.assign(task, binding)
    }
    if (!task.hostIdentity) {
      if (name === 'terminal_task_read') return { ...publicTask(task), state: 'host_unverified' }
      throw new Error('The saved task has no verified execution host. Read it on its original connection first.')
    }
    const run = bindHost(exec, task.hostIdentity, task)
    const current = await this.read(task, run)
    if (current.state === 'missing' && task.instance && !task.shell) {
      // Respawning changes the instance token. Old IDs expose their own last
      // observation only, and can never control the new occupant.
      const archive = path.join(directory, taskFilename(task.id)) + '.result'
      const saved = await fs.readFile(archive, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
      if (saved) {
        const { instance, result } = JSON.parse(saved)
        if (instance !== task.instance || result.id !== task.id || result.state !== 'exited') throw new Error('Invalid saved terminal result')
        if (name === 'terminal_task_read') return { ...result, archived: true, attachCommand: '' }
        if (name === 'terminal_task_close') {
          await fs.unlink(archive)
          return { id: task.id, state: 'closed' }
        }
        throw new Error('This terminal task has finished. Its tmux pane now belongs to another task.')
      }
    }
    if (name === 'terminal_task_read') return current
    if (name === 'terminal_task_send_existing' && context.existing && task.existing && JSON.stringify(context.existing) === JSON.stringify(task.existing)) {
      if (current.state !== 'running' || current.pending && current.commandExit === undefined || typeof args.command !== 'string' || !args.command.trim() || args.command.includes('\0') || args.command.length > TERMINAL_INPUT_MAX_LENGTH) {
        throw new Error('The saved tmux pane is unavailable or the command is invalid')
      }
      return this.runShellCommand(task, run, current, args.command, true)
    }
    const sameExistingPane = !!task.existing && JSON.stringify(context.existing) === JSON.stringify(task.existing)
    if (name === 'terminal_task_run_command' && task.existing && !sameExistingPane) {
      throw new Error('This task reused a user pane. Verify its attached shell prompt before starting a new command.')
    }
    if (name === 'terminal_task_run_command' && context.managedShell && task.shell && (!task.existing || sameExistingPane)) {
      if (current.state !== 'running' || current.pending && current.commandExit === undefined ||
        task.existing && current.commandOwner && current.commandOwner !== task.id && !context.freshPane) {
        throw new Error('The pane is busy, reassigned, or unavailable. Check progress before starting another command.')
      }
      if (typeof args.command !== 'string' || !args.command.trim() || args.command.includes('\0') || args.command.length > TERMINAL_INPUT_MAX_LENGTH) throw new Error('A valid shell command is required')
      return this.runShellCommand(task, run, current, args.command, sameExistingPane)
    }
    if (name === 'terminal_task_input') return this.input(task, run, current, args, undefined, context.managedShell && sameExistingPane)
    if (name === 'terminal_task_close') return this.close(task, run, current)
    throw new Error('Unknown terminal task tool')
  }

  private executor (signal: AbortSignal, ssh?: TerminalTaskSSH): Run {
    if (!ssh && process.platform === 'win32') throw new Error('Local terminal tasks require tmux on Linux or macOS; a native SSH target with tmux is also supported')
    return async script => {
      if (signal.aborted) throw new Error('Terminal task operation was stopped; inspect the saved task before retrying')
      return ssh ? remoteExec(ssh.target, script, signal) : localExec(script, signal)
    }
  }

  private async load (directory: string, id: string): Promise<Task> {
    const file = path.join(directory, taskFilename(id))
    const task: Task = JSON.parse(await fs.readFile(file, 'utf8'))
    if (task?.id !== id || typeof task.socket !== 'string' || !socketPattern.test(task.socket)) throw new Error('Invalid saved terminal task')
    if (task.hostIdentity === undefined) {
      const binding = await this.loadBinding(file + '.host').catch(error => {
        if (error.code === 'ENOENT') return undefined
        throw error
      })
      if (binding) Object.assign(task, binding)
    }
    if (task.hostIdentity !== undefined && !taskHostPattern.test(task.hostIdentity)) throw new Error('Invalid saved terminal task host fingerprint')
    if (task.routeFingerprint !== undefined && (!/^[a-f0-9]{64}$/.test(task.routeFingerprint) ||
        !task.hostIdentity || !currentTaskHostPattern.test(task.hostIdentity))) throw new Error('Invalid saved terminal task route or account fingerprint')
    if (task.instance !== undefined && !/^[a-f0-9]{32}$/.test(task.instance)) throw new Error('Invalid saved tmux instance')
    if (task.existing !== undefined && !validPane(task.existing)) throw new Error('Invalid saved tmux pane')
    if (task.tmuxExecutable !== undefined && !safePath(task.tmuxExecutable)) throw new Error('Invalid saved tmux executable')
    return task
  }

  private async loadBinding (file: string): Promise<{ hostIdentity: string; legacyServer: string }> {
    const binding = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!taskHostPattern.test(binding?.hostIdentity) || !/^\d+:\d+$/.test(binding?.legacyServer)) throw new Error('Invalid saved terminal task binding')
    return { hostIdentity: binding.hostIdentity, legacyServer: binding.legacyServer }
  }

  private async bindLegacyHost (directory: string, task: Task, exec: Run, signal: AbortSignal) {
    // Omit this task's socket from the request. An older record can bind only on a host
    // that already has the private socket created for that task.
    const probe = await exec(`${terminalTaskHostProbe}
printf '%s\\n' "$tabby_task_identity"
for tabby_socket in /tmp/tmux-"${'$'}{tabby_task_identity##*:}"/tabby-task-*; do
  [ -S "$tabby_socket" ] && printf '%s\\n' "${'$'}{tabby_socket##*/}"
done
true`)
    checked(probe)
    const [identity, ...sockets] = probe.stdout.trim().split('\n')
    if (!currentTaskHostPattern.test(identity) || !sockets.includes(task.socket)) return undefined
    const current = await bindHost(exec, identity, task)(`${tmux(task)} display-message -pt %0 '#{pid}:#{start_time}'`)
    const legacyServer = current.stdout.trim()
    if (current.code !== 0 || !/^\d+:\d+$/.test(legacyServer)) return undefined
    const file = path.join(directory, taskFilename(task.id)) + '.host'
    await this.publishFile(file, JSON.stringify({ hostIdentity: identity, legacyServer }), signal)
    // Another window may have recorded the binding first. Recheck that value during execution.
    return this.loadBinding(file)
  }

  private async publishFile (file: string, data: string, signal: AbortSignal): Promise<boolean> {
    const temporary = file + '.' + random() + '.tmp'
    try {
      await fs.writeFile(temporary, data, { mode: 0o600, flag: 'wx' })
      signal.throwIfAborted()
      await fs.link(temporary, file)
      return true
    } catch (error: any) {
      if (error.code === 'EEXIST') return false
      throw error
    } finally { await fs.unlink(temporary).catch(() => undefined) }
  }

  private async list (directory: string, runId?: string, recovering = false) {
    const entries = await fs.readdir(directory).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const ids = entries.flatMap(file => {
      const match = /^(manual|[a-f0-9]{24})\.([a-z0-9][a-z0-9_-]{0,63})\.json$/.exec(file)
      return match && (!runId || match[1] === runId) ? [`${match[1]}/${match[2]}`] : []
    })
    const tasks = (await Promise.all(ids.map(id => this.load(directory, id).catch(error => {
      if (!recovering) throw error
      return undefined
    })))).filter((task): task is Task => !!task)
    tasks.sort((a, b) => b.createdAt - a.createdAt)
    return { tasks: (recovering ? tasks : tasks.slice(0, 100)).map(publicTask), total: tasks.length }
  }

  private async reusablePane (directory: string, task: Task, run: Run, signal: AbortSignal) {
    const { tasks } = await this.list(directory, 'manual', true)
    const checkedSockets = new Set<string>()
    for (const { id, ssh } of tasks) {
      if (task.ssh ? !ssh || !sameSSH(task.ssh, ssh) : ssh) continue
      const previous = await this.load(directory, id)
      if (!previous.instance || previous.viaPane || previous.existing || previous.shellFallback || previous.shell ||
          previous.hostIdentity !== task.hostIdentity || checkedSockets.has(previous.socket)) continue
      if (checkedSockets.size >= 8) break
      checkedSockets.add(previous.socket)
      const last = await this.read(previous, run)
      if (last.state !== 'exited' || last.attachedClients || last.copyMode || last.commandExit === undefined) continue
      const guard = instanceGuard(previous,
        `#{==:${activity}|#{session_name}|#{session_windows}|#{window_panes}|#{window_linked},%0|${last.pid}|1|${last.rawExitStatus}|0|0|${last.generation}|task|1|1|0}`)
      const safe = await run(`${tmux(previous)} display-message -pt %0 ${quote(guard)}`)
      if (safe.code || safe.stdout.trim() !== '1') continue
      const file = path.join(directory, taskFilename(id)) + '.result'
      const data = JSON.stringify({ instance: previous.instance, result: last })
      if (!await this.publishFile(file, data, signal) && await fs.readFile(file, 'utf8') !== data) continue
      return { socket: previous.socket, guard }
    }
    return undefined
  }

  private async start (directory: string, args: any, context: Context, signal: AbortSignal) {
    // A nested SSH shell inherits its own directory. The local workspace
    // (possibly a Windows drive path) only locates the saved task record.
    const inheritPaneCwd = !!context.launchInPane && args?.cwd === undefined
    const { key, title, objective, command, tabId, cwd = inheritPaneCwd ? '' : context.workspace } = args || {}
    if (typeof key !== 'string' || !keyPattern.test(key) || typeof title !== 'string' || !title.trim() || title.length > 120 ||
      objective !== undefined && (typeof objective !== 'string' || !objective.trim() || objective.length > 2000) ||
      typeof command !== 'string' || !command.trim() || command.length > TERMINAL_INPUT_MAX_LENGTH || command.includes('\0') ||
      !(inheritPaneCwd || safePath(cwd) || context.shellFallback && typeof cwd === 'string' && path.isAbsolute(cwd) && !/[\x00-\x1f\x7f]/.test(cwd)) ||
      tabId !== undefined && (args.cwd === undefined || typeof tabId !== 'string' || !tabId)) {
      throw new Error('Supply a stable key, title, shell command, and an absolute cwd for SSH')
    }
    const id = `${context.runId || 'manual'}/${key}`
    const existing = async () => ({ ...publicTask(await this.load(directory, id)), state: 'already_recorded' })
    try { return await existing() } catch (error: any) { if (error.code !== 'ENOENT') throw error }
    if (context.launchInPane) {
      context.beforePaneLaunch?.()
      const instance = random()
      const task: Task = { id, title: redactMemory(title.trim(), 120), cwd, createdAt: Date.now(), socket: 'tabby-task-' + random(),
        instance, viaPane: true, ...(objective && { objective: redactMemory(objective.trim(), 2000) }) }
      const line = hopLaunch(task.socket, instance, command, args.cwd)
      const file = path.join(directory, taskFilename(id))
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      if (!await this.publishFile(file, JSON.stringify(task), signal)) return existing()
      const receipt = await context.launchInPane(line, instance)
      if (!receipt || receipt.hostIdentity && !currentTaskHostPattern.test(receipt.hostIdentity)) {
        return { ...publicTask(task), state: 'start_unconfirmed', detail: 'Read the selected terminal. Do not replay this command.' }
      }
      if (receipt.hostIdentity) task.hostIdentity = receipt.hostIdentity
      else task.shellFallback = true
      if (safePath(receipt.cwd)) task.cwd = receipt.cwd
      const temp = file + '.' + random() + '.tmp'
      try {
        await fs.writeFile(temp, JSON.stringify(task), { mode: 0o600, flag: 'wx' })
        await fs.rename(temp, file)
      } finally { await fs.unlink(temp).catch(() => undefined) }
      return { ...publicTask(task), state: task.shellFallback ? 'shell' : 'started', execution: 'nested_ssh', sent: true,
        detail: 'Use read_tab and send_input(mode=stdin) on this same tab. The SSH profile identifies the jump host only.' }
    }
    const ssh = tabId ? context.ssh(tabId) : undefined
    if (tabId && !ssh) throw new Error('Choose a connected native SSH tab, or omit tabId for a local task')
    if (context.shellFallback) {
      const task: Task = { id, title: redactMemory(title.trim(), 120), cwd, createdAt: Date.now(), socket: 'tabby-task-' + random(), shellFallback: true,
        ...(context.expectedHost && { hostIdentity: context.expectedHost }),
        ...(ssh && { ssh: { profileId: ssh.profileId, host: ssh.host, username: ssh.username, port: ssh.port } }) }
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      if (!await this.publishFile(path.join(directory, taskFilename(id)), JSON.stringify(task), signal)) return existing()
      return { ...publicTask(task), state: 'shell_reserved' }
    }
    if (context.existing && !validPane(context.existing)) throw new Error('The active tmux pane could not be verified')
    const exec = this.executor(signal, ssh)
    const preflight = await exec(`tabby_tmux=${tmuxLookup(!ssh, context.tmuxExecutable)} || { printf '%s\\n' 'tabby_tmux_unavailable' >&2; exit 127; }
cd ${quote(cwd)} || exit
${terminalTaskHostProbe}
printf '%s\\n%s\\n' "$tabby_task_identity" "$tabby_tmux"`)
    if (preflight.code === 127 && /^tabby_tmux_unavailable$/m.test(preflight.stderr)) throw new TmuxUnavailableError('tmux is required on the execution host')
    checked(preflight)
    const [hostIdentity, tmuxExecutable, tail] = preflight.stdout.split('\n')
    if (!safePath(tmuxExecutable) || tail !== '') throw new Error('The tmux executable path could not be verified')
    if (!currentTaskHostPattern.test(hostIdentity)) throw new Error('The execution host fingerprint could not be verified')
    if (context.expectedHost !== undefined && context.expectedHost !== hostIdentity) {
      throw new Error('The selected shell and the task execution host or account do not match')
    }
    const task: Task = { id, title: redactMemory(title.trim(), 120), cwd, createdAt: Date.now(), socket: 'tabby-task-' + random(),
      hostIdentity, tmuxExecutable, ...(context.existing ? { existing: context.existing } : { instance: random() }), ...((context.managedShell || context.existing) && { shell: true }),
      ...(context.routeFingerprint && { routeFingerprint: context.routeFingerprint }),
      ...(objective && { objective: redactMemory(objective.trim(), 2000) }),
      ...(ssh && { ssh: { profileId: ssh.profileId, host: ssh.host, username: ssh.username, port: ssh.port } }) }
    const run = bindHost(exec, hostIdentity, task)
    const reuse = context.reuseFinished && !context.runId && !task.existing
      ? await this.reusablePane(directory, task, run, signal) : undefined
    if (reuse) task.socket = reuse.socket
    if (task.existing && (await this.read(task, run)).state !== 'running') throw new Error('The active tmux pane changed before binding')
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    if (!await this.publishFile(path.join(directory, taskFilename(id)), JSON.stringify(task), signal)) return existing()
    if (task.existing) return { ...publicTask(task), state: 'reused' }
    try {
      // The final comment keeps arbitrary command endings out of tmux's command-separator syntax.
      // Set remain-on-exit before launching so even a short-lived command leaves an observable result.
      const shellCommand = task.shell ? command : `/bin/sh -c ${quote(command)}
tabby_exit=$?
printf '\\nTABBY_TASK_EXIT_${task.instance}:%s\\n' "$tabby_exit"
exit "$tabby_exit"`
      if (reuse) {
        // Recheck in the server queue. No -k, no session shutdown and no
        // fallback launch on an ambiguous result or a concurrent claim.
        const body = `cd ${quote(cwd)} || exit 1\n${shellCommand}\n# end of task`
        // if-shell parses its branch as tmux config, including dollar
        // expansion and comments. Pass one double-quoted argument to sh.
        const argument = body.replace(/["$\\]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')
        const next = `set-option -g @tabby_task_instance ${task.instance} ; set-hook -gw pane-died 'detach-client -s task' ; respawn-pane -t %0 /bin/sh -c "${argument}" ; clear-history -t %0 ; display-message -p started`
        const result = await run(`${tmux(task)} if-shell -F -t %0 ${quote(reuse.guard)} ${quote(next)} 'display-message -p changed'`)
        checked(result)
        if (result.stdout.trim() !== 'started') throw new Error('The completed pane changed')
        return { ...publicTask(task), state: 'started', reusedSession: true }
      }
      const script = `cd ${quote(cwd)} || exit
${tmux(task)} start-server \\; set-option -g @tabby_task_instance ${task.instance} \\; set-option -gw remain-on-exit on \\; set-hook -gw pane-died 'detach-client -s task' \\; set-option -g history-limit 2000 \\; new-session -d -x 120 -y 35 -s task /bin/sh -c ${quote(shellCommand + '\n# end of task')}`
      checked(await run(script))
      return { ...publicTask(task), state: 'started' }
    } catch {
      return { ...publicTask(task), state: 'start_unconfirmed', detail: 'The task ID is reserved. Read its tmux state before taking further action.' }
    }
  }

  private async read (task: Task, run: Run): Promise<TerminalTaskObservation> {
    const pane = taskPane(task)
    const format = task.shell ? activity + '|#{@tabby_pending}|#{@tabby_command_owner}|#{pane_current_path}' : activity
    const snapshot = `display-message -pt ${pane} '#{alternate_on}|#{history_size}|#{pane_height}|${format}' ; ${capturePane(pane)}`
    const capture = task.instance || task.existing || task.legacyServer
      ? `${tmux(task)} if-shell -F -t ${pane} ${quote(instanceGuard(task, '1'))} ${quote(snapshot)} 'display-message -p instance_changed'`
      : `${tmux(task)} display-message -pt ${pane} ${quote(activity)} \\; ${capturePane(pane)}`
    // Report the live path for manual attachment too, including legacy records
    // and tasks whose original installation moved between operations.
    const result = await run(`printf '%s\\n' "$tabby_tmux"\n${capture}`)
    if (result.code && /^(?:no server running|error connecting to .*\((?:No such file or directory|Connection refused)\)|can't find session:|can't find pane:)/m.test(result.stderr)) {
      return { ...publicTask(task), state: 'missing', reason: 'session_missing' }
    }
    checked(result)
    const pathEnd = result.stdout.indexOf('\n')
    const executable = result.stdout.slice(0, pathEnd)
    if (pathEnd < 0 || !safePath(executable)) throw new Error('The tmux executable path could not be verified')
    task.tmuxExecutable = executable
    const paneOutput = result.stdout.slice(pathEnd + 1)
    if (paneOutput.trim() === 'instance_changed') return { ...publicTask(task), state: 'missing', reason: 'instance_changed' }
    const delimiter = paneOutput.indexOf('\n')
    const header = paneOutput.slice(0, delimiter)
    const dimensions = /^([01])\|(\d+)\|(\d+)\|/.exec(header)
    const metadata = header.slice(dimensions?.[0].length || 0)
    const flags = metadata.startsWith(pane + '|') && /^%\d+\|(\d+)\|([01])\|(\d*)\|(\d+)\|([01])\|([a-f0-9]*)(?:\|([a-f0-9]{32}|)\|([a-z0-9_/-]*)\|(.*))?$/.exec(metadata)
    if (!flags) throw new Error('The saved tmux task pane could not be verified')
    const [, pid, dead, status, clients, copyMode, generation, pending, commandOwner, paneCwd] = flags
    const screen = paneOutput.slice(delimiter + 1)
    const receiptId = pending || (!task.shell ? task.instance : undefined)
    const receipt = receiptId ? new RegExp(`^${endTaskOutput(receiptId)}:(\\d{1,3})$`, 'm').exec(screen) : undefined
    let commandExit = receipt ? Number(receipt[1]) : undefined
    // Exclude the receipt, blank padding and tmux's "Pane is dead" footer.
    // Leaving that footer in a following view scrolls the result out of sight.
    let taskScreen = receipt ? screen.slice(0, receipt.index) : screen
    const begin = pending && commandOwner === task.id ? new RegExp(`^${beginTaskOutput(pending)}$`, 'm').exec(screen) : undefined
    const visible = begin ? screen.slice(begin.index + begin[0].length + 1, receipt?.index) : ''
    if (task.existing) {
      taskScreen = ''
      if (pending && commandOwner === task.id) {
        const recordedOutput = await run(readTaskOutput(taskCapturePath(task.socket, pending)))
        checked(recordedOutput)
        const separator = recordedOutput.stdout.indexOf('\n')
        const recordedStatus = recordedOutput.stdout.slice(0, separator)
        // A screen receipt can precede the pipe collector. Never acknowledge
        // completion until the bounded log has also reached that receipt.
        commandExit = /^\d{1,3}$/.test(recordedStatus) ? Number(recordedStatus) : undefined
        const recorded = separator < 0 ? '' : recordedOutput.stdout.slice(separator + 1)
        // The log survives scrollback truncation. A live snapshot can also expose
        // the current partial prompt line while the begin marker is still visible.
        taskScreen = commandExit !== undefined ? recorded || (receipt ? visible : '') : visible || recorded
      }
    } else if (begin) {
      // A persistent shell echoes the wrapper and contains previous commands.
      // Present only the latest command's output when its boundary is visible.
      taskScreen = visible
    }
    const output = redactMemory(taskScreen.trimEnd(), taskScreen.length).slice(-10000)
    const fullScreen = !!dimensions && (dimensions[1] === '1' || dimensions[2] === '0' && output.split('\n').length >= Number(dimensions[3]) - 1)
    return { ...publicTask(task), fullScreen, state: dead === '1' ? 'exited' as const : 'running' as const,
      ...(dead === '1' && { exitCode: status === '' ? receipt ? Number(receipt[1]) : null : Number(status) }),
      attachedClients: Number(clients), copyMode: copyMode === '1', observation: hash(metadata + '\n' + screen),
      screenHash: hash(screen), rawExitStatus: status, output, pid, generation, pending, paneCwd, commandOwner, commandExit }
  }

  private async runShellCommand (task: Task, run: Run, current: TerminalTaskObservation, command: string, existingClient: boolean) {
    // new-session may return before the first prompt is drawn. Only refresh
    // a blank, untouched private shell, never retry a write or user input.
    if (task.instance && !task.existing && current.state === 'running' && !current.generation && !current.pending &&
      !current.attachedClients && !current.copyMode && !current.output) {
      for (const delay of [25, 50, 100, 200]) {
        await new Promise(resolve => setTimeout(resolve, delay))
        const next = await this.read(task, run)
        if (next.state !== 'running' || next.pid !== current.pid || next.generation || next.pending || next.attachedClients || next.copyMode) {
          throw new Error('The tmux pane changed during shell startup; read it again')
        }
        current = next
        if (current.output) break
      }
    }
    const marker = random()
    return this.input(task, run, current, {
      observation: 'observation' in current ? current.observation : undefined,
      text: `command printf '\\n${beginTaskOutput(marker)}\\n'; eval ${quote(command)}; command printf '\\n${endTaskOutput(marker)}:%s\\n' "$?"`,
      submit: true,
    }, marker, existingClient)
  }

  private async input (task: Task, run: Run, current: TerminalTaskObservation, args: any, marker?: string, existingClient = false) {
    const pane = taskPane(task)
    const { key, text, submit, observation, repeat = 1 } = args
    const expectedClients = existingClient ? 1 : 0
    if (current.state !== 'running' || current.attachedClients !== expectedClients || current.copyMode || current.observation !== observation ||
      task.existing && !marker && current.commandOwner !== task.id) throw new Error('The pane changed or is attached; read the current task before sending input')
    const command = marker || existingClient
    if (key !== undefined ? typeof key !== 'string' || !keyName.test(key) || text !== undefined || submit !== undefined || !Number.isInteger(repeat) || repeat < 1 || repeat > 20 :
      typeof text !== 'string' || !text.length || Buffer.byteLength(text) > (command ? 64000 : 4000) ||
      (command ? /\x00/.test(text) : /[\x00-\x1f\x7f-\x9f]/.test(text)) || submit !== undefined && typeof submit !== 'boolean') {
      throw new Error('Supply one supported key or one literal line of text')
    }
    if (key !== 'C-c' && /(?:^|\n)(?:\[sudo\][^\n]*|[^\n]*password[^\n]*):\s*$/i.test(current.output)) {
      throw new Error('Attach to this tmux task to complete authentication, then detach and read the updated pane')
    }
    const next = random()
    const buffer = 'tabby-' + next
    const literal = typeof text === 'string' ? Buffer.from(text).reduce((out, byte) => out + '\\0' + byte.toString(8).padStart(3, '0'), '') : ''
    const input = key ? `send-keys -N ${repeat} -t ${pane} ${key}` :
      `paste-buffer -p -r -d -b ${buffer} -t ${pane}${submit ? ` ; send-keys -t ${pane} Enter` : ''}`
    let unchanged = `#{==:${activity},${pane}|${current.pid}|0||${expectedClients}|0|${current.generation}}`
    const captureDirectory = task.existing && marker ? taskCapturePath(task.socket, marker) : undefined
    if (captureDirectory) unchanged = `#{&&:${unchanged},#{==:#{pane_pipe},0}}`
    const guard = instanceGuard(task, existingClient ? `#{&&:${unchanged},#{==:#{alternate_on},0}}` : unchanged)
    const pending = marker ? `set-option -p -t ${pane} @tabby_pending ${marker} ; set-option -p -t ${pane} @tabby_command_owner ${task.id} ; ` : ''
    const collect = captureDirectory ? `pipe-pane -O -t ${pane} ${quote(captureTaskOutput(captureDirectory, marker!))} ; ` : ''
    const success = `${collect}set-option -p -t ${pane} @tabby_input_generation ${next} ; ${pending}${input} ; display-message -p sent`
    const failure = `${literal ? `delete-buffer -b ${buffer} ; ` : ''}display-message -p changed`
    const prepareInput = literal ? `printf '%b' ${quote(literal)} | ${tmux(task)} load-buffer -b ${buffer} - || exit 1\n` : ''
    const clearInput = literal ? `${tmux(task)} delete-buffer -b ${buffer} 2>/dev/null; ` : ''
    const screenGuard = `tabby_screen=$(${tmux(task)} ${capturePane(pane)} | tabby_task_sha256) || exit 1
if [ "\${tabby_screen%% *}" != ${current.screenHash} ]; then ${clearInput}printf '%s\\n' changed; exit; fi`
    const prepareCapture = captureDirectory ? `command -v awk >/dev/null 2>&1 && (umask 077; mkdir ${captureDirectory}) || exit 1\n` : ''
    const script = `${prepareCapture}${prepareInput}${screenGuard}
${tmux(task)} if-shell -F -t ${pane} ${quote(guard)} ${quote(success)} ${quote(failure)}`
    const result = await run(script)
    checked(result)
    if (result.stdout.trim() !== 'sent') {
      if (captureDirectory) await run(removeTaskOutput(captureDirectory)).catch(() => undefined)
      throw new Error('The tmux pane changed before input or is already capturing output; read it again')
    }
    if (captureDirectory && current.pending && current.commandOwner === task.id) {
      await run(removeTaskOutput(taskCapturePath(task.socket, current.pending))).catch(() => undefined)
    }
    return { id: task.id, sent: true }
  }

  private async close (task: Task, run: Run, current: TerminalTaskObservation) {
    if (task.existing) throw new Error('This task reuses a user tmux pane. Close the pane from its owning tmux client.')
    if (current.state === 'missing') return { id: task.id, state: 'missing' }
    if (current.state !== 'exited' || current.attachedClients) throw new Error('Close requires an exited pane with no attached clients')
    const guard = instanceGuard(task, `#{==:${activity},%0|${current.pid}|1|${current.rawExitStatus}|0|0|${current.generation}}`)
    const result = await run(`${tmux(task)} if-shell -F -t %0 ${quote(guard)} 'kill-session -t =task' 'display-message -p changed'`)
    checked(result)
    if (result.stdout.trim() === 'changed') throw new Error('The tmux pane changed before close')
    return { id: task.id, state: 'closed' }
  }
}
