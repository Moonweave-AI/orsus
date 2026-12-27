# Orsus

English | [中文](README.zh.md)

<div align="center">
  <a href="https://github.com/Moonweave-AI/orsus">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/hero-light.svg" />
      <img alt="Orsus — A language for coordinated intelligence." src="docs/assets/readme/hero-dark.svg" width="100%" />
    </picture>
  </a>

  <h3>A desktop and Web workspace where you and your agents share conversations, projects, pages and memory, and you decide what an agent may do.</h3>

  <p>
    <a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.5"><img src="https://img.shields.io/badge/Pre--release-v0.2.0--beta.5-7c6ae6?style=flat-square&logo=github&logoColor=white" alt="Pre-release v0.2.0-beta.5" /></a>
    <a href="#download"><img src="https://img.shields.io/badge/Platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-1c1b20?style=flat-square" alt="Runs on macOS, Windows and Linux" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-18181b?style=flat-square" alt="MIT License" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/discussions"><img src="https://img.shields.io/badge/Discussions-27272a?style=flat-square&logo=github&logoColor=white" alt="GitHub Discussions" /></a>
  </p>

  <p>
    <a href="https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-arm64.dmg"><img src="https://img.shields.io/badge/Download-macOS-6b57d9?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS (Apple silicon)" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-x64.exe"><img src="https://img.shields.io/badge/Download-Windows-6b57d9?style=for-the-badge" alt="Download for Windows (x64)" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.AppImage"><img src="https://img.shields.io/badge/Download-Linux-6b57d9?style=for-the-badge&logo=linux&logoColor=white" alt="Download for Linux (x64 AppImage)" /></a>
  </p>

  <p><a href="#download">Download</a> · <a href="#what-orsus-does">Features</a> · <a href="#run">Quick start</a> · <a href="#build-on-orsus">Build from source</a></p>

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/app-home-dark.webp" />
    <img src="docs/assets/readme/app-home-light.webp" alt="Orsus Home with the message box, current work and the workspace sidebar" width="100%" />
  </picture>
</div>

> **Developer preview.** The downloads are the `v0.2.0-beta.5` pre-release. Read the [Safety Notice](SAFETY.md) before you give an agent access to files or devices.

## What Orsus does <a id="what-orsus-does"></a>

Every recording below is silent and comes from the running app with demo data. A scripted model and stand-in command-line agents give the answers, so the pace of a real model differs. Select a recording to open a still image.

