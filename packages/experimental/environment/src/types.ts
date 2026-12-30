/**
 * Environment service vocabulary: durable records, requests, specs, and provider data.
 * Contains only types so Client programs can import it; branded identifiers live in `./ids.ts`
 * and the Host-facing provider and service interfaces in `./host-types.ts`.
 * @module @moonweaveai/orsus-experimental-environment/types
 */

import type {
  EnvironmentId,
  EnvironmentInputLeaseToken,
  EnvironmentLeaseId,
  EnvironmentSnapshotId,
  EnvironmentState,
  ImageRef,
  SnapshotActionClass,
} from './ids.ts'

/** Principal that owns an environment and its persistent volumes. */
export type EnvironmentOwner =
  | { readonly kind: 'resident'; readonly id: string }
  | { readonly kind: 'session'; readonly id: string }
  | { readonly kind: 'project'; readonly id: string }
  | { readonly kind: 'human'; readonly id: string }
  | { readonly kind: 'ssh-profile'; readonly id: string }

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

/**
 * Lifetime of a volume's data. `'environment'` keeps it with one environment; `'owner'` shares it between every
 * environment of one owner, and no environment destroy removes it.
 */
export type EnvironmentVolumeScope = 'environment' | 'owner'

/** Persistent or shared volume mount declared for an environment. */
export interface EnvironmentVolumeSpec {
  /**
   * Logical volume name (for example `'workspace'` or `'cache'`). For scope `'owner'` the service appends the
   * owner suffix at provision, so the stored name is already unique to the owner.
   */
  readonly name: string
  /** Data lifetime; absent means `'environment'`. */
  readonly scope?: EnvironmentVolumeScope | undefined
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

/** Logical container image profile used to resolve a default image when `image` is omitted. */
export type EnvironmentDesktopProfile = 'gui' | 'core'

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
  /** Logical image profile (`'gui'` resolves `env-gui`, `'core'` resolves `env-core`) when `image` is omitted. */
  readonly desktopProfile?: EnvironmentDesktopProfile | undefined
  /** Digest-pinned OCI image or an explicit SSH alias reference. SSH never inherits a desktop image. */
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
  /** Optional default workspace directory path inside the environment when known. */
  readonly workspacePath?: string | undefined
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
  /** Epoch milliseconds when the environment last entered `'suspended'`; absent when it never suspended or is running again. */
  readonly suspendedAt?: number | undefined
  /** Suspension hold; while present no lease can resume the environment, and only a human releases it. */
  readonly hold?: EnvironmentHoldRecord | undefined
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
  /**
   * What happens when host capacity is exhausted: `'queue'` (default) waits up to `leaseWaitSeconds`;
   * `'refuse'` fails at once with `ENVIRONMENT_CAPACITY` and a structured {@link EnvironmentCapacityRefusal}.
   */
  readonly admission?: 'queue' | 'refuse' | undefined
}

/** Host limit that refused or timed out an environment start. */
export type EnvironmentCapacityLimit = 'running-count' | 'total-memory' | 'single-environment' | 'wait-queue' | 'wait-timeout'

/** Structured detail of an `ENVIRONMENT_CAPACITY` refusal. */
export interface EnvironmentCapacityRefusal {
  /** Limit that refused the start. */
  readonly limit: EnvironmentCapacityLimit
  /**
   * Configured maximum for `running-count`, `total-memory`, and `single-environment`; the number of earlier
   * waiters for `wait-queue` (the start would fit, but waiters ahead of it hold priority); the wait in
   * milliseconds for `wait-timeout`.
   */
  readonly max: number
  /**
   * Count (`running-count`), MiB (`total-memory`), or waiters (`wait-queue`) already in use when the
   * request arrived; `0` for the other limits.
   */
  readonly inUse: number
  /** MiB the environment needs; `1` for `running-count` and `wait-queue`. */
  readonly requested: number
}

/** Point-in-time host capacity usage. */
export interface EnvironmentCapacityStatus {
  /** Environments running or starting. */
  readonly running: number
  /** Configured `maxRunningEnvironments`. */
  readonly maxRunning: number
  /** MiB reserved by running or starting environments. */
  readonly reservedMemoryMiB: number
  /** Configured `maxTotalMemoryMiB`. */
  readonly maxTotalMemoryMiB: number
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
  /** Instantaneous CPU utilization percentage across cores, when measurable by the provider. */
  readonly cpuPercent?: number | undefined
  /** Configured memory limit in MiB reported by the runtime, when measurable. */
  readonly memoryLimitMiB?: number | undefined
  /** Active process count inside the instance, when measurable by the provider. */
  readonly pids?: number | undefined
}

