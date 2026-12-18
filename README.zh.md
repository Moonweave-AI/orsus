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

  <p>
    <a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.1"><img src="https://img.shields.io/badge/Pre--release-v0.2.0--beta.1-7c6ae6?style=flat-square&logo=github" alt="Pre-release v0.2.0-beta.1" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/releases"><img src="https://img.shields.io/badge/Platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-1c1b20?style=flat-square" alt="Supported Platforms" /></a>
    <a href="docs/architecture.zh.md"><img src="https://img.shields.io/badge/Architecture-Cordis%20All--Plugin-3f3f46?style=flat-square" alt="Cordis All-Plugin Architecture" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-18181b?style=flat-square" alt="MIT License" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/discussions"><img src="https://img.shields.io/badge/Discussions-Moonweave--AI%2Forsus-27272a?style=flat-square&logo=github" alt="GitHub Discussions" /></a>
  </p>

  <h3>人与 AI 智能体协同工作的桌面工作区——既能在你的电脑上干活，也能在它自己的电脑上干活。</h3>

  <p>
    Orsus 的智能体会操作你的应用、在自己的标签页里浏览网页、在自己的虚拟电脑上运行，并记住你告诉它的事。每个敏感步骤都会先等你批准。<br />
    它完全开源，使用你选择的模型，并且全部由插件构成。
  </p>

  <h3><a href="#download">下载 Orsus</a> · <a href="#what-orsus-does">看看它能做什么</a> · <a href="#build-on-orsus">基于 Orsus 开发</a></h3>
</div>

> **预发布版：** Orsus `v0.2.0-beta.1` 是开发者预览版，`1.0` 之前可能出现不兼容的变更。让智能体操作你的电脑或工作区之前，请先阅读[安全说明](SAFETY.zh.md)。

## Orsus 能做什么 <a id="what-orsus-does"></a>

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>在你的屏幕上干活</h3>
      在任意应用中按 <kbd>⌃⌥Space</kbd>，说出或输入任务，就能看到智能体用自己的光标和标注完成工作。移动鼠标即可接管，在输入条上批准有风险的步骤；你忙别的时，输入条会收成一个小的程序坞图标。<a href="docs/subsystems/computer-use.zh.md">电脑操作</a>
    </td>
    <td width="50%" valign="top">
      <h3>教你怎么做</h3>
      问一句"教我怎么……"，Orsus 会在真实的控件上标出带序号的圆圈，但不点击任何东西，让你自己学会这些步骤。<a href="apps/desktop/README.zh.md">桌面应用</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>在自己的标签页里浏览</h3>
      智能体在 Orsus 内属于自己的标签页中打开网页。页面要求输入密码时，智能体会停下来，由你登录，之后它再继续。<a href="docs/subsystems/browser-use.zh.md">浏览器操作</a>
    </td>
    <td width="50%" valign="top">
      <h3>拥有自己的电脑</h3>
      为智能体分配一台运行在 Docker 容器中的桌面。在程序坞里切换桌面、接管某块屏幕，或让它休眠、唤醒、重置、移除。<a href="docs/subsystems/environments.zh.md">智能体电脑</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>记住重要的事</h3>
      orsusMem 会保存每一轮结束的对话，在你离开时提取事实，并在下一次回复之前召回它们。你可以查看每个智能体记住了什么以及原因，更正或遗忘某条事实，处理冲突，并查看过去某天当时已知的内容。<a href="docs/subsystems/memory.zh.md">记忆</a>
    </td>
    <td width="50%" valign="top">
      <h3>让人和智能体一起协作</h3>
      Space 中容纳对话、项目、目标和成员。智能体以成员身份加入并承担各自的角色，它们需要的每一次审批都会进入你的收件箱：<kbd>⌘↵</kbd> 允许，<kbd>D</kbd> 拒绝。<a href="docs/subsystems/org.zh.md">组织</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>使用你选择的模型</h3>
      登录 Orsus，或为托管服务商、兼容 OpenAI 的网关和自建服务器添加你自己的密钥。记忆也可以在小型本地模型上运行。<a href="docs/user/guide/providers.zh.md">模型提供方</a>
    </td>
    <td width="50%" valign="top">
      <h3>默认安全</h3>
      常规操作直接执行，敏感操作先询问，禁止的操作对所有智能体一律拒绝。命令在操作系统沙箱中运行，来自网页的内容会被追踪，无法悄悄左右智能体。<a href="docs/subsystems/approval.zh.md">审批</a>
    </td>
  </tr>
</table>

**同样内置：**语音输入、包含技能与 MCP 服务器的插件市场、定时自动化、内置终端、可回放与检索的持久会话、Web UI 与 CLI，以及 TypeScript 与 Python SDK。完整变更见[发布说明](https://github.com/Moonweave-AI/orsus/releases)。

## 下载 <a id="download"></a>

六个目标平台的安装包与便携压缩包随 [`v0.2.0-beta.1`](https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.1) 一同发布。请用 [`SHA256SUMS.txt`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/SHA256SUMS.txt) 校验每个文件。

| 平台 | 架构 | 安装包 |
| --- | --- | --- |
| **macOS** | Apple Silicon（`arm64`） | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-macos-arm64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-macos-arm64.zip) |
| **macOS** | Intel（`x64`） | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-macos-x64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-macos-x64.zip) |
| **Windows** | `x64` | [`.exe` 安装程序](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-windows-x64.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-windows-x64.zip) |
| **Windows** | `arm64` | [`.exe` 安装程序](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-windows-arm64.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-windows-arm64.zip) |
| **Linux** | `x64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-linux-x64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-linux-x64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-linux-x64.tar.gz) |
| **Linux** | `arm64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-linux-arm64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-linux-arm64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.1/orsus-0.2.0-beta.1-linux-arm64.tar.gz) |

