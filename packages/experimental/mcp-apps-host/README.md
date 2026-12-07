---
description: "Render interactive MCP Apps returned by MCP tools in a sandboxed frame and run the tool calls they request."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-mcp-apps-host

English | [中文](README.zh.md)

## Summary

Show an interactive app when an MCP tool result carries one. The app appears under the Turn that received it, runs in a sandboxed frame with no access to the page, and can ask the Session to call tools. Every call the app requests follows the Session's approval policy, and an app can never call a tool its Session lacks.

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

Mount the plugin in a Web or Desktop composition that also mounts the MCP client and the ordinary GUI. No shipped profile mounts it. The plugin does not load without the `approval` service (mount [user-approval](../../interaction/user-approval/README.md) first) unless `allowUnapprovedCalls` is set; while the service is absent later, app calls are refused with `approval-unavailable`. Its configuration fields are `servers` (`'*'` or a non-empty list of MCP server names whose apps are stored), the size limits `maxResourceBytes`, `maxResourcesPerCall`, `maxCallResultBytes`, and `maxCallArgumentBytes`, the per-app call limits `maxIdentityChars`, `maxConcurrentCalls`, `maxCallsPerWindow`, and `callWindowMs`, the frame heights `frameMinHeight`, `frameInitialHeight`, and `frameMaxHeight`, and `allowUnapprovedCalls`; the generated [configuration catalog](../../../docs/config-catalog.md) owns the schema.

When an MCP tool result embeds a `ui://` resource with media type `text/html;profile=mcp-app`, the chat shows the app after the Turn completes. The app can request tool calls. Approval prompts, hooks, and policies apply as for a model-issued call. With the [taint](../taint/README.md) plugin mounted, an app's call to a sink or to any tool not attested read-only asks a human before every run, even after a person's message has cleared the Session, because the app's requests are content its MCP server controls; the call runs only if approved, and the result of any app call lowers the Session's trust. Approvals can be asked only while a Turn is open, so such a call made between Turns fails without running. An app over its `maxConcurrentCalls` or `maxCallsPerWindow` limit, or with arguments over `maxCallArgumentBytes`, is refused before anything runs. A refused or failed request returns an error to the app and leaves a record in the Session; repeated refusals of one app and code within `callWindowMs` share one record plus a closing summary with the count in `suppressed`, so a hostile app cannot flood the log.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The Host listens on `tools/post-execute`, scans successful results of MCP tools for embedded app resources, stores each document through `ctx.attachments`, and appends an ignorable `mcp-apps/resource` Session event. The `mcpApps` Session projection indexes these events per Turn. The Remote service `ctx.mcpApps` loads a stored document and runs requested calls through `ctx.tools.execute` for the Session's Agent. Each forwarded call carries `origin: 'mcp-app'`, which the taint gate reads as untrusted input under any Session taint level. A call is accepted only when the tool is visible to that Agent and supplied by the app's own MCP server; every outcome appends an `mcp-apps/call` event that omits arguments and results.

The Client registers a conversation node and a `conversation.chat.turnTail` entry. The node renders a two-frame document. The outer iframe, whose `sandbox` is `allow-scripts` only, holds a wrapper with a `frame-src 'none'` policy, a relay script, and a nested iframe with the same `sandbox` whose `srcdoc` is the app; the app document starts with a CSP meta element that blocks network, frames, forms, and nested loads. A sandboxed document can navigate its own frame and CSP has no working `navigate-to`, so the wrapper's `frame-src` blocks network and external document loads into the app frame (verified in Chromium for `location` changes and meta refresh). Chromium exempts `about:` URLs from that check. An `about:` navigation within the app frame keeps the bridge active and cannot load content from outside the frame. The app talks to its parent, the wrapper, which relays messages to the chat page. The app HTML sits in an escaped attribute value, so it cannot close the frame. As a backstop the card counts `load` events of the outer frame: a second load is treated as a navigation, tears down the frame and the bridge, and shows a retry notice; the bridge then no longer answers, so a replayed `ui/notifications/initialized` has no effect. The bridge speaks the MCP Apps JSON-RPC protocol over `postMessage` and accepts messages only when the source is the outer frame's `contentWindow` and the origin is `null`; a message the app sends straight to the top window arrives with the app frame as source and is dropped. The Host sends the frame height bounds and its package version with each document; the card reports that version as `hostInfo.version`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [MCP subsystem](../../../docs/subsystems/mcp.md#mcp-apps) — Apps flow and refusal codes.
- [MCP client](../../mcp/mcp-client/README.md) — tool definitions for MCP servers.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the MCP client: tool results keep their ordinary model-visible form, and this package adds no prompt or tool schema.

#### KV Cache effect

Independent. Stored documents and audit events are ignorable Session events that never enter a model request; an app-requested call runs through the tool pipeline like a model-issued call and leaves the same tool result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Only embedded `resource` blocks are read; tool `_meta.ui.resourceUri` and `resource_link` indirection need a hook in the MCP client.
- The chat renders an app after its Turn completes.
- Under PTC mode the model cannot call non-`run_code` tools directly, so app-requested calls to such tools are refused.
- An app call made between Turns fails without running, because the approval service logs a request only inside an open Turn and the chat shows apps after the Turn ends. Sending the question to the [human inbox](../human-inbox/README.md) needs two seams this package cannot supply: a resolver from a Session to the human who owns it (the inbox continuations are keyed to resident activations and recipients from a resident charter), and a way to tell the tool pipeline that an inbox continuation approved this exact call, which only the autonomy plugin has for residents.
- The load-count guard cannot see a navigation before its document runs; the `frame-src` policy of the wrapper is the control, and the guard is the backstop.
- Sandbox behavior is verified in Chromium by `tests/escape.browser.e2e.ts` (run by `vitest.web.config.ts`, which skips when Playwright has no browser); the jsdom tests read the policy but do not enforce it. Other engines are not tested.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