<table>
<tr>
<td width="50%" valign="top">
<h3>Work sessions</h3>
<p>Ask at Home and follow every step, tool call and result in one session. Side chats sit next to it.</p>
<a href="docs/assets/readme/sessions.png"><img src="docs/assets/readme/sessions.webp" alt="A work session showing the agent's steps, its answer and the changed lines of a file" width="100%" /></a>
</td>
<td width="50%" valign="top">
<h3>Messages</h3>
<p>Talk with people and agents, mention them, share files and attach work sessions.</p>
<a href="docs/assets/readme/messages.png"><img src="docs/assets/readme/messages.webp" alt="A conversation in Messages where an agent is mentioned and replies" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3>Agent cluster and CLI agents</h3>
<p>Call Claude Code, Codex and other command-line agents from a session with <code>@</code>, watch each worker and read its result.</p>
<a href="docs/assets/readme/cli-agents.png"><img src="docs/assets/readme/cli-agents.webp" alt="A session with two command-line agent workers and the list that shows how far each one is" width="100%" /></a>
</td>
<td width="50%" valign="top">
<h3>Automations</h3>
<p>Run an agent on a schedule or an event. Describe it in chat or fill in the rule, then read its run history.</p>
<a href="docs/assets/readme/automations.png"><img src="docs/assets/readme/automations.webp" alt="An automation rule with its schedule, agent step and run history" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3>Projects, goals and calendar</h3>
<p>Plan tasks in lists, boards and timelines, track goals and see dates on the calendar.</p>
<a href="docs/assets/readme/work.png"><img src="docs/assets/readme/work.webp" alt="Switching between a project board, its timeline, a goal and the calendar" width="100%" /></a>
</td>
<td width="50%" valign="top">
<h3>Pages and databases</h3>
<p>Write block pages. Databases have typed columns and table, board, gallery, calendar, timeline and chart views.</p>
<a href="docs/assets/readme/pages.png"><img src="docs/assets/readme/pages.webp" alt="Opening a database page and switching it from table to board and calendar view" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3>Memory map</h3>
<p>See people, projects, documents and topics that Orsus remembers and how they relate. Correct or forget facts.</p>
<a href="docs/assets/readme/memory-map.png"><img src="docs/assets/readme/memory-map.webp" alt="The memory map with linked people, projects and topics, and one item opened" width="100%" /></a>
</td>
<td width="50%" valign="top">
<h3>Computer use</h3>
<p>Let an agent work in a browser tab, on your desktop or on its own computer. Watch, take over or stop it.</p>
<a href="docs/assets/readme/computer-use.png"><img src="docs/assets/readme/computer-use.webp" alt="An agent operating a web page while the control bar shows its current step" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3>Plugins</h3>
<p>Connect apps and MCP servers and add skills. Each app shows the operations it offers before you connect.</p>
<a href="docs/assets/readme/plugins.png"><img src="docs/assets/readme/plugins.webp" alt="Searching the plugin directory and opening an app with its list of operations" width="100%" /></a>
</td>
<td width="50%" valign="top">
<h3>Devices</h3>
<p>Choose where a session runs: this computer, an agent computer in a container, or a host over SSH.</p>
<a href="docs/assets/readme/devices.png"><img src="docs/assets/readme/devices.webp" alt="Giving a new session an agent computer in the device menu" width="100%" /></a>
</td>
</tr>
</table>

## Works with

Connections use your own account or server. Most writes and sends ask for your approval by default. The full list is in the [connection guide](packages/experimental/integration-apps/README.md).

<p align="center">
  <b>Apps and services</b><br />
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
  <b>Editors</b><br />
  <img src="https://img.shields.io/badge/VS%20Code-3f3f46?style=flat-square" alt="VS Code" />
  <img src="https://img.shields.io/badge/JetBrains-3f3f46?style=flat-square&logo=jetbrains&logoColor=white" alt="JetBrains" />
  <img src="https://img.shields.io/badge/Neovim-3f3f46?style=flat-square&logo=neovim&logoColor=white" alt="Neovim" />
</p>

<p align="center">
  <b>Model providers</b><br />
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
  <b>Command-line agents</b><br />
  <img src="https://img.shields.io/badge/Claude%20Code-3f3f46?style=flat-square&logo=claude&logoColor=white" alt="Claude Code" />
  <img src="https://img.shields.io/badge/Codex-3f3f46?style=flat-square" alt="Codex" />
  <img src="https://img.shields.io/badge/Gemini%20CLI-3f3f46?style=flat-square&logo=googlegemini&logoColor=white" alt="Gemini CLI" />
  <img src="https://img.shields.io/badge/Cursor-3f3f46?style=flat-square&logo=cursor&logoColor=white" alt="Cursor" />
  <img src="https://img.shields.io/badge/GitHub%20Copilot-3f3f46?style=flat-square&logo=githubcopilot&logoColor=white" alt="GitHub Copilot" />
</p>

## Models and command-line agents

Add a provider under **Settings → Models**. See the [provider guide](docs/user/guide/providers.md).

| Route | What you can use |
| --- | --- |
| **DeepSeek** | Official API with an API key, or a DeepSeek account sign-in. |
| **Built-in provider catalog** | OpenAI, Anthropic, Google, Google Vertex, Azure, Amazon Bedrock, Mistral, xAI, Groq, OpenRouter, Together, Fireworks, Cerebras, Hugging Face, NVIDIA, Moonshot AI, MiniMax, Z.ai, Qwen Token Plan and others. |
| **Your own endpoint** | A server that speaks OpenAI Chat Completions, OpenAI Responses or Anthropic Messages, including a local one. |

