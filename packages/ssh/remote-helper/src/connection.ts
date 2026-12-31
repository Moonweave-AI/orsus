/** Transport-agnostic remote-helper connection lifecycle and provider connection resolution. */

import type { Socket } from 'node:net'
import type { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { RemoteHelperTransportError, SshRpcPeer, SSH_PROTOCOL_VERSION } from './protocol.ts'
import { helloSchema, type SshStreamEndpoint } from './schemas.ts'
import { authenticateStream } from './stream-security.ts'
import { transportLabel, type HelperChannel, type HelperTransport } from './transport.ts'
import { raceDeadline } from './transports/channel.ts'
import { verifyHelperArtifact, type HelperHello } from './verification.ts'
import { startHelperHeartbeat } from './lease.ts'

/** Internal symbol owned by {@link RemoteHelperService} to track fibers restarting via `followConnection`. */
export const kRebindingFibers = Symbol('remoteHelper.rebindingFibers')

interface RebindingRegistry {
  readonly [kRebindingFibers]?: Map<object, Set<string>>
}

/** Installed helper invocation; script deployments may also install a PTC bootstrap. */
export type HelperLaunch = {
  /** Run the installed script with a separately installed Node executable. */
  kind: 'node-script'
  /** Absolute remote Node executable. */
  node: string
  /** Absolute remote PTC bootstrap; requires bootstrapHash. */
  bootstrapPath?: string
  /** Lowercase SHA-256 of bootstrapPath; requires that path. */
  bootstrapHash?: string
} | {
  /** Run the helper executable with its embedded Node and PTC worker. */
  kind: 'executable'
}

/** Verified remote PTC launch configuration exposed once the helper handshake succeeds. */
export type RemoteHelperPtcLaunch =
  | { kind: 'embedded'; executable: string }
  | { kind: 'node-script'; executable: string; bootstrapPath: string }

/** Transport-agnostic remote-helper connection consumed by remote fs, subprocess and sandbox providers. */
export interface RemoteHelperConnection {
  /** Verified remote helper coordinates; callers must await this before launch. */
  readonly ready: Promise<HelperHello & {
    /** A limit of this connection that an Agent must know before its first command. Set locally, never by the server. */
    readonly notice?: string
  }>
  /** Verified remote PTC launch configuration; script deployments require a verified bootstrap. */
  readonly ptcLaunch: RemoteHelperPtcLaunch
  /**
   * Send a helper operation; cancellation never replays an ambiguous mutation.
   * @param method - the private helper operation.
   * @param params - JSON request fields validated by the helper.
   * @param result - response validation before returning provider-visible data.
   * @param signal - cancellation, which does not undo completed remote effects.
   * @param wait - allow a process observation to outlast the administrative deadline.
   * @returns the validated remote result.
   */
  request<T>(method: string, params: unknown, result: z.ZodType<T>, signal?: AbortSignal, wait?: boolean): Promise<T>
  /**
   * Establish one authenticated data stream through the underlying transport.
   * @param endpoint - private coordinates issued by this connection's helper.
   * @param signal - cancellation of allocation and the resulting socket.
   * @returns a paused socket; attach a consumer before resuming it.
   */
  connectStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket>
  /** Tear down the helper's remote managed ranges before releasing the transport when reachable. */
  dispose(): Promise<void>
}

/** Validated configuration governing one {@link RemoteHelperClient} session. */
export interface RemoteHelperConnectionConfig {
  /** Explicit script or self-contained executable invocation. */
  readonly launch: HelperLaunch
  /** Lowercase SHA-256 of the installed helper entry; mismatches refuse the connection. */
  readonly helperHash: string
  /** Absolute remote default workspace. */
  readonly workspace: string
  /** Connection and administrative-request deadline, at most 2,147,483,647 milliseconds. */
  readonly requestTimeoutMs: number
  /** Maximum JSON payload bytes per helper request or response. */
  readonly maxFrameBytes: number
  /** Maximum ordinary requests; heartbeat and bounded resource cleanup have reserved capacity. */
  readonly maxPending: number
  /** Remote helper lease; loss of heartbeats starts remote managed cleanup. */
  readonly leaseMs: number
}

/** Non-reconnecting remote-helper client layered over one {@link HelperTransport}. */
export class RemoteHelperClient implements RemoteHelperConnection {
  /** Verified remote helper coordinates; callers must await this before launch. */
  readonly ready: Promise<HelperHello>
  private channel: HelperChannel | undefined
  private detachChannelClose: (() => void) | undefined
  private rpc: SshRpcPeer | undefined
  private stopHeartbeat: (() => void) | undefined
  private closed = false
  private tearingDown = false
  private readonly lifetime = new AbortController()
  private readonly operations = new PendingOperations()
  private disposal: Promise<void> | undefined
  private failure: Error | undefined
  private readonly sockets = new Set<Socket>()
  private readonly closeListeners = new Set<(error: Error) => void>()
  private remote: HelperHello | undefined
  private readonly label: string

  /**
   * Open the transport, verify the remote helper handshake, and start the heartbeat loop.
   * @param transport - concrete carrier implementing {@link HelperTransport}.
   * @param config - validated helper launch, digest, framing, and lease settings.
   */
  constructor(
    private readonly transport: HelperTransport,
    private readonly config: RemoteHelperConnectionConfig,
  ) {
    this.label = transportLabel(transport.kind)
    this.ready = this.start()
    // Startup uses Node I/O, local validation, and Error-valued RPC failures.
    void this.ready.catch((error: unknown) => { this.fail(error as Error) })
  }

  /** Verified remote PTC launch configuration; script deployments require a verified bootstrap. */
  get ptcLaunch(): RemoteHelperPtcLaunch {
    if (this.remote === undefined) throw new Error(`${this.label} helper is not ready`)
    const launch = this.config.launch
    switch (launch.kind) {
      case 'executable': return { kind: 'embedded', executable: this.remote.executable }
      case 'node-script':
        if (launch.bootstrapPath === undefined) throw new Error(`${this.label} PTC requires a verified bootstrapPath and bootstrapHash`)
        return { kind: 'node-script', executable: this.remote.executable, bootstrapPath: launch.bootstrapPath }
      /* v8 ignore next -- Config parsing admits only these two launch kinds. */
      default: return assertNever(launch)
    }
  }

  /**
   * Send a helper operation; cancellation never replays an ambiguous mutation.
   * @param method - the private helper operation.
   * @param params - JSON request fields validated by the helper.
   * @param result - response validation before returning provider-visible data.
   * @param signal - cancellation, which does not undo completed remote effects.
   * @param wait - allow a process observation to outlast the administrative deadline.
   * @returns the validated remote result.
   */
  async request<T>(method: string, params: unknown, result: z.ZodType<T>, signal?: AbortSignal, wait: boolean = false): Promise<T> {
    this.assertOpen()
    await this.ready
    this.assertOpen()
    const bounded = wait ? signal : signal === undefined
      ? AbortSignal.timeout(this.config.requestTimeoutMs)
      : AbortSignal.any([signal, AbortSignal.timeout(this.config.requestTimeoutMs)])
    return (this.rpc as SshRpcPeer).request(method, params, result, bounded)
  }

  /**
   * Establish one authenticated data stream through the transport.
   * @param endpoint - private coordinates issued by this connection's helper.
   * @param signal - cancellation of allocation and the resulting socket.
   * @returns a paused socket; attach a consumer before resuming it.
   */
  async connectStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    return this.track(this.establishStream(endpoint, signal))
  }

  /** Tear down the helper's remote managed ranges before releasing the transport when reachable. */
  dispose(): Promise<void> {
    this.disposal ??= this.disposeOnce()
    return this.disposal
  }

  /**
   * Observe unexpected connection loss so auto-reconnecting owners can recover.
   * @param listener - callback invoked once when the client fails before explicit disposal.
   * @returns a disposer removing the listener.
   */
  onClose(listener: (error: Error) => void): () => void {
    const existing = this.failure
    if (existing !== undefined && !this.closed) {
      queueMicrotask(() => { listener(existing) })
      return () => {}
    }
    this.closeListeners.add(listener)
    return () => { this.closeListeners.delete(listener) }
  }

  private async establishStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    const hello = await this.ready
    this.assertOpen()
    const combined = signal === undefined ? this.lifetime.signal : AbortSignal.any([signal, this.lifetime.signal])
    const remote = endpoint.path
    if (!remote.startsWith(`${hello.root}/`) || /[:\r\n\0]/u.test(remote)) throw new Error(`${this.label} helper returned an invalid stream path`)
    combined.throwIfAborted()
    const channel = this.channel as HelperChannel
    const raw = await channel.openStream(endpoint, combined)
    this.sockets.add(raw)
    const guardRawError = (): void => {}
    raw.on('error', guardRawError)
    raw.once('close', () => {
      raw.off('error', guardRawError)
      this.sockets.delete(raw)
    })
    let authenticated: Socket
    try {
      authenticated = await authenticateStream(raw, endpoint.capability, this.config.requestTimeoutMs, combined, this.label)
    } catch (cause) {
      throw cause
    }
    this.sockets.add(authenticated)
    authenticated.on('error', () => { authenticated.destroy() })
    authenticated.once('close', () => { this.sockets.delete(authenticated) })
    return authenticated
  }

  private async disposeOnce(): Promise<void> {
    this.closed = true
    this.lifetime.abort(new Error(`${this.label} connection is closing`))
    this.stopHeartbeat?.()
    this.stopHeartbeat = undefined
    try {
      await this.ready.catch(() => {})
      if (this.failure === undefined) await this.rpc?.request('close', {}, z.null(), AbortSignal.timeout(this.config.requestTimeoutMs))
    } finally {
      this.tearingDown = true
      this.detachChannelClose?.()
      this.detachChannelClose = undefined
      this.rpc?.close()
      // TLS wrappers release their reads before their underlying sockets close.
      const socketClosures = Promise.all([...this.sockets].reverse().map(socket => new Promise<void>((resolve) => {
        if (socket.closed) resolve()
        else { socket.once('close', () => { resolve() }); socket.destroy() }
      })))
      const boundedSockets = raceDeadline(
        socketClosures,
        this.config.requestTimeoutMs,
        `${this.label} data sockets did not close before the deadline`,
      )
      const channelClosed = this.channel !== undefined ? this.channel.close() : Promise.resolve()
      await Promise.all([channelClosed, boundedSockets])
      await this.operations.drain()
      await this.transport.close()
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new RemoteHelperTransportError(`${this.label} connection is closed`, 'TRANSPORT_DISCONNECTED')
    if (this.failure !== undefined) throw this.failure
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    return this.operations.track(operation)
  }

  private fail(error: Error): void {
    if (this.failure !== undefined) return
    this.failure = error
    this.lifetime.abort(error)
    this.stopHeartbeat?.()
    this.stopHeartbeat = undefined
    const listeners = [...this.closeListeners]
    this.closeListeners.clear()
    if (!this.closed && !this.tearingDown) {
      for (const listener of listeners) {
        try { listener(error) } catch (listenerError: unknown) { console.warn('remote-helper close listener failed', listenerError) }
      }
    }
    if (this.tearingDown) return
    this.rpc?.close(error)
    for (const socket of [...this.sockets].reverse()) socket.destroy(error)
    void this.channel?.close().catch(() => {})
  }

  private async start(): Promise<HelperHello> {
    const channel = await this.transport.open(this.lifetime.signal)
    this.channel = channel
    this.detachChannelClose = channel.onClose((error) => { this.fail(error) })
    // The sign-in has its own budget in the transport and is not part of the handshake deadline.
    await channel.started
    if (this.failure !== undefined) {
      const fault = this.closed ? undefined : channel.startupFault?.()
      if (fault === undefined) throw this.failure
      throw new RemoteHelperTransportError(`${fault}\n${this.failure.message}`, 'TRANSPORT_PROTOCOL_ERROR', { cause: this.failure })
    }
    if (this.closed) throw new Error(`${this.label} connection closed before startup`)
    const rpc = new SshRpcPeer(
      channel.input,
      channel.output,
      this.config.maxFrameBytes,
      this.config.maxPending,
      undefined,
      this.label,
    )
    this.rpc = rpc
    rpc.once('closed', (error) => { this.fail(error as Error) })
    const launch = this.config.launch
    const bootstrapPath = launch.kind === 'node-script' ? launch.bootstrapPath : undefined
    const bootstrapHash = launch.kind === 'node-script' ? launch.bootstrapHash : undefined
    let hello: HelperHello
    try {
      hello = await rpc.request('hello', {
        protocol: SSH_PROTOCOL_VERSION, workspace: this.config.workspace, leaseMs: this.config.leaseMs,
        ...(bootstrapPath === undefined ? {} : { bootstrapPath }),
        ...(channel.socketRoot === undefined ? {} : { socketRoot: channel.socketRoot }),
      }, helloSchema, AbortSignal.timeout(this.config.requestTimeoutMs))
    } catch (error) {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- dispose() can set it while the request is pending
      const fault = this.closed ? undefined : channel.startupFault?.()
      if (fault === undefined || !(error instanceof Error)) throw error
      throw new RemoteHelperTransportError(`${fault}\n${error.message}`, 'TRANSPORT_PROTOCOL_ERROR', { cause: error })
    }
    verifyHelperArtifact(hello, {
      transportKind: this.transport.kind, helperHash: this.config.helperHash, kind: launch.kind,
      ...(bootstrapHash === undefined ? {} : { bootstrapHash }),
    })
    this.remote = hello
    this.stopHeartbeat = startHelperHeartbeat(
      this.config.leaseMs,
      signal => rpc.request('heartbeat', {}, z.null(), signal),
      (error) => { this.fail(error) },
    )
    return hello
  }
}

