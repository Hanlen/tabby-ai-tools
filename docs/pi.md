# Pi runtime

Version 0.5.0 offers **Pi SDK** as an optional runtime for API connections. It uses pinned `@earendil-works/pi-coding-agent` / `pi-ai` 1.4.0 in an isolated runtime process. Codex and Claude Code remain independent CLI connections.

Since **0.5.1**, the release includes a self-contained Pi JavaScript bundle and third-party notices. Tabby installs no Pi SDK dependency tree and runs no Pi dependency postinstall scripts. Installing the plugin does not require a system `node` command. Pi defaults to Tabby’s built-in Node through Electron `utilityProcess`, so a compatible Tabby needs no separate Node installation even for Pi. An external Node 22.19+ executable is an explicit compatibility option. Codex, Claude Code and the built-in API connections keep their existing requirements. Version 0.5.0 could fail installation when `protobufjs` tried to run its postinstall script without `node` on PATH; update to 0.5.1 rather than disabling install scripts globally.

## Setup

1. Install or update `tabby-ai-tools` to version 0.5.1 or newer in **Settings → Plugins**, then restart Tabby. For source installations, use Node 22.19+ to run `npm ci`, `npm run build` and `npm run install:tabby -- "<Plugins Directory>"`; the installer copies the built runtime without running npm in the plugin directory.
2. In **Settings → AI Tools**, select an API connection and choose **Agent runtime → Pi SDK**. Leave **Compatibility Node executable** empty to use Tabby’s built-in runtime. No system `node` command is required.
3. Pi needs Node 22.19+ in its selected runtime. If an older Tabby cannot provide it or lacks the utility-process bridge, update Tabby first. For an explicit compatibility override, enter a real external Node 22.19+ executable; do not enter Tabby’s executable or a shell command with flags.
4. Keep the existing provider, Base URL, model ID and key source. OpenAI uses Responses, Claude API uses Anthropic Messages, and the other presets use Chat Completions; custom connections keep their selected protocol. Kimi Coding explicitly uses `system` messages and `max_tokens`, including international and proxy endpoints, rather than relying on SDK URL detection. API billing applies; choosing Pi does not provide a ChatGPT or Claude subscription login.
5. Connect from the sidebar. The sidebar’s **Details** panel reports whether the built-in or compatibility runtime is selected and its Node/Electron versions. The explicit connection test uses the real Pi process and a harmless nonce tool; it consumes model quota when requested.

Only the Tabby tools advertised by the host are available. Pi's built-in shell, filesystem tools, extensions, project context files, external skills, MCP discovery, prompt templates and cache warming are disabled. The existing Tabby skill and task context are supplied by the host. Terminal tools run serially, with the same read-only rules, approvals, terminal ownership, sudo handling and workflow checkpoints as other connections. A command being sent is not evidence that it completed.

### Web access for API and Pi connections

For local or hosted endpoints that support tool calls, **Settings → AI Tools → Connections & models → Agent runtime** offers web lookup and automatic approval. Both are checked by default, including for existing profiles. Save changes to apply them on the next turn. Turn off automatic approval to review the search service and query or page URL before each request. Turn off web lookup to remove both tools. Terminal approvals are independent.

