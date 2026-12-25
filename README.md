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

  <p>
    <a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.4"><img src="https://img.shields.io/badge/Pre--release-v0.2.0--beta.4-7c6ae6?style=flat-square&logo=github" alt="Pre-release v0.2.0-beta.4" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/releases"><img src="https://img.shields.io/badge/Platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-1c1b20?style=flat-square" alt="Supported Platforms" /></a>
    <a href="docs/architecture.md"><img src="https://img.shields.io/badge/Architecture-Cordis%20All--Plugin-3f3f46?style=flat-square" alt="Cordis All-Plugin Architecture" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-18181b?style=flat-square" alt="MIT License" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/discussions"><img src="https://img.shields.io/badge/Discussions-Moonweave--AI%2Forsus-27272a?style=flat-square&logo=github" alt="GitHub Discussions" /></a>
  </p>

  <h3>A desktop workspace where people and AI agents work together, on your computer and on their own.</h3>

  <p>
    Orsus agents use your apps, browse in their own tab, run on their own virtual computers, and remember what you tell them. Every sensitive step waits for your approval.<br />
    It is open source, runs the models you choose, and is built entirely from plugins.
  </p>

  <h3><a href="#download">Download Orsus</a> · <a href="#what-orsus-does">See what it does</a> · <a href="#build-on-orsus">Build on Orsus</a></h3>
</div>

> **Pre-release:** Orsus `v0.2.0-beta.4` is a developer preview and may change in breaking ways before `1.0`. Read the [Safety Notice](SAFETY.md) before letting agents act on your computer or workspaces.

## What Orsus does

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Works on your screen</h3>
      Press <kbd>⌃⌥Space</kbd> in any app, say or type a task, and watch the agent work with its own cursor and labels. Move your mouse to take over, approve the risky step from the bar, and let the bar fold into a small dock icon while you work. <a href="docs/subsystems/computer-use.md">Computer use</a>
    </td>
    <td width="50%" valign="top">
      <h3>Shows you how</h3>
      Ask "show me how to …" and Orsus places numbered marks on the real controls without clicking anything, so you learn the steps yourself. <a href="apps/desktop/README.md">Desktop app</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Browses in its own tab</h3>
      Agents open web pages in their own tab inside Orsus. When a page asks for a password, the agent stops, you sign in, and the agent continues. <a href="docs/subsystems/browser-use.md">Browser use</a>
    </td>
    <td width="50%" valign="top">
      <h3>Gets its own computer</h3>
      Give an agent its own desktop in a Docker container. Switch desktops from the dock, take over a screen, and sleep, wake, reset, or remove it. <a href="docs/subsystems/environments.md">Agent computers</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Remembers what matters</h3>
      orsusMem saves every finished conversation turn, extracts facts while you are away, and recalls them before the next reply. See what each agent remembers and why, correct or forget a fact, resolve conflicts, and look at what was known on a past date. <a href="docs/subsystems/memory.md">Memory</a>
    </td>
    <td width="50%" valign="top">
      <h3>Brings people and agents together</h3>
      Spaces hold conversations, projects, goals, and members. Agents join as members with their own roles, and every approval they need lands in your Inbox: <kbd>⌘↵</kbd> to allow, <kbd>D</kbd> to deny. <a href="docs/subsystems/org.md">Organization</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Runs the models you choose</h3>
      Sign in to Orsus, or add your own keys for hosted providers, OpenAI-compatible gateways, and self-hosted servers. Memory can also run on small local models. <a href="docs/user/guide/providers.md">Model providers</a>
    </td>
    <td width="50%" valign="top">
      <h3>Safe by default</h3>
      Routine actions run, sensitive actions ask, and forbidden actions are refused for every agent. Commands run in an OS sandbox, and content from the web is tracked so it cannot quietly steer an agent. <a href="docs/subsystems/approval.md">Approvals</a>
    </td>
  </tr>
</table>

**Also included:** voice input, a plugin market with skills and MCP servers, scheduled automations, a built-in terminal, durable sessions you can replay and search, the Web UI and CLI, and TypeScript and Python SDKs. The [release notes](https://github.com/Moonweave-AI/orsus/releases) list every change.

## Download <a id="download"></a>

Installers and portable archives for six targets are published with [`v0.2.0-beta.4`](https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.4). Check each file against [`SHA256SUMS.txt`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/SHA256SUMS.txt).

| Platform | Architecture | Packages |
| --- | --- | --- |
| **macOS** | Apple Silicon (`arm64`) | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-macos-arm64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-macos-arm64.zip) |
| **macOS** | Intel (`x64`) | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-macos-x64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-macos-x64.zip) |
| **Windows** | `x64` | [`.exe` installer](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-windows-x64.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-windows-x64.zip) |
| **Windows** | `arm64` | [`.exe` installer](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-windows-arm64.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-windows-arm64.zip) |
| **Linux** | `x64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-linux-x64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-linux-x64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-linux-x64.tar.gz) |
| **Linux** | `arm64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-linux-arm64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-linux-arm64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.4/orsus-0.2.0-beta.4-linux-arm64.tar.gz) |

