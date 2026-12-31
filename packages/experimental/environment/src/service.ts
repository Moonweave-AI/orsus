/**
 * Core implementation of `ctx.environments` (`EnvironmentService`): provider selection,
 * compare-and-swap durable records, reference-counted leases, idle suspend timers,
 * capacity scheduling, snapshots, and quiescent disposal.
 * @module @moonweaveai/orsus-experimental-environment/service
 */

import type { Duplex } from 'node:stream'
import type { Context } from '@moonweaveai/cordis'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { MAX_CLOCK_DELAY_MS, type Clock, type TimerHandle } from '@moonweaveai/orsus-util-time'
import { assertNever, deepFreeze } from '@moonweaveai/orsus-util-values'
import { doneSchema, preparedSchema } from '@moonweaveai/orsus-remote-helper'
import { z } from 'zod'
import { abortErrorOf, CapacityScheduler } from './capacity.ts'
import { DestroySweeper, destroyDueAt } from './destroy-sweeper.ts'
import { EPHEMERAL_ACTOR, isEphemeralRecord } from './ephemeral.ts'
import { GuiController } from './gui.ts'
import { DEFAULT_INPUT_DRAIN_TIMEOUT_MS, InputLeaseController } from './input-lease.ts'
import { EnvironmentMeter } from './metering.ts'
import { probeDynamicRuntimeAvailability, type HostRuntimeProbeDeps } from './runtime-probe.ts'
import { SupervisedBrowserRegistry } from './supervised-browser.ts'
import type {
  EnvironmentDefaultImageSource,
  EnvironmentLazyServiceSource,
  EnvironmentLease,
  EnvironmentProcessLauncherResolver,
  EnvironmentProvider,
  EnvironmentService,
  EnvironmentUsageSink,
  RemoteHelperConnection,
} from './host-types.ts'
import {
  EnvironmentId,
  type EnvironmentInputLeaseToken,
  EnvironmentLeaseId,
  EnvironmentSnapshotId,
  HOST_IMAGE_REF,
  ImageRef,
  isDigestPinnedImageRef,
  type SnapshotActionClass,
  isValidVolumeName,
  ownerScopedVolumeName,
  volumeMountPathProblem,
} from './ids.ts'
import { followHelperConnection, gateHelperConnection } from './connection-gate.ts'
import { EnvironmentError } from './errors.ts'
import { waitUnlessAborted } from './single-flight-open.ts'
import { LifecycleGate } from './lifecycle-gate.ts'
import type { EnvironmentDomain } from './schema.ts'
import type {
  ComputerInputLease,
  ComputerInputLeaseSnapshot,
  ComputerTakeoverReturnReason,
  EgressPolicyRef,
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
  EnvironmentLifecycleDetail,
  EnvironmentLeaseHolder,
  EnvironmentLeaseRecord,
  EnvironmentOwner,
  EnvironmentProviderKind,
  EnvironmentRecord,
  EnvironmentRecordPatch,
  EnvironmentRequest,
  EnvironmentResources,
  EnvironmentSnapshotRecord,
  EnvironmentSpec,
  EnvironmentStats,
  EnvironmentSupervisedBrowser,
  EnvironmentHold,
  EnvironmentSuspendOptions,
  EnvironmentVolumeSpec,
  ExclusiveInputOptions,
  InputLeaseTarget,
  ProbeResult,
  ProviderProbeOutcome,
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

/** Validated runtime configuration consumed by {@link EnvironmentServiceImpl}. */
export interface EnvironmentServiceConfig {
  /** Preference-ordered provider kinds probed for isolated requests (residents). */
  readonly providers: readonly EnvironmentProviderKind[]
  /** Preference-ordered provider kinds probed for work Session requests (`profile: 'session'`). */
  readonly sessionProviders: readonly EnvironmentProviderKind[]
  /** Default minutes an unleased running environment waits before idle suspend. */
  readonly idleSuspendMinutes: number
  /** Default days an unused environment is kept before destroy eligibility. */
  readonly destroyAfterDays: number
  /** Host-wide cap on concurrently running or starting environments. */
  readonly maxRunningEnvironments: number
  /** Host-wide cap on aggregate memory (MiB) across running or starting environments. */
  readonly maxTotalMemoryMiB: number
  /** Maximum seconds a queued lease waits for host capacity before failing with `ENVIRONMENT_CAPACITY`. */
  readonly leaseWaitSeconds: number
  /** Default minutes a lazy GUI stack stays idle before stopping. */
  readonly guiIdleStopMinutes: number
  /** Times an on-demand service is started before its early exit fails the start; absent starts it once. */
  readonly guiStartAttempts?: number | undefined
  /** Optional default digest-pinned image reference used by `resolve()` for non-host providers. */
  readonly defaultImage?: ImageRef | undefined
  /** Default virtual CPU count applied by `resolve()`. */
  readonly defaultCpus: number
  /** Default memory allocation (MiB) applied by `resolve()`. */
  readonly defaultMemoryMiB: number
  /** Default GPU count applied by `resolve()`. */
  readonly defaultGpus: number
  /** Default egress posture applied by `resolve()` for isolated providers. */
  readonly defaultEgressPosture: EgressPosture
  /** Action classes that {@link EnvironmentService.snapshotBeforeAction} snapshots before. */
  readonly snapshotBeforeActions: readonly SnapshotActionClass[]
  /** Minutes a failed destroy of an expired environment waits before the next attempt. */
  readonly destroyRetryMinutes: number
  /** Seconds between resource samples of a running environment; ignored without a usage sink. */
  readonly meteringIntervalSeconds: number
  /** Default milliseconds exclusive human input waits for in-flight agent operations to drain. */
  readonly inputDrainTimeoutMs?: number | undefined
}

/** Same-process collaborators of {@link EnvironmentServiceImpl}. */
export interface EnvironmentServiceOptions {
  /** Receives metered CPU, GPU, and disk usage; absent means metering is off. */
  readonly usageSink?: EnvironmentUsageSink | undefined
  /** Optional host inspection hooks used by {@link EnvironmentService.probeRuntimeAvailability}. */
  readonly runtimeProbeDeps?: HostRuntimeProbeDeps | undefined
}

const SYSTEM_ACTOR: EnvironmentActor = { kind: 'system', id: 'environment-lifecycle' }
const SANDBOX_MANAGER_ACTOR: EnvironmentActor = { kind: 'system', id: 'sandbox-manager' }
const HELPER_STARTED_SCHEMA = z.object({}).strict()
const DEFAULT_VNC_PORT = 5900
const DEFAULT_NOVNC_PORT = 6080
const DEFAULT_CDP_PORT = 9222
const MAX_ACTION_OUTPUT_BYTES = 1_048_576
const DEFAULT_RUNTIME_PROBE_TTL_MS = 60_000

/** A snapshot that passed the restore pre-checks, with the provider operation bound to its provider. */
interface RestorableSnapshot {
  readonly snapshotRecord: EnvironmentSnapshotRecord
  readonly restore: NonNullable<EnvironmentProvider['restore']>
}

const APPROVAL_OUTCOMES: readonly EnvironmentApprovalOutcome[] = ['allowed-once', 'rejected', 'cancelled', 'unavailable']

interface LiveLease {
  readonly id: EnvironmentLeaseId
  readonly environmentId: EnvironmentId
  readonly connection: RemoteHelperConnection
  active: boolean
  ttlTimer: TimerHandle | undefined
  releasePromise: Promise<void> | undefined
  /** Use a new provider connection for the same lease. */
  readonly reconnect: (next: RemoteHelperConnection) => void
}

/**
 * Validate that a string is a digest-pinned {@link ImageRef}.
 * @param value - candidate image reference string.
 * @param provider - optional provider kind for diagnostics.
 * @returns the branded {@link ImageRef}.
 * @throws EnvironmentError `IMAGE_NOT_PINNED` when `value` lacks a lowercase sha256 or sha512 digest.
 */
export function parseImageRef(value: string, provider?: EnvironmentProviderKind): ImageRef {
  if (!isDigestPinnedImageRef(value)) {
    throw new EnvironmentError(
      `Image reference ${JSON.stringify(value)} is not pinned by cryptographic digest (expected '<repo>@sha256:<64-hex>').`,
      'IMAGE_NOT_PINNED',
      provider === undefined ? undefined : { provider },
    )
  }
  return ImageRef(value)
}

function validateNonEmptyId(value: string, label: string): void {
  if (value.trim().length === 0) {
    throw new EnvironmentError(`${label} must be a non-empty string.`, 'ENVIRONMENT_INPUT_INVALID')
  }
}

function validateOwner(owner: EnvironmentOwner): void {
  switch (owner.kind) {
    case 'resident':
    case 'session':
    case 'project':
    case 'human':
    case 'ssh-profile':
      validateNonEmptyId(owner.id, `owner (${owner.kind}) id`)
      return
    /* v8 ignore next -- closed EnvironmentOwner union. */
    default:
      return assertNever(owner, 'EnvironmentOwner')
  }
}

function validateActor(actor: EnvironmentActor): void {
  switch (actor.kind) {
    case 'human':
    case 'resident':
    case 'system':
      validateNonEmptyId(actor.id, `actor (${actor.kind}) id`)
      return
    /* v8 ignore next -- closed EnvironmentActor union. */
    default:
      return assertNever(actor, 'EnvironmentActor')
  }
}

function validateHolder(holder: EnvironmentLeaseHolder): void {
  validateNonEmptyId(holder.id, 'lease holder id')
  if (holder.ttlMs !== undefined) {
    if (!Number.isSafeInteger(holder.ttlMs) || holder.ttlMs < 1 || holder.ttlMs > MAX_CLOCK_DELAY_MS) {
      throw new EnvironmentError(
        `Lease ttlMs must be an integer between 1 and ${MAX_CLOCK_DELAY_MS}.`,
        'ENVIRONMENT_INPUT_INVALID',
      )
    }
  }
}

function validateResources(resources: EnvironmentResources): EnvironmentResources {
  if (!Number.isFinite(resources.cpus) || resources.cpus <= 0) {
    throw new EnvironmentError('Environment resources.cpus must be a positive finite number.', 'ENVIRONMENT_INPUT_INVALID')
  }
  if (!Number.isSafeInteger(resources.memoryMiB) || resources.memoryMiB < 1) {
    throw new EnvironmentError('Environment resources.memoryMiB must be a positive integer.', 'ENVIRONMENT_INPUT_INVALID')
  }
  if (!Number.isSafeInteger(resources.gpus) || resources.gpus < 0) {
    throw new EnvironmentError('Environment resources.gpus must be a non-negative integer.', 'ENVIRONMENT_INPUT_INVALID')
  }
  return {
    cpus: resources.cpus,
    memoryMiB: resources.memoryMiB,
    gpus: resources.gpus,
  }
}

function validateVolumes(volumes: readonly EnvironmentVolumeSpec[]): readonly EnvironmentVolumeSpec[] {
  const seenMountPaths = new Set<string>()
  const normalized: EnvironmentVolumeSpec[] = []
  for (const volume of volumes) {
    if (!isValidVolumeName(volume.name)) {
      throw new EnvironmentError(
        `Volume name ${JSON.stringify(volume.name)} must start with a letter or digit and contain only letters, digits, '_', '.', and '-'.`,
        'ENVIRONMENT_INPUT_INVALID',
      )
    }
    const mountProblem = volumeMountPathProblem(volume.mountPath)
    if (mountProblem !== undefined) {
      throw new EnvironmentError(
        `Volume '${volume.name}' mountPath ${JSON.stringify(volume.mountPath)} ${mountProblem}.`,
        'ENVIRONMENT_INPUT_INVALID',
      )
    }
    if (seenMountPaths.has(volume.mountPath)) {
      throw new EnvironmentError(
        `Duplicate volume mountPath '${volume.mountPath}'.`,
        'ENVIRONMENT_INPUT_INVALID',
      )
    }
    seenMountPaths.add(volume.mountPath)
    normalized.push({
      name: volume.name,
      mountPath: volume.mountPath,
      readOnly: volume.readOnly,
      ...(volume.scope === undefined ? {} : { scope: volume.scope }),
    })
  }
  return normalized
}

/** Qualify the names of owner-scoped volumes with the owner, so the provider sees one name per owner. */
function scopeVolumes(volumes: readonly EnvironmentVolumeSpec[], owner: EnvironmentOwner): readonly EnvironmentVolumeSpec[] {
  return volumes.map(volume => (volume.scope === 'owner' ? { ...volume, name: ownerScopedVolumeName(owner, volume.name) } : volume))
}

function validateNetwork(network: EgressPolicyRef): EgressPolicyRef {
  if (network.policyId !== undefined) validateNonEmptyId(network.policyId, 'network policyId')
  if (network.allow !== undefined) {
    for (const domain of network.allow) validateNonEmptyId(domain, 'network allow entry')
  }
  if (network.deny !== undefined) {
    for (const domain of network.deny) validateNonEmptyId(domain, 'network deny entry')
  }
  return {
    posture: network.posture,
    ...(network.policyId === undefined ? {} : { policyId: network.policyId }),
    ...(network.allow === undefined ? {} : { allow: [...network.allow] }),
    ...(network.deny === undefined ? {} : { deny: [...network.deny] }),
  }
}

function validateMinutes(value: number, field: string, boundByClock: boolean): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new EnvironmentError(`${field} must be a positive integer.`, 'ENVIRONMENT_INPUT_INVALID')
  }
  if (boundByClock && value * 60_000 > MAX_CLOCK_DELAY_MS) {
    throw new EnvironmentError(
      `${field} (${value} min) exceeds the maximum timer delay of ${Math.floor(MAX_CLOCK_DELAY_MS / 60_000)} minutes.`,
      'ENVIRONMENT_INPUT_INVALID',
    )
  }
  return value
}

