---
description: "Desktop display and computer use inside the environment bound to an Agent, registered as the computer-use provider with the shared cua object API."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-computer-use-env

English | [中文](README.zh.md)

## Summary

Registers the computer-use provider for Agents that work inside an isolated environment. The first `cua` call starts a virtual desktop inside the environment (Xvfb with XFCE, or a headless Wayland compositor) together with a VNC server on the environment's loopback; the desktop stops after a configured idle time and starts again on the next call. Screenshots, AT-SPI accessibility trees, and `xdotool` or `ydotool` input run as commands inside the environment through the remote helper, so nothing of the desktop touches the Host.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package when an Agent is bound to a container, VM, or remote environment whose image contains a desktop (`env-gui`) and the Agent must operate graphical applications there instead of on the Host. Mount it after `@moonweaveai/orsus-experimental-environment`, its Agent bindings, `@moonweaveai/orsus-remote-helper`, and `@moonweaveai/orsus-computer-use`. It occupies the single `ctx.computerUse` provider slot, so it replaces the macOS providers in a deployment; it reuses the `cua` request validation, coordinate mapping, and object API of `@moonweaveai/orsus-cua`.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-computer-use-env'
  config:
    idleStopMs: 600000
```

Every field has a default that matches the `env-gui` layout. Display: `display` (`x11` or `wayland`), `displayName`, `width`, `height`, `vncPort`, `runtimeDir`, and `inputBackend` (absent selects `xdotool` for `x11` and `ydotool` for `wayland`). Thumbnails: `thumbnailWidth` (`152`), `thumbnailHeight` (`95`), and `thumbnailQuality` (`70`). Timing: `idleStopMs`, `startTimeoutMs`, `pollIntervalMs`, `stopGraceMs`, `commandTimeoutMs`, and `launchTimeoutMs`. Bounds: `maxElements`, `maxDepth`, `maxOutputBytes`, and `typeDelayMs`. Pointer motion: `pointerGlideMs` (`160`; `0` jumps) and `pointerGlideStepMs` (`16`); with `xdotool`, pointer input and drags glide through eased points at least 2 pixels apart from the last read-back pointer position, so the viewer and the application under the pointer see continuous motion, while `ydotool` jumps. Executables: `xvfbCommand`, `dbusCommand`, `sessionCommand`, `vncCommand`, `captureCommand`, `xdotoolCommand`, `xwininfoCommand`, `xpropCommand`, `compositorCommand`, `waylandVncCommand`, `grimCommand`, `ydotoolCommand`, `ydotooldCommand`, `launchCommand`, and `pythonCommand`. The display name, the runtime directory, and the input backend are checked at load.

The package provides `ctx.computerEnvironmentThumbnails` for on-demand scaled JPEG desktop thumbnails (`152×95` by default, zero background polling when no caller requests a frame). Its model tool is `cua`, and its provider name is `orsus-computer-use-env`.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Lazy start, idle stop.** The first `cua` call leases the environment and starts the display stack through the remote helper. Startup waits for the display, the X window manager when configured, and a VNC protocol greeting from any server the provider starts. An early exit or a readiness timeout fails the call with `COMPUTER_ENV_START`. After `idleStopMs` without operations, the provider stops the stack and releases the lease before reopening it on the next call. If teardown cannot be confirmed, the next call fails with `COMPUTER_ENV_STOP`. A start that replaces the desktop session has a new generation, so application handles from earlier generations fail with `STALE_APP` before any coordinate mapping. Reattaching to the same environment-run session keeps the generation, because its windows and processes still exist.

**One display per environment, one queue per environment.** Agents bound to the same environment share one desktop and its operations run one at a time.

**One X server per display name.** An environment whose image declares on-demand services (`env-gui`: `display`, `dbus`, `desktop`, `vnc`, `browser`) owns the X display through `ctx.environments.ensureGui()`. The provider attaches to that display and starts its own session bus. It starts the desktop session only when the environment runs no `desktop` service, because a second session on one display runs a second window manager and panel and replaces both on every idle stop. It starts `x11vnc` only when the environment serves no `vnc` service. The environment and provider have independent idle timers. A `cua` operation refreshes the environment timer before and after it runs. When the environment stops its services, the next call releases the old stack before starting another. Images without on-demand services and Wayland deployments use the provider's own display stack with `width`, `height`, and `vncPort`. To attach to an environment X server, set `displayName` to the image's display. Each Agent keeps its own application names, accessibility snapshots, and screenshot coordinate mapping. Rebinding the Agent clears them.

**Observation.** The provider reads the AT-SPI accessibility tree. A window-scoped read on X requires a unique top-level match by application, title, and exact screen bounds. The provider reads the client rectangle with `xwininfo` and uses the window manager’s `_NET_FRAME_EXTENTS` property from `xprop` to match a decorated frame as well. A missing property allows only a client rectangle match. Invalid geometry or frame data fails the operation with `COMPUTER_ENV_COMMAND`. Wayland reports one full-screen window and permits a window-scoped read when the application has one showing top-level accessibility object. An ambiguous or missing match returns `STALE_WINDOW`. Each snapshot binds its element indices to the observed AT-SPI objects. A retained action resolves the same object within the observed scope and fails with `STALE_SNAPSHOT` if its identity is gone. Screenshots use ImageMagick `import` on X or `grim` on Wayland. The Host admits the PNG through the attachment store and applies `imageRequestTarget()` before mapping screenshot pixels back to window points.

**Input.** Pointer and keyboard input are `xdotool` command lines on X and `ydotool` command lines on Wayland. `setValue` and `performSecondaryAction` call AT-SPI instead. On X the provider reports `fullDisplay: true`: `screenshot` without `appHandle` captures the root window, and pointer input without `appHandle` takes pixels of that display screenshot. After pointer input on X the provider reads the pointer back with `xdotool getmouselocation` and reports `pointerAtTarget`. `getApp` launches only a desktop entry id and reports `APP_NOT_FOUND` for a pid, window id, or entry that matches nothing. No command is interpolated into a shell. Each command is bounded by `commandTimeoutMs` and `maxOutputBytes`.

**Placement.** Agents without an environment binding fail with `COMPUTER_ENV_NOT_BOUND`; Agents bound to the Host's own world fail with `COMPUTER_ENV_UNSUPPORTED`. Messages contain no Host paths or credentials.

**Lifecycle.** Disposing the plugin ends every Agent session, stops every desktop, closes every world, and releases every lease before the provider registration is released.

<a id="further-exploration"></a>
## Further Exploration

- [Computer use subsystem](../../../docs/subsystems/computer-use.md): providers and the environment desktop.
- [Environment package](../environment/README.md): leases and Agent bindings.
- [Browser use in the environment](../browser-use-env/README.md): the browser runtime that shares the world opener.
- [Environment images package](../environment-images/README.md): the `env-gui` image.
- [CUA package](../cua/README.md): the shared `cua` protocol and object API.

<a id="model-experience"></a>
## Model Experience

### Environment desktop

#### What the model sees

The `cua` tool with the shared request schema, a description that names the Linux desktop inside the environment, and a computer-use prompt section that explains lazy start, stale handles, the whole-display loop on X, accessibility-first operation, and the unsupported methods (`selectText`, HTML paste, and `activate` or `show` on Wayland). In persistent PTC the section adds the same `cua` object API initialization as the other providers.

#### Token effect

Adds one prompt section of about 500 words, replacing the macOS provider section when this provider is mounted. Accessibility trees and screenshots cost as in the other providers; `maxElements` and `maxDepth` bound the tree.

#### KV Cache effect

The section and tool schema are fixed for a configuration, so they extend the stable prefix once and keep later turns reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One provider slot.** `ctx.computerUse` accepts one provider; a deployment cannot mount this package and a macOS provider together.
- **Needs the desktop image.** The environment image must contain the programs named in the configuration. `pythonCommand` defaults to `/usr/bin/python3`, which supplies the AT-SPI bindings in `env-gui`. For another image, set it to the interpreter that provides `gi` and the `Atspi` typelib. The session and its applications use `HOME` and the XDG directories under `runtimeDir/home` on the read-only Docker root file system.
- **A restart of the provider's own session loses windows.** Without an environment `desktop` service, an idle stop ends the desktop session and every open application; the model saves work to files first. A long wait for approval counts as idle time.
- **Wayland is a smaller surface.** `ydotool` supports the key names listed in `src/input.ts`, window activation is unavailable, and the window list is the whole output.
- **No `selectText`, HTML paste, or `fn` modifier.** They return `UNSUPPORTED`.
- **AT-SPI coverage varies.** Applications that do not publish accessibility nodes show an empty tree; screenshots and coordinate input still work.
- **VNC has no password.** It listens on the environment's loopback only; exposing it to the user belongs to the environment's port forwarding.
- **The smoke end-to-end test uses stand-in applications.** It builds a test-only desktop image under 1 GB from a digest-pinned base and edits a document in a GTK editor, moves a file in Thunar, and fills a zenity form; LibreOffice and a browser form are not exercised there. It skips without Docker. It runs the stack through a test-only `docker exec` runtime, not the shipped helper.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
