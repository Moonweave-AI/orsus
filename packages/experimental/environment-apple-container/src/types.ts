/**
 * Types of the Apple container environment provider: configuration, CLI runner,
 * machine-readable inspection and statistics payloads, vsock dialing, and isolation probes.
 * Contains only types with no runtime code.
 * @module @moonweaveai/dsh-experimental-environment-apple-container/types
 */

import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type { ExecSession, HelperLaunch, VsockDialer } from '@moonweaveai/dsh-remote-helper'

/** Transport strategy used by {@link AppleContainerEnvironmentProvider.connect}. */
export type AppleContainerTransportPreference = 'auto' | 'vsock' | 'exec-stdio'

/** Active helper transport kind chosen for a connected Apple container instance. */
export type AppleContainerTransportKind = 'vsock' | 'exec-stdio'

/** Validated, explicitly resolved runtime settings consumed by the Apple container provider. */
export interface AppleContainerSpec {
  /** Path or command name of the Apple `container` CLI executable. */
  readonly binaryPath: string
  /** Minimum Darwin kernel major version required by `probe()`. */
  readonly minDarwinMajor: number
  /** Transport selection preference. */
  readonly transport: AppleContainerTransportPreference
  /** Guest vsock port for the administrative RPC channel. */
  readonly vsockAdminPort: number
  /** Hybrid-vsock handshake deadline in milliseconds. */
  readonly vsockHandshakeTimeoutMs: number
  /** Absolute POSIX path of the remote helper entry inside container images. */
  readonly helperPath: string
  /** Absolute POSIX path of the helper digest file inside container images. */
  readonly helperIntegrityPath: string
  /** Optional host-pinned lowercase SHA-256 digest of the helper entry. */
  readonly helperHash?: string | undefined
  /** Validated helper launch configuration. */
  readonly helperLaunch: HelperLaunch
  /** Absolute POSIX workspace path inside the container. */
  readonly workspace: string
  /** Whether containers mount a read-only root filesystem plus a writable `/tmp` tmpfs. */
  readonly readOnlyRootfs: boolean
  /** Optional container network name for non-disabled egress postures. */
  readonly networkName?: string | undefined
  /** Resolved absolute host root directory owning per-environment volume subdirectories. */
  readonly volumesDirectory: string
  /** Resolved short absolute host root directory owning per-environment `/run/cantilune-helper` socket mounts. */
  readonly socketDirectory: string
  /** Default virtual CPU count. */
  readonly defaultCpus: number
  /** Default memory allocation in MiB. */
  readonly defaultMemoryMiB: number
  /** Control CLI command timeout in milliseconds. */
  readonly commandTimeoutMs: number
  /** Graceful container stop timeout in seconds. */
  readonly stopTimeoutSeconds: number
  /** Grace window in milliseconds between `SIGTERM` and `SIGKILL`. */
  readonly killGraceMs: number
  /** Maximum captured bytes per stdout or stderr stream of a control CLI command. */
  readonly maxOutputBytes: number
  /** Helper administrative RPC request and teardown deadline in milliseconds. */
  readonly requestTimeoutMs: number
  /** Maximum helper RPC frame size in bytes. */
  readonly maxFrameBytes: number
  /** Maximum concurrent ordinary helper RPC requests. */
  readonly maxPending: number
  /** Remote helper heartbeat lease window in milliseconds. */
  readonly leaseMs: number
}

/** Host operating-system facts inspected by `probe()` and path-safety checks. */
export interface AppleContainerHostInfo {
  /** Operating-system platform (Apple container requires `'darwin'`). */
  readonly platform: NodeJS.Platform
  /** CPU architecture (Apple container requires `'arm64'`). */
  readonly arch: string
  /** Kernel release string from `os.release()` (for example `'25.0.0'` on macOS 26). */
  readonly release: string
  /** Host user home directory; never mounted into containers. */
  readonly homeDir: string
  /** Host numeric user id, when available on POSIX hosts. */
  readonly uid?: number | undefined
}

/** Options controlling one control invocation of the `container` CLI. */
export interface CliRunOptions {
  /** Maximum duration in milliseconds before the CLI process is terminated. */
  readonly timeoutMs: number
  /** Optional cancellation signal for this invocation. */
  readonly signal?: AbortSignal | undefined
}

