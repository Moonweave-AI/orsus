/**
 * One-shot MCP connection test: connects with a configuration, lists tools, and disconnects, registering nothing.
 *
 * @module
 */

import { Client, type OAuthClientProvider } from '@modelcontextprotocol/client'
import { resolveProtocolPolicy, versionNegotiationOf } from './connection.ts'
import { createTransport } from './transport.ts'
import { formatClassifiedMcpError } from './uv-runtime.ts'
import type { Config } from './index.ts'

/** What a test connection found. */
export type McpProbeResult =
  | {
    readonly ok: true
    /** Tools the server lists; none are registered. */
    readonly tools: readonly { readonly name: string; readonly description?: string }[]
    /** `modern` for the 2026-07-28 revision, `legacy` for the `initialize` handshake. */
    readonly protocolEra: string
    /** Revision the server and client agreed on. */
    readonly protocolVersion?: string
    readonly durationMs: number
  }
  | {
    readonly ok: false
    /** The connection or listing failure, exactly as the MCP SDK reported it. */
    readonly error: string
    readonly durationMs: number
  }

/**
 * Connect once to a configured server and list its tools without registering them, so a configuration can be checked
 * before it is saved. A stdio configuration starts its command, so callers decide who may test one. The attempt ends
 * at `toolCallTimeoutMs`, and the transport is closed before this resolves.
 * @param config - transport and server settings; `serverName` only labels the client.
 * @param authProvider - optional OAuth provider so OAuth-protected Streamable HTTP servers can be probed with stored grants.
 * @returns the tools and protocol era, or the failure message; never rejects for a connection failure.
 */
export async function testMcpServer(config: Config, authProvider?: OAuthClientProvider): Promise<McpProbeResult> {
  const started = Date.now()
  if (config.placement === 'environment') {
    return { ok: false, error: 'a server placed in an environment starts only for its Agent and cannot be tested from settings', durationMs: 0 }
  }
  const client = new Client(
    { name: 'orsus-mcp-client-test', version: '0.0.1' },
    { versionNegotiation: versionNegotiationOf(resolveProtocolPolicy(config, `mcp-client(${config.serverName})`)) },
  )
  let transport: ReturnType<typeof createTransport>
  try {
    transport = createTransport(config, authProvider)
  } catch (error) {
    return {
      ok: false,
      error: formatClassifiedMcpError(error, config.transport === 'stdio' ? config.command : undefined),
      durationMs: Date.now() - started,
    }
  }
  const signal = AbortSignal.timeout(config.toolCallTimeoutMs)
  try {
    await client.connect(transport, { signal })
    const listed = client.getServerCapabilities()?.tools === undefined
      ? { tools: [] }
      : await client.listTools(undefined, { cacheMode: 'refresh', signal })
    const revision = client.getNegotiatedProtocolVersion()
    return {
      ...revision === undefined ? {} : { protocolVersion: revision },
      ok: true, protocolEra: client.getProtocolEra() ?? 'unknown', durationMs: Date.now() - started,
      tools: listed.tools.map(tool => ({ name: tool.name, ...tool.description === undefined ? {} : { description: tool.description } })),
    }
  } catch (error) {
    const elapsed = Date.now() - started
    if (signal.aborted) {
      return { ok: false, error: `[ORSUS_MCP_TIMEOUT] Connection timed out after ${config.toolCallTimeoutMs}ms`, durationMs: elapsed }
    }
    return {
      ok: false,
      error: formatClassifiedMcpError(error, config.transport === 'stdio' ? config.command : undefined),
      durationMs: elapsed,
    }
  } finally {
    // A transport the client never attached has no client-owned close.
    try { await (client.transport === undefined ? transport.close() : client.close()) } catch (closeError) {
      // The result already says what the probe learned; a close failure only means the child was already gone.
      void closeError
    }
  }
}
