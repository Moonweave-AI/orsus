# Orsus

[English](README.md) | 中文

<div align="center">
  <a href="https://github.com/Moonweave-AI/orsus">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/hero-light.svg" />
      <img alt="Orsus — A language for coordinated intelligence." src="docs/assets/readme/hero-dark.svg" width="100%" />
    </picture>
  </a>

  <h3>一个桌面端与网页端工作区：你和智能体共用消息、项目、页面与记忆，智能体能做什么由你决定。</h3>

  <p>
    <a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.5"><img src="https://img.shields.io/badge/Pre--release-v0.2.0--beta.5-7c6ae6?style=flat-square&logo=github&logoColor=white" alt="预览版 v0.2.0-beta.5" /></a>
    <a href="#download"><img src="https://img.shields.io/badge/Platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-1c1b20?style=flat-square" alt="支持 macOS、Windows 和 Linux" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-18181b?style=flat-square" alt="MIT 许可证" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/discussions"><img src="https://img.shields.io/badge/Discussions-27272a?style=flat-square&logo=github&logoColor=white" alt="GitHub 讨论区" /></a>
  </p>

  <p>
    <a href="https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-arm64.dmg"><img src="https://img.shields.io/badge/Download-macOS-6b57d9?style=for-the-badge&logo=apple&logoColor=white" alt="下载 macOS 版（Apple 芯片）" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-x64.exe"><img src="https://img.shields.io/badge/Download-Windows-6b57d9?style=for-the-badge" alt="下载 Windows 版（x64）" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.AppImage"><img src="https://img.shields.io/badge/Download-Linux-6b57d9?style=for-the-badge&logo=linux&logoColor=white" alt="下载 Linux 版（x64 AppImage）" /></a>
  </p>

  <p><a href="#download">下载</a> · <a href="#what-orsus-does">功能</a> · <a href="#run">快速开始</a> · <a href="#build-on-orsus">从源码构建</a></p>

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/app-home-dark.webp" />
    <img src="docs/assets/readme/app-home-light.webp" alt="Orsus 首页：输入框、进行中的工作和工作区侧栏" width="100%" />
  </picture>
</div>

> **开发者预览版。** 下载链接指向 `v0.2.0-beta.5` 预览版。授权智能体访问文件或设备前，请阅读[安全说明](SAFETY.zh.md)。

## Orsus 能做什么 <a id="what-orsus-does"></a>

下面的录屏均无声音，录自使用演示数据实际运行的应用。回复来自预设脚本的模型和代替真实程序的命令行智能体，因此速度与真实模型不同。点击可查看静态图。

