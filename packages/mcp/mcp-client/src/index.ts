/**
 * MCP client bridge plugin: connects to an external MCP server and registers
 * its tools on `ctx.tools` under server-qualified public names
 * (`mcp__<serverName>__<rawName>`). Each plugin instance connects to one MCP
 * server; load multiple instances in `cordis.yml` for multiple servers.
 *
 * Namespace plugin (named exports, no default export). Lifecycle is
 * effect-scoped: disposal disconnects from the server, unregisters all tools,
 * and releases the `serverName` namespace reservation. HMR hot-swaps by
 * disposing the old instance and creating a new one; identical `serverName`
 * reproduces identical public tool names.
 *
 * @module @moonweaveai/orsus-mcp-client
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { scopeOf } from '@moonweaveai/orsus-scope'
import { MAX_TIMER_DELAY_MS } from '@moonweaveai/orsus-timeout'
import {
  DEFAULT_MAX_INPUT_ROUNDS, DEFAULT_MAX_INSTRUCTION_BYTES, RECONNECT_DEFAULTS, resolveProtocolPolicy,
  resolveReconnectPolicy, startConnection,
} from './connection.ts'
import type { ReconnectConfig } from './connection.ts'
import { DEFAULT_TASK_POLL_INTERVAL_MS, resolveTaskPolicy } from './tasks.ts'
import type { TaskPollConfig } from './tasks.ts'
import { registerServerContext } from './server-context.ts'
import { createOAuthProvider, credentialOAuthStore, type McpOAuthOptions } from './oauth.ts'
import { assertNoReservedHttpHeaders } from './transport.ts'
import {
  DEFAULT_MAX_FORWARDED_CONNECTIONS, DEFAULT_RELAY_COMMAND, DEFAULT_TERMINATE_GRACE_MS, resolvePlacement,
} from './placement.ts'
import type { McpPlacementKind } from './placement.ts'
import type {} from '@moonweaveai/orsus-credentials'
// Side-effect type import: declaration-merges `ctx.tools` onto Context.
import type {} from '@moonweaveai/orsus-tools'

export { createMcpToolDefinition, publicToolName } from './tools.ts'
export type { McpBackgroundResult, McpResult, McpToolDefinitionOptions } from './tools.ts'
export { createFileUnreconciledTaskStore, defaultUnreconciledTasksPath, McpTaskError } from './tasks.ts'
export type {
  McpTaskErrorCode, McpTaskErrorOptions, McpUnreconciledTask, McpUnreconciledTaskStore, ResolvedTaskPolicy, TaskPollConfig,
} from './tasks.ts'
export type { McpTaskInputClaim, McpTaskInputRequest, McpTaskInputResponse } from './task-input.ts'
export { RelayTunnel } from './relay.ts'
export type { RelayEndpoint, RelaySocket, RelayTunnelOptions } from './relay.ts'
export { testMcpServer } from './probe.ts'
export type { McpProbeResult } from './probe.ts'
export { assertNoReservedHttpHeaders } from './transport.ts'
export {
  assertSafeColabMcpArgs, astralUvReleaseUrl, classifyMcpFailure, COLAB_MCP_COMMIT, COLAB_MCP_GIT_SPEC,
  COLAB_MCP_PYTHON_VERSION, COLAB_MCP_REPO, downloadVerifiedUvArchive, formatClassifiedMcpError,
  mergeProxyAndRuntimeEnv, normalizeColabMcpArgs, resolveStdioSpawnSpec,
} from './uv-runtime.ts'
export type {
  EnsureUvOptions, McpDiagnosticCode, ResolvedStdioSpawn, ResolveStdioOptions,
} from './uv-runtime.ts'
export {
  beginMcpOAuth, completeMcpOAuth, createOAuthProvider, credentialOAuthStore, mcpOAuthStatus, revokeMcpOAuth,
} from './oauth.ts'
export type { McpOAuthOptions, McpOAuthRecord, McpOAuthRevocation, McpOAuthStatus, McpOAuthStore } from './oauth.ts'
export type { ReconnectConfig, ResolvedReconnectPolicy } from './connection.ts'
export type {
  McpPlacementKind, McpPlacementProvider, McpPlacementRequest, McpPlacementTarget, ResolvedPlacement,
} from './placement.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'mcp-client'

/** Services required by this plugin. */
export const inject = ['tools']

