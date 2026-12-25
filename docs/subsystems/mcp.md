# MCP

English | [中文](mcp.zh.md)

## Summary

Model Context Protocol (MCP) connects the model to tools supplied by external servers. Each configured server contributes ordinary harness tools with cancellation, permission checks, recorded results, and supported image output. Shared tools discover and read resources when a server is configured in the caller's scope, while server instructions join the logged system prompt. The client prefers MCP specification revision 2026-07-28 and also connects to servers of the older `initialize` handshake. This reference covers the MCP package group's responsibilities, scope, and composition choices; the [client README](../../packages/mcp/mcp-client/README.md) owns server configuration.

## Table of Contents

- [Configuration](#configuration)
- [Responsibilities and scope](#responsibilities-and-scope)
- [Protocol and results](#protocol-and-results)
- [Resources and instructions](#resources-and-instructions)
- [Resource provider types](#resource-provider-types)
- [MCP Apps](#mcp-apps)
- [Limits](#limits)
- [Further reading](#further-reading)

-----

<a id="configuration"></a>
## Configuration

MCP servers are opt-in. Configure one `@moonweaveai/orsus-mcp-client` entry per server in the intended Cordis scope. Every shipped profile supplies the [tool registry](tools.md) and mounts the shared resource service once; users configure only client entries. Callers with no visible configured server receive no MCP prompt text or tools in native or PTC mode.

| Choice | Configuration owner |
|---|---|
| Server identity, local process or HTTP endpoint, credentials, and process environment | [Client configuration](../../packages/mcp/mcp-client/README.md#use-this-package) |
| Tool and resource request timeout, startup failure policy, and reconnection | [Client configuration](../../packages/mcp/mcp-client/README.md#use-this-package) |
| Resource discovery and reading | The [MCP resource service](../../packages/mcp/mcp-resources/README.md#use-this-package) is included in shipped profiles; it has no configuration fields |
| Running a server inside the Agent's environment | Client `placement: environment` with the [placement provider](../../packages/experimental/mcp-environment/README.md#use-this-package) mounted |
| Server instruction size limit | Client `maxInstructionBytes`; the composition supplies [system-prompt assembly](system-prompt.md) |
| Permission decisions and supported image output | [Tool execution](tools.md) and [attachments](attachment.md) |

The client offers specification revision 2026-07-28 first and falls back to the `initialize` handshake for servers without it; setting `protocolVersion` to `2026-07-28` refuses those servers, and any other value fails at load. The [configuration catalog](../config-catalog.md#moonweaveaiorsus-mcp-client) lists accepted client fields and defaults.

-----

<a id="responsibilities-and-scope"></a>
## Responsibilities and scope

The client is a per-server connection plugin and a consumer of the harness tool registry. It does not publish a shared `ctx.mcp` service. The external server implements MCP operations; the SDK owns protocol exchange; the client adapts discovered tools to harness execution.

`mcp-resources` owns the shared resource tools and selects providers in the caller's scope. Each MCP client supplies resource operations through its own connection. The first provider in a scope enables the local shared tools, and removing the last removes them; inherited providers remain visible. The service owns these tool registrations independently of any one client. Connection failures do not remove shared resource tools while a visible client entry remains active.

Configured `serverName` identifies a server in its registration scope. Two entries in that scope cannot reserve the same name; separate Agent scopes can reuse it. Public tool names include the configured server name, so equally named tools from different servers remain distinct. Registration effects own names and discovered tools; plugin disposal closes the connection and removes its contributions.

The [native Cua Driver provider](../../packages/experimental/computer-use-cua-driver-native/README.md) shares the client's exported result adapter without opening an MCP connection. Desktop provider selection belongs to the [computer-use subsystem](computer-use.md).

-----

<a id="protocol-and-results"></a>
## Protocol and results

Both stdio and Streamable HTTP use the official SDK's per-request version and capability metadata, header routing, cacheable list results, Multi Round-Trip Requests, discovery, protocol validation, and cancellation on revision 2026-07-28, where no session is initialized; older servers use the SDK's session handshake. The client depends on neither Roots, Sampling nor Logging, and Client ID Metadata Documents identify it to remote authorization servers. When a server declaring the Tasks extension answers `tools/call` with a task handle and `ctx.jobs` is mounted, the client promotes it to an `mcp` background job: `tasks/get` polls with validated exponential backoff and limits, mid-task `elicitation/create` routes through `ctx.userQuestions` in foreground turns or the scoped `'mcp/task-input'` waterfall with a single-shot continuation in unattended turns (`tasks/update`; the [human inbox](../../packages/experimental/human-inbox/README.md#mcp-task-input) claims it as a `question` item that expires with the task, and an unclaimed or expired request declines with a logged `MCP_TASK_INPUT_DECLINED` reason), the agent collects results with `job_output`, and `job_kill` sends `tasks/cancel`. Tool-list changes trigger discovery through notifications or a subscription. A failed refresh retains the previous tool generation; connection recovery follows the [client lifecycle](../../packages/mcp/mcp-client/README.md#use-this-package).

The result adapter retains canonical MCP JSON for programmatic callers and prepares ordinary tool content. Supported images use the attachment system; unsupported rich content produces explicit text diagnostics. The tool registry remains authoritative for policy failures and replaced results. The [tool contracts](tools.md) own recording and final presentation; the [client result reference](../../packages/mcp/mcp-client/README.md#use-this-package) owns MCP-specific projection details.

-----

<a id="resources-and-instructions"></a>
## Resources and instructions

Resource calls require an explicit configured server name. When system-prompt assembly is available, the resource service lists caller-visible names from the same registry used for dispatch, including servers with no tools or instructions. The shared registry resolves that name in the calling Agent's scope before dispatch; unavailable servers fail without a network request. A resident Agent additionally passes both the autonomy `tools/pre-execute` gate and the resident body guard, which refuse every MCP tool call and every resource call whose server is outside the resident charter's `mcpServers` list with `AUTONOMY_PLUGIN_UNAVAILABLE`, before any read classification or lease applies; when a charter carries an explicit `pluginPermissions` map, granting `mcp:<server>` authorizes resource reads for that listed server even without a separate `@moonweaveai/orsus-mcp-resources` entry. Discovery and reads are on demand, including for servers that expose resources without tools. The [resource package](../../packages/mcp/mcp-resources/README.md) owns pagination and content rendering; its generated tool schemas live in the [tool catalog](../tool-catalog.md#moonweaveaiorsus-mcp-resources).

Resource providers remain connection-owned. Scope disposal removes registrations; the MCP client controls cancellation and recovery. Canonical results retain complete JSON for programmatic callers, while the text projection replaces binary blobs with descriptions. Returned text enters ordinary tool history; content is not fetched merely because a server connects.

When system-prompt assembly is composed, the client publishes nonblank server instructions as a scoped, server-attributed section. Instructions remain literal text and pass the configured size limit before publication. A replacement connection publishes instructions only after discovery succeeds; absent instructions add no section. The [system-prompt subsystem](system-prompt.md) owns assembly and recording.

-----

<a id="resource-provider-types"></a>
## Resource provider types

The connection provider receives one operation and the original tool execution, including its caller and cancellation signal.

```ts type-equiv
/** One supported resource operation, with server-owned cursors and URIs. */
type McpResourceRequest =
  | { method: 'resources/list' | 'resources/templates/list'; cursor?: string }
  | { method: 'resources/read'; uri: string }
```

```ts type-equiv
/** One configured server's resource access, owned by its MCP connection plugin. */
interface McpResourceProvider {
  /**
   * Read the connection's state.
   * @returns the current state; absent on providers that do not supervise a connection.
   */
  status?(): McpServerState
  /**
   * Drop the live generation, if any, spend no more of the outage's budget, and connect again with a full budget.
   * @returns after the new attempt settles; a failed attempt is reported through `status`, not by rejection.
   */
  reconnect?(): Promise<void>
  /** Sign-in operations; present only for a server configured with OAuth. */
  readonly oauth?: McpServerOAuth
  /**
   * Run an operation against one live connection generation.
   * @param request - MCP resource method and parameters.
   * @param exec - caller identity and cancellation for this invocation.
   * @returns the protocol result as lossless JSON.
   */
  request(request: McpResourceRequest, exec: ToolExecution): Promise<JsonValue>
}
```

-----

<a id="mcp-apps"></a>
## MCP Apps

An MCP tool result that embeds a `ui://` resource with media type `text/html;profile=mcp-app` carries an interactive app. The experimental [MCP Apps host](../../packages/experimental/mcp-apps-host/README.md) stores each document through `ctx.attachments`, records it as an ignorable `mcp-apps/resource` Session event, and the chat renders it in a sandboxed frame at the tail of the Turn that received it. Only embedded resources are read; tool `_meta.ui.resourceUri` and `resource_link` indirection are not.

An app's `tools/call` request reaches the host as a Remote call and runs through `ctx.tools.execute` for the Session's Agent, so approvals, hooks, and policies apply as for a model-issued call. The forwarded call carries `origin: 'mcp-app'`: with the taint plugin mounted it asks a human before every sink or non-read call, even after a verified message cleared the Session, and its result lowers the Session's trust. The tool must be visible to that Agent and supplied by the app's own MCP server; any other request is refused with a typed code. A call also needs the `approval` service (or the `allowUnapprovedCalls` opt-out) and stays within per-app limits on concurrent calls, calls per window, argument size, and identity string length. Every outcome is recorded as an `mcp-apps/call` event without arguments or results; repeated refusals of one app and code share one record plus a summary.

The frame sandbox grants `allow-scripts` only, so the document has an opaque origin and cannot reach storage, cookies, the parent page, the top window, popups, forms, or modals. A Content Security Policy denies network, frame, base, and form destinations. The chat accepts messages only from the frame's own window with origin `null`, answers `ui/initialize`, `ping`, and `tools/call`, and refuses every other request.

-----

<a id="limits"></a>
## Limits

MCP prompt templates, synchronous Multi Round-Trip Request elicitation (declined), and resource subscriptions are unsupported; Tasks and Multi Round-Trip Requests need revision 2026-07-28. Tasks background jobs are process-local under `orsus-jobs-local` and cancel on disposal rather than resuming after a restart. Resource tools require a caller-visible configured server; binary resources remain programmatic data with text descriptions for the model. Servers without a tools capability connect with an empty tool set. Connection and discovery timeouts follow the SDK; the client has no separate settings for them.

-----

<a id="further-reading"></a>
## Further reading

- [MCP package group](../../packages/mcp/README.md) — package entry points.
- [MCP resources](../../packages/mcp/mcp-resources/README.md) — shared tools and resource-provider semantics.
- [Resource visibility reference](../../packages/mcp/mcp-resources/README.md) — shared profile mounting and visibility from configured servers.
- [Third-party memory servers](../user/guide/mcp-memory.md) — product configuration guide.
- [Protocol negotiation reference](../../packages/mcp/mcp-client/README.md) — SDK ownership and compatibility decisions.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmcpapps--mcpappshost"></a>

### `ctx.mcpApps` — `McpAppsHost`

Stores MCP Apps documents from MCP tool results and runs the tool calls an app requests. An app can call only tools its own MCP server supplied and its Session's Agent can see; the Session's approval policy decides every call as for a model-issued call. Every forwarded call carries `origin: 'mcp-app'`, so `taint` (when loaded) asks a human before each sink or non-read call whatever the Session's taint level is. The host refuses to load without the `approval` service unless `allowUnapprovedCalls` is set, and refuses app calls while that service is absent. One app is bounded by `maxConcurrentCalls` and `maxCallsPerWindow`; refusals of the same app and code within `callWindowMs` share one Session record plus a closing summary, so a hostile app cannot flood the log.

```ts cordis-catalog
/**
 * Read the HTML document of one stored app.
 * @param request - Session, producing Tool call, and resource URI the Client received in the log.
 * @param signal - browser cancellation or Remote contribution withdrawal.
 * @returns the supplying server, the complete document, and the frame settings of this host.
 */
@Remote async resource(request: McpAppResourceRequest, signal: AbortSignal): Promise<McpAppResourceView>

/**
 * Run one tool an app asked for, through the Session's normal tool pipeline and approvals.
 * @param request - app identity and the tool name and JSON arguments the app supplied.
 * @param signal - browser cancellation or Remote contribution withdrawal.
 * @returns the tool result, or a typed refusal; every outcome is recorded in the Session log, and repeated refusals
 * of one app and code within `callWindowMs` are summarized by one closing record.
 */
@Remote async callTool(request: McpAppCallRequest, signal: AbortSignal): Promise<McpAppCallResult>
```

Types: [McpAppCallRequest](mcp.md#mcp-apps) · [McpAppCallResult](mcp.md#mcp-apps) · [McpAppResourceRequest](mcp.md#mcp-apps) · [McpAppResourceView](mcp.md#mcp-apps)

Source: [`packages/experimental/mcp-apps-host/src/index.ts`](../../packages/experimental/mcp-apps-host/src/index.ts)

<a id="ctxmcpplacement--mcpplacementprovider"></a>

### `ctx.mcpPlacement` — `McpPlacementProvider`

Service Definition of `ctx.mcpPlacement`, implemented by a package that knows environments.

```ts cordis-catalog
/**
 * Grant the execution world of the owner's bound environment.
 * @param request - owner, server name, and cancellation.
 * @returns the target; the caller closes it exactly once.
 * @throws when the owner has no usable environment.
 */
open(request: McpPlacementRequest): Promise<McpPlacementTarget>
```

Source: [`packages/mcp/mcp-client/src/placement.ts`](../../packages/mcp/mcp-client/src/placement.ts)

<a id="ctxmcpresources--mcpresourceruntime"></a>

### `ctx.mcpResources` — `McpResourceRuntime`

Scoped resource access plus three tools shared by configured MCP servers.

```ts cordis-catalog
/**
 * Register one server and expose resource tools while that scope has providers.
 * @param server - configured server name, unique in this scope.
 * @param provider - connection-owned resource operations.
 * @returns the effect disposer for this exact registration.
 */
register(server: string, provider: McpResourceProvider): () => void

/**
 * List the servers a scope can see, with each connection's state.
 * @param scope - the viewing scope (the agent); omitted lists the global view.
 * @returns servers in name order.
 */
list(scope?: ScopeKey): McpServerListing[]

/**
 * Read the sign-in operations of one server as the viewing scope sees it.
 * @param server - configured server name.
 * @param scope - the viewing scope (the agent); omitted uses the global view.
 * @returns the server's OAuth operations.
 * @throws {Error} when the server is unavailable in the scope or is not configured with OAuth.
 */
oauth(server: string, scope?: ScopeKey): McpServerOAuth

/**
 * Register the single connection prober used by connector pages before a server is added.
 * @param prober - connects with a draft configuration and reports what it found.
 * @returns the disposer that withdraws the offer.
 * @throws {Error} when another prober is already registered.
 */
registerProber(prober: McpProber): () => void

/**
 * Test a draft server configuration with the registered prober.
 * @param config - the MCP client plugin configuration to try; the prober validates it.
 * @returns the prober's result.
 * @throws {Error} when no MCP client plugin is loaded to answer.
 */
async test(config: unknown): Promise<JsonValue>

/**
 * Reconnect one server as the viewing scope sees it.
 * @param server - configured server name.
 * @param scope - the viewing scope (the agent); omitted uses the global view.
 * @throws {Error} when the server is unavailable in the scope or its provider cannot reconnect.
 */
async reconnect(server: string, scope?: ScopeKey): Promise<void>
```

Types: [ScopeKey](scope.md)

Source: [`packages/mcp/mcp-resources/src/index.ts`](../../packages/mcp/mcp-resources/src/index.ts)

<a id="mcp-events"></a>

### `mcp/*` events

<a id="mcptask-input--waterfall"></a>

#### `mcp/task-input` — waterfall

Route an MCP task's mid-task input request in an unattended turn to an inbox provider with a single-shot continuation. Return `{ kind: 'queued' }` once an inbox item owns the continuation, or call `next()` to delegate. Scope-filtered dispatch (`@moonweaveai/orsus-scope`): agent-scoped listeners receive only that agent.

```ts cordis-catalog
/**
 * Route an MCP task's mid-task input request in an unattended turn to an
 * inbox provider with a single-shot continuation. Return `{ kind: 'queued' }`
 * once an inbox item owns the continuation, or call `next()` to delegate.
 * Scope-filtered dispatch (`@moonweaveai/orsus-scope`): agent-scoped listeners
 * receive only that agent.
 * @param request - mid-task input request carrying questions, signal, and continuation.
 * @mode waterfall
 */
'mcp/task-input'( this: Scoped<Agent>, request: McpTaskInputRequest, next: () => Promise<McpTaskInputClaim>, ): Promise<McpTaskInputClaim>
```

Types: [Agent](core.md) · [Scoped](scope.md)

Source: [`packages/mcp/mcp-client/src/task-input.ts`](../../packages/mcp/mcp-client/src/task-input.ts)
<!-- END GENERATED cordis-surface -->
