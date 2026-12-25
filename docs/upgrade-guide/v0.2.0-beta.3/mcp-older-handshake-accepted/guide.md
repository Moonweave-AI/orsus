---
kind: upgrade-guide
description: "The MCP client also connects to servers of the older initialize handshake; only an explicit protocolVersion still refuses them."
---

# MCP servers with the older handshake are accepted

English | [中文](guide.zh.md)

## Change

`@moonweaveai/orsus-mcp-client` accepted only MCP revision 2026-07-28, so a server that answers only `initialize` failed to connect. It now tries 2026-07-28 first and, when the server does not have it, connects with the `initialize` handshake. Servers with 2026-07-28 behave as before.

`protocolVersion` in `mcp-client` configuration no longer defaults to `2026-07-28`. Setting it keeps the previous strict behavior for that server. `testMcpServer` can now succeed with `protocolEra: 'legacy'`, and it and the connection state report `protocolVersion`.

A server that was failing before now connects, and its tools are registered without any other action.

## Migration

1. To keep refusing older servers, add `protocolVersion: '2026-07-28'` to each `mcp-client` entry in your `cordis.yml`, overlays, and patches.
2. Otherwise do nothing.
3. To check, open the connector's details and read the MCP revision.
