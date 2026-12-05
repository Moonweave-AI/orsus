---
description: "Render interactive MCP Apps returned by MCP tools in a sandboxed frame and run the tool calls they request."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-mcp-apps-host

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

Mount the plugin in a Web or Desktop composition that also mounts the MCP client and the ordinary GUI. No shipped profile mounts it. Its configuration fields are `servers` (`'*'` or a non-empty list of MCP server names whose apps are stored), `maxResourceBytes`, `maxResourcesPerCall`, and `maxCallResultBytes`; the generated [configuration catalog](../../../docs/config-catalog.md) owns the schema.

When an MCP tool result embeds a `ui://` resource with media type `text/html;profile=mcp-app`, the chat shows the app after the Turn completes. The app can request tool calls. Approval prompts, hooks, and policies apply as for a model-issued call. With the [taint](../taint/README.md) plugin mounted, an app's call to a sink or to any tool not attested read-only asks a human before every run, even after a person's message has cleared the Session, because the app's requests are content its MCP server controls; the call runs only if approved, and the result of any app call lowers the Session's trust. Approvals can be asked only while a Turn is open, so such a call made between Turns fails without running. A refused or failed request returns an error to the app and leaves a record in the Session.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The Host listens on `tools/post-execute`, scans successful results of MCP tools for embedded app resources, stores each document through `ctx.attachments`, and appends an ignorable `mcp-apps/resource` Session event. The `mcpApps` Session projection indexes these events per Turn. The Remote service `ctx.mcpApps` loads a stored document and runs requested calls through `ctx.tools.execute` for the Session's Agent. Each forwarded call carries `origin: 'mcp-app'`, which the taint gate reads as untrusted input under any Session taint level. A call is accepted only when the tool is visible to that Agent and supplied by the app's own MCP server; every outcome appends an `mcp-apps/call` event that omits arguments and results.

The Client registers a conversation node and a `conversation.chat.turnTail` entry. The node renders the document in an iframe whose `sandbox` is `allow-scripts` only, with a CSP meta element that blocks network, frames, forms, and navigation. The bridge speaks the MCP Apps JSON-RPC protocol over `postMessage` and accepts messages only when the source is the frame's `contentWindow` and the origin is `null`.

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
- The Host does not bound concurrent calls from one app.
- Frame sandbox behavior is verified by attribute, CSP, and bridge tests; jsdom does not enforce sandboxing.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