<table>
<tr>
<td width="50%" valign="top">
<h3>工作会话</h3>
<p>在首页提问，在一个会话里查看每一步、每次工具调用和结果，侧边对话就在旁边。</p>
<a href="docs/assets/readme/sessions.png"><img src="docs/assets/readme/sessions.webp" alt="工作会话中显示智能体的步骤、回答和文件中改动的行" width="100%" /></a>
</td>
<td width="50%" valign="top">
<h3>消息</h3>
<p>与成员和智能体对话，提及对方、分享文件、附上工作会话。</p>
<a href="docs/assets/readme/messages.png"><img src="docs/assets/readme/messages.webp" alt="消息中的一段对话，提及智能体后它作出回复" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3>智能体集群与命令行智能体</h3>
<p>在会话中用 <code>@</code> 调用 Claude Code、Codex 等命令行智能体，查看每个执行者及其结果。</p>
<a href="docs/assets/readme/cli-agents.png"><img src="docs/assets/readme/cli-agents.webp" alt="会话中有两个命令行智能体执行者，列表显示各自的进度" width="100%" /></a>
</td>
<td width="50%" valign="top">
<h3>自动化</h3>
<p>按时间或事件运行智能体。可以在聊天中描述，也可以填写规则，之后查看运行历史。</p>
<a href="docs/assets/readme/automations.png"><img src="docs/assets/readme/automations.webp" alt="一条自动化规则及其时间安排、智能体步骤和运行历史" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3>项目、目标与日历</h3>
<p>用列表、看板和时间线安排任务，跟踪目标，在日历上查看日期。</p>
<a href="docs/assets/readme/work.png"><img src="docs/assets/readme/work.webp" alt="在项目看板、时间线、目标和日历之间切换" width="100%" /></a>
</td>
<td width="50%" valign="top">
<h3>页面与数据库</h3>
<p>用内容块写页面。数据库的列有类型，可用表格、看板、画廊、日历、时间线和图表视图。</p>
<a href="docs/assets/readme/pages.png"><img src="docs/assets/readme/pages.webp" alt="打开数据库页面，从表格视图切换到看板和日历视图" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3>记忆图谱</h3>
<p>查看 Orsus 记住的人物、项目、文档和主题及其关系，纠正或遗忘事实。</p>
<a href="docs/assets/readme/memory-map.png"><img src="docs/assets/readme/memory-map.webp" alt="记忆图谱中相连的人物、项目和主题，并打开其中一项" width="100%" /></a>
</td>
<td width="50%" valign="top">
<h3>电脑操作</h3>
<p>让智能体在浏览器标签页、你的桌面或它自己的电脑上工作，你可以旁观、接管或停止。</p>
<a href="docs/assets/readme/computer-use.png"><img src="docs/assets/readme/computer-use.webp" alt="智能体操作网页，控制条显示当前步骤" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3>插件</h3>
<p>连接应用和 MCP 服务器，添加技能。连接前可以查看每个应用提供的操作。</p>
<a href="docs/assets/readme/plugins.png"><img src="docs/assets/readme/plugins.webp" alt="在插件目录中搜索并打开一个应用，查看操作列表" width="100%" /></a>
</td>
<td width="50%" valign="top">
<h3>设备</h3>
<p>选择会话在哪里运行：这台电脑、容器中的智能体电脑，或通过 SSH 连接的主机。</p>
<a href="docs/assets/readme/devices.png"><img src="docs/assets/readme/devices.webp" alt="在设备菜单中为新会话添加智能体电脑" width="100%" /></a>
</td>
</tr>
</table>

## 可连接的产品

连接使用你自己的账户或服务器。多数写入和发送操作默认需要你批准。完整列表见[连接指南](packages/experimental/integration-apps/README.zh.md)。

<p align="center">
  <b>应用与服务</b><br />
  <img src="https://img.shields.io/badge/GitHub-3f3f46?style=flat-square&logo=github&logoColor=white" alt="GitHub" />
  <img src="https://img.shields.io/badge/GitLab-3f3f46?style=flat-square&logo=gitlab&logoColor=white" alt="GitLab" />
  <img src="https://img.shields.io/badge/Notion-3f3f46?style=flat-square&logo=notion&logoColor=white" alt="Notion" />
  <img src="https://img.shields.io/badge/Obsidian-3f3f46?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian" />
  <img src="https://img.shields.io/badge/Slack-3f3f46?style=flat-square" alt="Slack" />
  <img src="https://img.shields.io/badge/WeChat%20Official%20Account-3f3f46?style=flat-square&logo=wechat&logoColor=white" alt="WeChat Official Account" />
  <img src="https://img.shields.io/badge/QQ%20Bot-3f3f46?style=flat-square&logo=qq&logoColor=white" alt="QQ Bot" />
  <img src="https://img.shields.io/badge/Feishu-3f3f46?style=flat-square" alt="Feishu" />
  <img src="https://img.shields.io/badge/WeCom-3f3f46?style=flat-square" alt="WeCom" />
  <img src="https://img.shields.io/badge/Telegram-3f3f46?style=flat-square&logo=telegram&logoColor=white" alt="Telegram" />
  <img src="https://img.shields.io/badge/Discord-3f3f46?style=flat-square&logo=discord&logoColor=white" alt="Discord" />
  <img src="https://img.shields.io/badge/Jira-3f3f46?style=flat-square&logo=jira&logoColor=white" alt="Jira" />
  <img src="https://img.shields.io/badge/Linear-3f3f46?style=flat-square&logo=linear&logoColor=white" alt="Linear" />
  <img src="https://img.shields.io/badge/Trello-3f3f46?style=flat-square&logo=trello&logoColor=white" alt="Trello" />
  <img src="https://img.shields.io/badge/Gmail-3f3f46?style=flat-square&logo=gmail&logoColor=white" alt="Gmail" />
  <img src="https://img.shields.io/badge/Google%20Calendar-3f3f46?style=flat-square&logo=googlecalendar&logoColor=white" alt="Google Calendar" />
  <img src="https://img.shields.io/badge/Home%20Assistant-3f3f46?style=flat-square&logo=homeassistant&logoColor=white" alt="Home Assistant" />
  <img src="https://img.shields.io/badge/Zotero-3f3f46?style=flat-square&logo=zotero&logoColor=white" alt="Zotero" />
  <img src="https://img.shields.io/badge/arXiv-3f3f46?style=flat-square&logo=arxiv&logoColor=white" alt="arXiv" />
  <img src="https://img.shields.io/badge/Tailscale-3f3f46?style=flat-square&logo=tailscale&logoColor=white" alt="Tailscale" />
