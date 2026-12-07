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
    <a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.1.0-beta.1"><img src="https://img.shields.io/badge/Release-v0.1.0--beta.1-7c6ae6?style=flat-square&logo=github" alt="Release v0.1.0-beta.1" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/releases"><img src="https://img.shields.io/badge/Platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-1c1b20?style=flat-square" alt="支持平台" /></a>
    <a href="docs/architecture.zh.md"><img src="https://img.shields.io/badge/Architecture-Cordis%20All--Plugin-3f3f46?style=flat-square" alt="Cordis 全插件架构" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-18181b?style=flat-square" alt="MIT 许可证" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/discussions"><img src="https://img.shields.io/badge/Discussions-Moonweave--AI%2Forsus-27272a?style=flat-square&logo=github" alt="GitHub Discussions" /></a>
  </p>

  <p>
    <strong>由 Moonweave AI 打造的开源全插件智能体工作区与运行框架。</strong><br />
    <a href="#desktop-downloads">桌面端下载</a> · <a href="#run">快速开始</a> · <a href="#architecture-and-documentation">文档导航</a> · <a href="#references-and-upstream-attribution">参考资料与溯源声明</a>
  </p>
</div>

> **开发者预览版：** Orsus 正处于高速迭代阶段，`1.0` 之前可能引入破坏兼容性的变更。在本地工作区运行智能体之前，请先阅读[安全说明](SAFETY.zh.md)。

## 核心特性

| 能力维度 | 说明 |
| --- | --- |
| **Cordis 全插件内核** | 所有工具、模型提供方、会话存储、前端面板与工作流均为基于 [Cordis](https://github.com/cordiverse/cordis) 的可组合插件，通过 Profile 与 Overlay 声明式装配。 |
| **桌面端、Web 与 CLI 三端统一** | 提供内置 Node/Python/SearXNG 运行时的原生 Electron 桌面应用、支持 `npx` 一键启动的本地 Web UI，以及面向自动化的无头 CLI。 |
| **全平台原生构建发布** | 原生覆盖 6 个系统与芯片架构目标（`macOS`、`Windows`、`Linux` 的 `arm64` 与 `x64`），并在打包阶段执行完整的真实启动冒烟验证。 |
| **持久化会话与隔离执行** | 可重放的追加式会话日志、多工作区隔离、操作系统级进程沙箱，以及原生的多智能体委派与任务编排能力。 |
| **双语言 SDK 与开放扩展** | 同时提供 TypeScript 与 Python SDK，支持自定义插件开发、MCP 工具接入与程序化工作流编排。 |

## 桌面端下载 <a id="desktop-downloads"></a>

覆盖全部 6 个操作系统与芯片架构的预构建安装包与便携归档均发布在 [GitHub Releases (`v0.1.0-beta.1`)](https://github.com/Moonweave-AI/orsus/releases/tag/v0.1.0-beta.1)。下载后可使用 [`SHA256SUMS.txt`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/SHA256SUMS.txt) 校验文件完整性。

| 操作系统 | 芯片架构 | 安装包与归档 |
| --- | --- | --- |
| **macOS** | Apple Silicon (`arm64`) | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-arm64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-arm64-mac.zip) |
| **macOS** | Intel (`x64`) | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-x64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-x64-mac.zip) |
| **Windows** | `x64` | [`.exe` 安装程序](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-win-x64-unsigned.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-win-x64-unsigned.zip) |
| **Windows** | `arm64` | [`.exe` 安装程序](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-win-arm64-unsigned.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-win-arm64-unsigned.zip) |
| **Linux** | `x64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-x64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-x64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-x64.tar.gz) |
| **Linux** | `arm64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-arm64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-arm64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-arm64.tar.gz) |

## 快速开始 <a id="run"></a>

### 通过 `npm` 运行

安装 `Node.js`（`^22.19` 或 `>=24`），直接启动本地 Web UI：

