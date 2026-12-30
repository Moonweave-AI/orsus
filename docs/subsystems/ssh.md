# SSH

English | [中文](ssh.zh.md)

The [remote-helper and SSH provider family](../../packages/ssh/README.md) supplies a remote filesystem/process world through a transport-agnostic helper protocol and deployment-owned transports such as OpenSSH. The Harness, model transport and Session storage remain on the host. The family implements the existing filesystem, subprocess and sandbox APIs; it introduces no SSH-specific model tools.

## Execution coordinates

Filesystem identities, executable lookup, process cwd, sandbox workspace roots and language-server file URLs refer to the SSH host. Providers canonicalize paths where the files exist, preserving filesystem interpretation of `symlink/..`. The policy resolver carries absolute execution-world spelling without trying to resolve remote paths on the Harness host.

`processPath()` supplies a path usable by the paired subprocess provider. `processPathFromHostPath()` remains unavailable for SSH; installing a remote artifact does not make an arbitrary host path portable. [`NodePtcRuntime`](../../packages/ptc-runtime/ptc-runtime-node/README.md) therefore takes the verified remote launch configuration: an installed script bootstrap or the [helper executable’s embedded worker](../../packages/ssh/ssh-helper-runtime/README.md).

## Transport and trust

Three `HelperTransport` carriers share the same helper protocol and per-stream TLS-PSK authentication. `ssh` (`orsus-ssh`) carries administrative RPC over OpenSSH exec streams and ordinary stdin, stdout, stderr, terminal output, and optional fd 7 control traffic over forwarded Unix sockets, each with its own SSH channel window. `exec-stdio` (`orsus-remote-helper`) carries administrative RPC over a provider-opened exec session’s stdio and data streams over Unix sockets in a bind-mounted host directory (default guest path `/run/orsus-helper`), negotiating `socketRoot` in `hello` so the helper allocates private per-session sockets inside the mount. `vsock` (`orsus-remote-helper`) carries administrative RPC and per-stream connections over guest virtio-vsock ports (`hybridVsockDialer` for Firecracker and Cloud Hypervisor host sockets, or a provider-supplied `VsockDialer` for Apple Virtualization). All channels on one connection still share transport failure.

[`orsus-remote-helper`](../../packages/ssh/remote-helper/README.md) owns the helper wire protocol, Zod schemas, per-stream TLS-PSK authentication, artifact digest verification, lease expiry, the `HelperTransport` seam (`kind`, `open(signal): Promise<HelperChannel>`, `close()`), the built-in `exec-stdio` and `vsock` transports, and the `ctx.remoteHelper` transport and connection registry. [`orsus-ssh`](../../packages/ssh/ssh/README.md) implements `HelperTransport` over OpenSSH while preserving deployment authentication and connection semantics. [`orsus-fs-remote-helper`](../../packages/ssh/fs-remote-helper/README.md), [`orsus-subprocess-remote-helper`](../../packages/ssh/subprocess-remote-helper/README.md), and [`orsus-sandbox-remote-helper`](../../packages/ssh/sandbox-remote-helper/README.md) select their backing connection by `connection` name (default `'ssh'`). The helper executes filesystem and process requests with trusted local providers on the remote machine; the selected remote sandbox provider enforces file effects.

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
   * POSIX stream resets stop establishment without retry. The caller owns reservation cleanup.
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
 * Atomically register or replace a live {@link RemoteHelperConnection} under a logical connection name.
 * Existing providers watching `name` receive a single change notification and rebind seamlessly.
 * @param name - unique logical connection name referenced by remote-helper provider configs.
 * @param connection - live connection instance.
 * @returns a disposer unregistering this specific connection instance.
 * @throws when `name` is empty.
 */
replaceConnection(name: string, connection: RemoteHelperConnection): () => Promise<void>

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

Cross-platform OpenSSH session supporting optional exponential-backoff auto-reconnect.

