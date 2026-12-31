---
description: "Host full-screen computer-use provider (ctx.hostScreen, fullDisplay CUA, ScreenDisplayProvider) with OS-neutral driver seam and macOS ScreenCaptureKit + CGEventTap driver."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-computer-use-host-screen

English | [中文](README.zh.md)

## Summary

`@moonweaveai/orsus-experimental-computer-use-host-screen` provides full-display computer use on the local Host computer (`fullDisplay: true`). It registers a high-priority `scope: 'host'` provider in `ctx.computerUse`, attaches a `ScreenDisplayProvider` to `ctx.screenSession`, and exposes `ctx.hostScreen` (`HostScreenService`) for zero-recapture zoom crops, pre-dispatch accessibility target inspection, held-input cleanup, display reconfiguration tracking, and filtered person-input monitoring. On macOS it drives the extended `orsus-cua-native` Swift helper using `ScreenCaptureKit` PID-tree window exclusion and a listen-only `CGEventTap`.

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
| `priority` | `10` | Selection priority within `scope: 'host'` in `ctx.computerUse` (wins over `orsus-cua` priority `0`). |
| `syntheticEventTag` | `'0x4f525355535f4355'` | 64-bit hex tag stamped into `kCGEventSourceUserData` on Tier-3 HID events and ignored by the person monitor. |
| `personInputPolicy` | `'takeover-on-input'` | `'coexist'` allows background work. Person takeover interrupts active input. Manual pause and stop apply under both policies. |
| `monitorPollIntervalMs` | `20` | Person input polling interval during active work on macOS and Windows. |
| `displayPollIntervalMs` | `500` | Display change checks on Windows and during active macOS sessions without input monitoring permission. Accepts 100–5000 ms. |
| `preserveUserFocus` | `true` | Keep the person's foreground window active and restore their physical cursor after any Tier-3 fallback movement. |
| `captureFormat` | `'webp'` | Encoded image format (`'webp'`, `'jpeg'`, or `'png'`) for display captures and zoom crops. |
| `captureQuality` | `82` | Lossy quality (`1`..`100`) applied to WebP and JPEG output. |
| `maxCachedFrames` | `2` | Maximum full-resolution frames retained in memory for zero-recapture zoom crops. |
| `helperRestartLimit` | `1` | Maximum helper restarts after crashes before stopping active screen sessions. |
| `orsusProcessPids` | omitted | Optional explicit Orsus Electron process tree PIDs excluded from display captures. |
| `textChunkSize` | `16` | UTF-16 code units sent per cancellable Windows `typeText` chunk (`1`..`256`, surrogate pairs preserved). |
| `pointerNoisePx` | `2` | Physical pixel threshold (`0`..`50`) below which pure cursor jitter on Windows is ignored by takeover polling. |
| `windowChangeWaitMs` | `400` | Upper bound in milliseconds (`0`..`5000`) for Windows post-input window-change observation (`0` disables observation). |
| `windowChangeCheckpointsMs` | `[40, 80, 160]` | Increasing millisecond checkpoints (`1`..`5000`, below `windowChangeWaitMs`) sampled for early settled-change exit on Windows. |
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
| `checkPermissions(signal?)` | Preflights Screen Recording, Accessibility, and Input Monitoring without prompting. Only macOS grants these; elsewhere a `false` flag comes with `problem`, the cause and next step. `PERMISSION_DENIED` is raised for a missing macOS permission alone; a locked or unknown session, no display, a protected or changed target, partial input, and a missing or slow helper each have their own code. |

<a id="architecture-decision"></a>
## Architecture Decision

**Option A over Option B (`trycua` Cua Driver adapters).** This package adopts Option A: extending the local signed macOS Swift helper (`packages/experimental/cua-macos/native/Sources/CuaNative/`) and pairing it with an OS-neutral `HostScreenDriver` seam. Option B (`trycua` Cua Driver adapters) operates external VM/container servers and cannot build a live macOS `SCContentFilter(display:excludingWindows:)` that excludes Orsus's live Electron PID tree (main, host, renderers, and helpers), cannot pair `kCGEventSourceUserData` synthetic event tagging with a `<= 50 ms` local listen-only `CGEventTap`, and does not provide pre-dispatch `AXSecureTextField` refusal.

