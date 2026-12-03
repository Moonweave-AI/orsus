/** Transport-agnostic remote-helper connection lifecycle and provider connection resolution. */

import type { Socket } from 'node:net'
import type { Context } from '@moonweaveai/cordis'
import schema from '@moonweaveai/schemastery'
import { z } from 'zod'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { SshRpcPeer, SSH_PROTOCOL_VERSION } from './protocol.ts'
import { helloSchema, type SshStreamEndpoint } from './schemas.ts'
import { authenticateStream } from './stream-security.ts'
import type { HelperChannel, HelperTransport } from './transport.ts'
import { verifyHelperArtifact, type HelperHello } from './verification.ts'
import { startHelperHeartbeat } from './lease.ts'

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
  readonly ready: Promise<HelperHello>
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
  private remote: HelperHello | undefined

  /**
   * Open the transport, verify the remote helper handshake, and start the heartbeat loop.
   * @param transport - concrete carrier implementing {@link HelperTransport}.
   * @param config - validated helper launch, digest, framing, and lease settings.
   */
  constructor(
    private readonly transport: HelperTransport,
    private readonly config: RemoteHelperConnectionConfig,
  ) {
    this.ready = this.start()
    // Startup uses Node I/O, local validation, and Error-valued RPC failures.
    void this.ready.catch((error: unknown) => { this.fail(error as Error) })
  }

  /** Verified remote PTC launch configuration; script deployments require a verified bootstrap. */
  get ptcLaunch(): RemoteHelperPtcLaunch {
    if (this.remote === undefined) throw new Error('SSH helper is not ready')
    const launch = this.config.launch
    switch (launch.kind) {
      case 'executable': return { kind: 'embedded', executable: this.remote.executable }
      case 'node-script':
        if (launch.bootstrapPath === undefined) throw new Error('SSH PTC requires a verified bootstrapPath and bootstrapHash')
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

  private async establishStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    const hello = await this.ready
    this.assertOpen()
    const combined = signal === undefined ? this.lifetime.signal : AbortSignal.any([signal, this.lifetime.signal])
    const remote = endpoint.path
    if (!remote.startsWith(`${hello.root}/`) || /[:\r\n\0]/u.test(remote)) throw new Error('SSH helper returned an invalid stream path')
    combined.throwIfAborted()
    const raw = await (this.channel as HelperChannel).openStream(endpoint, combined)
    this.sockets.add(raw)
    raw.once('close', () => { this.sockets.delete(raw) })
    const authenticated = await authenticateStream(raw, endpoint.capability, this.config.requestTimeoutMs, combined)
    this.sockets.add(authenticated)
    authenticated.on('error', () => { authenticated.destroy() })
    authenticated.once('close', () => { this.sockets.delete(authenticated) })
    return authenticated
  }

  private async disposeOnce(): Promise<void> {
    this.closed = true
    this.lifetime.abort(new Error('SSH connection is closing'))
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
      const socketClosures = [...this.sockets].reverse().map(socket => new Promise<void>((resolve) => {
        if (socket.closed) resolve()
        else { socket.once('close', () => { resolve() }); socket.destroy() }
      }))
      const channelClosed = this.channel !== undefined ? this.channel.close() : Promise.resolve()
      await Promise.all([channelClosed, ...socketClosures])
      await this.operations.drain()
      await this.transport.close()
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('SSH connection is closed')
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
    if (this.tearingDown) return
    this.rpc?.close(error)
    for (const socket of [...this.sockets].reverse()) socket.destroy(error)
    void this.channel?.close().catch(() => {})
  }

  private async start(): Promise<HelperHello> {
    const channel = await this.transport.open(this.lifetime.signal)
    this.channel = channel
    this.detachChannelClose = channel.onClose((error) => { this.fail(error) })
    if (this.closed) throw new Error('SSH connection closed before startup')
    const rpc = new SshRpcPeer(channel.input, channel.output, this.config.maxFrameBytes, this.config.maxPending)
    this.rpc = rpc
    rpc.once('closed', (error) => { this.fail(error as Error) })
    const launch = this.config.launch
    const bootstrapPath = launch.kind === 'node-script' ? launch.bootstrapPath : undefined
    const bootstrapHash = launch.kind === 'node-script' ? launch.bootstrapHash : undefined
    const hello = await rpc.request('hello', {
      protocol: SSH_PROTOCOL_VERSION, workspace: this.config.workspace, leaseMs: this.config.leaseMs,
      ...(bootstrapPath === undefined ? {} : { bootstrapPath }),
    }, helloSchema, AbortSignal.timeout(this.config.requestTimeoutMs))
    verifyHelperArtifact(hello, {
      helperHash: this.config.helperHash, kind: launch.kind,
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

/** Cordis config schema shared by every remote-helper provider; `connection` defaults to `'ssh'`. */
export const remoteHelperProviderConfigSchema: schema<RemoteHelperProviderConfig> = schema.object({
  connection: schema.string().default('ssh'),
})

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
 * Look up an active named {@link RemoteHelperConnection} from `ctx.remoteHelper` or Cordis services.
 * @param ctx - Cordis context owning the provider.
 * @param connectionName - configured connection name.
 * @returns the active connection, or `undefined` when not yet available.
 */
function findActiveConnection(ctx: Context, connectionName: string): RemoteHelperConnection | undefined {
  const registry = ctx.get('remoteHelper')
  const registered = registry?.getConnection(connectionName)
  if (registered !== undefined) return registered
  const service = ctx.get(connectionName, true) as RemoteHelperConnection | undefined
  return service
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

/**
 * Wait for a named {@link RemoteHelperConnection} to become ready during provider initialization.
 * @param ctx - Cordis context owning the initializing provider.
 * @param connectionName - configured connection name.
 * @returns the active {@link RemoteHelperConnection} once ready.
 * @throws when the loading connection fails or the provider fiber is disposed before readiness.
 */
export async function awaitRemoteHelperConnection(ctx: Context, connectionName: string): Promise<RemoteHelperConnection> {
  const immediate = findActiveConnection(ctx, connectionName)
  if (immediate !== undefined) {
    await immediate.ready
    return immediate
  }
  const loading = ctx.get(connectionName, false) as Partial<RemoteHelperConnection> | undefined
  if (loading !== undefined && loading.ready !== undefined) {
    await loading.ready
    const active = findActiveConnection(ctx, connectionName)
    if (active !== undefined) return active
    return loading as RemoteHelperConnection
  }
  const resolved = Promise.withResolvers<RemoteHelperConnection>()
  const cleanupFns: Array<() => void> = []
  let settled = false
  const finish = (action: () => void): void => {
    if (settled) return
    settled = true
    action()
    for (const dispose of cleanupFns.splice(0)) dispose()
  }
  const check = (): void => {
    const found = findActiveConnection(ctx, connectionName)
    if (found !== undefined) {
      finish(() => { resolved.resolve(found) })
      return
    }
    const pending = ctx.get(connectionName, false) as Partial<RemoteHelperConnection> | undefined
    if (pending !== undefined && pending.ready !== undefined) {
      void pending.ready.then(
        () => {
          const active = findActiveConnection(ctx, connectionName) ?? (pending as RemoteHelperConnection)
          finish(() => { resolved.resolve(active) })
        },
        (error: unknown) => {
          finish(() => { resolved.reject(error instanceof Error ? error : new Error(String(error))) })
        },
      )
    }
  }
  let detachRegistry: (() => void) | undefined
  const watchRegistry = (): void => {
    detachRegistry?.()
    detachRegistry = undefined
    const registry = ctx.get('remoteHelper')
    if (registry !== undefined) detachRegistry = registry.onConnectionRegistered(connectionName, check)
  }
  watchRegistry()
  cleanupFns.push(() => { detachRegistry?.(); detachRegistry = undefined })
  cleanupFns.push(ctx.on('internal/service', (name) => {
    if (name === 'remoteHelper') watchRegistry()
    if (name === connectionName || name === 'remoteHelper') check()
  }))
  const disposeCancel = ctx.effect(() => () => {
    finish(() => { resolved.reject(new Error(`Remote-helper provider disposed while waiting for connection "${connectionName}"`)) })
  })
  // The effect body only rejects an already-settled wait, so its disposer cannot fail.
  cleanupFns.push(() => { void disposeCancel() })
  check()
  const connection = await resolved.promise
  await connection.ready
  return connection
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
   * Wait for the configured connection to become ready and keep it for later calls.
   * @param ctx - Cordis context owning the provider.
   */
  async bind(ctx: Context): Promise<void> {
    this.bound = await awaitRemoteHelperConnection(ctx, this.spec.connection)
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