```ts cordis-catalog
/**
 * Observe connection state transitions on this SSH connection.
 * @param listener - callback receiving each state change.
 * @returns disposer removing the listener.
 */
onStateChange(listener: SshConnectionStateListener): () => void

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
 * POSIX stream resets stop establishment without retry. The caller owns reservation cleanup.
 * @param endpoint - private coordinates issued by this connection's helper.
 * @param signal - cancellation of allocation and the resulting socket.
 * @returns a paused socket; attach a consumer before resuming it.
 */
async connectStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket>

/** Tear down the helper's remote managed ranges before releasing the SSH client when reachable. */
dispose(): Promise<void>
```

Source: [`packages/ssh/ssh/src/index.ts`](../../packages/ssh/ssh/src/index.ts)

<a id="ctxsshprofiles--sshprofilesservice"></a>

### `ctx.sshProfiles` — `SshProfilesService`

Dynamic SSH profile registry and Typert `@Remote` controller exposed on `ctx.sshProfiles`. Isolates SSH passphrases and passwords in `ctx.credentials`, each bound to its profile and target, syncs live profiles into SshEnvironmentProvider, and binds Sessions to SSH targets.

```ts cordis-catalog
/**
 * Subscribe to in-memory SSH profile, config-host, health, connection, and overlay discovery changes.
 * @param listener - callback invoked after each state change.
 * @returns disposer removing `listener`.
 */
onChanged(listener: (event: SshProfilesChangeEvent) => void): () => void

/**
 * Notify followers that an SSH alias's live connection state or setup progress changed.
 * @param alias - SSH alias whose link state changed.
 */
notifyConnectionChanged(alias: string): void

/**
 * Ensure the durable profile store is hydrated and synced into {@link SshEnvironmentProvider}.
 * @returns resolution once stored profiles are loaded and registered.
 */
ensureLoaded(): Promise<void>

/**
 * Register a batch of hydrated profiles with {@link SshEnvironmentProvider}.
 * @param profiles - profiles hydrated from durable storage.
 */
syncProfiles(profiles: readonly SshProfile[]): void

/**
 * Look up one stored SSH profile in-process by id or alias without modifying state.
 * @param idOrAlias - profile id or OpenSSH alias.
 * @returns stored profile record, or `undefined` when absent.
 */
getProfile(idOrAlias: string): SshProfile | undefined

/**
 * List all saved SSH profiles with credential-presence and live connection-state metadata.
 * Answers immediately from the last known overlay peer state and refreshes overlay discovery
 * in the background when stale, notifying followers when discovered peers change.
 * Never returns raw secret values.
 * @param signal - optional cancellation signal.
 * @returns sorted sanitized profile views.
 */
@Remote async listProfiles(signal?: AbortSignal): Promise<readonly SshProfileView[]>

/**
 * Stream SSH profile, config-host, health, connection, and background overlay discovery updates.
 * @param signal - cancels the subscription.
 * @returns `ready` once subscribed, followed by `changed` frames whenever state updates.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<SshProfilesFollowFrame>

/**
 * Discover online Tailscale and NetBird overlay peers not yet saved as SSH profiles or listed in `~/.ssh/config`.
 * @param options - set `force: true` to refresh cached overlay daemon queries.
 * @param signal - optional cancellation signal.
 * @returns deduplicated list of connectable overlay peer candidates.
 */
@Remote async listOverlayCandidates( options?: { readonly force?: boolean }, signal?: AbortSignal, ): Promise<readonly SshOverlayCandidate[]>

/**
 * Cancel a connection to a saved host that is still being opened, including a transfer of Node.js.
 * @param idOrAlias - profile id or OpenSSH alias.
 * @param signal - optional cancellation signal.
 * @returns whether a saved profile was named.
 */
@Remote async cancelConnection(idOrAlias: string, signal?: AbortSignal): Promise<{ readonly cancelled: boolean }>

/**
 * Create or update a durable SSH profile.
 * Any transient `secret` is stored exclusively in `ctx.credentials`, in an entry bound to the profile's
 * server, login and sign-in, and is never persisted to profile storage. Changing one of them needs the
 * secret again.
 * @param input - profile fields and optional transient `secret`.
 * @param signal - optional cancellation signal.
 * @returns the saved, sanitized profile view.
 */
@Remote async upsertProfile(input: SshProfileUpsertInput, signal?: AbortSignal): Promise<SshProfileView>

/**
 * Delete a durable SSH profile by id and remove its managed vault secret if applicable.
 * @param id - profile identifier to remove.
 * @param signal - optional cancellation signal.
 * @returns `{ deleted: true }` when removed, `{ deleted: false }` when absent.
 */
@Remote async deleteProfile(id: string, signal?: AbortSignal): Promise<{ readonly deleted: boolean }>

/**
 * Whether a host is no longer in the list, so that records left by earlier connections are not shown.
 * @param alias - SSH alias.
 * @returns `false` until the saved hosts are loaded.
 */
isRemovedHost(alias: string): boolean

/**
 * Whether the deployment configuration names this host.
 * @param alias - SSH alias.
 * @returns whether it is one of the static hosts.
 */
isStaticHost(alias: string): boolean

/**
 * Whether a saved entry names a code hosting service, which gives no shell.
 * @param alias - SSH alias.
 * @returns whether the entry cannot be a work device.
 */
isShelllessHost(alias: string): boolean

/**
 * Remove a host from the list. Its connections close and a remembered password is deleted. A host that the
 * OpenSSH config file names is hidden and can be shown again; the file is never changed.
 * @param nameOrId - profile id, alias, or config host.
 * @param signal - optional cancellation signal.
 * @returns whether the host was hidden rather than deleted; `removed: false` when there was none.
 */
@Remote async removeHost(nameOrId: string, signal?: AbortSignal): Promise<{ readonly removed: boolean; readonly hidden: boolean }>

/**
 * Show a hidden host in the list again.
 * @param nameOrId - profile id or alias.
 * @param signal - optional cancellation signal.
 * @returns whether a hidden entry was found.
 */
@Remote async restoreHost(nameOrId: string, signal?: AbortSignal): Promise<{ readonly restored: boolean }>

/**
 * Give a host a name of the person's own, or take it away with an empty one. The host itself does not change.
 * @param nameOrId - profile id, alias, or config host.
 * @param label - new name.
 * @param signal - optional cancellation signal.
 * @returns whether the host was found.
 */
@Remote async renameHost(nameOrId: string, label: string, signal?: AbortSignal): Promise<{ readonly renamed: boolean }>

/**
 * Dial the saved hosts to show which answer, a few at a time. No sign-in is tried, so no password is used and
 * the server records no failed login. A host reached through another server is left as it is.
 * @param signal - optional cancellation signal.
 * @returns how many hosts were measured; calls made while a check runs share it.
 */
@Remote checkHosts(signal?: AbortSignal): Promise<{ readonly checked: number }>

/**
 * Hosts of the configured OpenSSH config file, so a device list can offer them before they are saved.
 * @param signal - cancels the read.
 * @returns the alias of every concrete host that can be a work device and is not in the list already;
 *   empty when the file is missing.
 */
@Remote async listConfigHosts(signal?: AbortSignal): Promise<readonly string[]>

/**
 * Import concrete `Host` entries from the local `~/.ssh/config` into durable SSH profiles.
 * Wildcard-only entries such as `Host *` are never imported as profiles.
 * @param options - optional config file path override and overwrite policy.
 * @param signal - optional cancellation signal.
 * @returns imported profile views, skipped existing aliases, and the source path read.
 */
@Remote async importSshConfig( options?: SshConfigImportOptions, signal?: AbortSignal, ): Promise<SshConfigImportResult>

/**
 * Execute a lightweight real SSH health check against a saved profile or ad-hoc connection target.
 * Updates `lastHealth` in the profile store when testing a saved profile.
 * @param input - saved `profileId` (or alias) or ad-hoc connection parameters.
 * @param signal - optional cancellation signal.
 * @returns measured reachability, latency, remote OS, Node availability, and helper presence.
 */
@Remote async testConnection(input: SshTestConnectionInput | string, signal?: AbortSignal): Promise<SshTestConnectionResult>

/**
 * List direct child subdirectories of a remote path over SSH for remote working-directory browsing.
 * Resolves a stored profile and its vault secret when `profileId` is given, or uses ad-hoc host fields.
 * Runs a read-only POSIX shell command over OpenSSH with optional `SSH_ASKPASS` support.
 * @param input - saved `profileId` (or alias) or ad-hoc connection fields, plus optional target `path`.
 * @param signal - optional cancellation signal.
 * @returns canonical remote directory path, optional parent path, and sorted child directory entries.
 */
@Remote async listRemoteDirectories( input: SshBrowseDirectoriesInput, signal?: AbortSignal, ): Promise<SshBrowseDirectoriesResult>

/**
 * Bind an active Session's Agent to an SSH profile so its tools, terminal, and file explorer
 * execute over that remote SSH host.
 * @param agent - target Session's Agent resolved by Typert Gateway (enforces `session` access control).
 * @param profileIdOrAlias - durable profile id or alias to bind.
 * @param signal - optional cancellation signal.
 * @returns binding outcome (`'applied'` immediately when idle, or `'queued'` for the next turn boundary).
 */
@Remote async bindSessionToSsh( agent: Agent, profileIdOrAlias: string, signal?: AbortSignal, ): Promise<SshSessionBindingResult>

/**
 * Bind an active Session's Agent to an SSH profile together with its chosen remote `workspacePath` in a single step.
 * @param agent - target Session's Agent.
 * @param profileIdOrAlias - durable profile id or alias to bind.
 * @param workspacePath - optional absolute remote directory path inside the SSH host.
 * @param signal - optional cancellation signal.
 * @returns binding outcome (`'applied'` immediately when idle, or `'queued'` for the next turn boundary).
 */
async bindSessionToSshAtPath( agent: Agent, profileIdOrAlias: string, workspacePath: string | undefined, signal?: AbortSignal, ): Promise<SshSessionBindingResult>

/**
 * Unbind an active Session from its SSH environment and return execution to the Host world.
 * @param agent - target Session's Agent resolved by Typert Gateway (enforces `session` access control).
 * @param signal - optional cancellation signal.
 * @returns unbind status (`'applied'`, `'queued'`, or `'already-unbound'`).
 */
@Remote async unbindSessionSsh(agent: Agent, signal?: AbortSignal): Promise<SshSessionUnbindResult>
```