Orsus looks for these agents on your computer. Install and sign in to the ones you want, then type `@` in a work session and pick one. Each runs as its own vendor tool, under that vendor's account and terms.

<table>
<tr><td align="center">Claude Code<br /><code>claude</code></td><td align="center">Codex<br /><code>codex</code></td><td align="center">Gemini CLI<br /><code>gemini</code></td><td align="center">Antigravity<br /><code>agy</code></td><td align="center">OpenCode<br /><code>opencode</code></td><td align="center">Cursor<br /><code>cursor-agent</code></td></tr>
<tr><td align="center">Grok<br /><code>grok</code></td><td align="center">GitHub Copilot<br /><code>copilot</code></td><td align="center">Qwen Code<br /><code>qwen</code></td><td align="center">Kimi<br /><code>kimi</code></td><td align="center">Goose<br /><code>goose</code></td><td align="center">Amp<br /><code>amp</code></td></tr>
<tr><td align="center">Cline<br /><code>cline</code></td><td align="center">Auggie<br /><code>auggie</code></td><td align="center">Crush<br /><code>crush</code></td><td align="center">Droid<br /><code>droid</code></td><td align="center">Pi<br /><code>pi</code></td><td align="center">Aider<br /><code>aider</code></td></tr>
</table>

## Download <a id="download"></a>

Installers and archives for six targets are published with [`v0.2.0-beta.5`](https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.5). Check each file against [`SHA256SUMS.txt`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/SHA256SUMS.txt).

| Platform | Architecture | Packages |
| --- | --- | --- |
| **macOS** | Apple silicon (`arm64`) | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-arm64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-arm64.zip) |
| **macOS** | Intel (`x64`) | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-x64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-x64.zip) |
| **Windows** | `x64` | [`.exe` installer](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-x64.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-x64.zip) |
| **Windows** | `arm64` | [`.exe` installer](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-arm64.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-arm64.zip) |
| **Linux** | `x64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.tar.gz) |
| **Linux** | `arm64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-arm64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-arm64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-arm64.tar.gz) |

> **Note:** Pre-release builds may not be code-signed. On macOS, if the first launch is blocked, choose **Open Anyway** under **System Settings → Privacy & Security**. On Windows, choose **More info → Run anyway** in SmartScreen. On macOS, computer use also needs the Screen Recording and Accessibility permissions; you grant them yourself.

## Quick start <a id="run"></a>

1. Install Orsus from the table above and open it.
2. Under **Settings → Models**, add a model provider and its key.
3. On **Home**, type a question and press <kbd>Enter</kbd>. The work opens as a session you can return to.
4. Add what you need next: an app under **More → Plugins**, a schedule under **More → Automations**, or a device for the session.

