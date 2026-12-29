/** OpenSSH connection owner for one version-matched POSIX helper and its independent forwarded streams. */

import type { Socket } from 'node:net'
import { Context, Service } from '@moonweaveai/cordis'
import schema from '@moonweaveai/schemastery'
import { z } from 'zod'
import {
  RemoteHelperClient,
  type HelperHello,
  type HelperLaunch,
  type RemoteHelperConnection,
  type RemoteHelperPtcLaunch,
  type SshStreamEndpoint,
} from '@moonweaveai/orsus-remote-helper'
import {
  ReconnectingRemoteHelperConnection,
  type SshConnectionState,
  type SshConnectionStateChange,
  type SshConnectionStateListener,
} from './reconnect.ts'
import { SshTransport, type SshStrictHostKeyChecking } from './transport.ts'
import type { SshSecretResolver } from './askpass.ts'
import type { PreparedSshSession } from './session.ts'

export {
  SshTransport,
  buildSshArgs,
  buildSshHelperCommand,
  quotePosixShellArg,
  sshBinaryForPlatform,
  validateSshConnectionOptions,
  type SshArgOptions,
  type SshConnectionOptions,
  type SshStrictHostKeyChecking,
  type SshTransportConfig,
} from './transport.ts'
export {
  createAskpassSession,
  type SshAskpassOptions,
  type SshAskpassProcessOptions,
  type SshAskpassSession,
  type SshAskpassConnection,
  type SshHostKeyQuestion,
  type SshSecretResolver,
} from './askpass.ts'
export { readHostKey } from './host-key.ts'
export { sshEnvironment } from './transport.ts'
export { diagnoseSshRoute, preferredAddressArgs, reachSshServer, resolveSshRoute, type SshNetwork, type SshReach, type SshRoute } from './route.ts'
export { SSH_CONNECT_TIMEOUT_SECONDS, SSH_SIGN_IN_MS, SshSession, SshSessionPool, type PreparedSshSession, type SshHandedSession, type SshSessionSpawn } from './session.ts'
export {
  buildProbeCommand,
  execSshCommand,
  classifySshFailure,
  probeHost,
  type SshProblem,
  type SshCommandExecutor,
  type SshCommandOutput,
  type SshHostProbeResult,
  type SshHostProbeTarget,
} from './probe.ts'
export {
  HELPER_NODE_REQUIREMENT,
  REMOTE_NODE_PIN,
  describeRuntimeLimit,
  helperRunsOn,
  runtimeSystemOf,
  type RemoteRuntimePin,
  type RemoteRuntimeSource,
  type RemoteRuntimeSystem,
  type RemoteSystemFacts,
  type SshRuntimeLimit,
  type SshRuntimeLimitReason,
  type SshSetupProgress,
} from './node-runtime.ts'
export {
  PosixSshFallbackConnection,
  REMOTE_NODE_HELPER_HASH,
  REMOTE_NODE_HELPER_SOURCE,
  bootstrapRemoteHelper,
  type SshBootstrapResult,
  type SshBootstrapTarget,
} from './bootstrap.ts'
export {
  DEFAULT_SSH_RECONNECT_POLICY,
  ReconnectingRemoteHelperConnection,
  computeReconnectDelayMs,
  type ManagedRemoteHelperSession,
  type ReconnectingRemoteHelperOptions,
  type SshConnectionState,
  type SshConnectionStateChange,
  type SshConnectionStateListener,
  type SshReconnectPolicy,
} from './reconnect.ts'
export type { HelperLaunch } from '@moonweaveai/orsus-remote-helper'