/** Configuration selecting the remote-helper connection backing a remote provider. */
export interface RemoteHelperProviderConfig {
  /**
   * Name of the remote-helper connection registered on `ctx.remoteHelper` or provided
   * as a Cordis service on `ctx`. Defaults to `'ssh'` when omitted.
   */
  connection?: string
}

/** Resolved provider configuration with its explicit non-empty connection name. */
export interface RemoteHelperProviderSpec {
  /** Connection name used to look up the {@link RemoteHelperConnection}. */
  readonly connection: string
}

/**
 * Resolve optional provider config into an explicit connection spec.
 * @param config - optional provider configuration naming the connection.
 * @returns the resolved spec defaulting `connection` to `'ssh'`.
 * @throws when `connection` is empty or whitespace-only.
 */
export function resolveRemoteHelperProviderConfig(config?: RemoteHelperProviderConfig): RemoteHelperProviderSpec {
  const connection = (config?.connection ?? 'ssh').trim()
  if (connection.length === 0) throw new Error('Remote-helper provider requires a non-empty connection name')
  return { connection }
}

/**
 * Check that a Cordis service named as a connection implements {@link RemoteHelperConnection}.
 * @param value - the service value found under the configured name.
 * @param connectionName - configured connection name, used in the error.
 * @returns the validated connection.
 * @throws when `request`, `connectStream` or `dispose` is not a function.
 */
