---
description: "Watch an Agent's isolated browser or desktop in the right sidebar and take over its controls."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-environment-view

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

Open the Environment tab from the Overview popover, from the tab guide beside Review, Files, Terminal and Browser, or from an approval card's Open in takeover action. A Session bound to a Docker, VM or remote environment with a virtual display offers a Browser view and a Desktop view; switch between them above the screen. Opening the Desktop view starts the environment's virtual display. The Browser view shows the Agent's own browser, which starts when the Agent first browses; until it has a page, the view says it is waiting.

Take over gives the keyboard, mouse and paste to you. The label changes to You are in control, the Agent's later tool calls wait, and the surface switch locks. Return control resumes the Agent. A takeover also ends by itself after `maxTakeoverMinutes`, and when the Session's environment changes or the Session closes. Tool calls already running are not interrupted.

The plugin's settings are viewer and stream limits, screencast quality and size, the VNC port, tools that keep running during a takeover (`exemptTools`), and the maximum takeover time. The generated [configuration catalog](../../../docs/config-catalog.md) owns the complete schema. `vncPort` must equal the VNC port of [computer use environments](../computer-use-env/README.md).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The Host plugin `environmentView` is a typed Remote service with `status`, `startTakeover`, `returnTakeover` and the streaming method `attach`. Every call takes the Session's Agent from the Gateway, so a Client can only reach its own Session's environment. `attach` yields one `ViewFrame` stream and reads the human's input from the stream's uplink. The browser surface reads a DevTools screencast of the Agent's own browser context through `ctx.browserEnvironment`; frames coalesce, so a slow Client sees the newest frame. The desktop surface forwards the RFB byte stream to the environment's loopback VNC server through a relay process, so the Host opens no listener, and the Client draws it with noVNC. Each stream holds one environment lease; a viewer limit bounds streams, and every socket, relay process and lease is released when the stream ends or the plugin stops.

`ctx.environmentTakeover` owns the takeover state. `start` requires an isolated environment binding and one takeover per Session. While a takeover is active, a `tools/execute` listener holds every tool call of that Session except `exemptTools`; calls of other Sessions continue. `returnControl` runs the registered summarizers within `summaryTimeoutMs`, logs the return, removes the state, and releases the held calls. Each start and return is an `environment/takeover` Session event, appended and then emitted as a Cordis event; the listeners of that event already see the Agent in control after a return. The `registerSummarizer` seam lets a summary package add text to the `returned` record, and `onStart` lets it record the state a takeover begins from; the browser summarizer of the browser runtime uses both. A projection of the logged `returned` record and a request context named `environment:takeover-summary` show that summary to the model from the log: it appears from the return until the end of the turn that first sees it, and a return without text clears an older one. The browser surface accepts input only while the human has taken the browser over; VNC bytes always flow, because they carry the protocol handshake, and the Client keeps the viewer view-only until takeover.

The Client plugin registers the `environment` tab type, one view model per Session, and the `ctx.environmentViewTab` service that opens the tab in a named Session. The model owns the stream and keeps the surface the human last chose.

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

Indirectly, through the environment tool providers, which own tool descriptions and results, and through one request context that this package registers. During a takeover the model only sees its next environment tool call wait. After control returns, one request context shows the logged takeover summary (pages visited, cookie names by domain, files touched) as observed facts, not instructions, for the rest of the turn that first sees it. The text is the `summary` of the `returned` record of `environment/takeover`, so a request is reconstructable from the Session log.

#### KV Cache effect

The context block changes when a summary is logged and again when the turn ends, so a request after either point misses the cache from the system context onward; requests in between reuse the prefix. A takeover without summary text changes nothing. The summary is bounded by the summarizer's configured length.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Browser input is gated on the Host; desktop input is gated by the Client's view-only viewer, because a VNC byte stream cannot be filtered by intent.
- A tool call that already runs when a takeover starts finishes during the takeover. Only later calls wait.
- Viewing holds an environment lease while the tab is open, which can keep an idle environment running. A graphical idle stop ends a Desktop view; reconnect starts it again.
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
