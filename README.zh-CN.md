<div align="center">

<img src="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/terminal-bot.png?v=20261210" alt="Tabby AI Tools 终端机器人图标" width="72" height="72">

<h1>Tabby AI Tools</h1>
<p>在 Tabby 的 AI 侧栏运行命令、读取结果，协调本地和 SSH 终端完成同一项任务。</p>

[![最新版本](https://img.shields.io/github/v/release/Hanlen/tabby-ai-tools?style=flat-square)](https://github.com/Hanlen/tabby-ai-tools/releases/latest)
[![支持平台](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-5b5bf7?style=flat-square)](#快速开始)
[![MITNC-1.0 许可证](https://img.shields.io/badge/license-MITNC--1.0-red.svg?style=flat-square)](LICENSE)
[![GitHub Star 数量](https://img.shields.io/github/stars/Hanlen/tabby-ai-tools?style=flat-square&label=Stars)](https://github.com/Hanlen/tabby-ai-tools)

[操作演示](#操作演示) · [快速开始](#快速开始) · [主要功能](#主要功能) · [模型连接](#模型连接) · [使用指南](docs/guide.md) · [发布说明](https://github.com/Hanlen/tabby-ai-tools/releases) · [English](README.md)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/robot-multitask.png?v=20261210">
  <img src="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/robot-multitask.gif?v=20261210" alt="机器人在 Staging SSH 终端检查服务，在 App SSH 终端读取日志，再把结果写入本地报告。" width="640">
</picture>
<br>
<sub>多终端协作示意</sub>

★ 如果 Tabby AI Tools 让你的终端工作更轻松，欢迎在 [GitHub 上点个 Star](https://github.com/Hanlen/tabby-ai-tools)。<br>
你的支持能让更多人发现这个项目，也是我们持续改进的动力。

</div>

## 操作演示

### 让 AI 协调两个终端

在 Tabby 打开两个终端，让 **AI Tools** 在两边传递文件并核对副本。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/two-terminal-demo.png">
  <img src="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/two-terminal-demo.gif" alt="Tabby 侧栏将 brief.md 从终端 1 复制到终端 2，再将 checks.txt 从终端 2 复制回终端 1，并验证两份副本。" width="1100">
</picture>

*这段 Tabby 实录使用本地测试后端。AI 将 `brief.md` 从 Tab 1 复制到 Tab 2，将 `checks.txt` 复制回来，并核对两份副本。*

<details>
<summary>在 SSH 终端运行并核验命令</summary>

先在 Tabby 打开一个 SSH 标签页，再打开 **AI Tools**。发送下面的指令，把 `staging` 换成你的 SSH 标签页名称。若出现审批，确认后执行。

> 在 `staging` SSH 标签页执行 `pwd`，然后告诉我结果。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/ssh-command-demo.png">
  <img src="https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/ssh-command-demo.gif" alt="用户在 AI Tools 发出指令，Tabby 在 staging 的 SSH Shell 执行 ./check-health，读回并报告 HTTP 200。" width="1080">
</picture>

*实录通过 Tabby 的真实 SSH 连接在回环测试服务器上执行 `./check-health`。侧栏使用本地测试后端，从 Shell 读回 HTTP 200 并报告结果。*

</details>

## 快速开始

1. 在 [Tabby](https://github.com/Eugeny/tabby) 打开 **设置 → 插件**，安装 `tabby-ai-tools` 后重启。
2. 点击机器人图标打开 **AI Tools**。选择已有连接，或在 **设置 → AI Tools → 连接与模型** 中添加。任务运行时，设置页的 AI Tools 图标会缓慢闪蓝，并显示一个状态圆点。
3. 打开需要使用的终端，在侧栏描述任务，按 **Ctrl+Enter** 或 **Cmd+Enter** 发送。
4. 侧栏空闲时，点击顶部的 **新会话** 开始新对话。输入 `/resume` 可回到之前的会话。

## 主要功能

- **操作本地和 SSH 终端。** 可以使用单个终端，也可以跨多个标签页或分屏协作。直接说 `tab2` 即可指定当前窗口的第二个标签页，分屏只算一个标签。侧栏按需自动绑定并读取指定窗格。勾选 tmux 时，手动 SSH 登录后可通过原窗格在目标机上启动 tmux。关闭 tmux 时，同一任务在命令之间保持输入锁，提交新命令前会清除可识别的 Shell 提示符后尚未发送的文字。 [终端输出](docs/guide.md#终端输出与远程环境)
- **与正在运行的程序交互。** 指定标签页后，可以向当前程序直接发送文本、回车和方向键，也支持在本地终端手动 `ssh` 登录后启动的远程 Codex。AI 控制终端输入时，标签上的小机器人会缓慢闪蓝，释放后消失。可以设置只读或操作审批，点击「停止」中断 AI 回合，点击「释放」取回终端输入权。 [终端控制](docs/guide.md#标签访问与终端控制)
- **通过已有 SSH 会话传文件。** 粘贴或拖入文件、截图后可让 AI 上传，也可以让它从远端下载文件。目标标签页显示进度，插件用 SHA-256 校验传输结果。 [文件传输](docs/attachments.md)
- **把截图和文件发给模型。** 在侧栏输入区粘贴或拖入文件，支持的附件默认勾选随消息发送。图片发出后移到对应消息，可从会话历史点开查看。可发送的格式取决于当前连接和模型。 [模型附件](docs/attachments.md#send-attachments-to-the-sidebar-model)
- **按任务难度自动选模。** 可选用独立模型判断新任务难度，再交给简单、中等或困难档对应的连接和模型执行。 [任务分配](docs/guide.md#按任务难度自动选模)
- **录制并复用工作流。** 用 `/remember` 开始录制命令和验证步骤，完成后设置别名，下次直接发送 `/check-app` 之类的命令。流程可执行预设检查，也能在需要时交给 AI 判断。 [工作流](docs/task-workflows.md)
- **断线后继续运行。** 保持消息框上方的 **tmux** 处于勾选状态。macOS 会额外检查 Homebrew 的两个常用安装目录。目标主机没有 tmux 时沿用原 Shell。用同一账号连回原主机后，打开 **tmux 任务** 即可查看进度。插件读回并保存任务结果后会自动关闭专用会话，重启恢复时也会清理已完成的任务。[使用与恢复](docs/guide.md#tmux-tasks)
- **设置定时 AI 任务。** 在对话中说明执行时间、检查目标和异常处理规则，支持单次、按间隔或每日执行。用输入框上方的 **定时任务** 或 `/schedules` 查看记录、暂停任务或处理审批。任务在 Tabby 打开时运行。 [定时任务](docs/scheduled-tasks.md)
- **查看记录并恢复会话。** 在目标终端内查看 AI 提交的命令，也可展开工具调用查看详情。AI 向交互式 Shell 提交的命令以空格开头，包括通过 SSH 直接发送的命令。在 zsh 中启用 `HIST_IGNORE_SPACE` 可过滤这类历史记录。给运行中程序的回答保留原文。用 `/resume` 恢复当前目录的历史会话，或开启可搜索的任务终端日志。 [终端控制](docs/guide.md#标签访问与终端控制) · [终端日志](docs/terminal-logs.md)
- **边看方案边操作终端。** 在已完成的助手回复上，点击“复制”旁的 **浮窗阅读**。历史会话也可直接打开。阅读窗可在整个 Tabby 工作区拖动、缩放，切换标签或收起侧栏时保留阅读位置。
- **查看多步任务进度。** 模型上报计划后，展开侧栏进度条，查看每一步的验收条件、结果和阻塞原因。目标确认完成后才计入最后一步。[任务计划](docs/guide.md#任务计划与进度)
- **编辑任务报告规则。** 在 **设置 → AI Tools → 通用设置 → 插件规则 · AGENTS.md** 中为所有连接补充规则。报告包含操作结果，只要访问过关键资源就列出记录。只有实际访问了你未直接指明的 Tab，才补充机器访问记录和自主发现的目标。“所有 Tab”也算未指明具体 Tab。请勿将凭据写入规则。[插件规则](docs/guide.md#插件规则与任务报告)
- **查看上下文用量。** 打开侧栏状态详情，查看当前连接上报的 token 数和上下文窗口。API 和 Pi 默认在接近上下文上限时压缩并继续任务。摘要消耗模型额度，可按连接关闭自动压缩。[侧栏状态](docs/guide.md#模型状态与用量) · [上下文压缩](docs/guide.md#pi-与上下文压缩)
- **通过 MCP 接入外部 AI。** 在 AI Tools 设置中启用本地 MCP 服务，兼容的客户端即可读终端输出并向 Tabby 发送输入。 [MCP 配置](docs/mcp.md)

## 模型连接

在侧栏切换连接，切换成功后会保存为下次启动的默认连接。打开「模型与 Thinking」下拉框，或输入 `/model`。点击左栏模型会保留已保存的档位。悬停模型可在右栏查看可用档位，点击档位会同时应用该模型和档位。Grok 或 WorkBuddy 新模型若不支持原档位，请先选择它支持的档位或服务商默认。

侧栏空闲时，输入 `/fast` 切换当前模型的提速模式。也可用 `/fast on` 开启、`/fast off` 关闭、`/fast status` 查看状态。选择仅对当前会话和模型生效。插件按服务商能力申请优先处理、匹配高速版或选择更快的推理线路，可能增加额度消耗或费用。[支持范围](docs/guide.md#fast-提速)

| 连接方式 | 配置 |
| --- | --- |
| **ChatGPT 账号 → Codex CLI** | 安装 Codex CLI，运行 `codex login`，在浏览器用有 Codex 权限的 ChatGPT 账号登录，然后选择 **Codex（本机登录）**。在 **CLI 会话存储** 中可选择 **Tabby 会话（复用系统 Codex 登录）**，沿用已有登录并单独管理 Tabby 会话列表，也可为独立空间生成登录命令。 [Codex 登录说明](https://learn.chatgpt.com/docs/auth#codex-cli) · [ChatGPT 套餐权益](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) |
| **Claude Code 本机登录** | 安装 Claude Code。在 AI Tools 选择 **Tabby 会话（复用本机 Claude Code 登录）**，或为独立空间生成官方登录命令。保存空间后空闲重连。 [Claude Code 配置](docs/claude-code.md) |
| **Antigravity 本机登录** | 安装 Google Antigravity CLI，在本机运行 `agy acp --login` 后选择 **Antigravity（本机登录）**。CLI 路径留空可自动查找，模型和推理强度留空则使用 CLI 默认值。 [Antigravity 配置](docs/antigravity.md) |
| **Grok 本机登录** | 安装 [Grok Build](https://x.ai/cli)，在本机终端执行 `grok login`，然后选择 **Grok（本机登录）**。模型和推理强度留空时沿用 CLI 默认值。[Grok 使用说明](docs/guide.md#grok-本机连接) |
| **WorkBuddy 本机登录** | 安装 WorkBuddy Code CLI（`codebuddy` / `cbc`）后选择 **WorkBuddy（本机登录）**。需要登录时，在 Tabby 打开的终端中使用官方 CLI 登录，然后点击 **检查登录并重连**。定时任务使用支持调度的连接。 [WorkBuddy 配置](docs/workbuddy.md) |
| **OpenAI、DeepSeek、GLM、Claude API** | 在 AI Tools 添加对应供应商，填写 API Key 和模型 ID。 |
| **Kimi、阿里云 Coding Plan 或自定义服务** | 选择供应商预设，或填写自定义服务地址和模型。自定义地址支持 HTTPS 和 HTTP，请仅在可信网络中使用 HTTP。 [Coding Plan 配置](docs/coding-plans.md) · [Pi 和自定义连接](docs/pi.md) |

Windows 上的默认 Codex 连接会在后台复查本机已安装版本，确认新版可启动后在空闲时切换。打开**状态 → Codex CLI 探测**可查看当前运行版本、候选路径与探测结果。 [Windows CLI 发现](docs/guide.md#codex-cli-发现与更新)

Codex 或 Claude Code 使用共享登录时，侧栏只列出当前 Tabby 空间的会话。原生对话也可能出现在对应 CLI 的历史记录里。 [会话空间](docs/instructions-sessions.md)

**1.6.1 修复。** 直接向本地或 SSH 终端提交 Shell 命令时，终端和命令预览都会保留前导空格。要让 zsh 从历史记录中过滤这些命令，可在目标 Shell 中运行 `setopt HIST_IGNORE_SPACE`。[1.6.1 版本说明](docs/releases/1.6.1.md)

**1.6.0 更新。** 在本机运行 `grok login`，选择 **Grok（本机登录）** 即可在侧栏使用 Grok Build。使用任一侧栏连接时，都可以说“读取 tab2”来指定当前窗口的第二个标签。若该标签有多个分屏，请先指定窗格。[1.6.0 版本说明](docs/releases/1.6.0.md)

**1.5.1 更新。** 用浮窗阅读已完成的回复，切换终端时也能对照操作。API 和 Pi 任务默认自动压缩上下文并继续。关闭 tmux 后，同一任务在两条命令之间仍保留终端输入权。[1.5.1 版本说明](docs/releases/1.5.1.md)

**1.5.0 更新。** 展开侧栏任务计划，查看已通过的检查和阻塞原因。在设置中编辑插件共享规则。即使只访问了你指定的 Tab，报告也会列出实际使用的关键资源。[1.5.0 版本说明](docs/releases/1.5.0.md)

**1.4.2 更新。** 支持的模型可用 `/fast` 提速。侧栏可以直接读取其他标签页或分屏，无需切换焦点。任务结束并关闭专用 tmux 会话后，仍可按任务 ID 查询结果。[1.4.2 版本说明](docs/releases/1.4.2.md)

**1.4.1 更新。** 可向指定终端里运行的程序发送文本和按键，包括手动 SSH 登录后的远程程序。侧栏复选框简写为 **tmux**。macOS 图形界面的 PATH 缺少 Homebrew 时，插件也能找到常用目录下的 tmux。[1.4.1 版本说明](docs/releases/1.4.1.md)

**1.4.0 新功能。** 在原终端查看任务进度，拖动分割线调整面板高度。断线后，可在核验主机和账号后继续操作 tmux 任务。[1.4.0 版本说明](docs/releases/1.4.0.md)

**1.3.2 修复。** Codex 断线后发送消息会先恢复已保存的会话。恢复失败或上一回合仍在运行时，Tabby 会保留草稿。Codex 账号路由查询遇到指定超时会重试一次。 [版本说明](docs/releases/1.3.2.md)

1.3.1 支持 WorkBuddy 本机 CLI 登录、用已有 Codex 或 Claude Code 登录管理独立的 Tabby 会话列表，以及在目标分屏查看 AI 提交的命令。 [1.3.1 版本说明](docs/releases/1.3.1.md)

[界面示意图](https://raw.githubusercontent.com/Hanlen/tabby-ai-tools/main/docs/assets/overview.png?v=1.6.1) · [开发说明](docs/development.md)

## 许可证

Tabby AI Tools 采用 [MIT + NO CLAUDE 许可证（MITNC-1.0）](LICENSE)。除第 2 条列明的 Anthropic 等主体外，其他人可按许可条款商用、修改和再分发。再分发本项目或衍生作品时，须保留规定的声明及第 2 条的限制。

根据第 2(c) 条，独立用户可为自身目的自行选择工具，包括 Claude Code。Anthropic 不因此获得本项目的任何权利。第三方组件沿用各自的许可证。