function assertConnectionService(value: object, connectionName: string): RemoteHelperConnection {
  const candidate: Partial<Record<keyof RemoteHelperConnection, unknown>> = value
  for (const method of ['request', 'connectStream', 'dispose'] as const) {
    if (typeof candidate[method] !== 'function') {
      throw new Error(`Service "${connectionName}" is not a remote-helper connection: it has no ${method}() method`)
    }
  }
  return value as RemoteHelperConnection
}

/**
 * Look up an active named {@link RemoteHelperConnection} from `ctx.remoteHelper` or Cordis services.
 * @param ctx - Cordis context owning the provider.
 * @param connectionName - configured connection name.
 * @returns the active connection, or `undefined` when not yet available.
 * @throws when a Cordis service named `connectionName` is not a remote-helper connection.
 */
function findActiveConnection(ctx: Context, connectionName: string): RemoteHelperConnection | undefined {
  const registered = ctx.get('remoteHelper')?.getConnection(connectionName)
  if (registered !== undefined) return registered
  const service: unknown = ctx.get(connectionName, true)
  if (typeof service !== 'object' || service === null) return undefined
  return assertConnectionService(service, connectionName)
}

/**
 * Resolve an active {@link RemoteHelperConnection} by name, failing loudly when absent.
 * @param ctx - Cordis context owning the provider.
 * @param connectionName - configured connection name.
 * @returns the resolved {@link RemoteHelperConnection}.
 * @throws when no active connection matches `connectionName`.
 */
