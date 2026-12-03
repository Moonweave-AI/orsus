/**
 * Host-facing environment interfaces: providers, live connections, leases, and the
 * `ctx.environments` service contract. These reference Host capability and remote-helper
 * types, so Client programs import `./types.ts` instead.
 * @module @moonweaveai/dsh-experimental-environment/host-types
 */

import type { FileSystem } from '@moonweaveai/dsh-fs'
import type { RemoteHelperConnection as HelperConnection } from '@moonweaveai/dsh-remote-helper'
import type { SandboxProvider } from '@moonweaveai/dsh-sandbox'
import type { SubprocessRuntime } from '@moonweaveai/dsh-subprocess'
import type {
  EnvironmentId,
  EnvironmentLeaseId,
  EnvironmentSnapshotId,
} from './ids.ts'
import type {
  EnvironmentActor,
  EnvironmentDestroyOptions,
  EnvironmentFilter,
  EnvironmentIsolation,
  EnvironmentLeaseHolder,
  EnvironmentLeaseRecord,
  EnvironmentOwner,
  EnvironmentProviderKind,
  EnvironmentRecord,
  EnvironmentRecordPatch,
  EnvironmentRequest,
  EnvironmentSnapshotRecord,
  EnvironmentSpec,
  EnvironmentStats,
  EnvironmentSuspendOptions,
  ProbeResult,
  ProviderCreateResult,
} from './types.ts'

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
 * `@moonweaveai/dsh-remote-helper` connection that remote filesystem, subprocess, sandbox, and PTC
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
   * Probe whether this provider runtime is usable on the current machine.
   * @param signal - cancels the probe.
   * @returns availability and diagnostic details.
   */
  probe(signal?: AbortSignal): Promise<ProbeResult>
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
   * Provision a new environment record and allocate its instance on the resolved provider.
   * Transitions `'provisioning'` to `'stopped'` on success, or `'failed'` if creation fails.
   * @param spec - fully specified spec returned by {@link resolve}.
   * @param owner - owning principal.
   * @param actor - initiating actor.
   * @param signal - cancels provider creation.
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
   * Restore an environment to a previously created snapshot. Serialized with the other lifecycle
   * operations of `id`; fails while the environment has active leases.
   * @param id - target environment id.
   * @param snapshot - snapshot id belonging to `id`.
   * @param actor - initiating actor.
   * @param signal - cancels provider restore.
   * @returns the updated environment record.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the environment has active leases.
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
}