/** Default timeout for individual MCP tool calls and resource requests (ms). */
const DEFAULT_TOOL_CALL_TIMEOUT_MS = 60_000

/** Valid `serverName`, kept below the public tool-name budget. */
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/**
 * Live `serverName` reservations per registration scope. Agent-scoped MCP
 * servers may reuse a namespace in another Agent, while global instances and
 * duplicates inside one Agent remain mutually exclusive.
 */
const activeServerNames = new WeakMap<object, Set<string>>()

// ---- Config ----

/** Config for connecting to an MCP server via a spawned child process over stdio. */
export interface StdioConfig {
  /** Selects child-process stdio transport. */
  transport: 'stdio'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique across live mcp-client instances.
   */
  serverName: string
  /** Executable used to start the server. */
  command: string
  /** Arguments passed directly, without shell interpolation. */
  args: string[]
  /** Extra env vars merged on top of scrubbed ambient env. */
  env: Record<string, string>
  /** Working directory for the child process. */
  cwd: string
  /** Timeout per tool call or resource request in milliseconds. */
  toolCallTimeoutMs: number
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /** Maximum UTF-8 bytes of attributed server instructions (default 32768). */
  maxInstructionBytes?: number
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
  /** Minimum and fallback Tasks polling interval in milliseconds (default 1000). */
  taskPollIntervalMs?: number
  /** Polling backoff, poll-count, duration, and mid-task input limits for MCP Tasks; defaults apply in resolve. */
  tasks?: TaskPollConfig
  /**
   * Require the MCP specification revision `2026-07-28`, the only accepted value. Omitted, the
   * connection tries that revision first and uses the `initialize` handshake with a server that lacks it.
   */
  protocolVersion?: string
  /** Maximum Multi Round-Trip Request rounds per call (default 10). */
  maxInputRounds?: number
  /**
   * Where the server runs: `host` (default) starts it on the Host; `environment` starts it inside the environment
   * bound to the owning Agent, which needs an Agent-scoped instance and a mounted `ctx.mcpPlacement` provider.
   */
  placement?: McpPlacementKind
  /** Milliseconds a server or relay process inside an environment may take to exit before it is terminated (default 2000). */
  terminateGraceMs?: number
}

/** Config for connecting to an MCP server over Streamable HTTP (SSE). */
export interface StreamableHttpConfig {
  /** Selects Streamable HTTP transport. */
  transport: 'streamable-http'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique across live mcp-client instances.
   */
  serverName: string
  /** MCP endpoint URL. */
  url: string
  /** Additional headers attached to MCP requests. */
  headers: Record<string, string>
  /**
   * Sign in with OAuth 2.1 (PKCE) instead of static headers. Requires the credential store, which keeps the client
   * registration and tokens; the connector page starts and completes the sign-in.
   */
  oauth?: OAuthConfig
  /** Timeout per tool call or resource request in milliseconds. */
  toolCallTimeoutMs: number
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /** Maximum UTF-8 bytes of attributed server instructions (default 32768). */
  maxInstructionBytes?: number
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
  /** Minimum and fallback Tasks polling interval in milliseconds (default 1000). */
  taskPollIntervalMs?: number
  /** Polling backoff, poll-count, duration, and mid-task input limits for MCP Tasks; defaults apply in resolve. */
  tasks?: TaskPollConfig
  /**
   * Require the MCP specification revision `2026-07-28`, the only accepted value. Omitted, the
   * connection tries that revision first and uses the `initialize` handshake with a server that lacks it.
   */
  protocolVersion?: string
  /** Maximum Multi Round-Trip Request rounds per call (default 10). */
  maxInputRounds?: number
  /**
   * Where the server runs: `host` (default) starts it on the Host; `environment` starts it inside the environment
   * bound to the owning Agent, which needs an Agent-scoped instance and a mounted `ctx.mcpPlacement` provider.
   */
  placement?: McpPlacementKind
  /** Milliseconds a server or relay process inside an environment may take to exit before it is terminated (default 2000). */
  terminateGraceMs?: number
  /** Executable inside the environment that runs the port-forward relay; used only with placement `environment` (default `node`). */
  relayCommand?: string
  /** Maximum simultaneously open forwarded connections; used only with placement `environment` (default 16). */
  maxForwardedConnections?: number
}

