---
kind: upgrade-guide
description: "The MCP client pins specification revision 2026-07-28 and no longer falls back to the session-handshake protocol, so servers that still require `initialize` fail to connect."
---

# MCP client pinned to revision 2026-07-28

English | [中文](guide.zh.md)

## Change

`@moonweaveai/cantilune-mcp-client` now speaks only MCP 2026-07-28: every request carries the protocol version and client capabilities, and no session is initialized. Previously the client probed the server and fell back to the 2025-11-25 `initialize` handshake. A server that answers only `initialize` now fails the connection (and `testMcpServer`) with the SDK's negotiation error.

The client declares only the elicitation capability and the Tasks extension. Elicitation requests are declined. Roots, Sampling and Logging are not provided, so a server that asks for them through a Multi Round-Trip Request fails that call.

Three configuration fields are new: `protocolVersion` (default and only accepted value `2026-07-28`), `maxInputRounds` (default 10), and `oauth.clientMetadataUrl` (HTTPS URL of a Client ID Metadata Document, used as the client identifier when the authorization server supports it). Any other `protocolVersion` fails at load.

## Migration

1. Upgrade each MCP server you run to a release that supports MCP 2026-07-28 (stateless requests and `server/discover`). Servers built on the current official TypeScript SDK already do.
2. Remove any `protocolVersion` value other than `2026-07-28` from `mcp-client` entries in your `cordis.yml`, overlays, and patches.
3. For a remote server whose authorization server supports Client ID Metadata Documents, publish the document over HTTPS and set `oauth.clientMetadataUrl` to its URL to skip dynamic registration.
4. Check each server with the connector page's connection test, or confirm the server's tools appear after startup. A failed negotiation is logged by `mcp-client(<serverName>)`.
