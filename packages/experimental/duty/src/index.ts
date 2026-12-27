/**
 * Duty admission pipeline, trigger source registry, and admission ledger
 * for resident agents, provided as `ctx.duties`.
 * @module @moonweaveai/orsus-experimental-duty
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type {} from '@moonweaveai/orsus-storage-domain'
import type SpaceRegistry from '@moonweaveai/orsus-space'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { readDutyTriggerIdentity } from './execution.ts'
import { ScheduleDispatchService, ScheduleDispatchOwnerId, ScheduleId } from '@moonweaveai/orsus-schedule'
import { openDutyDomain } from './schema.ts'
import { DutyServiceImpl } from './service.ts'
import { DutyTriage } from './triage.ts'
import { flushScheduledTrigger } from './schedule-persistence.ts'
import type { DutyService, TriggerLimitBinding, TriggerPrincipalId } from './types.ts'
import { registerDutySchedules, type DutyScheduleEntry } from './sources/schedule.ts'
import { createDutySpaceEventSource, type SpaceChangeReason, type SpaceEventHost } from './sources/space-event.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './quiet-hours.ts'
export * from './routing.ts'
export * from './rule-filter.ts'
export * from './admission.ts'
export * from './usage.ts'
export * from './execution.ts'
export * from './trust.ts'
export * from './cloud-event.ts'
export * from './service.ts'
export * from './triage.ts'
export * from './sources/heartbeat.ts'
export * from './sources/schedule.ts'
export * from './sources/space-event.ts'
export * from './sources/webhook.ts'
export * from './sources/feed.ts'
export * from './sources/feed-cluster.ts'
export * from './sources/page-watch.ts'
export * from './interruption-types.ts'
export * from './interruption-errors.ts'
export * from './interruption-score.ts'
export * from './interruption-schema.ts'
export * from './interruption-gate.ts'
export * from './interruption-brief.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Duty admission service and trigger source registry. */
    duties: DutyService
  }
}

/** Cordis plugin name. */
export const name = 'duty'

/** Cordis injected services. */
export const inject = ['storageDomain', 'residents', 'residentTriage', 'sessions', 'sessionPersistence']

/** Configuration schema for the duty admission plugin. */
export interface Config {
  /** Minutes between automatic resident heartbeat triggers. */
  heartbeatMinutes: number
  /** Jitter in minutes applied to heartbeat trigger intervals. */
  heartbeatJitterMinutes: number
  /** Low-cost model route for stage 4 triage; empty resolves dynamically via configured models. */
  triageModel: string
  /** Maximum candidates in one triage turn. */
  triageBatchSize: number
  /** Maximum queued and active triage candidates across residents. */
  triagePendingLimit: number
  /** Maximum activations permitted globally per day across all duties and direct messages. */
  globalDailyActivationCap: number
  /** Maximum direct messages one resident takes per UTC day. */
  directMessagesPerDay: number
  /** Maximum automation runs one resident takes per UTC day through the built-in automation route. */
  automationRunsPerDay: number
  /** Days after creation during which a new resident only posts digests. */
  digestOnlyDays: number
  /** Maximum concurrent open work threads per resident. */
  maxConcurrentThreads: number
  /** Retention days for duty admission ledger records. */
  ledgerRetentionDays: number
  /** Maximum relevant memory items to recall and inject on cold activation. */
  memoryRecallLimit: number
  /**
   * Time memory recall may delay a turn. After it the recall is aborted, and the turn starts without recalled
   * memory and says so.
   */
  memoryRecallBudgetMs: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  heartbeatMinutes: z.number().step(1).min(1).default(30),
  heartbeatJitterMinutes: z.number().step(1).min(0).default(5),
  triageModel: z.string().pattern(/^(?:|[^/\s]+(?:\/[^/\s]+)*)$/).default(''),
  triageBatchSize: z.number().step(1).min(1).default(5),
  triagePendingLimit: z.number().step(1).min(1).default(100),
  globalDailyActivationCap: z.number().step(1).min(1).default(2000),
  directMessagesPerDay: z.number().step(1).min(1).default(200),
  automationRunsPerDay: z.number().step(1).min(1).default(1440),
  digestOnlyDays: z.number().step(1).min(0).default(14),
  maxConcurrentThreads: z.number().step(1).min(1).default(2),
  ledgerRetentionDays: z.number().step(1).min(1).default(90),
  memoryRecallLimit: z.number().step(1).min(1).default(10),
  memoryRecallBudgetMs: z.number().step(1).min(100).default(15_000),
})