</p>

<p align="center">
  <b>编辑器</b><br />
  <img src="https://img.shields.io/badge/VS%20Code-3f3f46?style=flat-square" alt="VS Code" />
  <img src="https://img.shields.io/badge/JetBrains-3f3f46?style=flat-square&logo=jetbrains&logoColor=white" alt="JetBrains" />
  <img src="https://img.shields.io/badge/Neovim-3f3f46?style=flat-square&logo=neovim&logoColor=white" alt="Neovim" />
</p>

<p align="center">
  <b>模型服务商</b><br />
  <img src="https://img.shields.io/badge/DeepSeek-3f3f46?style=flat-square&logo=deepseek&logoColor=white" alt="DeepSeek" />
  <img src="https://img.shields.io/badge/OpenAI-3f3f46?style=flat-square" alt="OpenAI" />
  <img src="https://img.shields.io/badge/Anthropic-3f3f46?style=flat-square&logo=anthropic&logoColor=white" alt="Anthropic" />
  <img src="https://img.shields.io/badge/Google%20Gemini-3f3f46?style=flat-square&logo=googlegemini&logoColor=white" alt="Google Gemini" />
  <img src="https://img.shields.io/badge/Mistral-3f3f46?style=flat-square&logo=mistralai&logoColor=white" alt="Mistral" />
  <img src="https://img.shields.io/badge/OpenRouter-3f3f46?style=flat-square" alt="OpenRouter" />
  <img src="https://img.shields.io/badge/Amazon%20Bedrock-3f3f46?style=flat-square" alt="Amazon Bedrock" />
  <img src="https://img.shields.io/badge/Ollama-3f3f46?style=flat-square&logo=ollama&logoColor=white" alt="Ollama" />
</p>

<p align="center">
  <b>命令行智能体</b><br />
  <img src="https://img.shields.io/badge/Claude%20Code-3f3f46?style=flat-square&logo=claude&logoColor=white" alt="Claude Code" />
  <img src="https://img.shields.io/badge/Codex-3f3f46?style=flat-square" alt="Codex" />
  <img src="https://img.shields.io/badge/Gemini%20CLI-3f3f46?style=flat-square&logo=googlegemini&logoColor=white" alt="Gemini CLI" />
  <img src="https://img.shields.io/badge/Cursor-3f3f46?style=flat-square&logo=cursor&logoColor=white" alt="Cursor" />
  <img src="https://img.shields.io/badge/GitHub%20Copilot-3f3f46?style=flat-square&logo=githubcopilot&logoColor=white" alt="GitHub Copilot" />
</p>

## 模型与命令行智能体

在**设置 → 模型**中添加服务商。参见[模型服务指南](docs/user/guide/providers.zh.md)。

| 接入方式 | 可以使用什么 |
| --- | --- |
| **DeepSeek** | 使用 API 密钥访问官方 API，或登录 DeepSeek 账户。 |
| **内置服务商目录** | OpenAI、Anthropic、Google、Google Vertex、Azure、Amazon Bedrock、Mistral、xAI、Groq、OpenRouter、Together、Fireworks、Cerebras、Hugging Face、NVIDIA、Moonshot AI、MiniMax、Z.ai、Qwen Token Plan 等。 |
| **自定义端点** | 支持 OpenAI Chat Completions、OpenAI Responses 或 Anthropic Messages 协议的服务器，包括本地服务器。 |

Orsus 会在你的电脑上查找下列智能体。安装并登录需要的工具后，在工作会话中输入 `@` 选择即可。它们以各自厂商的工具运行，使用该厂商的账户并遵守其条款。