> **Note:** Pre-release builds may not be code-signed. On macOS, Control-click Orsus and choose **Open** the first time. On Windows, choose **More info → Run anyway** in SmartScreen. Computer use asks for the operating system's screen and accessibility permissions; you grant them yourself in System Settings.

<a id="run"></a>Prefer the browser? Run the Web UI with Node.js `^22.19` or `>=24`:

```sh
npx @moonweaveai/orsus web
```

It starts at `http://127.0.0.1:3080` and opens your default browser. Over SSH it prints the URL instead, and `--no-open` keeps it headless. The [Web UI Guide](docs/user/guide/index.md) covers workspace setup.

## How Orsus works

Every capability in Orsus is a [Cordis](https://github.com/cordiverse/cordis) plugin. Profiles choose which plugins run, so the desktop app, the Web UI, the CLI, and the SDKs share one Host and one agent loop.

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

Each session is an append-only log, so anything a model saw can be rebuilt and replayed. Memory, approvals, and computer use attach to documented extension points instead of changing the loop. Read the [Architecture](docs/architecture.md) for the full topology.

## Build on Orsus <a id="build-on-orsus"></a>

<a id="run-from-source"></a>Clone the repository, build once, and launch the Web UI or the desktop app from source:

```sh
git clone https://github.com/Moonweave-AI/orsus.git
cd orsus
pnpm install
pnpm run build
pnpm orsus web
```

Use `pnpm run dev:web` for live client rebuilds or `pnpm run dev:desktop` for the Electron app, and run `make help` for the matching shortcuts.

| Resource | Purpose |
| --- | --- |
| [Web UI Guide](docs/user/guide/index.md) | Everyday workspace use, model providers, and session workflows |
| [Architecture](docs/architecture.md) | Plugin topology, package groups, the agent loop, and capability seams |
| [Cordis Primer](docs/cordis-primer.md) | Context scopes, effects, services, waterfall hooks, and profile overlays |
| [Development Guide](docs/development.md) | Repository layout, compiler faces, build commands, and local workflows |
| [Testing Policy](docs/testing.md) | Unit tests, coverage gates, recorded-session snapshots, and end-to-end tests |
| [Safety Notice](SAFETY.md) | Execution boundaries, sandboxing, and workspace safety |
| [Contributing](CONTRIBUTING.md) and [Brand Guidelines](BRAND_GUIDELINES.md) | Pull request conventions, coding standards, and brand use |
| [Agent Instructions](AGENTS.md) | Conventions and quality gates for coding agents in this repository |

## Community and support

- Ask questions and share plugins in [GitHub Discussions](https://github.com/Moonweave-AI/orsus/discussions); report bugs and request features in [GitHub Issues](https://github.com/Moonweave-AI/orsus/issues).
- Follow [CONTRIBUTING.md](CONTRIBUTING.md) when you open a pull request or publish a community plugin.
- Turn off usage telemetry with `ORSUS_TELEMETRY_MODE=DISABLED`; the [network guide](docs/user/guide/network-proxy.md) explains how Orsus connects out.

## References and Upstream Attribution

> **Upstream Root Project Notice (`DSH` / DeepSeek Harness):** Orsus is developed and maintained by **Moonweave AI** (`https://github.com/Moonweave-AI/orsus`). This project was originally derived from and references **DSH (DeepSeek Harness)** as its foundational upstream root project. All `dsh` / `DeepSeek Harness` materials—including upstream documentation, Discord communities, group surveys, WeCom groups, WeChat official accounts, and any QR codes found in historical or upstream references—belong exclusively to **DeepSeek Harness (DSH)** and are **not** official accounts, communities, or assets of Moonweave AI or Orsus.

- **DeepSeek Harness (`DSH`)**: Foundational upstream open-source agent harness root project referenced during Orsus's architecture and evolution.
- **Cordis**: Spatiotemporal plugin framework ([cordiverse/cordis](https://github.com/cordiverse/cordis)) and its design paper [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512).

## License

Orsus is released under the [MIT License](LICENSE). Third-party dependencies and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
