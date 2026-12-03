/** Transport-agnostic remote-helper service, protocol, schemas, verification, lease and connection helpers. */

import { Context, Service } from '@moonweaveai/cordis'
import schema from '@moonweaveai/schemastery'
import { RemoteHelperClient, type RemoteHelperConnection, type RemoteHelperConnectionConfig, type RemoteHelperProviderConfig } from './connection.ts'
import type { HelperTransport, HelperTransportFactory } from './transport.ts'

export {
  RemoteOperationError,
  SSH_MAX_PROCESS_HANDLES,
  SSH_MAX_TEXT_STREAMS,
  SSH_PROTOCOL_VERSION,
  SshRpcPeer,
} from './protocol.ts'
export {
  doneSchema,
  editResultSchema,
  editSchema,
  entriesSchema,
  environmentSchema,
  foregroundSchema,
  helloSchema,
  infoSchema,
  intentSchema,
  outcomeSchema,
  outputSnapshotFrameLimit,
  outputSnapshotSchema,
  pathInfoSchema,
  policySchema,
  preparedSchema,
  processIdSchema,
  remotePath,
  spawnSchema,
  streamEndpointSchema,
  targetSchema,
  terminalActivitySchema,
  textStreamIdSchema,
  writeResultSchema,
} from './schemas.ts'
export type {
  SshProcessId,
  SshStreamEndpoint,
  SshTextStreamId,
} from './schemas.ts'
export {
  SSH_STREAM_TLS_OPTIONS,
  authenticateStream,
} from './stream-security.ts'
export type {
  HelperChannel,
  HelperTransport,
  HelperTransportFactory,
} from './transport.ts'
export { transportLabel } from './transport.ts'
export {
  verifyHelperArtifact,
} from './verification.ts'
export type {
  HelperArtifactExpectation,
  HelperHello,
} from './verification.ts'
export {
  HelperLease,
  startHelperHeartbeat,
} from './lease.ts'
export {
  PendingOperations,
  RemoteHelperClient,
  RemoteHelperProviderBinding,
  awaitRemoteHelperConnection,
  resolveRemoteHelperConnection,
  resolveRemoteHelperProviderConfig,
} from './connection.ts'
export type {
  HelperLaunch,
  RemoteHelperConnection,
  RemoteHelperConnectionConfig,
  RemoteHelperProviderConfig,
  RemoteHelperProviderSpec,
  RemoteHelperPtcLaunch,
} from './connection.ts'

export {
  EXEC_STDIO_GUEST_SOCKET_DIRECTORY,
  ExecStdioTransport,
  VsockTransport,
  awaitConnected,
  hostSocketPath,
  hybridVsockDialer,
  resolveExecStdioTransportConfig,
  resolveVsockTransportConfig,
  vsockPortFromEndpointPath,
} from './transports/index.ts'
export type {
  ExecSession,
  ExecStdioTransportRequest,
  ExecStdioTransportSpec,
  VsockDialer,
  VsockTransportRequest,
  VsockTransportSpec,
} from './transports/index.ts'

/** Cordis config schema shared by every remote-helper provider; `connection` defaults to `'ssh'`. */
export const remoteHelperProviderConfigSchema: schema<RemoteHelperProviderConfig> = schema.object({
  connection: schema.string().default('ssh'),
})

declare module '@moonweaveai/cordis' {
  interface Context { remoteHelper: RemoteHelperService }
}

/** Connection factory and transport/connection registry for remote-helper providers. */
export class RemoteHelperService extends Service {
  private readonly transports = new Map<string, HelperTransportFactory>()
  private readonly connections = new Map<string, RemoteHelperConnection>()
  private readonly connectionListeners = new Map<string, Set<() => void>>()

  /**
   * Register `ctx.remoteHelper` in the Cordis context.
   * @param ctx - owning Cordis context.
   */
  constructor(ctx: Context) {
    super(ctx, 'remoteHelper')
  }

  /**
   * Register a named {@link HelperTransport} factory under its transport kind.
   * @param kind - unique transport kind identifier (e.g. `'ssh'`, `'exec-stdio'`, `'vsock'`).
   * @param factory - factory constructing a transport from validated transport config.
   * @returns a disposer removing the transport registration.
   * @throws when `kind` is empty or already registered.
   */
  registerTransport<TConfig>(kind: string, factory: HelperTransportFactory<TConfig>): () => Promise<void> {
    const normalized = kind.trim()
    if (normalized.length === 0) throw new Error('Remote-helper transport kind must be non-empty')
    if (this.transports.has(normalized)) throw new Error(`Remote-helper transport "${normalized}" is already registered`)
    this.transports.set(normalized, factory as HelperTransportFactory)
    return this.ctx.effect(() => () => {
      if (this.transports.get(normalized) === factory) this.transports.delete(normalized)
    })
  }