**Native `CGEventTap` over `uiohook-napi`.** On macOS, `uiohook-napi` does not expose `kCGEventSourceUserData` (`CGEventGetIntegerValueField(event, .eventSourceUserData)`). Without reading that 64-bit tag, Tier-3 synthetic pointer and keyboard events posted by the agent cannot be distinguished from genuine person input and false-trigger takeover pauses. Hosting a listen-only `CGEventTapCreate(.cgSessionEventTap, .headInsertEventTap, .listenOnly, ...)` inside the existing signed Swift helper reads `kCGEventSourceUserData` directly, ignores agent-tagged events, queues only real person input, and adds zero extra native Node addons.

<a id="understand-the-implementation"></a>
## Understand the implementation

On macOS the first explicit desktop operation prepares the Swift helper, using a configured binary or a current build when available. Cancelled or failed preparation can be retried. Call `prepareDisplays()` before opening a screen session to refresh display geometry. An idle display subscription starts no helper or polling timer. Sessions on one display keep their own captures until eviction.

An isolated environment without an executable provider receives `COMPUTER_ENV_UNSUPPORTED` and cannot operate the host. The session monitors person input only while working or paused. Before review, keyboard actions use focus metadata when available; if focus is on an Orsus window at input time, the driver returns it to the window the agent works in, or to the one behind Orsus, and reports `WINDOW_CHANGED` when that window closed. A pointer action on an Orsus window goes to the window behind it: the driver raises that window, then asks the Desktop to let the pointer through the bar, then to minimize the main window. An Orsus window that stays there receives the action like any other window. Each assistant reply tracks its own intent token: a user steer in `inbox.nextStep`, a pause, a takeover, or a stop invalidates every input action decided earlier (`INPUT_SUPERSEDED` when not yet entered, honest partial outcome with guaranteed `releaseHeldInputs()` when interrupted mid-dispatch, never sent twice). Approvals bind to the inspected window, control, and value, re-inspecting after person approval or waits over one second and refusing `ACTION_TARGET_CHANGED` / `TARGET_CHANGED` if the target changed. A display change during capture or review requires a new screenshot.

**Host-scope priority and app-scoped coexistence.** `computer-use-host-screen` registers in `ctx.computerUse` with `scope: 'host'` and default `priority: 10`, winning Host-bound `cua` dispatch even when `orsus-cua` (`priority: 0`) claimed the tool slot first. Display-scoped operations (`screenshot`, `click`, `drag`, `scroll`, `hover`, `typeText`, `pressKey`, `annotate`, `getCapabilities`) run directly on `HostScreenDriver`, while app-scoped operations (`getApp`, `getState`, or calls carrying `appHandle`) delegate to any lower-priority Host provider such as `orsus-cua`.

**macOS capture exclusion, safety gating, and 3-tier delivery.** Full-display captures build `SCContentFilter(display:excludingWindows:)` across every window whose `owningApplication.processID` belongs to the Orsus Electron PID tree rather than relying on window sharing type alone. Before every display input dispatch, the provider inspects target metadata, invokes the `cua/before-action` waterfall with target `app`, `role`, `title`, `bounds`, and `isSecureField`, and refuses `typeText` or `setValue` into `AXSecureTextField` controls with `SECURE_FIELD_REFUSED`. Input executes across Tier 1 (Accessibility), Tier 2 (per-process `PIDEventPoster`), and Tier 3 (tagged HID `CGEventPost`), emitting `cua/activity` and persisting `CuaResultMeta`.

**Crash recovery and display changes.** When the native helper crashes, active `working` screen sessions pause immediately, cached frames and display coordinate mappings clear, and the helper restarts at most `helperRestartLimit` times. Unverified in-flight input is never replayed. If crashes exceed `helperRestartLimit`, active screen sessions stop with `helper-crashed`. Display hotplug or resolution changes invalidate cached geometry and pause active `working` screen sessions until the person reviews or resumes.

**Approval and trust policy.** The provider mounts the `cua` approval policy whichever provider holds the tool slot. A `tools/pre-execute` listener (registered with `prepend`) validates arguments with the `cua` operation schema and denies an unknown method or unaccepted parameter, with the valid methods or parameters named, before the autonomy or taint gate asks anyone. With `ctx.taint` present it labels results of `metadata` methods and failed calls `verified` (every other `cua` result stays untrusted), classifies calls by effect, and names the action in the approval question (for example `Clicking in the agent's desktop (application app-1, window 2)`). Under taint, `observe` calls pass; `focus` and `pointer-move` calls pass on an isolated desktop; `input`, `launch`, and every Host-computer call other than `observe` and `metadata` ask. After a person allows one `input` or `launch` call on an isolated desktop, later such calls in the same Session, turn, and environment run without another question and are logged as `allowance` decisions, naming that person when the approval did. The question for such a call states that approving also covers clicking, typing, opening applications, and browsing the web on the agent's desktop for the rest of the turn. When the person decided in the inbox, the approval also opens web browsing for that environment through the optional `egress` service (`openWebBrowsing`, held by the Session) until the coverage ends; a stored allowance or automatic decision opens none. A call that declares `intent` of `send`, `submit`, `delete`, `publish`, or `pay`, a new turn, a person takeover, an environment change, or a refused approval ends that coverage and closes the browsing; `computer-use-guard` keeps asking for sensitive actions.

