/**
 * Transport factory: creates the appropriate MCP transport based on the
 * plugin's resolved config. Stdio spawns a child process (with credential
 * scrubbing); Streamable HTTP connects to a URL.
 *
 * @module
 */

import type { OAuthClientProvider, Transport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { scrubbedParentEnv } from '@moonweaveai/orsus-subprocess'
import type { Config } from './index.ts'
import { resolveStdioSpawnSpec } from './uv-runtime.ts'

/**
 * The subprocess seam's scrubbed parent env (credential-shaped and stale
 * `ORSUS_*` names dropped), plus the spec's explicit env. The MCP SDK owns the
 * actual spawn, so this transport shares the scrub definition rather than the
 * spawn path.
 */
function buildChildEnv(extra: Record<string, string>): Record<string, string> {
  return { ...scrubbedParentEnv(), ...extra }
}

/** Protocol- and transport-owned HTTP headers that server config may never override (lowercase). */
const RESERVED_HTTP_HEADERS = new Set([
  'mcp-protocol-version',
  'mcp-method',
  'mcp-name',
  'mcp-session-id',
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
])

/**
 * Reject configured HTTP headers that would spoof MCP 2026-07-28 protocol or
 * HTTP framing headers.
 * @param headers - configured static HTTP headers map.
 * @param label - diagnostic prefix naming the owning server config.
 * @throws {Error} when any header name matches a reserved protocol or framing header.
 */
export function assertNoReservedHttpHeaders(headers: Readonly<Record<string, string>>, label = 'mcp-client'): void {
  for (const name of Object.keys(headers)) {
    if (RESERVED_HTTP_HEADERS.has(name.toLowerCase())) {
      throw new Error(`${label}: header "${name}" is reserved by MCP/HTTP and cannot be overridden in config.headers`)
    }
  }
}

/**
 * Create an MCP transport from the resolved plugin config.
 *
 * @param config - Resolved plugin config discriminated on `transport`.
 * @param authProvider - OAuth provider for a Streamable HTTP server that signs in; ignored by stdio.
 * @returns A connected-ready MCP Transport (stdio or Streamable HTTP).
 */
export function createTransport(config: Config, authProvider?: OAuthClientProvider): Transport {
  switch (config.transport) {
    case 'stdio': {
      const resolved = resolveStdioSpawnSpec(config.command, config.args, buildChildEnv(config.env))
      return new StdioClientTransport({
        command: resolved.command,
        args: [...resolved.args],
        env: { ...resolved.env },
        ...(config.cwd.trim() === '' ? {} : { cwd: config.cwd }),
      })
    }
    case 'streamable-http':
      assertNoReservedHttpHeaders(config.headers, `mcp-client(${config.serverName})`)
      return new StreamableHTTPClientTransport(
        new URL(config.url),
        { requestInit: { headers: config.headers }, ...authProvider === undefined ? {} : { authProvider } },
      )
  }
}