/** Deployment-owned SSH identity and installed helper; no model argument selects these values. */
export interface Config {
  /** OpenSSH host alias, hostname, or IP address. */
  host: string
  /** Optional SSH username (`-l`). */
  username?: string
  /** Optional SSH TCP port (`-p`, 1..65535). */
  port?: number
  /** Optional private key path (`-i`). */
  identityFile?: string
  /** Absolute deployment-owned known_hosts file for strict verification without OpenSSH config or jump hosts. */
  knownHostsFile?: string
  /** Optional ProxyJump bastion specification (`-J`). */
  proxyJump?: string
  /** OpenSSH client config file (`-F`); defaults to the person's own configuration. */
  sshConfigFile?: string
  /** Sign-in the person chose; without it OpenSSH and its configuration decide. */
  authentication?: 'password' | 'key'
  /** Host key verification policy (`'yes'` or `'accept-new'`); defaults to `'yes'`. */
  strictHostKeyChecking?: SshStrictHostKeyChecking
  /** Whether to forward the local SSH agent; defaults to `false`. */
  forwardAgent?: boolean
  /** Keepalive interval in seconds (`ServerAliveInterval`); defaults to `5`. */
  keepaliveSeconds?: number
  /** Maximum missed keepalives (`ServerAliveCountMax`); defaults to `3`. */
  keepaliveCountMax?: number
  /** Explicit script or self-contained executable invocation. */
  launch: HelperLaunch
  /** Absolute path to the installed or bootstrapped helper entry. */
  helper: string
  /** SHA-256 of that bundled helper; mismatches refuse the connection. */
  helperHash: string
  /** Absolute remote default workspace. */
  workspace: string
  /** Connection and administrative-request deadline, at most 2,147,483,647 milliseconds. */
  requestTimeoutMs?: number
  /** Maximum JSON payload bytes per helper request or response. */
  maxFrameBytes?: number
  /** Maximum ordinary requests; heartbeat and bounded resource cleanup have reserved capacity. */
  maxPending?: number
  /** Remote helper lease; loss of heartbeats starts remote managed cleanup. */
  leaseMs?: number
  /** Reconnect automatically with exponential backoff on transient transport loss. */
  autoReconnect?: boolean
  /** Maximum consecutive reconnect attempts when `autoReconnect` is enabled. */
  reconnectMaxRetries?: number
  /** Initial reconnect backoff delay in milliseconds. */
  reconnectBaseDelayMs?: number
  /** Maximum reconnect backoff delay in milliseconds. */
  reconnectMaxDelayMs?: number
  /** Optional `ctx.remoteHelper` connection name to re-register automatically on reconnect. */
  remoteHelperRegistrationName?: string
  /** Optional lazy secret provider for `SSH_ASKPASS` authentication (same-process only). */
  resolveSecret?: SshSecretResolver
  /** Optional client platform override for cross-platform SSH spawning; defaults to `process.platform`. */
  platform?: NodeJS.Platform
  /** Optional OpenSSH client binary override. */
  sshBinary?: string
  /** Gives the signed-in session that prepared the server (same-process only). */
  takeSession?: () => Promise<PreparedSshSession | undefined>
}

declare module '@moonweaveai/cordis' {
  interface Context { ssh: SshConnection }
  interface Events {
    /**
     * Emitted whenever an {@link SshConnection} changes lifecycle state.
     * @param host - configured SSH host or alias.
     * @param change - current state and optional attempt or error detail.
     * @mode emit
     */
    'ssh/state-changed'(host: string, change: SshConnectionStateChange): void
  }
}