/** OAuth sign-in settings of one Streamable HTTP server. */
export interface OAuthConfig {
  /** Callback URL the authorization server returns the person to; the host application serves it. */
  redirectUrl: string
  /** Space-separated scopes to request; omitted lets the server's challenge and metadata decide. */
  scope?: string
  /** Name shown on the consent screen. */
  clientName?: string
  /**
   * HTTPS URL of this client's Client ID Metadata Document. When the authorization server supports it, the URL is the
   * client identifier and no dynamic registration happens.
   */
  clientMetadataUrl?: string
}

/** Configuration for one stdio or Streamable HTTP MCP server. */
export type Config = StdioConfig | StreamableHttpConfig

type StdioConfigInput = Omit<StdioConfig, 'args' | 'env' | 'cwd' | 'toolCallTimeoutMs' | 'failOnStartupError'>
  & Partial<Pick<StdioConfig, 'args' | 'env' | 'cwd' | 'toolCallTimeoutMs' | 'failOnStartupError'>>
type StreamableHttpConfigInput = Omit<StreamableHttpConfig, 'headers' | 'toolCallTimeoutMs' | 'failOnStartupError'>
  & Partial<Pick<StreamableHttpConfig, 'headers' | 'toolCallTimeoutMs' | 'failOnStartupError'>>
type ConfigInput = StdioConfigInput | StreamableHttpConfigInput

const Reconnect: z<ReconnectConfig> = z.object({
  enabled: z.boolean().default(RECONNECT_DEFAULTS.enabled),
  initialDelayMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(RECONNECT_DEFAULTS.initialDelayMs),
  maxDelayMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(RECONNECT_DEFAULTS.maxDelayMs),
  maxAttempts: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(RECONNECT_DEFAULTS.maxAttempts),
})

const Tasks: z<TaskPollConfig> = z.object({
  initialPollIntervalMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS),
  maxPollIntervalMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS),
  backoffMultiplier: z.number().min(1),
  maxPollAttempts: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  maxDurationMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS),
  inputTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS),
})

/* jscpd:ignore-start -- gen-config-catalog accepts only plain keys in each union variant, so the common fields cannot be spread in. */
export const Config = z.union([
  z.object({
    transport: z.const('stdio'),
    serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
    command: z.string().required(),
    args: z.array(String).default([]),
    env: z.dict(z.string().role('secret')).default({}),
    cwd: z.string().default(''),
    toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
    failOnStartupError: z.boolean().default(false),
    maxInstructionBytes: z.number().step(1).min(1).default(DEFAULT_MAX_INSTRUCTION_BYTES),
    reconnect: Reconnect,
    taskPollIntervalMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_TASK_POLL_INTERVAL_MS),
    tasks: Tasks,
    protocolVersion: z.string(),
    maxInputRounds: z.number().step(1).min(1).max(1000).default(DEFAULT_MAX_INPUT_ROUNDS),
    placement: z.union([z.const('host'), z.const('environment')]).default('host'),
    terminateGraceMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_TERMINATE_GRACE_MS),
  }),
  z.object({
    transport: z.const('streamable-http'),
    serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
    url: z.string().required(),
    headers: z.dict(z.string().role('secret')).default({}),
    oauth: z.object({
      redirectUrl: z.string().required(),
      scope: z.string(),
      clientName: z.string(),
      clientMetadataUrl: z.string(),
    }).default(undefined as never),
    toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
    failOnStartupError: z.boolean().default(false),
    maxInstructionBytes: z.number().step(1).min(1).default(DEFAULT_MAX_INSTRUCTION_BYTES),
    reconnect: Reconnect,
    taskPollIntervalMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_TASK_POLL_INTERVAL_MS),
    tasks: Tasks,
    protocolVersion: z.string(),
    maxInputRounds: z.number().step(1).min(1).max(1000).default(DEFAULT_MAX_INPUT_ROUNDS),
    placement: z.union([z.const('host'), z.const('environment')]).default('host'),
    terminateGraceMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_TERMINATE_GRACE_MS),
    relayCommand: z.string().default(DEFAULT_RELAY_COMMAND),
    maxForwardedConnections: z.number().step(1).min(1).default(DEFAULT_MAX_FORWARDED_CONNECTIONS),
  }),
]) as z<ConfigInput, Config>
/* jscpd:ignore-end */

// ---- Plugin apply ----