```sh
npx @moonweaveai/orsus web
```

该命令默认会在 `http://127.0.0.1:3080` 启动本地 Web UI 并自动在默认浏览器中打开。通过 SSH 启动时仅打印宿主机 URL 而不会自动打开浏览器，以便由 SSH 客户端或编辑器接管端口转发。传入 `--no-open` 可仅运行后端服务；工作区初始化与日常使用请参阅 [Web UI 指南](docs/user/guide/index.zh.md)。

### 从源码运行 <a id="run-from-source"></a>

克隆仓库、构建产物并启动 Web 或桌面端：

```sh
git clone https://github.com/Moonweave-AI/orsus.git
cd orsus
pnpm install
pnpm run build
pnpm orsus web
```

`pnpm run build` 会一次性构建 Host、Client 与 Web 产物；`pnpm orsus web` 直接复用已构建产物启动而无需重复编译。日常开发可使用 `pnpm run dev:web`（支持前端热重建）或 `pnpm run dev:desktop`，运行 `make help` 可查看对应的 Make 快捷命令。

## 架构与文档导航 <a id="architecture-and-documentation"></a>

| 文档 | 内容说明 |
| --- | --- |
| [Web UI 指南](docs/user/guide/index.zh.md) | 工作区日常使用、模型提供方配置与会话工作流。 |
| [系统架构](docs/architecture.zh.md) | 全插件拓扑结构、包分组规范、智能体循环与能力接缝设计。 |
| [Cordis 入门](docs/cordis-primer.zh.md) | 上下文作用域、副作用管理、服务注册、瀑布流钩子与 YAML 覆盖层。 |
| [开发指南](docs/development.zh.md) | 仓库目录布局、TypeScript 编译面、构建命令与本地开发流程。 |
| [测试策略](docs/testing.zh.md) | 单元测试、覆盖率门禁、录制会话快照与端到端测试规范。 |
| [安全说明](SAFETY.zh.md) | 执行边界、进程沙箱机制与工作区安全注意事项。 |
| [参与贡献](CONTRIBUTING.zh.md) 与 [品牌指南](BRAND_GUIDELINES.zh.md) | Pull Request 规范、代码风格与 Orsus 品牌资产使用说明。 |
| [Agent 开发规范](AGENTS.md) | 面向在本仓库协作的编码智能体的常驻约束与质量门禁。 |

## 社区与贡献

- 欢迎在 [GitHub Discussions](https://github.com/Moonweave-AI/orsus/discussions) 交流使用体验，或通过 [GitHub Issues](https://github.com/Moonweave-AI/orsus/issues) 提交缺陷报告与功能建议。
- 提交 Pull Request 或打包社区插件前，请参阅 [CONTRIBUTING.md](CONTRIBUTING.zh.md)。

## 参考资料与上游溯源声明 <a id="references-and-upstream-attribution"></a>

> **上游根项目声明（`DSH` / DeepSeek Harness）：** Orsus 由 **Moonweave AI**（`https://github.com/Moonweave-AI/orsus`）独立开发与维护。本项目最初基于并参考了 **DSH（DeepSeek Harness）** 这一开源根项目进行演进。上游及历史参考资料中出现的所有 `dsh` / `DeepSeek Harness` 相关资源——包括但不限于其官方文档、Discord 社区、入群问卷、企业微信群、微信公众号及各类二维码——均归 **DeepSeek Harness（DSH）** 所有，**并非** Moonweave AI 或 Orsus 的官方账号、社区或资源。

- **DeepSeek Harness（`DSH`）**：Orsus 架构演进过程中所基于并参考的上游开源智能体框架根项目。
- **Cordis**：时空可组合插件框架（[cordiverse/cordis](https://github.com/cordiverse/cordis)）及其设计论文 [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512)。

## 许可证

Orsus 采用 [MIT 许可证](LICENSE) 开源。第三方依赖及其许可证声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
