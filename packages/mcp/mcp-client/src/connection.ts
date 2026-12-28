/**
 * Connection supervisor: owns the MCP client/transport generations for one
 * plugin instance, keeps the harness tool registry in sync with the live
 * generation, and — when the connection drops — restarts the configured
 * server with bounded exponential backoff.
 *
 * One outage shares one attempt budget (`maxAttempts` consecutive failed
 * attempts, delays doubling from `initialDelayMs` up to `maxDelayMs`). A
 * connection that stays up past the stability window closes the outage, so
 * the next disconnect starts a fresh budget while a crash-looping server —
 * even one whose connects briefly succeed — still exhausts the cap instead of
 * restarting forever. Exhaustion unregisters the server's tools and stops;
 * disposal (including HMR) is the only way back from that state.
 *
 * @module
 */

import {
  Client, SdkError, SdkErrorCode, SdkHttpError, StreamableHTTPClientTransport,
  type OAuthClientProvider, type Transport, type VersionNegotiationOptions,
} from '@modelcontextprotocol/client'
import type { Context } from '@moonweaveai/cordis'
import { assertNever, type JsonValue } from '@moonweaveai/orsus-util-values'
import type { McpServerState } from '@moonweaveai/orsus-mcp-resources'
import type { ServerContext } from './server-context.ts'
import { MAX_TIMER_DELAY_MS } from '@moonweaveai/orsus-timeout'
import { createTransport } from './transport.ts'
import { describeMcpFailure } from './uv-runtime.ts'
import { SubprocessTransport } from './subprocess-transport.ts'
import { openEnvironmentTransport, resolvePlacement } from './placement.ts'
import { scopeOf } from '@moonweaveai/orsus-scope'
import { renderTaskToolResult, syncTools } from './tools.ts'
import {
  createFileUnreconciledTaskStore, defaultUnreconciledTasksPath, installTasks, resolveTaskPolicy, TASKS_EXTENSION,
  type McpUnreconciledTask, type McpUnreconciledTaskStore, type TaskController,
} from './tasks.ts'
import type { ToolBridgeOptions, ToolDisposers } from './tools.ts'
import type { Config } from './index.ts'

/** Automatic reconnect policy for one MCP server connection. */
export interface ReconnectConfig {
  /** Reconnect automatically after a lost connection (default true). */
  enabled?: boolean
  /** First reconnect delay in milliseconds; doubles per consecutive failed attempt (default 500). */
  initialDelayMs?: number
  /** Backoff ceiling in milliseconds; also the uptime after which the attempt budget resets (default 30000). */
  maxDelayMs?: number
  /** Consecutive failed attempts per outage before giving up for good (default 10). */
  maxAttempts?: number
}

/** Defaults shared by the Config schema and {@link resolveReconnectPolicy}. */
export const RECONNECT_DEFAULTS: Required<ReconnectConfig> = Object.freeze({
  enabled: true,
  initialDelayMs: 500,
  maxDelayMs: 30_000,
  maxAttempts: 10,
})

/** The MCP specification revision every connection tries first; older revisions use the `initialize` handshake. */
export const PINNED_PROTOCOL_VERSION = '2026-07-28'

/** Default Multi Round-Trip Request round limit per call. */
export const DEFAULT_MAX_INPUT_ROUNDS = 10

/** Protocol settings resolved once at plugin load. */
export interface ResolvedProtocolPolicy {
  /** Preferred revision, offered to the server before any older one. */
  readonly protocolVersion: string
  /** The configuration names the revision, so a server without it is refused instead of initialized. */
  readonly strict: boolean
  /** Maximum Multi Round-Trip Request rounds per call. */
  readonly maxInputRounds: number
}

/**
 * The explicit resolve step for protocol settings; programmatic construction may bypass schema defaults and bounds.
 * @param config - resolved plugin config.
 * @param path - diagnostic prefix for thrown messages.
 * @returns the frozen policy.
 * @throws {Error} when the revision is not the pinned one or a numeric bound is violated.
 */
