# Grok Build in Tabby

1. Install the official [Grok Build CLI](https://x.ai/cli) on the computer running Tabby. Sign in from a local terminal with `grok login`.
2. Select **Grok (local login)** in the sidebar or under **Settings → AI Tools → Connections and models**. A successful sidebar switch saves the connection as your default.
3. Leave the model and reasoning level blank to use CLI defaults, or open `/model` to choose from the options your CLI reports. Start with a read-only request such as “List my open terminal tabs.”

Tabby checks `PATH`, `GROK_BIN_DIR`, `~/.grok/bin` and common installation directories. On Windows the default native location is `%USERPROFILE%\.grok\bin`. If discovery fails, enter the full path to the executable without arguments. Tabby checks the executable again when it launches a turn.

## Login and history

Grok manages sign-in and renewal. Tabby does not copy login files. If sign-in expires, run `grok login` again, then choose **Check login and reconnect**. Your draft stays in the sidebar until you send it. The connection check creates a session without sending a model prompt. Access and quota can still vary by model.

Use `/resume` for Tabby conversations in the current directory and model. The CLI may also retain native transcripts in its own history. Tabby checks its local conversation index before resuming a Grok session. Switching models can transfer the conversation as text. Stop interrupts the current turn. Check the terminal before continuing because a submitted command might still be running.

## Tool access and limits

Tabby starts its own [Grok ACP process](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md) and supplies terminal tools through a temporary local MCP connection. The external MCP service in Settings can stay off. Grok uses its MCP search and invocation tools. Terminal writes still follow Tabby’s approval policy and read-only setting. The CLI can load its own configuration, including hooks and other MCP servers. Use trusted workspaces and review that configuration separately.

If the CLI cannot confirm its tool configuration, Tabby stops before sending the prompt. Check that you installed the official CLI with ACP and HTTP MCP support. Use another supported connection for unattended schedules or automatic task routing.
