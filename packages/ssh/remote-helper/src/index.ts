/** Transport-agnostic remote-helper service, protocol, schemas, verification, lease and connection helpers. */

import { Context, Service } from '@moonweaveai/cordis'
import schema from '@moonweaveai/schemastery'
import {
  RemoteHelperClient,
  kRebindingFibers,
  type RemoteHelperConnection,
  type RemoteHelperConnectionConfig,
  type RemoteHelperProviderConfig,
} from './connection.ts'
import type { HelperTransport, HelperTransportFactory } from './transport.ts'
import {
  ExecStdioTransport,
  VsockTransport,
  resolveExecStdioTransportConfig,
  resolveVsockTransportConfig,
  type ExecStdioTransportRequest,
  type VsockDialer,
  type VsockTransportRequest,
} from './transports/index.ts'

export {
  RemoteHelperTransportError,
  isConnectionLoss,
  RemoteOperationError,
  SSH_MAX_PROCESS_HANDLES,
  SSH_MAX_TEXT_STREAMS,
  SSH_PROTOCOL_VERSION,
  SshRpcPeer,
} from './protocol.ts'
export type {
  RemoteHelperTransportErrorCode,
} from './protocol.ts'
export {
  deleteResultSchema,
  doneSchema,
  editResultSchema,
  editSchema,
  entriesSchema,
  environmentSchema,
  foregroundSchema,
  helloSchema,
  infoSchema,
  intentSchema,
  mkdirResultSchema,
  outcomeSchema,
  outputSnapshotFrameLimit,
  outputSnapshotSchema,
  pathInfoSchema,
  policySchema,
  preparedSchema,
  processIdSchema,
  remotePath,
  renameResultSchema,
  spawnSchema,
  streamEndpointSchema,
  targetSchema,
  terminalActivitySchema,
  textStreamIdSchema,
  writeBytesResultSchema,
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
export {
  STREAMS_ENDED_BY_HELPER,
  STREAM_BRIDGE_COMMAND,
  endsWithHelper,
  StreamBridgeError,
  parseBridgeArguments,
  runStreamBridge,
} from './stream-bridge.ts'
export type { StreamBridgeIo, StreamBridgeRequest } from './stream-bridge.ts'
export { STREAM_MUX_COMMAND, StreamMux, serveStreamMux } from './stream-mux.ts'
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
  hybridVsockDialer,
  resolveExecStdioTransportConfig,
  resolveVsockTransportConfig,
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

function parseExecStdioRequest(raw: unknown): ExecStdioTransportRequest {
  if (typeof raw !== 'object' || raw === null) throw new Error('exec-stdio transport config must be an object')
  const candidate: Partial<Record<keyof ExecStdioTransportRequest, unknown>> = raw
  if (typeof candidate.openExec !== 'function') throw new Error('exec-stdio openExec must be a function')
  if (typeof candidate.socketDirectory !== 'string') throw new Error('exec-stdio socketDirectory must be a string')
  if (candidate.guestSocketDirectory !== undefined && typeof candidate.guestSocketDirectory !== 'string') {
    throw new Error('exec-stdio guestSocketDirectory must be a string')
  }
  if (typeof candidate.requestTimeoutMs !== 'number') throw new Error('exec-stdio requestTimeoutMs must be a number')
  return {
    openExec: candidate.openExec as ExecStdioTransportRequest['openExec'],
    socketDirectory: candidate.socketDirectory,
    ...(candidate.guestSocketDirectory === undefined ? {} : { guestSocketDirectory: candidate.guestSocketDirectory }),
    requestTimeoutMs: candidate.requestTimeoutMs,
  }
}

function parseVsockRequest(raw: unknown): VsockTransportRequest {
  if (typeof raw !== 'object' || raw === null) throw new Error('vsock transport config must be an object')
  const candidate: Partial<Record<keyof VsockTransportRequest, unknown>> = raw
  if (typeof candidate.dialer !== 'object' || candidate.dialer === null) {
    throw new Error('vsock dialer must be an object with a dial() method')
  }
  const dialerCandidate: Partial<Record<keyof VsockDialer, unknown>> = candidate.dialer
  if (typeof dialerCandidate.dial !== 'function') {
    throw new Error('vsock dialer must be an object with a dial() method')
  }
  if (typeof candidate.adminPort !== 'number') throw new Error('vsock adminPort must be a number')
  if (typeof candidate.requestTimeoutMs !== 'number') throw new Error('vsock requestTimeoutMs must be a number')
  return {
    dialer: candidate.dialer as VsockDialer,
    adminPort: candidate.adminPort,
    requestTimeoutMs: candidate.requestTimeoutMs,
  }
}

declare module '@moonweaveai/cordis' {
  interface Context { remoteHelper: RemoteHelperService }
}

/** Connection factory and transport/connection registry for remote-helper providers. */
export class RemoteHelperService extends Service {
  private readonly rebindingFibers = new Map<object, Set<string>>()
  private readonly transports = new Map<string, HelperTransportFactory>()
  private readonly connections = new Map<string, RemoteHelperConnection>()
  private readonly connectionListeners = new Map<string, Set<() => void>>()

  /**
   * Register `ctx.remoteHelper` in the Cordis context with the built-in `'exec-stdio'` and `'vsock'` transports.
   * @param ctx - owning Cordis context.
   */
  constructor(ctx: Context) {
    super(ctx, 'remoteHelper')
    Object.defineProperty(this, kRebindingFibers, { value: this.rebindingFibers })
    ctx.effect(() => () => { this.rebindingFibers.clear() })
    this.registerTransport('exec-stdio', raw => new ExecStdioTransport(resolveExecStdioTransportConfig(parseExecStdioRequest(raw))))
    this.registerTransport('vsock', raw => new VsockTransport(resolveVsockTransportConfig(parseVsockRequest(raw))))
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
    return this.ctx.effect(() => {
      this.transports.set(normalized, factory as HelperTransportFactory)
      return () => {
        if (this.transports.get(normalized) === factory) this.transports.delete(normalized)
      }
    })
  }

  /**
   * Look up a registered transport factory by kind.
   * @param kind - transport kind identifier.
   * @returns the registered factory, or `undefined` when absent.
   */
  getTransport(kind: string): HelperTransportFactory | undefined {
    const normalized = kind.trim()
    if (normalized.length === 0) return undefined
    return this.transports.get(normalized)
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
    const normalized = kind.trim()
    const factory = normalized.length === 0 ? undefined : this.transports.get(normalized)
    if (factory === undefined) throw new Error(`Remote-helper transport "${normalized}" is not registered`)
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
    return this.publishConnection(normalized, connection)
  }

  /**
   * Atomically register or replace a live {@link RemoteHelperConnection} under a logical connection name.
   * Existing providers watching `name` receive a single change notification and rebind seamlessly.
   * @param name - unique logical connection name referenced by remote-helper provider configs.
   * @param connection - live connection instance.
   * @returns a disposer unregistering this specific connection instance.
   * @throws when `name` is empty.
   */
  replaceConnection(name: string, connection: RemoteHelperConnection): () => Promise<void> {
    const normalized = name.trim()
    if (normalized.length === 0) throw new Error('Remote-helper connection name must be non-empty')
    return this.publishConnection(normalized, connection)
  }

  /** Map `name` to `connection` until disposed; a disposer never removes a later replacement. */
  private publishConnection(name: string, connection: RemoteHelperConnection): () => Promise<void> {
    const dispose = this.ctx.effect(() => {
      this.connections.set(name, connection)
      return () => {
        if (this.connections.get(name) !== connection) return
        this.connections.delete(name)
        this.notifyConnectionChange(name)
      }
    })
    this.notifyConnectionChange(name)
    return dispose
  }

  private notifyConnectionChange(name: string): void {
    for (const listener of [...this.connectionListeners.get(name) ?? []]) {
      try {
        listener()
      } catch (error) {
        this.ctx.logger.error(error)
      }
    }
  }

  /**
   * Look up a registered connection by logical name.
   * @param name - logical connection name.
   * @returns the connection, or `undefined` when absent.
   */
  getConnection(name: string): RemoteHelperConnection | undefined {
    const normalized = name.trim()
    if (normalized.length === 0) return undefined
    return this.connections.get(normalized)
  }

  /**
   * Look up a registered connection by logical name, failing loudly when absent.
   * @param name - logical connection name.
   * @returns the registered {@link RemoteHelperConnection}.
   * @throws when no connection is registered under `name`.
   */
  requireConnection(name: string): RemoteHelperConnection {
    const normalized = name.trim()
    const connection = normalized.length === 0 ? undefined : this.connections.get(normalized)
    if (connection === undefined) throw new Error(`Remote-helper connection "${normalized}" is not registered`)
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
   * @throws when `name` is empty or whitespace-only.
   */
  onConnectionChange(name: string, listener: () => void): () => Promise<void> {
    const normalized = name.trim()
    if (normalized.length === 0) throw new Error('Remote-helper connection name must be non-empty')
    return this.ctx.effect(() => {
      let listeners = this.connectionListeners.get(normalized)
      if (listeners === undefined) {
        listeners = new Set()
        this.connectionListeners.set(normalized, listeners)
      }
      const registered = listeners
      registered.add(listener)
      return () => {
        registered.delete(listener)
        if (registered.size === 0 && this.connectionListeners.get(normalized) === registered) {
          this.connectionListeners.delete(normalized)
        }
      }
    })
  }
}

export default RemoteHelperService
