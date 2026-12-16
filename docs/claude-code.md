# Claude Code local login

[README](../README.md) · [中文使用指南](guide.md)

Version 0.4.1 includes **Claude Code (local login)** alongside native Codex and the existing Claude API connection. It runs the user's installed, unmodified official CLI. Authentication, model access, subscription limits, and billing remain with Claude Code.

## Setup

1. Install the [official Claude Code CLI](https://code.claude.com/docs/en/setup) on the computer running Tabby.
2. In **Settings → AI Tools → Connections & models → Claude Code → CLI session storage**, choose the session space. Unused connections default to a Tabby private space; existing saved CLI references retain system compatibility mode. Choose **Tabby sessions with system Claude Code login** to use the existing local CLI authentication with a separate Tabby session index. Choose **Tabby private space** for separate CLI history and sign in with its generated official command. Save the selection and reconnect when idle. Check the chosen space with **Check selected-space login**.
3. In **Settings → AI Tools → Claude Code**, set the executable path if discovery cannot find it. Select **Claude Code (local login)** in the sidebar or make it the default connection. The default alias is `sonnet`; `opus`, `haiku`, and full model IDs can also be configured. These are candidate aliases, not an account entitlement list.
4. Describe a task. Operations use the same Tabby tools, read-only restrictions, approvals, workflow checkpoints, and execution records as API connections. The host's operating system permissions still apply; this mode does not supply an OS sandbox.

The executable resolver checks PATH, the official `~/.local/bin` location, common Homebrew/npm directories, and the current executable's directory. Explicit paths, quoted paths, and `~/` paths are supported. A custom command name searches PATH only. Windows `.exe`, `.com`, `.cmd`, and `.bat` launchers are supported. Custom Node/npm prefixes outside these locations need an explicit path and a working Node environment.

The sidebar accepts `/fast` for `opus` or `claude-opus-5` on Claude Code 2.1.219 or later and `claude-opus-5-5` on 2.1.280 or later. The CLI resolves the alias and enforces account access. Tabby passes `fastMode` in the individual print invocation’s `--settings`, retains the existing model and checks the CLI again before enabling Fast. Models requiring an extra interactive opt-in are excluded. Fast can spend additional credits. [Claude Code Fast mode](https://code.claude.com/docs/en/fast-mode)

Connecting checks `--help` and `auth status` without model inference, using the same configuration environment as inference. The CLI must support the integration flags, including `--system-prompt-snapshot`, `--append-system-prompt-file`, strict MCP configuration, and streaming partial messages. Update Claude Code if the connection reports a missing flag. The authentication warning offers **Generate login command** and **Check login and reconnect**, retaining the conversation and input without replaying tasks. The official CLI owns login and token refresh in the selected space. Tabby no longer reads or copies Claude subscription credentials. Private mode removes inherited API-key/token and cloud-routing overrides. Shared login and system compatibility use the inherited CLI environment, including a configured `CLAUDE_CONFIG_DIR`. Shared-login transcripts can also appear in the ordinary Claude Code history. Select the original space to reopen older Tabby conversations in place. OS credential stores and managed policies can still affect an account. See [instruction snapshots, private history and migration](instructions-sessions.md).

## Design decision and official sources

The [official authentication rules](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) distinguish running unmodified Claude Code with the user's own subscription from a third-party application's reuse of subscription credentials. The integration uses the former: the CLI completes Anthropic's own login flow and makes all model requests. The plugin neither implements a Claude.ai OAuth flow nor forwards subscription tokens to the Messages API. Existing Claude API connections remain separate.

The adapter uses the documented [programmatic CLI](https://code.claude.com/docs/en/headless), [CLI flags](https://code.claude.com/docs/en/cli-reference), and [HTTP MCP configuration](https://code.claude.com/docs/en/mcp). A TypeScript Agent SDK dependency is not needed. The default Claude Code system prompt is retained, with the bundled Tabby skill and current task instructions appended.

```mermaid
sequenceDiagram
    participant User
    participant Panel as Tabby sidebar
    participant CLI as Official Claude Code CLI
    participant MCP as Temporary loopback MCP bridge
    participant Host as Tabby tool executor
    User->>CLI: claude auth login (official flow)
    User->>Panel: Task and selected local connection
    Panel->>CLI: -p + stream-json + appended instructions
    CLI-->>Panel: Streamed response and usage
    CLI->>MCP: Authenticated tools/call
    MCP->>Host: Existing tool validation and permissions
    Host-->>Panel: Approval when required
    Host-->>MCP: Recorded execution result
    MCP-->>CLI: MCP tool result
    CLI-->>Panel: Final result and native session ID
```

## Runtime boundaries

- Each invocation gets an HTTP MCP listener on `127.0.0.1` with a random port and a fresh 256-bit bearer secret. The listener checks the host and rejects browser origins. Calls are serialized before entering the existing executor; intent is saved before execution. The server and private temporary instruction/config files are removed when the invocation ends or stops.
- `--tools ""` disables built-in shell/file tools. `--strict-mcp-config` loads the Tabby bridge, and `--disable-slash-commands` disables CLI skills and commands for this invocation. `--settings '{"disableAllHooks":true}'` disables user/project/plugin hooks; administrator-managed hooks and enforced policy remain governed by Claude Code. Only user settings are loaded to retain the user's authentication helpers; project/local settings are excluded. These options apply to the launched session, without changing the user's settings files.
- MCP approval rules allow the bridge to reach the host executor. They do not waive the host's read-only checks, mutation approval, workflow sequencing, sudo authentication, or scheduled-task restrictions.
- Tabby's conversation index stores portable history and an opaque native session ID. The private CLI directory retains the official CLI’s own login state; Tabby no longer copies OAuth caches from the system space (unreleased fix after v1.0.0). Successful continuations use `--resume` and send only new input. Model changes and provider switches import portable text and observed tool outcomes into a fresh session. On an interrupted or failed invocation, the next explicit request reconstructs from recorded history, with a warning to verify the terminal before acting. There is no automatic model retry or silent API fallback.
- Stop cancels pending host requests and terminates the owned CLI process tree before the turn finishes. Commands already submitted to a Tabby terminal may still run. Messages added while Claude Code is working are queued for a new invocation after the current one ends, rather than injected into an in-progress CLI request.
- Observed usage is counted once per native message and checked against the task budget before further operations. Token usage is not a subscription balance or price. Native context compaction belongs to Claude Code; imported plugin history has a 9 MiB input limit.
- The sidebar reports the latest main model request's input tokens, including cache reads and writes. The percentage uses the window reported for that model by the CLI. With no matching window, the status details show the reported input count alone.
- Schedules can choose this connection. Existing scheduler isolation, logging, and unattended rules apply. An explicitly requested candidate-model test uses an isolated MCP confirmation tool and consumes model quota; normal connection/model-list checks do not.

## Validation limits

Offline tests use a real child process and authenticated HTTP MCP, with simulated Claude events. They cover streaming, native resume, migration, approvals, read-only mode, durable intent, cancellation, malformed/truncated output, failed results, token accounting/budgets, connection selection, and the scheduler's model probe. They make no model requests.

A real subscription end-to-end run still requires an installed CLI, an eligible user's official login, and real Tabby desktop testing. Passing the offline tests does not establish actual subscription entitlement, model quality, or Windows/macOS execution results.


## v0.9.2 update-path review — 2026-11-07

Claude local has a related cached-entrypoint risk, but this repository does not establish that its distributions use the same companion EXEs as Codex. Connection-time help/auth checks previously resolved one absolute path and later invocations reused it. A removed version directory could therefore break the next invocation.

Each native invocation now re-resolves the original configured selector and rechecks the required CLI flags and selected-space auth status before inference, including native goal continuations. Default `claude` follows a changed installation/PATH target; explicit files and custom command names keep their original discovery scope. An invocation already submitted to the CLI is never retried after failure or timeout. Preflight failure leaves the last successful native session reference intact. Private spaces, cwd, selected model, instruction snapshot, tool bridge and authorization are preserved.

A launcher disappearing between `--help` and `auth status`, malformed status JSON or a changed status schema now produces a CLI/protocol diagnostic rather than a fabricated logged-out result. Valid `loggedIn=false` remains an authentication failure, including the CLI's exit-1 JSON response. This does not inspect credential files or change login/permission settings.

The review/test evidence covers simulated official CLI processes, MCP tool round trips, updated default entrypoints, pinned-path failure, changed tool flags, native session retention and no inference replay. Real Claude account/desktop and vendor layouts remain unverified. The resolver retains existing discovery priority; this is not a claim that every third-party/npm layout is repaired automatically.

## Private-space authentication recovery (unreleased)

A system CLI login does not establish that the selected private space is logged in. Tabby no longer imports or replaces Claude OAuth caches, including during settings checks, reconnection and model probes. Existing private state is preserved. When authentication fails, the sidebar warning offers **Generate login command**, a selectable/copyable command for the failed connection’s space, and **Check login and reconnect**. Complete the official command in a local terminal first. It targets `CLAUDE_CONFIG_DIR`, clears inherited API/cloud overrides for that command, and restores the terminal environment afterwards. It never contains credentials.

Checking again uses official `auth status` and capability checks without inference. It preserves the conversation, native session, model, cwd, instructions and unsent draft. Active turns cannot be interrupted by recovery. The original configured CLI selector is resolved again when generating commands, connecting and invoking the model; removed explicit paths remain diagnostics. Login status is not proof of a successful model or tool request. CLI/protocol failures remain distinct from verified logout. Platform credential stores and managed policy may still affect account isolation.
