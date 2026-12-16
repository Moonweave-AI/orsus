---
description: "Host full-screen computer-use provider (ctx.hostScreen, fullDisplay CUA, ScreenDisplayProvider) with OS-neutral driver seam and macOS ScreenCaptureKit + CGEventTap driver."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-computer-use-host-screen

English | [中文](README.zh.md)

## Summary

`@moonweaveai/orsus-experimental-computer-use-host-screen` provides full-display computer use on the local Host computer (`fullDisplay: true`). It registers a high-priority `scope: 'host'` provider in `ctx.computerUse`, attaches a `ScreenDisplayProvider` to `ctx.screenSession`, and exposes `ctx.hostScreen` (`HostScreenService`) for zero-recapture zoom crops, pre-dispatch accessibility target inspection, held-input cleanup, display reconfiguration tracking, and filtered person-input monitoring. On macOS it drives the extended `dsh-cua-native` Swift helper using `ScreenCaptureKit` PID-tree window exclusion and a listen-only `CGEventTap`.

## Table of Contents

- [Use this package](#use-this-package)
- [Architecture Decision](#architecture-decision)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package when a Host composition needs full-display computer use (`screenshot`, `click`, `drag`, `scroll`, `hover`, `typeText`, `pressKey`, and `annotate` without `appHandle`), automatic exclusion of Orsus Electron windows from screenshots, `AXSecureTextField` pre-dispatch refusal, and non-synthetic person-input monitoring for takeover detection.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-computer-use-host-screen'
  config:
    priority: 10
    syntheticEventTag: '0x4f525355535f4355'
    captureFormat: webp
    captureQuality: 82
    maxCachedFrames: 2
    helperRestartLimit: 1
    requestTimeoutMs: 15000
    graceMs: 3000
```

| Field | Default | Meaning |
|---|---|---|
| `priority` | `10` | Selection priority within `scope: 'host'` in `ctx.computerUse` (wins over `dsh-cua` priority `0`). |
| `syntheticEventTag` | `'0x4f525355535f4355'` | 64-bit hex tag stamped into `kCGEventSourceUserData` on Tier-3 HID events and ignored by the person monitor. |
| `personInputPolicy` | `'takeover-on-input'` | Routine person input handling (`'takeover-on-input'` pauses on movement/keys; `'coexist'` lets person and agent operate simultaneously during background dispatches). |
| `preserveUserFocus` | `true` | Keep the person's foreground window active and restore their physical cursor after any Tier-3 fallback movement. |
| `captureFormat` | `'webp'` | Encoded image format (`'webp'`, `'jpeg'`, or `'png'`) for display captures and zoom crops. |
| `captureQuality` | `82` | Lossy quality (`1`..`100`) applied to WebP and JPEG output. |
| `maxCachedFrames` | `2` | Maximum full-resolution frames retained in memory for zero-recapture zoom crops. |
| `helperRestartLimit` | `1` | Maximum helper restarts after crashes before stopping active screen sessions. |
| `orsusProcessPids` | omitted | Optional explicit Orsus Electron process tree PIDs excluded from display captures. |
| `requestTimeoutMs` | `15000` | Per-operation native helper deadline in milliseconds. |
| `graceMs` | `3000` | Graceful teardown and cancellation acknowledgement budget in milliseconds. |
| `helperPath` | omitted | Optional absolute path overriding the prepared macOS Swift helper executable. |

The plugin requires `computerUse`, `tools`, `systemPrompt`, and `agents` (plus `subprocess` when using the live macOS driver). Unknown keys, relative `helperPath`, malformed hex tags, and out-of-range limits fail at load.

### Using the service

`ctx.hostScreen` exposes `HostScreenService`:

| Method | Purpose |
|---|---|
| `driverCapabilities` | Static platform and feature flags supported by the active `HostScreenDriver`. |
| `listDisplays(signal?)` | Enumerates attached displays with logical point bounds, scale factors, and primary flag. |
| `inspectTarget(x, y, displayId?, signal?)` | Inspects target application identity, AX role/title/bounds, and `isSecureField` at logical display coordinates. |
| `cropLatestFrame(key, rect, options?)` | Crops a region from the cached full-resolution frame (by display id or session key) without recapturing. |
| `subscribePersonInput(handler)` | Streams genuine non-synthetic person pointer and keyboard events (ignoring `syntheticEventTag`). |
| `subscribeDisplayChanges(handler)` | Notifies listeners when displays are added, removed, moved, or resized. |
| `releaseHeldInputs(signal?)` | Releases any mouse buttons or modifier keys left depressed by Tier-3 synthetic sequences. |
| `checkPermissions(signal?)` | Preflights Screen Recording, Accessibility, and Input Monitoring permissions without prompting. |

<a id="architecture-decision"></a>
## Architecture Decision

**Option A over Option B (`trycua` Cua Driver adapters).** This package adopts Option A: extending the local signed macOS Swift helper (`packages/experimental/cua-macos/native/Sources/CuaNative/`) and pairing it with an OS-neutral `HostScreenDriver` seam. Option B (`trycua` Cua Driver adapters) operates external VM/container servers and cannot build a live macOS `SCContentFilter(display:excludingWindows:)` that excludes Orsus's live Electron PID tree (main, host, renderers, and helpers), cannot pair `kCGEventSourceUserData` synthetic event tagging with a `<= 50 ms` local listen-only `CGEventTap`, and does not provide pre-dispatch `AXSecureTextField` refusal.

**Native `CGEventTap` over `uiohook-napi`.** On macOS, `uiohook-napi` does not expose `kCGEventSourceUserData` (`CGEventGetIntegerValueField(event, .eventSourceUserData)`). Without reading that 64-bit tag, Tier-3 synthetic pointer and keyboard events posted by the agent cannot be distinguished from genuine person input and false-trigger takeover pauses. Hosting a listen-only `CGEventTapCreate(.cgSessionEventTap, .headInsertEventTap, .listenOnly, ...)` inside the existing signed Swift helper reads `kCGEventSourceUserData` directly, ignores agent-tagged events, queues only real person input, and adds zero extra native Node addons.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Host-scope priority and app-scoped coexistence.** `computer-use-host-screen` registers in `ctx.computerUse` with `scope: 'host'` and default `priority: 10`, winning Host-bound `cua` dispatch even when `dsh-cua` (`priority: 0`) claimed the tool slot first. Display-scoped operations (`screenshot`, `click`, `drag`, `scroll`, `hover`, `typeText`, `pressKey`, `annotate`, `getCapabilities`) run directly on `HostScreenDriver`, while app-scoped operations (`getApp`, `getState`, or calls carrying `appHandle`) delegate to any lower-priority Host provider such as `dsh-cua`.

**Capture exclusion, safety gating, and 3-tier delivery.** Full-display captures build `SCContentFilter(display:excludingWindows:)` across every window whose `owningApplication.processID` belongs to the Orsus Electron PID tree rather than relying on window sharing type alone. Before every display input dispatch, the provider inspects target metadata, invokes the `cua/before-action` waterfall with target `app`, `role`, `title`, `bounds`, and `isSecureField`, and refuses `typeText` or `setValue` into `AXSecureTextField` controls with `SECURE_FIELD_REFUSED`. Input executes across Tier 1 (Accessibility), Tier 2 (per-process `PIDEventPoster`), and Tier 3 (tagged HID `CGEventPost`), emitting `cua/activity` and persisting `CuaResultMeta`.

**Crash recovery and display changes.** When the native helper crashes, active `working` screen sessions pause immediately, cached frames and display coordinate mappings clear, and the helper restarts at most `helperRestartLimit` times. Unverified in-flight input is never replayed. If crashes exceed `helperRestartLimit`, active screen sessions stop with `helper-crashed`. Display hotplug or resolution changes invalidate cached geometry and pause active `working` screen sessions until the person reviews or resumes.

<a id="further-exploration"></a>
## Further Exploration

- [Screen session](../screen-session/README.md) — full-screen session state machine (`ctx.screenSession`) and `ScreenDisplayProvider` seam.
- [CUA macOS](../cua-macos/README.md) — signed macOS Swift helper and app-scoped desktop provider.
- [Computer use registry](../../computer-use/computer-use/README.md) — target-aware multi-provider registry coordinating `host` and `isolated` providers.

<a id="model-experience"></a>
## Model Experience

### Full-display `cua` tool and prompt guidance

#### What the model sees

The provider registers the `cua` tool with `fullDisplay: true` and contributes a concise `computer-use:host-screen` system prompt section describing display-scoped capture, `screenshot-pixels` coordinates, `intent` declarations, and non-acting `annotate` marks. Persisted `CuaResultMeta` is stripped from model-visible tool text and attached only to session metadata.

#### Token effect

The prompt section adds a fixed short paragraph (~90 tokens). Display screenshots use configured WebP/JPEG encoding projected through `ctx.llm.imageRequestTarget`, and zoom crops operate on cached full-resolution frames without recapturing.

#### KV Cache effect

The `computer-use:host-screen` prompt section is static across turns and preserves cached system prompt prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Windows native execution requires Windows 10 2004 (build 19041) or newer.** `src/drivers/windows/` implements `WDA_EXCLUDEFROMCAPTURE`, DPI scaling, 3-tier UIA/`PostMessageW`/tagged `SendInput`, `WH_MOUSE_LL`/`WH_KEYBOARD_LL` filtering, `IsPassword` refusal, and UIPI elevation detection; older Windows builds fail loudly with `DISPLAY_UNAVAILABLE`.
- **Linux Wayland runs in explicit degraded mode.** `src/drivers/linux/` delivers full capture, XTest, AT-SPI, and XInput2 person monitoring on X11, while Wayland uses XDG Desktop Portals (ScreenCast + PipeWire with `restore_token`, RemoteDesktop, AT-SPI) with `supportsPersonInputMonitor: false` and explicit degraded-mode notices so pause uses the bar, Escape, and keys.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
