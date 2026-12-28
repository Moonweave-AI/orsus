---
description: "MCP client bridge for deployments and maintainers choosing, configuring, or debugging connections to external MCP servers whose tools register on ctx.tools."
kind: "package-reference"
---

# @moonweaveai/orsus-mcp-client

English | [中文](README.zh.md)

## Summary

`orsus-mcp-client` lets the model use tools and resources from external Model Context Protocol (MCP) servers. Configure one server per entry; its tools use names such as `mcp__github__create_issue`. No server is enabled by default. Shipped profiles already provide [shared resource discovery and reading](../mcp-resources/README.md). An empty caller scope adds no MCP tools or prompt text. Server instructions join the logged system prompt as literal text; MCP prompt templates are unsupported. Slow or crashed servers can delay startup or fail calls until recovery.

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

Add `orsus-mcp-client` when the model should call tools from an external MCP server as if they were native. Give each server a unique name and transport. The client tries MCP specification revision 2026-07-28 first and uses the `initialize` handshake with a server that only has an older revision; the connection state and the connection test report which revision is in use. Choose stdio for a local program and Streamable HTTP for a service; stdio negotiation starts a temporary probe process before the serving process.

### Minimal configuration

Add one entry per server; nothing else is required. After the harness starts, the server's tools appear in the model's tool list.

```yaml
- id: mcp-github
  name: '@moonweaveai/orsus-mcp-client'
  config:
    serverName: github
    transport: stdio
    command: npx
    args: ['-y', '@modelcontextprotocol/server-github']
    env:
      GITHUB_TOKEN: !!js process.env.GITHUB_TOKEN

- id: mcp-web
  name: '@moonweaveai/orsus-mcp-client'
  config:
    serverName: web
    transport: streamable-http
    url: http://localhost:3000/mcp
    headers:
      Authorization: !!js '`Bearer ${process.env.MCP_TOKEN}`'
```

| Field | Default | Meaning |
|---|---|---|
| `transport` | required | `stdio` or `streamable-http` |
| `serverName` | required | Namespace for the server's tool names; `[A-Za-z0-9_-]{1,32}`, unique inside one registration scope |
| `command` / `args` / `env` / `cwd` | — | stdio: executable, arguments, extra env merged over scrubbed ambient env, working directory |
| `url` / `headers` | — | streamable-http: endpoint URL and extra request headers |
| `toolCallTimeoutMs` | `60,000` | Timeout for a synchronous tool call, one resource request, or one Tasks RPC (`tasks/get`, `tasks/update`, `tasks/cancel`) |
| `taskPollIntervalMs` | `1,000` | Positive integer minimum and fallback initial Tasks polling interval when `tasks.initialPollIntervalMs` is omitted; at most 2,147,483,647 ms |
| `tasks` | resolved defaults | Tasks polling backoff and limits (`initialPollIntervalMs` 1,000, `maxPollIntervalMs` 30,000, `backoffMultiplier` 2, `maxPollAttempts` 300, `maxDurationMs` 3,600,000, `inputTimeoutMs` 120,000); every default applies only in resolve |
| `protocolVersion` | unset | Set to `2026-07-28` to refuse servers without that revision; any other value fails at load |
| `maxInputRounds` | `10` | Maximum Multi Round-Trip Request rounds per call; the call fails when a server asks for more |
| `maxInstructionBytes` | `32,768` | Maximum UTF-8 bytes of server instructions including attribution; an oversized value rejects the connection |
| `failOnStartupError` | `false` | Reject plugin activation when the initial connection or tool synchronization fails |
| `reconnect.enabled` | `true` | Reconnect automatically after a lost connection |
| `reconnect.initialDelayMs` | `500` | First reconnect delay; doubles per consecutive failed attempt |
| `reconnect.maxDelayMs` | `30,000` | Backoff ceiling; also the uptime after which the attempt budget resets |
| `reconnect.maxAttempts` | `10` | Consecutive failed attempts per outage before giving up |
| `placement` | `host` | `host` starts the server on the Host; `environment` runs it inside the environment bound to the owning Agent through `ctx.mcpPlacement` |
| `terminateGraceMs` | `2,000` | Environment placement: milliseconds a server or relay process may take to exit before it is terminated |
| `relayCommand` | `node` | Environment placement, streamable-http: executable inside the environment that runs the port-forward relay |
| `maxForwardedConnections` | `16` | Environment placement, streamable-http: most simultaneously open forwarded connections |

The generated [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-mcp-client) is the exhaustive source for every accepted field.