export function resolveRemoteHelperConnection(ctx: Context, connectionName: string): RemoteHelperConnection {
  const connection = findActiveConnection(ctx, connectionName)
  if (connection === undefined) throw new Error(`Remote-helper connection "${connectionName}" is not available`)
  return connection
}

function markRebinding(ctx: Context, connectionName: string): () => void {
  const tracker = (ctx.get('remoteHelper') as RebindingRegistry | undefined)?.[kRebindingFibers]
  if (tracker === undefined) return () => {}
  let names = tracker.get(ctx.fiber)
  if (names === undefined) {
    names = new Set()
    tracker.set(ctx.fiber, names)
  }
  names.add(connectionName)
  return () => {
    const current = tracker.get(ctx.fiber)
    if (current === undefined) return
    current.delete(connectionName)
    if (current.size === 0) tracker.delete(ctx.fiber)
  }
}

function consumeRebinding(ctx: Context, connectionName: string): boolean {
  const tracker = (ctx.get('remoteHelper') as RebindingRegistry | undefined)?.[kRebindingFibers]
  const names = tracker?.get(ctx.fiber)
  if (names === undefined || !names.has(connectionName)) return false
  names.delete(connectionName)
  if (names.size === 0) tracker?.delete(ctx.fiber)
  return true
}

