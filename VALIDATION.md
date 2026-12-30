# 1.6.1 validation

On Linux with Node 22.23.5, 1,420 tests passed and seven Windows-only cases were skipped. The bundled skill check, type checks and production build passed. Direct input tests cover command previews, literal replies, stale observations, pending input and alternate screens.

A real zsh PTY with `HIST_IGNORE_SPACE` retained manual entries and filtered a long direct command and a command with a multiline quoted argument. A separate OpenSSH loopback test sent the plugin's output to an isolated zsh. The previous direct input and bracketed paste sequences left entries in history. The updated sequences and the ordinary command path left none after the next manual command.

With the executable field blank, Codex CLI 0.180.0 used a local Responses server. It called `list_tabs` and `send_input` once each. Only the selected test pane received the command, with the leading space inside the paste. An interrupted turn continued on the same thread without repeating the command. Claude Code fixtures exercised native and npm launcher changes, required flags, MCP calls, cancellation and session retention.

Chromium rendered both READMEs at widths of 375 and 960 pixels. All three animations switched to static images with reduced motion enabled. Rendering the updated SVG reproduced the PNG byte for byte.

No paid model requests were made. Live accounts, model selection of the command flag, an installed Claude Code client, user SSH sessions and full desktop interaction remain unverified. See the [1.6.1 release notes](docs/releases/1.6.1.md).

# 1.6.0 validation

Linux with Node 22.23.5 passed 1,417 tests. Seven Windows-only cases were skipped locally. The seven Grok tests cover discovery after an update, sign-in without a model prompt, attachments, model selection, tool permissions, session ownership, cancellation and failure without replay. Terminal tests cover tab reordering, split panes, unavailable positions and keeping screen observations separate.

The official Linux Grok Build CLI versions 0.1.218 and 1.0.122 each used an isolated local model server and a simulated Tabby host. Both called `list_tabs` once through the MCP bridge, continued the same native session on the next turn and stopped a third turn. A signed-out CLI returned an authentication error when asked to create a session.

With the executable field blank, Codex CLI 0.180.0 used a local Responses server. It called `list_tabs` and `read_tab` once each, read the intended pane after a reorder, and continued on the same thread after an interruption. Claude Code fixtures exercised native and npm launcher updates, missing flags, MCP tools, stopping and session retention.

Chromium rendered both READMEs at widths of 375 and 960 pixels. All three animations switched to static images with reduced motion enabled. Rendering the updated SVG reproduced the PNG byte for byte.

These checks used no paid model requests. Live accounts, the installed Claude Code client, user SSH sessions and full desktop interaction remain unverified. See the [1.6.0 release notes](docs/releases/1.6.0.md).

# 1.5.1 validation

On Linux with Node 22.23.5, 1,406 tests passed and seven Windows-only cases were skipped. Local HTTP fixtures covered automatic compaction, explicit opt-outs, context limits after `/new`, and recovery during tool calls. The tests also checked that custom HTTP endpoints work while built-in providers retain their existing restrictions.

The reply reader tests covered completed and restored messages, resizing, source navigation and isolation from terminal input. Shell tests covered control between commands with tmux off, checking a cleared prompt and keeping interactive input intact. A local tmux and zsh test checked the leading space and history filtering.

With the executable field blank, Codex CLI 0.180.0 used a loopback Responses endpoint. The test retrieved the saved result of a real tmux task, interrupted a later turn and continued on the same thread. The tool ran once. Claude Code process and MCP fixtures covered launcher updates, missing flags, tool calls, stopping and session retention. An npm launcher fixture switched targets and detected a missing `--settings` option before any prompt was sent.

Chromium rendered both READMEs at 375 and 960 pixels. The three animations switched to PNGs with reduced motion enabled. Rendering the 1800 × 2600 interface illustration from SVG reproduced the checked-in PNG byte for byte.

These checks used no paid model requests. Live accounts, the installed Claude Code client, user SSH sessions and full Tabby desktop interaction on each platform remain unverified. See the [release notes](docs/releases/1.5.1.md) for usage and limits.

# 1.5.0 validation

