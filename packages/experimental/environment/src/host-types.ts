/**
 * Host-facing environment interfaces: providers, live connections, leases, and the
 * `ctx.environments` service contract. These reference Host capability and remote-helper
 * types, so Client programs import `./types.ts` instead.
 * @module @moonweaveai/orsus-experimental-environment/host-types
 */

import type { Duplex } from 'node:stream'
import type { FileSystem } from '@moonweaveai/orsus-fs'
import type { RemoteHelperConnection as HelperConnection } from '@moonweaveai/orsus-remote-helper'
import type { SandboxProvider } from '@moonweaveai/orsus-sandbox'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type {
  EnvironmentId,
  EnvironmentInputLeaseToken,
  EnvironmentLeaseId,
  EnvironmentSnapshotId,
  ImageRef,
  SnapshotActionClass,
} from './ids.ts'
import type {
  ComputerInputLease,
  ComputerInputLeaseSnapshot,
  ComputerTakeoverReturnReason,
  EgressPosture,
  EnvironmentActor,
  EnvironmentApprovalOutcome,
  EnvironmentCapacityStatus,
  EnvironmentDesktopProfile,
  EnvironmentDestroyOptions,
  EnvironmentExclusiveInputLease,
  EnvironmentFilter,
  EnvironmentGuiStatus,
  EnvironmentInputGuard,
  EnvironmentInputOperation,
  EnvironmentIsolation,
  EnvironmentLazyService,
  EnvironmentLeaseHolder,
  EnvironmentLeaseRecord,
  EnvironmentLifecycleEvent,
  EnvironmentOwner,
  EnvironmentProcessLauncher,
  EnvironmentProviderKind,
  EnvironmentRecord,
  EnvironmentRecordPatch,
  EnvironmentRequest,
  EnvironmentRestoreApprovalRequest,
  EnvironmentSnapshotRecord,
  EnvironmentSpec,
  EnvironmentStats,
  EnvironmentSupervisedBrowser,
  EnvironmentSuspendOptions,
  EnvironmentUsageSample,
  ExclusiveInputOptions,
  InputLeaseTarget,
  ProbeResult,
  ProviderCreateResult,
  RuntimeAvailabilityReport,
  SandboxActionRequest,
  SandboxActionResult,
  SandboxCreateEnvOptions,
  SandboxCreateEnvResult,
  SandboxDestroyEnvOptions,
  SandboxEnvStats,
  SandboxRestoreOptions,
  SandboxSnapshotOptions,
  SandboxStreamEndpoint,
  SandboxStreamSurface,
  TargetInputGuard,
} from './types.ts'

/** Options accepted by {@link EnvironmentProvider.exec}. */
export interface EnvironmentExecOptions {
  /** Optional working directory inside the environment. */
  readonly cwd?: string | undefined
  /** Optional environment variables passed to the command. */
  readonly env?: Readonly<Record<string, string>> | undefined
  /** Cancels execution. */
  readonly signal?: AbortSignal | undefined
}

/** Captured output of {@link EnvironmentProvider.exec}. */
export interface EnvironmentExecResult {
  /** Process exit status. */
  readonly exitCode: number
  /** Decoded standard output. */
  readonly stdout: string
  /** Decoded standard error. */
  readonly stderr: string
}
/** Local Host providers exposed directly by the `host` environment provider. */
export interface HostEnvironmentProviders {
  /** Mounted local filesystem provider, or `undefined` when absent on the Host context. */
  readonly fs: FileSystem | undefined
  /** Mounted local subprocess runtime, or `undefined` when absent on the Host context. */
  readonly subprocess: SubprocessRuntime | undefined
  /** Mounted local process-confinement provider, or `undefined` when absent on the Host context. */
  readonly sandbox: SandboxProvider | undefined
}

/**
 * Live connection returned by {@link EnvironmentProvider.connect}.
 *
 * Isolated providers return a `'remote-helper'` connection carrying the transport-agnostic
 * `@moonweaveai/orsus-remote-helper` connection that remote filesystem, subprocess, sandbox, and PTC
 * providers consume; the built-in `'host'` provider returns a `'host'` connection carrying the
 * local Host capability providers.
 */
export type RemoteHelperConnection =
  | {
    readonly kind: 'host'
    readonly isolation: 'same-world'
    /** Local Host providers wrapped by the `host` environment. */
    readonly providers: HostEnvironmentProviders
    /** Close this connection handle; idempotent. */
    close(): Promise<void>
  }
  | {
    readonly kind: 'remote-helper'
    /** Helper transport kind (for example `'exec-stdio'`, `'vsock'`, `'ssh'`). */
    readonly transport: string
    /**
     * Helper connection for this handle. Its `ready`, `ptcLaunch`, `request()`, and `connectStream()`
     * behave as on the underlying connection until the handle closes, then reject; its `dispose()`
     * only closes the handle, so registering it with `ctx.remoteHelper` never tears down the shared transport.
     */
    readonly connection: HelperConnection
    /** Close this connection handle; idempotent. */
    close(): Promise<void>
  }

