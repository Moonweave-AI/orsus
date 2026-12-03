/**
 * Environment service vocabulary: branded identifiers, durable records,
 * provider and connection interfaces, and the `ctx.environments` contract.
 * @module @moonweaveai/dsh-experimental-environment/types
 */

import { brandString, type Branded } from '@moonweaveai/dsh-brand'
import type { FileSystem } from '@moonweaveai/dsh-fs'
import type { SandboxProvider } from '@moonweaveai/dsh-sandbox'
import type { SubprocessRuntime } from '@moonweaveai/dsh-subprocess'

/** Identifies one persistent or ephemeral environment record. */
export type EnvironmentId = Branded<'EnvironmentId'>

/**
 * Brand an environment identifier.
 * @param value - environment id minted by the service or read from storage.
 * @returns the same string carrying the `EnvironmentId` brand.
 */
export function EnvironmentId(value: string): EnvironmentId {
  return brandString<EnvironmentId>(value)
}

/** Identifies one acquired environment lease. */
export type EnvironmentLeaseId = Branded<'EnvironmentLeaseId'>

/**
 * Brand an environment lease identifier.
 * @param value - lease id minted by the service or read from storage.
 * @returns the same string carrying the `EnvironmentLeaseId` brand.
 */
export function EnvironmentLeaseId(value: string): EnvironmentLeaseId {
  return brandString<EnvironmentLeaseId>(value)
}

/** Identifies one saved environment snapshot. */
export type EnvironmentSnapshotId = Branded<'EnvironmentSnapshotId'>

/**
 * Brand an environment snapshot identifier.
 * @param value - snapshot id minted by the service or read from storage.
 * @returns the same string carrying the `EnvironmentSnapshotId` brand.
 */
export function EnvironmentSnapshotId(value: string): EnvironmentSnapshotId {
  return brandString<EnvironmentSnapshotId>(value)
}

/**
 * Digest-pinned OCI image reference (for example `cantilune/env-core@sha256:...`),
 * or {@link HOST_IMAGE_REF} for same-world `host` environments.
 */
export type ImageRef = Branded<'ImageRef'>

/**
 * Brand a digest-pinned image reference. Callers reading unvalidated strings should
 * validate digest pinning first with {@link isDigestPinnedImageRef}.
 * @param value - digest-pinned image reference string.
 * @returns the same string carrying the `ImageRef` brand.
 */
export function ImageRef(value: string): ImageRef {
  return brandString<ImageRef>(value)
}

/** Canonical pinned sentinel image reference assigned to `host` environments. */
export const HOST_IMAGE_REF: ImageRef = ImageRef(
  'host@sha256:0000000000000000000000000000000000000000000000000000000000000000',
)

/**
 * Pattern matching a non-empty repository reference pinned by an OCI digest
 * (`@sha256:<64 hex>` or `@sha512:<128 hex>`).
 */
const DIGEST_PINNED_IMAGE_PATTERN = /^[^\s@]+@(?:sha256:[0-9a-f]{64}|sha512:[0-9a-f]{128})$/

/**
 * Test whether a string is a syntactically digest-pinned image reference.
 * @param value - candidate image reference string.
 * @returns `true` when `value` carries a lowercase `sha256` or `sha512` digest.
 */
export function isDigestPinnedImageRef(value: string): boolean {
  return DIGEST_PINNED_IMAGE_PATTERN.test(value)
}

/** Every lifecycle state an environment record can hold. */
export const ENVIRONMENT_STATES = [
  'provisioning',
  'running',
  'suspended',
  'stopped',
  'destroyed',
  'failed',
] as const

/** Durable lifecycle state of an environment. */
export type EnvironmentState = (typeof ENVIRONMENT_STATES)[number]

/** Every owner kind that can own an environment. */
export const ENVIRONMENT_OWNER_KINDS = ['resident', 'session', 'project', 'human'] as const

/** Principal that owns an environment and its persistent volumes. */
export type EnvironmentOwner =
  | { readonly kind: 'resident'; readonly id: string }
  | { readonly kind: 'session'; readonly id: string }
  | { readonly kind: 'project'; readonly id: string }
  | { readonly kind: 'human'; readonly id: string }

/** Principal initiating a lifecycle mutation (provision, snapshot, restore, destroy). */
export type EnvironmentActor =
  | { readonly kind: 'human'; readonly id: string }
  | { readonly kind: 'resident'; readonly id: string }
  | { readonly kind: 'system'; readonly id: string }

/** Isolation boundary guaranteed by an environment provider. */
export type EnvironmentIsolation = 'same-world' | 'container' | 'vm' | 'remote'