const configValidationSchema = z.object({
  host: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:@-]*$/),
  username: z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  identityFile: z.string().min(1).refine(v => !v.startsWith('-') && !/[\r\n\0]/u.test(v)).optional(),
  knownHostsFile: z.string().min(1).optional(),
  proxyJump: z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:@,-]*$/).optional(),
  sshConfigFile: z.string().min(1).optional(),
  authentication: z.enum(['password', 'key']).optional(),
  strictHostKeyChecking: z.enum(['yes', 'accept-new']).optional(),
  forwardAgent: z.boolean().optional(),
  keepaliveSeconds: z.number().int().min(1).max(3600).optional(),
  keepaliveCountMax: z.number().int().min(1).max(100).optional(),
  launch: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('node-script'),
      node: z.string().startsWith('/'),
      bootstrapPath: z.string().startsWith('/').optional(),
      bootstrapHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    }).strict().refine(
      value => (value.bootstrapPath === undefined) === (value.bootstrapHash === undefined),
      'bootstrapPath and bootstrapHash must be paired',
    ),
    z.object({ kind: z.literal('executable') }).strict(),
  ]),
  helper: z.string().startsWith('/'),
  helperHash: z.string().regex(/^[0-9a-f]{64}$/),
  workspace: z.string().startsWith('/'),
  requestTimeoutMs: z.number().int().positive().max(2_147_483_647).default(30_000),
  maxFrameBytes: z.number().int().positive().max(64 * 1024 * 1024).default(64 * 1024 * 1024),
  maxPending: z.number().int().positive().max(128).default(128),
  leaseMs: z.number().int().min(3000).max(600_000).default(30_000),
  autoReconnect: z.boolean().default(false),
  reconnectMaxRetries: z.number().int().min(0).max(50).default(5),
  reconnectBaseDelayMs: z.number().int().min(10).max(60_000).default(500),
  reconnectMaxDelayMs: z.number().int().min(10).max(300_000).default(15_000),
  remoteHelperRegistrationName: z.string().min(1).optional(),
  resolveSecret: z.custom<SshSecretResolver>(value => typeof value === 'function').optional(),
  platform: z.string().optional(),
  sshBinary: z.string().min(1).optional(),
  takeSession: z.custom<() => Promise<PreparedSshSession | undefined>>(value => typeof value === 'function').optional(),
}).strict()

/** Cross-platform OpenSSH session supporting optional exponential-backoff auto-reconnect. */
export class SshConnection extends Service implements RemoteHelperConnection {
  static Config: schema<Config> = schema.object({
    host: schema.string().required(),
    username: schema.string(),
    port: schema.number(),
    identityFile: schema.string(),
    knownHostsFile: schema.string(),
    proxyJump: schema.string(),
    strictHostKeyChecking: schema.union([schema.const('yes'), schema.const('accept-new')]),
    forwardAgent: schema.boolean(),
    keepaliveSeconds: schema.number(),
    keepaliveCountMax: schema.number(),
    helper: schema.string().required(),
    launch: schema.union([
      schema.object({
        kind: schema.const('node-script').required(),
        node: schema.string().required(),
        bootstrapPath: schema.string(),
        bootstrapHash: schema.string(),
      }),
      schema.object({ kind: schema.const('executable').required() }),
    ]).required(),
    helperHash: schema.string().required(),
    workspace: schema.string().required(),
    requestTimeoutMs: schema.number().default(30_000),
    maxFrameBytes: schema.number().default(64 * 1024 * 1024),
    maxPending: schema.number().default(128),
    leaseMs: schema.number().default(30_000),
    autoReconnect: schema.boolean().default(false),
    reconnectMaxRetries: schema.number().default(5),
    reconnectBaseDelayMs: schema.number().default(500),
    reconnectMaxDelayMs: schema.number().default(15_000),
    remoteHelperRegistrationName: schema.string(),
  })

