# 08 Deployment and release

This chapter covers how everything ships: desktop packages on six targets, native helpers, permissions, images for agent computers, memory models and storage, update channels and rollback.

Read these first:

- `apps/desktop/README.md` and `apps/desktop/packaging/README.md`;
- `apps/desktop/windows-signing/README.md` (required before any Windows packaging or signing);
- `.github/workflows/release-desktop.yml`;
- `docs/upgrade-guide/` and the `orsus-create-upgrade-guide` skill.

## Contents

- [What ships where](#what-ships-where)
- [Desktop targets](#desktop-targets)
- [macOS: signing, entitlements, permissions](#macos-signing-entitlements-permissions)
- [Windows](#windows)
- [Linux](#linux)
- [Native helpers](#native-helpers)
- [Speech models](#speech-models)
- [Agent computer images (DP-1)](#agent-computer-images-dp-1)
- [Container runtime on people's machines](#container-runtime-on-peoples-machines)
- [Memory in deployment](#memory-in-deployment)
- [Release smoke and CI](#release-smoke-and-ci)
- [Channels, rollout and rollback](#channels-rollout-and-rollback)
- [Upgrade guides](#upgrade-guides)

## What ships where

| Piece | Delivered by | Where it runs |
|---|---|---|
| Desktop app with all plugins | `release-desktop.yml` → electron-builder → COS/CDN | Person's machine |
| macOS helper (`orsus-cua-native` today, extended) | Built in the macOS jobs, signed with the app, unpacked from asar | Person's Mac |
| Windows helper (new, if CU-4 chooses native code) | Built in the Windows jobs, signed | Person's PC |
| Linux helper or libraries | Packaged in AppImage, deb and tar.gz | Person's Linux machine |
| Speech recognition models | Pinned manifest; downloaded on first use | Person's machine (`ORSUS_HOME`) |
| Memory local model packs | Existing pinned manifest (`memory-models`) | Person's machine |
| `env-core`, `env-gui` images | Registry (pending Q3) by digest | Person's container runtime |
| Memory PostgreSQL (optional) | Owner-run Compose stack | Owner's server |

## Desktop targets

`release-desktop.yml` builds six targets: macos-arm64, macos-x64, windows-x64, windows-arm64, linux-x64 and linux-arm64. Each new native piece must build on all six, or declare an unsupported platform with a visible reason in Settings.

| Command | Use |
|---|---|
| `pnpm run package:desktop:<mac\|win\|linux>:<arch>:unsigned` | Local packaging test |
| `pnpm run package:desktop:<mac\|win\|linux>:<arch>:dir` | Unpacked app for quick inspection |

## macOS: signing, entitlements, permissions

The packaging config is `apps/desktop/scripts/electron-builder-config.mjs` (the `mac:` block).

- It uses the hardened runtime with `apps/desktop/scripts/macos-entitlements.plist`.
- It has notarization.
- `extendInfo` holds `NSMicrophoneUsageDescription`.

**Add these to `extendInfo`, in the product's voice:**

- `NSScreenCaptureUsageDescription`: Orsus sees your screen only while you use full screen.
- `NSAppleEventsUsageDescription`, only if a helper sends Apple Events.
- `NSSpeechRecognitionUsageDescription`, only if Apple's recognizer is used.

**Entitlements.**

- Keep `com.apple.security.device.audio-input`.
- Screen Recording and Accessibility are TCC permissions, not entitlements; there is no entitlement to request them.
- Input Monitoring is needed only if the monitor taps keyboard events. Prefer a listen-only mouse tap plus keys seen through the bar's own focus where possible, and document the choice.

**Identity.**

- macOS grants TCC permissions to the code signature of the responsible process. Helpers launched by Orsus inherit Orsus's grants when they are signed with the same team and launched as children.
- The development build (`pnpm run dev:desktop`, Electron's own signature) is a different identity from the release build. The owner must grant permissions separately for each, and the first-use sheet must detect this.
- Unsigned test builds (default pending Q4) lose grants on every rebuild. Say so in the acceptance notes.

**Helper signing.**

- Every helper binary is signed with the hardened runtime and the same team, included in notarization, and listed in `asarUnpack`.
- The current `cua-macos` package builds `native/bin/darwin-<arch>/orsus-cua-native` with `pnpm --filter @moonweaveai/orsus-experimental-cua-macos run build:native`. Make the release jobs build and sign it for both architectures. Check how it reaches the app today before changing anything.

**Window levels.** The bar and overlay use the `screen-saver` level and `visibleOnAllWorkspaces` with `visibleOnFullScreen`. Test them over full-screen apps and in Stage Manager.

## Windows

- **Signing.** Follow `apps/desktop/windows-signing/README.md` exactly. The helper is signed like the app.
- **Elevation.** Input from a non-elevated process cannot reach elevated windows (UIPI). Orsus does not ship `uiAccess`, which needs a signed binary in a secure location and a special manifest. Instead, the guard detects elevated targets and asks the person to take over. Document it.
- **Capture.** `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` needs Windows 10 version 2004 or later; declare that minimum in Settings when unsupported.
- **Global shortcuts and hooks.** Test them under the Windows arm64 runner too.

## Linux

**X11.**

- XTest, XInput2, XShm and AT-SPI.
- Declare package dependencies in the deb (`libxtst6`, `libxi6`, `at-spi2-core`).
- The AppImage bundles them or checks at start.

**Wayland.**

- Global shortcuts use the GlobalShortcuts portal, capture uses ScreenCast plus PipeWire, and input uses the RemoteDesktop portal.
- Consent is per session. Store the portal's restore token for persistence where the portal supports it.
- Without a person-input monitor, takeover is triggered by keys and the bar only. Show "Move-to-take-over is not available on Wayland" in Settings.

## Native helpers

- Build helpers in CI for every target. Never commit binaries; the existing `native/bin` layout is filled at build time.
- Add a version handshake: the TypeScript side checks the helper's protocol version (`protocol.schema.json` in `cua-macos/native`) at start and fails loudly on mismatch.
- License: the macOS helper derives from the Cua Driver (`cua-macos/native/LICENSE.cua-driver`, `upstream.json`). Keep the notice in the app's third-party notices, and record upstream versions as vendor policy requires.

## Speech models

- Ship a pinned manifest, like the memory model pack, with:
  - URL;
  - size;
  - SHA-256;
  - license;
  - languages.
- Download into `ORSUS_HOME/models/speech/` on first use, with resume and checksum verification. Remove partial files on failure.
- Settings shows the size before download and offers removal.
- Cloud speech providers need no download and use `ctx.credentials`.

## Agent computer images (DP-1)

- The catalog is in `packages/experimental/environment-images/images/images.json`. Builds are in `build.sh` and `build-local.sh`: buildx multi-platform, digest-pinned parents, Syft SBOMs under `images/sbom/`.
- **Check the catalog digests.** Several per-platform digests in `images.json` follow a sequential hex pattern (for example `sha256:2a1b3c4d5e6f708192a3b4c5…`), which suggests placeholders rather than real build outputs. Before any acceptance on agent computers:
  1. build the images;
  2. push them to the registry (pending Q3; default GHCR, private);
  3. replace every digest with the real one;
  4. regenerate the SBOMs.
  Never ship placeholder digests.
- Images are multi-arch (amd64, arm64). The `env-gui` image must run Xfce, Xvfb, x11vnc, AT-SPI, xdotool, Chromium and LibreOffice under the rootless user, with the egress proxy.
- Add an image CI job, or extend `ci.yml`, that builds `env-core` and `env-gui` on changes to `images/` and runs the existing real-container workstation e2e (`computer-use-env/tests/real-container-workstation-e2e.spec.ts`). Run it on Linux runners with Docker.
- Configure the registry through the `environment-images` Config `registry` field, never with a hardcoded host.

## Container runtime on people's machines

- Orsus does not install a container runtime itself. It detects one (chapter 03, DK-4) and guides installation:

  | Platform | Guidance |
  |---|---|
  | macOS | Docker Desktop or Colima |
  | Windows | Docker Desktop with WSL2 |
  | Linux | Docker Engine, or rootless Podman |

- Apple `container` stays an optional provider on macOS 26 and later on Apple silicon (cross-platform first).
- Agent computers show the real resource cost (CPU, memory, disk) in Settings.

## Memory in deployment

- **Embedded default.**
  - The SQLite store lives under `ORSUS_HOME/memory/agent-memory.sqlite` and migrates the legacy store on first start.
  - Backups go under `ORSUS_HOME/memory/backups/`.
  - Nothing else to deploy.
- **Local model packs.** The `memory-models` pinned manifest and managed `llama.cpp` per target are already in the release smoke. Keep them in sync with MM-7.
- **PostgreSQL (opt-in).**
  - The stack is `memory-system/infra/docker-compose.yml` (`paradedb/paradedb:0.28.0-pg17` on port 5439).
  - Use the initialization and roles scripts in `memory-system/infra/init/`, and `backup.sh` and `restore_with_tombstones.sh`.
  - Document TLS, the non-superuser `memory_app` role and RLS for owners who host it.
  - Settings tests the connection before switching.
- **Remove the legacy store** from the runtime package set (MM-6) with an upgrade guide.

## Release smoke and CI

- Keep `memory-release-matrix.yml` and `apps/desktop/scripts/memory-release-smoke.mjs` green on all six targets.
- Add `apps/desktop/scripts/cua-release-smoke.mjs`, in the same style. It runs against the packaged app with no permissions granted and checks:
  1. the helper binary is present, signed (macOS: `codesign --verify --strict`), and answers the version handshake;
  2. the bar and overlay windows are created hidden;
  3. the global shortcut registers (or reports the conflict);
  4. the permission probe returns a structured status;
  5. the speech manifest parses and points to checksummed files;
  6. no secrets or placeholder digests ship.
- Add the smoke to the release workflow after packaging, before publication, on all six targets.
- Keep the repository gates green: `ci.yml`, coverage, hygiene, doc-sync, snapshots, the i18n gate and upgrade-guide verification.

## Channels, rollout and rollback

- The desktop has a test and a production update environment (`ORSUS_DESKTOP_AUTO_UPDATE_ENV`, `apps/desktop/scripts/desktop-auto-update-environment.mjs`) and a rollback script (`apps/desktop/scripts/desktop-rollback.ts`).
- Release to test first. After the owner's acceptance in the packaged test build, promote to production.
- Full screen and agent computers ship behind their existing Settings switches: off until the person turns them on. Memory is already on. The memory UI change ships with the release that carries MU-3.
- There is one composition. The owner retired the reduced desktop start (`ORSUS_DESKTOP_MINIMAL`) on 2026-12-24.
- **Rollback.** If a release breaks computer use or memory, roll back with the existing script. Session data must stay readable by the previous version: new events are ignorable, or follow the format policy.

## Upgrade guides

Every externally perceptible breaking change gets a guide under `docs/upgrade-guide/v0.1.0-beta.1/<item>/guide.md` immediately, verified by `pnpm run verify-upgrade-guides`. Expected items in this delivery:

| Item | Reason |
|---|---|
| `cua-protocol-display-actions` | `cua` gains `fullDisplay`, `intent` and `annotate`; result metadata changes |
| `computer-takeover-events` | `environment/takeover` generalized as `computer/takeover` |
| `memory-tools-engine` | `memory_recall` and `memory_request_forget` change |
| `memory-legacy-store-removed` | The `memory-sqlite` runtime package is removed |
| `memory-studio-simplified` | Memory page and settings moved |
| `speech-streaming` | `ctx.speechToText` gains streaming |
