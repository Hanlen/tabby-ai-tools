# Custom instructions and CLI session spaces

In Settings → AI Tools → Connections & models, select a connection and expand **Custom instructions** or **CLI session storage**. These settings have explicit Save / Discard actions. Saving does not run a model or interrupt an active task.

## Plugin rules

Open **Settings → AI Tools → General → Plugin rules · AGENTS.md**. Add your own rules at the end of the draft and click **Save instructions**. **Load defaults into draft** changes the editor only. **Discard draft and reload** fetches the current file. If another editor changed it, copy your draft before reloading, then merge the edits and save again.

On first use the plugin creates `tabby-ai-tools/AGENTS.md` under the folder opened by **Settings → Plugins → Open Plugins Directory**. The editor shows its full path. Replacing the installed package under `node_modules` leaves the rules in place. Use a regular, nonempty UTF-8 file up to 32 KiB. If creation is unavailable on a read-only installation, the bundled rules apply. Repair an invalid file in an external editor before retrying.

All connections share these rules, including scheduled tasks. The selected model receives the text, so keep credentials and private data out. Final answers and scheduled summaries include the outcome and any key resources the agent used. For example, if the agent reads a log in a tab you specified, the report identifies the terminal and the log. Tools and services also count, even when the agent uses no tabs. A `list_tabs` call counts as tool use without implying access to every tab listed. If the agent used no resources, you get just the result.

If the agent reads or interacts with any tab you didn’t specify individually, the report also covers machine access and how the agent discovered and verified targets. This applies if you specified tab A and the agent also read tab B, or if you requested “all tabs” and the agent accessed any of them. The plugin repeats this condition and the redaction requirement after custom rules. Review generated reports before sharing them.

API, Pi, Claude Code, Antigravity and WorkBuddy read the rules at the start of a turn. Codex sends them when opening or resuming a thread. Use `/new` to start with the latest rules. Saving does not restart ongoing work. The connection-specific instructions below have their own snapshots.

## Choose instructions

Choose **AI Tools default** to edit the shared default, or **This connection** to override it. A connection can inherit the default, use inline text, bind an absolute local AGENTS.md/Markdown file, or disable the custom layer. The connection override replaces the shared custom layer.

Use **Preview selected instructions** to read the chosen content without inference. Bound files must be regular UTF-8 files of at most 32 KiB. The preview shows the source, content hash and file modification time. Saving a file reference never overwrites the original file. A missing/unreadable file can remain saved for later repair, but prevents a new session that depends on it from starting. Relative paths and network URLs are not accepted.

New sessions save a private instruction snapshot. Editing the file or changing settings does not alter existing sessions, including after restart. Use `/new` for the new instructions. Existing histories remain visible; instruction changes are separate from connection compatibility fingerprints. For legacy sessions without a custom snapshot, the custom layer stays empty until a new session is created. Scheduled runs resolve the saved instruction configuration at the start of each new run; a missing file fails that run instead of falling back silently.

Custom instructions work with Codex, Claude Code, Pi and the existing API runtime. Tabby's built-in tool guidance stays enabled, and host permission/approval/read-only checks remain authoritative. Custom text does not activate hooks, extensions, MCP servers or native shell/file tools. The preview covers only this custom layer: Codex may also load native project AGENTS.md and Claude Code may load native CLAUDE.md. Pi's automatic context-file discovery remains disabled. Local instruction files are not automatically read from an SSH host.

## Separate CLI history

Unused Codex and Claude Code connections default to **Tabby private space**. A connection with existing saved CLI thread references retains **System space (legacy compatibility)** until you explicitly change it. API and Pi histories already use Tabby's own store.

**Tabby sessions with system Codex login** reuses the existing local Codex authentication. Tabby starts a native stdio app-server with your system `CODEX_HOME` and lets Codex manage the original login. Tabby keeps its own index and per-workspace thread references. The transcripts still live in Codex's normal history and can appear in other Codex clients. Select this option in settings, save, then reconnect in the sidebar when idle. The check button reads login status from the system CLI. If Codex asks for login, use `codex login` in your local terminal as usual.

**Tabby sessions with system Claude Code login** runs official Claude Code with the existing CLI environment and keeps a separate Tabby index and thread references. The native transcript can also appear in ordinary Claude Code history. Save and reconnect when idle. Claude Code manages existing login and renewal, including a user-configured `CLAUDE_CONFIG_DIR`. The original private and legacy spaces remain available.

Antigravity uses the system CLI login and its existing Tabby workspace index. Tabby starts its own ACP subprocess for a turn, resumes the indexed native ID, and stops only that subprocess. Native transcripts remain in the CLI’s normal history.

Private spaces live below the Tabby configuration directory.

```text
tabby-agent-sessions/spaces/<stable-space-id>/
  manifest.json
  native/        # CLI state, history, indexes and space-local authentication
  index/         # Tabby history, context handoffs and instruction snapshots
```

Codex receives an explicit `CODEX_HOME`, SQLite and log location after executable discovery. Its process identity includes the space, and its private credential store is file-based. Claude Code receives `CLAUDE_CONFIG_DIR` for both authentication checks and inference. The plugin changes only its child-process environment; it does not change your shell, OS HOME or ordinary CLI directories. Private-mode launch removes inherited API-key/token overrides so a subscription connection does not silently use an unrelated API credential. Proxy and certificate settings remain available. The chosen workspace directory stays unchanged.