/** Provider interface implemented by `host` and isolated environment runtimes. */
export interface EnvironmentProvider {
  /** Unique provider kind identifier (for example `'host'`, `'docker'`, `'apple-container'`). */
  readonly kind: EnvironmentProviderKind
  /** Isolation boundary provided by this runtime. */
  readonly isolation: EnvironmentIsolation
  /**
   * Egress postures this provider can enforce. Absent means every posture. `resolve()` skips a provider that
   * does not list the requested posture and tries the next candidate.
   */
  readonly supportedEgressPostures?: readonly EgressPosture[] | undefined
  /**
   * Probe whether this provider runtime is usable on the current machine.
   * @param signal - cancels the probe.
   * @returns availability and diagnostic details.
   */
  probe(signal?: AbortSignal): Promise<ProbeResult>
  /**
   * Start a managed runtime for an explicit request after a passive probe failed.
   * @param signal - Cancels the caller's wait.
   * @returns The availability observed after startup.
   */
  prepareRuntime?(signal?: AbortSignal): Promise<ProbeResult>
  /**
   * Optional check whether the requested digest or matching image ID is present locally.
   * @param imageRef - digest-pinned image reference to check.
   * @param signal - cancels the inspection.
   * @returns `true` when the image is available locally on this provider.
   */
  hasImage?(imageRef: ImageRef, signal?: AbortSignal): Promise<boolean>
  /**
   * Allocate a new environment instance for a resolved specification.
   * @param spec - resolved specification.
   * @param id - durable environment id assigned by the service.
   * @param signal - cancels allocation.
   * @returns provider-assigned instance metadata.
   */
  create(spec: EnvironmentSpec, id: EnvironmentId, signal?: AbortSignal): Promise<ProviderCreateResult>
  /**
   * Start a stopped instance or resume a suspended instance.
   * @param id - provider instance identifier.
   * @param signal - cancels startup.
   */
  start(id: string, signal?: AbortSignal): Promise<void>
  /**
   * Stop a running instance cleanly.
   * @param id - provider instance identifier.
   * @param signal - cancels stop.
   */
  stop(id: string, signal?: AbortSignal): Promise<void>
  /**
   * Optional pause/suspend operation; when omitted, `suspend()` calls {@link stop}.
   * @param id - provider instance identifier.
   * @param signal - cancels pause.
   */
  pause?(id: string, signal?: AbortSignal): Promise<void>
  /**
   * Remove an environment instance.
   * @param id - provider instance identifier.
   * @param keepVolumes - whether to retain persistent volumes.
   * @param signal - cancels removal.
   */
  remove(id: string, keepVolumes: boolean, signal?: AbortSignal): Promise<void>
  /**
   * Open a live connection to a running environment instance.
   * @param id - provider instance identifier.
   * @param signal - cancels connection establishment.
   * @returns a live connection handle.
   */
  connect(id: string, signal?: AbortSignal): Promise<RemoteHelperConnection>
  /**
   * Optional snapshot creation.
   * @param id - provider instance identifier.
   * @param label - snapshot label.
   * @param signal - cancels snapshot creation.
   * @returns provider-assigned opaque snapshot reference.
   */
  snapshot?(id: string, label: string, signal?: AbortSignal): Promise<string>
  /**
   * Optional snapshot restoration.
   * @param id - provider instance identifier.
   * @param snapshotRef - opaque provider snapshot reference.
   * @param signal - cancels restore.
   */
  restore?(id: string, snapshotRef: string, signal?: AbortSignal): Promise<void>
  /**
   * Optional: adopt a replaced image, volume list, or resource allocation of a non-running instance
   * so later `start()` and `stats()` calls use it. The service never calls it for a running environment.
   * @param id - provider instance identifier.
   * @param spec - complete specification the record holds after the update.
   */
  reconfigure?(id: string, spec: EnvironmentSpec): Promise<void>
  /**
   * Collect point-in-time resource usage statistics for an instance.
   * @param id - provider instance identifier.
   * @param signal - cancels stats collection.
   * @returns resource statistics.
   */
  stats(id: string, signal?: AbortSignal): Promise<EnvironmentStats>
  /**
   * Optional direct command execution inside a running instance, used by {@link EnvironmentService.executeAction}.
   * @param id - provider instance identifier.
   * @param command - executable and arguments run without a shell.
   * @param options - optional working directory, environment overrides, and cancellation signal.
   * @returns exit status and decoded stdout/stderr.
   */
  exec?(id: string, command: readonly string[], options?: EnvironmentExecOptions): Promise<EnvironmentExecResult>
  /**
   * Optional byte stream to a TCP port on a running instance's loopback, opened over the provider's own control channel.
   * @param id - provider instance identifier.
   * @param port - TCP port inside the instance.
   * @param signal - cancels opening.
   * @returns the stream; it fails when nothing listens on the port, and destroying it releases what carries it.
   */
  openPort?(id: string, port: number, signal?: AbortSignal): Promise<Duplex>
  /**
   * Optional stream endpoint override for a surface (`'desktop'`, `'browser'`, `'vnc'`, `'cdp'`).
   * @param id - provider instance identifier.
   * @param surface - requested stream surface.
   * @param signal - cancels lookup.
   * @returns stream endpoint details, or `undefined` to use the canonical environment defaults.
   */
  streamUrl?(id: string, surface: SandboxStreamSurface, signal?: AbortSignal): Promise<SandboxStreamEndpoint | undefined>
}