function validatePositiveDays(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new EnvironmentError(`${field} must be a positive integer.`, 'ENVIRONMENT_INPUT_INVALID')
  }
  return value
}

/** A connection that forwards to whatever `read` returns now; a Host connection is used as it is. */
function followConnection(read: () => RemoteHelperConnection): RemoteHelperConnection {
  const first = read()
  if (first.kind === 'host') return first
  return {
    ...first,
    connection: followHelperConnection(() => {
      const now = read()
      return now.kind === 'host' ? first.connection : now.connection
    }),
    close: () => {
      const now = read()
      return now.kind === 'host' ? Promise.resolve() : now.close()
    },
  }
}

/**
 * Bind a `'remote-helper'` connection to its lease: helper requests and stream connections reject with
 * `ENVIRONMENT_LEASE_EXPIRED` once the lease ends, and disposing the helper connection only closes this handle.
 */
function gateConnection(connection: RemoteHelperConnection, assertActive: () => void): RemoteHelperConnection {
  if (connection.kind === 'host') return connection
  return {
    ...connection,
    connection: gateHelperConnection(connection.connection, assertActive, () => connection.close()),
  }
}

function applyPatch(record: EnvironmentRecord, patch: EnvironmentRecordPatch): EnvironmentRecord {
  return {
    ...record,
    ...(patch.image === undefined ? {} : { image: patch.image }),
    ...(patch.volumes === undefined ? {} : { volumes: patch.volumes }),
    ...(patch.network === undefined ? {} : { network: patch.network }),
    ...(patch.resources === undefined ? {} : { resources: patch.resources }),
    ...(patch.idleSuspendMinutes === undefined ? {} : { idleSuspendMinutes: patch.idleSuspendMinutes }),
    ...(patch.destroyAfterDays === undefined ? {} : { destroyAfterDays: patch.destroyAfterDays }),
    ...(patch.guiIdleStopMinutes === undefined ? {} : { guiIdleStopMinutes: patch.guiIdleStopMinutes }),
  }
}

/**
 * Rebuild the {@link EnvironmentSpec} a record was provisioned or last updated with.
 * @param record - stored environment record.
 * @returns the record's specification fields.
 */
export function specOfRecord(record: EnvironmentRecord): EnvironmentSpec {
  return {
    provider: record.provider,
    isolation: record.isolation,
    image: record.image,
    volumes: record.volumes,
    network: record.network,
    resources: record.resources,
    idleSuspendMinutes: record.idleSuspendMinutes,
    destroyAfterDays: record.destroyAfterDays,
    guiIdleStopMinutes: record.guiIdleStopMinutes,
  }
}

/**
 * Read a row the service wrote earlier. Rows are never deleted, so a missing row means storage was
 * edited behind the service.
 */
function requireStored<T>(row: T | undefined, key: string): T {
  /* v8 ignore next 3 -- storage edited behind the service. */
  if (row === undefined) throw new EnvironmentError(`Stored row '${key}' is missing.`, 'ENVIRONMENT_NOT_FOUND')
  return row
}

function revisionConflict(id: EnvironmentId, expectedRevision: number, actualRevision: number): EnvironmentError {
  return new EnvironmentError(
    `Environment '${id}' compare-and-swap conflict: expected revision ${expectedRevision}, found ${actualRevision}.`,
    'ENVIRONMENT_CONFLICT',
    { environmentId: id, expectedRevision, actualRevision },
  )
}