/** Same-process dependencies for creating a duty plugin with custom options. */
export interface DutyPluginOptions {
  /** Clock source for time and timers. */
  readonly clock: Clock
  /**
   * Installs trigger ceilings. Omit it to use `ctx.autonomy`. A missing autonomy service refuses events that carry limits.
   * @param session - the thread Session.
   * @param limits - ceilings from the trigger and the duty.
   * @returns whether the ceiling is installed.
   */
  readonly triggerLimits?: (session: Agent['session'], limits: TriggerLimitBinding) => boolean
  /**
   * Verifies whether a trigger principal holds active owner standing for the target resident's Space.
   * Omit it to verify against mounted Host services (`ctx.spaceRegistry`, `ctx.resolveLocalSpaceOwner`, and `ctx.org`),
   * failing closed when none confirms ownership.
   * @param principal - branded principal id from a `chat` or `owner` trigger event.
   * @param spaceId - Space id of the routed resident's persona page.
   * @returns true only when the principal is a verified active owner.
   */
  readonly isOwnerPrincipal?: (principal: TriggerPrincipalId, spaceId: string) => boolean
}

/** Cordis plugin structure for duty. */
export interface DutyPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build a duty plugin over an explicit clock; the module itself is the plugin over `systemClock`.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createDutyPlugin(options: DutyPluginOptions): DutyPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Start the duty plugin with default systemClock.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

function bindTriggerLimits(ctx: Context, session: Agent['session'], limits: TriggerLimitBinding): boolean {
  // ctx.autonomy is optional. Without it, or without the method, the ceiling cannot be installed.
  const autonomy = ctx.get('autonomy')
  return autonomy?.applyTriggerLimits?.(session, limits) ?? false
}

interface OrgOwnerLookupContext {
  get(key: 'organizationPagesSpace'): string | undefined
  get(key: 'resolveLocalSpaceOwner'): ((spaceId?: string) => { readonly spaceId: string; readonly principalId: string } | undefined) | undefined
  get(key: 'org'): { isOwner(principal: string): boolean } | undefined
}

function isActiveHumanSpaceOwner(registry: SpaceRegistry, spaceId: string, principal: string): boolean {
  const space = registry.getSpace(spaceId)
  if (space === undefined || space.deleted || space.archived || space.lifecycle !== 'active') return false
  const record = registry.getPrincipal(principal)
  if (record?.kind !== 'local-user' && record?.kind !== 'account') return false
  return registry.listMembers(spaceId).some(
    member => member.status === 'active' && member.role === 'owner' && member.principalId === principal,
  )
}

/** Verify active owner standing from mounted Host services, failing closed when none confirms it. */
function verifyHostOwnerPrincipal(ctx: Context, principal: TriggerPrincipalId, spaceId: string): boolean {
  const host: OrgOwnerLookupContext = ctx
  const registry = ctx.get('spaceRegistry')
  const rawOrgSpace = host.get('organizationPagesSpace')
  const orgSpaceId = typeof rawOrgSpace === 'string' && rawOrgSpace.trim() !== '' ? rawOrgSpace : undefined
  if (registry !== undefined && typeof registry.getSpace === 'function'
    && typeof registry.getPrincipal === 'function' && typeof registry.listMembers === 'function') {
    const hasTargetSpace = registry.getSpace(spaceId) !== undefined
    const hasOrgSpace = orgSpaceId !== undefined && registry.getSpace(orgSpaceId) !== undefined
    if (hasTargetSpace || hasOrgSpace) {
      return (hasTargetSpace && isActiveHumanSpaceOwner(registry, spaceId, principal))
        || (hasOrgSpace && isActiveHumanSpaceOwner(registry, orgSpaceId, principal))
    }
  }
  const resolveLocal = host.get('resolveLocalSpaceOwner')
  if (typeof resolveLocal === 'function') {
    const owner = resolveLocal(spaceId)
    if (owner !== undefined) return owner.principalId === principal
  }
  const org = host.get('org')
  if (org !== undefined && typeof org.isOwner === 'function') {
    try {
      return org.isOwner(principal)
    } catch (_error: unknown) {
      // A closed or unavailable org registry fails closed for owner verification.
      return false
    }
  }
  return false
}

