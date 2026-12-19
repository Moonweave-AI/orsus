/**
 * Placement seam: where an MCP server process runs. `host` starts it on the Host as before; `environment` asks the
 * `ctx.mcpPlacement` provider for the execution world of the owning Agent's bound environment.
 *
 * @module
 */

import type { Transport } from '@modelcontextprotocol/client'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { ForwardedHttpTransport, RelayTunnel } from './relay.ts'
import { SubprocessTransport } from './subprocess-transport.ts'
import { assertNoReservedHttpHeaders } from './transport.ts'
import type { Config, StreamableHttpConfig } from './index.ts'

/** Where a server process runs. */
export type McpPlacementKind = 'host' | 'environment'

/** Default termination grace for a server or relay process, matching the MCP SDK's stdio transport. */
export const DEFAULT_TERMINATE_GRACE_MS = 2000
/** Default executable inside the environment that runs the relay source. */
export const DEFAULT_RELAY_COMMAND = 'node'
/** Default cap on simultaneously open forwarded connections. */
export const DEFAULT_MAX_FORWARDED_CONNECTIONS = 16

/** What a placement provider is asked for. */
export interface McpPlacementRequest {
  /** Scope key of the requesting plugin instance (the Agent for an Agent-scoped server). */
  readonly owner: object
  /** Configured server name, for diagnostics. */
  readonly serverName: string
  /** Cancels the request. */
  readonly signal: AbortSignal
}

/** The execution world granted to one connection generation. */
export interface McpPlacementTarget {
  /**
   * Which execution world `subprocess` belongs to: `host` is the Host's own process space, `environment` an isolated
   * environment. Consumers decide Host-only rules from this field, never from the identity of `subprocess`.
   */
  readonly world: McpPlacementKind
  /** Starts processes inside the environment. */
  readonly subprocess: SubprocessRuntime
  /** Default working directory inside the environment. */
  readonly workspace: string
  /** Settles when the provider ends the target by itself, for example when the Agent is rebound. */
  readonly closed: Promise<void>
  /**
   * Release the target. Idempotent; the consumer calls it after its processes are gone.
   * @throws when the release could not be confirmed.
   */
  close(): Promise<void>
}

/** Service Definition of `ctx.mcpPlacement`, implemented by a package that knows environments. */
export interface McpPlacementProvider {
  /**
   * Grant the execution world of the owner's bound environment.
   * @param request - owner, server name, and cancellation.
   * @returns the target; the caller closes it exactly once.
   * @throws when the owner has no usable environment.
   */
  open(request: McpPlacementRequest): Promise<McpPlacementTarget>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Placement provider for MCP servers that run inside environments. */
    mcpPlacement: McpPlacementProvider
  }
}

/** Resolved placement of one server, fixed at plugin load. */
export interface ResolvedPlacement {
  /** Where the server runs. */
  readonly kind: McpPlacementKind
  /** Milliseconds a server or relay process may take to exit before it is terminated. */
  readonly graceMs: number
}

/** Forwarding settings of an environment-placed HTTP server. */
interface ForwardSettings {
  readonly url: URL
  readonly relayCommand: string
  readonly maxConnections: number
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

function forwardSettings(config: StreamableHttpConfig, label: string): ForwardSettings {
  assertNoReservedHttpHeaders(config.headers, label)
  if (config.oauth !== undefined) throw new Error(`${label}: oauth is not supported with placement "environment"; the sign-in callback cannot reach a server inside an environment`)
  const url = new URL(config.url)
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(`${label}: placement "environment" reaches only http servers on loopback inside the environment (127.0.0.1, localhost or [::1])`)
  }
  const maxConnections = config.maxForwardedConnections ?? DEFAULT_MAX_FORWARDED_CONNECTIONS
  if (!Number.isInteger(maxConnections) || maxConnections < 1) throw new Error(`${label}: maxForwardedConnections must be a positive integer`)
  const relayCommand = config.relayCommand ?? DEFAULT_RELAY_COMMAND
  if (relayCommand.trim() === '') throw new Error(`${label}: relayCommand must not be empty`)
  return { url, relayCommand, maxConnections }
}

/**
 * The explicit resolve step for placement settings.
 * @param config - resolved plugin config.
 * @param label - diagnostic prefix.
 * @param hasProvider - whether `ctx.mcpPlacement` is mounted.
 * @param owned - whether the plugin instance has an owning scope key.
 * @returns the frozen placement.
 * @throws when `environment` placement lacks a provider or an owner, or a setting cannot work inside an environment.
 */
export function resolvePlacement(config: Config, label: string, hasProvider: boolean, owned: boolean): ResolvedPlacement {
  const placement = config.placement ?? 'host'
  const graceMs = config.terminateGraceMs ?? DEFAULT_TERMINATE_GRACE_MS
  switch (placement) {
    case 'host':
      return Object.freeze({ kind: 'host', graceMs })
    case 'environment':
      break
    /* v8 ignore next 2 -- closed-union exhaustiveness guard */
    default:
      return assertNever(placement)
  }
  if (!hasProvider) throw new Error(`${label}: placement "environment" needs a placement provider; mount @moonweaveai/orsus-experimental-mcp-environment before this server`)
  if (!owned) throw new Error(`${label}: placement "environment" needs an Agent-scoped server; a global instance has no environment to run in`)
  if (!Number.isInteger(graceMs) || graceMs < 1) throw new Error(`${label}: terminateGraceMs must be a positive integer`)
  if (config.transport === 'streamable-http') forwardSettings(config, label)
  return Object.freeze({ kind: 'environment', graceMs })
}

/**
 * Open a transport whose server runs in the execution world granted by the provider.
 * @param provider - the mounted placement provider.
 * @param request - owner, server name, and cancellation.
 * @param config - resolved plugin config that passed {@link resolvePlacement}.
 * @param policy - the placement from {@link resolvePlacement}.
 * @returns a transport that releases the target when closed.
 * @throws when the provider refuses the request.
 */
export async function openEnvironmentTransport(
  provider: McpPlacementProvider,
  request: McpPlacementRequest,
  config: Config,
  policy: ResolvedPlacement,
): Promise<Transport> {
  const target = await provider.open(request)
  const release = (): Promise<void> => target.close()
  if (config.transport === 'stdio') {
    return new SubprocessTransport({
      runtime: target.subprocess,
      argv: [config.command, ...config.args],
      cwd: config.cwd === '' ? target.workspace : config.cwd,
      env: config.env,
      graceMs: policy.graceMs,
      release,
      lost: target.closed,
    })
  }
  const { url, relayCommand, maxConnections } = forwardSettings(config, request.serverName)
  const tunnel = new RelayTunnel({
    runtime: target.subprocess, relayCommand, cwd: target.workspace, graceMs: policy.graceMs, maxConnections,
    endpoint: { host: url.hostname.replace(/^\[|\]$/gu, ''), port: Number(url.port === '' ? '80' : url.port) },
  })
  return new ForwardedHttpTransport({ tunnel, url, headers: config.headers, release, lost: target.closed })
}
