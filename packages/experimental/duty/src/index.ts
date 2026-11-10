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
import { dutyDomainSpec } from './schema.ts'
import { DutyServiceImpl } from './service.ts'
import { createTriageSessionHandler, installTriageModelRoute } from './triage.ts'
import type { DutyService } from './types.ts'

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

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Duty admission service and trigger source registry. */
    duties: DutyService
  }
}

/** Cordis plugin name. */
export const name = 'duty'

/** Cordis injected services. */
export const inject = ['storageDomain', 'residents']

/** Configuration schema for the duty admission plugin. */
export interface Config {
  /** Minutes between automatic resident heartbeat triggers. */
  heartbeatMinutes: number
  /** Jitter in minutes applied to heartbeat trigger intervals. */
  heartbeatJitterMinutes: number
  /** Low-cost model route for stage 4 triage; required. */
  triageModel: string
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
  triageModel: z.string().min(1).required(),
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
  const domain = await ctx.storageDomain.open(dutyDomainSpec)
  const residents = ctx.get('residents') as ResidentService
  const memory = ctx.get('memory')

  const service = new DutyServiceImpl(ctx, domain, residents, {
    clock: options.clock,
    globalDailyActivationCap: config.globalDailyActivationCap,
    maxConcurrentThreads: config.maxConcurrentThreads,
    memoryRecallLimit: config.memoryRecallLimit,
    ledgerRetentionDays: config.ledgerRetentionDays,
  }, memory)

  const triageHandler = createTriageSessionHandler(residents, {
    clock: options.clock,
    triageModel: config.triageModel,
  })
  service.setTriageHandler(triageHandler)

  const disposeModelRoute = installTriageModelRoute(ctx, config.triageModel, (sessionId) => {
    for (const res of residents.list()) {
      const records = residents.threads(res.id)
      if (records.some(r => r.sessionId === sessionId && r.kind === 'triage')) {
        return true
      }
    }
    return false
  })

  ctx.effect(() => async () => {
    disposeModelRoute()
    service.dispose()
    await domain.close()
  }, 'duty.service')

  ctx.provide('duties', service)
}
