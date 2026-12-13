// Keep two bounded chunks of command-owned PTY output. The collector exits on
// the receipt, so later commands in the user's pane never enter these files.
const collector = String.raw`
BEGIN { path = dir "/0" }
{
  sub(/\r$/, "")
  if ($0 == begin) { active = 1; next }
  if (!active) next
  if (index($0, end ":") == 1 && substr($0, length(end) + 2) ~ /^[0-9]+$/) {
    print substr($0, length(end) + 2) > (dir "/exit")
    exit
  }
  line = substr($0, length($0) > 8192 ? length($0) - 8191 : 1)
  if (bytes + length(line) + 1 > 24000) {
    close(path)
    indexFile = 1 - indexFile
    path = dir "/" indexFile
    printf "%s", "" > path
    close(path)
    print indexFile > (dir "/current")
    close(dir "/current")
    bytes = 0
  }
  print line >> path
  fflush(path)
  bytes += length(line) + 1
}`

export const taskCapturePath = (socket: string, command: string): string => `/tmp/${socket}-output-${command}`
export const beginTaskOutput = (command: string): string => 'TABBY_TASK_BEGIN_' + command
export const endTaskOutput = (command: string): string => 'TABBY_TASK_EXIT_' + command

export function captureTaskOutput (directory: string, command: string): string {
  // All substitutions come from validated socket names and random hex IDs.
  // mawk otherwise waits for a full input buffer on a live pipe, even when
  // the command's final receipt is already visible in the pane.
  return `umask 077; case "$(awk -W version </dev/null 2>/dev/null)" in mawk*) set -- -W interactive ;; *) set -- ;; esac
LC_ALL=C exec awk "$@" -v dir=${directory} -v begin=${beginTaskOutput(command)} -v end=${endTaskOutput(command)} '${collector}'`
}

export function readTaskOutput (directory: string): string {
  return `if [ -d ${directory} ]; then
  status=$(cat ${directory}/exit 2>/dev/null)
  printf '%s\\n' "$status"
  if [ "$(cat ${directory}/current 2>/dev/null)" = 1 ]; then
    cat ${directory}/0 ${directory}/1 2>/dev/null
  else
    cat ${directory}/1 ${directory}/0 2>/dev/null
  fi
fi
true`
}

export function removeTaskOutput (directory: string): string {
  return `rm -f ${directory}/0 ${directory}/1 ${directory}/current ${directory}/exit; rmdir ${directory} 2>/dev/null || true`
}
