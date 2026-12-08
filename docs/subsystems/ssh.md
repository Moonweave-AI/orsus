# SSH

English | [中文](ssh.zh.md)

The [remote-helper and SSH provider family](../../packages/ssh/README.md) supplies a remote filesystem/process world through a transport-agnostic helper protocol and deployment-owned transports such as OpenSSH. The Harness, model transport and Session storage remain on the host. The family implements the existing filesystem, subprocess and sandbox APIs; it introduces no SSH-specific model tools.

## Execution coordinates

Filesystem identities, executable lookup, process cwd, sandbox workspace roots and language-server file URLs refer to the SSH host. Providers canonicalize paths where the files exist, preserving filesystem interpretation of `symlink/..`. The policy resolver carries absolute execution-world spelling without trying to resolve remote paths on the Harness host.

`processPath()` supplies a path usable by the paired subprocess provider. `processPathFromHostPath()` remains unavailable for SSH; installing a remote artifact does not make an arbitrary host path portable. [`NodePtcRuntime`](../../packages/ptc-runtime/ptc-runtime-node/README.md) therefore takes the verified remote launch configuration: an installed script bootstrap or the [helper executable’s embedded worker](../../packages/ssh/ssh-helper-runtime/README.md).

## Transport and trust

Three `HelperTransport` carriers share the same helper protocol and per-stream TLS-PSK authentication. `ssh` (`dsh-ssh`) carries administrative RPC over OpenSSH exec streams and ordinary stdin, stdout, stderr, terminal output, and optional fd 7 control traffic over forwarded Unix sockets, each with its own SSH channel window. `exec-stdio` (`dsh-remote-helper`) carries administrative RPC over a provider-opened exec session’s stdio and data streams over Unix sockets in a bind-mounted host directory (default guest path `/run/orsus-helper`), negotiating `socketRoot` in `hello` so the helper allocates private per-session sockets inside the mount. `vsock` (`dsh-remote-helper`) carries administrative RPC and per-stream connections over guest virtio-vsock ports (`hybridVsockDialer` for Firecracker and Cloud Hypervisor host sockets, or a provider-supplied `VsockDialer` for Apple Virtualization). All channels on one connection still share transport failure.

[`dsh-remote-helper`](../../packages/ssh/remote-helper/README.md) owns the helper wire protocol, Zod schemas, per-stream TLS-PSK authentication, artifact digest verification, lease expiry, the `HelperTransport` seam (`kind`, `open(signal): Promise<HelperChannel>`, `close()`), the built-in `exec-stdio` and `vsock` transports, and the `ctx.remoteHelper` transport and connection registry. [`dsh-ssh`](../../packages/ssh/ssh/README.md) implements `HelperTransport` over OpenSSH while preserving deployment authentication and connection semantics. [`dsh-fs-remote-helper`](../../packages/ssh/fs-remote-helper/README.md), [`dsh-subprocess-remote-helper`](../../packages/ssh/subprocess-remote-helper/README.md), and [`dsh-sandbox-remote-helper`](../../packages/ssh/sandbox-remote-helper/README.md) select their backing connection by `connection` name (default `'ssh'`). The helper executes filesystem and process requests with trusted local providers on the remote machine; the selected remote sandbox provider enforces file effects.

## Process lifetime and cancellation

A process is reserved before its streams are connected, and launch is accepted at most once. `done` reports the direct result; `waitForExit` observes the remote managed range. Terminal operations retain the asynchronous shared API. Preparation cancellation, launched-process termination and provider disposal release their owned resources through the helper.

Administrative deadlines bound individual RPC observations; they do not replace the execution deadline chosen by a Bash or ptc-runtime consumer. Remote waits can remain pending while other requests progress. SSH loss invalidates pending operations; helper EOF, signals and lease expiry start remote cleanup. The client reports unconfirmed outcomes honestly and never reconnects to replay a possibly executed action.

## Composition scope