The [first Windows tag check](https://github.com/Hanlen/tabby-ai-tools/actions/runs/50625658505) for 1.5.0 reported `ECONNRESET` on a chunked upload larger than 1 MiB. A local regression held the final chunk until the HTTP response arrived and reproduced the adapter’s forced connection close. With the fix, the client receives HTTP 413, reads JSON-RPC error `-32000`, finishes sending the body and uses the same connection again. The declared-length limit also passed.

In an isolated Linux Electron 43.7.0 utility process with Node 24.21.0 and no `node` on PATH, the client received a chunked 413 and then called `list_tabs` on the same connection. The fixture recorded one tool invocation. After a second 413 for a declared-length request, stopping the service closed the listener and the process exited.

On Linux with Node 22.23.5, 1,351 tests passed and seven Windows-only cases were skipped. The report tests check that the full template and each section heading appear once. They cover key resources used in named tabs or without tabs, additional tabs, “all tabs”, scheduled summaries, saved rules and WorkBuddy's final reply.

With the executable field blank, Codex CLI 0.179.0 ran against an isolated local Responses endpoint. One run retrieved a terminal result after tmux closed. A separate run reported a two-step plan and recovered the same 50% progress from history. Each run interrupted a later turn and continued on the same thread without repeating the tool call.

Claude Code process and MCP fixtures cover plan updates, history, stopping, launcher replacement and missing flags. A separate npm launcher test checked target changes and recovery from a missing `--settings` option without sending a prompt.

Chromium rendered the Angular plan at 220 and 420 pixels and the rules editor at 320 and 680 pixels in all 12 languages. Checks covered keyboard access, draft recovery and conflicting edits. Both READMEs selected the static images with reduced motion enabled and the GIFs otherwise.

These tests verify instruction delivery and structured tool responses. Live model compliance, native desktop upgrades, real accounts and user SSH environments remain unverified.

# 1.4.2 validation

On Linux with Node 22.23.5, 1,339 tests passed and seven Windows-only cases were skipped. Skill checks, type checks and the production build passed.

With a blank executable setting, the plugin launched Codex CLI 0.178.0 against a local Responses endpoint. The test observed priority requests with Fast enabled and a standard request after disabling it. One `terminal_task_read` returned the saved output and exit code 13 after tmux closed. Interrupting and continuing in the same thread did not repeat the tool call.

Claude Code fixtures cover native and npm launcher replacement, required flags, model and version checks, MCP calls, interruption and session retention. A separate npm launcher test changed its target twice and confirmed that a missing `--settings` flag stopped the invocation before any prompt was sent.

Two Linux OpenSSH loopback tests used real PTYs and tmux with simulated Tabby components. Both the local shell and jump host paths read an unfocused pane, ran one command in the destination directory and returned exit code 17. Live provider accounts, billing, user SSH networks and native desktop upgrades remain unverified.

# 1.4.1 validation

The sidebar task controls were rendered in Chromium using the Angular template and component styles. Checks at 220 and 420 pixels covered all 12 languages, the compact **tmux** label, its localized accessible name, unchanged tooltip text, mouse hover, keyboard focus and toggling.

Terminal regressions cover direct input over manual SSH, one read per write, input ownership, session replacement, cancellation and read-only mode. A restricted PATH and temporary Homebrew directories exercise real tmux discovery, relocation and recovery on Linux. A local OpenSSH session delivered a multiline prompt to Codex with an isolated model endpoint.

The first macOS branch check caught a shell syntax error in the tmux lookup. The probe now checks absolute paths with POSIX prefix removal. A regression exercises the system shell with a restricted PATH, a relative candidate and a simulated Homebrew executable even on runners without tmux.

The default Linux Codex CLI completed a dynamic tool round trip against a loopback endpoint. Claude Code coverage uses CLI and MCP fixtures for launcher updates, flag checks, session retention and stopping without replay. Live provider accounts, user SSH connections and native macOS and Windows desktop behavior remain unverified.

# 1.4.0 validation

Linux Tabby checks covered the inline task view, the 16 × 16 tab badge, resizing during and after execution, restoring the split ratio, and translated help for the disconnect option. The tooltip was checked at sidebar widths of 220 and 420 pixels in all 12 languages.

Regression tests cover shell fallback while input is pending, nested SSH directory selection, recovery of a live tmux PTY after launcher termination, and Codex launcher replacement during initialization. The PTY test compares both device paths even when the system tty command omits its final newline. The Windows CLI fixture now signals receipt of the initialization request separately from its version probe.

Branch and tag CI cover Linux, macOS and Windows. They do not exercise a live Windows or macOS desktop upgrade, a paid model account or all jump-host configurations.

# 1.3.2 validation

The stdio fixtures reproduce both reported failure paths on 1.3.1. The release restores the original conversation before an explicit send, preserves the draft on recovery failure or an active turn, and submits one new turn after an idle recovery. The client retries a matching read-only account query once on the same transport and leaves unrelated requests running.

The default Linux Codex 0.174.0 launcher and official Claude Code 2.1.332 were checked with isolated loopback model endpoints. Codex checks cover a dynamic tool round trip, reconnection to the original thread, stopping a turn, and a subsequent explicit send. Claude checks cover native MCP tools and resumption. Installation update races and stop behavior are also covered by automated fixtures.

The release records local checks, scripts-enabled installation of the exact archive with no system Node on PATH, three-platform branch and tag CI, and the archive checksum. A live Windows desktop upgrade, real account behavior, and user SSH remain to be verified.

# 1.3.0 validation

Release checks cover the bundled skill, both TypeScript boundaries, production build, the regression suite, and a scripts-enabled installation of the verified archive with no system Node on PATH. The GitHub Release records the exact tarball checksum and the Linux, macOS, and Windows CI for the release commit and tag.

The first Windows branch check stalled in the WorkBuddy tests. A targeted Windows run reproduced an `EBUSY` cleanup error when the fixture tried to remove the active ACP child's working directory. The fixture now closes the child before cleanup and allows a bounded delay for the filesystem to release its handles. The executable re-discovery and no-replay assertions still run. A later Windows branch run found that the Antigravity session-lock test could read a partial JSON capture while the ACP fixture was writing it. The fixture now replaces captures atomically, and the test stops the pending turn even if an assertion fails.

Linux desktop validation uses official Tabby 1.0.238 and Electron 43.7.0 with an isolated profile, the standalone WorkBuddy CLI, and a loopback model. It covers discovery, terminal tool round trips, stop, native session resumption, and the sidebar's quota error and manual model switch. WorkBuddy tests also cover login-terminal isolation, reasoning options by model, permission checks, and terminal notices in the target pane.

Default Codex discovery and shared-login session indexing were exercised with the actual Linux CLI and a loopback model. The checks cover a native tool round trip, retained session history, and stop without replay. Claude local is checked independently with the actual Linux CLI and a loopback model, including native CLI discovery, MCP tool calls, and native resumption. Regression fixtures cover changed entrypoints, supported flags and launchers, concurrent work, and the absence of replay.

The Windows check for the 1.3.0 tag exposed a Codex batch-launcher race during initialization. A launcher could start its child while Windows was terminating the old process tree, leaving the pipe open. An initializing launcher now receives a bounded EOF grace period before the existing tree cleanup. The replacement still waits for confirmed cleanup. The Windows tests exercise cooperative EOF and forced termination of an unresponsive child.

Live WorkBuddy and Claude accounts, login renewal, Windows/macOS desktop operation, ARM64 WorkBuddy, and user SSH acceptance remain pending. Local loopback verification does not consume provider model quota.

# 1.2.3 validation

Linux on Node 22.23.5 validates automatic Antigravity CLI discovery using filesystem fixtures for the Windows and macOS install locations. The actual Linux `agy 1.5.18` completed ACP v1 initialization and shutdown through the blank selector with its install directory removed from `PATH`. Process fixtures cover UTF-8 frames, permissions, timeout and cleanup. Sidebar tests cover the saved default connection, rollback after a failed switch and restoration of the selected model.

The default Codex selector started the actual Linux app-server and completed `account/read` and `thread/list` in a temporary unauthenticated space. Codex fixtures cover updated entrypoints and helpers, tool round trips, bounded recovery and session retention without replay. Claude local fixtures cover launcher re-resolution, required flags, authentication status, MCP, stop and resumption without replay. Real Windows/macOS Tabby sessions, live account model turns, and user SSH sessions remain pending.

# 1.2.2 release validation

This patch fixes Antigravity ACP permission handling for session-scoped Tabby MCP tools. Previously, `AntigravityAcpClient` cancelled every `session/request_permission` request unconditionally, preventing active-session Tabby MCP tools such as `agent_goal_update` from running when `agy` requested ACP permission. `AntigravityAdapter` now passes `onPermissionRequest` to approve only tools in the current turn's exposed Tabby MCP tool set for the active `sessionId` using `allow_once` (never `allow_always`), after `session/prompt` has been submitted. Native CLI tools (including forged titles), non-Tabby MCP tools, read-only disallowed tools, wrong-session requests, and requests without `allow_once` remain cancelled, while Tabby's own MCP tool handlers continue enforcing sandbox and `item/commandExecution/requestApproval` policies.

Offline regressions in `test/antigravity.test.js` (with `test/fixtures/antigravity-acp.cjs`) verify `allow_once` approval for `agent_goal_update` completing a goal in a single prompt, cancellation of native/other-MCP/cross-session/disallowed/non-`allow_once` requests, and Tabby approval-policy enforcement when a mutation tool (`send_input`) passes ACP permission and is declined by the user. Local Linux validation on Node 22 runs `npm run skill:bundle`, `npm run skill:check`, `npm run typecheck`, `npm test` (1,196 tests: 1,190 passed, 6 Windows-only skipped, 0 failed), `npm run build`, `npm run test:package` (lifecycle scripts enabled with no `node` on `PATH`), and `git diff --check`. Both READMEs, the synchronized 1800 × 2600 `docs/assets/overview.svg` / `overview.png`, and the robot GIF / reduced-motion PNG were reviewed.

Codex default discovery and process fixtures cover empty and bare selectors, helper version checks, update/removal races during launch, bounded idle recovery, tool RPC, stop and no replay. Claude local independently covers original-selector re-resolution per invocation, native and npm launchers, capability/auth checks, MCP tool round trips, stop and session retention. Three-platform GitHub Actions CI, verified tarball SHA-256 and npm registry readback are recorded on the GitHub Release. Real Windows/macOS desktop runs, live user-account entitlements and user SSH acceptance remain outside automated CI.

# 1.2.1 release validation

This release adds the sidebar New session action, Antigravity local login, attachment messages, optional task routing, connection-aware model selection and MCP transport improvements. Review corrected the settings template scope for saved API connections, registered Antigravity's connection and history fields with Tabby's configuration service, and removed automatic approval of native ACP permission requests. The ACP client also checks the negotiated protocol version before accessing sessions.

The v1.2.0 tag failed the macOS HTTP body limit test when its client failed to read the response during an oversized upload. The known-length check now returns HTTP 413 without closing the socket while the body drains. The chunked limit retains its existing streaming guard. The regression checks the HTTP status, connection handling and JSON-RPC error.

The Windows tag check also hit a transient `EBUSY` removing the old executable in the native CLI upgrade fixture. The fixture now awaits the full client shutdown and gives Windows a bounded retry window to release the old installation directory before testing the new one.

The test suite exercises the genuine application code with local CLI and HTTP fixtures. The header test covers idle gating, duplicate clicks, preservation of unsent text and zero model requests. The Antigravity process tests cover login checks, default and explicit model selection, attachment content, native session resumption without replay, incompatible protocol versions, native permission cancellation and the 30-minute model catalog cache across backend instances. The cache regression checks stale selection, one shared background refresh, the updated next list and authentication invalidation. Image history regressions cover accepted sends, retained drafts on send failure, persisted image metadata, display-only refs across connection handoff, and previews for supported image data in older history. Both README files were rendered and their links checked against the source tree. The synchronized SVG and PNG were reviewed at 1800 × 2600, and the animated robot and reduced-motion fallback were inspected.

Codex default discovery and process fixtures cover empty and bare selectors, helper version checks, removal during launch, bounded idle recovery, tool RPC, stop and no replay. Claude local independently tests original-selector resolution, native and npm launchers, model-list authentication, MCP tool round trips, stop and session retention. Fixture results do not establish actual account entitlements or end-to-end behavior. Any Linux Electron, three-platform CI, package installation and registry results are reported separately on the GitHub Release. Real Windows/macOS desktop, user-account model execution and user SSH acceptance are outside this release's automated checks.

# Claude private-space authentication — 2026-11-15 (unreleased)

Claude Code now owns login and token refresh in the selected `CLAUDE_CONFIG_DIR`; Tabby no longer reads, imports or overwrites its system OAuth cache. The authentication warning generates a selectable/copyable official login command for the failed connection, followed by a login check and reconnect. Active turns and pending interactions block recovery. History, native session references and drafts are retained without inference or tool replay. Generating a command never executes it.

Review fixed a Windows command-format test assumption and rejected late command/error results after a warning is replaced. Offline process tests execute the generated command against a simulated CLI, check removal of inherited API credentials and preserve the original system cache. The authentication/i18n suite passed **108/108** on Node 22.23.4. The final full suite passed **1086 tests: 1080 passed, 6 platform skips, 0 failed/cancelled**. Typecheck and skill bundle/check passed. Angular 15/Chromium validation uses the actual dialog template, CSS and extracted panel methods, with fixture backend and clipboard: generation/copy, failed login, busy protection, successful recovery and draft retention at 320/480/800 px in light/dark themes. This is separate from real Tabby or account evidence. Prior bilingual README/GIF/static fallback and synchronized SVG/PNG checks remain applicable; only the Chinese saved-space notice changed during review.

Codex default discovery, update/deletion races, helper classification, bounded recovery, native tools, stop, session retention and no replay remain covered by the full process fixtures; the shared recovery UI now also waits for idle. Claude local independently retains original-selector resolution per invocation, native/npm/batch launchers, capability/auth checks, MCP tool round trips and process cleanup. No identical vendor helper layout is assumed. Neither CLI has new real-account, desktop, Windows/macOS or user SSH end-to-end evidence; Claude keychain/refresh/revocation validation remains pending. No paid model requests, version bump, remote CI, push, tag or publication was performed for this change. Version 1.0.0 on npm does not contain it.

# Markdown syntax highlighting fix — 2026-11-08 (local, unreleased)

Labeled code fences now use bundled highlight.js 11.12.0 common grammars plus PowerShell and Dockerfile; Markdown (`md`), JS/TS, Shell and other aliases are covered. Token HTML still passes through Angular sanitization. Unknown/unlabeled and over-20,000-character blocks fall back to escaped plain text; a bounded cache avoids re-highlighting unchanged code during streamed appends. Scoped colors on a fixed dark code surface remain readable in both host themes. The source/history and exact code-copy text are preserved.

The full Node 22.23.3 suite passed: **956 tests, 950 passed, 0 failed, 6 platform skips**, including three new highlighting regressions. Typecheck and skill bundle/check passed. Real Angular 15.2.10 JIT/Chromium checks passed at 320/480/800 px in both host themes: visible token colors, contrast above 4.5:1, nested/scheduled code copy, escaped hostile content, streaming/DOM/focus/scroll preservation and destruction. Both READMEs were rendered; SVG/PNG were updated and previewed, and the GIF/static reduced-motion fallback was checked. Evidence: `/tmp/tabby-highlight-20261108/`.

Codex default discovery/recovery and Claude local launcher/flags/session/stop fixture regressions passed independently in the full suite; this fix changes only rendering and bundled build dependencies. Real Tabby desktop, actual accounts/model requests, Windows/macOS and SSH remain unverified. Version remains 0.9.2; no commit, push, tag, remote CI or publication was requested. Earlier Markdown package/checksum evidence below is a historical snapshot, superseded by this source fix.

# Markdown replies — 2026-11-08 (local, unreleased)

Assistant messages, restored history and scheduled AI explanations share the Markdown renderer. Tables, column alignment, common prose and top-level/nested code blocks render through Angular sanitization. Code copy uses the host clipboard; whole-message copy and stored/provider history retain the source text. HTTP/HTTPS/mailto use the host external opener, file labels stay inert, raw HTML is escaped, and Markdown images make no automatic network requests. The parser and its dependencies are bundled in the main entry; their notices are included in [the Markdown notices](docs/markdown-third-party-notices.md).

Local checks: skill bundle/check, typecheck, production build and `git diff --check` passed. The full suite on Node 22.23.3 reports **953 tests: 947 passed, 0 failed, 6 platform skips**. Ten new tests cover syntax/alignment, every prefix of a streaming response, escaped/nested code, unsafe schemes and images, unchanged blocks, render coalescing/destruction, live translation and clipboard feedback. Logs and browser evidence are under `/tmp/tabby-markdown-20261108/`.

An Angular 15.2.10 JIT browser fixture uses the actual message Pug, Markdown component, CSS and `ChatScroll`, with fixture host clipboard/link services. Chromium verified 320/480/800 px in both themes without page/feed horizontal overflow; scrollable tables/code, aligned headers, keyboard and nested-code copy, exact code text, inert relative links, zero remote image requests, unchanged block DOM/focus/scroll during streaming, incomplete fences, RTL/live labels, follow/scrollback/jump behavior and removal with pending rendering. The bilingual README and synchronized 1800×2250 SVG/PNG illustration are previewed separately; the robot GIF and reduced-motion fallback remain intact.

Codex default path: existing discovery/update-race, companion-contract, bounded recovery, tool, stop and session/no-replay fixtures pass in the full suite. Claude local: existing re-resolution, removed entry/flag, MCP tool, stop and session/no-replay fixtures pass separately. This UI change does not alter either CLI path or protocol. These are fixture results, not proof of current real-account end-to-end availability. Real Tabby desktop integration, Windows/macOS, actual accounts and SSH remain pending; no paid model smoke test or remote CI was run. No version bump, commit, tag or publication was performed.

# 0.9.1 native CLI login inheritance and recovery — 2026-11-06

Codex and Claude Code private spaces initialize missing OAuth/ChatGPT file caches from the original CLI directory. Explicit authentication recovery atomically replaces a stale private cache, checks the selected account and reconnects without replaying a turn or tool. Existing private logins are preserved during ordinary connections. Missing/invalid sources leave the private cache intact. A native warning dialog handles 401/expired/missing login, deduplicates repeated errors, retains a reopening entry after dismissal, and targets the failing CLI even after a provider switch rolls back.

Linux / Node 22.22.0 full suite: **890 tests, 884 passed, 0 failed, 6 platform-only skips** (`/tmp/tabby-native-auth-tests.log`). Final provider-rollback and localized-template checks: **32 passed, 0 failed**. Tests cover both cache formats, original/custom/default paths, concurrent atomic initialization, private permissions, missing/API-key-only/invalid sources, explicit stale-cache replacement, real fixture process restarts, native history persistence, warning/draft preservation, no task replay, and Claude auth errors reported only in final JSON before exit 1. Type checking, skill bundle/check and production build pass.

The real local Codex CLI recognized ChatGPT login in a temporary private home and again after replacing a deliberately invalid private cache through the recovery method. Only initialization and `account/read` ran; no model request was sent. Temporary credential copies were removed after process shutdown; retained evidence contains only account type and a zero model-request count (`/tmp/tabby-native-auth-real-result.json`). There is no local Claude file cache, so real Claude account recovery remains unverified; offline CLI fixtures cover its recovery path. OS-keychain-only login still needs official authentication in the selected space.

Chrome exercised the actual component warning/recovery methods with a stubbed backend and the dialog template/CSS at 375×640 in light/dark themes. Native modal display, autofocus, Tab navigation, Escape dismissal, reopening, explicit recovery and draft retention passed (`/tmp/tabby-native-auth-ui/`). This is a component browser fixture, not a full Tabby desktop or Windows/macOS account validation.

# v0.8.2 CLI startup and inline attachment fixes — 2026-11-03

The startup regression tests reproduce a background Codex connection with no space metadata followed by the sidebar’s explicit system-space connection, and verify one process/connected event with no cancellation. Runtime tests suppress superseded attempts after recovery. Claude Code tests cover concurrent discovery reuse, replacement/close cancellation, failure and subsequent retry. Clipboard fixtures cover text preservation, WebP previews/removal/partial failure; cached previews enforce conversation ownership.

Linux / Node 22.23.3 full suite: **860 tests, 854 passed, 0 failed, 6 platform-only skips** (`/tmp/tabby-startup-node22-tests.log`). The shell’s default Node 20 run has two Pi fixture failures requiring Node >=22.19; these do not involve the changed CLI code. Release verification uses Node 22.23.3. Initial branch CI passed Linux/macOS but exposed a Windows SFTP fixture timing assumption: cancellation could occur before asynchronous receipt persistence completed. The fixture now waits for the open callback, retaining its cancellation/transport/refcount assertions; production behavior is unchanged. The v0.8.1 tag CI then exposed an immediate-after-SIGKILL Linux state assertion; its fixture now waits with a bounded deadline for ESRCH or a non-running zombie state. The failed tag remains immutable and npm publication advances to 0.8.2. Skill bundle/check, both TypeScript boundaries, production build and diff checks pass. Final logs, reviewed tarball and its digest are retained externally under `/tmp/tabby-release-0.8.2/` (earlier package and desktop-transport evidence remain under `/tmp/tabby-release-0.8.1/`); the GitHub Release records branch/tag CI and artifact SHA-256.

Both README headers/provider tables and the synchronized v0.8.1 SVG/PNG overview are reviewed for current features; the unchanged robot GIF and static fallback remain. Package validation checks scripts-enabled installation of the exact tarball with no system node on PATH. No paid inference, real Claude login, SSH task, new Tabby desktop startup/clipboard validation, or Windows/macOS desktop validation is claimed. AGENTS.md, roadmap/research and the personal tabby-release skill remain local and outside the plugin package.

# Unreleased instructions and private CLI session spaces — 2026-11-02

Implemented global/per-connection inline or local AGENTS.md instructions, bounded UTF-8 validation, preview and immutable session snapshots across API, Pi, Codex and Claude Code. Codex/Claude private homes, indexes, references, authentication checks and login-command generation are separate from their legacy system mode. Existing source history is retained during portable handoff, repeated handoffs are deduplicated and native session writers are locked. Saving does not start inference or hot-switch an active task.

Final Linux / Node 22.19.0 suite: **839 tests, 833 passed, 0 failed, 6 platform-only skips** (`/tmp/tabby-instructions-final-tests.log`). The first run used the shell's Node 20 and exposed the known Pi minimum-runtime check plus assertions for the superseded shared-Codex behavior; those compatibility tests now explicitly cover system mode and private startup. New offline tests cover UTF-8/BOM/oversize/missing files, inherited/disabled/overridden instructions, persisted snapshots after source removal, private ownership, restart persistence, process replacement, auth/inference environment consistency, draft failure rollback, writer rejection and handoff deduplication without replay. Skill bundle/check, both TypeScript boundaries, offline Pi catalog reproducibility, production build and diff check pass.

Actual Linux Tabby 1.0.238 / Electron 43.7.0 with an empty PATH verified global and connection instruction edits, file preview, missing-file errors, discard, source selection, native space Save/Discard and persisted dynamic configuration. At 1400×900 and 650×640 window sizes, settings had no horizontal overflow. Evidence: `/tmp/tabby-settings-preview-loUt2s/`, `/tmp/tabby-instructions-final-desktop.log`. Both READMEs were rendered and checked in Chromium (`/tmp/tabby-instructions-readmes/`); the synchronized SVG/PNG overview is 1800×1650, and the unchanged 1024×512 GIF retains 12 frames with a matching static fallback.

The locally installed Codex CLI 0.166.0 was separately initialized in an empty temporary private space: `account/read` correctly reported no login, thread creation/read succeeded, and SQLite/log paths stayed under that space. No `turn/start` was sent. Evidence: `/tmp/tabby-instructions-codex-LBFl8x/result.json`. An initial extended-turn read hit this CLI's unsupported `list_turns`; the smoke check was narrowed to supported metadata reads, without claiming native transcript compatibility beyond the existing history adapter.

Real tarball inventory/checksum and scripts-enabled, no-system-Node installation evidence are recorded outside the package under `/tmp/tabby-instructions-package-4qqyy17k/`. No real Claude login, model entitlement, paid inference, SSH task, Windows/macOS desktop check or remote CI result is claimed. This session implements local changes only; it does not bump the version, commit, push, tag or publish. Local research and AGENTS.md remain excluded.

# Unreleased Pi provider configuration — P0/P1 (2026-11-02)

Pinned Pi SDK 1.4.0; no paid model inference, account credentials, CLI login or original task replay. The offline inventory contains 42 providers, with unavailable adapters explicitly labeled. Native Google Gemini and OpenRouter retain provider identity, SDK compatibility metadata, protocol, context/output limits and per-connection keys through endpoint overrides. Local HTTP fixtures cover their streaming and one host-tool round trip, plus all four custom protocols (Chat Completions, Responses, Anthropic Messages, Google Generative AI). Legacy Kimi Coding/Alibaba/product behavior, recovery, permission denial, budgets, retries and cancellation remain covered. The Google fixture was corrected to emit `data:` SSE events as required by the pinned Google client. An attempted Bedrock static import exposed an optional `kerberos` dependency; Bedrock remains disabled for identity/dependency adaptation rather than being claimed as packaged support.

The initial full run exposed old settings tests that assumed reference sharing and immediate save. They now assert independent drafts, explicit save and provider-specific key restoration; new tests cover failed persistence, cancellation, copies, SDK capabilities, fingerprints, provider switching and concurrent sidebar thread references. Final review also removed the legacy 131072 output-budget clamp for new Pi configurations, preserving SDK-supported larger limits while keeping legacy API normalization unchanged. Final checks and archive details are recorded separately below. No remote CI was triggered and no macOS/Windows desktop or real provider/account authorization result is claimed.

Actual isolated Linux Tabby 1.0.238 (Electron 43.7.0 / built-in Node 24.21.0) was exercised under Xvfb. With PATH empty for Tabby, the installed plugin rendered native settings, completed its no-inference configuration/runtime check, browsed the offline catalog, retained drafts on navigation, discarded edits, canceled copies, saved, and focused a validation error summary. Window sizes 1400×900 and 650×640 had no horizontal content overflow. Screenshots and UI results: `/tmp/tabby-settings-preview-1v1Xzs/`. A separate native Gemini local HTTP fixture exercised the actual packaged main bridge and utility process with no Node on PATH: two requests, one host-tool round trip, 60 fixture tokens, then stop while a tool result was pending and owner-window destruction both closed the process. Evidence: `/tmp/tabby-electron-worker-de5TrT/` and `/tmp/tabby-pi-p1-electron.log`. These are local fixtures, not real account or SSH/PTY mutation evidence.

The bilingual README, guide, Pi capability inventory, development/release notes, skill/knowledge and synchronized SVG/PNG illustration describe the unreleased changes. The robot GIF/static fallback are retained. P2/P3 remain pending. The separate custom-instructions/private-CLI-space implementation has its own validation entry above; existing system sessions are retained through its explicit compatibility mode. This is an implementation-only session: no commit, tag, release or npm publication.

Final local verification: `skill:bundle`, `skill:check`, `pi:catalog:check`, `typecheck`, production build and `git diff --check` passed. On Node 22.19.0 the full suite reports **818 tests: 812 passed, 0 failed, 6 platform-only skips** (`/tmp/tabby-pi-verified-test.log`). Both README files were rendered to HTML and loaded in Chromium with the current local assets; the unchanged robot GIF has 12 frames at 1024×512 and a matching static fallback. The synchronized overview was inspected at 1800×1440. Final tarball, archive inventory, checksum, extracted-runtime fixture results and scripts-enabled installation evidence are retained under `/tmp/tabby-pi-p1-package-sv_1_9zv/`; its external `verification.json` records the exact artifact so no self-referential checksum is embedded in the package.

# v0.6.0 release validation (2026-11-01)

## Conditional interactive workflows — 2026-11-01 (local, unreleased)

`/remember` retains stdin/key/attachment intent and structured questions rather than rejecting all interactive recordings. Bounded declarative conditions, independent verification and a local runner handle fixed paths; uncertain nodes use an isolated tool-free helper on the current connection and keep the main model unchanged. Usage is charged to the parent Goal. Unknown-result journals, fresh observation checks and rebind-before-resume prevent automatic command/answer replay. Recovered commands never inherit template success evidence. Existing v1 libraries remain readable; v2 writes and minimal run journals omit raw terminal output, replies and ephemeral tab IDs.

Linux / Node 22.19.0: the full suite passed 803 tests (797 passed, 6 Windows-only skips). Additional targeted workflow/backend tests cover rule-only decisions, false branches, helper isolation/model overrides, stale prompts, duplicate input, unknown-result recovery, secret/manual questions, budget exhaustion, source coverage and cancellation. One intermediate full-suite process ended with SIGTERM (exit 143, no assertion failure); an isolated rerun passed. Skill bundle/check, typecheck, production build and `git diff --check` passed.

An isolated real Tabby 1.0.238 Linux desktop preview checked API/schedule/workflow/Codex settings at 1400×900, 1000×700 and 650×640 with no horizontal overflow. It confirmed per-connection helper model/effort retention and persistence, including Tabby's dynamic-dictionary config default. Synthetic configuration used a local non-serving endpoint; no real model inference was requested. Both READMEs were rendered and previewed with their centered header, provider table, GIF/reduced-motion fallback and local SVG/PNG assets. The 1800×1440 illustration was regenerated and visually reviewed.

Live provider entitlements/latency, general TUI automation, end-to-end SSH operation and Windows/macOS desktop behavior remain outside these local checks. No version bump, commit, tag, CI run or publication was requested. Research and AGENTS.md remain locally ignored.


Local Linux / Node 22.19.0 validation passed 783 tests (777 passed, zero failures, six Windows-only skips), skill bundle/check, type checks, production build and whitespace checks. Release packaging also checks the actual reviewed tarball installation with no system node on PATH and lifecycle scripts enabled. The development shell's Node 20 cannot start two existing Pi fixture setups; the release uses the same Node 22.19.0 as CI and does not change plugin runtime requirements.

A local Chromium fixture reproduces the sidebar Ctrl+C leak before isolation, then verifies native text selection, clipboard copy/paste, Ctrl+Enter, Tab navigation out of the sidebar, terminal shortcuts outside the sidebar and listener cleanup with isolation enabled. HTTP/SSE fixtures cover streamed thinking/tool activity, empty/encrypted-only reasoning, retained expansion, history restore and summary request parameters. Terminal fixtures cover early read completion, rendering delay, unknown completion, multiline intermediate prompts, session replacement and cancellation. No real provider inference or original terminal task was replayed.

Both README renders and the synchronized v0.6.0 SVG/PNG illustration are checked. The 1024×512 robot GIF retains its 12 frames and matching static fallback; all README image URLs remain absolute and public. The model-facing skill and generated knowledge describe maximum terminal waits and on-demand reads. Existing ChatGPT local-login instructions were rechecked against official authentication documentation. The final GitHub Release records the reviewed tarball checksum and exact commit's branch/tag three-platform CI results; OIDC publishes that same attachment without rebuilding.

Browser and local terminal fixtures do not replace complete Tabby desktop/SSH acceptance or real provider/subscription testing. Thinking summaries remain dependent on model/service support. Existing Linux Electron runtime evidence below retains its own scope; this release does not establish new macOS/Windows desktop runtime evidence. AGENTS.md, roadmap and research files remain local and excluded from Git and npm.

# v0.5.3 trusted publishing validation (2026-10-31)

The release workflow uses npm Trusted Publishing with GitHub OIDC. It has read-only repository/actions access plus the publish job's id-token permission, with no stored npm token. A published stable GitHub Release triggers validation of its annotated tag, the exact commit's branch/tag three-platform checks, the attached tarball digest and review-note checksum, package identity, required artifacts and private-file exclusions. The same attachment is published without rebuilding; registry processing and downloaded bytes are verified before success. Manual dispatch defaults to a dry run. Already-published identical versions are no-ops; version overwrites and a backward latest tag are rejected.

Local Linux / Node 22.19.0 passed all seven release checks and 772 tests (766 passed, 6 Windows-only skips). Five new policy tests cover stable-tag parsing, wrong source commits/workflows, incomplete or failed platform checks, wrong package/repository/version, install hooks, SDK dependencies, archive traversal and local instructions/research. A real dry run validated the existing v0.5.1 GitHub artifact, both successful CI matrices and npm integrity, without sending a publish request. The one-time npm publisher binding and the first actual OIDC publication are checked during release; they are not inferred from dry-run success.

The v0.5.2 tag exposed a macOS timing assumption in the existing sudo lease test: a fixed 120 ms delay did not guarantee multiple refreshes. The test now waits for actual refresh events and removal of the worker directory with bounded deadlines; it retains command, refresh and stop assertions. The v0.5.2 tag is preserved without npm publication.

The runtime and missing-Node installation checks from 0.5.1 remain in the full test/build/package pipeline. The version label in the SVG/PNG overview and both README image descriptions is current; the robot GIF and static fallback remain unchanged. No paid inference or original-task replay is performed. CI/publish results and the exact release artifact checksum are recorded in the GitHub Release.

# v0.5.1 installation compatibility validation (2026-10-31)

The 0.5.0 release checks did not exercise installation without system Node. Its ordinary Pi dependencies caused every installation to install the SDK dependency tree, including a `protobufjs` postinstall script. A local reproduction with lifecycle scripts enabled, an explicit system shell and no `node` on PATH failed with `protobufjs@7.6.6 postinstall`, `node scripts/postinstall`, `/bin/sh: node: not found` and exit 127. The same environment successfully installs the 0.5.1 tarball.

Both Pi SDKs are now build-only devDependencies; esbuild emits a self-contained ESM runtime and third-party notices for 72 bundled packages. The build rejects remaining external package imports and uses JavaScript WebSocket implementations without optional native accelerators. The only ordinary npm runtime dependency is again `cross-spawn`. Local source installation copies the built runtime without invoking npm and excludes local roadmap/research files.

Local Linux / Node 22.19.0: skill bundle/check, typecheck, all 767 tests (761 passed, 0 failed, 6 Windows-only skips), production build, actual-tarball installation and whitespace checks passed. The package check explicitly enables lifecycle scripts, preserves the system shell by absolute path, removes Node from PATH and requires a control postinstall calling `node` to fail. It recursively inspects the installed production dependency closure for leaked SDK packages and install hooks. The initial test helper also removed the shell, causing a `spawn sh ENOENT` control failure; the corrected environment isolates the intended missing-Node condition. The final corrected check passes. Three-platform CI now includes this actual package installation check after building.

A separate regression copies only the built Pi sidecar to an isolated temporary directory outside the repository, then completes local HTTP streaming and a host-tool round trip without installed SDK packages. The local installer is also exercised with no npm entry point or Node on PATH. Both README renders and the current SVG/PNG overview are reviewed; the robot GIF and static fallback are unchanged. The final release records the verified tarball checksum and both branch/tag CI results. These checks do not establish a full Windows/macOS Tabby desktop upgrade or real provider access. No paid inference or user-task replay was performed.

The first pre-tag branch CI passed type checks, tests and builds on all three operating systems, then exposed an `ENOTCACHED` failure in the package check: `npm ci` caches locked archives but does not guarantee the version metadata needed by an offline fresh installation. The check now uses its own empty cache and the public registry, while preserving the missing-Node environment and enabled lifecycle scripts. Its result no longer depends on development-machine cache history. This changes the verification harness; the runtime bundle is unchanged.

The runtime also now defaults to Electron utility processes using Tabby’s built-in Node rather than searching PATH for an external executable. The external Node path is an explicit compatibility override. On official isolated Linux Tabby 1.0.238 / Electron 43.7.0 / Node 24.21.0, actual SDK streaming and a host-tool round trip passed without system Node on PATH; cancellation while a tool result was pending and destruction of the owner window both closed the owned utility process. This uses the actual packaged main bridge and sidecar with a local HTTP fixture. Final done/fatal IPC is acknowledged before shutdown. Node worker threads in the renderer and direct RunAsNode startup were checked and do not provide the supported path in that app. No real provider or terminal mutation was involved.

A later pre-tag Windows run exposed a transient EBUSY while removing an already closed mock executable in the existing Windows test fixture. Cleanup now uses bounded filesystem retries after confirmed child close; process lifecycle assertions remain unchanged. Windows/macOS Electron utility-process desktop runs remain outside the local Linux evidence, while bridge protocol, cancellation, owner/crash cleanup and missing-Node installation are covered by CI.

# v0.5.0 release validation (2026-10-31)

Local Linux / Node 22.19.0: `npm run skill:bundle`, `npm run skill:check`, `npm run typecheck`, `npm test` (760 tests: 754 passed, 0 failed, 6 Windows-only skips), `npm run build` and `git diff --check` passed. No paid inference or original upload/apply operations were run. Branch and tag CI results are recorded in the GitHub Release after all three operating systems pass.

The English and Chinese READMEs were rendered and checked for the centered header, badges, model-provider table, absolute image URLs, workflow tool descriptions and reduced-motion fallback. Codex login commands and the distinction between ChatGPT subscription access and API billing were checked against [official authentication documentation](https://learn.chatgpt.com/docs/auth). The current SVG/PNG illustration was regenerated and visually checked at 1800×1440; the existing robot GIF has 12 frames and its static fallback matches the 1024×512 dimensions. The real npm tarball is inspected before publication; its exact checksum is recorded with the GitHub Release. Roadmaps, research, the local issue report and AGENTS.md remain local and are excluded from the package.

Real provider/subscription access and full desktop/SSH workflows are not claimed by these offline release checks. The prior development records below retain their own dates, environments and validation limits.

# Workflow archive and alias development validation (2026-10-28)

Added session/workspace-scoped `workflow_status` and `workflow_set_alias`, explicit archive eligibility/rejection diagnostics, verified-recording retention after archive write failure, read-back confirmation and a guard that waits for archiving before starting a follow-up goal. Ordinary tasks remain unrecorded; these tools cannot recover an old, lost recording or manufacture a workflow from chat history. In-memory status and retry buffers are cleared on session changes, new recordings/alias runs, disablement or restart; already persisted workflows remain in Settings.

Local Linux / Node 22.23.3 validation: 760 tests, 754 passed and 6 Windows-only skips; skill bundle/check, typecheck, production build and `git diff --check` passed. Regression fixtures cover the four-step upload/extract/check/apply sequence followed by “设置别名为 pm1”, unrecorded and disabled states, archive rejection, failed-write retry, session/workspace/ID isolation, read-only writes, deleted/replaced workflows, concurrent retry deduplication and a follow-up arriving during archive persistence. No model inference or original upload/apply operations were performed. An initial full run under the shell's Node 20.20.2 failed two Pi tests because they require Node >=22.19; the complete suite passed after switching to Node 22.

Both READMEs were rendered with the Markdown parser and checked for the centered header, provider table, workflow tool descriptions, absolute public image paths and reduced-motion fallback. The SVG/PNG illustration now shows an explicitly recorded workflow and a saved `/pm1` alias and was previewed at 1800×1440. The robot animation and static fallback are unchanged. Real Tabby desktop/SSH behavior, macOS/Windows execution, CI and publication are not established by these local fixtures; no commit, tag or release was requested.

# v0.4.1 release validation (2026-10-25)

The release includes custom OpenAI-compatible Chat Completions/Responses connections, explicit no-key authentication, protocol-safe history/context transfer, Kimi/Alibaba Coding Plan presets, continuous API/Claude Code goals and model → reasoning selection. Local HTTP/SSE and CLI/MCP fixtures exercise discovery, native request parameters, streaming, continuous tool rounds, approvals, read-only behavior, cancellation, usage/budgets, repeated-loop protection, history recovery and context handoff. Existing provider fingerprints remain unchanged.

Local checks: `npm run skill:bundle`, `npm run skill:check`, `npm run typecheck`, `npm test` (710 tests: 704 passed, 6 Windows-only skips), `npm run build` and `git diff --check`. The two READMEs are rendered and checked for title, model table, image paths and reduced-motion fallback. The versioned SVG/PNG illustration is previewed and the robot GIF's animation/static dimensions are checked. A real npm tarball is inspected for version, entry point, runtime dependency, complete docs, bilingual READMEs, images and bundled skill; local instructions, research, credentials and node_modules are excluded. Branch and tag Linux/macOS/Windows CI are checked during release; remote publication and artifact integrity are verified after upload.

The first pre-tag Windows CI exposed a Claude batch-launcher default-import interop failure in the CommonJS test harness. The launcher now uses the same named `cross-spawn` export as Codex; the regression test covers Windows batch/native selection and piped arguments on every platform. The v0.4.0 tag then exposed a macOS stdin-close race after the branch checks passed. Claude now ignores EPIPE and pipe errors after close, relying on the process exit status, while preserving other pipe failures. A regression simulates early EPIPE and late errors without signaling a stale process group. The v0.4.0 tag remains unchanged and is not published to npm; v0.4.1 carries the fix.

No paid model request was made. Real third-party gateways, membership access/quota deduction and full Tabby desktop/SSH behavior remain unverified. These limits also apply to the local Claude Code integration included since the previous npm release. The prior development validation records below describe their own scope and dates.

The macOS CLI-discovery cancellation regression retains its ESRCH assertion but allows up to two seconds for kernel PID reaping after termination, avoiding an assumption that process IDs disappear synchronously. A still-running query continues to fail the test.

# Claude Code local-login development validation (2026-10-24)

The new native connection runs the installed official CLI with its own login and an authenticated loopback MCP bridge. Existing Claude API configuration remains separate. The implementation and official references are documented in [Claude Code integration](docs/claude-code.md).

Local Linux validation passed: `npm run skill:bundle`, `npm run skill:check`, `npm run typecheck`, `npm test` (522 tests: 516 passed, 6 Windows-only skips), `npm run build`, and `git diff --check`. The 21 new offline tests exercise real child-process pipes and HTTP MCP for streaming, successful native resume, portable history, crash recovery, read-only restrictions, accepted/rejected approvals, cancellation during approvals, unexpected CLI exit, malformed/truncated output, usage accounting/budgets, queued messages, repeated-tool detection, independent settings, native scheduler execution, and the isolated candidate-model probe. No model inference was performed.

The real Angular settings component was rendered in Chromium at 320, 600, and 1100 pixels in dark and light themes. Connection selection, independent model persistence, default badges, and input layout passed without horizontal overflow or browser errors. Scripts, screenshots, and report: `artifacts/claude-code-20261024/` (local validation artifacts). The real Angular sidebar also passed at 320 and 600 pixels: the native connection is selected, API Thinking controls stay hidden, native status/permission labels render, the selector remains within the viewport, and both status columns keep readable widths without browser errors (`artifacts/claude-code-sidebar-20261024/`). Both READMEs were rendered with the CommonMark parser and their model tables and image fallback markup were checked. Both README documents, the guide, development/architecture notes, bundled skill, and SVG/PNG illustration were updated. The illustration explicitly describes an unreleased development example; the robot GIF and static reduced-motion fallback are preserved.

No Claude Code installation or logged-in subscription is available on this host. Actual subscription inference, Tabby desktop/SSH behavior, and macOS/Windows execution are not established by these tests. No GitHub CI run, release, or npm publication was performed for this development change.

# v0.3.0 release validation (2026-10-24)

Automatic terminal takeover removes the foreground-detection confirmation dialog for ordinary and scheduled tasks. SSH/unknown enumeration proceeds without a confirmation callback or blind Ctrl+C. Detected unrelated processes are interrupted only after the agent marks them unnecessary, with stop/session/ownership checks and verification that the process ended. Needed processes and other owners remain protected.

This release also includes explicit `/remember TASK` recording, workspace-scoped workflow aliases, structured server/path identity and ordered result checkpoints, and same-terminal sudo preflight/refresh. Documentation and SVG/PNG illustrations are synchronized. Model-facing skill sources and the generated knowledge bundle are updated.

Local Linux validation passed: `skill:bundle`, `skill:check`, `typecheck`, all 467 tests (462 passed, 5 platform skips), production build and `git diff --check`. Both READMEs were rendered with CommonMark and the updated illustration was previewed.

Local validation uses simulated terminals/backends, a real PTY fixture and fake sudo; no paid model requests or real sudo credentials are used. The Linux run does not establish real Tabby desktop/SSH compatibility. Existing unknown processes still require verified identity to attach; API tool approvals and sudo authentication are separate from automatic terminal takeover. Sudo refresh requires a compatible POSIX shell/policy, and immediate cleanup may be unavailable in an occupied remote terminal without shell integration. Semantic completion evidence remains model-evaluated.

# Codex 定位与启动验证

## 默认启动与高清介绍动画（0.2.3）

AI Tools 默认在 Tabby 启动后打开，兼容未保存该设置的已有配置，保留明确关闭。等待应用与配置就绪后延迟挂载，沿用目录优先级与单次打开规则。双语 README、指南、开发说明、内置 Skill 和效果图已同步。

本机 Linux / Node v20.20.2：`npm test` 共 458 项，453 通过、0 失败、5 项 Windows 专用测试跳过；`npm run skill:bundle`、`npm run skill:check`、`npm run typecheck`、`npm run build`、`git diff --check` 通过。启动回归覆盖默认配置、缺失配置、明确关闭、就绪顺序、目录、单次打开和销毁。

README 机器人 GIF 与降动态静态 PNG 同步更新为 1024 × 512，保留 12 帧无限循环和原有节奏，显示尺寸仍为 560 × 280。图像检查与最终包验证记录在发布产物校验中。未调用真实模型，未进行本轮 Tabby 桌面启动实测；跨平台执行结果以本次 GitHub Actions 为准。

## 无人值守定时任务、重启加载与配置页删除（2026-10-22）

定时会话统一使用不询问策略，保留保存的沙箱范围，不修改全局或普通对话设置。终端交互按任务目标和最新输出自主判断；后端 `requestUserInput` 使用本次实际模型的独立只读会话查找并选择具体答案，持久化依据后回传主会话。拒绝额外权限审批，无法查询或回答时留档暂停。自动决策用量计入预算，停止、退出、连接中断及查询卡住都能取消决策并关闭专用后端。插件移除 Vault 依赖和读写入口，密钥仅从插件配置或环境变量读取；旧 Vault 来源明确要求重新配置，不访问或弹出解锁界面。

设置 → AI Tools → 定时任务显示所有目录的计划，支持暂停/恢复、停止和页面内确认删除。删除任务及执行记录使用与触发相同的文件锁，运行中或被其他窗口领取的任务不能删除。重建调度服务的回归测试验证：配置已完成加载也能自动启动、关闭期间错过多次触发只运行一次、保留暂停计划、删除后不再加载、未完成运行记为中断并暂停而非重放。

Linux / Node v20.20.2：`npm test` 共 432 项，427 通过、0 失败、5 项 Windows 专用测试跳过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。四种 API 的本地 HTTP/SSE 回归覆盖无人值守操作继续执行且不发布用户审批；自动回答使用模拟模型分别依据实际查询结果选择不同分支，并验证只读、日志、累计用量和取消。

真实 Angular 配置模板在 Chromium 的 220、320、420、600、1100 像素宽度下验证任务列表、暂停、运行中禁止删除、删除确认、停止后可删除、页面切换及无 Vault 入口，没有横向溢出、按钮越界或页面运行错误。脚本、截图与报告位于 `artifacts/unattended-settings-20261022/`。浏览器数据为模拟数据；未调用真实供应商，也未进行真实 Tabby 桌面端到端验证，不证明真实模型每次都能选出正确答案。

## 任务独立选模、预检与默认回退（2026-10-22）

对话可为单个任务选择已配置的连接、模型与推理强度，包括 Codex `gpt-6-sol` / `high`；调整仅影响后续任务运行，保留当前对话、全局默认及原有权限。先发送独立的工具调用预检，通过后保存；候选失败再测试插件默认模型，默认通过才回退，均失败则不变更原任务。运行前重新测试首选，临时回退保留首选供下次重试；取消测试不触发回退，已开始的任务操作不跨模型自动重放。执行记录包含实际模型、推理强度、测试结果、回退原因及已上报的测试用量。

Linux / Node v20.20.2 验证：`npm test` 共 368 项，363 通过、0 失败、5 项 Windows 专用测试跳过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。覆盖配置隔离、未来运行快照、四种 API 协议的限流和缺少工具调用、默认同时失败、停止预检、首选恢复重试、测试结果不可伪造、凭据脱敏及 Codex 精确模型/effort 传参、超时和独立会话清理。与构建同时运行的一轮检查触发了原有 process-lifecycle 子进程回收时序断言；该文件独立复查及后续全量回归通过，未修改进程回收代码。

API 生成使用本地 HTTP/SSE，Codex 生成使用模拟 app-server。真实 `/usr/bin/codex` 另验证预检实际代码的 ephemeral 只读临时会话、关闭 shell/apps/web search 的配置、校验工具注册和模型参数；在本地拦截 `turn/start`，没有发送真实推理请求。此检查发现并修复预检 namespace 缺少必填 description；测试补充了相应约束。已有 `smoke:context` 验证工具版本 5 的注册及会话创建/恢复，不调用模型。没有验证账号实际可调用 `gpt-6-sol`，生产预检才会验证实时可用性并产生模型用量。

真实 Angular 模板配合模拟回退记录，在 Chromium 的 220、320、420、600 像素宽度验证实际模型与回退状态、审批、暂停、延迟加载记录及关闭，未见横向溢出、按钮越界或页面错误。报告、脚本及截图位于 `artifacts/task-model-fallback-20261022/`。未进行真实供应商定时流程或 Tabby 桌面端到端实测。

## 对话定时 AI 流程（2026-10-22）

新增单次、固定间隔和带时区的每日任务；由插件生命周期启动调度，复用 Codex / API 工具循环，按每轮结果继续判断与执行。每次独立会话、显式验证结论、持久化操作与结果、审批等待、暂停/恢复、立即运行、停止与记录查看一并接入。

Linux / Node v20.20.2 验证：`npm test` 共 315 项，310 通过、0 失败、5 项 Windows 专用测试跳过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。新增测试覆盖时区与夏令时、多窗口原子领取、错过触发合并、租约失效不重放、后台启动、权限快照、输出分支、多回合继续、人工输入、审批拒绝、用户停止、token 预算、日志失败与脱敏，以及创建已持久化但界面刷新失败时不误报创建失败。

四种 API 使用本地 HTTP/SSE 模拟响应完整执行“检查异常 → 执行修复 → 再次验证 → 留档”。真实 `/usr/bin/codex` 的 `npm run smoke:context -- /usr/bin/codex` 验证新增工具注册、会话创建/恢复和上下文保留，不发送模型请求或执行工具。

真实 Angular 模板在 Chromium 的 220、320、420、600 像素宽度下验证打开面板、审批、暂停、展开/收起记录及关闭；无横向溢出、按钮越界或页面运行错误。脚本、报告与截图位于 `artifacts/scheduled-tasks-20261022/`，使用模拟任务和运行记录。未进行真实供应商定时运行或 Tabby 桌面端到端实测。

## 根据 Agent 最新输出动态响应（2026-10-22）

明确控制策略：用户给目标；外层模型每次读取被控 Agent 最新输出及选择状态，决定本次按键、文字回答或等待，操作后重新观察。创建定时任务时保存目标与判断要求，不根据示例生成固定按键顺序。Codex 和 API 共用的控制说明及定时运行提示均已更新。

新增四种 API × 三种输出场景的反馈测试。同一用户目标分别收到 Shift+Left 后 Enter、Down 后 Tab、直接询问分支三种不同提示；模拟模型从真实协议请求中的最新工具结果选取响应，等待状态不发送输入，最后验证结论及留档。测试使用本地 SSE 模拟模型，验证运行时反馈传递和分支衔接，不证明真实模型的推理判断能力。

最终全量测试共 338 项，333 通过、0 失败、5 项 Windows 专用测试跳过；类型检查、生产构建和差异格式检查通过。未调用真实供应商，未新增真实 Codex 交互实测。

## 交互式 Agent 控制补充（2026-10-22）

新增 `attach_process` 和 `send_keys`：不重启已运行 Agent，先核对进程再取得输入控制，支持 Shift+Left、方向键、回车、Tab、Shift+Tab、Escape 与 Ctrl+字母等终端按键。接管后的按键和文本输入会再次检查进程、会话、取消状态与所有权。`read_tab` 提供光标及高亮片段；控制提示要求逐步读屏、判断、操作、验证。原有审批和只读限制覆盖新工具，工具版本升至 4，让旧 Codex 会话保留上下文并升级工具。

模拟 Agent 界面配合真实 Tabby 工具路由及定时执行器验证“接管 → 读取提示 → Shift+Left → 检查选择 → 回车 → 读取问题 → 输入回答 → 验证完成 → 留档”。四种 API 的本地 SSE 测试验证接管、按键参数及逐次审批；额外覆盖错误进程、未知进程、Agent 退出、其他任务占用、只读和停止时不误发输入。

最终 `npm test` 共 326 项，321 通过、0 失败、5 项 Windows 专用测试跳过；类型检查、生产构建、差异格式检查通过。真实 Codex 的 `smoke:context` 验证新增工具注册和会话恢复，不发送模型请求。较早的并行验证曾触发原有进程回收测试读取 `/proc` 的时序竞态，该文件的独立回归及最终全量回归通过，未修改进程回收代码。

尚未在真实 Codex 或其他 Agent 的交互界面发送按键；实际快捷键、界面兼容性及远程进程检测仍以实测为准。

## Tabby AI Tools 0.1.0 发布检查（2026-10-18）

插件更名为 Tabby AI Tools，npm 包名为 `tabby-ai-tools`。同步更新设置页、工具栏、错误提示、文档和界面示意；保留内部 `codexAgent` 配置键与 `tabby_codex_agent` 会话来源标识，以兼容已保存的配置和会话。

Linux / Node v20.20.2：类型检查、生产构建通过；测试共 267 项，262 通过、0 失败、5 项 Windows 专用测试跳过。发布包只包含入口、文档、包信息和许可证，共 11 个文件；在临时目录中以生产依赖安装 `.tgz` 成功，并通过使用 Tabby/Angular 宿主 API 替身的构建入口加载检查。上述检查不代表 Tabby 桌面 UI 或 macOS/Windows 实测。

## 本地任务流程与操作偏好（2026-10-18）

新增 `task-memory.ts` / `task-memory.service.ts`，在插件共用的发送与工具返回入口记录已提交命令、操作意图和检查点；任务回合和 Goal 均完成，并在最后命令后读取终端才归档。恢复中的未录制任务、stdin、含已识别密钥的命令、过长或不完整记录不会自动拼成可复用流程。匹配在本地按工作目录进行，每次只附上一份流程与最多八条适用偏好；区分常见操作意图和否定操作，不执行历史命令、不增加模型调用。提供 `/workflows`、`/remember`、单次跳过与全局开关，设置支持编辑、停用、删除和偏好作用域。手动编辑的步骤不会被后续归档覆盖。库文件采用写锁和原子替换，损坏库不会覆盖，也不会阻止普通任务发送。

Linux / Node v20.20.2：`npm test` 共 267 项，262 通过、0 失败、5 项 Windows 专用测试跳过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。新增测试覆盖重启持久化、同目录检索、操作同义词与相反/否定意图、归档条件、步骤去重、敏感内容与交互输入过滤、偏好 CRUD 和作用域、手动步骤保留、并发窗口写入、损坏库不覆盖、旧任务回调隔离，以及 Codex/API 面板从完成归档到下一请求注入的完整链路。测试不调用真实模型、不操作真实终端。

使用真实 Angular 组件和模板、Tabby 基础样式及内存存储夹具，在 Chromium 中验证流程列表、编辑保存、停用、添加偏好、偏好作用域编辑、全局开关与 375px 内容区域适配。脚本和截图在 `artifacts/settings-review/`。尚未进行 Tabby 桌面端实测或真实任务 token/耗时对比；词项匹配不等于完整语义检索，已完成任务记录也不提供逐命令退出码证明。

## API 重复工具循环检测（2026-10-18）

新增 `api-loop-guard.ts`，独立于固定轮数上限检测最近 96 次调用中的重复序列：操作与结果连续重复三次、周期最多 32 步时停止后续操作。规范化 JSON 和非操作参数，比较终端新增输出，排除仅有发送回执及活跃/未知进程的静止画面。触发后补齐同批未执行工具的错误结果，Goal 标为 blocked，保留一次无工具总结请求。记录随会话保存，恢复后可在发送前阻止同一循环的下一条命令；新 Goal 清空记录。

本机 Linux / Node v20.20.2：`npm test` 共 244 项，239 通过、0 失败、5 项 Windows 专用测试跳过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。新增测试覆盖四种供应商的 A/B/C 循环拦截、20 步较长周期、滚屏累积、正常等待与进展不误判、同批调用停止及结果配对、持久化恢复和命令发送前拦截、新目标重置。测试使用本地 HTTP/SSE 夹具，未调用真实供应商 API，未进行 Tabby 桌面实测。检测不推断语义等价，命令写法变化、输出噪声或超出观察窗口的循环仍可能漏检。

## API 工具循环上限与终端等待修复（2026-10-18）

四种 API 共用的运行时支持将工具轮数上限设为 0（新连接默认），已有显式数值保留。有限模式只统计含工具调用的请求，最后额外允许读取结果、更新一次本地 Goal 并输出回复，收尾阶段禁止继续操作终端；未完成目标仍显示未完成。系统提示明确命令提交、复用标签 ID 和等待输出，`read_tab` 支持可取消的延时读取，受控终端默认等待 1 秒。

本机 Linux / Node v20.20.2 验证：`npm test` 共 234 项，229 通过、0 失败、5 项 Windows 专用测试跳过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。新增回归覆盖四种供应商超过原默认 20 轮后继续、最后一轮目标完成及最后终端结果后的目标更新、收尾工具限制、未完成目标保留、排队文本不消耗工具轮数、0 值规范化、无限轮数模式的 token 预算与取消，以及延时读取取消和标签关闭。API 请求使用本地 HTTP/SSE 夹具，未调用真实供应商 API，未进行 Tabby 桌面实测。

## Thinking 紧凑布局与自动获取模型列表（2026-10-17）

Thinking 开关与等级移到模型摘要同一行，宽度不足时换行；模型名称截断后可悬停查看完整信息。设置页聚焦模型输入框或点击获取按钮，侧栏打开模型选择器时，从当前连接的 `/models` 自动读取列表；支持刷新、分页去重与手动输入。修改端点或密钥来源后使旧列表失效，关闭连接或设置页时取消请求。

本机验证：`npm test` 共 212 项，207 通过、0 失败、5 项 Windows 专用测试跳过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。新增本地 HTTP 夹具覆盖四种供应商鉴权、分页、无模型配置时获取、错误脱敏、重定向拒绝、取消、旧连接结果隔离，以及选择远端模型后保留对话与 Goal 并继续请求。

使用真实组件及模板的 Chromium 浏览器验证：320、400、600 像素下模型与 Thinking 控件同一行，220 像素下自动换行，各宽度无横向溢出；Thinking 开关与等级保存、自动读取、刷新、选择及失败后手动输入均通过。设置页验证模型建议、聚焦获取、手动刷新和修改端点后失效。记录、脚本与截图位于 `artifacts/thinking-models-20261017/`。浏览器使用模型列表夹具，真实 HTTP 协议由单元测试覆盖；未调用真实供应商 API，未进行 Tabby 桌面实测。

## 连接测试、DeepSeek 流式与 Codex 上下文互通（2026-10-17）

- “检查配置”改为实际发送简短模型请求的“测试连接”；四种协议使用与运行时相同的配置规范化和流式适配器。进度与成功/错误结果显示在对应卡片，支持取消、60 秒超时及销毁后停止刷新。
- DeepSeek 侧栏新增 Thinking 开关与 low/high/max，下一回合生效；关闭时不发送可能重新启用思考的 effort。接收思考时显示字符进度，Node 回调内显式刷新正文增量。延迟 SSE 夹具确认首段已经显示时服务端尚未结束请求；非 SSE 响应明确报告兼容错误。
- API/Codex 双向迁移保留对话、工具结果、转发输出和目标；Codex 原生分页历史与继承历史共同导出，导入历史用于模型上下文并单独持久化供 UI 和重启恢复使用。准备和恢复失败均回到原连接，恢复两类会话索引。
- 真实 app-server 验证发现 active Goal 会自动启动回合。迁移与新用户目标改为先持久化为 paused，在用户显式回合被接受后才激活；UI 显示待继续的逻辑目标。目标激活失败不会把已接受的回合误报为发送失败。

本机验证：`npm test` 共 192 项，187 通过、0 失败、5 项 Windows 专用测试跳过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。`npm run smoke:context -- /usr/bin/codex` 通过，使用真实本机 Codex 验证导入、恢复、显示历史、再导出与目标连续性，并断言迁移未启动任何回合；测试线程退出时归档。API 协议与侧栏回归使用本地 HTTP/SSE 夹具，尚未使用真实 DeepSeek 等服务商 API 或 Tabby 桌面 UI 实测。

## API Key 直接输入与上下文迁移（2026-10-17）

API 连接新增“直接输入”密钥来源，新连接默认使用此方式，无需启用 Vault；密钥保存在本地插件配置，旧配置继续使用原有环境变量或 Vault 来源。切换 API 连接、供应商、端点或模型时，迁移对话正文、转发的终端输出、工具记录、Goal 及累计用量；原生推理块不跨模型传递，历史工具只作为文本参考。同配置重连保留原生消息，新会话仍从空白开始。迁移或恢复失败时恢复原连接、对话和历史索引。

本机验证：`npm test` 共 179 项，174 通过、0 失败、5 项 Windows 专用测试跳过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。新增覆盖四种 API 供应商之间的 16 种迁移组合、迁移后继续请求与重启恢复、模型及端点变更、同配置重连保留原生推理、直接输入密钥的请求鉴权及其不进入会话文件、旧密钥来源兼容、侧栏迁移入口与两阶段失败恢复。协议测试使用本地 HTTP/SSE 夹具，没有发送真实供应商请求；Tabby 桌面 UI 尚未实测。

## 多模型 Agent 设计、评审与实施（2026-10-17）

方案与实施前评审见 [多模型 Agent 设计](docs/multi-provider-agent.md)。保留 Codex 引擎，新增绑定单个面板的 API Backend、Node SSE 传输、OpenAI Responses / DeepSeek 与 GLM Chat Completions / Claude Messages 协议、本地会话和 Goal 存储、Vault 与环境变量密钥入口。

实现后的复查修正了：停止后终端检测完成时误发命令的窗口、切换连接后旧工具结果误回传到新 Backend 的可能性、Vault 等待阻塞停止、结束阶段的追加输入、Claude 缓存输入统计，以及缺少用量时误报零占用。此前 context 状态卡的 Angular 刷新修复继续保留。

在本机 Linux、Node v20.20.2 执行：

- `npm test`：158 项，153 通过、0 失败、5 项 Windows 专用测试跳过。
- `npm run typecheck`：通过。
- `npm run build`：通过，生成 `dist/index.js`。
- `git diff --check`：通过。

新测试使用本地 HTTP/SSE 夹具验证四家协议的连续两轮工具调用、原始推理内容回传、正文流式显示、审批接受/拒绝、只读限制、停止请求、排队输入、循环和 token 预算、跨连接历史隔离、重启恢复、损坏文件保护、密钥存储边界及错误流。所有请求均发往测试回环地址，未使用真实 API Key，未发送付费模型请求。

尚未完成真实供应商连通性、Tabby 桌面 UI、macOS/Windows 新 API 路径的实测。API 模式没有 Codex 的 OS 沙箱，不自动压缩上下文；操作终端使用终端账户权限，停止 HTTP 请求不等于已经终止终端命令。用量为服务商已上报 token 的统计，预算为请求边界的软上限。

## Review 修复验证（2026-10-16）

本轮修复四项 review 问题，以下结果在 Linux、Node 20.20.2、Codex CLI 0.162.1 上执行：

- 默认命令发现补充 `CODEX_INSTALL_DIR`，Windows 补充官方独立安装 `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe`，保留 PATH、显式设置及自定义命令的优先级约定。
- 已选中 Codex 的 JavaScript 启动器缺少 Node 时，恢复 Shell / NVM 的 Node 环境；不替换选中的启动器，无法恢复时给出运行环境错误。
- 默认模式即使在 PATH 找到 Codex，也读取 Shell 的指定 Codex 状态目录、代理、证书及认证变量；父环境已有值优先。独立管道、超时、输出上限继续生效，不导入 NODE_OPTIONS，不在诊断中回显环境值。
- POSIX 使用独立进程组，SIGTERM 超时后升级 SIGKILL，并等待旧服务退出后再启动新服务；覆盖忽略终止信号、存活子进程、父进程退出但子进程持有管道，以及回收失败阻止重启。Windows 改用绝对路径 taskkill，新增空 PATH 下常驻 Node 子进程的真实 Windows 回收测试。
- CI 矩阵新增 macOS，保留 Ubuntu 和 Windows。

验证结果：`npm test` 共 129 项，124 通过、0 失败、5 项 Windows 专用测试跳过；`npm run typecheck`、`npm run build` 和 `git diff --check` 通过。`node scripts/smoke-codex.cjs --without-path` 通过，实际 CLI 为 `/usr/bin/codex`，完成 initialize/initialized；未发送模型请求。macOS/Windows 的本轮真实执行结果尚未取得，规则模拟与 CI 配置不视为实测通过。

## 历史 Windows 验证记录

日期：2026-10-15。源码直接修复；未提交 Git，未修改本机 Codex/Tabby 安装配置，保留工作区原有未跟踪文件及 artifacts。

## 本次改动文件

- `src/codex-executable.ts`：显式路径验证；空值/默认 codex 自动定位；命令名 PATH/PATHEXT 兼容；Windows LOCALAPPDATA 哈希目录筛选；按 codex.exe mtime 排序；具体查找错误和设置入口；环境清理。
- `src/codex-client.ts`：使用定位后的绝对路径；原生程序直接 spawn，参数数组、shell:false；Windows cmd/bat 使用 cross-spawn 转义；子进程去除继承 originator override；保留插件 clientInfo 和三路管道。
- `src/codex-runtime.service.ts`、`src/settings.pug`：更新启动失败入口及设置提示。
- `test/executable.test.js`、`test/windows-launch.test.js`、`test/client.test.js`：补充定位、哈希目录升级、无效显式配置、环境与身份、Windows 原生 exe/cmd/bat 的初始化和流式管道测试。
- `scripts/smoke-codex.cjs`、`scripts/validate-windows.ps1`：使用真实插件传输的跨平台烟测与 Windows 一键验证。
- `package.json`：增加 smoke:codex 命令；测试入口使用 node scripts/run-tests.cjs。
- `scripts/run-tests.cjs`：显式枚举项目 test/*.test.js，用参数数组执行 node --test，不扫描 node_modules。
- `README.md`、`VALIDATION.md`：定位规则、失败处理和复现步骤。
- `dist/index.js`：npm run build 生成的生产构建。

## 已执行结果（本机 Linux，Node 20.20.2，Codex CLI 0.162.1）

- `npm test`：92 项，88 通过，0 失败，4 项 Windows 专用测试跳过。
- `npm run typecheck`：通过。
- `npm run build`：通过（webpack 5.111.1）。
- `node --check scripts/smoke-codex.cjs`：通过。
- `node scripts/smoke-codex.cjs --stream`：真实 `/usr/bin/codex` 初始化成功；在临时目录启动 ephemeral/read-only 线程，收到 6 条 `item/agentMessage/delta`、成功的 `turn/completed` 和测试标记。烟测传入两种大小写的父 originator override，插件在子环境中删除，线程元数据的 originator 如存在须为 tabby_codex_agent。

Linux 上的 Windows 定位测试使用临时文件系统与注入的 Windows 规则，不代表 Windows 实测。Windows 原生测试在 Linux 明确 SKIP。文件 mtime 用于选择文件新旧，不保证软件版本；时间相同按完整路径稳定排序。

## 用户提供的 Windows 实测证据（Node v24.13.0）

以下结果由用户在本机 Windows 执行后反馈，并非本次 Linux 会话代跑：

- `node scripts/smoke-codex.cjs --without-path --stream`：通过。真实 Codex 自动发现 `9614f1d9b40d9c4f/codex.exe`，初始化成功，收到 6 条 delta、completed 和测试 marker。
- 显式枚举全部测试：92 项，89 通过、2 失败、1 项 POSIX 跳过。cmd/bat 两项 Windows 管道测试通过。
- exe 与 auto discovery 两项旧夹具失败：NODE_OPTIONS 的 --require 引号内含 Windows 反斜杠，解析时被当成转义，导致 Cannot find module。两处路径现已使用 split(path.sep).join('/') 转为正斜杠，待 Windows 重跑，尚未记录为修复后通过。
- 旧 npm test 的 node --test test 在 Node 24 报 Cannot find module .../test。现改用 scripts/run-tests.cjs 显式枚举文件后执行 node --test，待 Windows Node 24 重跑。
- 本次修正后 Linux Node 20.20.2 的 npm test：92 项，88 通过、0 失败、4 项 Windows 专用测试跳过。

## Windows 执行

解压到任意目录（可含空格），安装 Node.js 20+，确保本机 Codex 已登录。PowerShell：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\validate-windows.ps1
powershell -ExecutionPolicy Bypass -File .\scripts\validate-windows.ps1 -WithoutPath -Stream
powershell -ExecutionPolicy Bypass -File .\scripts\validate-windows.ps1 -Executable 'C:\Path With Spaces\codex.exe' -Stream
powershell -ExecutionPolicy Bypass -File .\scripts\validate-windows.ps1 -Executable 'C:\Path With Spaces\codex.cmd' -Stream
powershell -ExecutionPolicy Bypass -File .\scripts\validate-windows.ps1 -Executable 'C:\Path With Spaces\codex.bat' -Stream
```

请替换后三条中的路径为真实存在的文件。脚本执行 npm ci、npm test、npm run typecheck、npm run build，然后真实初始化。`-WithoutPath` 仅清空烟测进程及其子进程 PATH，保留 LOCALAPPDATA，验证桌面安装的自动定位。`-Stream` 会发送一次真实模型请求并可能消耗额度；可加 `-Model` 指定可用模型。无 -Stream 会明确显示流式验证 SKIP。

如只需重复烟测：

```powershell
node scripts/smoke-codex.cjs --without-path --stream
node scripts/smoke-codex.cjs --executable 'C:\Path With Spaces\codex.cmd' --stream
```

## 尚未验证

- 修正后的 exe / auto discovery 夹具及 npm test 入口在 Windows Node v24.13.0 的重跑。真实 Codex 自动发现、模型流式响应及 cmd/bat 测试已有用户实测通过反馈。
- Windows PowerShell 验证脚本的实际执行。
- 从 Windows 桌面启动的 Tabby UI、CLI 更新后插件重连。

## 包内容与下载服务

压缩包按文件白名单制作：源码、测试、脚本、构建输出、项目构建清单、README/本报告、许可证和 CI 定义；不含 node_modules、.git、artifacts、旧 tgz、用户配置、.codex、.aws、.env、.npmrc 或凭据。src/config.ts 为插件公开默认设置定义，不是用户凭据配置。

HTTP 服务工作目录只含 tabby-codex-windows-validation.tar.gz，日志和 PID 放在目录外。


## 显式流程别名、服务器身份与步骤验收（2026-10-24）

流程由 `/remember TASK` 显式录制，完成后配置别名，`/task1` 调用。步骤保存服务器连接／持久 ID、已确认 IP、账户、端口、绝对操作路径、串行依赖、验收条件与证据。增加 `workflow_checkpoint` 与 `verificationFor`，对同终端的新观察、未完成前置步骤、并行发送、身份／目录不符和弱化验收条件进行门禁；业务结果语义仍由模型判断。旧格式可读，缺失结构建议重新录制。

验证使用真实流程存储与模拟后端／终端：覆盖两台服务器相同命令不合并、跨服务器阻断、旧读／错误终端／运行中结果不能确认、检查命令不推进步骤、目标及路径不符、显式身份探测和绑定。sudo 用假命令测试，不使用真实凭据；未进行真实 Tabby 桌面、SSH、多供应商模型端到端或耗时／token 对比测试。


## macOS ChatGPT.app 路径修复（0.3.1）

默认发现补充 `~/Applications/ChatGPT.app/Contents/Resources/codex` 和 `/Applications/ChatGPT.app/Contents/Resources/codex`，保留 PATH、Shell、NVM 及常见安装目录优先级。回归验证用户应用目录、替代系统应用目录、带空格显式路径、无执行权限拒绝、自定义命令不降级，以及 Linux 不扫描 macOS 用户应用目录。

本地 Linux：469 项测试，464 通过、5 项平台跳过；类型检查、skill 一致性和生产构建通过。真实 ChatGPT.app 安装布局及 Tabby macOS 桌面端到端未在本机验证；不调用收费模型烟测。跨平台分支与标签 CI 结果由 GitHub Actions 单独核验。


## 完整 Codex 安装来源发现（0.3.2）

按跨平台路径表补齐 standalone 内部 current/bin 与旧 current 入口、动态 Homebrew/npm prefix、macOS 新 codex-cli/bin 与 Codex.app 兼容入口，以及 VS Code/Insiders/远程扩展兜底。候选逐个验证，IDE 按 OS/架构筛选并按扩展版本降序；显式路径、自定义命令和已选 CLI 不被替换。包管理器查询独立限时、限输出，失败后继续其他来源，取消会回收进程树；查询输出不写入诊断。

新增路径矩阵测试、prefix 故障/超时/取消测试，以及 Windows 真实 npm.cmd 查询和 codex.cmd JSONL 连接夹具。源路径固定为临时目录；不访问真实模型，不将本机发现规则模拟报告为 macOS/Windows 桌面端到端验证。完整结果见发布说明和本次 GitHub Actions 分支/标签运行记录。

本地 Linux 结果：501 项测试，495 通过、6 项平台跳过；skill bundle/check、TypeScript、生产构建及 git diff --check 通过。Windows 专用 npm.cmd 连接测试仅在真实 Windows CI 上执行，本机明确跳过。


## 2026-10-26 — optional Pi runtime (unreleased)

Development/CI Node is pinned to 22.19.0; the Angular plugin retains TypeScript 4.9 and the separate Pi ESM build uses pinned TypeScript 5.9.3. `npm ci --ignore-scripts`, skill bundle/check, both type checks, production webpack + Pi build, and `git diff --check` passed locally. The initial implementation suite reported 743 tests: 737 pass and 6 platform-specific skips. No real model calls were used.

Actual Pi SDK 1.4.0 HTTP fixtures cover Chat Completions, Responses and Anthropic streaming; registered host tools only; serial execution; policy denial in durable history; 429 after a completed tool without replay; cancellation during backoff; quota exhaustion; native Goal continuation without an outer API replay; restart and model handoff; repeated compaction with raw entry retention; summary usage and budget exhaustion; API projection boundaries and summary source hashes; duplicate-action result reuse and unknown-result refusal; process death during a host tool wait; and accepted-input reconciliation after host persistence failure; missing authoritative history failing closed; and repeated text with fresh tool observations remaining valid progress. UI regression checks cover structured retry delays, late cancellation events, and the separate /compact maintenance turn. Readiness probes use the actual external Pi path with a harmless nonce tool.

An additional official Linux Tabby desktop fixture was executed using downloaded Tabby 1.0.238 (release tarball SHA-256 `36436de2c2f8651ebed4a222e759583d6fedf3f62904b13d7c9599a084859309`). Under Xvfb, the actual host reported Electron 43.7.0 / Node 24.21.0. An isolated configuration loaded the plugin and rendered Pi runtime settings. The sidebar used external Node 22.19.0, received three local-provider streaming responses, called the actual Tabby list_tabs host bridge, received the Welcome tab metadata, updated its Goal with evidence and displayed `PI_DESKTOP_FIXTURE_OK`. The bridge inspected the isolated desktop's actual tabs; it did not execute a terminal command or contact a real model.

The implementation branch configures the full check matrix on Ubuntu, macOS and Windows with Node 22.19.0; consult its GitHub checks for authoritative remote results. Real provider credentials, subscription access, SSH/PTY mutation and real-model summary quality remain unverified. Pi stays optional and does not replace Codex, Claude Code or the API backend. The overview SVG/PNG is a development illustration, not the desktop fixture screenshot; the existing 12-frame robot GIF and static fallback are preserved. Research/evidence and local AGENTS.md remain excluded from Git and npm packaging. No version/tag/npm/GitHub release was requested or performed.


## 2026-10-27 — Pi review fixes (unreleased)

Seven new regressions reproduced the three review findings before the fix. They exercise real SDK `steer → interrupt → /compact → restart → continue` sequences with both actual and no-op compaction; truncated streaming responses with and without an active Goal; and request construction at Kimi Coding mainland, international and proxy URLs by intercepting the SDK fetch boundary without network access. Assertions cover queued corrections and unknown-outcome recovery reaching the next model request exactly once, unchanged compaction acknowledgement cursors, retained partial text/token usage with a failed turn, no silent truncation continuation, and explicit system/max_tokens compatibility with thinking enabled.

The fixes change context acknowledgement, error classification and provider wire configuration; the existing settings and interface illustration remain accurate. No real model requests or quota-consuming smoke tests were used. Skill bundle/check, both type checks, production build and diff checks passed locally. The updated full suite reports 750 tests: 744 pass and 6 platform-specific skips on Linux. Current-head cross-platform results are recorded in the implementation PR checks.

## 0.7.1 Windows Codex discovery release validation

The isolated release includes only the Windows CLI selection/path recovery fix and its documentation/tests. On Linux with Node 22.19.0: skill bundle/check, typecheck, all 812 tests (806 passed, 6 platform-specific skips), production build and diff checks passed. Tests compare actual fixture CLI versions across old PATH/new desktop installs, deliberately reversed file times, numeric and prerelease versions, invalid/oversized/timed-out output, synchronous Windows process-launch rejection and cancellation. README Markdown was rendered to HTML and checked; the synchronized overview PNG was previewed. Robot GIF and reduced-motion static fallback remain unchanged.

Version probes run only --version and make no model requests. Account model entitlements and an interactive Windows desktop remain outside local validation. The release requires Linux/macOS/Windows branch and tag CI, package installation without node on PATH with lifecycle scripts enabled, and registry artifact-integrity verification. GitHub Actions results are recorded on the tag and release rather than represented as local desktop evidence.

### Windows desktop Codex upgrade paths (local)

Stable `OpenAI/Codex/bin` directory selection and recovery of removed version-specific entrypoints are covered by `test/executable.test.js`. Focused discovery/launch/installations run: 41 passed, 5 actual Windows cases skipped on Linux. Typecheck, skill bundle/check, production build and diff whitespace check passed. Full suite under Node 20.20.2: 779 passed, 39 skipped, 2 Pi compaction tests failed because Pi requires Node >=22.19.0. This run does not establish actual Windows desktop behavior. Overview SVG/PNG were synchronized and the PNG preview inspected.

### Windows default newest CLI selection (local)

Default Windows startup now gathers all PATH matches plus desktop, standalone, user .local/bin and known/npm global-prefix candidates, then compares actual `--version` results with semantic version ordering. Explicit file/custom-command settings remain pinned; a desktop bin directory compares only its children. The full suite ran 825 cases: 784 passed, 39 skipped, and the same 2 Pi compaction tests failed under Node 20.20.2 because Pi requires >=22.19.0. After adding discovery-boundary cancellation coverage, all 6 version-selection tests passed separately. Typecheck, skill bundle/check and production build passed. Windows-native launch cases remain unverified on this Linux host. SVG/PNG were synchronized and previewed. No model inference was invoked.
# 0.8.0 SSH attachment and configuration release validation

Linux with Node 22.19.0: the final suite ran 855 tests, with 849 passed, zero failures and six platform-specific skips. Skill bundle/check, the SDK 1.4.0 offline catalog check and TypeScript checks passed. Tests cover owner-scoped immutable/persistent attachment caches, one-operation streaming and idempotency, checksums and changing sources, cancellation, ambiguous publication, progress ownership, raw-output privacy, scoped native event-buffer retention and attachment/workflow boundaries. Actual local POSIX exec binary/base64 and Linux PTY upload/download round trips preserve every byte without model chunk calls. These subprocess fixtures are distinct from authenticated SSH evidence.

Actual Linux Tabby 1.0.238 (Electron 43.7.0, host Node 24.21.0) loaded the built plugin under an isolated Xvfb profile. A temporary loopback OpenSSH server with a new test key authenticated the real Tabby SSH client. SFTP upload/download and a forced independent-exec fallback completed and matched the image SHA-256. A separate server with no SFTP subsystem exercised the host's native capability-timeout response and independent exec upload/download. Native tab progress was observed at 27.1995% (53.84375px in the test tab), and attachment UI checks at 220, 320, 420 and 600px had no horizontal overflow or page errors. Images were added through the actual file input and native Linux clipboard Ctrl+V; ordinary text paste also remained functional. These checks do not establish other OS clipboard behavior. No paid model requests were made.

The host's russh 0.1.38 directory chmod replays directory size metadata, which OpenSSH rejects. Private upload directory preparation therefore uses the same SSH connection's independent exec when available; file bytes still use SFTP. Attachment-owned channel buffers are retained until the random result frame is drained, avoiding native close/data callback ordering loss; unrelated channels keep normal cleanup. Model-facing results contain metadata/receipts, not base64, and ambiguous results are never automatically replayed.

The bilingual READMEs were rendered with GitHub's Markdown API and previewed in Chromium. The 1800×1900 overview SVG/PNG were synchronized and visually inspected, with example attachment/native-progress data and an explicit illustration label. Robot GIF and reduced-motion PNG remain unchanged. Final tarball installation without system Node, checksum/inventory checks, Linux/macOS/Windows branch/tag CI and Registry readback are recorded separately in the GitHub Release.

Validation boundaries: actual desktop and SSH evidence above is Linux loopback, not every server/network, Windows/macOS desktop, remote Windows filesystem or real-model image analysis. Existing CLI login/session and provider-account limits continue to apply. This release offers verified remote paths, not automatic Codex image attachment or sidebar model visual input. Unattended transfers are not reusable workflow steps; transfer files before a recording/alias. General incremental read-screen improvements remain deferred.

## Clipboard image preview and scripted regression checks

Clipboard image thumbnails now open a native modal preview. Tests cover preserving plain-text paste, file staging, available-image checks, closing and releasing previews on removal/conversation changes, delayed cache reads, and image staging that completes after switching conversations or destroying the panel. `npm run test:attachments` runs these checks and the existing transfer fixtures directly (19 passed on Linux / Node 20.20.2); `npm test` includes them automatically. The two API compaction regressions now use an API fixture rather than unnecessarily connecting Pi. Actual Pi runtime tests retain their version condition, with an explicit skip reason below Node 22.19; scripts neither download nor switch Node.

The final full suite on the default Node 20.20.2 ran 865 tests: 826 passed, zero failed and 39 runtime/platform skips. Typecheck, skill consistency and production build passed. A Chromium fixture using the source preview methods, rendered Pug and CSS checked 375px/1280px widths, native modal focus behavior and focus restoration, Escape, backdrop and close-button dismissal. The synchronized overview SVG/PNG was previewed. These checks do not establish actual Tabby desktop clipboard or cross-platform desktop behavior; no paid model calls were made.


## Unreleased terminal streams and task logs — 2026-11-04

The design was reviewed against current output subscriptions and tool dispatch before implementation. Public cursors now bind the host session scope and terminal stream; internal positions retain UTF-16 compatibility and page boundaries preserve Unicode pairs. Completion revisions prevent a previous shell prompt from satisfying a later completion wait. Session changes reset both the stream buffer and the panel summary cursor. Stateful filtering spans terminal control chunks; attachment suppression runs before the shared stream/persistence outlet.

Task-scoped local captures feed a bounded asynchronous segmented store. The panel supplies connection/session-space and thread scope; scheduled tasks supply profile/run/thread scope. Release, close and reconnect stop captures. Logs support literal search and bounded pages with a fixed committed high water mark, separate follow cursors, private file permissions, explicit partial/interrupted states and lazy seven-day retention. Saving can be disabled in Settings. It neither verifies workflow completion nor replays commands.

Validation on Linux / existing Node 22.19.0: final `npm test` ran 876 cases, 870 passed, zero failed, six actual Windows cases skipped. The earlier Node 20.20.2 run passed 837 with 39 version/platform skips; the Node 22 run additionally exercised the Pi protocol fixtures without real model inference. `npm run skill:bundle`, `npm run skill:check`, `npm run typecheck`, production build including Pi packaging, and `git diff --check` passed. Per-command exit codes and final logs: `/tmp/tabby-stream-node22-checks.json`, `/tmp/tabby-stream-node22-tests.log`, `/tmp/tabby-stream-node22-typecheck.log`, `/tmp/tabby-stream-node22-build.log`, `/tmp/tabby-stream-node22-skill.log`. New fixtures cover Unicode/control splits, cursor tampering/scope/restart, reconnect resets, output wake/cancel listener cleanup, old-prompt rejection, log scope isolation, task release, queue overload, stable growing-log pagination and restart interruption. No real model inference was called.

The English/Chinese README, guide, development notes, model-facing skill/references and generated knowledge were updated. The synchronized 1800x2060 overview SVG/PNG was visually inspected; it remains an illustration, not desktop evidence. The log setting uses the existing labelled checkbox layout with descriptive text; non-Chinese locales currently receive English fallback for its two new strings.

Limits: no new actual desktop/SSH or macOS/Windows validation, no cross-space log transfer or interactive browsing of a separate scheduled-run scope, and no complete pre-capture screen-history reconstruction. Filesystem power-loss durability and cross-process concurrent use of one log root are not established by these fixtures. This was local implementation only; no version bump, commit, CI or publication was performed. Research and AGENTS.md remain locally ignored.

## Terminal log capacity and delta wait review fixes

Expired sealed log metadata is reclaimed before the 2,000-record admission check; file deletion and byte accounting run after pending writes on the same queue. Active captures and pinned readers remain protected. Delta reads receive the resolved read_tab wait, preserving the 1,000 ms controlled-terminal default, explicit zero and uncontrolled-terminal behavior. `npm run test:terminal-logs` passed all 50 cases on the current Node runtime, including full-capacity recovery with queued writes and pinned readers. The full suite passed 839 tests with 39 conditional skips and zero failures (878 total); typecheck, skill consistency, production build and diff whitespace checks passed. No real model or desktop session was used for these fixes.

## 0.9.0 ordinary terminal dispatch and Pi test timeout fixes — 2026-11-05

An enabled but idle workflow library returned the same undefined token captured by an ordinary terminal call. The helper-budget guard treated that equality as an active run and called `runtime`, which rejected the call before terminal dispatch. The panel now requires a defined token as well as current-token equality before reading workflow runtime. The existing runtime validation, checkpoint rules and terminal adapter checks remain in place.

Panel regressions exercise actual adapter calls for command input, stdin, Enter and process attachment under Codex/API with workflows idle or disabled. They also cover active workflow helper costs below/at the goal budget, no-helper handling, and cancellation/replacement while a budget query is pending; a stale runtime token still rejects and the cancelled action cannot reach the adapter or alter the replacement run. Existing workflow and terminal adapter tests cover checkpoint ordering, read-only policy, ownership and live-process verification. The targeted four-file suite passed all 120 cases on Linux / Node 20.20.2.

The repeated Pi compaction test now allows 90 seconds on every platform for ten sidecar turns. User-provided Windows Node 22.19.0 diagnostics completed the unchanged assertions in 33,408 ms, exceeding the previous 30-second limit. Product compaction code and all history, summary-cost and resumption assertions are unchanged. On this Linux host with existing Node 22.19.0, the isolated test passed in 6.03 seconds and the full-suite case in 8.49 seconds.

Final local `npm test` on Node 22.19.0: 903 cases, 897 passed, zero failed/cancelled, six Windows-only skips. `npm run skill:bundle`, `npm run skill:check`, `npm run typecheck`, `npm run build` (including Pi packaging) and `git diff --check` passed. Logs: `/tmp/tabby-090-fix-targeted.log`, `/tmp/tabby-090-fix-compaction.log`, `/tmp/tabby-090-fix-node22-tests.log`, `/tmp/tabby-090-fix-typecheck.log`, `/tmp/tabby-090-fix-build.log`. No paid model requests, actual Windows/macOS desktop retest, remote CI, version bump, commit or publication was performed. AGENTS.md and research remain locally ignored.

## 0.9.1 patch release scope — 2026-11-06

This patch packages the preceding native CLI login/session recovery commit, ordinary terminal dispatch fix and repeated-compaction test timeout adjustment described in the preceding implementation snapshot. The bilingual README, guide, development notes, release notes and synchronized overview SVG/PNG describe the final scope; robot GIF/static assets remain unchanged. The preceding recovery commit updated model-facing skill/knowledge; tool schemas and runtime dependencies are unchanged. ChatGPT entitlement/login wording was checked against the official authentication and developer-command pages on 2026-11-06.

Release checks and exact-tarball installation evidence are retained in `/tmp/tabby-release-0.9.1-20261106/`; the published GitHub Release records the final check results, branch/tag three-platform CI links and tarball SHA-256. The preceding implementation snapshot's statement that no publication was performed applies to that earlier validation run. No new paid model or actual desktop/SSH tests are included in this patch release.


## Implementation validation before v0.9.2 — 2026-11-07

Windows native discovery validates known companion requirements before semantic-version selection, including single candidates and existing explicit selectors. Older/unknown and batch/vendor layouts retain their scope. Runtime owned stderr/RPC/turn errors and repeated health checks cover files disappearing after discovery. Installation recovery permits one shared rescan/rebuild at a known idle boundary, accounts for concurrent/resumed turns and pending tool replies, and never replays tasks, terminal input or goals. Native locks wait for cleanup without aborting recovery. Source and limits are documented in [Codex installation recovery](docs/codex-installation-recovery.md).

SSH attachment now verifies native Linux foreground PID, process start time and exact PTY through independent exec and random output-only OSC proof, including still-running deleted executables. Each input repeats the proof; stopped/changed sessions, owners and read-only policy remain enforced. A hung channel opener is bounded even before host channel abort handling is installed. Diagnostics do not collect argv, environment or credentials. Unsupported/multiplexed/nested topologies still fail without input or restarting the Agent.

Pre-Claude-review full regression on local Linux with existing Node 22.23.3: **939 total, 933 passed, six platform skips, zero failed/cancelled**; log `/tmp/tabby-20261107-final-tests.log`. Targeted real Linux PTY and hung-opener tests passed (7/7), with no stdin writes; discovery compatibility review passed 41/41 and the final client recovery suite passed 19/19. Typecheck and skill consistency passed. The first Node 20 full run exposed three Windows IDE fallback regressions; their cause was corrected before the successful Node 22 full runs. Earlier fixture errors were corrected rather than labelled as passing.

No actual Windows/macOS Tabby, user SSH-pane end-to-end test, new paid inference, remote CI, release, deployment, version bump, commit, tag or push is included. User-provided successful Windows CLI/tool evidence is distinct from this local test run. Research/AGENTS.md remain locally ignored. The final production build also passed (`/tmp/tabby-20261107-final-build.log`). Exact-tarball installation results and checksum are retained separately in the adjacent artifact verification record and local research/validate-todo.md; the package does not contain local research.


### Claude local update-path review and final combined regression — 2026-11-07

The additional review found cached connection-time absolute CLI paths being reused by later Claude invocations, plus auth-status spawn/JSON/schema failures being over-classified as logout. Every native invocation now re-resolves the original selector and checks help/auth before inference, including goal continuation; explicit/custom selector scope is retained. A preflight failure keeps the last successful native session reference. Once inference input is submitted there is no automatic retry. Exit-1 auth output is accepted only when JSON explicitly reports `loggedIn=false`; contradictory or malformed output is not treated as authenticated. No shared Codex/Claude helper layout is assumed.

Claude/session-space targeted regressions passed 41/41, including changed default installation paths, pinned-path removal, removed CLI tool flags, resumed native sessions with new input only, and launcher deletion between help and auth checks. Final combined full suite on Linux / Node 22.23.3: **943 total, 937 passed, six platform skips, zero failures/cancellations** (`/tmp/tabby-20261107-codex-claude-tests.log`). Typecheck, skill consistency and whitespace checks passed. The final production build for this added scope passed; exact-tarball installation evidence is retained alongside the local tarball. Real Windows/macOS Tabby, the user's actual SSH pane and real Claude account/tool invocation remain unverified. The new default-CLI/update compatibility review requirement lives only in the locally ignored AGENTS.md.

## v0.9.2 release verification — 2026-11-07

This patch packages the preceding Codex installation/idle recovery, Claude per-invocation CLI checks and Linux SSH identity maintenance. Earlier statements about no commit, version bump or publication describe the implementation snapshot above. The bilingual README, guide, Claude/development notes, release notes and synchronized overview SVG/PNG describe v0.9.2; bundled skill/knowledge includes the new operation boundaries. Robot GIF/static fallback and runtime dependencies remain unchanged.

The release process runs skill bundle/check, both TypeScript boundaries, the complete automated suite, production webpack/Pi builds, whitespace checks, rendered bilingual README/artwork inspection and exact-tarball installation with lifecycle scripts enabled and no Node on PATH. Final exit codes, package path/checksums and render evidence are retained in `/tmp/tabby-release-0.9.2-20261107/`; the GitHub Release records actual results and branch/tag three-platform CI plus OIDC publication evidence.

Codex default discovery, helper health, connection reuse, races and one-attempt recovery are covered by local process fixtures, including pending tools, session retention and no replay. Claude local has separate entrypoint/flag/auth/session and MCP round-trip fixtures; no common helper layout is assumed. Real Linux PTY proof is local, with SSH behavior covered by transport fixtures. Actual Windows/macOS Tabby, the user's SSH pane and real Claude account/model invocation remain unverified. Routine release validation does not make paid model requests. Existing Electron-host lifecycle/tool-round-trip tests cover the unchanged built-in Pi runtime; CI is distinct from actual desktop evidence.

ChatGPT entitlement/login wording was rechecked against [official authentication](https://learn.chatgpt.com/docs/auth) and [CLI command reference](https://learn.chatgpt.com/docs/cli/reference) on 2026-11-07. It retains account/workspace permission limits and separate API billing.

The first branch CI passed Linux/macOS but exposed two Windows race-test fixture failures: the deletion hook matched the CLI path after cross-spawn had already rewritten a `.cmd` launch to `cmd.exe`, so it never removed the fixture files. Both hooks now intercept the platform's actual launcher before rewriting. The failed run and original verified package remain in the release evidence; the corrected commit requires fresh local checks, a new verified tarball and complete branch/tag CI before publication. No release tag was created for the failed branch commit.

## 2026-11-08 — Long workflow recordings and AI decision steps (unreleased)

- Node 22.23.3 full suite: **965 tests, 959 passed, 6 platform skips, 0 failures/cancellations**. Skill bundle/check, typecheck, production webpack/Pi build and diff checks passed.
- Recording coverage includes 1,200/1,201/10,000-character commands, intact multiline/Unicode content, long independent verification policies, alias/restart persistence, unknown-action recovery without replay, and oversized-input rejection before writing an action receipt. Secrets after the former cutoff and altered executable content remain ineligible for archival. The panel offers an intact long-command workflow for alias assignment after actual checkpoints.
- Offline runner fixtures cover scripted operation/check → required main-AI decision → verification and scripted successors; no predecessor replay or helper request for fixed operations. False conditional branches skip their decision. Automation status reports missing machine checks and decision steps as model-assisted.
- Chromium rendered both READMEs and synchronized the SVG/PNG illustration: no SVG text overflow, centered headers and tables retained, GIF and reduced-motion static fallback passed. These are documentation previews, not a real Tabby desktop run.
- Codex default-path review: existing discovery/version/install-layout, removed-entry/helper, reuse/update race, bounded recovery, tool/stop/session-preservation and no-replay fixtures passed in the full suite. No CLI discovery, launcher or authentication changes were made in this increment. Fixture results do not establish real default-account end-to-end availability.
- Claude local review: existing native/npm discovery, original-selector re-resolution before invocation, flags/auth error classification, loopback MCP, stop, session preservation and no-replay fixtures passed separately. No shared Codex helper layout is assumed. Real Claude login/keychain, desktop and platform behavior remain pending.
- No paid-model smoke, real account/desktop/SSH test, remote CI, commit, tag, deployment or publication was performed. The prior published v0.9.2 remains separate from these local changes; previously discarded recording commands cannot be reconstructed from this fix alone.
- Logs: `/tmp/tabby-workflow-20261108-{tests,typecheck,build}.log`; documentation evidence: `/tmp/tabby-workflow-20261108/docs-evidence.json`.


## v0.9.4 question navigation outcomes — 2026-11-10

Node 22.23.4: 997 tests, 991 passed, six platform skips, no failures. Typecheck, production build, skill bundle/check and diff checks passed. Actual Angular navigation in Chromium passed light/dark themes, 320/480/800 widths and 100/125/150% zoom: 1px normal/current lines, distinct outcome colors, preserved hit areas, hover/click and keyboard navigation. Local evidence: `/tmp/tabby-nav-semantics/`.

Regressions cover confirmed user Stop versus ordinary interruption, Stop failure, unfinished/blocked/limited goals, automatic continuation, legacy snapshots, saved causes, and late goal/turn observations. Local HTTP API and native Claude CLI fixtures verify round/repetition limits and native max-turn cause propagation without inference replay. Default Codex discovery/installation recovery and Claude per-invocation discovery, MCP, stop and session-preservation fixtures pass in the full suite; these do not establish real default-account or desktop end-to-end usability. Real Tabby, account, Windows/macOS and user SSH checks remain pending. No paid model smoke, package installation or publication was performed.

### v0.9.4 release candidate — 2026-11-11

Node 22.23.4 release checks pass: skill bundle/check, typecheck, 997 tests (991 passed, six platform skips, zero failures), production webpack/Pi build and `git diff --check`. A separate 91-test Codex/Claude CLI and runtime selection covers default discovery, removed selectors, update paths, authenticated loopback MCP, stop, session retention and no replay with zero failures. Chromium rendered both READMEs, verified the animated robot and reduced-motion fallback, and regenerated the 1800×2250 overview PNG from the synchronized SVG without text overflow; the final image was visually inspected.

The exact release tarball is checked for package identity, entrypoints, `dist`, docs, bilingual README, assets, bundled skill and private-file exclusions, then installed with lifecycle scripts enabled and no `node` on `PATH`. Release-script state, logs, tarball path and its final SHA-256 remain outside the repository under `/tmp/tabby-release-0.9.4-20261111/`; the GitHub Release records the immutable artifact digest. No paid-model inference or new real-account request was run. Real Tabby desktop, Windows/macOS desktop, user SSH and OS-keychain-only Claude login remain pending; Linux/macOS/Windows CI is tracked separately before tag and publication.


## 1.0.0 release review — 2026-11-14

Reviewed the changes since v0.9.4: external MCP permissions, input leases, cancellation/unknown outcomes, terminal observation and private Codex authentication. Fixed same-chunk browser-login completion handling and HTTP body-limit socket lifetime. Added mandatory MCP runtime/skill archive checks and stabilized token-expiration fixtures. The login regression failed before the product fix; the existing main macOS CI run 43590428607 failed on oversized HTTP handling. The first local full run exposed the separate fixture clock issue, which was fixed before the final run.

Final Linux / Node 22.23.4 regression: **1082 tests, 1076 passed, six platform skips, zero failures/cancellations**. Skill bundle/check, TypeScript, production build (webpack + Pi + MCP), and diff checks passed. Evidence: `/tmp/tabby-release-1.0.0/`, including `tests-final.log`, `typecheck-final.log`, `build.log` and `render-final.log`. Chromium rendered both READMEs, verified centered titles, images, tables, robot GIF and reduced-motion static fallback; SVG text remains in bounds and the full 1800×2600 PNG was previewed. Robot GIF retains 12 frames.

An isolated official Linux Tabby 1.0.238 (Electron 43.7.0 / Node 24.21.0) loaded this built plugin, started the actual MCP utility using the host Node, enforced known-length/chunked HTTP 413 responses, sent a harmless command to a fresh real terminal, read the result, released input and stopped the service/listener. No model request was made. Desktop evidence: `desktop/evidence.json` in the same temporary evidence directory. This is Linux MCP runtime evidence, not real account inference or validation of every desktop feature.

Codex default selection was reviewed separately: blank/`codex` discovery, update/deletion races, known companion layouts, bounded idle recovery and preserved sessions/no replay remain covered by subprocess regressions. The new login notification/cancellation test also uses a real fixture subprocess. Actual default Codex account/model/tool execution remains unverified this round. Claude local retains original-selector resolution before each invocation, native/npm launchers, capability/auth separation, MCP tools, process-tree cleanup and session preservation on preflight failure; its fixture regressions passed. Actual Claude account/keychain, Windows/macOS desktop and user SSH execution remain pending. No paid model smoke tests ran.

The actual verified tarball, its checksum, no-system-Node install result and exact branch/tag Linux/macOS/Windows CI links are recorded in the GitHub Release and local release evidence. Registry completion must be established by version/latest/integrity readback; publication is not implied by this local validation snapshot. Local collaboration/research files remain excluded from Git and npm.

### 1.1.0 release preparation (2026-11-16)

Node 22.23.4: skill bundle/check, typecheck, full tests (1113 tests, 1107 passed, six platform skips), production build and diff check passed. The package was checked with lifecycle scripts enabled and no system Node on PATH. The SVG and PNG were updated to the release version and visually inspected. The full regression includes Codex discovery, update and recovery fixtures and Claude local selector, launcher, MCP and lifecycle fixtures; these are not real-account end-to-end evidence. Real Codex and Claude accounts, desktop behavior across operating systems, and SSH remain pending. No paid model request was made. GitHub CI and release results are tracked separately.
