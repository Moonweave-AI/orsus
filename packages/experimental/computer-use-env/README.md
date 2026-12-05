---
description: "Desktop display and computer use inside the environment bound to an Agent, registered as the computer-use provider with the shared cua object API."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-computer-use-env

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

Choose this package when an Agent is bound to a container, VM, or remote environment whose image contains a desktop (`env-gui`) and the Agent must operate graphical applications there instead of on the Host. Mount it after `@moonweaveai/dsh-experimental-environment`, its Agent bindings, `@moonweaveai/dsh-remote-helper`, and `@moonweaveai/dsh-computer-use`. It occupies the single `ctx.computerUse` provider slot, so it replaces the macOS providers in a deployment; it reuses the `cua` request validation, coordinate mapping, and object API of `@moonweaveai/dsh-cua`.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-computer-use-env'
  config:
    idleStopMs: 600000
```

Every field has a default that matches the `env-gui` layout. Display: `display` (`x11` or `wayland`), `displayName`, `width`, `height`, `vncPort`, `runtimeDir`, and `inputBackend` (absent selects `xdotool` for `x11` and `ydotool` for `wayland`). Timing: `idleStopMs`, `startTimeoutMs`, `pollIntervalMs`, `stopGraceMs`, `commandTimeoutMs`, and `launchTimeoutMs`. Bounds: `maxElements`, `maxDepth`, `maxOutputBytes`, and `typeDelayMs`. Executables: `xvfbCommand`, `dbusCommand`, `sessionCommand`, `vncCommand`, `captureCommand`, `xdotoolCommand`, `compositorCommand`, `waylandVncCommand`, `grimCommand`, `ydotoolCommand`, `ydotooldCommand`, `launchCommand`, and `pythonCommand`. The display name, the runtime directory, and the input backend are checked at load.

The package has no consumer API. Its tool is `cua`, and its provider name is `dsh-computer-use-env`.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Lazy start, idle stop.** Nothing runs until the first `cua` call of an Agent bound to the environment. The call leases the environment, mounts a remote-helper subprocess runtime over its connection, starts a session bus and the display server, probes until the display answers, then starts the desktop session and the VNC server (`x11vnc -localhost`, or `wayvnc` on `127.0.0.1`). Once no operation is running for `idleStopMs`, every process stops in reverse order and the lease is released; the next call starts a new generation. Application handles carry the generation (`app:<generation>:<pid>`), so a handle from before a stop fails with `STALE_APP` and the model selects the application again. A process that dies is detected on the next call and replaced.

**One display per environment, one queue per environment.** Agents bound to the same environment share one desktop and its operations run one at a time.

**One X server per display name.** An environment whose image declares on-demand services (`env-gui`: `display`, `vnc`, `browser`) owns the X display through `ctx.environments.ensureGui()`. Before the desktop starts its stack on an X display, it calls `ensureGui()`: the environment starts the display (or reports the running one) whichever user comes first, and the desktop attaches to it. It then starts only the session bus and the desktop session, and starts `x11vnc` only when the environment serves no `vnc` service. Operations call `touchGui()` before and after they run, so the environment's idle timer does not stop the display under a running operation. A stop of the environment's services (idle or an exited service) makes the stack count as dead, and the next call starts a new generation after releasing the old one. An idle stop of the desktop leaves the environment's display to its own timer. An image without on-demand services (`ENVIRONMENT_GUI_UNAVAILABLE`) and every Wayland desktop use the desktop's own display stack, and then `width`, `height`, and `vncPort` apply; `displayName` must equal the image's display for attaching to work. Each Agent keeps its own application names, accessibility snapshots, and screenshot coordinate mapping. Rebinding the Agent (`environment/changed`) clears them.

**Observation.** The accessibility tree comes from a Python program using AT-SPI (`python3-gi`, `gir1.2-atspi-2.0`) that prints one JSON line; element indices follow visit order and are valid only with their `snapshotId`. Windows and bounds come from `xdotool search`, `getwindowgeometry`, and `getwindowname`; a Wayland desktop reports one full-screen window. Screenshots are PNGs from ImageMagick `import` (X) or `grim` (Wayland); the Host admits them through the attachment store and resizes them with the model route's `imageRequestTarget()`, exactly like the macOS providers, and screenshot pixels map back to window points through the shared coordinate mapping.

**Input.** Pointer and keyboard input are `xdotool` command lines on X and `ydotool` command lines on Wayland. `setValue` and `performSecondaryAction` call AT-SPI instead. No command is interpolated into a shell. Each command is bounded by `commandTimeoutMs` and `maxOutputBytes`.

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

The `cua` tool with the shared request schema, a description that names the Linux desktop inside the environment, and a computer-use prompt section that explains lazy start, idle stop and stale handles, accessibility-first operation, and the unsupported methods (`selectText`, HTML paste, and `activate` or `show` on Wayland). In persistent PTC the section adds the same `cua` object API initialization as the other providers.

#### Token effect

Adds one prompt section of about 500 words, replacing the macOS provider section when this provider is mounted. Accessibility trees and screenshots cost as in the other providers; `maxElements` and `maxDepth` bound the tree.

#### KV Cache effect

The section and tool schema are fixed for a configuration, so they extend the stable prefix once and keep later turns reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One provider slot.** `ctx.computerUse` accepts one provider; a deployment cannot mount this package and a macOS provider together.
- **Needs the desktop image.** The environment image must contain the display, session, VNC, AT-SPI, input, and screenshot programs named in the configuration. The session and its applications run with `HOME` and the XDG directories under `runtimeDir/home`, because the Docker root file system is read-only. The `env-gui` image puts a uv-managed `python3` first on `PATH` that lacks the AT-SPI bindings, so set `pythonCommand` to `/usr/bin/python3` there.
- **A restart loses windows.** An idle stop ends the desktop session and every open application; the model saves work to files first.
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