  /**
   * Look up a registered transport factory by kind.
   * @param kind - transport kind identifier.
   * @returns the registered factory, or `undefined` when absent.
   */
  getTransport(kind: string): HelperTransportFactory | undefined {
    return this.transports.get(kind)
  }

  /**
   * List currently registered transport kinds.
   * @returns sorted transport kind names.
   */
  listTransports(): string[] {
    return [...this.transports.keys()].sort()
  }

  /**
   * Construct a {@link HelperTransport} from a registered transport kind.
   * @param kind - registered transport kind identifier.
   * @param config - transport-specific configuration passed to the factory.
   * @returns a fresh {@link HelperTransport}.
   * @throws when `kind` is not registered.
   */
  createTransport(kind: string, config: unknown): HelperTransport {
    const factory = this.transports.get(kind)
    if (factory === undefined) throw new Error(`Remote-helper transport "${kind}" is not registered`)
    return factory(config)
  }

  /**
   * Open a {@link RemoteHelperConnection} over a supplied {@link HelperTransport}.
   * @param transport - concrete carrier implementing {@link HelperTransport}.
   * @param config - validated helper launch, digest, framing, and lease settings.
   * @returns a new {@link RemoteHelperConnection}, disposed when the calling plugin context unloads.
   */
  connect(transport: HelperTransport, config: RemoteHelperConnectionConfig): RemoteHelperConnection {
    const client = new RemoteHelperClient(transport, config)
    this.ctx.effect(() => () => client.dispose())
    return client
  }

  /**
   * Register a live {@link RemoteHelperConnection} under a logical connection name.
   * @param name - unique logical connection name referenced by remote-helper provider configs.
   * @param connection - live connection instance.
   * @returns a disposer unregistering the connection.
   * @throws when `name` is empty or already registered.
   */
  registerConnection(name: string, connection: RemoteHelperConnection): () => Promise<void> {
    const normalized = name.trim()
    if (normalized.length === 0) throw new Error('Remote-helper connection name must be non-empty')
    if (this.connections.has(normalized)) throw new Error(`Remote-helper connection "${normalized}" is already registered`)
    this.connections.set(normalized, connection)
    this.notifyConnectionChange(normalized)
    return this.ctx.effect(() => () => {
      if (this.connections.get(normalized) !== connection) return
      this.connections.delete(normalized)
      this.notifyConnectionChange(normalized)
    })
  }

  private notifyConnectionChange(name: string): void {
    for (const listener of [...this.connectionListeners.get(name) ?? []]) listener()
  }

  /**
   * Look up a registered connection by logical name.
   * @param name - logical connection name.
   * @returns the connection, or `undefined` when absent.
   */
  getConnection(name: string): RemoteHelperConnection | undefined {
    return this.connections.get(name)
  }

  /**
   * Look up a registered connection by logical name, failing loudly when absent.
   * @param name - logical connection name.
   * @returns the registered {@link RemoteHelperConnection}.
   * @throws when no connection is registered under `name`.
   */
  requireConnection(name: string): RemoteHelperConnection {
    const connection = this.connections.get(name)
    if (connection === undefined) throw new Error(`Remote-helper connection "${name}" is not registered`)
    return connection
  }

  /**
   * List currently registered logical connection names.
   * @returns sorted connection names.
   */
  listConnections(): string[] {
    return [...this.connections.keys()].sort()
  }

  /**
   * Observe registration and removal of a named connection.
   * @param name - logical connection name to watch.
   * @param listener - callback invoked after that connection is registered or unregistered.
   * @returns a disposer removing the listener, also run when the calling plugin context unloads.
   */
  onConnectionChange(name: string, listener: () => void): () => Promise<void> {
    let listeners = this.connectionListeners.get(name)
    if (listeners === undefined) {
      listeners = new Set()
      this.connectionListeners.set(name, listeners)
    }
    const registered = listeners
    registered.add(listener)
    return this.ctx.effect(() => () => {
      registered.delete(listener)
      if (registered.size === 0 && this.connectionListeners.get(name) === registered) this.connectionListeners.delete(name)
    })
  }
}

export default RemoteHelperService