/** Live handle returned by {@link EnvironmentService.lease}. */
export interface EnvironmentLease {
  /** Durable lease identifier. */
  readonly id: EnvironmentLeaseId
  /** Environment granted by this lease. */
  readonly environmentId: EnvironmentId
  /** Holder metadata supplied at acquisition. */
  readonly holder: EnvironmentLeaseHolder
  /** Epoch milliseconds when this lease was acquired. */
  readonly acquiredAt: number
  /** Environment record snapshot observed when this lease was granted. */
  readonly record: EnvironmentRecord
  /** Live connection opened for this lease. */
  readonly connection: RemoteHelperConnection
  /** Whether this lease is still active (neither released nor expired). */
  readonly active: boolean
  /**
   * Assert that this lease is still active.
   * @throws EnvironmentError `ENVIRONMENT_LEASE_EXPIRED` when released, expired, or invalidated.
   */
  assertActive(): void
  /**
   * Assert that this lease is active and return its connection.
   * @returns the active connection.
   * @throws EnvironmentError `ENVIRONMENT_LEASE_EXPIRED` when released, expired, or invalidated.
   */
  requireConnection(): RemoteHelperConnection
  /**
   * Release this lease and close its connection. Idempotent.
   * Releasing the last active lease on a running environment arms the idle suspend timer.
   * @returns resolution once the release has been persisted and the connection closed.
   */
  release(): Promise<void>
}

/**
 * Supplies the on-demand services an image declares. `@moonweaveai/orsus-experimental-environment-images` registers
 * its catalog as one source.
 */
export interface EnvironmentLazyServiceSource {
  /**
   * List the lazy services of an image.
   * @param image - digest-pinned reference of the environment's image.
   * @returns the services in start order; empty when the image declares none or is unknown to this source.
   */
  lazyServicesOf(image: ImageRef): readonly EnvironmentLazyService[]
}

/**
 * Supplies default digest-pinned image references when a caller omits `image` and `config.defaultImage` is absent.
 * `@moonweaveai/orsus-experimental-environment-images` registers its catalog as one source.
 */
export interface EnvironmentDefaultImageSource {
  /**
   * Resolve a default digest-pinned image reference for a logical profile (`'gui'` or `'core'`).
   * @param profile - requested image profile; defaults to `'gui'`.
   * @returns a digest-pinned image reference, or `undefined` when this source cannot supply one.
   */
  defaultImageRef(profile?: EnvironmentDesktopProfile): ImageRef | undefined
}

/**
 * Resolves the process service of a live connection.
 * @param connection - connection a lease holds.
 * @returns a launcher for processes inside that environment, or `undefined` when this resolver does not serve the connection.
 */
export type EnvironmentProcessLauncherResolver = (connection: RemoteHelperConnection) => EnvironmentProcessLauncher | undefined

/** Receives metered resource usage; `ctx.budget` is the production sink. */
export interface EnvironmentUsageSink {
  /**
   * Record one sample under its owner's account.
   * @param sample - resources used since the previous sample.
   * @returns resolution once the sample is stored.
   */
  recordEnvironmentUsage(sample: EnvironmentUsageSample): Promise<unknown>
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Emitted after every suspend, resume, destroy, snapshot, restore, restore refusal, and on-demand service
     * start or stop. Payloads carry ids and kinds only: never credential values or Host paths.
     * Listener failures are contained.
     * @param event - the lifecycle change.
     * @mode emit
     */
    'environment/lifecycle'(event: EnvironmentLifecycleEvent): void
    /**
     * Ask composed answerers whether a snapshot restore may replace an environment's state. Return an outcome to
     * decide or call `next()` to delegate; with no answerer the outcome is `'unavailable'` and the restore is refused.
     * @param request - restore being asked about.
     * @param next - delegates to the next answerer.
     * @mode waterfall
     */
    'environment/restore-approval'(
      request: EnvironmentRestoreApprovalRequest,
      next: () => Promise<EnvironmentApprovalOutcome>,
    ): Promise<EnvironmentApprovalOutcome>
  }
}

