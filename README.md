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
    <a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.1.0-beta.1"><img src="https://img.shields.io/badge/Release-v0.1.0--beta.1-7c6ae6?style=flat-square&logo=github" alt="Release v0.1.0-beta.1" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/releases"><img src="https://img.shields.io/badge/Platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-1c1b20?style=flat-square" alt="Supported Platforms" /></a>
    <a href="docs/architecture.md"><img src="https://img.shields.io/badge/Architecture-Cordis%20All--Plugin-3f3f46?style=flat-square" alt="Cordis All-Plugin Architecture" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-18181b?style=flat-square" alt="MIT License" /></a>
    <a href="https://github.com/Moonweave-AI/orsus/discussions"><img src="https://img.shields.io/badge/Discussions-Moonweave--AI%2Forsus-27272a?style=flat-square&logo=github" alt="GitHub Discussions" /></a>
  </p>

  <p>
    <strong>An open-source, all-plugin agent workspace and harness by Moonweave AI.</strong><br />
    <a href="#desktop-downloads">Desktop Downloads</a> · <a href="#run">Quick Start</a> · <a href="#architecture-and-documentation">Documentation</a> · <a href="#references-and-upstream-attribution">References &amp; Attribution</a>
  </p>
</div>

> **Developer Preview:** Orsus is iterating rapidly and may introduce breaking changes before `1.0`. Read the [Safety Notice](SAFETY.md) before running agents on local workspaces.

## Highlights

| Capability | Description |
| --- | --- |
| **All-Plugin Cordis Core** | Every tool, model provider, session store, UI panel, and workflow is a hot-composable [Cordis](https://github.com/cordiverse/cordis) plugin declared through profiles and overlays. |
| **Desktop, Web, and CLI** | Run the native Electron desktop app with bundled Node/Python/SearXNG runtimes, serve the local Web UI with `npx`, or automate headless tasks from the CLI. |
| **Cross-Platform Native Releases** | First-class builds for 6 OS and CPU targets (`macOS`, `Windows`, and `Linux` across `arm64` and `x64`) with automated packaged boot verification. |
| **Durable Sessions & Isolation** | Replayable append-only session logs, per-workspace isolation, OS process sandboxing, and native multi-agent delegation and task tracking. |
| **Dual SDKs & Extensibility** | Build custom plugins, MCP integrations, and programmatic orchestrations with both TypeScript and Python SDKs. |

## Desktop Downloads

Prebuilt installers and portable archives for all 6 supported OS and CPU architectures are published on [GitHub Releases (`v0.1.0-beta.1`)](https://github.com/Moonweave-AI/orsus/releases/tag/v0.1.0-beta.1). Verify downloads against [`SHA256SUMS.txt`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/SHA256SUMS.txt).

| Platform | Architecture | Packages |
| --- | --- | --- |
| **macOS** | Apple Silicon (`arm64`) | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-arm64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-arm64-mac.zip) |
| **macOS** | Intel (`x64`) | [`.dmg`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-x64.dmg) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-x64-mac.zip) |
| **Windows** | `x64` | [`.exe` Installer](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-win-x64-unsigned.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-win-x64-unsigned.zip) |
| **Windows** | `arm64` | [`.exe` Installer](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-win-arm64-unsigned.exe) · [`.zip`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-win-arm64-unsigned.zip) |
| **Linux** | `x64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-x64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-x64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-x64.tar.gz) |
| **Linux** | `arm64` | [`.AppImage`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-arm64.AppImage) · [`.deb`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-arm64.deb) · [`.tar.gz`](https://github.com/Moonweave-AI/orsus/releases/download/v0.1.0-beta.1/orsus-0.1.0-beta.1-linux-arm64.tar.gz) |

## Quick Start <a id="run"></a>

### Run from `npm`

Install `Node.js` (`^22.19` or `>=24`), then launch the Web UI directly:

```sh
npx @moonweaveai/orsus web
```

The command starts the local Web UI at `http://127.0.0.1:3080` and opens it in your default browser. Over SSH, it prints the host URL without launching a browser so your SSH client or editor keeps control of port forwarding. Pass `--no-open` to run headless, and see the [Web UI Guide](docs/user/guide/index.md) for workspace setup.

### Run from source

Clone the repository, build workspace artifacts, and launch Web or Desktop:

```sh
git clone https://github.com/Moonweave-AI/orsus.git
cd orsus
pnpm install
pnpm run build
pnpm orsus web
```

`pnpm run build` compiles host, client, and web bundles once; `pnpm orsus web` launches directly from those built artifacts. For active development, use `pnpm run dev:web` (live client rebuilds) or `pnpm run dev:desktop`, and run `make help` to inspect matching Make shortcuts.

## Architecture and Documentation

| Resource | Purpose |
| --- | --- |
| [Web UI Guide](docs/user/guide/index.md) | Everyday workspace usage, model provider configuration, and session workflows. |
| [Architecture](docs/architecture.md) | All-plugin system topology, package groups, agent loop, and capability seams. |
| [Cordis Primer](docs/cordis-primer.md) | Context scopes, effects, services, waterfall hooks, and YAML profile overlays. |
| [Development Guide](docs/development.md) | Repository layout, TypeScript compiler faces, build commands, and local workflows. |
| [Testing Policy](docs/testing.md) | Unit tests, coverage gates, recorded-session snapshots, and end-to-end tests. |
| [Safety Notice](SAFETY.md) | Execution boundaries, sandboxing behavior, and workspace safety guidelines. |
| [Contributing](CONTRIBUTING.md) & [Brand Guidelines](BRAND_GUIDELINES.md) | Pull request conventions, coding standards, and Orsus brand usage rules. |
| [Agent Instructions](AGENTS.md) | Standing conventions and quality gates for coding agents working in this repo. |

## Community and Contributing

- Report bugs, request features, or share plugins in [GitHub Discussions](https://github.com/Moonweave-AI/orsus/discussions) and [GitHub Issues](https://github.com/Moonweave-AI/orsus/issues).
- Follow [CONTRIBUTING.md](CONTRIBUTING.md) when submitting pull requests or packaging community plugins.

## References and Upstream Attribution

> **Upstream Root Project Notice (`DSH` / DeepSeek Harness):** Orsus is developed and maintained by **Moonweave AI** (`https://github.com/Moonweave-AI/orsus`). This project was originally derived from and references **DSH (DeepSeek Harness)** as its foundational upstream root project. All `dsh` / `DeepSeek Harness` materials—including upstream documentation, Discord communities, group surveys, WeCom groups, WeChat official accounts, and any QR codes found in historical or upstream references—belong exclusively to **DeepSeek Harness (DSH)** and are **not** official accounts, communities, or assets of Moonweave AI or Orsus.

- **DeepSeek Harness (`DSH`)**: Foundational upstream open-source agent harness root project referenced during Orsus's architecture and evolution.
- **Cordis**: Spatiotemporal plugin framework ([cordiverse/cordis](https://github.com/cordiverse/cordis)) and its design paper [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512).

## License

Orsus is released under the [MIT License](LICENSE). Third-party dependencies and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