/** Provider kind identifier (for example `'apple-container'`, `'docker'`, `'host'`, `'ssh'`). */
export type EnvironmentProviderKind = string

/** Egress network posture referenced by an environment. */
export type EgressPosture = 'balanced' | 'strict' | 'disabled'

/** Network egress policy reference attached to an environment. */
export interface EgressPolicyRef {
  /** Base egress posture enforced by the proxy (`'disabled'` for same-world host). */
  readonly posture: EgressPosture
  /** Optional policy identifier managed by `ctx.egress`. */
  readonly policyId?: string | undefined
  /** Additional explicitly allowed domains. */
  readonly allow?: readonly string[] | undefined
  /** Explicitly denied domains. */
  readonly deny?: readonly string[] | undefined
}

/** Persistent or shared volume mount declared for an environment. */
export interface EnvironmentVolumeSpec {
  /** Logical volume name scoped by owner or deployment (for example `'workspace'` or `'cache'`). */
  readonly name: string
  /** Absolute POSIX mount path inside the environment (for example `'/workspace'`). */
  readonly mountPath: string
  /** Whether the volume is mounted read-only inside the environment. */
  readonly readOnly: boolean
}

/** Compute resource allocation of an environment. */
export interface EnvironmentResources {
  /** Virtual CPU count (positive finite number). */
  readonly cpus: number
  /** Memory allocation in MiB (positive integer). */
  readonly memoryMiB: number
  /** GPU count (non-negative integer). */
  readonly gpus: number
}

/** Caller profile controlling default provider selection when a request omits `provider` and `providers`. */
export type EnvironmentRequestProfile = 'isolated' | 'session'

/**
 * Caller-supplied request passed to {@link EnvironmentService.resolve}.
 * Omitted fields are filled explicitly by `resolve()` from validated plugin config.
 */
export interface EnvironmentRequest {
  /** Explicit single provider kind; mutually exclusive with `providers`. */
  readonly provider?: EnvironmentProviderKind | undefined
  /** Explicit preference-ordered provider list; mutually exclusive with `provider`. */
  readonly providers?: readonly EnvironmentProviderKind[] | undefined
  /**
   * Role profile used when neither `provider` nor `providers` is set.
   * `'isolated'` (default) probes `config.providers`; `'session'` probes `config.sessionProviders`.
   */
  readonly profile?: EnvironmentRequestProfile | undefined
  /** Digest-pinned OCI image reference; defaults to `config.defaultImage` or {@link HOST_IMAGE_REF} for `'host'`. */
  readonly image?: string | ImageRef | undefined
  /** Volume mounts to attach; defaults to an empty list. */
  readonly volumes?: readonly EnvironmentVolumeSpec[] | undefined
  /** Egress network policy reference; defaults from plugin config (`'disabled'` for `'host'`). */
  readonly network?: EgressPolicyRef | undefined
  /** Resource overrides; absent fields receive configured defaults. */
  readonly resources?: Partial<EnvironmentResources> | undefined
  /** Idle suspend timeout override in minutes; defaults to `config.idleSuspendMinutes`. */
  readonly idleSuspendMinutes?: number | undefined
  /** Idle destroy window override in days; defaults to `config.destroyAfterDays`. */
  readonly destroyAfterDays?: number | undefined
  /** GUI idle stop timeout override in minutes; defaults to `config.guiIdleStopMinutes`. */
  readonly guiIdleStopMinutes?: number | undefined
}

/** Fully resolved, validated environment specification produced by {@link EnvironmentService.resolve}. */
export interface EnvironmentSpec {
  /** Selected provider kind whose `probe()` succeeded. */
  readonly provider: EnvironmentProviderKind
  /** Isolation level reported by the selected provider. */
  readonly isolation: EnvironmentIsolation
  /** Digest-pinned image reference (or {@link HOST_IMAGE_REF} for `'host'`). */
  readonly image: ImageRef
  /** Resolved volume mounts. */
  readonly volumes: readonly EnvironmentVolumeSpec[]
  /** Resolved egress policy reference. */
  readonly network: EgressPolicyRef
  /** Fully specified resource allocation. */
  readonly resources: EnvironmentResources
  /** Minutes an environment stays running with zero active leases before idle suspend. */
  readonly idleSuspendMinutes: number
  /** Days an unused environment is kept before destroy eligibility. */
  readonly destroyAfterDays: number
  /** Minutes a lazy GUI stack stays idle before stopping. */
  readonly guiIdleStopMinutes: number
}