/** Service contract mounted on `ctx.environments`. */
export interface EnvironmentService {
  /**
   * Resolve a caller request into a fully specified, validated {@link EnvironmentSpec}.
   * Probes candidate providers in configured preference order and selects the first that answers;
   * never falls back silently to `'host'`.
   * @param request - caller request with optional overrides.
   * @param signal - cancels provider probing.
   * @returns a frozen, fully specified environment spec.
   * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE`, `IMAGE_NOT_PINNED`, `ENVIRONMENT_INPUT_INVALID`, or `ENVIRONMENT_CLOSED`.
   */
  resolve(request: EnvironmentRequest, signal?: AbortSignal): Promise<EnvironmentSpec>
  /**
   * Replace the idle suspend timeout that `resolve()` fills in when a request names none. Existing records keep theirs.
   * @param minutes - whole minutes, at least 1.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the value is not a whole number of minutes a timer can hold.
   */
  setIdleSuspendDefault(minutes: number): void
  /**
   * Provision a new environment record and allocate its instance on the resolved provider.
   * Transitions `'provisioning'` to `'stopped'` on success, or `'failed'` if creation fails.
   * Concurrent Docker requests with the same resident and spec share one creation.
   * @param spec - fully specified spec returned by {@link resolve}.
   * @param owner - owning principal.
   * @param actor - initiating actor.
   * @param signal - cancels provider creation for the initiator or stops a duplicate caller waiting.
   * @returns the persisted environment record.
   */
  provision(
    spec: EnvironmentSpec,
    owner: EnvironmentOwner,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord>
  /**
   * Acquire a reference-counted lease on an environment.
   * Leases wait for an in-flight resident Docker creation before entering the capacity queue.
   * The first lease starts or resumes the environment subject to host capacity limits;
   * waiting leases queue with `'work'` prioritized over `'heartbeat'` and time out after `leaseWaitSeconds`.
   * @param id - target environment id.
   * @param holder - lease holder metadata and priority.
   * @param signal - cancels waiting, starting, or connecting.
   * @returns an active lease handle whose `release()` drops the reference count.
   */
  lease(id: EnvironmentId, holder: EnvironmentLeaseHolder, signal?: AbortSignal): Promise<EnvironmentLease>
  /**
   * Create a named snapshot of an environment through its provider.
   * @param id - target environment id.
   * @param label - non-empty snapshot label.
   * @param actor - initiating actor.
   * @param signal - cancels provider snapshot creation.
   * @returns the persisted snapshot record.
   */
  snapshot(
    id: EnvironmentId,
    label: string,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentSnapshotRecord>
  /**
   * Snapshot an environment before an action of a class listed in `snapshotBeforeActions`. Callers that perform
   * such an action (widening, destroying, installing a capability) call this first and stop when it throws.
   * @param id - target environment id.
   * @param actionClass - class of the action about to run.
   * @param actor - initiating actor.
   * @param signal - cancels provider snapshot creation.
   * @returns the snapshot record, or `undefined` when `actionClass` is not configured.
   * @throws EnvironmentError `ENVIRONMENT_UNSUPPORTED_OPERATION` when the class is configured and the provider cannot snapshot.
   */
  snapshotBeforeAction(
    id: EnvironmentId,
    actionClass: SnapshotActionClass,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentSnapshotRecord | undefined>
  /**
   * Restore an environment to a previously created snapshot after an `environment/restore-approval`
   * answerer returns `'allowed-once'`; the restore is never silent. Serialized with the other lifecycle
   * operations of `id`; fails while the environment has active leases.
   * @param id - target environment id.
   * @param snapshot - snapshot id belonging to `id`.
   * @param actor - initiating actor.
   * @param signal - cancels the approval question or the provider restore.
   * @returns the updated environment record.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the environment has active leases.
   * @throws EnvironmentError `ENVIRONMENT_RESTORE_NOT_APPROVED` when the outcome is not `'allowed-once'`, including no answerer.
   */
  restore(
    id: EnvironmentId,
    snapshot: EnvironmentSnapshotId,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord>
  /**
   * Suspend a running environment, freeing its host capacity slot and waking queued leases.
   * Idempotent for environments already `'suspended'` or `'stopped'`.
   * @param id - target environment id.
   * @param options - optional force flag and cancellation signal.
   * @returns the updated environment record.
   */
  suspend(id: EnvironmentId, options?: EnvironmentSuspendOptions): Promise<EnvironmentRecord>
  /**
   * Stop and start a running environment while its leases stay: each lease connects again, so a conversation
   * keeps its computer. Processes on it end. A failed environment is started again with its files. A suspended or
   * stopped environment is left as it is, because its next lease starts it.
   * @param id - target environment id.
   * @param options - cancellation; it no longer applies once the environment has stopped.
   * @returns the environment record.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` for a Host, held, provisioning, or destroyed environment, and
   *   for a failed one that was never created.
   */
  restart(id: EnvironmentId, options?: { readonly signal?: AbortSignal | undefined }): Promise<EnvironmentRecord>
  /**
   * Remove the suspension hold of an environment; its next lease resumes it as after an idle suspend.
   * Idempotent when no hold exists.
   * @param id - target environment id.
   * @param actor - who releases the hold; only a human may.
   * @returns the updated environment record.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when `actor` is not a human.
   */
  releaseHold(id: EnvironmentId, actor: EnvironmentActor): Promise<EnvironmentRecord>
  /**
   * Permanently destroy an environment, expiring any active leases and removing the provider instance.
   * Idempotent for environments already `'destroyed'`.
   * @param id - target environment id.
   * @param actor - initiating actor.
   * @param options - volume retention choice.
   * @param signal - cancels provider stop or removal.
   * @returns the destroyed environment record.
   */
  destroy(
    id: EnvironmentId,
    actor: EnvironmentActor,
    options: EnvironmentDestroyOptions,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord>
  /**
   * Update mutable specification fields of an environment record using compare-and-swap on `revision`.
   * `image`, `volumes`, and `resources` change only while the environment is not running, and
   * `resources.memoryMiB` must not exceed `maxTotalMemoryMiB`. A changed `idleSuspendMinutes`
   * re-arms the idle timer of an unleased running environment.
   * @param id - target environment id.
   * @param expectedRevision - revision the caller read before preparing `patch`.
   * @param patch - validated fields to replace.
   * @returns the updated record with `revision === expectedRevision + 1`.
   * @throws EnvironmentError `ENVIRONMENT_CONFLICT` when stored `revision` differs from `expectedRevision`.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the environment is destroyed, or running while
   *   `image`, `volumes`, or `resources` change.
   * @throws EnvironmentError `ENVIRONMENT_CAPACITY` when `resources.memoryMiB` exceeds `maxTotalMemoryMiB`.
   */
  updateRecord(
    id: EnvironmentId,
    expectedRevision: number,
    patch: EnvironmentRecordPatch,
  ): Promise<EnvironmentRecord>
  /**
   * Read one environment record by id.
   * @param id - environment id.
   * @returns the stored record, or `undefined` when absent.
   */
  get(id: EnvironmentId): EnvironmentRecord | undefined
  /**
   * List environment records matching an optional filter, sorted by `createdAt` ascending then `id`.
   * @param filter - optional owner, provider, and state predicates.
   * @returns matching records.
   */
  list(filter?: EnvironmentFilter): readonly EnvironmentRecord[]
  /**
   * Read one snapshot record by id.
   * @param id - snapshot id.
   * @returns the stored snapshot record, or `undefined` when absent.
   */
  getSnapshot(id: EnvironmentSnapshotId): EnvironmentSnapshotRecord | undefined
  /**
   * List snapshots belonging to one environment, oldest first.
   * @param environmentId - target environment id.
   * @returns snapshot records for `environmentId`.
   */
  listSnapshots(environmentId: EnvironmentId): readonly EnvironmentSnapshotRecord[]
  /**
   * List durable lease records, optionally filtered to one environment.
   * @param environmentId - optional environment id filter.
   * @returns matching lease records, oldest first.
   */
  listLeases(environmentId?: EnvironmentId): readonly EnvironmentLeaseRecord[]
  /**
   * Return the current in-process active lease reference count for an environment.
   * @param id - target environment id.
   * @returns active lease count (0 when unleased or unknown).
   */
  activeLeaseCount(id: EnvironmentId): number
  /**
   * Read point-in-time resource statistics for an environment from its provider.
   * @param id - target environment id.
   * @param signal - cancels stats collection.
   * @returns resource usage snapshot.
   */
  stats(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentStats>
  /**
   * Read host capacity usage against `maxRunningEnvironments` and `maxTotalMemoryMiB`.
   * @returns running count and reserved memory with both limits.
   */
  capacityStatus(): EnvironmentCapacityStatus
  /**
   * Start the on-demand services (display, VNC, Chromium) of the environment's image on first use, or
   * report them when already running, and restart their idle timer. Holds one lease on the environment
   * until the services stop.
   * @param id - target environment id.
   * @param signal - cancels waiting, starting, or settling.
   * @returns the running services.
   * @throws EnvironmentError `ENVIRONMENT_GUI_UNAVAILABLE` when the image declares no lazy services or no launcher serves the connection.
   * @throws EnvironmentError `ENVIRONMENT_GUI_FAILED` when a service exits before it settles; none keeps running.
   */
  ensureGui(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentGuiStatus>
  /**
   * Record GUI activity so the idle timer restarts.
   * @param id - target environment id.
   * @returns `true` when the services were running, `false` when there was nothing to keep alive.
   */
  touchGui(id: EnvironmentId): boolean
  /**
   * Keep the on-demand services from stopping for lack of activity while something uses them, for example an open view.
   * It starts nothing and also applies to services that start later.
   * @param id - target environment id.
   * @returns releases the hold and restarts the idle timer.
   */
  holdGui(id: EnvironmentId): () => void
  /**
   * Stop the on-demand services and release their lease. Idempotent.
   * @param id - target environment id.
   * @returns resolution once every service has exited.
   */
  stopGui(id: EnvironmentId): Promise<void>
  /**
   * Open a byte stream to a TCP port on a running environment's loopback, without a Host listener.
   * @param id - target environment id.
   * @param port - TCP port inside the environment.
   * @param signal - cancels opening.
   * @returns the stream, or `undefined` when the environment does not run or its provider has no direct way.
   */
  openPort(id: EnvironmentId, port: number, signal?: AbortSignal): Promise<Duplex | undefined>
  /**
   * Read the on-demand service state.
   * @param id - target environment id.
   * @returns the state; `running: false` when stopped or never started.
   */
  guiStatus(id: EnvironmentId): EnvironmentGuiStatus
  /**
   * Register the source of lazy-service declarations by image.
   * @param source - declaration lookup.
   * @returns a disposer; calling it again has no effect.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
   */
  registerLazyServiceSource(source: EnvironmentLazyServiceSource): () => void
  /**
   * Register a source of default digest-pinned image references consulted by {@link resolve} when
   * neither the caller nor `config.defaultImage` supplies an image.
   * @param source - default image source (typically `ctx.environmentImages`).
   * @returns a disposer; calling it again has no effect.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
   */
  registerDefaultImageSource(source: EnvironmentDefaultImageSource): () => void
  /**
   * Dynamically probe all registered environment providers and host container runtime endpoints
   * (Docker Desktop, Colima, OrbStack, `/var/run/docker.sock`, Windows named pipe, Apple `container`, SSH)
   * without relying on boot-time state.
   * @param signal - cancels runtime probing.
   * @returns structured availability status (`ready`, `runtime-unavailable`, `image-missing`, `degraded-host`)
   *   and per-provider diagnostics.
   */
  probeRuntimeAvailability(signal?: AbortSignal): Promise<RuntimeAvailabilityReport>
  /**
   * Read the cached single-flight runtime availability report (default 60s TTL), refreshing asynchronously in the
   * background when stale so per-session resolution incurs zero blocking probe latency.
   * @param signal - cancels a cold initial probe when no cached snapshot exists yet.
   * @param options - optional TTL override (`maxAgeMs`).
   * @returns latest available {@link RuntimeAvailabilityReport}.
   */
  cachedRuntimeAvailability?(
    signal?: AbortSignal,
    options?: { readonly maxAgeMs?: number | undefined },
  ): Promise<RuntimeAvailabilityReport>
  /**
   * Synchronously read the last probed runtime availability report without triggering I/O.
   * @returns cached {@link RuntimeAvailabilityReport}, or `undefined` before the first probe completes.
   */
  peekRuntimeAvailability?(): RuntimeAvailabilityReport | undefined
  /**
   * Canonical Sandbox Manager helper: probe availability, resolve defaults (including persistent `/workspace`
   * volumes and `env-gui` image), provision an environment, optionally start it, and degrade cleanly to Host
   * when `autoFallbackToHost` is enabled and no container runtime is running.
   * @param options - owner, profile, volume, fallback, and startup choices.
   * @returns the persisted record, observed runtime status, and optional degradation reason.
   */
  createEnv(options: SandboxCreateEnvOptions): Promise<SandboxCreateEnvResult>
  /**
   * Start or resume a stopped or suspended environment without acquiring a caller lease; idempotent while running.
   * @param id - target environment id.
   * @param signal - cancels capacity wait or provider start.
   * @returns the running environment record.
   */
  startEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord>
  /**
   * Stop/suspend a running environment cleanly, preserving its persistent volumes.
   * @param id - target environment id.
   * @param options - optional force flag, hold, and cancellation signal.
   * @returns the stopped/suspended environment record.
   */
  stopEnv(id: EnvironmentId, options?: EnvironmentSuspendOptions): Promise<EnvironmentRecord>
  /**
   * Permanently destroy an environment; defaults `keepVolumes` to `false`.
   * @param id - target environment id.
   * @param options - volume retention, actor, and cancellation options.
   * @returns the destroyed environment record.
   */
  destroyEnv(id: EnvironmentId, options?: SandboxDestroyEnvOptions): Promise<EnvironmentRecord>
  /**
   * Execute a structured command, shell script, or GUI lifecycle action inside an environment.
   * @param id - target environment id.
   * @param action - command, shell, or GUI action to run.
   * @param signal - cancels execution.
   * @returns structured action output and status.
   */
  executeAction(id: EnvironmentId, action: SandboxActionRequest, signal?: AbortSignal): Promise<SandboxActionResult>
  /**
   * Return the canonical live stream endpoint (`noVNC`/`desktop`, `vnc`, or `browser`/`cdp`) for an environment.
   * @param id - target environment id.
   * @param surface - requested stream surface; defaults to `'desktop'`.
   * @param signal - cancels provider lookup.
   * @returns stream endpoint URL, protocol, port, readiness, and human-takeover lock state.
   */
  getStreamUrl(id: EnvironmentId, surface?: SandboxStreamSurface, signal?: AbortSignal): Promise<SandboxStreamEndpoint>
  /**
   * Create a named snapshot of an environment through its provider and persist metadata in `environment_snapshots`.
   * @param id - target environment id.
   * @param options - snapshot label, actor, and cancellation signal.
   * @returns the persisted snapshot record.
   */
  snapshotEnv(id: EnvironmentId, options: SandboxSnapshotOptions): Promise<EnvironmentSnapshotRecord>
  /**
   * Restore an environment from a persisted snapshot. Routes through `environment/restore-approval` unless
   * `options.approved` is explicitly `true`.
   * @param id - target environment id.
   * @param snapshotId - snapshot identifier belonging to `id`.
   * @param options - actor, pre-approval flag, and cancellation signal.
   * @returns the updated environment record.
   */
  restoreEnv(id: EnvironmentId, snapshotId: EnvironmentSnapshotId, options?: SandboxRestoreOptions): Promise<EnvironmentRecord>
  /**
   * Query normalized point-in-time resource statistics (`cpuPercent`, `memoryUsedMiB`, `memoryLimitMiB`, `pids`, `diskUsageMiB?`).
   * @param id - target environment id.
   * @param signal - cancels stats collection.
   * @returns normalized resource usage statistics.
   */
  getEnvStats(id: EnvironmentId, signal?: AbortSignal): Promise<SandboxEnvStats>
  /**
   * Register a resolver that maps a lease connection to its process service.
   * @param resolver - returns a launcher for connections it serves, else `undefined`.
   *   The plugin registers one for `remote-helper` connections first; later registrations are asked first.
   * @returns a disposer; calling it again has no effect.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
   */
  registerProcessLauncher(resolver: EnvironmentProcessLauncherResolver): () => void
  /**
   * Register an environment provider under its `kind`.
   * @param provider - provider implementation.
   * @returns a disposer that unregisters this provider; calling it again has no effect.
   * @throws EnvironmentError `ENVIRONMENT_PROVIDER_EXISTS` when `provider.kind` is already registered.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
   */
  registerProvider(provider: EnvironmentProvider): () => void
  /**
   * List registered provider kinds in registration order.
   * @returns registered provider kind identifiers.
   */
  listProviders(): readonly EnvironmentProviderKind[]
  /**
   * Acquire a shared in-flight guard for one agent operation on `target` (`host`, `environment`, or `tab`). Fails
   * closed immediately with `ENVIRONMENT_INPUT_LEASED` when human takeover holds or is draining exclusive input.
   * @param target - host, environment, or tab target.
   * @param operation - dispatching provider and optional caller id.
   * @returns an idempotent guard released in `finally`.
   */
  acquireTargetInputLease(target: InputLeaseTarget, operation: EnvironmentInputOperation): TargetInputGuard
  /**
   * Acquire a shared in-flight guard for one agent operation (browser or desktop). Fails closed immediately
   * with `ENVIRONMENT_INPUT_LEASED` when human takeover holds or is draining exclusive input.
   * @param id - target environment id.
   * @param operation - dispatching provider and optional caller id.
   * @returns an idempotent guard released in `finally`.
   */
  acquireInputLease(id: EnvironmentId, operation: EnvironmentInputOperation): EnvironmentInputGuard
  /**
   * Request exclusive human input on `target` (`host`, `environment`, or `tab`). Synchronously blocks new agent
   * input dispatches and drains already-admitted in-flight operations up to `drainTimeoutMs` before granting control.
   * @param target - host, environment, or tab target.
   * @param owner - exclusive owner identifier (such as a takeover id or screen session id).
   * @param options - drain timeout, takeover reason, auto-expiry, pinning, release observer, and abort signal.
   * @returns the granted exclusive input lease carrying its release token and pin/renew/release controls.
   */
  beginTargetExclusiveInput(
    target: InputLeaseTarget,
    owner: string,
    options?: ExclusiveInputOptions,
  ): Promise<ComputerInputLease>
  /**
   * Request exclusive human input on `id`. Synchronously blocks all new agent input dispatches and drains
   * every already-admitted in-flight agent operation up to `drainTimeoutMs` before granting human input.
   * @param id - target environment id.
   * @param owner - exclusive owner identifier (such as a takeover id).
   * @param options - drain timeout, takeover reason, auto-expiry, pinning, release observer, and abort signal.
   * @returns the granted exclusive input lease carrying its release token.
   */
  beginExclusiveInput(
    id: EnvironmentId,
    owner: string,
    options?: ExclusiveInputOptions,
  ): Promise<EnvironmentExclusiveInputLease>
  /**
   * Release an active exclusive human input lease on `target` matching `token`, allowing agent operations to resume.
   * @param target - host, environment, or tab target.
   * @param token - token returned by {@link beginTargetExclusiveInput} or {@link beginExclusiveInput}.
   * @param returnReason - why control returned; defaults to `'human'`.
   * @returns `true` when the matching lease was released, `false` otherwise.
   */
  endTargetExclusiveInput(
    target: InputLeaseTarget,
    token: EnvironmentInputLeaseToken,
    returnReason?: ComputerTakeoverReturnReason,
  ): boolean
  /**
   * Release an active exclusive human input lease matching `token`, allowing agent operations to resume.
   * @param id - target environment id.
   * @param token - token returned by {@link beginExclusiveInput}.
   * @param returnReason - why control returned; defaults to `'human'`.
   * @returns `true` when the matching lease was released, `false` otherwise.
   */
  endExclusiveInput(
    id: EnvironmentId,
    token: EnvironmentInputLeaseToken,
    returnReason?: ComputerTakeoverReturnReason,
  ): boolean
  /**
   * Pin or unpin an exclusive human input lease on `target`. Pinning suspends automatic expiry (`"Stay paused"`).
   * @param target - host, environment, or tab target.
   * @param token - token returned by {@link beginTargetExclusiveInput} or {@link beginExclusiveInput}.
   * @param pinned - `true` to hold without auto-timeout, `false` to resume auto-timeout.
   * @returns `true` when the matching lease is active, `false` otherwise.
   */
  pinTargetExclusiveInput(target: InputLeaseTarget, token: EnvironmentInputLeaseToken, pinned: boolean): boolean
  /**
   * Reset the inactivity timeout on an active exclusive human input lease on `target` from now.
   * @param target - host, environment, or tab target.
   * @param token - token returned by {@link beginTargetExclusiveInput} or {@link beginExclusiveInput}.
   * @param autoReleaseAfterMs - optional replacement inactivity timeout in milliseconds.
   * @returns `true` when the matching lease is active, `false` otherwise.
   */
  renewTargetExclusiveInput(
    target: InputLeaseTarget,
    token: EnvironmentInputLeaseToken,
    autoReleaseAfterMs?: number,
  ): boolean
  /**
   * Report whether agent input dispatches on `target` are currently blocked by a draining or active exclusive lease.
   * @param target - host, environment, or tab target.
   * @returns `true` while exclusive human input is draining or active.
   */
  isTargetInputBlocked(target: InputLeaseTarget): boolean
  /**
   * Report whether agent input dispatches on `id` are currently blocked by a draining or active exclusive lease.
   * @param id - target environment id.
   * @returns `true` while exclusive human input is draining or active.
   */
  isInputBlocked(id: EnvironmentId): boolean
  /**
   * Count currently admitted in-flight shared agent input operations on `target`.
   * @param target - host, environment, or tab target.
   * @returns active shared operation count.
   */
  activeTargetInputCount(target: InputLeaseTarget): number
  /**
   * Count currently admitted in-flight shared agent input operations on `id`.
   * @param id - target environment id.
   * @returns active shared operation count.
   */
  activeInputCount(id: EnvironmentId): number
  /**
   * Inspect the current draining or active exclusive input lease on `target`.
   * @param target - host, environment, or tab target.
   * @returns point-in-time lease snapshot, or `undefined` when unblocked.
   */
  activeTargetExclusiveInput(target: InputLeaseTarget): ComputerInputLeaseSnapshot | undefined
  /**
   * Wait until `target` has no draining or active exclusive human input lease.
   * @param target - host, environment, or tab target.
   * @param signal - cancels waiting.
   * @returns resolution once no exclusive lease blocks `target`.
   */
  waitForTargetInputAvailable(target: InputLeaseTarget, signal?: AbortSignal): Promise<void>
  /**
   * Register a supervised Chromium instance running inside an environment so browser and desktop views share it.
   * @param browser - live supervised browser handle.
   * @returns an idempotent disposer that unregisters this handle.
   */
  registerSupervisedBrowser(browser: EnvironmentSupervisedBrowser): () => void
  /**
   * Look up the live supervised Chromium instance for an environment and optional owner/resident scope.
   * @param id - target environment id.
   * @param owner - optional owner/resident scope.
   * @returns the live supervised browser handle, or `undefined` when absent.
   */
  getSupervisedBrowser(id: EnvironmentId, owner?: EnvironmentOwner): EnvironmentSupervisedBrowser | undefined
  /**
   * List all live supervised Chromium instances registered for an environment.
   * @param id - target environment id.
   * @returns live supervised browser handles for `id`.
   */
  listSupervisedBrowsers(id: EnvironmentId): readonly EnvironmentSupervisedBrowser[]
}
