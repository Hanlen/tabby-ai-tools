import { terminalTaskHostFunction, currentTaskHostPattern } from './terminal-task-host'

export interface ExistingTmuxPane {
  socket: string
  session: string
  pane: string
  server: string
}

export interface TerminalRouteProbe {
  cwd: string
  available: boolean
  hostIdentity: string
  shell?: string
  tmux?: string
  existing?: ExistingTmuxPane
}

/** This probe runs at a verified prompt in the selected tab. It does not create a tmux client. */
export function terminalRouteProbe (receipt: string): string {
  return `${terminalTaskHostFunction}
tabby_tmux=$(command -v tmux)
tabby_parent=$(ps -p "$PPID" -o comm= 2>/dev/null | awk '{sub(/^.*\\//, "", $1); sub(/^-/, "", $1); print $1}')
case "$tabby_parent" in bash|dash|sh|zsh|ksh|mksh) tabby_shell=$(command -v "$tabby_parent") ;; esac
if [ -n "\${TMUX:-}" ] || [ -n "\${TMUX_PANE:-}" ]; then
  tabby_route=$(tmux display-message -p -t "\${TMUX_PANE:?}" '#{socket_path}|#{session_id}|#{pane_id}|#{pid}:#{start_time}|#{session_attached}|#{pane_in_mode}|#{alternate_on}') || exit 1
  tabby_mode=tmux
elif [ -n "$tabby_tmux" ]; then
  tabby_mode=available
else
  tabby_mode=shell
fi
printf '%s|%s|%s|%s|%s|%s\\n' "$tabby_mode" "$(pwd -P)" "$(tabby_task_host)" "$tabby_shell" "$tabby_tmux" "$tabby_route" > '${receipt}'`
}

export function parseTerminalRoute (line: string): TerminalRouteProbe | undefined {
  const [mode, cwd, hostIdentity, shellPath, tmuxPath, socket, session, pane, server, clients, copyMode, alternate] = line.trimEnd().split('|')
  if (!['tmux', 'available', 'shell'].includes(mode) || !cwd?.startsWith('/') || /[\x00-\x1f\x7f]/.test(cwd) ||
      (mode !== 'shell' || hostIdentity) && !currentTaskHostPattern.test(hostIdentity)) return undefined
  const executable = (value: string) => value?.startsWith('/') && !/[\x00-\x1f\x7f]/.test(value) ? value : undefined
  const route = { cwd, available: mode !== 'shell', hostIdentity, shell: executable(shellPath), tmux: executable(tmuxPath) }
  if (mode === 'tmux') {
    if (!socket?.startsWith('/') || /[\x00-\x1f\x7f]/.test(socket) || !/^\$\d+$/.test(session) || !/^%\d+$/.test(pane) ||
        !/^\d+:\d+$/.test(server) || clients !== '1' || copyMode !== '0' || alternate !== '0') return undefined
    return { ...route, existing: { socket, session, pane, server } }
  }
  return route
}