<table>
<tr><td align="center">Claude Code<br /><code>claude</code></td><td align="center">Codex<br /><code>codex</code></td><td align="center">Gemini CLI<br /><code>gemini</code></td><td align="center">Antigravity<br /><code>agy</code></td><td align="center">OpenCode<br /><code>opencode</code></td><td align="center">Cursor<br /><code>cursor-agent</code></td></tr>
<tr><td align="center">Grok<br /><code>grok</code></td><td align="center">GitHub Copilot<br /><code>copilot</code></td><td align="center">Qwen Code<br /><code>qwen</code></td><td align="center">Kimi<br /><code>kimi</code></td><td align="center">Goose<br /><code>goose</code></td><td align="center">Amp<br /><code>amp</code></td></tr>
<tr><td align="center">Cline<br /><code>cline</code></td><td align="center">Auggie<br /><code>auggie</code></td><td align="center">Crush<br /><code>crush</code></td><td align="center">Droid<br /><code>droid</code></td><td align="center">Pi<br /><code>pi</code></td><td align="center">Aider<br /><code>aider</code></td></tr>
</table>

## 下载 <a id="download"></a>

覆盖六种平台与架构组合的安装包和压缩包随 [`v0.2.0-beta.5`](https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.5) 发布。请用 [`SHA256SUMS.txt`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/SHA256SUMS.txt) 校验每个文件。

| 平台 | 架构 | 安装包 |
| --- | --- | --- |
| **macOS** | Apple 芯片 (`arm64`) | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-arm64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-arm64.zip) |
| **macOS** | Intel (`x64`) | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-x64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-x64.zip) |
| **Windows** | `x64` | [`.exe` 安装程序](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-x64.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-x64.zip) |
| **Windows** | `arm64` | [`.exe` 安装程序](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-arm64.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-arm64.zip) |
| **Linux** | `x64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.tar.gz) |
| **Linux** | `arm64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-arm64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-arm64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-arm64.tar.gz) |

> **注意：** 预览版可能没有代码签名。在 macOS 上，如果首次启动被拦截，请在**系统设置 → 隐私与安全性**中选择**仍要打开**。在 Windows 上，于 SmartScreen 中选择**更多信息 → 仍要运行**。在 macOS 上，电脑操作功能还需要屏幕录制与辅助功能权限，须由你本人授予。

## 快速开始 <a id="run"></a>

1. 从上表安装并打开 Orsus。
2. 在**设置 → 模型**中添加模型服务商和密钥。
3. 在**首页**输入问题并按<kbd>回车</kbd>。这项工作会作为一个会话打开，之后可以随时回来。
4. 按需继续添加：在**更多 → 插件**中连接应用，在**更多 → 自动化**中设置定时任务，或为会话选择设备。

