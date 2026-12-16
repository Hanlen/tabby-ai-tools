import { execFile } from 'child_process'

export function isSSHClient (command: string): boolean {
  if (/^[a-z]:[\\/][^"]*[\\/]ssh\.exe$/i.test(command.trim())) return true
  const name = /^(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command.trim())
  return !!name && /^(?:.*[/\\])?ssh(?:\.exe)?$/i.test(name[1] || name[2] || name[3])
}

const uncertain = () => new Error('Cannot verify the foreground SSH destination. Inspect the selected terminal before starting a tmux task.')

async function ps (...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('/bin/ps', args, { env: { ...process.env, LC_ALL: 'C' }, timeout: 1500, maxBuffer: 128 * 1024 },
      (error, stdout) => error ? reject(uncertain()) : resolve(stdout.trim()))
  })
}

// Tabby's child list can be rooted at ssh itself after startup or restore.
// Inspect the controlling tty of the original PTY instead. Only read process
// names, never command arguments. Keep background jobs out of the decision.
async function foregroundSSH (pid: number): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw uncertain()
  const terminal = /^(\S+)\s+([1-9]\d*)$/.exec(await ps('-p', String(pid), '-o', 'tty=,tpgid='))
  if (!terminal || !/^(?:pts\/\d+|tty[\w.-]+)$/.test(terminal[1])) throw uncertain()
  const [, tty, group] = terminal
  const rows = await ps('-t', tty, '-o', 'pid=,pgid=,tpgid=,lstart=,comm=')
  let sameTerminal = false, foreground = false, ssh: string | undefined
  for (const line of rows.split('\n')) {
    const row = /^(\d+)\s+(\d+)\s+(\d+)\s+(.+?\d{4})\s+(.+)$/.exec(line.trim())
    if (!row || row[3] !== group) continue
    if (Number(row[1]) === pid) sameTerminal = true
    if (row[2] !== group) continue
    foreground = true
    if (isSSHClient(row[5])) {
      if (ssh) throw uncertain()
      ssh = [tty, row[1], row[4]].join(':')
    }
  }
  if (!sameTerminal || !foreground) throw uncertain()
  return ssh
}

/** Return an identity to recheck before input, or undefined for a non-SSH terminal. */
export async function localSSH (session: any): Promise<string | undefined> {
  const pty = session?.pty
  if ((process.platform === 'linux' || process.platform === 'darwin') && typeof pty?.getPID === 'function') {
    return foregroundSSH(await pty.getPID())
  }
  // Hosts without a Unix PTY handle can only identify a single SSH child.
  const children = await session?.getChildProcesses?.()
  if (!Array.isArray(children)) throw uncertain()
  const clients = children.filter(child => isSSHClient(String(child.command || '')))
  if (!clients.length) return undefined
  if (children.length !== 1 || !Number.isSafeInteger(clients[0].pid) || clients[0].pid <= 0) throw uncertain()
  return 'child:' + clients[0].pid
}
