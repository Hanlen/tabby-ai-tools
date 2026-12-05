# WorkBuddy Code CLI local login

1. Install Tencent's standalone WorkBuddy Code CLI. The native installer provides an executable with no system Node.js dependency. [Official installation](https://www.workbuddy.ai/docs/cli/installation)
2. Run `codebuddy` or `cbc` in a local terminal, choose your sign-in site, and complete the official login. [Official sign-in guide](https://www.workbuddy.ai/docs/cli/quickstart)
3. Select **WorkBuddy (local login)** in the AI Tools sidebar. Leave the executable field blank to search Tabby's `PATH` and standard install locations. On macOS and Linux these include `~/.local/bin`. On Windows they include `%LOCALAPPDATA%\codebuddy\bin`. Set a custom path in **Settings → AI Tools → Connections & models → WorkBuddy**.
4. Leave the model and reasoning fields blank to use the CLI defaults, or use the sidebar model picker to select an advertised model. The catalog refreshes after 30 minutes when opened again.

Tabby launches its own `codebuddy --acp` process for each turn and uses the CLI's existing system sign-in. Tabby lists conversations in its own workspace index and uses the recorded native session ID to continue them. The native transcript can also appear in WorkBuddy Code CLI history. Token totals depend on the usage the CLI reports. Goal budgets can only account for reported usage. **Stop** cancels the current turn and closes its process after a short deadline. Terminal actions go through Tabby's tools and permission settings. The process uses the CLI's user settings with native built-in tools, hooks, and background tasks disabled. WorkBuddy is available for interactive sidebar turns. To create a scheduled task from that conversation, explicitly choose a supported scheduled-task connection. [Official ACP integration](https://www.workbuddy.ai/docs/cli/acp)

## Linux verification

Use the official standalone CLI release and the same release's checksum manifest. An isolated Tabby profile and a loopback model let the test exercise discovery, streaming, permissions, cancellation, and session loading without using an account or sending model requests outside the machine.

The community `workbuddy-linux` repository is a reference for desktop `deb` and `rpm` channels, CPU architectures, and packaging quirks. The standalone CLI is available from Tencent separately. A desktop package test can use the community index to find the upstream download and record the checksum of the exact artifact tested. [Community desktop package index](https://github.com/ziyue67/workbuddy-linux)