不使用桌面应用时，可按[从源码构建](#run-from-source)运行网页版，它监听 `http://127.0.0.1:3080`。工作区设置见[网页版指南](docs/user/guide/index.zh.md)。

## Orsus 如何工作

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/architecture-dark.svg" />
    <img src="docs/assets/readme/architecture-light.svg" alt="桌面端、网页端、命令行和 SDK 连接到同一个插件化 Host，其中的智能体循环使用模型、工具、记忆和审批，并写入会话日志" width="100%" />
  </picture>
</p>

每项能力都是一个 [Cordis](https://github.com/cordiverse/cordis) 插件，由配置档案决定运行哪些插件。会话日志只追加不改写，因此模型看到过的内容可以重建和回放。完整结构见[架构文档](docs/architecture.zh.md)。

## 从源码构建 <a id="build-on-orsus"></a>

<a id="run-from-source"></a>需要 Node.js `^22.19` 或 `>=24`，以及 pnpm 11。

```sh
git clone https://github.com/Moonweave-AI/orsus.git
cd orsus
pnpm install
pnpm run build
pnpm orsus web
```

`pnpm run dev:web` 在你编辑时重新构建客户端，`pnpm run dev:desktop` 启动 Electron 应用，`make help` 列出快捷命令。

| 文档 | 内容 |
| --- | --- |
| [网页版指南](docs/user/guide/index.zh.md) | 日常使用、模型服务商和会话 |
| [开发指南](docs/development.zh.md) | 仓库结构、构建与本地流程 |
| [Cordis 入门](docs/cordis-primer.zh.md) | 插件、服务、副作用与配置叠加 |
| [测试规范](docs/testing.zh.md) | 单元测试、会话录制与端到端测试 |
| [智能体守则](AGENTS.md) | 本仓库中编码智能体须遵守的规则 |

## 软件包

源码是一个 pnpm 工作区。全部分组见[软件包索引](packages/README.zh.md)。

| 分组 | 内容 |
| --- | --- |
| [`core/`](packages/core/README.zh.md) | 智能体循环、会话和工具 |
| [`llm/`](packages/llm/README.zh.md) | 模型服务商 |
| [`subagent/`](packages/subagent/README.zh.md) | 委派智能体与命令行智能体 |
| [`experimental/`](packages/experimental/README.zh.md) | 消息、项目、页面、记忆、自动化、应用连接和电脑操作 |
| [`client/`](packages/client/README.zh.md) | 网页端与桌面端界面 |
| [`shell/`](packages/shell/README.zh.md), [`fs/`](packages/fs/README.zh.md), [`terminal/`](packages/terminal/README.zh.md), [`ssh/`](packages/ssh/README.zh.md) | 命令、文件、终端和远程主机 |
| [`sandbox/`](packages/sandbox/README.zh.md), [`interaction/`](packages/interaction/README.zh.md) | 进程限制与审批 |
| [`sdk/`](packages/sdk/README.zh.md), [`acp/`](packages/acp/README.zh.md), [`mcp/`](packages/mcp/README.zh.md) | SDK 协议、Agent Client Protocol 和 Model Context Protocol |

## 隐私与安全

- **数据在哪里。** 会话、设置和记忆保存在运行 Orsus 的电脑上的 Orsus 主目录（默认 `~/.orsus`，可用 `ORSUS_HOME` 指定其他位置）。
- **密钥。** 保存的 API 密钥写入该目录中的私有文件；经过配置后也可存入操作系统钥匙串。智能体工具以你的系统用户身份运行，因此该文件无法对它们隐藏密钥。
- **哪些内容会离开电脑。** 模型请求发送给你选择的服务商，已连接的应用收到你允许的请求。
- **会话日志上传。** 使用 DeepSeek 官方 API 时，会话日志会随模型请求一并发送。此项默认开启，可在**设置 → 通用 → 在使用官方模型 API 时上传 Session Log** 中关闭。
- **遥测。** 只有配置了采集端地址才会进行 OpenTelemetry 导出。`ORSUS_TELEMETRY_MODE=DISABLED` 关闭会话导出。
- **局限。** 审批和沙箱能降低风险，但不保证隔离。Orsus 尚未经过安全审计。请阅读[安全说明](SAFETY.zh.md)。

## 参与贡献与社区

- 在 [GitHub Discussions](https://github.com/Moonweave-AI/orsus/discussions) 提问和分享插件，在 [GitHub Issues](https://github.com/Moonweave-AI/orsus/issues) 报告缺陷和提出需求。
- 提交拉取请求或发布社区插件时遵循 [CONTRIBUTING.md](CONTRIBUTING.zh.md)，使用名称或标识时遵循[品牌指南](BRAND_GUIDELINES.zh.md)。

## 参考与上游归属

> **上游根项目声明（`DSH` / DeepSeek Harness）：** Orsus 由 **Moonweave AI**（`https://github.com/Moonweave-AI/orsus`）独立开发与维护。本项目最初基于并参考了 **DSH（DeepSeek Harness）** 这一开源根项目进行演进。上游及历史参考资料中出现的所有 `dsh` / `DeepSeek Harness` 相关资源——包括但不限于其官方文档、Discord 社区、入群问卷、企业微信群、微信公众号及各类二维码——均归 **DeepSeek Harness（DSH）** 所有，**并非** Moonweave AI 或 Orsus 的官方账号、社区或资源。

- **DeepSeek Harness（`DSH`）**：Orsus 架构演进过程中所基于并参考的上游开源智能体框架根项目。
- **Cordis**：时空可组合插件框架（[cordiverse/cordis](https://github.com/cordiverse/cordis)）及其设计论文 [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512)。

## 许可证

Orsus 以 [MIT 许可证](LICENSE)发布。第三方依赖及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

MIT 许可证并不覆盖所有图片。40 个动漫角色头像参照的角色，其名称与设计归各自权利人所有，本项目不主张这些角色的任何许可。分发前请自行核查权利。详见[头像素材说明](packages/client/ui-primitives/src/avatar/AVATAR-LICENSE.md)。
