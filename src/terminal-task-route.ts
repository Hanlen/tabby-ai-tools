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

export function localTmuxPaths (platform = process.platform, arch = process.arch): string[] {
  if (platform !== 'darwin') return []
  const brew = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux']
  return arch === 'x64' ? brew.reverse() : brew
}

// A fresh SSH exec channel starts in the login directory, which may differ
// from the selected shell after cd. Only select a direct child of this
// connection's OpenSSH process. With job control off, ssh can share the
// login shell's foreground group, so exclude its entire tty first.
export function sshPaneDirectoryProbe (selected?: { pid: number; tty: string; started: string }): string {
  const expected = selected ? `${selected.pid}:${selected.tty}` : ''
  return String.raw`tabby_ssh_directory() {
  tabby_parent=$$
  for tabby_depth in 1 2 3 4 5 6; do
    tabby_parent=$(awk '/^PPid:/ {print $2}' "/proc/$tabby_parent/status" 2>/dev/null) || return 1
    case "$tabby_parent" in ''|0|1|*[!0-9]*) return 1 ;; esac
    case "$(cat "/proc/$tabby_parent/comm" 2>/dev/null)" in
      sshd|sshd-session)
        tabby_shell_pid=$(LC_ALL=C ps -u "$(id -u)" -o pid=,tty=,pgid=,tpgid=,comm=,ppid= 2>/dev/null | awk -v parent="$tabby_parent" -v expected='${expected}' '
          $2 ~ /^pts\/[0-9]+$/ {
            if ($3 == $4 && $5 == "ssh") nested[$2] = 1
            if ($NF != parent) next
            terminals++
            if ($3 == $4 && $5 ~ /^-?(sh|ash|bash|dash|zsh|ksh|mksh|fish)$/) candidates[$1] = $2
          }
          END {
            for (candidate in candidates) {
              tty = candidates[candidate]
              if (nested[tty]) continue
              shells = shells " " candidate
              if (!expected || (candidate ":" tty) == expected) pid = candidate
            }
            if (expected && pid || terminals == 1 && pid) print pid
            else if (!expected && terminals > 1 && shells) print "multiple" shells
          }')
        case "$tabby_shell_pid" in
          multiple*) printf '%s\n' "$tabby_shell_pid"; exit 76 ;;
          ''|*[!0-9]*) return 1 ;;
        esac
        ${selected ? `test "$(sed 's/^.*) //' /proc/$tabby_shell_pid/stat | awk '{print $20}')" = '${selected.started}' || return 1` : ''}
        cd -P "/proc/$tabby_shell_pid/cwd" 2>/dev/null || return 1
        return 0 ;;
    esac
  done
  return 1
}
tabby_ssh_directory || exit 75`
}

/** This probe runs at a verified prompt in the selected tab. It does not create a tmux client. */
export function terminalRouteProbe (receipt: string, lookup: string): string {
  return `${terminalTaskHostFunction}
tabby_tmux=${lookup}
tabby_parent=$(ps -p "$PPID" -o comm= 2>/dev/null | awk '{sub(/^.*\\//, "", $1); sub(/^-/, "", $1); print $1}')
case "$tabby_parent" in bash|dash|sh|zsh|ksh|mksh) tabby_shell=$(command -v "$tabby_parent") ;; esac
if [ -n "\${TMUX:-}" ] || [ -n "\${TMUX_PANE:-}" ]; then
  tabby_route=$("$tabby_tmux" display-message -p -t "\${TMUX_PANE:?}" '#{socket_path}|#{session_id}|#{pane_id}|#{pid}:#{start_time}|#{session_attached}|#{pane_in_mode}|#{alternate_on}') || exit 1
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