/**
 * Wait for a named {@link RemoteHelperConnection} to become ready during provider initialization.
 * @param ctx - Cordis context owning the initializing provider.
 * @param connectionName - configured connection name.
 * @returns the active {@link RemoteHelperConnection} once ready.
 * @throws when the loading connection fails, a service under that name is not a connection,
 * or the provider fiber is disposed before readiness.
 * Logs a warning naming the connection when none is resolvable at call time (except across a
 * provider restart triggered by `followConnection` while a previously bound connection is replacing),
 * then waits without a deadline because a not-yet-loaded connection is indistinguishable from a misspelled name.
 */
export async function awaitRemoteHelperConnection(ctx: Context, connectionName: string): Promise<RemoteHelperConnection> {
  const normalized = connectionName.trim()
  const rebinding = consumeRebinding(ctx, normalized)
  const immediate = findActiveConnection(ctx, normalized)
  if (immediate !== undefined) {
    await immediate.ready
    return immediate
  }
  const loading = ctx.get(normalized, false) as Partial<RemoteHelperConnection> | undefined
  if (loading !== undefined && loading.ready !== undefined) {
    await loading.ready
    const active = findActiveConnection(ctx, normalized)
    if (active !== undefined) return active
    return assertConnectionService(loading, normalized)
  }
  if (!rebinding) {
    const registered = ctx.get('remoteHelper')?.listConnections() ?? []
    ctx.logger.warn(
      `Remote-helper provider is waiting for connection "${normalized}", which is neither a registered connection `
      + `(registered: ${registered.length === 0 ? 'none' : registered.join(', ')}) nor a Cordis service; `
      + 'check the provider `connection` setting. It keeps waiting until the connection appears.',
    )
  }
  const resolved = Promise.withResolvers<RemoteHelperConnection>()
  const cleanupFns: Array<() => void> = []
  let settled = false
  let observedPending: Promise<unknown> | undefined
  const finish = (action: () => void): void => {
    if (settled) return
    settled = true
    action()
    for (const dispose of cleanupFns.splice(0)) dispose()
  }
  const check = (): void => {
    let found: RemoteHelperConnection | undefined
    try {
      found = findActiveConnection(ctx, normalized)
    } catch (error) {
      finish(() => { resolved.reject(error instanceof Error ? error : new Error(String(error))) })
      return
    }
    if (found !== undefined) {
      finish(() => { resolved.resolve(found) })
      return
    }
    const pending = ctx.get(normalized, false) as Partial<RemoteHelperConnection> | undefined
    if (pending !== undefined && pending.ready !== undefined && pending.ready !== observedPending) {
      observedPending = pending.ready
      void pending.ready.then(
        () => {
          try {
            const active = findActiveConnection(ctx, normalized) ?? assertConnectionService(pending, normalized)
            finish(() => { resolved.resolve(active) })
          } catch (error) {
            finish(() => { resolved.reject(error instanceof Error ? error : new Error(String(error))) })
          }
        },
        (error: unknown) => {
          finish(() => { resolved.reject(error instanceof Error ? error : new Error(String(error))) })
        },
      )
    }
  }
  let detachRegistry: (() => Promise<void>) | undefined
  const watchRegistry = (): void => {
    void detachRegistry?.()
    detachRegistry = undefined
    const registry = ctx.get('remoteHelper')
    if (registry !== undefined) detachRegistry = registry.onConnectionChange(normalized, check)
  }
  watchRegistry()
  cleanupFns.push(() => { void detachRegistry?.(); detachRegistry = undefined })
  cleanupFns.push(ctx.on('internal/service', (name) => {
    if (name === 'remoteHelper') watchRegistry()
    if (name === normalized || name === 'remoteHelper') check()
  }))
  // Fiber disposal waits for this startup to settle, so the wait must end on the disposal notification itself.
  const rejectDisposed = (): void => {
    finish(() => { resolved.reject(new Error(`Remote-helper provider disposed while waiting for connection "${normalized}"`)) })
  }
  cleanupFns.push(ctx.on('internal/plugin', (fiber) => { if (fiber === ctx.fiber && fiber.uid === null) rejectDisposed() }))
  check()
  const connection = await resolved.promise
  await connection.ready
  return connection
}