Types: [Agent](core.md) · [SshBrowseDirectoriesInput](environments.md) · [SshBrowseDirectoriesResult](environments.md) · [SshConfigImportOptions](environments.md) · [SshConfigImportResult](environments.md) · [SshProfile](environments.md) · [SshProfileUpsertInput](environments.md) · [SshProfileView](environments.md) · [SshSessionBindingResult](environments.md) · [SshSessionUnbindResult](environments.md) · [SshTestConnectionInput](environments.md) · [SshTestConnectionResult](environments.md)

Source: [`packages/experimental/environment-ssh/src/profiles-service.ts`](../../packages/experimental/environment-ssh/src/profiles-service.ts)

<a id="ssh-events"></a>

### `ssh/*` events

<a id="sshstate-changed--emit"></a>

#### `ssh/state-changed` — emit

Emitted whenever an SshConnection changes lifecycle state.

```ts cordis-catalog
/**
 * Emitted whenever an {@link SshConnection} changes lifecycle state.
 * @param host - configured SSH host or alias.
 * @param change - current state and optional attempt or error detail.
 * @mode emit
 */
'ssh/state-changed'(host: string, change: SshConnectionStateChange): void
```

Source: [`packages/ssh/ssh/src/index.ts`](../../packages/ssh/ssh/src/index.ts)

<a id="ssh-profiles-events"></a>

### `ssh-profiles/*` events

<a id="ssh-profileschanged--emit"></a>

#### `ssh-profiles/changed` — emit

Emitted whenever saved SSH profiles, parsed config hosts, overlay peer metadata, connection states, or health probe results change in memory.

```ts cordis-catalog
/**
 * Emitted whenever saved SSH profiles, parsed config hosts, overlay peer metadata,
 * connection states, or health probe results change in memory.
 * @param event - structured description of the SSH profile or discovery change.
 * @mode emit
 */
'ssh-profiles/changed'(event: SshProfilesChangeEvent): void
```

Source: [`packages/experimental/environment-ssh/src/profiles-service.ts`](../../packages/experimental/environment-ssh/src/profiles-service.ts)
<!-- END GENERATED cordis-surface -->
