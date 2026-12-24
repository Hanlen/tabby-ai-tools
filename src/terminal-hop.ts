import { gzipSync } from 'zlib'
import { prefixShellCommand } from './terminal-command-line'
import { terminalTaskHostProbe } from './terminal-task-host'
import { endTaskOutput } from './terminal-task-capture'

const quote = (text: string) => "'" + text.replace(/'/g, "'\\''") + "'"

// A native SSH exec channel terminates at the jump host. The client in the
// selected PTY is the only path to the inner shell. Keep the whole operation
// in a single submission, including cwd selection and the tmux availability
// check. There is no retry on the outer host, even on a lost receipt.
export function hopLaunch (socket: string, instance: string, command: string, cwd?: string): string {
  const finish = endTaskOutput(instance)
  const script = `
[ -z "$2" ] || cd "$2" || exit 1
if [ -n "$TMUX" ] || ! command -v tmux >/dev/null 2>&1; then
  printf '\\033]777;tabby-hop;${instance};shell\\007'
  printf '$ %s\\n' "$1"
  exec /bin/sh -c "$1"
fi
${terminalTaskHostProbe}
printf '\\033]777;tabby-hop;${instance};%s;%s\\007' "$tabby_task_identity" "$(pwd -P | base64 | tr -d '\\n')"
export TMUX_TMPDIR=/tmp
t() { tmux -L ${socket} -f /dev/null "$@"; }
t start-server \\; set-option -g @tabby_task_instance ${instance} \\; set-option -gw remain-on-exit on \\; set-hook -gw pane-died 'detach-client -s task' \\; new-session -s task /bin/sh -c '
  /bin/sh -c "$1"
  result=$?
  printf "\\n${finish}:%s\\n" "$result"
  exit "$result"
' tabby "$1
# end of task" || exit 1
result=$(t display-message -pt %0 "#{pane_dead_status}")
case "$result" in
  ""|*[!0-9]*) printf 'Detached. Resume on this host with tmux -L ${socket} attach -t task\\n'; exit 125 ;;
esac
screen=$(t capture-pane -pt %0 -S -120) || exit 125
printf '$ %s\\n' "$1" || exit 125
printf '%s\\n' "$screen" | sed '/^${finish}:/,$d' || exit 125
# Only the inner PTY can acknowledge this result. A dropped connection,
# early detach or incomplete capture leaves the original pane recoverable.
if printf '%s\\n' "$screen" | grep -qx "${finish}:$result"; then
  t if-shell -F -t %0 "#{==:#{@tabby_task_instance}|#{pane_id}|#{pane_dead}|#{pane_dead_status}|#{session_attached}|#{pane_in_mode}|#{session_name}|#{session_windows}|#{window_panes}|#{window_linked}|#{pane_pipe},${instance}|%0|1|$result|0|0|task|1|1|0|0}" 'kill-session -t =task'
fi
exit "$result"`
  // Keep the helper on a single canonical-mode input line. The command is a
  // separate positional argument, never interpolated into the helper's source.
  const helper = gzipSync(script).toString('base64')
  const line = prefixShellCommand(`/bin/sh -c "$(printf %s ${helper} | base64 -d | gzip -d)" tabby ${quote(command)} ${quote(cwd || '')}; printf '\\033]777;tabby-hop-exit;${instance}:%s\\007' "$?"`)
  if (/[\x00-\x1f\x7f]/.test(line) || Buffer.byteLength(line) > 4000) throw new Error('Use a shorter, single-line command in the nested SSH shell')
  return line
}

export function idleHopPrompt (tab: any): boolean {
  const screen = tab.frontend?.xterm?.buffer?.active
  if (!screen || screen.type === 'alternate') return false
  const line = screen.getLine(screen.baseY + screen.cursorY)
  const prompt = line?.translateToString(true, 0, screen.cursorX)
  return !!prompt && /[#$%❯➜] *$/u.test(prompt) && !line.translateToString(true, screen.cursorX).trim()
}