<a id="further-exploration"></a>
## Further Exploration

- [Screen session](../screen-session/README.md) — full-screen session state machine (`ctx.screenSession`) and `ScreenDisplayProvider` seam.
- [CUA macOS](../cua-macos/README.md) — signed macOS Swift helper and app-scoped desktop provider.
- [Computer use registry](../../computer-use/computer-use/README.md) — target-aware multi-provider registry coordinating `host` and `isolated` providers.

<a id="model-experience"></a>
## Model Experience

### Full-display `cua` tool and prompt guidance

#### What the model sees

The provider registers the `cua` tool with `fullDisplay: true` and contributes a concise `computer-use:host-screen` system prompt section describing display-scoped capture, `screenshot-pixels` coordinates, `intent` declarations, non-acting `annotate` marks, and sending predictable steps as several calls in one reply (`CUA_BURST_GUIDANCE`). Persisted `CuaResultMeta` is stripped from model-visible tool text and attached only to session metadata.

#### Token effect

The prompt section adds a fixed short paragraph (~160 tokens). Display screenshots use configured WebP/JPEG encoding projected through `ctx.llm.imageRequestTarget`, and zoom crops operate on cached full-resolution frames without recapturing.

#### KV Cache effect

The `computer-use:host-screen` prompt section is static across turns and preserves cached system prompt prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Windows 10 2004 or later.** Win32 enumerates displays and DPI. GDI captures on demand. Windows lets only the owner of a window set its capture protection, so the driver asks the Desktop for it (waiting at most `windowProtectionWaitMs`, default 600) and paints over any Orsus window still visible, except a click-through overlay. Messages are posted only to classic Win32 and Windows Forms controls that draw at their monitor's DPI. Every other window (browsers, WinUI, WPF, Qt, terminals) gets UI Automation `Invoke` where the element offers it, otherwise `SendInput` after the window is brought to the front; if Windows refuses that, nothing is typed, and long text is dispatched in cancellable `textChunkSize` chunks. With `preserveUserFocus` the pointer goes back, and so does the person's window unless it would cover the result. Post-input observation captures only the target window rectangle across `windowChangeCheckpointsMs` up to `windowChangeWaitMs` (default 400, `0` never looks), ending as soon as a non-Orsus change settles (ignoring z-order raises and Orsus overlays) and noting when nothing changed. UI Automation checks password fields. Takeover uses `GetLastInputInfo` timestamps without collecting keystrokes, ignoring activity on Orsus's bar and cursor jitter within `pointerNoisePx` while failing safe on read errors. Use the control bar or the Desktop shortcut to stop.
- **Windows parts fail separately.** An unreadable monitor or window is skipped, an unknown lock state does not block, and without UI Automation pictures and pointer input still work. A job whose model cannot read pictures borrows a configured model that can until its turn ends; with none, `screenshot` returns the front window as numbered text on Windows. `selfTest()` tries the parts without sending input.
- **Linux X11.** Capture and input require `xrandr`, ImageMagick `import`, `xdotool` and Python 3 AT-SPI bindings. Input and display change monitoring also require `xinput` and `xev`. The driver locates controls inside visible AT-SPI windows, checks password fields and inserts Unicode into the focused editable control. Focused windows use XTest for key presses, since toolkits may ignore synthetic window messages. Linux hosts without a desktop session skip host-screen registration.
- **Linux Wayland.** Install Python 3 PyGObject with Gio, GLib, Atspi, Gst 1.0 and optional Gdk 3.0, plus GStreamer `pipewiresrc`, `videoconvert`, `pngenc` and `appsink`. Each portal session keeps its D-Bus connection and captures via `OpenPipeWireRemote`. Remote input is restricted to selected displays and granted devices in that session. Denial or revocation stops the operation. Automatic person input monitoring is unavailable.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