export function resolveProtocolPolicy(config: Config, path: string): ResolvedProtocolPolicy {
  const protocolVersion = config.protocolVersion ?? PINNED_PROTOCOL_VERSION
  if (protocolVersion !== PINNED_PROTOCOL_VERSION) {
    throw new Error(`${path}: protocolVersion must be ${PINNED_PROTOCOL_VERSION}; omit it to also connect to servers with an older revision`)
  }
  const maxInputRounds = config.maxInputRounds ?? DEFAULT_MAX_INPUT_ROUNDS
  if (!Number.isInteger(maxInputRounds) || maxInputRounds < 1) throw new Error(`${path}: maxInputRounds must be a positive integer`)
  return Object.freeze({ protocolVersion, strict: config.protocolVersion !== undefined, maxInputRounds })
}

/**
 * The SDK negotiation for a policy: probe with `server/discover` first, then fall back to the `initialize`
 * handshake unless the configuration requires the preferred revision. An unreachable server, a 5xx answer and
 * a refused sign-in fail in both modes.
 * @param policy - resolved protocol settings.
 * @returns the `versionNegotiation` client option.
 */
export function versionNegotiationOf(policy: ResolvedProtocolPolicy): VersionNegotiationOptions {
  return { mode: policy.strict ? { pin: policy.protocolVersion } : 'auto' }
}

/**
 * Whether a server program ended while it was asked for its revision, so it has to be started again with the
 * `initialize` handshake. The SDK does this itself only for its own stdio transport.
 * @param error - failure of the connection attempt.
 * @param transport - transport of that attempt.
 * @returns true for a negotiation failure whose server process is gone.
 */
function endedAtProbe(error: unknown, transport: Transport | undefined): boolean {
  return error instanceof SdkError && error.code === SdkErrorCode.EraNegotiationFailed
    && transport instanceof SubprocessTransport && transport.processEnded
}

/**
 * Whether a Streamable HTTP error means the server-side session or its notification stream is gone for good.
 * @param error - error the transport reported.
 * @returns true for a 404 answer to a request that carried the session id, and for an exhausted stream resumption.
 */
function endsSession(error: Error): boolean {
  if (error instanceof SdkHttpError) return error.data.status === 404
  // The SDK reports exhausted resumption only as this message; later notifications would be lost silently.
  return error.message.startsWith('Maximum reconnection attempts')
}

/** Default UTF-8 byte limit for attributed server instructions. */
export const DEFAULT_MAX_INSTRUCTION_BYTES = 32_768

// The SDK's stdio transport owns two two-second termination grace periods.
// Keep one additional second for the process-close event that proves the old
// generation is gone; timing out fails closed instead of overlapping children.
const GENERATION_CLOSE_TIMEOUT_MS = 5_000

/** Fully resolved reconnect policy captured at plugin load. */
export type ResolvedReconnectPolicy = Readonly<Required<ReconnectConfig>>

/**
 * The one explicit resolve step from raw reconnect config to the policy the
 * supervisor runs. Programmatic construction may bypass Schemastery
 * normalization, so every default and bound is re-judged here — misconfiguration
 * fails the plugin instance at load.
 *
 * @param config - Raw `reconnect` config; omission uses the defaults.
 * @param path - Diagnostic prefix naming the config location in thrown messages.
 * @returns The frozen resolved policy.
 */
