---
description: "Placement provider that starts MCP servers inside the environment bound to an Agent and reaches HTTP servers through port forwarding."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-mcp-environment

English | [中文](README.zh.md)

## Summary

Provides `ctx.mcpPlacement`, the provider of the placement seam that `@moonweaveai/cantilune-mcp-client` consumes. An MCP server configured with `placement: environment` runs inside the environment bound to its Agent instead of on the Host: stdio servers start through the environment's subprocess runtime, and HTTP servers that listen on loopback inside the environment are reached through a relay process, with no listener on the Host. The server process is visible only inside the environment.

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

Choose this package when an Agent works inside a bound environment and its MCP servers must run next to that environment's files and tools, or must not run on the Host. Mount it in the same Agent-scoped composition as the MCP client entries and after `@moonweaveai/cantilune-experimental-environment`; it has no configuration fields.

### Minimal configuration

```yaml
- name: '@moonweaveai/cantilune-experimental-mcp-environment'

- name: '@moonweaveai/cantilune-mcp-client'
  config:
    serverName: files
    transport: stdio
    command: mcp-files
    placement: environment
```

An HTTP server uses `transport: streamable-http`, a loopback `url` such as `http://127.0.0.1:8123/mcp`, and `placement: environment`. The server must already listen on that address inside the environment; the client does not start it. The placement fields of `@moonweaveai/cantilune-mcp-client` (`terminateGraceMs`, `relayCommand`, `maxForwardedConnections`) are described in its README. A client entry with `placement: environment` fails at load when this package is not mounted, when the entry is not Agent-scoped, or when its settings cannot work inside an environment.

An Agent must be bound to an environment (`/environment`) before its environment-placed servers can connect. Until then the connection fails with `MCP_PLACEMENT_NOT_BOUND` and the client's reconnect budget applies. Rebinding the Agent ends the running servers and the client reconnects them inside the new environment.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Granting.** `open()` identifies the requesting Agent, reads its binding from `ctx.environmentBindings`, and leases the bound environment. A host-world binding grants the host subprocess runtime; a `remote-helper` connection is registered under a private name and wrapped in a `RemoteHelperSubprocessRuntime` mounted in an isolated `subprocess` scope. Other connection kinds fail with `MCP_PLACEMENT_UNSUPPORTED`.

**Release.** `target.close()` stops the runtime, unregisters the connection name, and releases the lease. The client calls it after its server or relay processes are gone and again on every reconnect generation. Targets are tracked per session; `environment/changed`, `agent/disposed`, and plugin disposal settle `target.closed`, which makes the client close its transport and reconnect.

**Port forwarding.** The client starts one `node -e` relay per HTTP connection inside the environment. The relay copies its stdio to the server's loopback port, and the client speaks HTTP over that pipe. Relay failures reach the model-visible error as a fixed message with at most 200 characters of the relay's own diagnostic.

<a id="further-exploration"></a>
## Further Exploration

- [MCP client package](../../mcp/mcp-client/README.md): the placement fields and the seam this package implements.
- [Environment package](../environment/README.md): leases and the Agent binding.
- [MCP subsystem](../../../docs/subsystems/mcp.md): where environment placement fits.

<a id="model-experience"></a>
## Model Experience

### MCP environment placement

#### What the model sees

Nothing changes in tool names, schemas, or prompt text. Tools of an environment-placed server appear as `mcp__<serverName>__<tool>` like any other. Placement failures reach the model only as the failed tool call or as an absent tool set.

#### Token effect

Zero direct token effect.

#### KV Cache effect

This package appends or modifies no model-visible messages, so an existing prompt prefix stays reusable. Rebinding the Agent reconnects its servers, which can change the tool set at the next turn.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **HTTP servers are not started for you.** The server must already listen on loopback inside the environment; starting it is the job of the image or of a stdio-style launcher.
- **The environment needs `node`.** The relay is a `node -e` program, so the environment image must provide the executable named by `relayCommand`.
- **`env` of a stdio server becomes the process environment inside the environment.** Keep credentials in the egress gateway rather than in `env`.
- **No OAuth.** The sign-in callback cannot reach a server inside an environment, so `oauth` with environment placement fails at load.
- **The Agent must be bound first.** Servers of an unbound Agent keep retrying until the reconnect budget ends.
- **No end-to-end run over the shipped helper image yet.** The Docker end-to-end test places servers through a test-only `docker exec` runtime because the env-core helper image is not built in this repository's test environment.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
