/**
 * Environment service vocabulary: durable records, requests, specs, and provider data.
 * Contains only types so Client programs can import it; branded identifiers live in `./ids.ts`
 * and the Host-facing provider and service interfaces in `./host-types.ts`.
 * @module @moonweaveai/dsh-experimental-environment/types
 */

import type {
  EnvironmentId,
  EnvironmentLeaseId,
  EnvironmentSnapshotId,
  EnvironmentState,
  ImageRef,
} from './ids.ts'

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
  readonly resources?: { readonly [K in keyof EnvironmentResources]?: EnvironmentResources[K] | undefined } | undefined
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

export type * from './binding-types.ts'