The host provides `web_search` and `web_fetch` in interactive sessions, including read-only sessions. Background tasks and decision-only calls do not receive them. Public terms go to the selected service (DuckDuckGo, GitHub repository search or Wikipedia). HTTPS reads send the requested path and query to the site. The host does not attach browser cookies or model credentials, execute scripts or follow redirects automatically. If the system returns only synthetic addresses in `198.18.0.0/15`, the host checks the domain alone via [Google Public DNS](https://developers.google.com/speed/public-dns/docs/doh/json). Each lookup is limited to 20 seconds and 2 MiB. Rate limits and script-only pages can prevent verification.

## Context and history

`/compact` manually summarizes an idle API or Pi conversation. It consumes model quota. The built-in API runtime preserves the original messages. Manual compaction keeps recent user turns. During a long tool loop, automatic compaction can summarize complete tool batches within the turn and keep the current request verbatim. Source ranges, a source hash, retained index and summary token usage are saved. Codex and Claude Code continue managing their own native context.

For Pi, the SDK's JSONL session is the sole native model context. Compaction appends a summary with its retained entry boundary; old entries remain readable. Tabby keeps a UI transcript, goal, action journal and portable handoff rather than replacing Pi's history. Changing runtime, model, provider or protocol creates a portable handoff into a separate session. Original native histories stay on disk. Manual compaction does not acknowledge host-only input: queued corrections and interruption recovery notices remain pending until a subsequent normal prompt imports them into Pi.

Automatic compaction is **on by default** for API and Pi connections. Explicit opt-outs still apply. With a known window and enough history to summarize, both runtimes compact at **80% context usage** and continue the current task. This threshold is independent of the maximum output setting. The built-in API counts reported input and output tokens and estimates newer messages. Pi checks the pending prompt and uses the SDK’s checks between tool batches. Summaries count toward usage and the goal budget.

Even with an unknown window, the built-in API can recover if the endpoint explicitly rejects an oversized input before any output. With a known window, it can also recognize an empty length stop when reported input fills the window and the provider reports zero output tokens. It can summarize earlier history or shorten the built-in guide on the first request. It retries that model request at most once. It never restarts the tool loop to recover a rejected request. Large histories can require multiple summaries, limited to 16 summary attempts per compaction. A partial reply or a response cut short by the output limit requires review. The host’s workflow checks remain authoritative after summarization.

`/new` starts with an empty history. Even a short message still includes tool definitions, plugin rules and custom instructions. Both API runtimes size the bundled guide according to the model window and output allowance. An unknown window defaults to the overview. If the first request still exceeds the limit, check the model and gateway limits, maximum output, custom instructions and attachments. Pi manages its own recovery without a second retry from Tabby.

## Retries, cancellation and budgets

Pi owns its session retries, with two retries and a maximum advertised wait of 60 seconds. Provider SDK retries are disabled, preventing nested retry multiplication. The sidebar consumes structured retry delays; no client timer resends the prompt. Replies truncated by the output token limit are reported as incomplete failures, retaining partial text and reported usage; truncation does not silently restart the Goal or report success. Completion waits for `agent_settled` and process completion. A low-level `agent_end` alone is insufficient.

All Pi model requests, retry attempts and summary requests share a **100-request safety cap per invocation**. Summary usage is counted, even when compaction needs more than one request. Reported tokens count toward the current goal budget; after exhaustion, another model request or host tool cannot proceed. An already-started response may exceed the remaining budget; these are reported usage limits, not a provider billing guarantee. Retry and request limits reset for a new invocation; goal token usage persists.

The sidecar continues active goals itself using the same native session. Tabby does not wrap Pi with the API persistent-goal loop. Existing host tool limits and repeated-tool detection still apply. Stop remains available during model streaming, tool approval, compaction and backoff and terminates the owned process tree. Appended sidebar input is queued for the next host invocation after the current Pi run settles; use Stop first when a correction must interrupt current work.

Each assistant message has its own position in the sidebar. A successful goal update to `complete`, `blocked` or `paused` prevents later tools in the same batch from running. The final request asks for a concise report without tools. A reply cut off at the output limit remains visible and is marked as truncated. For older Pi turns, the sidebar can separate a merged final reply when the native transcript matches the last tool receipt and the exact text suffix. This display step leaves the stored histories unchanged.

## Recovery and storage

Sessions live under the Tabby configuration directory in `tabby-agent-sessions/pi/<session-id>/`. Host UI indexes and action journals remain in the existing session store. Use the sidebar history list to resume; reported cumulative usage and the last known model input are restored with the UI history. Do not edit a Pi JSONL file or its host index while a session is active. Missing or unreadable native history stops execution rather than silently creating an empty model context.

Each Pi tool call has a stable native action ID. Before execution, Tabby durably records the intent; afterward it records the result. A duplicate returns the recorded result. An intent without a known result never executes again automatically. The private stdin/stdout bridge has no HTTP transport retries and never automatically restarts a failed process. Accepted user-input cursors are recorded in Pi history and acknowledged by the host before inference. Following a crash or lost response, the next prompt instructs the agent to read the terminal and verify actual state before continuing. This does not make arbitrary shell operations transactional or safe to replay under a new action ID.

## Validation boundary

Local HTTP fixtures exercise the actual SDK, provider streaming, host tools, retries, cancellation, quota errors, goal continuation, persistent restart, repeated compaction and summary budgets without calling a real model. The three-platform CI matrix uses Node 22.19.0. Running those checks locally on Linux does not establish macOS/Windows or desktop Tabby results. A downloaded official Linux Tabby 1.0.238 was also exercised under Xvfb with an isolated configuration: Electron 43.7.0 / host Node 24.21.0 loaded the plugin, the sidecar used Node 22.19.0, and the sidebar completed a local-provider task through the actual `list_tabs` host bridge and goal update. Runtime settings rendered in the actual app. This covers a local desktop fixture, not SSH/PTY mutation, real-provider/subscription access, macOS or Windows end-to-end behavior. Pi remains optional pending those checks.

Upstream API reference: [Pi SDK](https://github.com/earendil-works/pi/blob/f9daca3480732d0042b1df3a6e27221f597a620d/packages/coding-agent/docs/sdk.md).

## Built-in runtime verification

In official Linux Tabby 1.0.238 (Electron 43.7.0, built-in Node 24.21.0), the packaged main-process bridge and actual SDK completed streaming and a host-tool round trip with no system Node on PATH. Separate runs verified cancellation while a host-tool result was pending and termination when the owner window was destroyed. All model traffic used a local HTTP fixture; no real model or terminal mutation was performed. Electron renderer Node worker threads are unsupported in that app, and `ELECTRON_RUN_AS_NODE` did not provide the required startup path, so the implementation uses the supported utility-process API. The main bridge owns window/crash cleanup and acknowledges final IPC before the utility exits. macOS/Windows desktop behavior remains unverified; CI covers bridge ownership, cancellation, protocol handling and package installation on those systems.

<a id="unreleased-native-providers-and-connection-drafts-p0--p1"></a>

## Native providers and connection drafts (v0.8.0)

New API connections recommend Pi SDK. Choose **SDK built-in provider**, search by name or ID (for example Gemini / `google` or OpenRouter), select a model from the offline SDK 1.4.0 catalog, and supply a direct key or an explicitly named environment variable. A blank native Base URL uses the SDK endpoint; an override preserves the provider identity, protocol and model metadata. The model's protocol is authoritative, including providers with mixed protocols. Catalog entries describe SDK capabilities, not your account's access or a successful tool test. Tabby currently sends text input only. Catalog prices are upstream estimates, not subscription balances; custom prices are unknown.

**Custom compatible endpoint** supports OpenAI Chat Completions, OpenAI Responses, Anthropic Messages and Google Generative AI. Enter the protocol base URL and model ID. New custom OpenAI connections read the context window and maximum output from the selected model in `/models` when available. Fill in missing capabilities manually. With **Read the output limit from the model** enabled, the runtime checks the model ID once per turn and limits each generation to the estimated remaining context. It falls back to the configured maximum if discovery fails. An existing fixed output budget is preserved until you enable this option. A manual budget cannot exceed the model maximum. Reasoning and visible text share the budget. Large budgets are limited by estimated remaining context. Saving an output change for the same custom OpenAI connection and model applies it to the next turn. A running turn keeps its original settings. Custom services can select no key. Native providers require an explicit credential source. For a native model absent from the catalog, specify its protocol and capabilities manually.

Custom connections accept HTTP and HTTPS, including LAN addresses such as `http://192.168.1.10:8000/v1`. This also applies to existing custom connections that use Pi. Use HTTP only on trusted networks because it sends API keys, messages and tool results in plain text. Native providers and built-in presets still require HTTPS outside loopback.

Connection edits are independent drafts. **Save connection** validates and persists locally without sending inference. **Discard draft** restores the saved connection or cancels a new connection; **Copy as new connection** allocates a new ID with empty thread references. Switching connections retains drafts for the lifetime of the settings component, and switching providers retains earlier provider inputs. Unsaved connections cannot become the default. A failed save retains the draft. Reconnect from the sidebar while idle to apply a saved configuration; active backends keep their original configuration. There is no automatic endpoint hot switch or paid test on save.

**Check configuration / runtime (no inference)** uses the packaged resolver and selected credential, proving local configuration/runtime compatibility and credential presence only. It does not prove account permission, billing/quota or remote tool support. **Test connection** uses the actual Pi stream and a harmless nonce tool and consumes model usage. Editing endpoint, authentication, model, protocol or parameters invalidates the displayed check. Native SDK model selection and sidebar `/models` use the offline catalog. Custom OpenAI connections query the configured service with the selected authentication method.

Existing Pi connections remain in **Legacy product presets (compatibility)** with their existing model, endpoint, credentials, thread fingerprint and request patches. Kimi Coding keeps its Chat Completions compatibility, including international/proxy endpoints. Ordinary GLM, ZAI Coding and Alibaba Cloud Coding Plan remain distinct products; copy a connection before choosing native mode and verify the product/region and required key. Codex and Claude Code continue as independent local CLI engines.

The full 42-provider catalog is visible, with explicit adapter-pending reasons. Bedrock (AWS identity and opaque dynamic dependency), Vertex, Azure deployment, Cloudflare account/gateway, Copilot, OAuth-only providers and additional protocols are not enabled by this API-key stage. Adding a key to an unavailable entry does not bypass that boundary. P2 (headers, schema JSON/import/export, network refresh) and P3 (OAuth and cloud identity) remain pending.

Pi now accepts the shared/per-connection custom instruction snapshot through the host system prompt while keeping automatic context-file/extension discovery disabled. The separate [instructions and CLI spaces](instructions-sessions.md) implementation adds AGENTS.md configuration and private Codex/Claude history without moving Pi's existing session files or enabling new model authentication modes.

### Pinned SDK capability inventory

Generated from SDK 1.4.0; 32 providers have the API-key configuration path, 10 are explicitly unavailable. Protocol fixtures prove Gemini/OpenRouter and the four custom protocol families; other enabled providers still require real-account validation. No credentials or provider accounts were used.

| Provider ID | Configuration status | Offline chat models |
| --- | --- | --- |
| `amazon-bedrock` | AWS identity and dependency adapter pending | 193 |
| `ant-ling` | API-key path; account unverified | 3 |
| `anthropic` | API-key path; account unverified | 17 |
| `azure` | Azure deployment adapter pending | 43 |
| `baseten` | API-key path; account unverified | 14 |
| `cerebras` | API-key path; account unverified | 2 |
| `cloudflare-ai-gateway` | Cloudflare account/gateway adapter pending | 58 |
| `cloudflare-workers-ai` | Cloudflare account adapter pending | 19 |
| `deepseek` | API-key path; account unverified | 2 |
| `fireworks` | API-key path; account unverified | 24 |
| `github-copilot` | Copilot authentication adapter pending | 26 |
| `google` | API-key path; account unverified | 24 |
| `google-vertex` | Google Cloud identity adapter pending | 14 |
| `groq` | API-key path; account unverified | 7 |
| `huggingface` | API-key path; account unverified | 80 |
| `kimi-coding` | API-key path; account unverified | 4 |
| `meta` | API-key path; account unverified | 6 |
| `minimax` | API-key path; account unverified | 4 |
| `minimax-cn` | API-key path; account unverified | 4 |
| `mistral` | Mistral Conversations protocol adapter pending | 37 |
| `moonshotai` | API-key path; account unverified | 4 |
| `moonshotai-cn` | API-key path; account unverified | 4 |
| `nvidia` | API-key path; account unverified | 21 |
| `openai` | API-key path; account unverified | 42 |
| `openai-codex` | Use the independent Codex CLI connection | 7 |
| `opencode` | API-key path; account unverified | 83 |
| `opencode-go` | API-key path; account unverified | 29 |
| `openrouter` | API-key path; account unverified | 401 |
| `qwen-token-plan` | API-key path; account unverified | 21 |
| `qwen-token-plan-cn` | API-key path; account unverified | 21 |
| `qwen-token-plan-individual` | API-key path; account unverified | 9 |
| `radius` | Radius protocol adapter pending | 32 |
| `together` | API-key path; account unverified | 15 |
| `typesafe` | No offline chat catalog available | 0 |
| `vercel-ai-gateway` | API-key path; account unverified | 305 |
| `xai` | API-key path; account unverified | 4 |
| `xiaomi` | API-key path; account unverified | 3 |
| `xiaomi-token-plan-ams` | API-key path; account unverified | 2 |
| `xiaomi-token-plan-cn` | API-key path; account unverified | 2 |
| `xiaomi-token-plan-sgp` | API-key path; account unverified | 2 |
| `zai` | API-key path; account unverified | 7 |
| `zai-coding-cn` | API-key path; account unverified | 4 |