  /** Verified remote helper coordinates; callers must await this before launch. */
  readonly ready: Promise<HelperHello>
  private readonly managed: RemoteHelperConnection
  private readonly stateListeners = new Set<SshConnectionStateListener>()
  private currentState: SshConnectionState = 'connecting'
  private unregisterRemoteHelper: (() => Promise<void>) | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, 'ssh')
    const validated = configValidationSchema.parse(config)
    const launch: HelperLaunch = validated.launch.kind === 'executable'
      ? { kind: 'executable' }
      : {
        kind: 'node-script',
        node: validated.launch.node,
        ...(validated.launch.bootstrapPath === undefined ? {} : { bootstrapPath: validated.launch.bootstrapPath }),
        ...(validated.launch.bootstrapHash === undefined ? {} : { bootstrapHash: validated.launch.bootstrapHash }),
      }
    const createClient = (): RemoteHelperClient => {
      const transport = new SshTransport({
        host: validated.host,
        username: validated.username,
        port: validated.port,
        identityFile: validated.identityFile,
        knownHostsFile: validated.knownHostsFile,
        proxyJump: validated.proxyJump,
        sshConfigFile: validated.sshConfigFile,
        authentication: validated.authentication,
        strictHostKeyChecking: validated.strictHostKeyChecking,
        forwardAgent: validated.forwardAgent,
        keepaliveSeconds: validated.keepaliveSeconds,
        keepaliveCountMax: validated.keepaliveCountMax,
        resolveSecret: validated.resolveSecret,
        platform: validated.platform as NodeJS.Platform | undefined,
        sshBinary: validated.sshBinary,
        launch,
        helper: validated.helper,
        requestTimeoutMs: validated.requestTimeoutMs,
        takeSession: validated.takeSession,
      })
      return new RemoteHelperClient(transport, {
        launch,
        helperHash: validated.helperHash,
        workspace: validated.workspace,
        requestTimeoutMs: validated.requestTimeoutMs,
        maxFrameBytes: validated.maxFrameBytes,
        maxPending: validated.maxPending,
        leaseMs: validated.leaseMs,
      })
    }

    const syncRegistration = (connection: RemoteHelperConnection): void => {
      const name = validated.remoteHelperRegistrationName
      if (name === undefined) return
      const registry = ctx.get('remoteHelper')
      if (registry === undefined) return
      this.unregisterRemoteHelper = registry.replaceConnection(name, connection)
    }

    const notifyState = (change: SshConnectionStateChange): void => {
      this.currentState = change.state
      for (const listener of [...this.stateListeners]) {
        try { listener(change) } catch (listenerError) { ctx.logger.warn('ssh state listener failed', listenerError) }
      }
      ctx.emit('ssh/state-changed', validated.host, change)
    }

    if (validated.autoReconnect) {
      const reconnecting = new ReconnectingRemoteHelperConnection({
        openSession: () => createClient(),
        policy: {
          enabled: true,
          maxRetries: validated.reconnectMaxRetries,
          baseDelayMs: validated.reconnectBaseDelayMs,
          maxDelayMs: validated.reconnectMaxDelayMs,
        },
        onConnected: (connection) => { syncRegistration(connection) },
      })
      reconnecting.onStateChange(notifyState)
      this.managed = reconnecting
    } else {
      const single = createClient()
      single.onClose((error) => { notifyState({ state: 'disconnected', error }) })
      void single.ready.then(
        () => {
          notifyState({ state: 'connected' })
          syncRegistration(this)
        },
        (error: unknown) => {
          notifyState({ state: 'disconnected', error: error instanceof Error ? error : new Error(String(error)) })
        },
      )
      this.managed = single
    }

    this.ready = this.managed.ready
    ctx.effect(() => async () => {
      await this.unregisterRemoteHelper?.()
      this.unregisterRemoteHelper = undefined
      await this.dispose()
    })
  }

  /** Current SSH connection lifecycle state (`'connecting' | 'connected' | 'reconnecting' | 'disconnected'`). */
  get state(): SshConnectionState {
    return this.currentState
  }

  /**
   * Observe connection state transitions on this SSH connection.
   * @param listener - callback receiving each state change.
   * @returns disposer removing the listener.
   */
  onStateChange(listener: SshConnectionStateListener): () => void {
    this.stateListeners.add(listener)
    return () => { this.stateListeners.delete(listener) }
  }

  /** Hold plugin readiness until the remote identity and helper digest are verified. */
  async [Service.init](): Promise<void> { await this.ready }

  /** Verified remote PTC launch configuration; script deployments require a verified bootstrap. */
  get ptcLaunch(): RemoteHelperPtcLaunch {
    return this.managed.ptcLaunch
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
    return this.managed.request(method, params, result, signal, wait)
  }

  /**
   * Forward one authenticated stream through an independent SSH channel.
   * POSIX stream resets stop establishment without retry. The caller owns reservation cleanup.
   * @param endpoint - private coordinates issued by this connection's helper.
   * @param signal - cancellation of allocation and the resulting socket.
   * @returns a paused socket; attach a consumer before resuming it.
   */
  async connectStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    return this.managed.connectStream(endpoint, signal)
  }

  /** Tear down the helper's remote managed ranges before releasing the SSH client when reachable. */
  dispose(): Promise<void> {
    return this.managed.dispose()
  }
}

export default SshConnection