/** Why and by whom an environment is held suspended. */
export interface EnvironmentHold {
  /** Source that placed the hold, such as `watchdog`. */
  readonly by: string
  /** Why the environment is held; stored without interpretation. */
  readonly reason: string
}

/** A stored {@link EnvironmentHold} with the time it was placed. */
export interface EnvironmentHoldRecord extends EnvironmentHold {
  /** Epoch milliseconds when the hold was placed. */
  readonly at: number
}

/** Options accepted by {@link EnvironmentService.suspend}. */
export interface EnvironmentSuspendOptions {
  /**
   * Hold the environment suspended: every lease attempt fails with `ENVIRONMENT_INVALID_STATE` until a human calls
   * {@link EnvironmentService.releaseHold}. The hold commits in the same record update as the suspension. An
   * environment that is already suspended or stopped stores the hold without changing its state; one that already
   * carries a hold keeps the first.
   */
  readonly hold?: EnvironmentHold | undefined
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

/** One process the environment starts on demand and stops when idle (for example the display, VNC, or Chromium of `env-gui`). */
export interface EnvironmentLazyService {
  /** Unique service name within its image (for example `'display'`). */
  readonly name: string
  /** Executable and arguments started inside the environment. */
  readonly argv: readonly string[]
  /** Milliseconds the process must stay alive after start before the next service starts; an earlier exit fails the start. */
  readonly settleMs: number
}

/** Why the on-demand services of an environment stopped. */
export type EnvironmentGuiStopReason = 'idle' | 'requested' | 'environment-stopped' | 'service-exited' | 'shutdown'

/** On-demand service state of one environment. */
export interface EnvironmentGuiStatus {
  /** Whether every lazy service of the image is running. */
  readonly running: boolean
  /** Names of the running services in start order. */
  readonly services: readonly string[]
  /** Epoch milliseconds when the services started; absent while stopped. */
  readonly startedAt?: number | undefined
  /** Epoch milliseconds when the idle timer stops the services unless activity resets it; absent while stopped. */
  readonly idleStopAt?: number | undefined
}

/** Exit facts of one process started through an {@link EnvironmentProcessLauncher}. */
export interface EnvironmentProcessExit {
  /** Exit code, or `null` when a signal ended the process. */
  readonly exitCode: number | null
  /** Terminating signal, or `null` after a normal exit. */
  readonly signal: string | null
}

/** One long-lived process requested from an {@link EnvironmentProcessLauncher}. */
export interface EnvironmentProcessSpec {
  /** Service name, for diagnostics. */
  readonly name: string
  /** Executable and arguments. */
  readonly argv: readonly string[]
}

/** Live process started inside an environment. */
export interface EnvironmentProcessHandle {
  /** Settles when the process exits; rejects when the process cannot be observed. */
  readonly done: Promise<EnvironmentProcessExit>
  /** Begins the provider's termination procedure. Idempotent. */
  terminate(): void
  /**
   * Wait until the process and its children are gone.
   * @param signal - bounds the wait.
   * @returns `true` once gone, `false` when `signal` aborted first.
   */
  waitForExit(signal?: AbortSignal): Promise<boolean>
}

/** Starts long-lived processes inside one environment through its own process service. */
export interface EnvironmentProcessLauncher {
  /**
   * Start one process inside the environment.
   * @param spec - service name and command.
   * @returns the live process handle.
   */
  spawn(spec: EnvironmentProcessSpec): EnvironmentProcessHandle
}

/** Decision vocabulary of the restore approval waterfall; callers fail closed on anything but `'allowed-once'`. */
export type EnvironmentApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** Question put to the `environment/restore-approval` answerers before a snapshot restore. */
export interface EnvironmentRestoreApprovalRequest {
  /** Environment that would be restored. */
  readonly environmentId: EnvironmentId
  /** Principal that owns the environment. */
  readonly owner: EnvironmentOwner
  /** Snapshot that would replace the environment state. */
  readonly snapshotId: EnvironmentSnapshotId
  /** Label of that snapshot. */
  readonly label: string
  /** Actor requesting the restore. */
  readonly actor: EnvironmentActor
  /** Cancels the question; the outcome is then `'cancelled'`. */
  readonly signal?: AbortSignal | undefined
}

/** Budget account owner that pays for a metered environment; session and human owners are not metered. */
export interface EnvironmentUsageOwner {
  /** Budget account owner kind. */
  readonly kind: 'resident' | 'project' | 'global'
  /** Resident id, project id, or global name. */
  readonly ref: string
}

/** Metered resources of one environment since its previous sample. */
export interface EnvironmentUsageSample {
  /** Account owner charged. */
  readonly owner: EnvironmentUsageOwner
  /** Environment that used the resources. */
  readonly environmentId: EnvironmentId
  /** Epoch milliseconds of the sample. */
  readonly at: number
  /** CPU seconds since the previous sample. */
  readonly cpuSeconds: number
  /** GPU seconds since the previous sample. */
  readonly gpuSeconds: number
  /** Disk in use at the sample instant, in MiB; absent when the provider cannot measure it. */
  readonly diskMiB?: number | undefined
}

/** Lifecycle change of one environment, emitted as `environment/lifecycle`. */
export type EnvironmentLifecycleEvent =
  | (EnvironmentLifecycleBase & { readonly kind: 'suspended'; readonly reason: 'idle' | 'requested'; readonly heldBy?: string | undefined })
  | (EnvironmentLifecycleBase & { readonly kind: 'hold-released'; readonly releasedBy: string })
  | (EnvironmentLifecycleBase & { readonly kind: 'resumed'; readonly from: 'suspended' | 'stopped' })
  | (EnvironmentLifecycleBase & { readonly kind: 'destroyed'; readonly reason: 'expired' | 'requested'; readonly keepVolumes: boolean })
  | (EnvironmentLifecycleBase & {
    readonly kind: 'snapshot-created'
    readonly snapshotId: EnvironmentSnapshotId
    readonly label: string
    /** Set when the snapshot preceded a configured action class. */
    readonly beforeAction?: SnapshotActionClass | undefined
  })
  | (EnvironmentLifecycleBase & { readonly kind: 'restored'; readonly snapshotId: EnvironmentSnapshotId; readonly label: string })
  | (EnvironmentLifecycleBase & {
    readonly kind: 'restore-refused'
    readonly snapshotId: EnvironmentSnapshotId
    readonly outcome: EnvironmentApprovalOutcome
  })
  | (EnvironmentLifecycleBase & { readonly kind: 'gui-started'; readonly services: readonly string[] })
  | (EnvironmentLifecycleBase & { readonly kind: 'gui-stopped'; readonly reason: EnvironmentGuiStopReason })

/** Fields shared by every {@link EnvironmentLifecycleEvent}. */
export interface EnvironmentLifecycleBase {
  /** Environment that changed. */
  readonly environmentId: EnvironmentId
  /** Principal that owns the environment. */
  readonly owner: EnvironmentOwner
  /** Epoch milliseconds of the change. */
  readonly at: number
}

/** An {@link EnvironmentLifecycleEvent} without the fields the service adds when it emits. */
export type EnvironmentLifecycleDetail = EnvironmentLifecycleEvent extends infer Event
  ? Event extends EnvironmentLifecycleBase ? Omit<Event, keyof EnvironmentLifecycleBase> : never
  : never

/** Computer target kind governed by an exclusive input lease and `computer/takeover` Session events. */
export type ComputerTakeoverTarget = 'host' | 'environment' | 'tab'

/** Why a person acquired exclusive control over a computer target. */
export type ComputerTakeoverReason = 'mouse' | 'keyboard' | 'manual' | 'signin'

/** Why exclusive control returned from the person to the Agent. */
export type ComputerTakeoverReturnReason = 'human' | 'timeout' | 'released'

/**
 * Discriminated target key for a shared or exclusive input lease.
 * - `'host'`: the person's computer, optionally scoped to one display identifier.
 * - `'environment'`: one isolated agent environment identified by its {@link EnvironmentId}.
 * - `'tab'`: one agent browser tab identified by its opaque `tabId`.
 */
export type InputLeaseTarget =
  | { readonly kind: 'host'; readonly displayId?: string | undefined }
  | { readonly kind: 'environment'; readonly environmentId: EnvironmentId }
  | { readonly kind: 'tab'; readonly tabId: string }

/** Caller identity for one shared in-flight agent input operation. */
export interface EnvironmentInputOperation {
  /** Provider or subsystem dispatching the operation (for example `'browser'` or `'computer'`). */
  readonly provider: string
  /** Optional caller or session identifier for diagnostics. */
  readonly holderId?: string | undefined
}

/** Release handle for one admitted shared agent input operation on any computer target. */
export interface TargetInputGuard {
  /** Target this guard belongs to. */
  readonly target: InputLeaseTarget
  /** Whether this guard is still held. */
  readonly active: boolean
  /** Release this in-flight operation; wakes an exclusive input drain once the last operation finishes. Idempotent. */
  release(): void
}

/** Release handle for one admitted shared agent input operation on an environment. */
export interface EnvironmentInputGuard extends TargetInputGuard {
  /** Environment target descriptor. */
  readonly target: { readonly kind: 'environment'; readonly environmentId: EnvironmentId }
  /** Environment this guard belongs to. */
  readonly environmentId: EnvironmentId
}

/** Outcome reported once a granted exclusive input lease ends by release, auto-timeout, or disposal. */
export interface ExclusiveInputRelease {
  /** Opaque token of the ended exclusive lease. */
  readonly token: EnvironmentInputLeaseToken
  /** Target the lease governed. */
  readonly target: InputLeaseTarget
  /** Exclusive owner identifier. */
  readonly owner: string
  /** Why the person originally acquired exclusive control. */
  readonly reason: ComputerTakeoverReason
  /** Why exclusive control returned to the Agent. */
  readonly returnReason: ComputerTakeoverReturnReason
  /** Epoch milliseconds when exclusive input was requested. */
  readonly requestedAt: number
  /** Epoch milliseconds when in-flight operations finished draining and exclusive input was granted. */
  readonly grantedAt: number
  /** Epoch milliseconds when exclusive input ended. */
  readonly endedAt: number
  /** Non-negative milliseconds from `grantedAt` to `endedAt`. */
  readonly durationMs: number
}

/** Options bounding drain, takeover reason, auto-expiry, pinning, and release notification of exclusive input. */
export interface ExclusiveInputOptions {
  /**
   * Maximum milliseconds to wait for already-admitted operations to drain before failing with
   * `ENVIRONMENT_INPUT_DRAIN_TIMEOUT`. When omitted, uses the controller's configured default drain timeout.
   */
  readonly drainTimeoutMs?: number | undefined
  /** Why the person acquired exclusive control. When omitted, defaults to `'manual'`. */
  readonly reason?: ComputerTakeoverReason | undefined
  /**
   * Optional inactivity timeout in milliseconds after which an unpinned granted lease expires automatically
   * with return reason `'timeout'`. When omitted, the lease stays held until released explicitly or disposed.
   */
  readonly autoReleaseAfterMs?: number | undefined
  /**
   * When `true`, starts pinned so `autoReleaseAfterMs` does not expire the lease until unpinned via `pin(false)`.
   * When `false` or omitted, starts unpinned.
   */
  readonly pinned?: boolean | undefined
  /**
   * Optional observer called once when a granted exclusive lease ends (via release, auto-timeout, or disposal).
   * When omitted, no callback runs. Exceptions thrown by the observer are caught and contained.
   */
  readonly onRelease?: ((release: ExclusiveInputRelease) => void) | undefined
  /** Cancels waiting for in-flight operations to drain; when omitted, only `drainTimeoutMs` bounds the drain. */
  readonly signal?: AbortSignal | undefined
}

/** Explicit validated specification produced by resolving {@link ExclusiveInputOptions}. */
export interface ResolvedExclusiveInputSpec {
  /** Validated drain timeout in milliseconds. */
  readonly drainTimeoutMs: number
  /** Resolved acquisition reason. */
  readonly reason: ComputerTakeoverReason
  /** Validated auto-release timeout in milliseconds, or `undefined` when auto-expiry is disabled. */
  readonly autoReleaseAfterMs: number | undefined
  /** Whether the lease starts pinned against automatic timeout. */
  readonly pinned: boolean
  /** Optional release observer. */
  readonly onRelease: ((release: ExclusiveInputRelease) => void) | undefined
  /** Optional drain abort signal. */
  readonly signal: AbortSignal | undefined
}

/** Point-in-time snapshot of an active or draining exclusive input lease on a computer target. */
export interface ComputerInputLeaseSnapshot {
  /** Opaque token identifying this exclusive lease. */
  readonly token: EnvironmentInputLeaseToken
  /** Target governed by this lease. */
  readonly target: InputLeaseTarget
  /** Exclusive owner identifier. */
  readonly owner: string
  /** Why the person acquired control. */
  readonly reason: ComputerTakeoverReason
  /** Lifecycle phase: `'draining'` while waiting for in-flight agent operations, or `'granted'` once active. */
  readonly phase: 'draining' | 'granted'
  /** Epoch milliseconds when exclusive input was requested. */
  readonly requestedAt: number
  /** Epoch milliseconds when exclusive input was granted, or `undefined` while `'draining'`. */
  readonly grantedAt: number | undefined
  /** Whether automatic expiry is currently suspended (`"Stay paused"`). */
  readonly pinned: boolean
  /** Epoch milliseconds when an unpinned granted lease will auto-expire, or `undefined` when pinned, draining, or unbounded. */
  readonly expiresAt: number | undefined
}

/** Active exclusive human input lease granted on a computer target after in-flight agent operations drained. */
export interface ComputerInputLease {
  /** Opaque token passed to release, pin, or renew operations. */
  readonly token: EnvironmentInputLeaseToken
  /** Target governed by this lease. */
  readonly target: InputLeaseTarget
  /** Exclusive owner identifier (such as a takeover id or human id). */
  readonly owner: string
  /** Why the person acquired exclusive control. */
  readonly reason: ComputerTakeoverReason
  /** Epoch milliseconds when exclusive input was requested. */
  readonly requestedAt: number
  /** Epoch milliseconds when in-flight operations finished draining and exclusive input was granted. */
  readonly grantedAt: number
  /** Number of already-admitted agent operations that drained before exclusive input was granted. */
  readonly drainedOperations: number
  /** Whether this exclusive lease is still active on its target. */
  readonly active: boolean
  /** Whether automatic expiry is currently paused (`"Stay paused"`). */
  readonly pinned: boolean
  /** Epoch milliseconds when an unpinned lease will auto-expire, or `undefined` when pinned, unbounded, or inactive. */
  readonly expiresAt: number | undefined
  /**
   * Pin or unpin this lease. Pinning suspends automatic timeout until unpinned or released; unpinning rearms the
   * configured `autoReleaseAfterMs` timer from now when present.
   * @param pinned - `true` to hold without auto-timeout, `false` to resume auto-timeout.
   * @returns `true` while this lease is active, `false` after it has ended.
   */
  pin(pinned: boolean): boolean
  /**
   * Reset the inactivity timer from now (for example after new person mouse or keyboard activity).
   * While pinned, updates any supplied `autoReleaseAfterMs` without arming a timer.
   * @param autoReleaseAfterMs - optional replacement timeout in milliseconds; when omitted, keeps the current timeout.
   * @returns `true` while this lease is active, `false` after it has ended.
   */
  renew(autoReleaseAfterMs?: number): boolean
  /**
   * Release this exclusive lease immediately so agent operations can resume. Idempotent.
   * @param returnReason - why control returned; defaults to `'human'`.
   * @returns `true` when this call released the lease, `false` when it had already ended.
   */
  release(returnReason?: ComputerTakeoverReturnReason): boolean
}

/** Active exclusive human input lease granted on an environment after in-flight agent operations drained. */
export interface EnvironmentExclusiveInputLease extends ComputerInputLease {
  /** Environment target descriptor. */
  readonly target: { readonly kind: 'environment'; readonly environmentId: EnvironmentId }
  /** Target environment id. */
  readonly environmentId: EnvironmentId
}

/** Handle to a supervised Chromium instance running in an environment, shared across browser and desktop consumers. */
export interface EnvironmentSupervisedBrowser {
  /** Environment running the supervised browser. */
  readonly environmentId: EnvironmentId
  /** Owning principal (such as a resident) that scopes this browser process and persistent profile. */
  readonly owner?: EnvironmentOwner | undefined
  /** Owner-scoped persistent profile directory inside the environment. */
  readonly profileDir: string
  /** Loopback-only CDP debugging port inside the environment. */
  readonly cdpPort: number
  /** X display (`:99`) when running headed; absent when headless. */
  readonly display?: string | undefined
  /** Browser-level DevTools WebSocket path. */
  readonly wsPath: string
  /** Whether the supervised Chromium process is still alive. */
  readonly alive: boolean
}

/** High-level availability status returned by {@link EnvironmentService.probeRuntimeAvailability}. */
export type EnvironmentRuntimeStatus = 'ready' | 'runtime-unavailable' | 'image-missing' | 'degraded-host'

/** Dynamic runtime probe outcome for one registered or host-discoverable execution runtime. */
export interface RuntimeProbeCandidate {
  /** Provider kind identifier (`'docker'`, `'apple-container'`, `'ssh'`, `'host'`, etc.). */
  readonly kind: EnvironmentProviderKind
  /** Whether a provider of this kind is currently registered with `ctx.environments`. */
  readonly registered: boolean
  /** Whether the runtime answered available right now. */
  readonly available: boolean
  /** Isolation level reported by the runtime when known. */
  readonly isolation?: EnvironmentIsolation | undefined
  /** Human-readable runtime description (for example `'docker-desktop 27.1.0'`). */
  readonly runtime?: string | undefined
  /** Socket path or CLI endpoint observed on the Host, when applicable. */
  readonly endpoint?: string | undefined
  /** Actionable diagnostic reason when unavailable. */
  readonly reason?: string | undefined
}

/** Dynamic runtime availability report returned by {@link EnvironmentService.probeRuntimeAvailability}. */
export interface RuntimeAvailabilityReport {
  /** High-level runtime status for UI and tools. */
  readonly runtimeStatus: EnvironmentRuntimeStatus
  /** True when at least one isolated container or VM provider (`docker` / `apple-container`) is available. */
  readonly isolatedAvailable: boolean
  /** Preferred available isolated provider kind, or `undefined` when no isolated runtime is running. */
  readonly preferredIsolatedProvider?: EnvironmentProviderKind | undefined
  /** Default digest-pinned image reference for isolated virtual desktop containers, when resolved. */
  readonly defaultImage?: ImageRef | undefined
  /** Whether the local `host` fallback provider is available. */
  readonly hostAvailable: boolean
  /** Dynamic per-provider probe outcomes. */
  readonly providers: readonly RuntimeProbeCandidate[]
  /** Standard Docker Engine socket paths currently present on disk. */
  readonly discoveredDockerSockets: readonly string[]
  /** Human-readable explanation of the current runtime availability and next action. */
  readonly diagnostic: string
  /** Epoch milliseconds when the probe completed. */
  readonly probedAt: number
}

/** Options accepted by {@link EnvironmentService.createEnv}. */
export interface SandboxCreateEnvOptions {
  /** Owning principal for the environment and its persistent volumes. */
  readonly owner: EnvironmentOwner
  /** Initiating actor; defaults to `{ kind: 'system', id: 'sandbox-manager' }`. */
  readonly actor?: EnvironmentActor | undefined
  /** Optional environment request overrides. */
  readonly request?: EnvironmentRequest | undefined
  /** Logical image profile (`'gui'` resolves `env-gui`; `'core'` resolves `env-core`). */
  readonly desktopProfile?: EnvironmentDesktopProfile | undefined
  /** When `true` (default for isolated environments), attaches a persistent `/workspace` volume. */
  readonly persistentVolumes?: boolean | undefined
  /** When `true`, degrades gracefully to the `host` provider if no isolated runtime is available. */
  readonly autoFallbackToHost?: boolean | undefined
  /** When `true`, starts the environment immediately after provisioning. */
  readonly autoStart?: boolean | undefined
  /** Cancels probing, provisioning, or startup. */
  readonly signal?: AbortSignal | undefined
}

/** Result of {@link EnvironmentService.createEnv}. */
export interface SandboxCreateEnvResult {
  /** Persisted environment record. */
  readonly record: EnvironmentRecord
  /** Runtime status observed while creating the environment. */
  readonly runtimeStatus: EnvironmentRuntimeStatus
  /** Structured degradation reason when creation fell back to the Host world. */
  readonly degradedReason?: 'container-runtime-unavailable' | 'image-missing' | undefined
}

/** Structured action dispatched inside an environment by {@link EnvironmentService.executeAction}. */
export type SandboxActionRequest =
  | {
    readonly kind: 'exec'
    /** Executable and arguments executed without a shell. */
    readonly command: readonly string[]
    /** Optional working directory inside the environment. */
    readonly cwd?: string | undefined
    /** Optional environment variables passed to the command. */
    readonly env?: Readonly<Record<string, string>> | undefined
  }
  | {
    readonly kind: 'shell'
    /** Shell script executed via `sh -c`. */
    readonly script: string
    /** Optional working directory inside the environment. */
    readonly cwd?: string | undefined
    /** Optional environment variables passed to the shell. */
    readonly env?: Readonly<Record<string, string>> | undefined
  }
  | { readonly kind: 'ensure-gui' }
  | { readonly kind: 'stop-gui' }

/** Outcome of {@link EnvironmentService.executeAction}. */
export interface SandboxActionResult {
  /** Target environment id. */
  readonly environmentId: EnvironmentId
  /** Whether the action completed cleanly (`exitCode === 0` for commands). */
  readonly ok: boolean
  /** Process exit status for `'exec'` and `'shell'` actions. */
  readonly exitCode?: number | undefined
  /** Captured standard output for `'exec'` and `'shell'` actions. */
  readonly stdout?: string | undefined
  /** Captured standard error for `'exec'` and `'shell'` actions. */
  readonly stderr?: string | undefined
  /** GUI service status for `'ensure-gui'` and `'stop-gui'` actions. */
  readonly gui?: EnvironmentGuiStatus | undefined
}

/** Stream surface selectable in {@link EnvironmentService.getStreamUrl}. */
export type SandboxStreamSurface = 'desktop' | 'browser' | 'vnc' | 'cdp'

/** Live stream endpoint returned by {@link EnvironmentService.getStreamUrl}. */
export interface SandboxStreamEndpoint {
  /** Target environment id. */
  readonly environmentId: EnvironmentId
  /** Requested surface. */
  readonly surface: SandboxStreamSurface
  /** Canonical stream URL (for example `ws://127.0.0.1:6080/websockify` or `ws://127.0.0.1:9222/...`). */
  readonly url: string
  /** Underlying stream protocol. */
  readonly protocol: 'novnc' | 'rfb' | 'cdp'
  /** Loopback port inside the environment. */
  readonly port: number
  /** Whether the underlying display or browser service is running. */
  readonly ready: boolean
  /** Whether an exclusive human takeover lease currently blocks agent input. */
  readonly inputBlocked: boolean
}

/** Normalized point-in-time resource statistics returned by {@link EnvironmentService.getEnvStats}. */
export interface SandboxEnvStats {
  /** Target environment id. */
  readonly environmentId: EnvironmentId
  /** Whether the underlying instance is running. */
  readonly running: boolean
  /** Instantaneous CPU utilization percentage across cores. */
  readonly cpuPercent: number
  /** Cumulative CPU time in seconds. */
  readonly cpuSeconds: number
  /** Current working-set memory usage in MiB. */
  readonly memoryUsedMiB: number
  /** Memory limit in MiB. */
  readonly memoryLimitMiB: number
  /** Active process count inside the environment. */
  readonly pids: number
  /** Current writable disk usage in MiB, when measurable. */
  readonly diskUsageMiB?: number | undefined
  /** Cumulative GPU seconds, when GPUs are attached. */
  readonly gpuSeconds?: number | undefined
}

/** Options accepted by {@link EnvironmentService.snapshotEnv}. */
export interface SandboxSnapshotOptions {
  /** Non-empty snapshot label. */
  readonly label: string
  /** Initiating actor; defaults to `{ kind: 'system', id: 'sandbox-manager' }`. */
  readonly actor?: EnvironmentActor | undefined
  /** Cancels snapshot creation. */
  readonly signal?: AbortSignal | undefined
}

/** Options accepted by {@link EnvironmentService.restoreEnv}. */
export interface SandboxRestoreOptions {
  /** Initiating actor; defaults to `{ kind: 'system', id: 'sandbox-manager' }`. */
  readonly actor?: EnvironmentActor | undefined
  /**
   * When `true`, marks the restore as already approved by the caller (for example a direct human command)
   * and executes without consulting `environment/restore-approval`. Defaults to `false`.
   */
  readonly approved?: boolean | undefined
  /** Cancels snapshot restoration. */
  readonly signal?: AbortSignal | undefined
}

/** Options accepted by {@link EnvironmentService.destroyEnv}. */
export interface SandboxDestroyEnvOptions {
  /** Whether to retain persistent volumes; defaults to `false`. */
  readonly keepVolumes?: boolean | undefined
  /** Initiating actor; defaults to `{ kind: 'system', id: 'sandbox-manager' }`. */
  readonly actor?: EnvironmentActor | undefined
  /** Cancels provider stop or removal. */
  readonly signal?: AbortSignal | undefined
}

export type * from './binding-types.ts'