export function resolveReconnectPolicy(config: ReconnectConfig | undefined, path: string): ResolvedReconnectPolicy {
  if (config !== undefined) {
    for (const key of Object.keys(config)) {
      if (!Object.hasOwn(RECONNECT_DEFAULTS, key)) throw new Error(`${path}.${key} is not a reconnect option`)
    }
  }
  const enabled = config?.enabled ?? RECONNECT_DEFAULTS.enabled
  const initialDelayMs = config?.initialDelayMs ?? RECONNECT_DEFAULTS.initialDelayMs
  const maxDelayMs = config?.maxDelayMs ?? RECONNECT_DEFAULTS.maxDelayMs
  const maxAttempts = config?.maxAttempts ?? RECONNECT_DEFAULTS.maxAttempts
  /* jscpd:ignore-start — domain-specific delay validation parallels llm retry-policy; not extractable */
  if (!Number.isFinite(initialDelayMs) || initialDelayMs <= 0 || initialDelayMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`${path}.initialDelayMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs <= 0 || maxDelayMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`${path}.maxDelayMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  if (initialDelayMs > maxDelayMs) {
    throw new Error(`${path}.initialDelayMs must be less than or equal to maxDelayMs`)
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`${path}.maxAttempts must be a positive integer`)
  }
  /* jscpd:ignore-end */
  return Object.freeze({ enabled, initialDelayMs, maxDelayMs, maxAttempts })
}

/** Result from the initial connection attempt, for startup-await semantics. */
export interface ConnectionOutcome {
  /** If the initial connection or tool sync failed, the error; otherwise absent. */
  error?: unknown
}

/** Handle for one plugin instance's supervised connection. */
export interface ConnectionHandle extends ServerContext {
  /**
   * Settles when the first connection attempt completes (success or failure).
   * The supervisor enters its reconnect loop regardless; the caller decides
   * whether a failed startup is fatal via `failOnStartupError`.
   */
  ready: Promise<ConnectionOutcome>
  /**
   * Stop reconnection, close the negotiating transport or live client, wait
   * for the in-flight attempt and queued tool syncs to quiesce, then
   * unregister every tool this server still owns.
   */
  dispose(): Promise<void>
}

/**
 * Start the supervised connection for one MCP server and keep it alive per
 * the reconnect policy.
 *
 * @param ctx - Cordis context providing the `tools` registry and logger.
 * @param config - Resolved plugin config selecting the transport and server identity.
 * @param policy - Resolved reconnect policy from {@link resolveReconnectPolicy}.
 * @param authProvider - OAuth provider whose tokens a Streamable HTTP transport presents and refreshes.
 * @param unreconciledStore - Optional durable store preserving unresolved task outcomes across reconnects and restarts.
 * @returns Handle with a `ready` promise for startup-await and a `dispose` for teardown.
 */