Before starting a private Codex app-server, Tabby initializes an absent `native/auth.json` from the local CLI's ChatGPT login cache. It uses the `CODEX_HOME` found during CLI discovery, including the login-shell environment, or `~/.codex` by default. Only the login cache is copied; system configuration and history stay separate. Tabby publishes the imported file atomically with owner-only permissions on POSIX and records the imported login owner, or a fingerprint of the refresh token on older CLI versions. This lets Tabby distinguish a copied login from an independently signed-in space. Codex manages refreshes inside that space.

Claude Code owns authentication in its selected `CLAUDE_CONFIG_DIR`. Tabby no longer reads, imports or replaces its OAuth credential file: copying a rotating grant can leave the system and private logins competing for the same refresh token. Existing private credential files and history are retained. For a new or expired private login, generate and run the official selected-space `claude auth login` command, including when the CLI uses an OS credential store.

In Tabby private spaces and the Codex and Claude Code shared-login options, the sidebar only lists and resumes sessions recorded for the selected space. Knowing a native ID does not let another Tabby space use it. Spaces and thread references are stable across restarts; sessions are not made ephemeral to hide them. Concurrent writers are rejected rather than sharing one native conversation silently.

## Log in and migrate

1. Select the target space and use **Check selected-space login**. For Codex, this automatically initializes a missing private login cache from the local ChatGPT login when available, including for previously created empty spaces. For a private Codex space, the check reads account information and queries the Codex account service without running a model. A successful check does not establish model entitlement or available quota.
2. If the check reports no login, sign in with the sidebar account menu for the saved private Codex space, or use **Generate login command** and run the command in a local terminal. The generated command uses POSIX shell syntax on Linux/macOS and PowerShell syntax on Windows, quotes paths, and targets the selected space. Complete the official account login there, then check again. This fallback is needed when no ChatGPT file cache is available, when the local login exists only in an OS credential store, or when the cached login has expired. API-key-only caches are not imported.
3. Existing private logins are preserved, including a login for a different account. Codex initialization is a one-time copy when the cache is absent. Claude Code requires official login in the selected space; its system OAuth cache is not copied.
4. **Save session space**, then click the sidebar's reconnect control when idle. When switching spaces, the current conversation can be transferred through Tabby's portable context handoff into a new native session. Existing source records stay in their original location. To open an older conversation in place, return to its original space. Use `/new` to start fresh.

Changing the space does not move or erase old shared sessions from your ordinary CLI list. Failed reconnection retains the current sidebar conversation; check login for the target or restore the previous space setting before trying again. Scheduled tasks use the connection's selected space for subsequent runs; active runs keep the backend they started with.

## Recover an expired login

The sidebar opens an authentication warning dialog when Codex or Claude Code reports a 401, an expired/revoked token or a missing login. Repeated errors share one warning; dismissing it leaves a visible entry to reopen it. Permission failures (403), rate limits (429) and unrelated thread/model errors do not trigger this authentication dialog.

When Codex reports an authentication failure and the turn has ended, the sidebar can try one automatic recovery for a known imported login. The source must contain a newer, non-expired login for the same ChatGPT user and workspace. For older spaces without an import record, Tabby can recognize matching local and private grants, or you can explicitly choose **Copy login again and reconnect**. Both recovery paths check the account service before restoring the existing conversation and keep the draft without replaying the turn.

If the system login is also unavailable, choose **Sign in** next to the connection button or in the warning dialog. Complete the official browser login to reconnect the private space. **Sign out** removes the local login for that space and disables future automatic imports there. An explicit browser login also disables imports so that it stays independent. For Claude Code, use **Generate login command** in the authentication warning, copy and run it in a local terminal, then choose **Check login and reconnect**. This checks the selected space through the official CLI without copying credentials or sending inference. Recovery is unavailable while a turn or approval is active. System space uses the local official CLI login.

System mode deliberately retains existing CLI authentication/environment behavior. Private history does not imply account isolation: platform credential stores and managed policies may still affect an account, particularly with Claude Code. A separate login may be required. This feature is not an operating-system sandbox.

## Evidence and limits

Offline process fixtures cover private persistence, process replacement, source/target indexes, instruction snapshots, restoration and authentication-environment consistency. Local Codex 0.166.0 additionally started an app-server in an empty private home, created/read a thread and placed SQLite/log state there without a `turn/start` request. That CLI does not support the extended-turn listing used by some newer app-server versions; the existing history compatibility path remains relevant.

Real Claude subscription login, model entitlement and macOS/Windows desktop behavior need their own platform/account validation; fixtures are not proof of those results. See [validation](../VALIDATION.md) for the exact local checks. Native account login remains an action you complete through the official CLI; no paid model smoke test is run automatically.

Official references: [Codex login caching and copying auth caches](https://learn.chatgpt.com/docs/auth), [Codex locations and overrides](https://learn.chatgpt.com/docs/config-file/environment-variables), [Codex app-server](https://learn.chatgpt.com/docs/app-server), [Claude Code authentication and separate configuration directories](https://code.claude.com/docs/en/authentication), [Claude Code settings](https://code.claude.com/docs/en/settings), [Claude Code CLI](https://code.claude.com/docs/en/cli-reference).