async function start(ctx: Context, config: Config, options: DutyPluginOptions): Promise<void> {
  // Registered before the first await: until the stored pauses are readable, no thread opens.
  let pauses: ((id: ResidentId) => boolean) | undefined
  ctx.effect(() => ctx.residents.registerThreadAdmissionPrecondition({
    deny: (id) => {
      if (pauses === undefined) return 'Duty pause state is not available.'
      return pauses(id) ? 'Resident admission is paused.' : undefined
    },
  }), 'duty.threadAdmission')
  const trimmedTriageModel = config.triageModel.trim()
  const slash = trimmedTriageModel.indexOf('/')
  const triageRoute = trimmedTriageModel === ''
    ? { model: '' }
    : slash === -1
      ? { model: trimmedTriageModel }
      : { provider: trimmedTriageModel.slice(0, slash), model: trimmedTriageModel.slice(slash + 1) }
  const resolveTriage = () => ctx.residentTriage.resolveModel(triageRoute)
  let model: Awaited<ReturnType<typeof resolveTriage>> | undefined
  if (trimmedTriageModel !== '') {
    try {
      model = await resolveTriage()
    } catch (error: unknown) {
      const llm = ctx.get('llm')
      if (llm !== undefined && llm.listProviders().length === 0) {
        ctx.logger.warn('Duty triage model deferred until a model provider is configured in Settings -> Models.', error)
      } else {
        throw error
      }
    }
  }
  const domain = await openDutyDomain(ctx.storageDomain)
  let schedulesReady = Promise.resolve()
  ctx.effect(function* () {
    yield () => domain.close()
    const residents = ctx.residents
    const memory = ctx.get('memory')
    const triage = new DutyTriage(ctx, residents, ctx.residentTriage, {
      clock: options.clock,
      ...(model === undefined ? { resolveModel: resolveTriage } : { model, resolveModel: resolveTriage }),
      batchSize: config.triageBatchSize,
      pendingLimit: config.triagePendingLimit,
    })
    yield triage.disposeListeners
    yield residents.registerIdentityMessage(readDutyTriggerIdentity)
    const service = new DutyServiceImpl(ctx, domain, residents, {
      clock: options.clock,
      globalDailyActivationCap: config.globalDailyActivationCap,
      directMessagesPerDay: config.directMessagesPerDay,
      automationRunsPerDay: config.automationRunsPerDay,
      maxConcurrentThreads: config.maxConcurrentThreads,
      memoryRecallLimit: config.memoryRecallLimit,
      memoryRecallBudgetMs: config.memoryRecallBudgetMs,
      ledgerRetentionDays: config.ledgerRetentionDays,
      triggerLimits: options.triggerLimits ?? ((session, limits) => bindTriggerLimits(ctx, session, limits)),
      isOwnerPrincipal: options.isOwnerPrincipal ?? ((principal, spaceId) => verifyHostOwnerPrincipal(ctx, principal, spaceId)),
    }, memory, triage.handle)
    pauses = id => service.isPaused(id)
    yield () => { pauses = undefined }
    yield ctx.provide('duties', service)
    yield async () => {
      service.dispose()
      await triage.close()
      await service.drain()
    }
    yield ctx.on('session/event', (session, event) => { void service.observeUsage(session, event) })
    const defaultSpaceReasons: readonly SpaceChangeReason[] = [
      'task-transition', 'task-agreement', 'task-reopened',
      'page-created', 'page-updated', 'project', 'comment-added',
      'run-submitted', 'run-accepted',
    ]
    const spaceHost: SpaceEventHost = ctx
    const spaceSource = createDutySpaceEventSource(spaceHost, {
      clock: options.clock,
      reasons: defaultSpaceReasons,
      residentFor: (agentId) => {
        const found = residents.list().find(view => view.state !== 'archived' && String(view.id) === agentId)
        return found?.id
      },
    })
    yield service.registerSource(spaceSource)
    let dispatchReady = Promise.resolve()
    if (ctx.get('scheduleDispatch') === undefined) {
      const scheduler = ctx.plugin(ScheduleDispatchService)
      yield scheduler.dispose
      dispatchReady = Promise.resolve(scheduler).then(() => undefined)
    }
    const schedules = ctx.plugin({
      name: 'duty-schedules',
      inject: ['scheduleDispatch'],
      apply: scope => startSchedules(scope, service, residents),
    })
    yield schedules.dispose
    schedulesReady = dispatchReady.then(async () => { await schedules.await() })
  }, 'duty.service')
  await schedulesReady
}

function startSchedules(ctx: Context, service: DutyService, residents: ResidentService): Promise<void> {
  const registration = registerDutySchedules(service, {
    owner: ScheduleDispatchOwnerId,
    ruleId: ScheduleId,
    register: source => ctx.scheduleDispatch.register(source),
  }, {
    owner: 'duty',
    flush: (id, eventId, signal) => flushScheduledTrigger(ctx, id, eventId, signal),
    entries: () => residents.list().filter(resident => resident.state !== 'archived').flatMap(resident =>
      resident.charter.duties.flatMap(duty => duty.triggers.map((trigger, index): DutyScheduleEntry => ({
        resident: resident.id, duty: duty.id, index, trigger,
      })))),
    onError: (entry, scheduledAt, error) => {
      ctx.logger.warn(`Duty ${JSON.stringify(entry.duty)} schedule delivery failed at ${scheduledAt}.`, error)
    },
  })
  ctx.effect(function* () {
    yield registration.dispose
    yield ctx.effect(() => residents.onChange(async () => {
      try {
        await registration.refresh()
      } catch (error) {
        ctx.logger.error(
          'Duty schedules stopped after a resident change. Correct the schedule configuration before restarting duty.', error,
        )
      }
    }), 'duty.scheduleChanges')
  }, 'duty.schedules')
  return registration.refresh()
}
