/**
 * Core implementation of `ctx.environments` (`EnvironmentService`): provider selection,
 * compare-and-swap durable records, reference-counted leases, idle suspend timers,
 * capacity scheduling, snapshots, and quiescent disposal.
 * @module @moonweaveai/dsh-experimental-environment/service
 */

import type { Context } from '@moonweaveai/cordis'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { MAX_CLOCK_DELAY_MS, type Clock, type TimerHandle } from '@moonweaveai/dsh-util-time'
import { assertNever, deepFreeze } from '@moonweaveai/dsh-util-values'
import { abortErrorOf, CapacityScheduler } from './capacity.ts'
import { EnvironmentError } from './errors.ts'
import type { EnvironmentDomain } from './schema.ts'
import {
  EnvironmentId,
  EnvironmentLeaseId,
  EnvironmentSnapshotId,
  HOST_IMAGE_REF,
  ImageRef,
  isDigestPinnedImageRef,
  type EgressPolicyRef,
  type EgressPosture,
  type EnvironmentActor,
  type EnvironmentDestroyOptions,
  type EnvironmentFilter,
  type EnvironmentLease,
  type EnvironmentLeaseHolder,
  type EnvironmentLeaseRecord,
  type EnvironmentOwner,
  type EnvironmentProvider,
  type EnvironmentProviderKind,
  type EnvironmentRecord,
  type EnvironmentRecordPatch,
  type EnvironmentRequest,
  type EnvironmentResources,
  type EnvironmentService,
  type EnvironmentSnapshotRecord,
  type EnvironmentSpec,
  type EnvironmentStats,
  type EnvironmentSuspendOptions,
  type EnvironmentVolumeSpec,
  type LeasePriority,
  type ProbeResult,
  type ProviderProbeOutcome,
  type RemoteHelperConnection,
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
}

