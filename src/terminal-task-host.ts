/** Run on the authenticated execution host. The machine ID stays inside the shell. */
export const terminalTaskHostFunction = `
tabby_task_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256
  else return 1
  fi
}
tabby_task_host() {
  case "$(uname -s)" in
    Linux)
      tabby_id=
      for tabby_id_file in /etc/machine-id /var/lib/dbus/machine-id; do
        tabby_candidate=$(cat "$tabby_id_file" 2>/dev/null) || continue
        case "$tabby_candidate" in *[!0-9a-fA-F]*|00000000000000000000000000000000) continue ;; esac
        [ "\${#tabby_candidate}" -eq 32 ] || continue
        tabby_id=$tabby_candidate
        break
      done
      ;;
    Darwin)
      tabby_id=$(/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice | awk -F '"' '/"IOPlatformUUID"/ {print $4; exit}')
      ;;
    FreeBSD)
      tabby_id=$(sysctl -n kern.hostuuid 2>/dev/null)
      ;;
    *) return 1 ;;
  esac
  case "$tabby_id" in ''|*[!0-9a-fA-F-]*) return 1 ;; esac
  case "\${#tabby_id}" in 32|36) ;; *) return 1 ;; esac
  tabby_id=$(printf '%s' "$tabby_id" | tr '[:upper:]' '[:lower:]')
  [ "$tabby_id" != 00000000000000000000000000000000 ] && [ "$tabby_id" != 00000000-0000-0000-0000-000000000000 ] || return 1
  tabby_digest=$(printf '%s\\n%s' 'tabby-ai-tasks-v1:f76f3cd2518c47b0b0ad4a2d4d811e8d' "$tabby_id" | tabby_task_sha256) || return 1
  tabby_uid=$(id -u) || return 1
  tabby_user=$(id -un) || return 1
  [ -n "$tabby_user" ] || return 1
  tabby_account=$(printf '%s\\n%s\\n%s' "\${tabby_digest%% *}" "$tabby_uid" "$tabby_user" | tabby_task_sha256) || return 1
  printf '%s:%s:%s\\n' "\${tabby_digest%% *}" "$tabby_uid" "\${tabby_account%% *}"
}`

export const terminalTaskHostProbe = `${terminalTaskHostFunction}
tabby_task_identity=$(tabby_task_host) || { printf '%s\\n' 'Tabby could not verify the execution host fingerprint' >&2; exit 74; }`

// Older records only stored a machine digest and the effective UID.
export const taskHostPattern = /^[a-f0-9]{64}:\d+(:[a-f0-9]{64})?$/
export const currentTaskHostPattern = /^[a-f0-9]{64}:\d+:[a-f0-9]{64}$/