/** Durable record of one environment stored in the `environments` table. */
export interface EnvironmentRecord {
  /** Stable environment identifier. */
  readonly id: EnvironmentId
  /** Principal owning this environment and its volumes. */
  readonly owner: EnvironmentOwner
  /** Provider kind managing the underlying instance. */
  readonly provider: EnvironmentProviderKind
  /** Provider-assigned runtime instance identifier, present once creation succeeds. */
  readonly providerInstanceId?: string | undefined
  /** Isolation level supplied by the provider. */
  readonly isolation: EnvironmentIsolation
  /** Digest-pinned image reference. */
  readonly image: ImageRef
  /** Attached volume specifications. */
  readonly volumes: readonly EnvironmentVolumeSpec[]
  /** Active network egress policy reference. */
  readonly network: EgressPolicyRef
  /** Compute resource allocation. */
  readonly resources: EnvironmentResources
  /** Current lifecycle state. */
  readonly state: EnvironmentState
  /** Monotonic compare-and-swap revision starting at 1. */
  readonly revision: number
  /** Epoch milliseconds when the record was created. */
  readonly createdAt: number
  /** Epoch milliseconds of the latest lease acquisition or release, if ever leased. */
  readonly lastLeaseAt?: number | undefined
  /** Idle suspend timeout in minutes. */
  readonly idleSuspendMinutes: number
  /** Destroy eligibility window in days. */
  readonly destroyAfterDays: number
  /** GUI idle stop timeout in minutes. */
  readonly guiIdleStopMinutes: number
  /** Actor who provisioned this environment. */
  readonly createdBy: EnvironmentActor
  /** Failure summary when `state` is `'failed'`. */
  readonly failureReason?: string | undefined
  /** Epoch milliseconds when destroyed, present when `state` is `'destroyed'`. */
  readonly destroyedAt?: number | undefined
  /** Actor who destroyed this environment, present when `state` is `'destroyed'`. */
  readonly destroyedBy?: EnvironmentActor | undefined
}

/** Patch accepted by {@link EnvironmentService.updateRecord} under compare-and-swap on `revision`. */
export interface EnvironmentRecordPatch {
  /** Replacement digest-pinned image reference. */
  readonly image?: ImageRef | undefined
  /** Replacement volume list. */
  readonly volumes?: readonly EnvironmentVolumeSpec[] | undefined
  /** Replacement network policy reference. */
  readonly network?: EgressPolicyRef | undefined
  /** Replacement compute resource allocation. */
  readonly resources?: EnvironmentResources | undefined
  /** Replacement idle suspend timeout in minutes. */
  readonly idleSuspendMinutes?: number | undefined
  /** Replacement destroy eligibility window in days. */
  readonly destroyAfterDays?: number | undefined
  /** Replacement GUI idle stop timeout in minutes. */
  readonly guiIdleStopMinutes?: number | undefined
}

/** Capacity-queue priority for lease waits: `'work'` is admitted before `'heartbeat'`. */
export type LeasePriority = 'work' | 'heartbeat'

/** Caller identity and scheduling priority for an environment lease. */
export interface EnvironmentLeaseHolder {
  /** Unique holder identifier (such as a session id, job id, or resident id). */
  readonly id: string
  /** Role of the caller holding the lease. */
  readonly kind: 'session' | 'resident' | 'job' | 'human' | 'system'
  /** Capacity wait-queue priority; `'work'` preempts `'heartbeat'`. */
  readonly priority: LeasePriority
  /** Optional maximum lifetime in milliseconds before the service expires the lease automatically. */
  readonly ttlMs?: number | undefined
}

/** Durable state of one lease row in the `environment_leases` table. */
export type EnvironmentLeaseState = 'active' | 'released' | 'expired'

/** Durable lease record stored in `environment_leases`. */
export interface EnvironmentLeaseRecord {
  /** Stable lease identifier. */
  readonly id: EnvironmentLeaseId
  /** Environment this lease targets. */
  readonly environmentId: EnvironmentId
  /** Holder metadata. */
  readonly holder: EnvironmentLeaseHolder
  /** Epoch milliseconds when the lease was acquired. */
  readonly acquiredAt: number
  /** Epoch milliseconds when released or expired; absent while `'active'`. */
  readonly releasedAt?: number | undefined
  /** Current durable lease state. */
  readonly state: EnvironmentLeaseState
}

