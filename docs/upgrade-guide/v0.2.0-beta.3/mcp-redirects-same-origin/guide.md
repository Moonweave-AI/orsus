---
kind: upgrade-guide
description: "The MCP client no longer follows an HTTP redirect to another scheme, host, or port; set the entry's url to the final address."
---

# MCP servers that redirect to another address no longer connect

English | [中文](guide.zh.md)

## Change

`@moonweaveai/orsus-mcp-client` followed every redirect of a streamable HTTP server and of its sign-in endpoints, so headers and tokens could reach another host. It now follows a redirect only when the scheme, host, and port stay the same, or when `http` on port 80 becomes `https` on port 443 of the same host. `POST` requests are followed only for the statuses 307 and 308. Any other redirect fails the connection with a message such as `Redirect to <address> not followed`, and the server's tools are not registered.

Servers that answer without a redirect behave as before.

## Migration

1. Open the details of a server that stopped connecting and read the address in the message.
2. If you trust that address, set `url` of its `mcp-client` entry to it, in Customize or in your `cordis.yml`, overlays, and patches.
3. Reconnect the server and check that its tools are listed. Sign in again if it uses OAuth.