interface LiveLease {
  readonly id: EnvironmentLeaseId
  readonly environmentId: EnvironmentId
  readonly connection: RemoteHelperConnection
  active: boolean
  ttlTimer: TimerHandle | undefined
  releasePromise: Promise<void> | undefined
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
    validateNonEmptyId(volume.name, 'volume name')
    if (!volume.mountPath.startsWith('/') || volume.mountPath.trim() !== volume.mountPath) {
      throw new EnvironmentError(
        `Volume '${volume.name}' mountPath must be an absolute path starting with '/'.`,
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
    })
  }
  return normalized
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
  private readonly capacity: CapacityScheduler
  private readonly activeLeases = new Map<EnvironmentId, Set<LiveLease>>()
  private readonly leaseIndex = new Map<EnvironmentLeaseId, LiveLease>()
  private readonly idleTimers = new Map<EnvironmentId, TimerHandle>()
  private readonly inFlightStarts = new Map<EnvironmentId, Promise<EnvironmentRecord>>()
  private readonly pendingConnects = new Map<EnvironmentId, number>()
  private readonly pendingOps = new Set<Promise<unknown>>()
  private disposed = false
  private disposal: Promise<void> | undefined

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
  ) {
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
   * Reconcile persisted records at startup: expire leases orphaned by a prior process,
   * seed host capacity for persisted `'running'` environments, and arm their idle timers.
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
    })
    for (const [, record] of this.domain.table('environments').entries()) {
      if (record.state === 'running') {
        this.capacity.seedRunning(record.id, record.resources.memoryMiB)
        this.armIdleTimer(record.id, record.idleSuspendMinutes)
      }
    }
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
    return () => {
      if (this.providers.get(provider.kind) === provider) {
        this.providers.delete(provider.kind)
      }
    }
  }

  listProviders(): readonly EnvironmentProviderKind[] {
    this.assertOpen()
    return [...this.providers.keys()]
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

    const candidates: readonly EnvironmentProviderKind[] = request.provider !== undefined
      ? [request.provider]
      : request.providers !== undefined
        ? [...request.providers]
        : request.profile === 'session'
          ? [...this.config.sessionProviders]
          : [...this.config.providers]

    for (const kind of candidates) validateNonEmptyId(kind, 'provider kind')

    const probeResults: ProviderProbeOutcome[] = []
    let selected: { provider: EnvironmentProvider; probe: ProbeResult } | undefined

    for (const kind of candidates) {
      if (signal?.aborted) throw abortErrorOf(signal)
      const provider = this.providers.get(kind)
      if (provider === undefined) {
        probeResults.push({ kind, available: false, reason: 'provider not registered' })
        continue
      }
      try {
        const result = await provider.probe(signal)
        if (result.available) {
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
        : probeResults.map(outcome => `${outcome.kind}: ${outcome.reason ?? 'unavailable'}`).join('; ')
      throw new EnvironmentError(
        `No configured environment provider is available (${detail}).`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { probeResults },
      )
    }

    const { provider, probe } = selected
    const image = request.image !== undefined
      ? parseImageRef(request.image, provider.kind)
      : provider.kind === 'host'
        ? HOST_IMAGE_REF
        : this.config.defaultImage !== undefined
          ? this.config.defaultImage
          : (() => {
            throw new EnvironmentError(
              `Environment provider '${provider.kind}' requires a digest-pinned image reference.`,
              'IMAGE_NOT_PINNED',
              { provider: provider.kind },
            )
          })()

    const volumes = validateVolumes(request.volumes ?? [])
    const defaultPosture: EgressPosture = provider.kind === 'host' ? 'disabled' : this.config.defaultEgressPosture
    const network = validateNetwork(request.network ?? { posture: defaultPosture })
    const resources = validateResources({
      cpus: request.resources?.cpus ?? this.config.defaultCpus,
      memoryMiB: request.resources?.memoryMiB ?? this.config.defaultMemoryMiB,
      gpus: request.resources?.gpus ?? this.config.defaultGpus,
    })
    const idleSuspendMinutes = validateMinutes(
      request.idleSuspendMinutes ?? this.config.idleSuspendMinutes,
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
      false,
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
    return this.trackOp(this.runProvision(spec, owner, actor, signal))
  }

  private async runProvision(
    spec: EnvironmentSpec,
    owner: EnvironmentOwner,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    validateOwner(owner)
    validateActor(actor)
    const normalizedSpec: EnvironmentSpec = {
      ...spec,
      image: parseImageRef(spec.image, spec.provider),
      volumes: validateVolumes(spec.volumes),
      network: validateNetwork(spec.network),
      resources: validateResources(spec.resources),
      idleSuspendMinutes: validateMinutes(spec.idleSuspendMinutes, 'idleSuspendMinutes', true),
      destroyAfterDays: validatePositiveDays(spec.destroyAfterDays, 'destroyAfterDays'),
      guiIdleStopMinutes: validateMinutes(spec.guiIdleStopMinutes, 'guiIdleStopMinutes', false),
    }
    const provider = this.requireProvider(normalizedSpec.provider)

    const id = EnvironmentId(`env_${randomUUID()}`)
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
        await this.markFailedIfRevision(id, 1, errorSummary(error))
      }
      throw error
    }
  }

  updateRecord(
    id: EnvironmentId,
    expectedRevision: number,
    patch: EnvironmentRecordPatch,
  ): Promise<EnvironmentRecord> {
    try {
      this.assertOpen()
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw new EnvironmentError('expectedRevision must be a positive integer.', 'ENVIRONMENT_INPUT_INVALID', {
          environmentId: id,
        })
      }
      const image = patch.image === undefined ? undefined : parseImageRef(patch.image)
      const volumes = patch.volumes === undefined ? undefined : validateVolumes(patch.volumes)
      const network = patch.network === undefined ? undefined : validateNetwork(patch.network)
      const resources = patch.resources === undefined ? undefined : validateResources(patch.resources)
      const idleSuspendMinutes = patch.idleSuspendMinutes === undefined
        ? undefined
        : validateMinutes(patch.idleSuspendMinutes, 'idleSuspendMinutes', true)
      const destroyAfterDays = patch.destroyAfterDays === undefined
        ? undefined
        : validatePositiveDays(patch.destroyAfterDays, 'destroyAfterDays')
      const guiIdleStopMinutes = patch.guiIdleStopMinutes === undefined
        ? undefined
        : validateMinutes(patch.guiIdleStopMinutes, 'guiIdleStopMinutes', false)

      return this.casRecord(id, expectedRevision, (current) => {
        if (current.state === 'destroyed') {
          throw new EnvironmentError(
            `Environment '${id}' is destroyed and cannot be updated.`,
            'ENVIRONMENT_INVALID_STATE',
            { environmentId: id, state: current.state },
          )
        }
        return {
          ...current,
          ...(image === undefined ? {} : { image }),
          ...(volumes === undefined ? {} : { volumes }),
          ...(network === undefined ? {} : { network }),
          ...(resources === undefined ? {} : { resources }),
          ...(idleSuspendMinutes === undefined ? {} : { idleSuspendMinutes }),
          ...(destroyAfterDays === undefined ? {} : { destroyAfterDays }),
          ...(guiIdleStopMinutes === undefined ? {} : { guiIdleStopMinutes }),
        }
      })
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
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
    const initial = this.requireRecord(id)
    this.assertLeaseableState(initial)
    this.clearIdleTimer(id)
    this.pendingConnects.set(id, (this.pendingConnects.get(id) ?? 0) + 1)

    try {
      const running = await this.ensureRunning(id, holder.priority, signal)
      const provider = this.requireProvider(running.provider)
      const instanceId = this.requireInstanceId(running)
      const connection = await provider.connect(instanceId, signal)

      if (this.disposed) {
        await this.closeConnectionQuietly(connection)
        throw new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED', { environmentId: id })
      }

      const leaseId = EnvironmentLeaseId(`lease_${randomUUID()}`)
      const acquiredAt = this.clock.now().getTime()
      const leaseRow: EnvironmentLeaseRecord = {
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

      let updatedRecord: EnvironmentRecord
      try {
        updatedRecord = await this.domain.transaction((tx) => {
          const environments = tx.table('environments')
          const latest = environments.get(id)
          if (latest === undefined) {
            throw new EnvironmentError(`Environment '${id}' was not found.`, 'ENVIRONMENT_NOT_FOUND', {
              environmentId: id,
            })
          }
          if (latest.state !== 'running') {
            throw new EnvironmentError(
              `Environment '${id}' is '${latest.state}' and cannot grant a lease.`,
              'ENVIRONMENT_INVALID_STATE',
              { environmentId: id, state: latest.state },
            )
          }
          const next: EnvironmentRecord = {
            ...latest,
            lastLeaseAt: acquiredAt,
            revision: latest.revision + 1,
          }
          environments.put(id, next)
          tx.table('environment_leases').put(leaseId, leaseRow)
          return next
        })
      } catch (error: unknown) {
        await this.closeConnectionQuietly(connection)
        throw error
      }

      const live: LiveLease = {
        id: leaseId,
        environmentId: id,
        connection,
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
        connection,
        get active(): boolean {
          return live.active
        },
        assertActive: () => {
          if (!live.active) {
            throw new EnvironmentError(
              `Lease '${leaseId}' on environment '${id}' is no longer active.`,
              'ENVIRONMENT_LEASE_EXPIRED',
              { environmentId: id, leaseId },
            )
          }
        },
        requireConnection: () => {
          if (!live.active) {
            throw new EnvironmentError(
              `Lease '${leaseId}' on environment '${id}' is no longer active.`,
              'ENVIRONMENT_LEASE_EXPIRED',
              { environmentId: id, leaseId },
            )
          }
          return live.connection
        },
        release: () => this.terminateLease(live, 'released'),
      }
    } finally {
      const remaining = (this.pendingConnects.get(id) ?? 1) - 1
      if (remaining <= 0) this.pendingConnects.delete(id)
      else this.pendingConnects.set(id, remaining)
      this.armIdleIfUnleased(id)
    }
  }

  private assertLeaseableState(record: EnvironmentRecord): void {
    switch (record.state) {
      case 'running':
      case 'stopped':
      case 'suspended':
        return
      case 'provisioning':
      case 'destroyed':
      case 'failed':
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

  private async ensureRunning(
    id: EnvironmentId,
    priority: LeasePriority,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    const existingStart = this.inFlightStarts.get(id)
    if (existingStart !== undefined) return this.awaitWithSignal(existingStart, signal)

    const current = this.requireRecord(id)
    if (current.state === 'running') return current
    this.assertLeaseableState(current)

    await this.capacity.reserve(id, current.resources.memoryMiB, priority, signal)

    if (this.disposed) {
      this.capacity.release(id)
      throw new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED', { environmentId: id })
    }

    const joinedStart = this.inFlightStarts.get(id)
    if (joinedStart !== undefined) return this.awaitWithSignal(joinedStart, signal)

    const refreshed = this.requireRecord(id)
    if (refreshed.state === 'running') return refreshed
    if (refreshed.state !== 'stopped' && refreshed.state !== 'suspended') {
      this.capacity.release(id)
      throw new EnvironmentError(
        `Environment '${id}' transitioned to '${refreshed.state}' before start.`,
        'ENVIRONMENT_INVALID_STATE',
        { environmentId: id, state: refreshed.state },
      )
    }

    const provider = this.requireProvider(refreshed.provider)
    const instanceId = this.requireInstanceId(refreshed)
    const startRevision = refreshed.revision

    const startOp = (async (): Promise<EnvironmentRecord> => {
      try {
        await provider.start(instanceId)
        return await this.casRecord(id, startRevision, latest => ({
          ...latest,
          state: 'running',
        }))
      } catch (error: unknown) {
        this.capacity.release(id)
        if (!this.disposed) {
          await this.markFailedIfRevision(id, startRevision, errorSummary(error))
        }
        throw error
      } finally {
        this.inFlightStarts.delete(id)
        this.armIdleIfUnleased(id)
      }
    })()

    this.inFlightStarts.set(id, startOp)
    return this.awaitWithSignal(startOp, signal)
  }

  private awaitWithSignal<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal === undefined) return operation
    if (signal.aborted) return Promise.reject(abortErrorOf(signal))
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        reject(abortErrorOf(signal))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      operation.then(
        (value) => {
          signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort)
          reject(error instanceof Error ? error : new Error(String(error)))
        },
      )
    })
  }

  private terminateLease(live: LiveLease, terminalState: 'released' | 'expired'): Promise<void> {
    if (live.releasePromise !== undefined) return live.releasePromise
    live.active = false
    if (live.ttlTimer !== undefined) {
      this.clock.clearTimeout(live.ttlTimer)
      live.ttlTimer = undefined
    }
    this.leaseIndex.delete(live.id)
    const set = this.activeLeases.get(live.environmentId)
    if (set !== undefined) {
      set.delete(live)
      if (set.size === 0) this.activeLeases.delete(live.environmentId)
    }

    const operation = (async (): Promise<void> => {
      await this.closeConnectionQuietly(live.connection)
      const releasedAt = this.clock.now().getTime()
      try {
        await this.domain.transaction((tx) => {
          const leases = tx.table('environment_leases')
          const storedLease = leases.get(live.id)
          if (storedLease !== undefined && storedLease.state === 'active') {
            leases.put(live.id, {
              ...storedLease,
              state: terminalState,
              releasedAt,
            })
          }
          const environments = tx.table('environments')
          const env = environments.get(live.environmentId)
          if (env !== undefined && env.state !== 'destroyed') {
            environments.put(live.environmentId, {
              ...env,
              lastLeaseAt: releasedAt,
              revision: env.revision + 1,
            })
          }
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
    if (this.disposed || this.activeLeaseCount(id) > 0) return
    const current = this.domain.table('environments').get(id)
    if (current === undefined || current.state !== 'running') return
    try {
      await this.runSuspend(id)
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
    const current = this.requireRecord(id)
    switch (current.state) {
      case 'suspended':
      case 'stopped':
        return current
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

    if (this.activeLeaseCount(id) > 0) {
      if (options?.force !== true) {
        throw new EnvironmentError(
          `Environment '${id}' has ${this.activeLeaseCount(id)} active lease(s); release leases or pass { force: true } to suspend.`,
          'ENVIRONMENT_INVALID_STATE',
          { environmentId: id, state: 'running' },
        )
      }
      await this.expireEnvironmentLeases(id)
    }

    this.clearIdleTimer(id)
    const provider = this.requireProvider(current.provider)
    const instanceId = this.requireInstanceId(current)
    const latestBeforeCall = this.requireRecord(id)
    if (latestBeforeCall.state !== 'running') return latestBeforeCall

    if (provider.pause !== undefined) {
      await provider.pause(instanceId, options?.signal)
    } else {
      await provider.stop(instanceId, options?.signal)
    }

    const updated = await this.casRecord(id, latestBeforeCall.revision, latest => ({
      ...latest,
      state: 'suspended',
    }))
    this.capacity.release(id)
    return updated
  }

  destroy(
    id: EnvironmentId,
    actor: EnvironmentActor,
    options: EnvironmentDestroyOptions,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    return this.trackOp(this.runDestroy(id, actor, options, signal))
  }

  private async runDestroy(
    id: EnvironmentId,
    actor: EnvironmentActor,
    options: EnvironmentDestroyOptions,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    this.assertOpen()
    validateActor(actor)
    if (signal?.aborted) throw abortErrorOf(signal)
    const current = this.requireRecord(id)
    if (current.state === 'destroyed') return current

    this.clearIdleTimer(id)
    this.capacity.cancelEnvironment(
      id,
      new EnvironmentError(`Environment '${id}' is being destroyed.`, 'ENVIRONMENT_INVALID_STATE', {
        environmentId: id,
        state: 'destroyed',
      }),
    )
    await this.expireEnvironmentLeases(id)

    if (current.providerInstanceId !== undefined) {
      const provider = this.requireProvider(current.provider)
      if (current.state === 'running') {
        await provider.stop(current.providerInstanceId, signal)
      }
      await provider.remove(current.providerInstanceId, options.keepVolumes, signal)
    }

    const refreshed = this.requireRecord(id)
    const destroyedAt = this.clock.now().getTime()
    const updated = await this.casRecord(id, refreshed.revision, latest => ({
      ...latest,
      state: 'destroyed',
      destroyedAt,
      destroyedBy: actor,
    }))
    this.capacity.release(id)
    return updated
  }

  snapshot(
    id: EnvironmentId,
    label: string,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentSnapshotRecord> {
    return this.trackOp(this.runSnapshot(id, label, actor, signal))
  }

  private async runSnapshot(
    id: EnvironmentId,
    label: string,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentSnapshotRecord> {
    this.assertOpen()
    validateNonEmptyId(label, 'snapshot label')
    validateActor(actor)
    if (signal?.aborted) throw abortErrorOf(signal)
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

  private async runRestore(
    id: EnvironmentId,
    snapshotId: EnvironmentSnapshotId,
    actor: EnvironmentActor,
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    this.assertOpen()
    validateActor(actor)
    if (signal?.aborted) throw abortErrorOf(signal)
    const current = this.requireRecord(id)
    this.assertSnapshottableState(current, 'restore')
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
    const instanceId = this.requireInstanceId(current)
    await provider.restore(instanceId, snapshotRecord.providerSnapshotRef, signal)
    return this.casRecord(id, current.revision, latest => ({ ...latest }))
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

  stats(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentStats> {
    try {
      this.assertOpen()
      if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
      const current = this.requireRecord(id)
      if (current.providerInstanceId === undefined || current.state === 'destroyed') {
        throw new EnvironmentError(
          `Environment '${id}' is in state '${current.state}' and has no live provider instance.`,
          'ENVIRONMENT_INVALID_STATE',
          { environmentId: id, state: current.state },
        )
      }
      const provider = this.requireProvider(current.provider)
      return provider.stats(current.providerInstanceId, signal)
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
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

  private casRecord(
    id: EnvironmentId,
    expectedRevision: number,
    mutate: (current: EnvironmentRecord) => EnvironmentRecord,
  ): Promise<EnvironmentRecord> {
    return this.domain.transaction((tx) => {
      const table = tx.table('environments')
      const current = table.get(id)
      if (current === undefined) {
        throw new EnvironmentError(`Environment '${id}' was not found.`, 'ENVIRONMENT_NOT_FOUND', {
          environmentId: id,
        })
      }
      if (current.revision !== expectedRevision) {
        throw new EnvironmentError(
          `Environment '${id}' compare-and-swap conflict: expected revision ${expectedRevision}, found ${current.revision}.`,
          'ENVIRONMENT_CONFLICT',
          { environmentId: id, expectedRevision, actualRevision: current.revision },
        )
      }
      const next: EnvironmentRecord = {
        ...mutate(current),
        id: current.id,
        revision: current.revision + 1,
        createdAt: current.createdAt,
        createdBy: current.createdBy,
      }
      table.put(id, next)
      return next
    })
  }

  private async markFailedIfRevision(id: EnvironmentId, expectedRevision: number, reason: string): Promise<void> {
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