/** Durable snapshot record stored in `environment_snapshots`. */
export interface EnvironmentSnapshotRecord {
  /** Stable snapshot identifier. */
  readonly id: EnvironmentSnapshotId
  /** Environment this snapshot belongs to. */
  readonly environmentId: EnvironmentId
  /** Human-readable snapshot label. */
  readonly label: string
  /** Opaque provider snapshot reference passed back to `provider.restore()`. */
  readonly providerSnapshotRef: string
  /** Epoch milliseconds when the snapshot completed. */
  readonly createdAt: number
  /** Actor who created the snapshot. */
  readonly createdBy: EnvironmentActor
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
 * Isolated providers return a `'remote-helper'` connection over their transport; the built-in
 * `'host'` provider returns a `'host'` connection carrying the local Host capability providers.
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
     * Invoke one remote-helper RPC method.
     * @param method - remote helper operation name.
     * @param params - JSON-serializable operation payload.
     * @param signal - cancels the request.
     * @returns raw response payload validated by the consumer.
     */
    request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>
    /** Close this connection handle; idempotent. */
    close(): Promise<void>
  }

/** Outcome of probing one environment provider runtime. */
export interface ProbeResult {
  /** Whether the provider runtime answered and can create environments. */
  readonly available: boolean
  /** Isolation level provided when available. */
  readonly isolation: EnvironmentIsolation
  /** Human-readable runtime description (for example `'host'`, `'docker 27.1'`). */
  readonly runtime?: string | undefined
  /** Diagnostic explanation when `available` is `false`. */
  readonly reason?: string | undefined
}

/** Per-provider probe summary attached to `ENVIRONMENT_PROVIDER_UNAVAILABLE` errors. */
export interface ProviderProbeOutcome {
  /** Candidate provider kind that was checked. */
  readonly kind: EnvironmentProviderKind
  /** Whether the probe succeeded. */
  readonly available: boolean
  /** Isolation level when known. */
  readonly isolation?: EnvironmentIsolation | undefined
  /** Runtime banner when reported. */
  readonly runtime?: string | undefined
  /** Failure or unavailability reason. */
  readonly reason?: string | undefined
}

/** Result of creating one environment instance on a provider. */
export interface ProviderCreateResult {
  /** Provider-assigned runtime instance identifier. */
  readonly instanceId: string
  /** Default workspace path inside the environment, when known at creation. */
  readonly workspacePath?: string | undefined
}

/** Point-in-time resource usage returned by {@link EnvironmentProvider.stats}. */
export interface EnvironmentStats {
  /** Current memory usage in MiB. */
  readonly memoryMiB: number
  /** Cumulative CPU time in seconds. */
  readonly cpuSeconds: number
  /** Current disk usage in MiB, when measurable. */
  readonly diskMiB?: number | undefined
  /** Cumulative GPU time in seconds, when GPUs are attached. */
  readonly gpuSeconds?: number | undefined
  /** Whether the underlying instance is currently running. */
  readonly running: boolean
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

/** Options accepted by {@link EnvironmentService.suspend}. */
export interface EnvironmentSuspendOptions {
  /**
   * When `true`, expire active leases and suspend immediately.
   * When `false` or omitted, suspending an environment with active leases fails with `ENVIRONMENT_INVALID_STATE`.
   */
  readonly force?: boolean | undefined
  /** Cancels the provider pause or stop call. */
  readonly signal?: AbortSignal | undefined
}

/** Options accepted by {@link EnvironmentService.destroy}. */
export interface EnvironmentDestroyOptions {
  /** When `true`, retain persistent volumes; when `false`, delete them. */
  readonly keepVolumes: boolean
}

/** Filter predicates accepted by {@link EnvironmentService.list}. */
export interface EnvironmentFilter {
  /** Match environments owned by this exact owner kind and id. */
  readonly owner?: EnvironmentOwner | undefined
  /** Match environments owned by this owner kind. */
  readonly ownerKind?: EnvironmentOwner['kind'] | undefined
  /** Match environments using this provider kind. */
  readonly provider?: EnvironmentProviderKind | undefined
  /** Match environments in this exact state or any state in the array. */
  readonly state?: EnvironmentState | readonly EnvironmentState[] | undefined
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
   * Restore an environment to a previously created snapshot.
   * @param id - target environment id.
   * @param snapshot - snapshot id belonging to `id`.
   * @param actor - initiating actor.
   * @param signal - cancels provider restore.
   * @returns the updated environment record.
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
   * @param id - target environment id.
   * @param expectedRevision - revision the caller read before preparing `patch`.
   * @param patch - validated fields to replace.
   * @returns the updated record with `revision === expectedRevision + 1`.
   * @throws EnvironmentError `ENVIRONMENT_CONFLICT` when stored `revision` differs from `expectedRevision`.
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