After startup, the server's tools appear as `mcp__<serverName>__<tool>` — try a prompt that uses one. If the initial connection fails, the harness still starts but no tools from that server appear, and an error is logged. Setting `failOnStartupError: true` rejects plugin activation; [app-boot's startup policy](../../boot/app-boot/README.md) still permits an optional MCP entry to fail without aborting the harness.

### Tool naming and coexistence

The model sees each tool under a stable server-qualified name: `mcp__<serverName>__<rawName>`, for example `mcp__github__create_issue` — the same naming shape Claude Code and Codex use. Names stay stable while the server keeps the same tool name, so session history and permission rules survive restarts and reloads. Two servers can both offer a tool named `search` and coexist as `mcp__github__search` and `mcp__web__search`.

- Two servers publishing the same tool name (for example `search`) coexist under their own namespaces.
- Two entries using the same server name: the later one fails to load with a clear error.
- A server that lists the same tool twice gets its tool list rejected as invalid, and the previous tool set stays active.
- The SDK owns discovery pagination and its page limit. A discovery failure preserves the previous tools; malformed cursor chains follow the SDK's behavior.
- An update that conflicts with an already-registered tool name is rejected entirely — you never get a partial tool set from that server.

### Calling tools and reading results

When the model calls an MCP tool, the call runs against the remote server with a per-call timeout (default 60 seconds) and can be cancelled like any other tool call. The result comes back as ordinary text in block order; resource links appear as text with their name and URI. If the server reports an error, the call fails visibly — the model does not see a fake success.

Images are supported when the current model accepts image input and the harness attachment feature is enabled; they then appear in the conversation like other images. Otherwise — and for audio or embedded resources — the model sees a clear diagnostic message instead of nothing.

### Startup, updates, and reconnection

The server's tools appear before the harness starts its first turn. When the server changes its tool list, the model's tool set updates automatically; if the update fails, the previous tool set keeps working.

When a server connection drops — for example a local server process crashes — the plugin reconnects automatically with delays that double from 500 ms up to 30 s and then refreshes the tool set; reconnect progress is visible in the logs. During an outage the last known tools stay listed but calls to them fail until the server recovers. After ten consecutive failed attempts the server's tools are removed and reconnection stops until you reload the configuration or restart the harness; a server that stays connected for a while resets that counter. Set `reconnect.enabled: false` to disable automatic reconnection — tools then stay listed but fail until you reload. Editing the configuration entry reloads the server connection in place, and unchanged names stay unchanged.

For local `uv` / `uvx` stdio servers (including the pinned official Google Colab MCP server `git+https://github.com/googlecolab/colab-mcp@b9ab3899e0f1fa493390b1fd6d54aa2e464ecdf1`), the transport resolves `uv`/`uvx` across user install paths on Windows (including spaced paths), macOS, and Linux, forwards active HTTP/HTTPS/SOCKS proxy variables, injects `--python 3.13` and `--with socksio` when needed, and rejects the unrelated PyPI package `colab-mcp`.

### Servers inside an environment

Set `placement: environment` on an Agent-scoped entry to run the server inside the environment bound to its Agent, with `@moonweaveai/orsus-experimental-mcp-environment` mounted as the provider. A stdio server starts through the environment's subprocess runtime and is visible only there; `env` becomes the process environment inside the environment, and the Host environment is not forwarded. A streamable-http server must already listen on loopback inside the environment (`url` host `127.0.0.1`, `localhost`, or `[::1]`, scheme `http`); each connection runs through a relay process started there, so nothing listens on the Host. The entry fails at load without a provider, without an owning Agent scope, with `oauth`, or with a non-loopback URL. The server connects after its Agent is bound, and rebinding makes it reconnect inside the new environment. `testMcpServer` reports a draft with this placement as not testable.

The package root exports `RelayTunnel` for Host consumers that need a TCP stream to an environment-local service. The consumer closes the tunnel before releasing its subprocess runtime.

A streamable HTTP entry may set `oauth` (`redirectUrl`, optional `scope`, `clientName`, `clientMetadataUrl`) to sign in with OAuth 2.1 and PKCE; set `redirectUrl` to `<Host origin>/api/mcp.oauth-callback` so the Host finishes the sign-in itself; tokens live in the credentials service as a grant record, never in the configuration. Set `clientMetadataUrl` to the HTTPS URL of this client's Client ID Metadata Document to use it as the client identifier when the authorization server supports it; otherwise the SDK registers dynamically. `headers` and `env` values are `role('secret')`: configuration views, the plugin configuration page and every UI show only whether a value is set. The Host can read each server's state, reconnect it by hand, test a draft entry with `testMcpServer`, begin or complete sign-in, and revoke tokens under RFC 7009.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the bridge and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

