/**
 * Duty admission pipeline, trigger source registry, and admission ledger
 * for resident agents, provided as `ctx.duties`.
 * @module @moonweaveai/dsh-experimental-duty
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-storage-domain'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ScheduleDispatchService, ScheduleDispatchOwnerId, ScheduleId } from '@moonweaveai/dsh-schedule'
import { dutyDomainSpec } from './schema.ts'
import { DutyServiceImpl } from './service.ts'
import { DutyTriage } from './triage.ts'
import type { DutyService } from './types.ts'
import { registerDutySchedules, type DutyScheduleEntry } from './sources/schedule.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './quiet-hours.ts'
export * from './routing.ts'
export * from './rule-filter.ts'
export * from './admission.ts'
export * from './execution.ts'
export * from './service.ts'
export * from './triage.ts'
export * from './sources/heartbeat.ts'
export * from './sources/schedule.ts'
export * from './sources/space-event.ts'
export * from './sources/webhook.ts'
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
  /** Low-cost model route for stage 4 triage; required. */
  triageModel: string
  /** Maximum candidates in one triage turn. */
  triageBatchSize: number
  /** Maximum queued and active triage candidates across residents. */
  triagePendingLimit: number
  /** Maximum activations permitted globally per day across all duties. */
  globalDailyActivationCap: number
  /** Days after creation during which a new resident only posts digests. */
  digestOnlyDays: number
  /** Maximum concurrent open work threads per resident. */
  maxConcurrentThreads: number
  /** Retention days for duty admission ledger records. */
  ledgerRetentionDays: number
  /** Maximum relevant memory items to recall and inject on cold activation. */
  memoryRecallLimit: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Omit<Config, 'triageModel'>> & {
  triageModel: string
}

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  heartbeatMinutes: z.number().step(1).min(1).default(30),
  heartbeatJitterMinutes: z.number().step(1).min(0).default(5),
  triageModel: z.string().pattern(/^[^/\s]+(?:\/[^/\s]+)*$/).required(),
  triageBatchSize: z.number().step(1).min(1).default(5),
  triagePendingLimit: z.number().step(1).min(1).default(100),
  globalDailyActivationCap: z.number().step(1).min(1).default(400),
  digestOnlyDays: z.number().step(1).min(0).default(14),
  maxConcurrentThreads: z.number().step(1).min(1).default(2),
  ledgerRetentionDays: z.number().step(1).min(1).default(90),
  memoryRecallLimit: z.number().step(1).min(1).default(10),
})

/** Same-process dependencies for creating a duty plugin with custom options. */
export interface DutyPluginOptions {
  /** Clock source for time and timers. */
  readonly clock: Clock
}

/** Cordis plugin structure for duty. */
export interface DutyPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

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

async function start(ctx: Context, config: Config, options: DutyPluginOptions): Promise<void> {
  const slash = config.triageModel.indexOf('/')
  const model = await ctx.residentTriage.resolveModel(slash === -1 ? { model: config.triageModel } : {
    provider: config.triageModel.slice(0, slash), model: config.triageModel.slice(slash + 1),
  })
  const domain = await ctx.storageDomain.open(dutyDomainSpec)
  let schedulesReady = Promise.resolve()
  ctx.effect(function* () {
    yield () => domain.close()
    const residents = ctx.residents
    const memory = ctx.get('memory')
    const triage = new DutyTriage(ctx, residents, ctx.residentTriage, {
      clock: options.clock,
      model,
      batchSize: config.triageBatchSize,
      pendingLimit: config.triagePendingLimit,
    })
    yield triage.disposeListeners
    const service = new DutyServiceImpl(ctx, domain, residents, {
      clock: options.clock,
      globalDailyActivationCap: config.globalDailyActivationCap,
      maxConcurrentThreads: config.maxConcurrentThreads,
      memoryRecallLimit: config.memoryRecallLimit,
      ledgerRetentionDays: config.ledgerRetentionDays,
    }, memory, triage.handle)
    yield ctx.provide('duties', service)
    yield async () => {
      service.dispose()
      await triage.close()
      await service.drain()
    }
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
    flush: async (id) => {
      const session = ctx.sessions.get(id)
      if (session === undefined) throw new Error(`Duty Session ${id} is unavailable for persistence`)
      if (!await ctx.sessions.flush(session)) throw new Error('Session persistence did not acknowledge the duty trigger')
    },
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
