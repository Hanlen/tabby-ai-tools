# Antigravity local login

1. Install Google's Antigravity CLI (`agy`) and run `agy acp --login` in a local terminal. [Official Antigravity setup](https://antigravity.google/docs/cli/acp)
2. Select **Antigravity (local login)** in the AI Tools sidebar. With the CLI path blank or set to `agy`, AI Tools searches Tabby's `PATH` first, then checks the official install location. On Windows this is `%LOCALAPPDATA%\agy\bin\agy.exe`. On macOS and Linux it is `~/.local/bin/agy`. You can set an explicit path in **Settings → AI Tools → Connections and models → Antigravity**. [Official install locations](https://antigravity.google/docs/getting-started?tab=cli)
3. Leave the model and reasoning level blank to use the CLI defaults. Open the sidebar model picker for the catalog reported by your local CLI.

After its first load, the model picker reuses the catalog for the same CLI and working directory for 30 minutes, including when switching connections. Once that period expires, it opens with the previous list while one background refresh runs. Reopen it to see the refreshed list. Authentication failures invalidate the cache.

AI Tools connects over ACP v1. It checks login and lists models without sending a model prompt. A supported ACP turn can receive text and image attachments. Native history resumes through ACP, while `/resume` lists Tabby conversations. **New session** opens a fresh conversation when the sidebar is idle.

Tabby terminal tools use the local MCP bridge and Tabby's own permission checks. AI Tools approves ACP permission prompts with `allow_once` only for Tabby MCP tools exposed in the active session, and cancels native CLI, unrelated MCP, disallowed, or cross-session permission prompts. Tabby's MCP tool handlers still enforce sandbox and user approval policies. The CLI still applies its own configuration to native tools. Review its execution and permissions settings in Antigravity. [Official CLI permissions](https://antigravity.google/docs/cli/permissions)
