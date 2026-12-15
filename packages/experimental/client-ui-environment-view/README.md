---
description: "Watch an Agent's isolated browser or desktop in the right sidebar and take over its controls."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-environment-view

English | [中文](README.zh.md)

## Summary

Watch the browser or desktop of the environment a Session runs in, from the Environment tab in the right sidebar. Take over to type, click and sign in yourself; the Agent waits before its next environment action until you return control. The tab is empty for a Session that runs on the Host.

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

Open the Environment tab from the Overview popover, from the tab guide beside Review, Files, Terminal and Browser, or from an approval card's Open in takeover action. A Session bound to a Docker, VM or remote environment with a virtual display offers a Browser view and a Desktop view; switch between them above the screen. Opening either view starts the environment's GUI services before connecting. The Browser view shares the Agent's browser; until it has a page, the view says it is waiting.

Open in takeover selects the browser in the approval's Session. After approving, select Take over in the connected view to accept control. Later tool calls wait, and the surface switch locks. Return control revokes input immediately and resumes tool calls after the Session saves the return. Return also starts after `maxTakeoverMinutes`, when the binding changes, or when the Session closes. If Return control reports a mouse button release failure, the Agent stays paused. Try Return control again, or end the Session if the controlling view disconnected.

The plugin's settings are viewer and stream limits, screencast quality and size, the VNC port, tools that keep running during a takeover (`exemptTools`), and the maximum takeover time. The generated [configuration catalog](../../../docs/config-catalog.md) owns the complete schema. `vncPort` must equal the VNC port of [computer use environments](../computer-use-env/README.md).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The Host streams the Agent's browser through `ctx.browserEnvironment` and reaches its desktop through a leased subprocess relay to the environment's configured loopback VNC port. The desktop accepts VNC from the image or the computer-use provider. The client starts a new noVNC handshake for every connection. A binding change ends the old stream and drops its queued frames. Reconnect reads the current binding. An eligible Host view completes its default environment binding before connecting. Selecting a missing target is rejected rather than reported as a successful switch.

The control-plane snapshot projects registered target states and cached telemetry. Opening the device picker and completing a target or container action never wait for live resource-usage samples from other containers.

The Host authorizes human input on the attached stream that starts or claims the takeover. It waits for baseline listeners to settle, up to `summaryTimeoutMs`, before enabling input. Watching a desktop permits shared RFB negotiation and display updates. Framebuffer update requests refresh the environment's GUI idle timer. Keyboard, pointer, clipboard and resize messages require a takeover. Before collecting the return summary, the Host drains accepted input and sends a release for any desktop buttons still held. Later non-exempt Session tool calls wait until the return is saved. If the append fails, Return control retries the same record with input still revoked.

Each takeover transition is appended to the Session before publication. When the human inbox is mounted, it also records the start and end in its audit stream with the environment id, takeover id, and any redacted return summary. The Session owns control state. An audit-stream write failure is reported in the Host log. The browser runtime uses `onStart` and `registerSummarizer` to produce the summary that the Session projection supplies to the model.

The Client plugin registers the `environment` tab type, one view model per Session, and the `ctx.environmentViewTab` service that opens the tab in a named Session. The model owns the stream and keeps the surface the human last chose. Multiple views share its connection; mounting another view does not cancel a target switch. Reload and final-view release cancel pending calls and release their busy state, and cancelled responses cannot overwrite a later selection. Opening a named Session waits for its sidebar seat without navigating the main page.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Browser environments](../browser-use-env/README.md) — the browser the screencast shows.
- [Computer use environments](../computer-use-env/README.md) — the desktop and its VNC server.
- [Environments](../../../docs/subsystems/environments.md) — bindings, isolation and leases.
- [Right sidebar](../../client/ui-sidebar-right/README.md) — tab types and the guide.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the logged `computer/takeover` `returned` summary injected into request context (visited origins, cookie names by domain, and workspace file changes, plus target and duration notices for `host` and `tab` takeovers) until the turn producing an assistant message from that request completes, with taint tracking reporting the summary as an untrusted observation before dispatching any request containing it.

#### KV Cache effect

The context block changes once the summary is available and again after the turn that receives it ends. Requests between those changes can reuse the prefix. The summarizer configuration bounds the block's length.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The desktop supports shared RFB connections with None security to an isolated environment's loopback VNC server. Unsupported protocol messages and messages larger than `maxVncChunkBytes` end the stream.
- Tool calls already running when takeover starts can finish during takeover. Other Sessions sharing the environment can still run their tools.
- Viewing holds an environment lease. If the graphical idle timeout stops a VNC server owned by the computer-use provider, start the desktop through that provider before reconnecting.
- The summary text of a browser takeover belongs to the browser runtime; a desktop takeover has no summarizer and returns without text.
- The heartbeat does not yet read `ctx.environmentTakeover.list()` as a busy reason.
- The Desktop view needs `node` inside the environment image for its relay process.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