> **注意：**预发布版本可能没有代码签名。在 macOS 上首次打开时，按住 Control 点按 Orsus 并选择**打开**。在 Windows 上，在 SmartScreen 中选择**更多信息 → 仍要运行**。电脑操作需要操作系统的屏幕录制与辅助功能权限，请你自己在系统设置中授予。

<a id="run"></a>更喜欢用浏览器？安装 Node.js `^22.19` 或 `>=24` 后运行 Web UI：

```sh
npx @moonweaveai/orsus web
```

它在 `http://127.0.0.1:3080` 启动并打开默认浏览器。通过 SSH 运行时只打印地址，`--no-open` 则不打开浏览器。工作区设置见 [Web UI 指南](docs/user/guide/index.zh.md)。

## Orsus 如何工作

Orsus 的每项能力都是一个 [Cordis](https://github.com/cordiverse/cordis) 插件。配置档决定运行哪些插件，因此桌面应用、Web UI、CLI 与 SDK 共用同一个 Host 和同一个智能体循环。

```mermaid
flowchart LR
  Desktop[Desktop app] --> Host
  Web[Web UI] --> Host
  CLI[CLI and SDKs] --> Host
  Host[Orsus Host: Cordis plugins] --> Loop[Agent loop]
  Loop --> Tools[Tools: files, shell, browser, computer use, MCP]
  Loop --> Memory[orsusMem memory engine]
  Loop --> Sessions[(Durable session log)]
  Loop --> Models[Model providers]
  Loop --> Approvals[Approvals and sandbox]
```

每个会话都是只追加的日志，模型看到的任何内容都可以重建和回放。记忆、审批与电脑操作挂接在有文档的扩展点上，而不是改动循环本身。完整拓扑见[系统架构](docs/architecture.zh.md)。

## 基于 Orsus 开发 <a id="build-on-orsus"></a>

<a id="run-from-source"></a>克隆仓库、构建一次，然后从源码启动 Web UI 或桌面应用：

```sh
git clone https://github.com/Moonweave-AI/orsus.git
cd orsus
pnpm install
pnpm run build
pnpm orsus web
```

用 `pnpm run dev:web` 实时重建客户端，或用 `pnpm run dev:desktop` 启动 Electron 应用；运行 `make help` 查看对应的快捷命令。

| 文档 | 内容 |
| --- | --- |
| [Web UI 指南](docs/user/guide/index.zh.md) | 工作区日常使用、模型提供方与会话工作流 |
| [系统架构](docs/architecture.zh.md) | 插件拓扑、包分组、智能体循环与能力接缝 |
| [Cordis 入门](docs/cordis-primer.zh.md) | 上下文作用域、副作用、服务、瀑布流钩子与配置档覆盖层 |
| [开发指南](docs/development.zh.md) | 仓库布局、编译面、构建命令与本地工作流 |
| [测试策略](docs/testing.zh.md) | 单元测试、覆盖率门禁、录制会话快照与端到端测试 |
| [安全说明](SAFETY.zh.md) | 执行边界、沙箱与工作区安全 |
| [参与贡献](CONTRIBUTING.zh.md) 与 [品牌指南](BRAND_GUIDELINES.zh.md) | Pull Request 规范、编码标准与品牌使用 |
| [Agent 开发规范](AGENTS.md) | 本仓库中编码智能体遵循的约定与质量门禁 |

## 社区与支持

- 在 [GitHub Discussions](https://github.com/Moonweave-AI/orsus/discussions) 提问和分享插件；在 [GitHub Issues](https://github.com/Moonweave-AI/orsus/issues) 报告缺陷和提出功能建议。
- 提交 Pull Request 或发布社区插件时，请遵循 [CONTRIBUTING.md](CONTRIBUTING.zh.md)。
- 用 `ORSUS_TELEMETRY_MODE=DISABLED` 关闭使用情况遥测；[网络指南](docs/user/guide/network-proxy.zh.md)说明了 Orsus 如何对外连接。

## 参考资料与上游溯源声明 <a id="references-and-upstream-attribution"></a>

> **上游根项目声明（`DSH` / DeepSeek Harness）：** Orsus 由 **Moonweave AI**（`https://github.com/Moonweave-AI/orsus`）独立开发与维护。本项目最初基于并参考了 **DSH（DeepSeek Harness）** 这一开源根项目进行演进。上游及历史参考资料中出现的所有 `dsh` / `DeepSeek Harness` 相关资源——包括但不限于其官方文档、Discord 社区、入群问卷、企业微信群、微信公众号及各类二维码——均归 **DeepSeek Harness（DSH）** 所有，**并非** Moonweave AI 或 Orsus 的官方账号、社区或资源。

- **DeepSeek Harness（`DSH`）**：Orsus 架构演进过程中所基于并参考的上游开源智能体框架根项目。
- **Cordis**：时空可组合插件框架（[cordiverse/cordis](https://github.com/cordiverse/cordis)）及其设计论文 [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512)。

## 许可证

Orsus 采用 [MIT 许可证](LICENSE) 开源。第三方依赖及其许可证声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