/**
 * Restart the provider fiber once its bound connection is no longer the one the name resolves to.
 * Cordis restarts only fibers that inject a service, and the configured name may be a registry entry
 * or a Cordis service chosen by config, so the fiber watches both.
 * @param ctx - Cordis context owning the provider.
 * @param connectionName - configured connection name.
 * @param bound - the connection the provider is bound to.
 */
function followConnection(ctx: Context, connectionName: string, bound: RemoteHelperConnection): void {
  const normalized = connectionName.trim()
  const registered = (): RemoteHelperConnection | undefined => ctx.get('remoteHelper')?.getConnection(normalized)
  // Cordis hands out a fresh traceable wrapper per read, so a service connection has no comparable identity;
  // any provide or removal event for its name after binding therefore means the bound instance is gone.
  const fromRegistry = registered() === bound
  let restarting = false
  const restart = (): void => {
    if (restarting) return
    restarting = true
    const clearRebinding = markRebinding(ctx, normalized)
    ctx.fiber.restart()
      .catch((error: unknown) => { ctx.logger.error(error) })
      .finally(() => { clearRebinding() })
  }
  const checkRegistry = (): void => {
    const current = registered()
    if (fromRegistry ? current !== bound : current !== undefined) restart()
  }
  let detachRegistry: (() => Promise<void>) | undefined
  const watchRegistry = (): void => {
    void detachRegistry?.()
    detachRegistry = ctx.get('remoteHelper')?.onConnectionChange(normalized, checkRegistry)
  }
  watchRegistry()
  ctx.effect(() => () => { void detachRegistry?.(); detachRegistry = undefined })
  ctx.on('internal/service', (name) => {
    if (name === 'remoteHelper') { watchRegistry(); checkRegistry() }
    if (name === normalized && !fromRegistry) restart()
  })
  checkRegistry()
}

/**
 * A provider's resolved connection spec and the connection it binds when its service initializes.
 */
export class RemoteHelperProviderBinding {
  /** Resolved connection spec. */
  readonly spec: RemoteHelperProviderSpec
  private bound: RemoteHelperConnection | undefined

  /**
   * @param config - optional provider configuration naming the connection.
   * @throws when `connection` is empty or whitespace-only.
   */
  constructor(config?: RemoteHelperProviderConfig) {
    this.spec = resolveRemoteHelperProviderConfig(config)
  }

  /**
   * Wait for the configured connection to become ready, keep it for later calls, and restart the provider
   * fiber when that connection is replaced or removed so it rebinds to the new instance.
   * @param ctx - Cordis context owning the provider.
   */
  async bind(ctx: Context): Promise<void> {
    const bound = await awaitRemoteHelperConnection(ctx, this.spec.connection)
    this.bound = bound
    followConnection(ctx, this.spec.connection, bound)
  }

  /**
   * Return the bound connection, or resolve the configured one when the provider has not bound yet.
   * @param ctx - Cordis context owning the provider.
   * @returns the active connection.
   * @throws when no active connection matches the configured name.
   */
  connection(ctx: Context): RemoteHelperConnection {
    return this.bound ?? resolveRemoteHelperConnection(ctx, this.spec.connection)
  }
}

/** In-flight operations that teardown waits for, including ones started while it waits. */
export class PendingOperations {
  private readonly operations = new Set<Promise<unknown>>()

  /**
   * Track an operation until it settles.
   * @param operation - the operation to track.
   * @returns the same operation.
   */
  track<T>(operation: Promise<T>): Promise<T> {
    this.operations.add(operation)
    void operation.finally(() => { this.operations.delete(operation) }).catch(() => {})
    return operation
  }

  /** Resolve once every tracked operation, including any added while waiting, has settled. */
  async drain(): Promise<void> {
    while (this.operations.size > 0) await Promise.allSettled([...this.operations])
  }
}