Without the desktop app, run the Web UI from source as shown in [Build from source](#run-from-source). It listens on `http://127.0.0.1:3080`. The [Web UI Guide](docs/user/guide/index.md) covers workspace setup.

## How Orsus works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/architecture-dark.svg" />
    <img src="docs/assets/readme/architecture-light.svg" alt="Desktop, Web, command line and SDKs connect to one plugin-based Host whose agent loop uses models, tools, memory and approvals and writes the session log" width="100%" />
  </picture>
</p>

Each capability is a [Cordis](https://github.com/cordiverse/cordis) plugin, and profiles choose which plugins run. The session log is append-only, so what a model saw can be rebuilt and replayed. The [Architecture](docs/architecture.md) page describes the full layout.

## Build from source <a id="build-on-orsus"></a>

<a id="run-from-source"></a>You need Node.js `^22.19` or `>=24` and pnpm 11.

```sh
git clone https://github.com/Moonweave-AI/orsus.git
cd orsus
pnpm install
pnpm run build
pnpm orsus web
```

`pnpm run dev:web` rebuilds the client while you edit, `pnpm run dev:desktop` starts the Electron app, and `make help` lists the shortcuts.

| Read | For |
| --- | --- |
| [Web UI Guide](docs/user/guide/index.md) | Daily use, model providers and sessions |
| [Development Guide](docs/development.md) | Repository layout, builds and local workflows |
| [Cordis Primer](docs/cordis-primer.md) | Plugins, services, effects and profile overlays |
| [Testing Policy](docs/testing.md) | Unit tests, recorded sessions and end-to-end tests |
| [Agent Instructions](AGENTS.md) | Rules for coding agents in this repository |

## Packages

The source is a pnpm workspace. The [package index](packages/README.md) lists every group.

| Group | Contents |
| --- | --- |
| [`core/`](packages/core/README.md) | Agent loop, sessions and tools |
| [`llm/`](packages/llm/README.md) | Model providers |
| [`subagent/`](packages/subagent/README.md) | Delegated agents and command-line agents |
| [`experimental/`](packages/experimental/README.md) | Messages, projects, pages, memory, automations, apps and computer use |
| [`client/`](packages/client/README.md) | Web and desktop interface |
| [`shell/`](packages/shell/README.md), [`fs/`](packages/fs/README.md), [`terminal/`](packages/terminal/README.md), [`ssh/`](packages/ssh/README.md) | Commands, files, terminals and remote hosts |
| [`sandbox/`](packages/sandbox/README.md), [`interaction/`](packages/interaction/README.md) | Process confinement and approvals |
| [`sdk/`](packages/sdk/README.md), [`acp/`](packages/acp/README.md), [`mcp/`](packages/mcp/README.md) | SDK protocol, Agent Client Protocol and Model Context Protocol |

## Privacy and safety

- **Where your data is.** Sessions, settings and memory are kept in the Orsus home folder on the computer that runs Orsus (`~/.orsus` unless `ORSUS_HOME` names another).
- **Keys.** Saved API keys go into a private file there, or into the operating system keychain if you configure it. Agent tools run as your operating system user, so the file does not hide keys from them.
- **What leaves your computer.** Model requests go to the provider you choose, and connected apps receive the requests you allow.
- **Session log upload.** With the official DeepSeek API, the session log is also sent along with model requests. It is on by default; turn it off under **Settings → General → Upload Session Log when using the official model API**.
- **Telemetry.** OpenTelemetry export runs only when a collector address is configured. `ORSUS_TELEMETRY_MODE=DISABLED` turns session export off.
- **Limits.** Approvals and the sandbox lower risk but do not guarantee isolation. Orsus has not had a security audit. Read the [Safety Notice](SAFETY.md).

## Contributing and community

- Ask questions and share plugins in [GitHub Discussions](https://github.com/Moonweave-AI/orsus/discussions); report bugs and request features in [GitHub Issues](https://github.com/Moonweave-AI/orsus/issues).
- Follow [CONTRIBUTING.md](CONTRIBUTING.md) when you open a pull request or publish a community plugin, and the [Brand Guidelines](BRAND_GUIDELINES.md) when you use the name or logo.

## References and Upstream Attribution

> **Upstream Root Project Notice (`DSH` / DeepSeek Harness):** Orsus is developed and maintained by **Moonweave AI** (`https://github.com/Moonweave-AI/orsus`). This project was originally derived from and references **DSH (DeepSeek Harness)** as its foundational upstream root project. All `dsh` / `DeepSeek Harness` materials—including upstream documentation, Discord communities, group surveys, WeCom groups, WeChat official accounts, and any QR codes found in historical or upstream references—belong exclusively to **DeepSeek Harness (DSH)** and are **not** official accounts, communities, or assets of Moonweave AI or Orsus.

- **DeepSeek Harness (`DSH`)**: Foundational upstream open-source agent harness root project referenced during Orsus's architecture and evolution.
- **Cordis**: Spatiotemporal plugin framework ([cordiverse/cordis](https://github.com/cordiverse/cordis)) and its design paper [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512).

## License

Orsus is released under the [MIT License](LICENSE). Third-party dependencies and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The MIT License does not cover every picture. The 40 anime character faces follow characters whose names and designs belong to their owners, and no license for those characters is asserted here. Review rights before you distribute them. See the [avatar artwork note](packages/client/ui-primitives/src/avatar/AVATAR-LICENSE.md).