/**
 * Connect one MCP server and publish its initial tool generation before activation.
 * This entry remains explicitly `async`: Cordis treats a prototype-bearing
 * ordinary function as a constructor, whose returned Promise is not startup work.
 * @param ctx - plugin context carrying the tool registry.
 * @param config - resolved transport and server namespace configuration.
 * @returns startup readiness after connection and initial tool discovery settle.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  // Fail loud at load: reconnect misconfiguration (including programmatic
  // construction that bypassed Schemastery) rejects THIS instance before any
  // effect registers.
  const reconnect = resolveReconnectPolicy(config.reconnect, `mcp-client(${config.serverName}): reconnect`)

  resolveProtocolPolicy(config, `mcp-client(${config.serverName})`)
  resolveTaskPolicy(config, `mcp-client(${config.serverName})`)
  if (config.transport === 'streamable-http') {
    assertNoReservedHttpHeaders(config.headers, `mcp-client(${config.serverName})`)
  }
  resolvePlacement(config, `mcp-client(${config.serverName})`, ctx.get('mcpPlacement') !== undefined, scopeOf(ctx) !== undefined)

  // Reserve the namespace next: a duplicate `serverName` fails THIS instance
  // at load with an actionable error and leaves the earlier instance intact.
  ctx.effect(() => {
    const owner = scopeOf(ctx) ?? ctx.root
    let names = activeServerNames.get(owner)
    if (!names) {
      names = new Set()
      activeServerNames.set(owner, names)
    }
    if (names.has(config.serverName)) {
      throw new Error(
        `mcp-client: serverName "${config.serverName}" is already in use by another mcp-client instance — pick a unique serverName in cordis.yml`,
      )
    }
    names.add(config.serverName)
    return () => void names.delete(config.serverName)
  }, 'mcp-client.serverName')

  // The supervisor owns the client/transport generations, the reconnect
  // loop, and the live tool registrations; disposal stops reconnection,
  // quiesces in-flight work, and unregisters the current generation.
  const oauth = oauthOptionsOf(ctx, config)
  const connection = startConnection(ctx, config, reconnect, oauth === undefined ? undefined : createOAuthProvider(oauth))
  registerServerContext(ctx, config.serverName, connection, oauth)
  let stopping: Promise<void> | undefined
  const dispose = (): Promise<void> => stopping ??= connection.dispose()
  // Cordis announces unload before awaiting an unfinished apply(). Closing
  // the transport here releases startup requests that are still awaiting a reply.
  // oxlint-disable-next-line typescript/no-misused-promises -- Cordis contains observer failures; the effect also awaits this promise.
  ctx.on('internal/plugin', (fiber) => {
    if (fiber !== ctx.fiber || fiber.uid !== null) return
    return dispose()
  }, { global: true })
  ctx.effect(() => dispose, 'mcp-client.connection')

  // Block plugin activation on the initial connection + tool discovery so
  // Cordis consumers observe the tools immediately after the fiber activates.
  // When failOnStartupError is true, a failed initial attempt rejects the
  // fiber (Cordis rolls it back); otherwise the error is logged and the
  // supervisor enters its reconnect loop.
  const outcome = await connection.ready
  if (outcome.error !== undefined && config.failOnStartupError) {
    throw new Error(`mcp-client(${config.serverName}): initial connection or tool synchronization failed`, { cause: outcome.error })
  }
}

/**
 * Resolve the OAuth sign-in options, failing at load when the configuration cannot work.
 * @param ctx - plugin context carrying the credential store.
 * @param config - resolved plugin configuration.
 * @returns the options, or undefined for a server without OAuth.
 */
function oauthOptionsOf(ctx: Context, config: Config): McpOAuthOptions | undefined {
  if (config.transport !== 'streamable-http' || config.oauth === undefined) return undefined
  if (Object.keys(config.headers).some(name => name.toLowerCase() === 'authorization')) {
    throw new Error(`mcp-client(${config.serverName}): static Authorization header cannot be combined with oauth`)
  }
  const credentials = ctx.get('credentials')
  if (credentials === undefined) {
    throw new Error(`mcp-client(${config.serverName}): oauth needs the credential store; mount a credentials provider before this server`)
  }
  return {
    serverUrl: config.url, store: credentialOAuthStore(credentials, config.serverName), redirectUrl: config.oauth.redirectUrl,
    ...config.oauth.scope === undefined ? {} : { scope: config.oauth.scope },
    ...config.oauth.clientName === undefined ? {} : { clientName: config.oauth.clientName },
    ...config.oauth.clientMetadataUrl === undefined ? {} : { clientMetadataUrl: config.oauth.clientMetadataUrl },
  }
}