export function startConnection(
  ctx: Context,
  config: Config,
  policy: ResolvedReconnectPolicy,
  authProvider?: OAuthClientProvider,
  unreconciledStore?: McpUnreconciledTaskStore,
): ConnectionHandle {
  const label = `mcp-client(${config.serverName})`
  const durableUnreconciledStore = unreconciledStore ?? createFileUnreconciledTaskStore(defaultUnreconciledTasksPath(config.serverName))
  // Supervisor-scoped memory ledger survives reconnects even when durable disk persistence fails (e.g. ENOSPC).
  const memoryUnreconciled = new Map<string, McpUnreconciledTask>()
  const protocol = resolveProtocolPolicy(config, label)
  const taskPolicy = resolveTaskPolicy(config, label)
  // `environment` placement opens each generation's transport through `ctx.mcpPlacement`.
  const placement = resolvePlacement(config, label, ctx.get('mcpPlacement') !== undefined, scopeOf(ctx) !== undefined)
  const incompleteDisposalMessage = `${label}: transport closure could not be confirmed during disposal — server shutdown may be incomplete`
  const opts: ToolBridgeOptions = {
    registrationFailure: 'contain',
    serverName: config.serverName,
    toolCallTimeoutMs: config.toolCallTimeoutMs,
  }
  // The initial sync uses 'throw' when failOnStartupError is configured, so
  // a registration conflict propagates to the startup-await path. Re-syncs
  // and reconnect syncs always contain conflicts.
  const startupOpts: ToolBridgeOptions = config.failOnStartupError
    ? { ...opts, registrationFailure: 'throw' }
    : opts

  let disposed = false
  /** Aborted at disposal so a pending placement request ends with the plugin. */
  const lifetime = new AbortController()
  const maxInstructionBytes = config.maxInstructionBytes ?? DEFAULT_MAX_INSTRUCTION_BYTES
  let serverInstructions = ''
  /** Revision the live generation negotiated. */
  let revision: string | undefined
  /** Current generation: the connecting or connected client; undefined during backoff waits and after final failure. */
  let client: Client | undefined
  /** Transport-aware close operation paired with {@link client}. */
  let closeClient: (() => Promise<boolean>) | undefined
  /** Live tool registrations owned by this server; only {@link enqueueSync} and dispose swap it. */
  let disposers: ToolDisposers = new Map()
  let reconnectTimer: NodeJS.Timeout | undefined
  /** Consecutive failed connection attempts within the current outage. */
  let failedAttempts = 0
  /** When the current generation finished connect + initial sync; undefined while down. */
  let connectedAt: number | undefined
  /** The real error from the first connection attempt, for startup-await diagnostics. */
  let firstAttemptError: unknown
  /** The most recent attempt failure or lost-connection message; cleared by a successful connect. */
  let lastError: string | undefined
  /** The outage's attempt budget is spent or reconnect is disabled; only a manual reconnect or reload resumes. */
  let givenUp = false

  /** A generation may act only while it is the current one on a live plugin. */
  const isCurrent = (generation: Client): boolean => !disposed && client === generation

  /**
   * Serializes every syncTools call — initial syncs and notification re-syncs
   * across all generations — so two syncs can never interleave their
   * dispose-previous/register-next swap (which would double-dispose one
   * generation and leak another).
   */
  let syncChain: Promise<void> = Promise.resolve()
  function enqueueSync(generation: Client, syncOpts: ToolBridgeOptions = opts): Promise<void> {
    const run = syncChain.then(async () => {
      if (!isCurrent(generation)) return
      disposers = await syncTools(generation, ctx, syncOpts, disposers)
    })
    // The chain tail must survive a failed sync; the enqueuing caller owns reporting.
    syncChain = run.catch(() => {})
    return run
  }

  /** One disconnect decision per generation: the isCurrent guard makes racing close/error signals idempotent. */
  function generationDown(generation: Client): void {
    if (!isCurrent(generation)) return
    lastError ??= 'connection lost'
    client = undefined
    closeClient = undefined
    scheduleReconnect()
  }

  /** Decide retry ownership after a failed connection's close barrier settles. */
  function settleFailedGeneration(generation: Client, quiesced: boolean): void {
    if (!isCurrent(generation)) return
    if (!quiesced) {
      client = undefined
      closeClient = undefined
      ctx.logger.error(`${label}: failed generation could not confirm transport closure — reconnect stopped to avoid overlapping server processes; reload the plugin or restart the Host to retry`)
      return
    }
    generationDown(generation)
  }

  /** Wait for the transport-owned close signal without letting a broken transport wedge teardown forever. */
  function waitForClose(closed: Promise<void>): Promise<boolean> {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => { resolve(false) }, GENERATION_CLOSE_TIMEOUT_MS)
      timeout.unref()
      void closed.then(() => {
        clearTimeout(timeout)
        resolve(true)
      })
    })
  }

  function scheduleReconnect(): void {
    const lostEstablishedConnection = connectedAt !== undefined
    if (!policy.enabled) {
      const message = lostEstablishedConnection
        ? 'connection lost and reconnect is disabled — registered tools will fail until an HMR reload or Host restart'
        : 'connection failed and reconnect is disabled — no tools were registered; reload the plugin or restart the Host to connect'
      ctx.logger.error(`${label}: ${message}`)
      givenUp = true
      return
    }
    // A connection that stayed up past the stability window (= maxDelayMs, the
    // longest backoff spacing) ended the previous outage: start a fresh budget.
    if (connectedAt !== undefined && Date.now() - connectedAt >= policy.maxDelayMs) failedAttempts = 0
    connectedAt = undefined
    failedAttempts += 1
    if (failedAttempts > policy.maxAttempts) {
      givenUp = true
      // Enqueue the give-up disposal so it cannot race an in-flight sync's
      // phase-2 swap (which checks isCurrent inside the queue).
      syncChain = syncChain.then(() => {
        for (const dispose of disposers.values()) dispose()
        disposers = new Map()
        serverInstructions = ''
      })
      ctx.logger.error(`${label}: giving up after ${policy.maxAttempts} consecutive failed reconnect attempts — tools unregistered; reload the plugin or restart the Host to reconnect`)
      return
    }
    const delayMs = Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** (failedAttempts - 1))
    const action = lostEstablishedConnection ? 'connection lost; reconnecting' : 'connection failed; retrying'
    ctx.logger.warn(`${label}: ${action} in ${delayMs}ms (attempt ${failedAttempts}/${policy.maxAttempts})`)
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      settling = connectGeneration(false)
    }, delayMs)
    // An armed reconnect timer must never hold the process open on its own.
    reconnectTimer.unref()
  }

  /**
   * One connection attempt: fresh transport + client (the MCP SDK binds a
   * Protocol to one transport for life), connect, then queue the initial tool
   * sync. The startup flag belongs to the attempt rather than the shared sync
   * queue, so an early notification cannot consume strict startup semantics.
   * Every failure funnels through {@link generationDown}; success arms the
   * onclose-driven disconnect path. Never rejects.
   *
   * @param startup - Whether this is the plugin's activation attempt.
   * @param initializeOnly - Skip the revision probe; set only for the second start of a server that ended at it.
   */
  async function connectGeneration(startup: boolean, initializeOnly = false): Promise<void> {
    const generation = new Client(
      { name: 'orsus-mcp-client', version: '0.0.1' },
      {
        capabilities: { elicitation: {}, extensions: { [TASKS_EXTENSION]: {} } },
        versionNegotiation: initializeOnly ? { mode: 'legacy' } : versionNegotiationOf(protocol),
        inputRequired: { autoFulfill: true, maxRounds: protocol.maxInputRounds },
        cachePartition: config.serverName,
        listChanged: {
          tools: {
            autoRefresh: false,
            debounceMs: 0,
            onChanged: () => { void refreshTools() },
          },
        },
      },
    )
    // No interactive surface exists: embedded elicitation requests are declined. Roots and sampling have no handler.
    generation.setRequestHandler('elicitation/create', () => ({ action: 'decline' }))
    const closed: PromiseWithResolvers<void> = Promise.withResolvers()
    let attemptSettled = false
    let closeObserved = false
    let transport: Transport | undefined
    let taskController: TaskController | undefined
    const hasClosed = (): boolean => closeObserved
    client = generation
    closeClient = closeGeneration
    generation.onclose = () => {
      closeObserved = true
      closed.resolve()
      // A failed connect owns its close barrier in the catch path below. An
      // established generation can transition down directly from this signal.
      if (attemptSettled) generationDown(generation)
    }
    /** Unattached probes close through their transport; attached clients must also report transport closure. */
    async function closeGeneration(): Promise<boolean> {
      await taskController?.dispose()
      // An older Streamable HTTP server keeps a session until the client ends it.
      if (transport !== undefined && httpSessionOf(transport) !== undefined) {
        const ended = transport as StreamableHTTPClientTransport
        await waitForClose(ended.terminateSession().catch((_error: unknown) => {
          // The server is gone or already forgot the session; closing the transport below is all that is left.
        }))
      }
      const attached = generation.transport !== undefined
      try {
        await (attached ? generation.close() : transport?.close())
      } catch (_error) {
        if (!attached) return hasClosed()
      }
      return !attached || hasClosed() || await waitForClose(closed.promise)
    }
    /** The session id of a live Streamable HTTP session; only the `initialize` handshake creates one. */
    function httpSessionOf(open: Transport): string | undefined {
      return config.transport === 'streamable-http' && generation.getProtocolEra() === 'legacy' ? open.sessionId : undefined
    }
    /** An older server that restarts forgets the session, and only a new handshake gets another one. */
    function watchSession(open: Transport): void {
      if (httpSessionOf(open) === undefined) return
      let ending = false
      generation.onerror = (error) => {
        if (ending || !isCurrent(generation) || !endsSession(error)) return
        ending = true
        lastError = describeMcpFailure(error, config.transport === 'stdio' ? config.command : undefined)
        // Closing raises `onclose`, which starts the supervised reconnect.
        void closeGeneration()
      }
    }
    async function refreshTools(): Promise<void> {
      if (!isCurrent(generation)) return
      ctx.logger.info(`${label}: tool list changed, re-syncing`)
      try {
        await enqueueSync(generation, taskController === undefined ? opts : { ...opts, taskController })
      } catch (error) {
        if (!disposed) ctx.logger.error(`${label}: tool re-sync failed: ${String(error)}`)
      }
    }
    let instructions: string
    try {
      transport = placement.kind === 'environment'
        ? await openEnvironmentTransport(
          ctx.mcpPlacement, { owner: scopeOf(ctx) as object, serverName: config.serverName, signal: lifetime.signal }, config, placement,
        )
        : createTransport(config, authProvider)
      await generation.connect(transport)
      if (hasClosed()) {
        attemptSettled = true
        generationDown(generation)
        return
      }
      if (!isCurrent(generation)) {
        if (!await closeGeneration()) ctx.logger.error(incompleteDisposalMessage)
        return
      }
      taskController = installTasks({
        ctx,
        client: generation,
        transport,
        serverName: config.serverName,
        policy: taskPolicy,
        requestTimeoutMs: config.toolCallTimeoutMs,
        renderResult: renderTaskToolResult,
        unreconciledStore: durableUnreconciledStore,
        memoryUnreconciled,
        onOutcomeUnknown: (record) => {
          ctx.logger.warn(
            `${label}: task "${record.taskId}" (${record.rawName}) entered external_outcome_unknown (${record.reason}); `
              + 're-dispatch is blocked until reconciled',
          )
        },
        reportCancelFailure: (error) => {
          ctx.logger.warn(`${label}: task cancellation failed; remote outcome is unknown: ${String(error)}`)
        },
      })
      const serverText = generation.getInstructions()?.trimEnd() ?? ''
      instructions = serverText ? `### MCP server: ${config.serverName}\n\n${serverText}` : ''
      if (Buffer.byteLength(instructions) > maxInstructionBytes) {
        throw new Error(`${label}: server instructions exceed maxInstructionBytes (${maxInstructionBytes})`)
      }
      const syncBase = startup ? startupOpts : opts
      await enqueueSync(generation, { ...syncBase, taskController })
      watchSession(transport)
    } catch (error) {
      if (!initializeOnly && !protocol.strict && isCurrent(generation) && endedAtProbe(error, transport)) {
        const released = await closeGeneration()
        attemptSettled = true
        // The second start belongs to the same attempt; its failure is the one reported and retried.
        if (released && isCurrent(generation)) return connectGeneration(startup, true)
      }
      if (firstAttemptError === undefined) firstAttemptError = error
      lastError = describeMcpFailure(error, config.transport === 'stdio' ? config.command : undefined)
      // Disposal clears current ownership before it closes the generation, so
      // only a live supervisor reports an attempt failure.
      if (isCurrent(generation)) ctx.logger.warn(`${label}: connection attempt failed: ${String(error)}`)
      const quiesced = await closeGeneration()
      attemptSettled = true
      settleFailedGeneration(generation, quiesced)
      return
    }
    attemptSettled = true
    if (hasClosed()) {
      generationDown(generation)
      return
    }
    if (!isCurrent(generation)) return
    serverInstructions = instructions
    revision = generation.getNegotiatedProtocolVersion()
    connectedAt = Date.now()
    lastError = undefined
    givenUp = false
    if (failedAttempts > 0) ctx.logger.info(`${label}: reconnected and re-synced tools (attempt ${failedAttempts}/${policy.maxAttempts})`)
  }

  /** The in-flight (or last settled) connection attempt; dispose awaits it for quiescence. */
  let settling = connectGeneration(true)
  /** The first attempt has settled, so a connection that is not live is recovering rather than starting. */
  let settled = false
  void settling.then(() => { settled = true })

  // The ready promise settles when the first attempt finishes (regardless of
  // success). If the first attempt fails and reconnect is enabled, the
  // supervisor is already scheduling a retry — ready just reports the outcome.
  const ready: Promise<ConnectionOutcome> = settling.then(() => {
    // After settling: if client is set the initial connect+sync succeeded.
    // If not, the supervisor either scheduled a retry (error logged) or gave
    // up (error logged). Either way the outcome is reported with the real error.
    // Note: settling.then() is a microtask; stdio onclose is a macrotask — so
    // a server that crashes AFTER a successful initial sync cannot flip client
    // to undefined before this continuation runs.
    if (client !== undefined) return {}
    /* v8 ignore next -- defensive: firstAttemptError is always set when connect/sync fails */
    return { error: firstAttemptError ?? new Error(`${label}: initial connection failed`) }
  })

  return {
    ready,
    instructions: () => serverInstructions,
    resources: {
      status(): McpServerState {
        const connected = client !== undefined && connectedAt !== undefined
        const status = connected ? 'connected' : givenUp ? 'failed' : settled ? 'reconnecting' : 'connecting'
        return {
          status, toolCount: connected ? disposers.size : 0, failedAttempts: connected ? 0 : failedAttempts,
          maxAttempts: policy.maxAttempts,
          ...lastError === undefined ? {} : { lastError },
          ...connectedAt === undefined ? {} : { connectedAt },
          ...!connected || revision === undefined ? {} : { protocolVersion: revision },
        }
      },
      async reconnect(): Promise<void> {
        if (disposed) throw new Error(`${label}: disposed`)
        // An attempt in flight is already a fresh one.
        if (reconnectTimer === undefined && client !== undefined && connectedAt === undefined) {
          await settling
          return
        }
        if (reconnectTimer !== undefined) {
          clearTimeout(reconnectTimer)
          reconnectTimer = undefined
        }
        const close = closeClient
        client = undefined
        closeClient = undefined
        connectedAt = undefined
        if (close !== undefined && !await close()) {
          ctx.logger.error(incompleteDisposalMessage)
          throw new Error(`${label}: transport closure could not be confirmed — reconnect refused to avoid overlapping server processes`)
        }
        failedAttempts = 0
        givenUp = false
        settling = connectGeneration(false)
        await settling
      },
      async request(request, exec): Promise<JsonValue> {
        const generation = client
        if (!generation || connectedAt === undefined) throw new Error(`${label}: server is disconnected`)
        const options = { signal: exec.signal, timeout: config.toolCallTimeoutMs }
        switch (request.method) {
          case 'resources/list':
            return await generation.listResources(
              request.cursor === undefined ? undefined : { cursor: request.cursor }, options,
            ) as JsonValue
          case 'resources/templates/list':
            return await generation.listResourceTemplates(
              request.cursor === undefined ? undefined : { cursor: request.cursor }, options,
            ) as JsonValue
          case 'resources/read':
            return await generation.readResource({ uri: request.uri }, options) as JsonValue
          /* v8 ignore next 2 -- resource requests are the closed, typed tool operation union */
          default:
            return assertNever(request)
        }
      },
    },
    async dispose(): Promise<void> {
      disposed = true
      lifetime.abort(new Error(`${label}: disposed`))
      serverInstructions = ''
      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer)
        reconnectTimer = undefined
      }
      const close = closeClient
      client = undefined
      closeClient = undefined
      if (close !== undefined && !await close()) {
        ctx.logger.error(incompleteDisposalMessage)
      }
      // Quiesce, don't just request it: the in-flight attempt enqueues its
      // sync before settling, so awaiting both leaves `disposers` final.
      await settling
      await syncChain
      for (const dispose of disposers.values()) dispose()
      disposers = new Map()
    },
  }
}