Headless records and checks Session cwd through the mounted filesystem provider. Remote FS, Bash, terminal, LSP and PTC consumers can therefore share those coordinates. Web workspace views that assume host filesystem access need separate integration; replacing providers alone does not make those views remote-aware.

See the [decision record](../../.agents/notes/implemented/architecture/2026-09-11-posix-ssh-runtime.md) for the alternatives and verification obligations.

## Connection API

```ts type-equiv
/** Installed helper invocation; script deployments may also install a PTC bootstrap. */
type HelperLaunch = {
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
```

```ts type-equiv
/** Deployment-owned SSH identity and installed helper; no model argument selects these values. */
interface Config {
  /** OpenSSH host alias, hostname, or IP address. */
  host: string
  /** Optional SSH username (`-l`). */
  username?: string
  /** Optional SSH TCP port (`-p`, 1..65535). */
  port?: number
  /** Optional private key path (`-i`). */
  identityFile?: string
  /** Optional ProxyJump bastion specification (`-J`). */
  proxyJump?: string
  /** Host key verification policy (`'yes'` or `'accept-new'`); defaults to `'yes'`. */
  strictHostKeyChecking?: SshStrictHostKeyChecking
  /** Whether to forward the local SSH agent; defaults to `false`. */
  forwardAgent?: boolean
  /** Keepalive interval in seconds (`ServerAliveInterval`); defaults to `10`. */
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
}
```

```ts public-api
/** Cross-platform OpenSSH session supporting optional exponential-backoff auto-reconnect. */
declare class SshConnection extends Service implements RemoteHelperConnection {
  static Config: schema<Config>;
  /** Verified remote helper coordinates; callers must await this before launch. */
  readonly ready: Promise<HelperHello>;
  constructor(ctx: Context, config: Config);
  /** Current SSH connection lifecycle state (`'connecting' | 'connected' | 'reconnecting' | 'disconnected'`). */
  get state(): SshConnectionState;
  /**
   * Observe connection state transitions on this SSH connection.
   * @param listener - callback receiving each state change.
   * @returns disposer removing the listener.
   */
  onStateChange(listener: SshConnectionStateListener): () => void;
  /** Hold plugin readiness until the remote identity and helper digest are verified. */
  async [Service.init](): Promise<void>;
  /** Verified remote PTC launch configuration; script deployments require a verified bootstrap. */
  get ptcLaunch(): RemoteHelperPtcLaunch;
  /**
   * Send a helper operation; cancellation never replays an ambiguous mutation.
   * @param method - the private helper operation.
   * @param params - JSON request fields validated by the helper.
   * @param result - response validation before returning provider-visible data.
   * @param signal - cancellation, which does not undo completed remote effects.
   * @param wait - allow a process observation to outlast the administrative deadline.
   * @returns the validated remote result.
   */
  async request<T>(method: string, params: unknown, result: z.ZodType<T>, signal?: AbortSignal, wait: boolean = false): Promise<T>;
  /**
   * Forward one authenticated stream through an independent SSH channel.
   * @param endpoint - private coordinates issued by this connection's helper.
   * @param signal - cancellation of allocation and the resulting socket.
   * @returns a paused socket; attach a consumer before resuming it.
   */
  async connectStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket>;
  /** Tear down the helper's remote managed ranges before releasing the SSH client when reachable. */
  dispose(): Promise<void>;
}
```

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxremotehelper--remotehelperservice"></a>

### `ctx.remoteHelper` — `RemoteHelperService`

Connection factory and transport/connection registry for remote-helper providers.

