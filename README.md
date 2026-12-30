<div align="center">

<img src="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/terminal-bot.png?v=20261210" alt="Tabby AI Tools terminal robot" width="72" height="72">

<h1>Tabby AI Tools</h1>
<p>An AI sidebar for Tabby that runs commands, reads results, and coordinates work across local and SSH terminals.</p>

[![Latest release](https://img.shields.io/github/v/release/Hanlen/tabby-ai-tools?style=flat-square)](https://github.com/Hanlen/tabby-ai-tools/releases/latest)
[![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-5b5bf7?style=flat-square)](#quick-start)
[![MITNC-1.0 license](https://img.shields.io/badge/license-MITNC--1.0-red.svg?style=flat-square)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/Hanlen/tabby-ai-tools?style=flat-square&label=Stars)](https://github.com/Hanlen/tabby-ai-tools)

[Demos](#demos) · [Quick start](#quick-start) · [Features](#features) · [Model connections](#model-connections) · [User guide](docs/guide.md) · [Release notes](https://github.com/Hanlen/tabby-ai-tools/releases) · [简体中文](README.zh-CN.md)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/robot-multitask.png?v=20261210">
  <img src="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/robot-multitask.gif?v=20261210" alt="A robot runs a health check in the Staging SSH terminal, reads App logs, and writes a local report." width="640">
</picture>
<br>
<sub>Illustrated multi-terminal workflow</sub>

★ If Tabby AI Tools saves you time, consider [giving us a star on GitHub](https://github.com/Hanlen/tabby-ai-tools).<br>
It helps more people discover the project and motivates us to keep improving it.

</div>

## Demos

### Coordinate two terminals

Open two terminals in Tabby, then ask **AI Tools** to pass files in both directions and verify the copies.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/two-terminal-demo.png">
  <img src="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/two-terminal-demo.gif" alt="In Tabby, the assistant copies brief.md from Tab 1 to Tab 2, then copies checks.txt from Tab 2 to Tab 1 and verifies both." width="1100">
</picture>

*In this Tabby recording, a local test backend copies `brief.md` from Tab 1 to Tab 2, copies `checks.txt` back, and verifies both files.*

<details>
<summary>Run and verify a command over SSH</summary>

Open an SSH tab in Tabby, then open **AI Tools**. Send a request like this, using the name of your SSH tab. Approve the operation if prompted.

> In the `staging` SSH tab, run `pwd` and show the result.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/ssh-command-demo.png">
  <img src="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/ssh-command-demo.gif" alt="The user asks AI Tools to run ./check-health in the staging SSH tab. The command runs in the SSH shell, which returns HTTP 200. The sidebar reports the verified result." width="1080">
</picture>

*In this recording, a local test backend runs `./check-health` through a real Tabby SSH connection to a loopback test server. AI Tools reads the shell output and reports HTTP 200.*

</details>

## Quick start

1. In [Tabby](https://github.com/Eugeny/tabby), open **Settings → Plugins**, install `tabby-ai-tools`, and restart Tabby.
2. Open **AI Tools** from the robot icon. Choose a connection or add one under **Settings → AI Tools → Connections and models**. The AI Tools icon in Settings pulses blue and shows a status dot while a task is running.
3. Open the terminals you want to use. Describe the task in the sidebar and send with **Ctrl+Enter** or **Cmd+Enter**.
4. When the sidebar is idle, click **New session** in its header to start a fresh conversation. Use `/resume` to return to a previous one.

## Features

- **Run commands in local and SSH terminals.** Work in one tab or across multiple tabs and split panes. Use `tab2` for the second tab in the current window. Split panes share one position. The sidebar reads the requested pane on demand. With tmux enabled, it can start tmux on the destination host after a manual SSH login. With tmux off, the task keeps control between commands and clears unsent text at recognized shell prompts before submitting a new command. [Terminal output](docs/guide.md#终端输出与远程环境)
- **Interact with running programs.** Name the tab to send text, Enter or navigation keys directly to a running program, including Codex reached by typing `ssh` in a local terminal. A blue robot pulses in the tab header while AI controls terminal input and disappears on release. Choose read-only access or an approval policy, stop the AI turn, or release terminal input. [Terminal controls](docs/guide.md#标签访问与终端控制)
- **Transfer files using a connected SSH session.** Paste or drag files and screenshots into the sidebar to upload them, or ask the assistant to download a remote file. The target tab shows progress, and the plugin verifies the transfer with SHA-256. [File transfers](docs/attachments.md)
- **Send screenshots and files to a model.** Paste or drop a file into the composer. Supported attachments are selected for sending by default. Sent images move from the composer to their message and can be opened from conversation history. File support depends on the active connection and model. [Model attachments](docs/attachments.md#send-attachments-to-the-sidebar-model)
- **Choose a model by task complexity.** Optionally use a separate classifier to route new tasks to simple, medium, or hard execution tiers. Choose the connections and models for each tier. [Task routing](docs/guide.md#按任务难度自动选模)
- **Record and reuse workflows.** Start with `/remember` to record commands and verification steps, then run the saved workflow with an alias such as `/check-app`. Workflows can use checks and AI decisions. [Workflows](docs/task-workflows.md)
- **Keep tasks running after disconnects.** Leave **tmux** checked above the message box. On macOS, the plugin also checks both standard Homebrew locations. If the host has no tmux, tasks run in the selected shell. Reconnect to the same host with the same account and open **tmux tasks** to check progress. Tabby saves the final output and exit status before closing its dedicated session, including after a restart. [Setup and recovery](docs/guide.md#tmux-tasks)
- **Schedule AI tasks.** Describe what to check, when to run it, and what to do if the check fails. Set up a one-time, interval, or daily task, then use **Scheduled tasks** above the message box or `/schedules` to see results, pause a task, or handle pending approval. Tasks run while Tabby is open. [Scheduled tasks](docs/scheduled-tasks.md)
- **Review and resume work.** See submitted commands in their target terminal and expand tool calls for details. AI Tools adds a leading space to interactive shell commands, including commands sent directly over SSH. In zsh, enable `HIST_IGNORE_SPACE` to filter these commands from history. Replies to running programs keep their original text. Use `/resume` to reopen a conversation for the current directory, and optionally save searchable terminal logs for tasks. [Terminal controls](docs/guide.md#标签访问与终端控制) · [Task logs](docs/terminal-logs.md)
- **Read a plan while using the terminal.** Choose **Open reader** beside **Copy** on a finished reply, including one in a restored conversation. Drag or resize the window across the Tabby workspace. Your place stays put when you switch tabs or hide the sidebar.
- **Track multi-step work.** When the model reports a plan, expand the sidebar progress bar to see each check, result or blocker. Final delivery waits for goal confirmation. [Task plans](docs/guide.md#任务计划与进度)
- **Edit task reporting rules.** Open **Settings → AI Tools → General → Plugin rules · AGENTS.md** to add instructions for every connection. Reports include the outcome and any key resources the agent accessed. Machine access records and discovered targets appear only if the agent accesses a tab you didn’t specify individually. “All tabs” counts as unspecified. Keep secrets out of the file. [Plugin rules](docs/instructions-sessions.md#plugin-rules)
- **Check context usage.** Open the sidebar status details to see the reported token count and context window for the active connection. API and Pi tasks automatically compact and continue by default. Summaries use model quota. You can disable this per connection. [Sidebar status](docs/guide.md#模型状态与用量) · [Context compaction](docs/pi.md)
- **Connect external AI clients over MCP.** Enable the local MCP service in AI Tools settings so a compatible client can read terminal output and send input to Tabby. [MCP setup](docs/mcp.md)

## Model connections

Switch connections in the sidebar. A successful switch is saved as your default connection for the next launch. Open the model and Thinking selector or type `/model`. Click a model to keep your saved Thinking level. Hover over a model to see its levels, then click a level to apply both together. If a Grok or WorkBuddy model cannot use your saved level, choose a level it supports or Provider default before switching.

When the sidebar is idle, type `/fast` to toggle faster generation on a supported model. Use `/fast on`, `/fast off`, or `/fast status` for explicit control. The choice applies to the current conversation and model. Depending on the provider, Fast requests a higher service tier, a matching high-speed variant, or faster routing. It may cost more. [Supported connections](docs/guide.md#fast-提速)

| Connection | Setup |
| --- | --- |
| **ChatGPT via Codex CLI** | Install Codex CLI, run `codex login`, and complete browser sign-in with a ChatGPT account that has Codex access. Select **Codex (local login)**. In **CLI session storage**, select **Tabby sessions with system Codex login** to reuse that login with a separate Tabby conversation list, or generate the login command for a private space. [Codex sign-in](https://learn.chatgpt.com/docs/auth#codex-cli) · [ChatGPT plan access](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) |
| **Claude Code local login** | Install Claude Code. Choose **Tabby sessions with system Claude Code login** to reuse your local login, or generate the official login command for a private space. Save the space and reconnect when idle. [Claude Code setup](docs/claude-code.md) |
| **Antigravity local login** | Install Google’s Antigravity CLI, run `agy acp --login` locally, and select **Antigravity (local login)**. Leave the CLI path, model, and reasoning blank for automatic discovery and CLI defaults. [Antigravity setup](docs/antigravity.md) |
| **Grok local login** | Install [Grok Build](https://x.ai/cli), run `grok login` in a local terminal, then select **Grok (local login)**. Leave the model and reasoning level blank to use CLI defaults. [Grok setup and limits](docs/grok.md) |
| **WorkBuddy local login** | Install WorkBuddy Code CLI (`codebuddy` / `cbc`) and select **WorkBuddy (local login)**. If prompted, sign in through the official CLI in the terminal opened by Tabby, then select **Check login and reconnect**. Use a supported connection for scheduled tasks. [WorkBuddy setup](docs/workbuddy.md) |
| **OpenAI, DeepSeek, GLM, or Claude API** | Add the provider in AI Tools and enter its API key and model ID. |
| **Kimi, Alibaba Cloud Coding Plan, or a custom endpoint** | Choose a provider preset or configure an endpoint and model. Custom endpoints support HTTPS and HTTP. Use HTTP only on trusted networks. [Coding plans](docs/coding-plans.md) · [Pi and custom connections](docs/pi.md) |

On Windows, the default Codex connection checks locally installed CLI versions in the background and switches to a newer working version when idle. Open **Status → Codex CLI discovery** for the running version and candidate probe results. [Windows CLI discovery](docs/guide.md#codex-cli-发现与更新)

With the Codex or Claude Code shared-login option, the sidebar lists conversations from the selected Tabby space. Native transcripts can also appear in the original CLI's history. [Session spaces](docs/instructions-sessions.md)

**Fixed in 1.6.1.** Shell commands sent directly to a local or SSH terminal now keep their leading space in both the terminal and the command preview. To filter these commands from zsh history, run `setopt HIST_IGNORE_SPACE` in the target shell. [1.6.1 release notes](docs/releases/1.6.1.md)

**New in 1.6.0.** Run `grok login` locally and select **Grok (local login)** to use Grok Build in the sidebar. You can also ask any sidebar connection to read `tab2`, the second tab in this window. If it has multiple panes, choose a pane before continuing. [1.6.0 release notes](docs/releases/1.6.0.md)

**New in 1.5.1.** Open a finished reply in a floating reader and keep it visible while you work. API and Pi tasks now compact context automatically by default. With tmux off, the agent keeps control of the terminal between commands in the same task. [1.5.1 release notes](docs/releases/1.5.1.md)

**New in 1.5.0.** Expand the sidebar plan to see which checks passed and what is blocking progress. Edit shared task rules in Settings. Reports now list the key resources the agent used, even if you named every tab. [1.5.0 release notes](docs/releases/1.5.0.md)

**New in 1.4.2.** Use `/fast` on supported models, read another pane without switching tabs, and look up results after completed tmux sessions close. [1.4.2 release notes](docs/releases/1.4.2.md)

**New in 1.4.1.** Send text and keys to a running program in a specific terminal, including over manual SSH. The **tmux** checkbox takes less space, and Tabby can find Homebrew tmux even when macOS leaves it out of the app’s PATH. [1.4.1 release notes](docs/releases/1.4.1.md)

**New in 1.4.0.** Watch task output in the selected terminal, resize the progress pane, and reconnect to verified tmux sessions after a disconnect. [1.4.0 release notes](docs/releases/1.4.0.md)

**Fixed in 1.3.2.** Sending after a Codex disconnect restores the saved conversation first. Tabby keeps the draft if recovery fails or the previous turn is still active. It retries a transient Codex account routing timeout once. [Release notes](docs/releases/1.3.2.md)

In 1.3.1, WorkBuddy gained local CLI sign-in, shared Codex and Claude Code logins gained separate Tabby conversation lists, and AI-submitted commands became visible in their target pane. [1.3.1 release notes](docs/releases/1.3.1.md)

[Interface overview (illustration)](https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/overview.png?v=1.6.1) · [Development](docs/development.md)

## License

Tabby AI Tools uses the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). It permits commercial use, modification, and redistribution subject to its terms. Section 2 excludes Anthropic and the other parties it defines. If you redistribute the project or a derivative, keep the required notices and the Section 2 restrictions.

Independent users may choose their own tools, including Claude Code, for their own purposes under Section 2(c). This grants Anthropic no rights to the project. Third-party components retain their original licenses.
