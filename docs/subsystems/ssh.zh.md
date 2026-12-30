# SSH

[English](ssh.md) | 中文

[remote-helper 与 SSH 提供方家族](../../packages/ssh/README.zh.md) 通过传输无关的辅助程序协议以及 OpenSSH 等部署方持有的传输，提供远端文件系统／进程环境。Harness、模型传输及 Session 存储留在主机。该家族实现既有文件系统、子进程及沙箱 API，不引入 SSH 专用模型工具。

## 执行坐标

文件系统身份、可执行文件查找、进程 cwd、沙箱工作区根目录及语言服务器文件 URL 都指向 SSH 主机。提供方在文件实际存在的位置规范化路径，保留文件系统对 `symlink/..` 的解释。策略解析器保留执行环境中的绝对路径写法，不尝试在 Harness 主机上解析远端路径。

`processPath()` 提供配套子进程提供方可用的路径。SSH 的 `processPathFromHostPath()` 仍不可用；安装远端产物不意味着任意主机路径可移植。因此 [`NodePtcRuntime`](../../packages/ptc-runtime/ptc-runtime-node/README.zh.md) 使用验证后的远端启动配置：已安装的脚本引导程序，或 [helper 可执行文件内嵌的 worker](../../packages/ssh/ssh-helper-runtime/README.zh.md)。

## 传输与信任

三种 `HelperTransport` 传输载体共享相同的辅助程序协议与逐流 TLS-PSK 认证。`ssh`（`orsus-ssh`）通过 OpenSSH exec 流承载管理 RPC，并通过各自拥有独立 SSH 通道窗口的转发 Unix 套接字承载普通 stdin、stdout、stderr、终端输出及可选 fd 7 控制流。`exec-stdio`（`orsus-remote-helper`）通过提供方打开的 exec 会话 stdio 承载管理 RPC，并通过挂载进环境的宿主目录（默认环境内路径 `/run/orsus-helper`）中的 Unix 套接字承载数据流，在 `hello` 握手时协商 `socketRoot`，使辅助进程在挂载目录内分配私有会话套接字。`vsock`（`orsus-remote-helper`）通过客户机 virtio-vsock 端口承载管理 RPC 与逐流数据连接（Firecracker 与 Cloud Hypervisor 宿主套接字使用 `hybridVsockDialer`，Apple Virtualization 由提供方自带 `VsockDialer`）。同一连接上的所有通道仍共享传输失败。

[`orsus-remote-helper`](../../packages/ssh/remote-helper/README.zh.md) 拥有辅助程序线路协议、Zod 校验模式、逐流 TLS-PSK 认证、产物摘要校验、租期到期、`HelperTransport` seam（`kind`、`open(signal): Promise<HelperChannel>`、`close()`）、内置 `exec-stdio` 与 `vsock` 传输以及 `ctx.remoteHelper` 传输与连接注册表。[`orsus-ssh`](../../packages/ssh/ssh/README.zh.md) 在 OpenSSH 上实现 `HelperTransport`，保留原有部署认证与连接语义。[`orsus-fs-remote-helper`](../../packages/ssh/fs-remote-helper/README.zh.md)、[`orsus-subprocess-remote-helper`](../../packages/ssh/subprocess-remote-helper/README.zh.md) 和 [`orsus-sandbox-remote-helper`](../../packages/ssh/sandbox-remote-helper/README.zh.md) 通过 `connection` 名称（默认 `'ssh'`）选择底层连接。辅助进程使用远端机器上的可信本地提供方执行文件系统与进程请求；文件效果限制由所选远端沙箱提供方执行。

## 进程生命周期与取消

进程先预留，再连接流，且启动最多接受一次。`done` 报告直接结果，`waitForExit` 观察远端托管进程范围。终端操作保留共享异步 API。准备阶段取消、已启动进程终止及提供方释放都通过辅助进程释放各自资源。

管理截止时限约束单次 RPC 观察，不替代 Bash 或 PTC 运行时消费方选择的执行截止时限。远端等待可以持续挂起，同时其他请求继续推进。SSH 丢失会使待处理操作失效；辅助进程 EOF、信号及租期到期会启动远端清理。客户端如实报告未确认结果，绝不通过重连重放可能已执行的操作。

## 组合范围

headless 通过已挂载的文件系统提供方记录和检查 Session cwd。因此远端 FS、Bash、终端、LSP 及 PTC 消费方可以共享这些坐标。假定可访问主机文件系统的 Web 工作区视图需要单独集成；仅替换提供方并不会使这些视图支持远端。

替代方案与验证责任见[决策记录](../../.agents/notes/implemented/architecture/2026-09-11-posix-ssh-runtime.zh.md)。

## 连接 API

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

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Agent](core.zh.md) · [SshBrowseDirectoriesInput](environments.zh.md) · [SshBrowseDirectoriesResult](environments.zh.md) · [SshConfigImportOptions](environments.zh.md) · [SshConfigImportResult](environments.zh.md) · [SshProfile](environments.zh.md) · [SshProfileUpsertInput](environments.zh.md) · [SshProfileView](environments.zh.md) · [SshSessionBindingResult](environments.zh.md) · [SshSessionUnbindResult](environments.zh.md) · [SshTestConnectionInput](environments.zh.md) · [SshTestConnectionResult](environments.zh.md)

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