/** Orthogonal outcome fields of one finished `container` CLI invocation. */
export interface CliRunResult {
  /** Process exit status, or `null` when terminated by a signal or failed to spawn. */
  readonly exitCode: number | null
  /** Terminating signal, or `null` when exited normally or failed to spawn. */
  readonly signal: NodeJS.Signals | null
  /** True when the command exceeded its timeout budget. */
  readonly timedOut: boolean
  /** True when the caller's `AbortSignal` cancelled the command. */
  readonly aborted: boolean
  /** Spawn error description (for example `ENOENT`) when the binary could not be launched. */
  readonly spawnError?: string | undefined
  /** Captured UTF-8 standard output, bounded by `maxOutputBytes`. */
  readonly stdout: string
  /** Captured UTF-8 standard error, bounded by `maxOutputBytes`. */
  readonly stderr: string
}

/** Process control seam owning every spawned `container` CLI command and interactive exec session. */
export interface AppleContainerCliRunner {
  /**
   * Run one non-interactive `container` CLI subcommand and collect its orthogonal outcome.
   * @param args - argument list passed directly to `container` without a shell.
   * @param options - timeout and cancellation controls.
   * @returns structured exit, signal, timeout, abort, spawn-error, stdout, and stderr facts.
   */
  run(args: readonly string[], options: CliRunOptions): Promise<CliRunResult>
  /**
   * Spawn an interactive `container exec -i` session with stdio attached for {@link ExecStdioTransport}.
   * @param containerName - target container instance name.
   * @param argv - executable and arguments run inside the container without a shell.
   * @param env - explicit container-side environment variables passed via `--env`.
   * @param signal - cancels spawning only; the returned session owns its own lifetime afterwards.
   * @returns a live {@link ExecSession} whose `terminate()` awaits child quiescence.
   */
  openExec(
    containerName: string,
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<ExecSession>
  /**
   * Terminate every still-running child process owned by this runner and await quiescence.
   * @returns resolution once every spawned process has exited.
   */
  dispose(): Promise<void>
}

/** Normalized subset of machine-readable `container inspect` JSON output. */
export interface AppleContainerInspectInfo {
  /** Container identifier or name reported by the runtime. */
  readonly id: string
  /** Whether the container VM is currently running. */
  readonly running: boolean
  /** Raw lifecycle status string (for example `'running'`, `'stopped'`). */
  readonly status: string
  /** Optional host Unix socket path exposing hybrid vsock to this VM. */
  readonly vsockSocketPath?: string | undefined
}

/** Normalized subset of machine-readable `container stats` JSON output. */
export interface AppleContainerStatsInfo {
  /** Measured memory usage in MiB. */
  readonly memoryMiB: number
  /** Cumulative CPU time in seconds. */
  readonly cpuSeconds: number
  /** Measured disk usage in MiB, when reported by the runtime. */
  readonly diskMiB?: number | undefined
  /** Whether the container is reported as running. */
  readonly running: boolean
}

/** Optional provider hook supplying a vsock dialer (for example over an XPC or Virtualization.framework bridge). */
export interface VsockDialerFactory {
  /**
   * Return a {@link VsockDialer} for a running container when vsock is available, or `undefined` to fall back.
   * @param instanceId - container instance name.
   * @param inspect - latest machine-readable inspection result when available.
   * @param signal - cancels dialer resolution.
   * @returns a vsock dialer, or `undefined` when vsock is unavailable for this container.
   */
  createDialer(
    instanceId: string,
    inspect: AppleContainerInspectInfo | undefined,
    signal: AbortSignal,
  ): Promise<VsockDialer | undefined>
}

/** Explicit validated host-to-guest bind mount prepared for one container instance. */
export interface PreparedVolumeMount {
  /** Logical volume name from `EnvironmentVolumeSpec`. */
  readonly name: string
  /** Absolute host directory strictly under the provider's `volumesDirectory`. */
  readonly hostPath: string
  /** Absolute POSIX mount path inside the container. */
  readonly mountPath: string
  /** Whether the bind mount is read-only inside the container. */
  readonly readOnly: boolean
}

/** Per-instance host directories prepared before `container create`. */
export interface PreparedInstanceMounts {
  /** Short private (`0o700`) host directory bind-mounted at `/run/cantilune-helper`. */
  readonly socketDirectory: string
  /** Private (`0o700`) host root directory owning this instance's persistent volume subdirectories. */
  readonly volumesRoot: string
  /** Validated explicit volume bind mounts for this container. */
  readonly mounts: readonly PreparedVolumeMount[]
}

/** Minimal guest-side file inspection interface used by isolation probes. */
export interface IsolationProbeClient {
  /**
   * Check whether a path exists inside the guest environment.
   * @param path - absolute POSIX path to check.
   * @param signal - cancels the probe call.
   * @returns `true` if the path exists inside the guest, `false` when absent.
   */
  pathExists(path: string, signal?: AbortSignal): Promise<boolean>
  /**
   * Read a UTF-8 text file inside the guest environment, or `undefined` when absent.
   * @param path - absolute POSIX path to read.
   * @param signal - cancels the probe call.
   * @returns file text, or `undefined` when absent.
   */
  readText(path: string, signal?: AbortSignal): Promise<string | undefined>
}

/** Host facts checked against a running guest by {@link runIsolationProbes}. */
export interface IsolationProbeInput {
  /** Host process id that must not correspond to the same process inside the guest `/proc`. */
  readonly hostPid: number
  /** Substring identifying the Host process command line (for example `process.execPath`). */
  readonly hostCmdlineMarker: string
  /** Host home directory path that must not exist or be mounted inside the guest. */
  readonly hostHome: string
  /** Another environment's volume path or sentinel file that must not exist inside this guest. */
  readonly otherEnvironmentVolumePath: string
  /** Optional host runtime control socket paths that must be absent inside the guest. */
  readonly forbiddenSockets?: readonly string[] | undefined
}

/** Result of one individual isolation check. */
export interface IsolationProbeCheck {
  /** Stable isolation check category. */
  readonly name: 'proc' | 'other-volumes' | 'host-home' | 'host-sockets'
  /** Whether the guest satisfied the isolation requirement. */
  readonly passed: boolean
  /** Human-readable observation describing what the probe found. */
  readonly detail: string
}

/** Aggregated result of running the isolation probe suite against one environment. */
export interface IsolationProbeReport {
  /** True only when every individual isolation check passed. */
  readonly passed: boolean
  /** Individual check outcomes in execution order. */
  readonly checks: readonly IsolationProbeCheck[]
}

/** Same-process options accepted by {@link AppleContainerEnvironmentProvider}. */
export interface AppleContainerProviderOptions {
  /** Validated, explicitly resolved provider settings. */
  readonly spec: AppleContainerSpec
  /** Process runner owning all `container` CLI invocations and exec sessions. */
  readonly cli: AppleContainerCliRunner
  /** Host OS facts used by `probe()` and mount safety checks. */
  readonly host: AppleContainerHostInfo
  /** Optional factory supplying a hypervisor-specific vsock dialer before falling back to inspect or exec-stdio. */
  readonly vsockDialerFactory?: VsockDialerFactory | undefined
}

/** Same-process dependencies accepted by {@link createEnvironmentAppleContainerPlugin}. */
export interface EnvironmentAppleContainerPluginOptions {
  /** Factory creating the CLI runner from the resolved provider spec; defaults to the Node child-process runner. */
  readonly createCliRunner?: ((spec: AppleContainerSpec) => AppleContainerCliRunner) | undefined
  /** Host OS facts override; defaults to live `process` and `node:os` values. */
  readonly host?: AppleContainerHostInfo | undefined
  /** Optional vsock dialer factory (for example an XPC or Virtualization.framework bridge). */
  readonly vsockDialerFactory?: VsockDialerFactory | undefined
}

/** Hydrated or active instance metadata exposed to custom dialer hooks. */
export interface AppleContainerInstanceRef {
  /** Durable environment id assigned by `ctx.environments`. */
  readonly id: EnvironmentId
  /** Deterministic Apple container name. */
  readonly instanceId: string
}