```ts cordis-catalog
/**
 * Register a named {@link HelperTransport} factory under its transport kind.
 * @param kind - unique transport kind identifier (e.g. `'ssh'`, `'exec-stdio'`, `'vsock'`).
 * @param factory - factory constructing a transport from validated transport config.
 * @returns a disposer removing the transport registration.
 * @throws when `kind` is empty or already registered.
 */
registerTransport<TConfig>(kind: string, factory: HelperTransportFactory<TConfig>): () => Promise<void>

/**
 * Look up a registered transport factory by kind.
 * @param kind - transport kind identifier.
 * @returns the registered factory, or `undefined` when absent.
 */
getTransport(kind: string): HelperTransportFactory | undefined

/**
 * List currently registered transport kinds.
 * @returns sorted transport kind names.
 */
listTransports(): string[]

/**
 * Construct a {@link HelperTransport} from a registered transport kind.
 * @param kind - registered transport kind identifier.
 * @param config - transport-specific configuration passed to the factory.
 * @returns a fresh {@link HelperTransport}.
 * @throws when `kind` is not registered.
 */
createTransport(kind: string, config: unknown): HelperTransport

/**
 * Open a {@link RemoteHelperConnection} over a supplied {@link HelperTransport}.
 * @param transport - concrete carrier implementing {@link HelperTransport}.
 * @param config - validated helper launch, digest, framing, and lease settings.
 * @returns a new {@link RemoteHelperConnection}, disposed when the calling plugin context unloads.
 */
connect(transport: HelperTransport, config: RemoteHelperConnectionConfig): RemoteHelperConnection

/**
 * Register a live {@link RemoteHelperConnection} under a logical connection name.
 * @param name - unique logical connection name referenced by remote-helper provider configs.
 * @param connection - live connection instance.
 * @returns a disposer unregistering the connection.
 * @throws when `name` is empty or already registered.
 */
registerConnection(name: string, connection: RemoteHelperConnection): () => Promise<void>

/**
 * Look up a registered connection by logical name.
 * @param name - logical connection name.
 * @returns the connection, or `undefined` when absent.
 */
getConnection(name: string): RemoteHelperConnection | undefined

/**
 * Look up a registered connection by logical name, failing loudly when absent.
 * @param name - logical connection name.
 * @returns the registered {@link RemoteHelperConnection}.
 * @throws when no connection is registered under `name`.
 */
requireConnection(name: string): RemoteHelperConnection

/**
 * List currently registered logical connection names.
 * @returns sorted connection names.
 */
listConnections(): string[]

/**
 * Observe registration and removal of a named connection.
 * @param name - logical connection name to watch.
 * @param listener - callback invoked after that connection is registered or unregistered.
 * @returns a disposer removing the listener, also run when the calling plugin context unloads.
 * @throws when `name` is empty or whitespace-only.
 */
onConnectionChange(name: string, listener: () => void): () => Promise<void>
```

Source: [`packages/ssh/remote-helper/src/index.ts`](../../packages/ssh/remote-helper/src/index.ts)

<a id="ctxssh--sshconnection"></a>

### `ctx.ssh` — `SshConnection`

One non-reconnecting SSH session; loss invalidates all active operations.

```ts cordis-catalog
/**
 * Send a helper operation; cancellation never replays an ambiguous mutation.
 * @param method - the private helper operation.
 * @param params - JSON request fields validated by the helper.
 * @param result - response validation before returning provider-visible data.
 * @param signal - cancellation, which does not undo completed remote effects.
 * @param wait - allow a process observation to outlast the administrative deadline.
 * @returns the validated remote result.
 */
async request<T>(method: string, params: unknown, result: z.ZodType<T>, signal?: AbortSignal, wait: boolean = false): Promise<T>

/**
 * Forward one authenticated stream through an independent SSH channel.
 * @param endpoint - private coordinates issued by this connection's helper.
 * @param signal - cancellation of allocation and the resulting socket.
 * @returns a paused socket; attach a consumer before resuming it.
 */
async connectStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket>

/** Tear down the helper's remote managed ranges before releasing the SSH master when reachable. */
dispose(): Promise<void>
```

Source: [`packages/ssh/ssh/src/index.ts`](../../packages/ssh/ssh/src/index.ts)
<!-- END GENERATED cordis-surface -->