function errorSummary(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Stateful implementation of {@link EnvironmentService}.
 * Owns provider registrations, CAS record mutations, reference-counted leases,
 * idle suspend timers, and the {@link CapacityScheduler}.
 */
export class EnvironmentServiceImpl implements EnvironmentService {
  private readonly providers = new Map<EnvironmentProviderKind, EnvironmentProvider>()
  private readonly residentCreates = new Map<string, Promise<EnvironmentRecord>>()
  private readonly provisioningById = new Map<EnvironmentId, Promise<EnvironmentRecord>>()
  private readonly capacity: CapacityScheduler
  private readonly activeLeases = new Map<EnvironmentId, Set<LiveLease>>()
  private readonly leaseIndex = new Map<EnvironmentLeaseId, LiveLease>()
  private readonly idleTimers = new Map<EnvironmentId, TimerHandle>()
  private readonly gate = new LifecycleGate<EnvironmentId>()
  private readonly pendingConnects = new Map<EnvironmentId, number>()
  private readonly pendingOps = new Set<Promise<unknown>>()
  private readonly lazySources = new Set<EnvironmentLazyServiceSource>()
  private readonly defaultImageSources = new Set<EnvironmentDefaultImageSource>()
  private readonly launchers = new Set<EnvironmentProcessLauncherResolver>()
  private readonly runtimeProbeDeps: HostRuntimeProbeDeps | undefined
  private readonly gui: GuiController
  private readonly inputLeases: InputLeaseController
  private readonly supervisedBrowsers = new SupervisedBrowserRegistry()
  private readonly meter: EnvironmentMeter | undefined
  private readonly sweeper: DestroySweeper
  private readonly orphanedEphemeral = new Set<EnvironmentId>()
  private runtimeProbeCache: { readonly report: RuntimeAvailabilityReport; readonly cachedAt: number } | undefined
  private runtimeProbeEpoch = 0
  private runtimeProbeInFlight: Promise<RuntimeAvailabilityReport> | undefined
  private disposed = false
  private disposal: Promise<void> | undefined

  private idleSuspendDefault: number

  /**
   * @param ctx - Cordis context for structured logging.
   * @param domain - opened `environment` storage domain.
   * @param config - validated plugin configuration.
   * @param clock - clock owning idle suspend, lease TTL, and capacity wait timers.
   */
  constructor(
    private readonly ctx: Context,
    private readonly domain: EnvironmentDomain,
    private readonly config: EnvironmentServiceConfig,
    private readonly clock: Clock,
    options: EnvironmentServiceOptions = {},
  ) {
    this.idleSuspendDefault = config.idleSuspendMinutes
    const warn = (message: string, error: unknown): void => { this.ctx.logger.warn(message, error) }
    this.runtimeProbeDeps = options.runtimeProbeDeps
    this.gui = new GuiController({
      clock,
      record: id => this.requireRecord(id),
      lazyServices: image => [...this.lazySources].flatMap(source => source.lazyServicesOf(image)),
      launchers: () => [...this.launchers].reverse(),
      lease: (id, holder, signal) => this.lease(id, holder, signal),
      emit: (id, detail) => { this.emitLifecycle(id, detail) },
      track: (operation) => { void this.trackOp(operation) },
      warn,
      startAttempts: config.guiStartAttempts ?? 1,
    })
    this.inputLeases = new InputLeaseController(
      clock,
      config.inputDrainTimeoutMs ?? DEFAULT_INPUT_DRAIN_TIMEOUT_MS,
      (error) => { warn('An exclusive input lease release observer failed.', error) },
    )
    this.meter = options.usageSink === undefined
      ? undefined
      : new EnvironmentMeter({
        clock,
        sink: options.usageSink,
        intervalMs: config.meteringIntervalSeconds * 1_000,
        stats: id => this.runningStats(id),
        ownerOf: id => this.requireRecord(id).owner,
        track: (operation) => { void this.trackOp(operation) },
        warn,
      })
    this.sweeper = new DestroySweeper({
      clock,
      retryMs: config.destroyRetryMinutes * 60_000,
      suspended: () => this.list({ state: 'suspended' }),
      destroy: record => this.destroyExpired(record),
      track: (operation) => { void this.trackOp(operation) },
      warn,
    })
    this.capacity = new CapacityScheduler(
      {
        maxRunningEnvironments: config.maxRunningEnvironments,
        maxTotalMemoryMiB: config.maxTotalMemoryMiB,
        leaseWaitMs: config.leaseWaitSeconds * 1_000,
      },
      clock,
    )
  }

  /**
   * Reconcile persisted records at startup: expire leases orphaned by a prior process, fail records
   * a prior process left in `'provisioning'`, seed host capacity for persisted `'running'`
   * environments, and arm their idle timers.
   * @returns resolution once startup reconciliation finishes.
   */
  async initialize(): Promise<void> {
    const now = this.clock.now().getTime()
    await this.domain.transaction((tx) => {
      const leases = tx.table('environment_leases')
      for (const [leaseId, lease] of leases.entries()) {
        if (lease.state === 'active') {
          leases.put(leaseId, { ...lease, state: 'expired', releasedAt: now })
        }
      }
      const environments = tx.table('environments')
      for (const [environmentId, record] of environments.entries()) {
        if (record.state === 'provisioning') {
          environments.put(environmentId, {
            ...record,
            state: 'failed',
            failureReason: 'provisioning was interrupted by a restart',
            revision: record.revision + 1,
          })
        }
      }
    })
    for (const [, record] of this.domain.table('environments').entries()) {
      if (isEphemeralRecord(record) && record.state !== 'destroyed') this.orphanedEphemeral.add(record.id)
      if (record.state === 'running') {
        this.capacity.seedRunning(record.id, record.resources.memoryMiB)
        this.armIdleTimer(record.id, record.idleSuspendMinutes)
        this.meter?.track(record.id)
      }
    }
    this.sweeper.rearm()
  }

  private runningStats(id: EnvironmentId): Promise<EnvironmentStats> {
    const record = this.requireRecord(id)
    return this.requireProvider(record.provider).stats(this.requireInstanceId(record))
  }

  private emitLifecycle(id: EnvironmentId, detail: EnvironmentLifecycleDetail): void {
    const record = this.domain.table('environments').get(id)
    /* v8 ignore next -- records are never deleted. */
    if (record === undefined) return
    const event = { ...detail, environmentId: id, owner: record.owner, at: this.clock.now().getTime() }
    try {
      this.ctx.emit('environment/lifecycle', event)
    } catch (error: unknown) {
      // Observers must not fail the lifecycle change that already committed.
      this.ctx.logger.warn(`An environment/lifecycle listener failed for '${id}'.`, error)
    }
  }

  capacityStatus(): EnvironmentCapacityStatus {
    return this.capacity.status()
  }

  registerLazyServiceSource(source: EnvironmentLazyServiceSource): () => void {
    this.assertOpen()
    this.lazySources.add(source)
    return () => { this.lazySources.delete(source) }
  }

  registerDefaultImageSource(source: EnvironmentDefaultImageSource): () => void {
    this.assertOpen()
    this.defaultImageSources.add(source)
    this.invalidateRuntimeProbeCache()
    return () => {
      this.defaultImageSources.delete(source)
      this.invalidateRuntimeProbeCache()
    }
  }

  private resolveDefaultImage(profile: EnvironmentDesktopProfile = 'gui'): ImageRef | undefined {
    for (const source of [...this.defaultImageSources].reverse()) {
      const candidate = source.defaultImageRef(profile)
      if (candidate !== undefined) return parseImageRef(candidate)
    }
    return this.config.defaultImage
  }

  registerProcessLauncher(resolver: EnvironmentProcessLauncherResolver): () => void {
    this.assertOpen()
    this.launchers.add(resolver)
    return () => { this.launchers.delete(resolver) }
  }

  async ensureGui(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentGuiStatus> {
    const status = await this.gui.ensure(id, signal)
    if (status.running && !this.disposed && this.runtimeProbeCache?.report.isolatedAvailable === false) {
      const provider = this.get(id)?.provider
      if (provider !== undefined) this.observeRuntime(provider, true)
    }
    return status
  }

  touchGui(id: EnvironmentId): boolean {
    return this.gui.touch(id)
  }

  holdGui(id: EnvironmentId): () => void {
    return this.gui.hold(id)
  }

  async openPort(id: EnvironmentId, port: number, signal?: AbortSignal): Promise<Duplex | undefined> {
    this.assertOpen()
    const record = this.requireRecord(id)
    if (record.state !== 'running') return undefined
    const provider = this.requireProvider(record.provider)
    return provider.openPort?.(this.requireInstanceId(record), port, signal)
  }

  stopGui(id: EnvironmentId): Promise<void> {
    return this.gui.stop(id, 'requested')
  }

  guiStatus(id: EnvironmentId): EnvironmentGuiStatus {
    return this.gui.status(id)
  }

  registerProvider(provider: EnvironmentProvider): () => void {
    this.assertOpen()
    validateNonEmptyId(provider.kind, 'provider kind')
    if (this.providers.has(provider.kind)) {
      throw new EnvironmentError(
        `Environment provider '${provider.kind}' is already registered.`,
        'ENVIRONMENT_PROVIDER_EXISTS',
        { provider: provider.kind },
      )
    }
    this.providers.set(provider.kind, provider)
    this.reapOrphans(provider.kind)
    this.invalidateRuntimeProbeCache()
    return () => {
      if (this.providers.get(provider.kind) === provider) {
        this.providers.delete(provider.kind)
        this.invalidateRuntimeProbeCache()
      }
    }
  }

  listProviders(): readonly EnvironmentProviderKind[] {
    this.assertOpen()
    return [...this.providers.keys()]
  }

  /** Egress posture a request asks of a provider kind: its explicit network, else the kind's default. */
  private requestedPosture(request: EnvironmentRequest, kind: EnvironmentProviderKind): EgressPosture {
    return request.network?.posture ?? (kind === 'host' ? 'disabled' : this.config.defaultEgressPosture)
  }

  setIdleSuspendDefault(minutes: number): void {
    this.idleSuspendDefault = validateMinutes(minutes, 'idleSuspendMinutes', true)
  }

  async resolve(request: EnvironmentRequest, signal?: AbortSignal): Promise<EnvironmentSpec> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    if (request.provider !== undefined && request.providers !== undefined) {
      throw new EnvironmentError(
        'EnvironmentRequest cannot specify both `provider` and `providers`.',
        'ENVIRONMENT_INPUT_INVALID',
      )
    }

    const sshTarget = request.image?.startsWith('ssh/') === true
    if (request.provider === 'ssh' && !sshTarget) {
      throw new EnvironmentError('Select a saved SSH host before connecting.', 'ENVIRONMENT_INPUT_INVALID', { provider: 'ssh' })
    }
    const candidates: readonly EnvironmentProviderKind[] = request.provider !== undefined
      ? [request.provider]
      : request.providers !== undefined
        ? [...request.providers]
        : request.profile === 'session'
          ? [...this.config.sessionProviders]
          : [...this.config.providers]

    for (const kind of candidates) validateNonEmptyId(kind, 'provider kind')

    const probeResults: (ProviderProbeOutcome & { readonly reason: string })[] = []
    let selected: { provider: EnvironmentProvider; probe: ProbeResult } | undefined
    let postureSkipped: EgressPosture | undefined

    const hasHostFallback = request.provider === undefined && candidates.includes('host')
    const fallbackDefaultImage = request.desktopProfile !== undefined
      ? this.resolveDefaultImage(request.desktopProfile)
      : this.config.defaultImage ?? this.resolveDefaultImage('gui')

    for (const kind of candidates) {
      if (signal?.aborted) throw abortErrorOf(signal)
      if (sshTarget && kind !== 'ssh') {
        probeResults.push({ kind, available: false, reason: 'an SSH target requires the SSH provider' })
        continue
      }
      if (kind === 'ssh' && !sshTarget) {
        probeResults.push({ kind, available: false, reason: 'ssh requires an explicit ssh target image' })
        continue
      }
      const provider = this.providers.get(kind)
      if (provider === undefined) {
        probeResults.push({ kind, available: false, reason: 'provider not registered' })
        continue
      }
      const posture = this.requestedPosture(request, kind)
      if (provider.supportedEgressPostures?.includes(posture) === false) {
        postureSkipped = posture
        probeResults.push({
          kind, available: false, isolation: provider.isolation, reason: `egress posture '${posture}' is not supported`,
        })
        continue
      }
      try {
        const epoch = this.runtimeProbeEpoch
        let prepared = false
        let result = await provider.probe(signal)
        if (!result.available && request.provider === kind && provider.prepareRuntime !== undefined) {
          result = await provider.prepareRuntime(signal)
          prepared = result.available && epoch === this.runtimeProbeEpoch
        }
        this.observeRuntime(kind, result.available, prepared)
        if (result.available) {
          if (hasHostFallback && kind !== 'host' && kind !== 'ssh') {
            const candidateImage = request.image !== undefined ? parseImageRef(request.image, kind) : fallbackDefaultImage
            if (candidateImage === undefined) {
              probeResults.push({
                kind,
                available: false,
                isolation: result.isolation,
                ...(result.runtime === undefined ? {} : { runtime: result.runtime }),
                reason: 'no default container image configured',
              })
              continue
            }
            if (typeof provider.hasImage === 'function') {
              const present = await provider.hasImage(candidateImage, signal).catch(() => false)
              if (!present) {
                probeResults.push({
                  kind,
                  available: false,
                  isolation: result.isolation,
                  ...(result.runtime === undefined ? {} : { runtime: result.runtime }),
                  reason: `container image '${candidateImage}' is not available locally`,
                })
                continue
              }
            }
          }
          selected = { provider, probe: result }
          break
        }
        probeResults.push({
          kind,
          available: false,
          isolation: result.isolation,
          ...(result.runtime === undefined ? {} : { runtime: result.runtime }),
          reason: result.reason ?? 'provider probe reported unavailable',
        })
      } catch (error: unknown) {
        if (signal?.aborted) throw abortErrorOf(signal)
        probeResults.push({
          kind,
          available: false,
          isolation: provider.isolation,
          reason: errorSummary(error),
        })
      }
    }

    if (selected === undefined) {
      const detail = probeResults.length === 0
        ? 'no candidate providers configured'
        : probeResults.map(outcome => `${outcome.kind}: ${outcome.reason}`).join('; ')
      throw new EnvironmentError(
        postureSkipped === undefined
          ? `No configured environment provider is available (${detail}).`
          : `No configured environment provider can satisfy egress posture '${postureSkipped}' (${detail}).`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { probeResults, ...postureSkipped === undefined ? {} : { unsupportedPosture: postureSkipped } },
      )
    }

    const { provider, probe } = selected
    const defaultResolvedImage = request.desktopProfile !== undefined
      ? this.resolveDefaultImage(request.desktopProfile)
      : this.config.defaultImage ?? this.resolveDefaultImage('gui')
    const image = request.image !== undefined
      ? parseImageRef(request.image, provider.kind)
      : provider.kind === 'host'
        ? HOST_IMAGE_REF
        : defaultResolvedImage !== undefined
          ? defaultResolvedImage
          : (() => {
            throw new EnvironmentError(
              `Environment provider '${provider.kind}' requires a digest-pinned image reference.`,
              'IMAGE_NOT_PINNED',
              { provider: provider.kind },
            )
          })()

    const volumes = validateVolumes(request.volumes ?? [])
    const network = validateNetwork(request.network ?? { posture: this.requestedPosture(request, provider.kind) })
    const resources = validateResources({
      cpus: request.resources?.cpus ?? this.config.defaultCpus,
      memoryMiB: request.resources?.memoryMiB ?? this.config.defaultMemoryMiB,
      gpus: request.resources?.gpus ?? this.config.defaultGpus,
    })
    const idleSuspendMinutes = validateMinutes(
      request.idleSuspendMinutes ?? this.idleSuspendDefault,
      'idleSuspendMinutes',
      true,
    )
    const destroyAfterDays = validatePositiveDays(
      request.destroyAfterDays ?? this.config.destroyAfterDays,
      'destroyAfterDays',
    )
    const guiIdleStopMinutes = validateMinutes(
      request.guiIdleStopMinutes ?? this.config.guiIdleStopMinutes,
      'guiIdleStopMinutes',
      true,
    )

    return deepFreeze<EnvironmentSpec>({
      provider: provider.kind,
      isolation: probe.isolation,
      image,
      volumes,
      network,
      resources,
      idleSuspendMinutes,
      destroyAfterDays,
      guiIdleStopMinutes,
    })
  }

  provision(
    spec: EnvironmentSpec,
    owner: EnvironmentOwner,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    if (owner.kind !== 'resident' || spec.provider !== 'docker') return this.trackOp(this.runProvision(spec, owner, actor, signal))
    const key = JSON.stringify([owner.id, spec])
    const active = this.residentCreates.get(key)
    if (active !== undefined) return waitUnlessAborted(active, signal)
    const id = EnvironmentId(`env_${randomUUID()}`)
    const creating = this.trackOp(this.runProvision(spec, owner, actor, signal, id)).finally(() => {
      this.residentCreates.delete(key)
      this.provisioningById.delete(id)
    })
    this.provisioningById.set(id, creating)
    this.residentCreates.set(key, creating)
    return creating
  }

  private async runProvision(
    spec: EnvironmentSpec,
    owner: EnvironmentOwner,
    actor: EnvironmentActor,
    signal?: AbortSignal,
    id = EnvironmentId(`env_${randomUUID()}`),
  ): Promise<EnvironmentRecord> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    validateOwner(owner)
    validateActor(actor)
    const normalizedSpec: EnvironmentSpec = {
      ...spec,
      image: parseImageRef(spec.image, spec.provider),
      volumes: scopeVolumes(validateVolumes(spec.volumes), owner),
      network: validateNetwork(spec.network),
      resources: validateResources(spec.resources),
      idleSuspendMinutes: validateMinutes(spec.idleSuspendMinutes, 'idleSuspendMinutes', true),
      destroyAfterDays: validatePositiveDays(spec.destroyAfterDays, 'destroyAfterDays'),
      guiIdleStopMinutes: validateMinutes(spec.guiIdleStopMinutes, 'guiIdleStopMinutes', true),
    }
    const provider = this.requireProvider(normalizedSpec.provider)

    const now = this.clock.now().getTime()
    const initial: EnvironmentRecord = {
      id,
      owner,
      provider: normalizedSpec.provider,
      isolation: normalizedSpec.isolation,
      image: normalizedSpec.image,
      volumes: normalizedSpec.volumes,
      network: normalizedSpec.network,
      resources: normalizedSpec.resources,
      state: 'provisioning',
      revision: 1,
      createdAt: now,
      idleSuspendMinutes: normalizedSpec.idleSuspendMinutes,
      destroyAfterDays: normalizedSpec.destroyAfterDays,
      guiIdleStopMinutes: normalizedSpec.guiIdleStopMinutes,
      createdBy: actor,
    }
    await this.domain.table('environments').put(id, initial)

    let createdInstanceId: string | undefined
    try {
      const created = await provider.create(normalizedSpec, id, signal)
      validateNonEmptyId(created.instanceId, 'provider instanceId')
      createdInstanceId = created.instanceId
      return await this.casRecord(id, 1, current => ({
        ...current,
        state: 'stopped',
        providerInstanceId: created.instanceId,
      }))
    } catch (error: unknown) {
      if (createdInstanceId !== undefined) {
        try {
          await provider.remove(createdInstanceId, false)
        } catch (cleanupError: unknown) {
          this.ctx.logger.warn(`Failed to clean up orphaned instance '${createdInstanceId}' for environment '${id}'.`, cleanupError)
        }
      }
      if (!this.disposed) {
        await this.markFailed(id, errorSummary(error), 1)
      }
      throw error
    }
  }

  async updateRecord(
    id: EnvironmentId,
    expectedRevision: number,
    patch: EnvironmentRecordPatch,
  ): Promise<EnvironmentRecord> {
    this.assertOpen()
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      throw new EnvironmentError('expectedRevision must be a positive integer.', 'ENVIRONMENT_INPUT_INVALID', {
        environmentId: id,
      })
    }
    const validated: EnvironmentRecordPatch = {
      ...(patch.image === undefined ? {} : { image: parseImageRef(patch.image) }),
      ...(patch.volumes === undefined ? {} : { volumes: validateVolumes(patch.volumes) }),
      ...(patch.network === undefined ? {} : { network: validateNetwork(patch.network) }),
      ...(patch.resources === undefined ? {} : { resources: validateResources(patch.resources) }),
      ...(patch.idleSuspendMinutes === undefined
        ? {}
        : { idleSuspendMinutes: validateMinutes(patch.idleSuspendMinutes, 'idleSuspendMinutes', true) }),
      ...(patch.destroyAfterDays === undefined
        ? {}
        : { destroyAfterDays: validatePositiveDays(patch.destroyAfterDays, 'destroyAfterDays') }),
      ...(patch.guiIdleStopMinutes === undefined
        ? {}
        : { guiIdleStopMinutes: validateMinutes(patch.guiIdleStopMinutes, 'guiIdleStopMinutes', true) }),
    }
    return await this.trackOp(this.gate.run(id, () => this.updateLocked(id, expectedRevision, validated)))
  }

  private async updateLocked(
    id: EnvironmentId,
    expectedRevision: number,
    patch: EnvironmentRecordPatch,
  ): Promise<EnvironmentRecord> {
    this.assertOpen()
    const current = this.requireRecord(id)
    if (current.state === 'destroyed') {
      throw new EnvironmentError(
        `Environment '${id}' is destroyed and cannot be updated.`,
        'ENVIRONMENT_INVALID_STATE',
        { environmentId: id, state: current.state },
      )
    }
    if (current.revision !== expectedRevision) throw revisionConflict(id, expectedRevision, current.revision)

    const changesInstance = patch.image !== undefined || patch.volumes !== undefined || patch.resources !== undefined
    if (changesInstance && current.state === 'running') {
      throw new EnvironmentError(
        `Environment '${id}' is running; suspend it before changing image, volumes, or resources.`,
        'ENVIRONMENT_INVALID_STATE',
        { environmentId: id, state: current.state },
      )
    }
    if (patch.resources !== undefined && patch.resources.memoryMiB > this.config.maxTotalMemoryMiB) {
      throw new EnvironmentError(
        `Environment '${id}' requests ${patch.resources.memoryMiB} MiB, exceeding maxTotalMemoryMiB (${this.config.maxTotalMemoryMiB} MiB).`,
        'ENVIRONMENT_CAPACITY',
        { environmentId: id },
      )
    }

    const scoped: EnvironmentRecordPatch = patch.volumes === undefined
      ? patch
      : { ...patch, volumes: scopeVolumes(patch.volumes, current.owner) }
    const next = applyPatch(current, scoped)
    if (changesInstance && current.providerInstanceId !== undefined) {
      const provider = this.requireProvider(current.provider)
      await provider.reconfigure?.(current.providerInstanceId, specOfRecord(next))
    }
    // Every write that changes more than lease bookkeeping runs under this environment's gate, so the
    // revision checked above still holds; lease release bookkeeping may bump it concurrently.
    const updated = await this.casRecord(id, undefined, latest => applyPatch(latest, scoped))
    if (patch.idleSuspendMinutes !== undefined) this.armIdleIfUnleased(id)
    if (patch.destroyAfterDays !== undefined) this.sweeper.rearm()
    return updated
  }

  lease(
    id: EnvironmentId,
    holder: EnvironmentLeaseHolder,
    signal?: AbortSignal,
  ): Promise<EnvironmentLease> {
    return this.trackOp(this.runLease(id, holder, signal))
  }

  private async runLease(
    id: EnvironmentId,
    holder: EnvironmentLeaseHolder,
    signal?: AbortSignal,
  ): Promise<EnvironmentLease> {
    this.assertOpen()
    validateHolder(holder)
    if (signal?.aborted) throw abortErrorOf(signal)
    const creating = this.provisioningById.get(id)
    if (creating !== undefined) {
      await waitUnlessAborted(creating, signal)
      this.assertOpen()
    }
    this.assertLeaseableState(this.requireRecord(id))
    this.clearIdleTimer(id)
    this.adjustPendingConnects(id, 1)

    // The acquisition owns the pending count until it settles, even when the caller stops waiting first.
    const acquisition = this.acquireLease(id, holder, signal).finally(() => {
      this.adjustPendingConnects(id, -1)
      this.armIdleIfUnleased(id)
    })
    return this.awaitWithSignal(this.trackOp(acquisition), signal, (late) => { void late.release() })
  }

  private adjustPendingConnects(id: EnvironmentId, delta: 1 | -1): void {
    const next = (this.pendingConnects.get(id) ?? 0) + delta
    if (next <= 0) this.pendingConnects.delete(id)
    else this.pendingConnects.set(id, next)
  }

  /**
   * Reserve host capacity outside the gate, so a queued lease never blocks suspend or destroy of its
   * environment, then grant the lease under the gate. A concurrent suspend, update, or destroy can
   * invalidate the reservation before the gate is reached; the loop reserves again in that case.
   */
  private async acquireLease(
    id: EnvironmentId,
    holder: EnvironmentLeaseHolder,
    signal?: AbortSignal,
  ): Promise<EnvironmentLease> {
    for (;;) {
      const record = this.requireRecord(id)
      this.assertLeaseableState(record)
      if (record.state !== 'running') {
        this.requireProvider(record.provider)
        this.requireInstanceId(record)
      }
      const reservedMiB = record.resources.memoryMiB
      await this.capacity.reserve(id, reservedMiB, holder.priority, signal, holder.admission)
      const granted = await this.gate.run(id, () => this.grantLeaseLocked(id, holder, reservedMiB, signal))
      if (granted !== undefined) return granted
    }
  }

  /**
   * Under the gate: start or resume the environment when needed, connect, and commit the lease row.
   * @returns the lease, or `undefined` when the reservation no longer matches the record and the caller must reserve again.
   */
  private async grantLeaseLocked(
    id: EnvironmentId,
    holder: EnvironmentLeaseHolder,
    reservedMiB: number,
    signal?: AbortSignal,
  ): Promise<EnvironmentLease | undefined> {
    const current = this.requireRecord(id)
    if (current.state !== 'running' && !(await this.startFromReservation(current, reservedMiB, signal))) return undefined
    return this.connectAndCommitLease(id, holder, signal)
  }

  /**
   * Start or resume a non-running environment on a capacity reservation. While the environment is not
   * `'running'`, the reservation exists only for this call, so every failure releases it.
   * @returns `false` when the reservation was lost or no longer fits the record.
   */
  private async startFromReservation(
    current: EnvironmentRecord,
    reservedMiB: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const id = current.id
    try {
      this.assertOpen()
      if (signal?.aborted) throw abortErrorOf(signal)
      this.assertLeaseableState(current)
      if (!this.capacity.isReserved(id) || current.resources.memoryMiB !== reservedMiB) {
        this.capacity.release(id)
        return false
      }
      const provider = this.requireProvider(current.provider)
      const instanceId = this.requireInstanceId(current)
      try {
        await provider.start(instanceId)
        await this.casRecord(id, undefined, latest => ({ ...latest, state: 'running', suspendedAt: undefined, failureReason: undefined }))
      } catch (error: unknown) {
        if (!this.disposed) await this.markFailed(id, errorSummary(error))
        throw error
      }
      this.emitLifecycle(id, { kind: 'resumed', from: current.state === 'suspended' ? 'suspended' : 'stopped' })
      this.meter?.track(id)
      this.sweeper.rearm()
      return true
    } catch (error: unknown) {
      this.capacity.release(id)
      throw error
    }
  }

  private async connectAndCommitLease(
    id: EnvironmentId,
    holder: EnvironmentLeaseHolder,
    signal?: AbortSignal,
  ): Promise<EnvironmentLease> {
    const running = this.requireRecord(id)
    const provider = this.requireProvider(running.provider)
    const instanceId = this.requireInstanceId(running)
    const connection = await provider.connect(instanceId, signal)

    try {
      this.assertOpen()
      if (signal?.aborted) throw abortErrorOf(signal)
    } catch (error: unknown) {
      await this.closeConnectionQuietly(connection)
      throw error
    }

    const leaseId = EnvironmentLeaseId(`lease_${randomUUID()}`)
    let updatedRecord: EnvironmentRecord
    let acquiredAt: number
    let leaseRow: EnvironmentLeaseRecord
    try {
      acquiredAt = this.clock.now().getTime()
      leaseRow = {
        id: leaseId,
        environmentId: id,
        holder: {
          id: holder.id,
          kind: holder.kind,
          priority: holder.priority,
          ...(holder.ttlMs === undefined ? {} : { ttlMs: holder.ttlMs }),
        },
        acquiredAt,
        state: 'active',
      }
      updatedRecord = await this.casRecord(id, undefined, latest => ({ ...latest, lastLeaseAt: acquiredAt }), (tx) => {
        tx.table('environment_leases').put(leaseId, leaseRow)
      })
    } catch (error: unknown) {
      await this.closeConnectionQuietly(connection)
      throw error
    }

    const assertActive = (): void => {
      if (!live.active) {
        throw new EnvironmentError(
          `Lease '${leaseId}' on environment '${id}' is no longer active.`,
          'ENVIRONMENT_LEASE_EXPIRED',
          { environmentId: id, leaseId },
        )
      }
    }
    let provided = connection
    const live: LiveLease = {
      id: leaseId,
      environmentId: id,
      connection: gateConnection(followConnection(() => provided), assertActive),
      reconnect: (next) => { provided = next },
      active: true,
      ttlTimer: undefined,
      releasePromise: undefined,
    }
    let set = this.activeLeases.get(id)
    if (set === undefined) {
      set = new Set()
      this.activeLeases.set(id, set)
    }
    set.add(live)
    this.leaseIndex.set(leaseId, live)

    if (holder.ttlMs !== undefined) {
      live.ttlTimer = this.clock.setTimeout(() => {
        void this.trackOp(this.terminateLease(live, 'expired'))
      }, holder.ttlMs)
    }

    return {
      id: leaseId,
      environmentId: id,
      holder: leaseRow.holder,
      acquiredAt,
      record: updatedRecord,
      connection: live.connection,
      get active(): boolean {
        return live.active
      },
      assertActive,
      requireConnection: () => {
        assertActive()
        return live.connection
      },
      release: () => this.terminateLease(live, 'released'),
    }
  }

  private assertLeaseableState(record: EnvironmentRecord): void {
    switch (record.state) {
      case 'running':
      case 'stopped':
      case 'suspended':
        if (record.hold !== undefined) {
          throw new EnvironmentError(
            `Environment '${record.id}' is held suspended by ${record.hold.by} until a human releases it.`,
            'ENVIRONMENT_INVALID_STATE',
            { environmentId: record.id, state: record.state },
          )
        }
        return
      case 'failed':
        if (record.providerInstanceId !== undefined) {
          if (record.hold !== undefined) {
            throw new EnvironmentError(
              `Environment '${record.id}' is held suspended by ${record.hold.by} until a human releases it.`,
              'ENVIRONMENT_INVALID_STATE',
              { environmentId: record.id, state: record.state },
            )
          }
          return
        }
        throw new EnvironmentError(
          `Environment '${record.id}' is in state '${record.state}' and cannot be leased.`,
          'ENVIRONMENT_INVALID_STATE',
          { environmentId: record.id, state: record.state },
        )
      case 'provisioning':
      case 'destroyed':
        throw new EnvironmentError(
          `Environment '${record.id}' is in state '${record.state}' and cannot be leased.`,
          'ENVIRONMENT_INVALID_STATE',
          { environmentId: record.id, state: record.state },
        )
      /* v8 ignore next -- closed EnvironmentState union. */
      default:
        return assertNever(record.state, 'EnvironmentState')
    }
  }

  /**
   * Reject as soon as `signal` aborts while `operation` keeps running; a value `operation` produces
   * afterwards goes to `discard` so it cannot outlive its caller.
   */
  private awaitWithSignal<T>(operation: Promise<T>, signal: AbortSignal | undefined, discard: (late: T) => void): Promise<T> {
    if (signal === undefined) return operation
    const settled = Promise.withResolvers<T>()
    let aborted = false
    const onAbort = (): void => {
      aborted = true
      settled.reject(abortErrorOf(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    operation.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        if (aborted) discard(value)
        else settled.resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        if (!aborted) settled.reject(error)
      },
    )
    return settled.promise
  }

  private terminateLease(live: LiveLease, terminalState: 'released' | 'expired'): Promise<void> {
    if (live.releasePromise !== undefined) return live.releasePromise
    live.active = false
    if (live.ttlTimer !== undefined) {
      this.clock.clearTimeout(live.ttlTimer)
      live.ttlTimer = undefined
    }
    this.leaseIndex.delete(live.id)
    // A live lease is a member of its environment's set until its first termination, which is this one.
    const set = this.activeLeases.get(live.environmentId) as Set<LiveLease>
    set.delete(live)
    if (set.size === 0) this.activeLeases.delete(live.environmentId)

    const operation = (async (): Promise<void> => {
      await this.closeConnectionQuietly(live.connection)
      const releasedAt = this.clock.now().getTime()
      try {
        await this.casRecord(live.environmentId, undefined, env => ({ ...env, lastLeaseAt: releasedAt }), (tx) => {
          const leases = tx.table('environment_leases')
          leases.put(live.id, { ...requireStored(leases.get(live.id), live.id), state: terminalState, releasedAt })
        })
      } catch (error: unknown) {
        this.ctx.logger.warn(`Failed to persist lease '${live.id}' ${terminalState} state.`, error)
      }
      if (!this.disposed) this.armIdleIfUnleased(live.environmentId)
    })()

    live.releasePromise = operation
    return this.trackOp(operation)
  }

  private armIdleIfUnleased(id: EnvironmentId): void {
    if (this.disposed || this.activeLeaseCount(id) > 0 || (this.pendingConnects.get(id) ?? 0) > 0) return
    const record = this.domain.table('environments').get(id)
    if (record !== undefined && record.state === 'running') {
      this.armIdleTimer(id, record.idleSuspendMinutes)
    }
  }

  private armIdleTimer(id: EnvironmentId, idleSuspendMinutes: number): void {
    this.clearIdleTimer(id)
    const delayMs = idleSuspendMinutes * 60_000
    const handle = this.clock.setTimeout(() => {
      this.idleTimers.delete(id)
      void this.trackOp(this.suspendIfIdle(id))
    }, delayMs)
    this.idleTimers.set(id, handle)
  }

  private clearIdleTimer(id: EnvironmentId): void {
    const existing = this.idleTimers.get(id)
    if (existing !== undefined) {
      this.clock.clearTimeout(existing)
      this.idleTimers.delete(id)
    }
  }

  private async suspendIfIdle(id: EnvironmentId): Promise<void> {
    try {
      await this.gate.run(id, () => this.suspendLocked(id, undefined, true))
    } catch (error: unknown) {
      this.ctx.logger.warn(`Idle suspend failed for environment '${id}'.`, error)
    }
  }

  suspend(id: EnvironmentId, options?: EnvironmentSuspendOptions): Promise<EnvironmentRecord> {
    return this.trackOp(this.runSuspend(id, options))
  }

  private async runSuspend(id: EnvironmentId, options?: EnvironmentSuspendOptions): Promise<EnvironmentRecord> {
    this.assertOpen()
    if (options?.signal?.aborted) throw abortErrorOf(options.signal)
    this.requireRecord(id)
    return this.gate.run(id, () => this.suspendLocked(id, options, false))
  }

  restart(id: EnvironmentId, options?: { readonly signal?: AbortSignal | undefined }): Promise<EnvironmentRecord> {
    return this.trackOp(this.runRestart(id, options?.signal))
  }

  private async runRestart(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    const record = this.requireRecord(id)
    if (record.state === 'failed' && record.providerInstanceId !== undefined) return this.repairFailed(id, signal)
    return this.gate.run(id, () => this.restartLocked(id, signal))
  }

  /** Stop what a failed environment left running, then start it with its files. */
  private async repairFailed(id: EnvironmentId, signal: AbortSignal | undefined): Promise<EnvironmentRecord> {
    await this.gate.run(id, async () => {
      const record = this.requireRecord(id)
      if (record.state !== 'failed') return
      this.assertLeaseableState(record)
      try {
        await this.requireProvider(record.provider).stop(this.requireInstanceId(record), signal)
      } catch (error: unknown) {
        if (signal?.aborted) throw abortErrorOf(signal)
        // The start reports whatever still prevents the environment from running.
        this.ctx.logger.warn(`The failed environment '${id}' could not be stopped before its start.`, error)
      }
    })
    return this.runStartEnv(id, signal)
  }

  /**
   * Under the gate: stop and start a running environment and give every lease a new connection. A suspended or
   * stopped one starts afresh with its next lease. Once the stop succeeded, the restart is finished even when
   * `signal` aborts, so that no lease is left without its computer.
   */
  private async restartLocked(id: EnvironmentId, signal: AbortSignal | undefined): Promise<EnvironmentRecord> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    const current = this.requireRecord(id)
    if ((current.state !== 'running' && current.state !== 'suspended' && current.state !== 'stopped')
      || current.hold !== undefined || current.provider === 'host') {
      throw new EnvironmentError(
        `Environment '${id}' cannot be restarted in state '${current.state}'${current.hold === undefined ? '' : ' while it is held'}.`,
        'ENVIRONMENT_INVALID_STATE',
        { environmentId: id, state: current.state },
      )
    }
    if (current.state !== 'running') return current

    await this.gui.stop(id, 'requested')
    this.clearIdleTimer(id)
    const provider = this.requireProvider(current.provider)
    const instanceId = this.requireInstanceId(current)
    await this.meter?.flush(id)
    try {
      // A stop, not a pause: a paused computer keeps its processes and temporary files.
      await provider.stop(instanceId, signal)
    } catch (error: unknown) {
      this.meter?.track(id)
      this.armIdleIfUnleased(id)
      throw error
    }
    this.emitLifecycle(id, { kind: 'suspended', reason: 'requested' })
    try {
      await provider.start(instanceId)
    } catch (error: unknown) {
      await this.expireEnvironmentLeases(id)
      if (!this.disposed) await this.markFailed(id, errorSummary(error))
      this.capacity.release(id)
      throw error
    }
    for (const live of [...this.activeLeases.get(id) ?? []]) {
      try {
        live.reconnect(await provider.connect(instanceId))
      } catch (error: unknown) {
        this.ctx.logger.warn(`Lease '${live.id}' could not be connected again after the restart of '${id}'.`, error)
        await this.terminateLease(live, 'expired')
      }
    }
    this.meter?.track(id)
    this.armIdleIfUnleased(id)
    this.emitLifecycle(id, { kind: 'resumed', from: 'suspended' })
    return this.requireRecord(id)
  }

  /**
   * Under the gate: pause or stop a running environment.
   * @param idleOnly - `true` for the idle timer, which does nothing while a lease is active or being acquired.
   */
  private async suspendLocked(
    id: EnvironmentId,
    options: EnvironmentSuspendOptions | undefined,
    idleOnly: boolean,
  ): Promise<EnvironmentRecord> {
    this.assertOpen()
    if (options?.signal?.aborted) throw abortErrorOf(options.signal)
    const current = this.requireRecord(id)
    switch (current.state) {
      case 'suspended':
      case 'stopped':
        return this.holdInactive(id, current, options?.hold)
      case 'provisioning':
      case 'destroyed':
      case 'failed':
        throw new EnvironmentError(
          `Environment '${id}' is in state '${current.state}' and cannot be suspended.`,
          'ENVIRONMENT_INVALID_STATE',
          { environmentId: id, state: current.state },
        )
      case 'running':
        break
      /* v8 ignore next -- closed EnvironmentState union. */
      default:
        return assertNever(current.state, 'EnvironmentState')
    }

    if (idleOnly && (this.activeLeaseCount(id) > 0 || (this.pendingConnects.get(id) ?? 0) > 0)) return current
    if (this.activeLeaseCount(id) > 0) {
      if (options?.force !== true) {
        throw new EnvironmentError(
          `Environment '${id}' has ${this.activeLeaseCount(id)} active lease(s); release leases or pass { force: true } to suspend.`,
          'ENVIRONMENT_INVALID_STATE',
          { environmentId: id, state: 'running' },
        )
      }
      await this.gui.stop(id, 'environment-stopped')
      await this.expireEnvironmentLeases(id)
    }

    this.clearIdleTimer(id)
    const provider = this.requireProvider(current.provider)
    const instanceId = this.requireInstanceId(current)

    await this.meter?.flush(id)
    try {
      if (provider.pause !== undefined) {
        await provider.pause(instanceId, options?.signal)
      } else {
        await provider.stop(instanceId, options?.signal)
      }
    } catch (error: unknown) {
      // The environment keeps running: resume metering and idle suspension for it.
      this.meter?.track(id)
      this.armIdleIfUnleased(id)
      throw error
    }

    const suspendedAt = this.clock.now().getTime()
    const hold = options?.hold === undefined ? undefined : { ...options.hold, at: suspendedAt }
    const updated = await this.casRecord(id, undefined, latest => ({ ...latest, state: 'suspended', suspendedAt, hold }))
    this.capacity.release(id)
    this.emitLifecycle(id, {
      kind: 'suspended', reason: idleOnly ? 'idle' : 'requested', ...hold === undefined ? {} : { heldBy: hold.by },
    })
    this.sweeper.rearm()
    return updated
  }

  /** Under the gate: store the hold of a suspend request on an environment that is already suspended or stopped; the first hold stands. */
  private async holdInactive(
    id: EnvironmentId, current: EnvironmentRecord, hold: EnvironmentHold | undefined,
  ): Promise<EnvironmentRecord> {
    if (hold === undefined || current.hold !== undefined) return current
    const at = this.clock.now().getTime()
    return this.casRecord(id, undefined, latest => ({ ...latest, hold: { ...hold, at } }))
  }

  releaseHold(id: EnvironmentId, actor: EnvironmentActor): Promise<EnvironmentRecord> {
    return this.trackOp(this.runReleaseHold(id, actor))
  }

  private async runReleaseHold(id: EnvironmentId, actor: EnvironmentActor): Promise<EnvironmentRecord> {
    this.assertOpen()
    validateActor(actor)
    if (actor.kind !== 'human') {
      throw new EnvironmentError('Only a human can release an environment hold.', 'ENVIRONMENT_INPUT_INVALID', { environmentId: id })
    }
    this.requireRecord(id)
    return this.gate.run(id, async () => {
      this.assertOpen()
      if (this.requireRecord(id).hold === undefined) return this.requireRecord(id)
      const updated = await this.casRecord(id, undefined, latest => ({ ...latest, hold: undefined }))
      this.emitLifecycle(id, { kind: 'hold-released', releasedBy: actor.id })
      return updated
    })
  }

  destroy(
    id: EnvironmentId,
    actor: EnvironmentActor,
    options: EnvironmentDestroyOptions,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    return this.trackOp(this.runDestroy(id, actor, options, 'requested', signal))
  }

  private async runDestroy(
    id: EnvironmentId,
    actor: EnvironmentActor,
    options: EnvironmentDestroyOptions,
    reason: 'expired' | 'requested',
    signal?: AbortSignal,
    dueOnly = false,
  ): Promise<EnvironmentRecord> {
    this.assertOpen()
    validateActor(actor)
    if (signal?.aborted) throw abortErrorOf(signal)
    const current = this.requireRecord(id)
    if (current.state === 'destroyed') return current

    // A sweeper destroy may still be abandoned under the gate, so it leaves timers and waiters alone until then.
    if (!dueOnly) this.releaseForDestroy(id)
    return this.gate.run(id, () => this.destroyLocked(id, actor, options, reason, signal, dueOnly))
  }

  /** Clear the idle timer and cancel queued capacity waits, which a waiting lease does not hold the gate for. */
  private releaseForDestroy(id: EnvironmentId): void {
    this.clearIdleTimer(id)
    this.capacity.cancelEnvironment(
      id,
      new EnvironmentError(`Environment '${id}' is being destroyed.`, 'ENVIRONMENT_INVALID_STATE', {
        environmentId: id,
        state: 'destroyed',
      }),
    )
  }

  private async destroyLocked(
    id: EnvironmentId,
    actor: EnvironmentActor,
    options: EnvironmentDestroyOptions,
    reason: 'expired' | 'requested',
    signal: AbortSignal | undefined,
    dueOnly: boolean,
  ): Promise<EnvironmentRecord> {
    this.assertOpen()
    const current = this.requireRecord(id)
    if (current.state === 'destroyed') return current
    // The sweeper chose this environment before waiting for the gate; a lease may have resumed it since.
    if (dueOnly && (current.state !== 'suspended' || destroyDueAt(current) > this.clock.now().getTime())) return current

    this.releaseForDestroy(id)
    await this.gui.stop(id, 'environment-stopped')
    await this.expireEnvironmentLeases(id)
    if (current.state === 'running') await this.meter?.flush(id)

    if (current.providerInstanceId !== undefined) {
      const provider = this.requireProvider(current.provider)
      if (current.state === 'running') {
        await provider.stop(current.providerInstanceId, signal)
      }
      await provider.remove(current.providerInstanceId, options.keepVolumes, signal)
    }

    const destroyedAt = this.clock.now().getTime()
    const updated = await this.casRecord(id, undefined, latest => ({
      ...latest,
      state: 'destroyed',
      destroyedAt,
      destroyedBy: actor,
    }))
    this.capacity.release(id)
    this.emitLifecycle(id, { kind: 'destroyed', reason, keepVolumes: options.keepVolumes })
    this.sweeper.rearm()
    return updated
  }

  /** Destroy a suspended environment whose `destroyAfterDays` elapsed, snapshotting first when configured. */
  private async destroyExpired(record: EnvironmentRecord): Promise<void> {
    await this.snapshotBeforeAction(record.id, 'environment-destroy', SYSTEM_ACTOR)
    await this.runDestroy(record.id, SYSTEM_ACTOR, { keepVolumes: true }, 'expired', undefined, true)
  }

  snapshot(
    id: EnvironmentId,
    label: string,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentSnapshotRecord> {
    return this.trackOp(this.runSnapshot(id, label, actor, undefined, signal))
  }

  snapshotBeforeAction(
    id: EnvironmentId,
    actionClass: SnapshotActionClass,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentSnapshotRecord | undefined> {
    if (!this.config.snapshotBeforeActions.includes(actionClass)) return Promise.resolve(undefined)
    return this.trackOp(this.runSnapshot(id, `before:${actionClass}`, actor, actionClass, signal))
  }

  private async runSnapshot(
    id: EnvironmentId,
    label: string,
    actor: EnvironmentActor,
    beforeAction: SnapshotActionClass | undefined,
    signal?: AbortSignal,
  ): Promise<EnvironmentSnapshotRecord> {
    this.assertOpen()
    validateNonEmptyId(label, 'snapshot label')
    validateActor(actor)
    if (signal?.aborted) throw abortErrorOf(signal)
    this.requireRecord(id)
    const created = await this.gate.run(id, () => this.snapshotLocked(id, label, actor, signal))
    this.emitLifecycle(id, { kind: 'snapshot-created', snapshotId: created.id, label, beforeAction })
    return created
  }

  private async snapshotLocked(
    id: EnvironmentId,
    label: string,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentSnapshotRecord> {
    this.assertOpen()
    const current = this.requireRecord(id)
    this.assertSnapshottableState(current, 'snapshot')
    const provider = this.requireProvider(current.provider)
    if (provider.snapshot === undefined) {
      throw new EnvironmentError(
        `Environment provider '${provider.kind}' does not support snapshots.`,
        'ENVIRONMENT_UNSUPPORTED_OPERATION',
        { environmentId: id, provider: provider.kind },
      )
    }
    const instanceId = this.requireInstanceId(current)
    const providerSnapshotRef = await provider.snapshot(instanceId, label, signal)
    validateNonEmptyId(providerSnapshotRef, 'provider snapshot reference')

    const snapshotRecord: EnvironmentSnapshotRecord = {
      id: EnvironmentSnapshotId(`snap_${randomUUID()}`),
      environmentId: id,
      label,
      providerSnapshotRef,
      createdAt: this.clock.now().getTime(),
      createdBy: actor,
    }
    await this.domain.table('environment_snapshots').put(snapshotRecord.id, snapshotRecord)
    return snapshotRecord
  }

  restore(
    id: EnvironmentId,
    snapshot: EnvironmentSnapshotId,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    return this.trackOp(this.runRestore(id, snapshot, actor, signal))
  }

  /** Refuse a restore request that must not start: closed service, bad actor, abort, or unrestorable target. */
  private admitRestore(
    id: EnvironmentId,
    snapshotId: EnvironmentSnapshotId,
    actor: EnvironmentActor,
    signal: AbortSignal | undefined,
  ): EnvironmentSnapshotRecord {
    this.assertOpen()
    validateActor(actor)
    if (signal?.aborted) throw abortErrorOf(signal)
    return this.checkRestorable(this.requireRecord(id), snapshotId).snapshotRecord
  }

  private async runRestore(
    id: EnvironmentId,
    snapshotId: EnvironmentSnapshotId,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    const snapshotRecord = this.admitRestore(id, snapshotId, actor, signal)
    // The question stays outside the gate: an unanswered approval must not block leases or suspend.
    const outcome = await this.askRestoreApproval(id, snapshotRecord, actor, signal)
    if (outcome !== 'allowed-once') {
      this.emitLifecycle(id, { kind: 'restore-refused', snapshotId, outcome })
      throw new EnvironmentError(
        `Restore of environment '${id}' to snapshot '${snapshotId}' was not approved (${outcome}).`,
        'ENVIRONMENT_RESTORE_NOT_APPROVED',
        { environmentId: id, snapshotId, approvalOutcome: outcome },
      )
    }
    const restored = await this.gate.run(id, () => this.restoreLocked(id, snapshotId, signal))
    this.emitLifecycle(id, { kind: 'restored', snapshotId, label: snapshotRecord.label })
    return restored
  }

  private async askRestoreApproval(
    id: EnvironmentId,
    snapshotRecord: EnvironmentSnapshotRecord,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentApprovalOutcome> {
    const owner = this.requireRecord(id).owner
    const asked = Promise.resolve().then(() => this.ctx.waterfall(
      'environment/restore-approval',
      { environmentId: id, owner, snapshotId: snapshotRecord.id, label: snapshotRecord.label, actor, signal },
      () => Promise.resolve<EnvironmentApprovalOutcome>('unavailable'),
    )).then<EnvironmentApprovalOutcome, EnvironmentApprovalOutcome>(
      outcome => (APPROVAL_OUTCOMES.includes(outcome) ? outcome : 'unavailable'),
      // A throwing answerer fails the question closed instead of the restore open.
      () => 'unavailable',
    )
    if (signal === undefined) return asked
    // `asked` never rejects, so the only rejection is the abort.
    return waitUnlessAborted(asked, signal).catch(() => 'cancelled' as const)
  }

  /** State, lease, snapshot, and provider checks shared by the pre-approval and locked paths. */
  private checkRestorable(current: EnvironmentRecord, snapshotId: EnvironmentSnapshotId): RestorableSnapshot {
    const id = current.id
    this.assertSnapshottableState(current, 'restore')
    if (this.activeLeaseCount(id) > 0) {
      throw new EnvironmentError(
        `Environment '${id}' has ${this.activeLeaseCount(id)} active lease(s); release them before restoring a snapshot.`,
        'ENVIRONMENT_INVALID_STATE',
        { environmentId: id, state: current.state },
      )
    }
    const snapshotRecord = this.domain.table('environment_snapshots').get(snapshotId)
    if (snapshotRecord === undefined || snapshotRecord.environmentId !== id) {
      throw new EnvironmentError(
        `Snapshot '${snapshotId}' was not found for environment '${id}'.`,
        'ENVIRONMENT_SNAPSHOT_NOT_FOUND',
        { environmentId: id, snapshotId },
      )
    }
    const provider = this.requireProvider(current.provider)
    if (provider.restore === undefined) {
      throw new EnvironmentError(
        `Environment provider '${provider.kind}' does not support snapshot restore.`,
        'ENVIRONMENT_UNSUPPORTED_OPERATION',
        { environmentId: id, snapshotId, provider: provider.kind },
      )
    }
    return { snapshotRecord, restore: provider.restore.bind(provider) }
  }

  private async restoreLocked(
    id: EnvironmentId,
    snapshotId: EnvironmentSnapshotId,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    this.assertOpen()
    const current = this.requireRecord(id)
    const { snapshotRecord, restore } = this.checkRestorable(current, snapshotId)
    const instanceId = this.requireInstanceId(current)
    await restore(instanceId, snapshotRecord.providerSnapshotRef, signal)
    return this.casRecord(id, undefined, latest => ({ ...latest }))
  }

  private assertSnapshottableState(record: EnvironmentRecord, action: 'snapshot' | 'restore'): void {
    switch (record.state) {
      case 'running':
      case 'suspended':
      case 'stopped':
        return
      case 'provisioning':
      case 'destroyed':
      case 'failed':
        throw new EnvironmentError(
          `Environment '${record.id}' is in state '${record.state}' and cannot ${action}.`,
          'ENVIRONMENT_INVALID_STATE',
          { environmentId: record.id, state: record.state },
        )
      /* v8 ignore next -- closed EnvironmentState union. */
      default:
        return assertNever(record.state, 'EnvironmentState')
    }
  }

  get(id: EnvironmentId): EnvironmentRecord | undefined {
    this.assertOpen()
    return this.domain.table('environments').get(id)
  }

  list(filter?: EnvironmentFilter): readonly EnvironmentRecord[] {
    this.assertOpen()
    const results: EnvironmentRecord[] = []
    for (const [, record] of this.domain.table('environments').entries()) {
      if (filter?.owner !== undefined) {
        if (record.owner.kind !== filter.owner.kind || record.owner.id !== filter.owner.id) continue
      }
      if (filter?.ownerKind !== undefined && record.owner.kind !== filter.ownerKind) continue
      if (filter?.provider !== undefined && record.provider !== filter.provider) continue
      if (filter?.state !== undefined) {
        const states = Array.isArray(filter.state) ? filter.state : [filter.state]
        if (!states.includes(record.state)) continue
      }
      results.push(record)
    }
    results.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    return results
  }

  getSnapshot(id: EnvironmentSnapshotId): EnvironmentSnapshotRecord | undefined {
    this.assertOpen()
    return this.domain.table('environment_snapshots').get(id)
  }

  listSnapshots(environmentId: EnvironmentId): readonly EnvironmentSnapshotRecord[] {
    this.assertOpen()
    const results: EnvironmentSnapshotRecord[] = []
    for (const [, record] of this.domain.table('environment_snapshots').entries()) {
      if (record.environmentId === environmentId) results.push(record)
    }
    results.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    return results
  }

  listLeases(environmentId?: EnvironmentId): readonly EnvironmentLeaseRecord[] {
    this.assertOpen()
    const results: EnvironmentLeaseRecord[] = []
    for (const [, record] of this.domain.table('environment_leases').entries()) {
      if (environmentId !== undefined && record.environmentId !== environmentId) continue
      results.push(record)
    }
    results.sort((a, b) => a.acquiredAt - b.acquiredAt || a.id.localeCompare(b.id))
    return results
  }

  activeLeaseCount(id: EnvironmentId): number {
    return this.activeLeases.get(id)?.size ?? 0
  }

  acquireTargetInputLease(target: InputLeaseTarget, operation: EnvironmentInputOperation): TargetInputGuard {
    this.assertOpen()
    return this.inputLeases.acquireTargetInputLease(target, operation)
  }

  acquireInputLease(id: EnvironmentId, operation: EnvironmentInputOperation): EnvironmentInputGuard {
    this.assertOpen()
    return this.inputLeases.acquireInputLease(id, operation)
  }

  beginTargetExclusiveInput(
    target: InputLeaseTarget,
    owner: string,
    options?: ExclusiveInputOptions,
  ): Promise<ComputerInputLease> {
    if (this.disposed) {
      return Promise.reject(new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED'))
    }
    return this.inputLeases.beginTargetExclusiveInput(target, owner, options)
  }

  beginExclusiveInput(
    id: EnvironmentId,
    owner: string,
    options?: ExclusiveInputOptions,
  ): Promise<EnvironmentExclusiveInputLease> {
    if (this.disposed) {
      return Promise.reject(new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED'))
    }
    return this.inputLeases.beginExclusiveInput(id, owner, options)
  }

  endTargetExclusiveInput(
    target: InputLeaseTarget,
    token: EnvironmentInputLeaseToken,
    returnReason?: ComputerTakeoverReturnReason,
  ): boolean {
    return this.inputLeases.endTargetExclusiveInput(target, token, returnReason)
  }

  endExclusiveInput(
    id: EnvironmentId,
    token: EnvironmentInputLeaseToken,
    returnReason?: ComputerTakeoverReturnReason,
  ): boolean {
    return this.inputLeases.endExclusiveInput(id, token, returnReason)
  }

  pinTargetExclusiveInput(target: InputLeaseTarget, token: EnvironmentInputLeaseToken, pinned: boolean): boolean {
    return this.inputLeases.pinTargetExclusiveInput(target, token, pinned)
  }

  renewTargetExclusiveInput(
    target: InputLeaseTarget,
    token: EnvironmentInputLeaseToken,
    autoReleaseAfterMs?: number,
  ): boolean {
    return this.inputLeases.renewTargetExclusiveInput(target, token, autoReleaseAfterMs)
  }

  isTargetInputBlocked(target: InputLeaseTarget): boolean {
    return this.inputLeases.isTargetInputBlocked(target)
  }

  isInputBlocked(id: EnvironmentId): boolean {
    return this.inputLeases.isInputBlocked(id)
  }

  activeTargetInputCount(target: InputLeaseTarget): number {
    return this.inputLeases.activeTargetInputCount(target)
  }

  activeInputCount(id: EnvironmentId): number {
    return this.inputLeases.activeInputCount(id)
  }

  activeTargetExclusiveInput(target: InputLeaseTarget): ComputerInputLeaseSnapshot | undefined {
    return this.inputLeases.activeTargetExclusiveInput(target)
  }

  waitForTargetInputAvailable(target: InputLeaseTarget, signal?: AbortSignal): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED'))
    }
    return this.inputLeases.waitForTargetInputAvailable(target, signal)
  }

  registerSupervisedBrowser(browser: EnvironmentSupervisedBrowser): () => void {
    this.assertOpen()
    return this.supervisedBrowsers.register(browser)
  }

  getSupervisedBrowser(id: EnvironmentId, owner?: EnvironmentOwner): EnvironmentSupervisedBrowser | undefined {
    return this.supervisedBrowsers.get(id, owner)
  }

  listSupervisedBrowsers(id: EnvironmentId): readonly EnvironmentSupervisedBrowser[] {
    return this.supervisedBrowsers.list(id)
  }

  async stats(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentStats> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    const current = this.requireRecord(id)
    if (current.providerInstanceId === undefined || current.state === 'destroyed') {
      throw new EnvironmentError(
        `Environment '${id}' is in state '${current.state}' and has no live provider instance.`,
        'ENVIRONMENT_INVALID_STATE',
        { environmentId: id, state: current.state },
      )
    }
    const provider = this.requireProvider(current.provider)
    return await provider.stats(current.providerInstanceId, signal)
  }

  peekRuntimeAvailability(): RuntimeAvailabilityReport | undefined {
    return this.runtimeProbeCache?.report
  }

  async cachedRuntimeAvailability(
    signal?: AbortSignal,
    options: { readonly maxAgeMs?: number | undefined } = {},
  ): Promise<RuntimeAvailabilityReport> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    const maxAgeMs = options.maxAgeMs ?? DEFAULT_RUNTIME_PROBE_TTL_MS
    const cached = this.runtimeProbeCache
    const now = this.clock.now().getTime()
    if (cached !== undefined) {
      if (now - cached.cachedAt >= maxAgeMs && this.runtimeProbeInFlight === undefined) {
        void this.refreshRuntimeProbe().catch(() => undefined)
      }
      return cached.report
    }
    return await waitUnlessAborted(this.refreshRuntimeProbe(), signal)
  }

  async probeRuntimeAvailability(signal?: AbortSignal): Promise<RuntimeAvailabilityReport> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    const epoch = ++this.runtimeProbeEpoch
    const report = await probeDynamicRuntimeAvailability({
      isolatedProviders: this.config.providers,
      providers: this.providers,
      defaultImage: this.config.defaultImage ?? this.resolveDefaultImage('gui'),
      now: this.clock.now().getTime(),
      hostDeps: this.runtimeProbeDeps,
    }, signal)
    if (!this.disposed && epoch === this.runtimeProbeEpoch) {
      this.runtimeProbeCache = { report, cachedAt: this.clock.now().getTime() }
    }
    return report
  }

  private observeRuntime(kind: EnvironmentProviderKind, available: boolean, prepared = false): void {
    if (this.disposed || (kind !== 'docker' && kind !== 'apple-container')) return
    const previous = this.runtimeProbeCache?.report.providers.find(candidate => candidate.kind === kind)
    if (!prepared && (previous === undefined || previous.available === available)) return
    this.invalidateRuntimeProbeCache()
    // Probe the complete report once in parallel with provisioning. Cold readers join the same request.
    void this.refreshRuntimeProbe().catch(() => undefined)
  }

  private invalidateRuntimeProbeCache(): void {
    this.runtimeProbeEpoch++
    this.runtimeProbeInFlight = undefined
    this.runtimeProbeCache = undefined
  }

  private refreshRuntimeProbe(): Promise<RuntimeAvailabilityReport> {
    if (this.runtimeProbeInFlight !== undefined) return this.runtimeProbeInFlight
    const epoch = ++this.runtimeProbeEpoch
    const task = probeDynamicRuntimeAvailability({
      isolatedProviders: this.config.providers,
      providers: this.providers,
      defaultImage: this.config.defaultImage ?? this.resolveDefaultImage('gui'),
      now: this.clock.now().getTime(),
      hostDeps: this.runtimeProbeDeps,
    }).then((report) => {
      if (!this.disposed && epoch === this.runtimeProbeEpoch) {
        this.runtimeProbeCache = { report, cachedAt: this.clock.now().getTime() }
      }
      return report
    }).finally(() => {
      if (this.runtimeProbeInFlight === task) this.runtimeProbeInFlight = undefined
    })
    this.runtimeProbeInFlight = task
    return task
  }

  async createEnv(options: SandboxCreateEnvOptions): Promise<SandboxCreateEnvResult> {
    this.assertOpen()
    if (options.signal?.aborted) throw abortErrorOf(options.signal)
    const actor = options.actor ?? SANDBOX_MANAGER_ACTOR
    const desktopProfile = options.desktopProfile ?? options.request?.desktopProfile ?? 'gui'
    if (options.request?.provider === 'ssh' || options.request?.image?.startsWith('ssh/')) {
      const spec = await this.resolve(options.request, options.signal)
      const record = await this.provision(spec, options.owner, actor, options.signal)
      return {
        record: options.autoStart === true ? await this.startEnv(record.id, options.signal) : record,
        runtimeStatus: 'ready',
      }
    }
    let availability = await this.probeRuntimeAvailability(options.signal)
    if (!availability.isolatedAvailable && options.request?.provider === 'docker') {
      const provider = this.providers.get('docker')
      if (provider?.prepareRuntime !== undefined && (await provider.prepareRuntime(options.signal)).available) {
        availability = await this.probeRuntimeAvailability(options.signal)
      }
    }
    const explicitHost = options.request?.provider === 'host'

    let degradedReason: SandboxCreateEnvResult['degradedReason']
    let targetRequest: EnvironmentRequest
    if (explicitHost) {
      targetRequest = { ...options.request, provider: 'host', providers: undefined }
    } else if (availability.isolatedAvailable && (options.request?.image !== undefined || availability.defaultImage !== undefined)) {
      const existingVolumes = options.request?.volumes ?? []
      const addedVolumes: EnvironmentVolumeSpec[] = []
      if (options.persistentVolumes !== false) {
        if (!existingVolumes.some(volume => volume.mountPath === '/workspace')) {
          addedVolumes.push({ name: 'workspace', mountPath: '/workspace', readOnly: false })
        }
        if (desktopProfile === 'gui' && !existingVolumes.some(volume => volume.mountPath === '/workspace/.chromium-profile')) {
          addedVolumes.push({ name: 'chromium-profile', mountPath: '/workspace/.chromium-profile', readOnly: false })
        }
      }
      const volumes = addedVolumes.length > 0 ? [...addedVolumes, ...existingVolumes] : existingVolumes
      targetRequest = {
        ...options.request,
        profile: options.request?.profile ?? 'isolated',
        desktopProfile,
        volumes,
      }
    } else if (options.autoFallbackToHost === true && availability.hostAvailable) {
      degradedReason = availability.runtimeStatus === 'image-missing' ? 'image-missing' : 'container-runtime-unavailable'
      targetRequest = { ...options.request, provider: 'host', providers: undefined, volumes: [] }
    } else if (availability.runtimeStatus === 'image-missing') {
      throw new EnvironmentError(
        availability.diagnostic,
        'IMAGE_NOT_PINNED',
        { provider: availability.preferredIsolatedProvider },
      )
    } else {
      throw new EnvironmentError(
        availability.diagnostic,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        {
          probeResults: availability.providers.map(candidate => ({
            kind: candidate.kind,
            available: candidate.available,
            ...(candidate.isolation === undefined ? {} : { isolation: candidate.isolation }),
            ...(candidate.runtime === undefined ? {} : { runtime: candidate.runtime }),
            ...(candidate.reason === undefined ? {} : { reason: candidate.reason }),
          })),
        },
      )
    }

    const spec = await this.resolve(targetRequest, options.signal)
    let record = await this.provision(spec, options.owner, actor, options.signal)
    if (options.autoStart === true) {
      record = await this.startEnv(record.id, options.signal)
    }
    return {
      record,
      runtimeStatus: degradedReason !== undefined ? 'degraded-host' : availability.runtimeStatus,
      ...(degradedReason === undefined ? {} : { degradedReason }),
    }
  }

  startEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord> {
    return this.trackOp(this.runStartEnv(id, signal))
  }

  private async runStartEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    const initial = this.requireRecord(id)
    if (initial.state === 'running') return initial
    this.assertLeaseableState(initial)
    this.clearIdleTimer(id)
    for (;;) {
      const record = this.requireRecord(id)
      if (record.state === 'running') return record
      this.assertLeaseableState(record)
      const reservedMiB = record.resources.memoryMiB
      await this.capacity.reserve(id, reservedMiB, 'work', signal)
      const started = await this.gate.run(id, async () => {
        const current = this.requireRecord(id)
        if (current.state === 'running') return current
        const ok = await this.startFromReservation(current, reservedMiB, signal)
        if (!ok) return undefined
        this.armIdleIfUnleased(id)
        return this.requireRecord(id)
      })
      if (started !== undefined) return started
    }
  }

  stopEnv(id: EnvironmentId, options?: EnvironmentSuspendOptions): Promise<EnvironmentRecord> {
    return this.suspend(id, options)
  }

  destroyEnv(id: EnvironmentId, options?: SandboxDestroyEnvOptions): Promise<EnvironmentRecord> {
    return this.destroy(
      id,
      options?.actor ?? SANDBOX_MANAGER_ACTOR,
      { keepVolumes: options?.keepVolumes ?? false },
      options?.signal,
    )
  }

  executeAction(
    id: EnvironmentId,
    action: SandboxActionRequest,
    signal?: AbortSignal,
  ): Promise<SandboxActionResult> {
    return this.trackOp(this.runExecuteAction(id, action, signal))
  }

  private async runExecuteAction(
    id: EnvironmentId,
    action: SandboxActionRequest,
    signal?: AbortSignal,
  ): Promise<SandboxActionResult> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    if (action.kind === 'ensure-gui') {
      const gui = await this.ensureGui(id, signal)
      return { environmentId: id, ok: true, gui }
    }
    if (action.kind === 'stop-gui') {
      await this.stopGui(id)
      return { environmentId: id, ok: true, gui: this.guiStatus(id) }
    }
    const command = action.kind === 'shell' ? ['sh', '-c', action.script] : action.command
    if (command.length === 0 || command[0] === '') {
      throw new EnvironmentError('Sandbox exec action requires a non-empty command.', 'ENVIRONMENT_INPUT_INVALID', {
        environmentId: id,
      })
    }
    const initial = this.requireRecord(id)
    const initialProvider = this.requireProvider(initial.provider)
    if (initialProvider.exec !== undefined) {
      const running = initial.state === 'running' ? initial : await this.runStartEnv(id, signal)
      const instanceId = this.requireInstanceId(running)
      this.clearIdleTimer(id)
      try {
        const result = await initialProvider.exec(instanceId, command, { cwd: action.cwd, env: action.env, signal })
        return {
          environmentId: id,
          ok: result.exitCode === 0,
          exitCode: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
        }
      } finally {
        this.armIdleIfUnleased(id)
      }
    }
    const lease = await this.lease(id, { id: `action:${randomUUID()}`, kind: 'system', priority: 'work' }, signal)
    try {
      if (lease.connection.kind === 'remote-helper') {
        const result = await this.execOverRemoteHelper(lease.connection.connection, command, action.cwd, action.env, signal)
        return {
          environmentId: id,
          ok: result.exitCode === 0,
          exitCode: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
        }
      }
      const subprocess = lease.connection.providers.subprocess
      if (subprocess === undefined) {
        const current = this.requireRecord(id)
        throw new EnvironmentError(
          `Environment '${id}' (${current.provider}) has no subprocess runtime available to execute actions.`,
          'ENVIRONMENT_UNSUPPORTED_OPERATION',
          { environmentId: id, provider: current.provider },
        )
      }
      const handle = subprocess.spawn({
        argv: command,
        cwd: action.cwd ?? process.cwd(),
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: MAX_ACTION_OUTPUT_BYTES },
          stderr: { maxBytes: MAX_ACTION_OUTPUT_BYTES },
        },
        graceMs: 5_000,
        signal,
        ...(action.env === undefined ? {} : { env: { ...action.env } }),
      })
      const outcome = await handle.done
      const exitCode = outcome.exitCode ?? 1
      return {
        environmentId: id,
        ok: exitCode === 0,
        exitCode,
        stdout: handle.collected.stdout?.readFrom(0).text ?? '',
        stderr: handle.collected.stderr?.readFrom(0).text ?? '',
      }
    } finally {
      await lease.release()
    }
  }

  private async execOverRemoteHelper(
    connection: Extract<RemoteHelperConnection, { kind: 'remote-helper' }>['connection'],
    argv: readonly string[],
    cwd: string | undefined,
    env: Readonly<Record<string, string>> | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
    const { workspace } = await connection.ready
    const prepared = await connection.request('process.prepare', {
      argv,
      cwd: cwd ?? workspace,
      ...(env === undefined ? {} : { env }),
      graceMs: 5_000,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    }, preparedSchema, signal)
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    const collect = async (endpoint: NonNullable<typeof prepared.streams.stdout> | undefined, target: Buffer[]): Promise<void> => {
      if (endpoint === undefined) return
      const socket = await connection.connectStream(endpoint, signal)
      await new Promise<void>((resolve) => {
        socket.on('data', (chunk: Buffer) => target.push(chunk))
        socket.once('end', resolve)
        socket.once('close', resolve)
        socket.once('error', () => { resolve() })
      })
    }
    const stdoutDone = collect(prepared.streams.stdout, stdoutChunks)
    const stderrDone = collect(prepared.streams.stderr, stderrChunks)
    await connection.request('process.start', { id: prepared.id }, HELPER_STARTED_SCHEMA, signal)
    const done = await connection.request('process.done', { id: prepared.id }, doneSchema, signal, true)
    await Promise.all([stdoutDone, stderrDone])
    return {
      exitCode: done.outcome.exitCode ?? 1,
      stdout: Buffer.concat(stdoutChunks).toString('utf8'),
      stderr: Buffer.concat(stderrChunks).toString('utf8'),
    }
  }

  async getStreamUrl(
    id: EnvironmentId,
    surface: SandboxStreamSurface = 'desktop',
    signal?: AbortSignal,
  ): Promise<SandboxStreamEndpoint> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    const record = this.requireRecord(id)
    if (record.state === 'destroyed') {
      throw new EnvironmentError(`Environment '${id}' is destroyed and exposes no live stream.`, 'ENVIRONMENT_INVALID_STATE', {
        environmentId: id,
        state: record.state,
      })
    }
    const provider = this.providers.get(record.provider)
    if (provider?.streamUrl !== undefined && record.providerInstanceId !== undefined) {
      const custom = await provider.streamUrl(record.providerInstanceId, surface, signal)
      if (custom !== undefined) return custom
    }
    const inputBlocked = this.isInputBlocked(id)
    const gui = this.guiStatus(id)
    if (surface === 'browser' || surface === 'cdp') {
      const supervised = this.getSupervisedBrowser(id)
      if (supervised !== undefined && supervised.alive) {
        return {
          environmentId: id,
          surface,
          url: `ws://127.0.0.1:${supervised.cdpPort}${supervised.wsPath}`,
          protocol: 'cdp',
          port: supervised.cdpPort,
          ready: true,
          inputBlocked,
        }
      }
      return {
        environmentId: id,
        surface,
        url: `http://127.0.0.1:${DEFAULT_CDP_PORT}/json/version`,
        protocol: 'cdp',
        port: DEFAULT_CDP_PORT,
        ready: gui.running && gui.services.includes('browser'),
        inputBlocked,
      }
    }
    if (surface === 'vnc') {
      return {
        environmentId: id,
        surface,
        url: `vnc://127.0.0.1:${DEFAULT_VNC_PORT}`,
        protocol: 'rfb',
        port: DEFAULT_VNC_PORT,
        ready: gui.running && gui.services.includes('vnc'),
        inputBlocked,
      }
    }
    return {
      environmentId: id,
      surface: 'desktop',
      url: `ws://127.0.0.1:${DEFAULT_NOVNC_PORT}/websockify`,
      protocol: 'novnc',
      port: DEFAULT_NOVNC_PORT,
      ready: gui.running && (gui.services.includes('novnc') || gui.services.includes('vnc')),
      inputBlocked,
    }
  }

  snapshotEnv(id: EnvironmentId, options: SandboxSnapshotOptions): Promise<EnvironmentSnapshotRecord> {
    return this.snapshot(id, options.label, options.actor ?? SANDBOX_MANAGER_ACTOR, options.signal)
  }

  restoreEnv(
    id: EnvironmentId,
    snapshotId: EnvironmentSnapshotId,
    options?: SandboxRestoreOptions,
  ): Promise<EnvironmentRecord> {
    const actor = options?.actor ?? SANDBOX_MANAGER_ACTOR
    if (options?.approved !== true) {
      return this.restore(id, snapshotId, actor, options?.signal)
    }
    return this.trackOp(this.runApprovedRestore(id, snapshotId, actor, options.signal))
  }

  private async runApprovedRestore(
    id: EnvironmentId,
    snapshotId: EnvironmentSnapshotId,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    const snapshotRecord = this.admitRestore(id, snapshotId, actor, signal)
    const restored = await this.gate.run(id, () => this.restoreLocked(id, snapshotId, signal))
    this.emitLifecycle(id, { kind: 'restored', snapshotId, label: snapshotRecord.label })
    return restored
  }

  async getEnvStats(id: EnvironmentId, signal?: AbortSignal): Promise<SandboxEnvStats> {
    const raw = await this.stats(id, signal)
    const record = this.requireRecord(id)
    return {
      environmentId: id,
      running: raw.running,
      cpuPercent: raw.cpuPercent ?? 0,
      cpuSeconds: raw.cpuSeconds,
      memoryUsedMiB: raw.memoryMiB,
      memoryLimitMiB: raw.memoryLimitMiB ?? record.resources.memoryMiB,
      pids: raw.pids ?? 0,
      ...(raw.diskMiB === undefined ? {} : { diskUsageMiB: raw.diskMiB }),
      ...(raw.gpuSeconds === undefined ? {} : { gpuSeconds: raw.gpuSeconds }),
    }
  }

  /**
   * Release all active leases, cancel pending timers and capacity waiters, and await in-flight
   * operations to quiescence before returning. Idempotent.
   * @returns resolution once all leases are released and background writes have settled.
   */
  dispose(): Promise<void> {
    this.disposal ??= this.disposeOnce()
    return this.disposal
  }

  private async disposeOnce(): Promise<void> {
    this.disposed = true
    this.inputLeases.dispose()
    this.supervisedBrowsers.dispose()
    this.sweeper.dispose()
    this.meter?.dispose()
    await this.gui.dispose()
    for (const handle of this.idleTimers.values()) this.clock.clearTimeout(handle)
    this.idleTimers.clear()
    this.capacity.dispose(new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED'))

    const leases = [...this.leaseIndex.values()]
    await Promise.allSettled(leases.map(live => this.terminateLease(live, 'expired')))
    while (this.pendingOps.size > 0) {
      await Promise.allSettled([...this.pendingOps])
    }
  }

  private async expireEnvironmentLeases(id: EnvironmentId): Promise<void> {
    const leases = [...(this.activeLeases.get(id) ?? [])]
    if (leases.length === 0) return
    await Promise.allSettled(leases.map(live => this.terminateLease(live, 'expired')))
  }

  /**
   * Replace one record in a transaction that reads the latest row.
   * @param expectedRevision - revision the caller read, or `undefined` for callers whose gate
   *   already serializes every state change; lease bookkeeping may bump `revision` concurrently.
   */
  private casRecord(
    id: EnvironmentId,
    expectedRevision: number | undefined,
    mutate: (current: EnvironmentRecord) => EnvironmentRecord,
    alsoWrite?: (tx: Parameters<Parameters<EnvironmentDomain['transaction']>[0]>[0]) => void,
  ): Promise<EnvironmentRecord> {
    return this.domain.transaction((tx) => {
      const table = tx.table('environments')
      const current = requireStored(table.get(id), id)
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw revisionConflict(id, expectedRevision, current.revision)
      }
      const next: EnvironmentRecord = {
        ...mutate(current),
        id: current.id,
        revision: current.revision + 1,
        createdAt: current.createdAt,
        createdBy: current.createdBy,
      }
      table.put(id, next)
      alsoWrite?.(tx)
      return next
    })
  }

  /** Destroy, without their volumes, the ephemeral environments a previous process left on `kind`. */
  private reapOrphans(kind: EnvironmentProviderKind): void {
    for (const id of [...this.orphanedEphemeral]) {
      if (this.domain.table('environments').get(id)?.provider !== kind) continue
      this.orphanedEphemeral.delete(id)
      void this.trackOp(this.runDestroy(id, EPHEMERAL_ACTOR, { keepVolumes: false }, 'expired').then(undefined, (error: unknown) => {
        this.ctx.logger.warn(`Destroy of ephemeral environment '${id}' left by a previous process failed; it is retried at the next start.`, error)
      }))
    }
  }

  private async markFailed(id: EnvironmentId, reason: string, expectedRevision?: number): Promise<void> {
    try {
      await this.casRecord(id, expectedRevision, current => ({
        ...current,
        state: 'failed',
        failureReason: reason.trim().length > 0 ? reason : 'provider operation failed',
      }))
    } catch (error: unknown) {
      this.ctx.logger.warn(`Failed to record 'failed' state on environment '${id}'.`, error)
    }
  }

  private requireRecord(id: EnvironmentId): EnvironmentRecord {
    const record = this.domain.table('environments').get(id)
    if (record === undefined) {
      throw new EnvironmentError(`Environment '${id}' was not found.`, 'ENVIRONMENT_NOT_FOUND', {
        environmentId: id,
      })
    }
    return record
  }

  private requireProvider(kind: EnvironmentProviderKind): EnvironmentProvider {
    const provider = this.providers.get(kind)
    if (provider === undefined) {
      throw new EnvironmentError(
        `Environment provider '${kind}' is not registered.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { provider: kind },
      )
    }
    return provider
  }

  private requireInstanceId(record: EnvironmentRecord): string {
    if (record.providerInstanceId === undefined) {
      throw new EnvironmentError(
        `Environment '${record.id}' has no provider instance id in state '${record.state}'.`,
        'ENVIRONMENT_INVALID_STATE',
        { environmentId: record.id, state: record.state },
      )
    }
    return record.providerInstanceId
  }

  private assertOpen(): void {
    if (this.disposed) {
      throw new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED')
    }
  }

  private async closeConnectionQuietly(connection: RemoteHelperConnection): Promise<void> {
    try {
      await connection.close()
    } catch (error: unknown) {
      this.ctx.logger.warn('Failed to close environment connection cleanly.', error)
    }
  }

  private trackOp<T>(operation: Promise<T>): Promise<T> {
    this.pendingOps.add(operation)
    void operation.finally(() => {
      this.pendingOps.delete(operation)
    }).catch(() => {})
    return operation
  }
}