- **Server-qualified identity.** Every MCP tool has the stable identity `(serverName, rawName)`. The namespace is local configuration, never the remote `serverInfo.name` — the remote name is untrusted, not unique across deployments, and can change on upgrade, none of which may silently rename model-facing tools.
- **Naming is a pinned contract.** Public names are pure functions of `(serverName, rawName)` and satisfy the DeepSeek function-name contract; lossy normalization appends a 12-hex-char SHA-256 hash so distinct identities never collapse. Session history and permission rules therefore survive HMR swaps, re-syncs, and other servers' changes.
- **The raw name is the only wire name.** `tools/call` always receives the raw name; the public name is never sent to the server and never parsed to recover the raw name.
- **Full generation or none.** Syncs swap generations atomically: a fetch failure keeps the previous generation, and a registration conflict rolls back the entire attempted generation.
- **One canonical value, one projection.** The executor preserves the complete canonical MCP value and prepares ordered text/image content. `projectContent` installs that content before `tools/post-execute`, so retention sees real images. Subsequent content replacement, value replacement, and blocking remain authoritative.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config` schema, `serverName` reservation, activation await |
| [`src/connection.ts`](src/connection.ts) | Connection supervisor: client generations, reconnect policy, attempt budget, disposal |
| [`src/server-context.ts`](src/server-context.ts) | Resource-provider registration and literal server instructions |
| [`src/tools.ts`](src/tools.ts) | Tool bridge: discovery, naming, registration swap, execution, image projection |
| [`src/tasks.ts`](src/tasks.ts) | MCP Tasks driver: `ctx.jobs` background-job promotion, backoff polling, limits, and `tasks/cancel` |
| [`src/task-input.ts`](src/task-input.ts) | Mid-task `elicitation/create` projection, foreground `ctx.userQuestions`, and unattended `'mcp/task-input'` continuation |
| [`src/task-error.ts`](src/task-error.ts) | `McpTaskError` and its machine codes |
| [`src/transport.ts`](src/transport.ts) | Transport factory: stdio spawn with scrubbed env, Streamable HTTP |

The exported `createMcpToolDefinition(ctx, options)` adapts an upstream tool schema and raw-result callback to the same canonical values, errors, and durable image projection. Each callback receives the exact `ToolExecution`, including its Agent and cancellation signal; SDK spec-type validation checks its result before projection. Callers own registration, cancellation deadlines, and provider teardown. The native Cua Driver provider uses this adapter without opening an MCP transport.

### Lifecycle and sync

`apply` resolves the reconnect policy, reserves the `serverName` inside the current registration scope, starts the supervisor, and awaits the initial connection plus discovery. Independent Agent scopes may reuse the same namespace because their tools and transports are isolated; a duplicate inside one scope fails at load. The supervisor serializes every sync — initial, notification, and reconnect — through one queue so two syncs can never interleave their dispose-previous/register-next swap. Disposal cancels pending reconnects, closes the negotiating transport or attached client, waits for the in-flight attempt and queued syncs to quiesce, and unregisters the current generation.

The SDK receives tool-list changes through legacy notifications or a modern subscription. The supervisor queues each re-sync; a fetch failure keeps the previous generation registered, while a registration conflict rolls back the attempted generation. Each outage shares one attempt budget: after `maxAttempts` consecutive failures the tools are unregistered and reconnection stops, and a connection that stays up past `maxDelayMs` resets the budget.

### Tool execution internals

A tool call uses the SDK with the raw name, complete tool definition, JSON arguments, abort signal, and configured timeout. The SDK owns core protocol validation, advertised output-schema validation, and modern request headers; the bridge validates Tasks extension replies. Canonical success is `{ content: JsonValue[], structuredContent? }`, preserving valid MCP JSON blocks for programmatic and PTC mode callers. An MCP `isError` result throws before image persistence. The bridge validates each image batch before saving it; a refusal projects every image as diagnostic text.


### Protocol versions and Tasks

Each connection first probes with `server/discover`. A server with revision 2026-07-28 gets the version and client capabilities in `_meta` on every request and no session. Any other definite answer, or silence from a stdio server, leads to the `initialize` handshake on the SDK's legacy path: the server may keep a Streamable HTTP session (`Mcp-Session-Id`), sends notifications without a subscription, and receives `notifications/cancelled`. An unreachable server, an HTTP 5xx answer, or a refused sign-in fails the attempt without a handshake. When such a session is lost (HTTP 404) or its notification stream cannot be resumed, the connection reconnects and initializes again; disposal ends the session with `DELETE`. A stdio server that exits on the probe is started once more for the handshake, also when it is placed in an environment; if it exits again, the attempt fails with that error. List results carry `ttlMs` and `cacheScope` on 2026-07-28; the SDK serves a repeated list from its per-connection cache while fresh, and `list_changed` notifications evict it. Requests are routed by the SDK's `Mcp-Method` and `Mcp-Name` headers. Existing synchronous tool and resource results retain SDK validation. The pinned SDK result decoder does not support modern Tasks, so the bridge sends Tasks requests directly over the negotiated connection transport and validates replies before returning the final tool result to the SDK.

The [Tasks extension](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks) is advertised in client capabilities. When `ctx.jobs` is mounted and a declared server answers `tools/call` with a task handle, the bridge registers an `mcp` background job and returns the job id immediately so the agent can finish its turn and collect the result later with `job_output` or stop it with `job_kill`. Without `ctx.jobs`, polling runs in the foreground under the tool deadline. Polling uses exponential backoff from `tasks.initialPollIntervalMs` (or `taskPollIntervalMs`) by `tasks.backoffMultiplier` up to `tasks.maxPollIntervalMs`, honors server `pollIntervalMs` up to that cap, and stops at `tasks.maxPollAttempts`, `tasks.maxDurationMs`, or task `ttlMs` expiry. The TTL counts from the server's `createdAt` (a `createdAt` later than the first local observation, which means the server clock is ahead, counts from the first observation instead), so a handle that waited before promotion expires when the server expires it. Invalid task data, changed task IDs, remote failure, and server errors fail the job with a typed `McpTaskError`.

The client declares only elicitation and the Tasks extension; Roots, Sampling and Logging are not provided. A Multi Round-Trip Request (`input_required` result) is retried with the opaque `requestState` echoed and every embedded elicitation answered `decline`, up to `maxInputRounds`; an embedded sampling or roots request fails the call. For mid-task `input_required` elicitation requests, foreground turns (`agent.status === 'running'`) prompt through `ctx.userQuestions` (bounded by `tasks.inputTimeoutMs` and never creating an inbox item), while unattended turns (idle agent or no foreground answerer) dispatch the scoped `'mcp/task-input'` waterfall with a single-shot `continueWith` continuation so an inbox provider can queue an item and submit `tasks/update` once; the request carries `expiresAt` (the task's TTL or maximum duration) for the item's expiry. A request that no provider claims, or whose inbox item expires or is declined, declines the elicitation with a logged `MCP_TASK_INPUT_DECLINED` reason and a job progress line instead of passing silently; the human-inbox plugin claims it when composed. Unsupported task input methods fail the job and request `tasks/cancel`. `job_kill`, caller cancellation, deadline or poll-limit expiry, invalid polling replies, and plugin disposal request `tasks/cancel`; acknowledgement does not guarantee the remote work stopped, and failed cancellation is logged with an unknown remote outcome.

### Environment scrubbing (stdio)

The child environment starts from the subprocess seam's `scrubbedParentEnv()` — ambient names matching `/KEY|PASSWORD|SECRET|TOKEN/i` and ambient `ORSUS_*` names are dropped — and the configured `env` merges on top, so explicit overrides survive. The MCP SDK owns the actual spawn; this package shares the scrub definition, not the spawn path.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the shared tool registry to the bridge's design evidence and worked example configurations.

- [Tools subsystem reference](../../../docs/subsystems/tools.md) — the `ToolRuntime` and `ctx.tools.register()` contract that receives the bridged tools.
- [historical MCP client plugin Agent Note](../../../.agents/notes/archived/feature/2026-07-07-mcp-client-plugin.md) — the naming invariants, discovery and execution design, alternatives, and consequences.
- [Canonical tool output contract reference](../../core/tools/README.md) — how MCP results map into the canonical tool-output contract.
- [Third-party memory MCP guide](../../../docs/user/guide/mcp-memory.md) — three memory-server overlays using this package.
- [Generated configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-mcp-client) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

### Discovered MCP tools

#### What the model sees

After discovery succeeds, SDK-admitted MCP tools appear as native tools named `mcp__<serverName>__<rawName>` (or their deterministic normalized form), with the server description and input schema. A re-sync replaces the generation; disposal or an exhausted reconnect budget removes it. A server without the tools capability connects with an empty tool set.

#### Token effect

The tool descriptions and input schemas enter every request while the tools are registered; re-syncs replace rather than accumulate schemas, and the server-qualified name adds tokens to every tool definition and call. A configured client also enables the [shared resource tools and server-name prompt](../mcp-resources/README.md#model-experience).

#### KV Cache effect

The tool-definition prefix stays stable while the discovered set and schemas are unchanged. A re-sync that adds, removes, renames, or changes a tool replaces definitions and may invalidate reuse from the first changed schema token onward; a reconnect that recovers an unchanged list reproduces identical definitions and stays prefix-stable.

### Tool-call history and results

#### What the model sees

The public tool name and JSON arguments remain in assistant history. For synchronous results, the canonical value retains the complete MCP JSON blocks and optional structured content for programmatic and PTC mode callers; supported image blocks project beside text in their original order after exact route-capability proof. When a Tasks-capable server returns a task handle and `ctx.jobs` is mounted, the tool returns `{ kind: 'background', jobId, taskId }` and renders `started background job <jobId> (MCP task <taskId>). Collect its result with job_output or stop it with job_kill.`, and the owning agent collects the final text with `job_output` once settled. `job_output` carries text only, so the result text follows the same content projection as a synchronous call, appends `structuredContent` as a JSON line, and renders an image block as a diagnostic that says it cannot be delivered as an image. Refused images, audio, embedded resources, resource links, and unknown blocks remain visible as bounded text diagnostics, and MCP `isError` rejects the call before image persistence.

#### Token effect

Arguments, mapped text, and durable image references are retained until compaction. Inline MCP base64 stays only in the execution-local canonical value and is never copied into a session event; the provider reads verified bytes from the attachment store. Audio and embedded-resource payloads stay out of model context.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Server instructions

#### What the model sees

One server-labeled section contains the nonblank instructions returned by each successful connection. Absent or blank instructions add no prompt text. Braces remain literal. A replacement connection publishes its instructions only after discovery succeeds; disposal or exhausted recovery removes the section.

#### Token effect

Server instructions contribute text to model requests while their scoped section is active. Resource documents enter history only through explicit resource reads.

#### KV Cache effect

Unchanged instructions retain identical prompt text. Updated or removed instructions change the next assembled system message and its reusable prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what you cannot do with this plugin and when it needs operational attention. They are current package constraints, not a comparison with other MCP clients or a task backlog.

- **Environment placement needs a bound Agent and a provider** — HTTP servers are not started by the client, `oauth` is unsupported, and the environment must provide the `relayCommand` executable; see the [placement provider](../../experimental/mcp-environment/README.md).
- **Resources are read on demand** — shipped profiles provide the [shared resource service](../mcp-resources/README.md); resource subscriptions and MCP prompt templates are unsupported.
- **Startup and discovery timeouts are inherited from the MCP SDK** — the plugin exposes no separate connection or discovery timeout. Negotiation and discovery use the SDK's 60-second request default; discovery also uses its page limit. Plugin unload closes the transport to interrupt pending startup requests before awaiting teardown.
- **Reconnect handles failed negotiation and transport close** — a failed initial probe or crashed stdio child uses the configured reconnect budget. Once HTTP is connected, request failures use the SDK transport's recovery rather than respawning the connection.
- **Image is the only durable rich-result bridge** — PNG, JPEG, WebP, and GIF enter Native context after exact capability proof. Audio and embedded-resource payloads remain execution-local with explicit diagnostics, while resource links preserve only their name and URI as text.
- **Invalid protocol results or output schemas fail through the SDK** — the bridge does not accept legacy `toolResult` substitutes or bypass advertised schema validation.
- **Older servers have no 2026-07-28 features** — Tasks and Multi Round-Trip Requests need that revision. Synchronous elicitations are declined in both; interactive elicitation is supported for Tasks mid-task input via `ctx.userQuestions` (foreground) and `'mcp/task-input'` (unattended).
- **Background task results are text** — `job_output` cannot carry image blocks, so an image in a completed task result appears only as a diagnostic line; call the tool synchronously, or from a server without Tasks, when the image itself matters.
- **Legacy core Tasks remain unsupported** — task-required 2025-11-25 tools reject at call time. Modern Tasks promote to process-local `ctx.jobs` jobs (`orsus-jobs-local`) when mounted, using `tasks/get`, `tasks/update`, and `tasks/cancel`; because `orsus-jobs-local` keeps live jobs in memory, active MCP task jobs cancel on disposal and do not resume across process restarts or reconnects.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open design questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- The public-name algorithm is a v1 contract pinned by tests; changing it after release would break session history and permission rules.
- An explicit Orsus-owned connection and discovery timeout is an open direction; the SDK's 60-second default bounds startup requests.
- Reconnect ownership for Streamable HTTP is open: per-request retry is SDK behavior, and the supervisor could also own the HTTP generation.
- MCP prompt templates need a separate user-selection and invocation mechanism.
- The pinned MCP SDK is still evolving; a breaking upstream change requires updating the bridge.

</details>
