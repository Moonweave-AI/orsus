/**
 * Budget ledger for resident, circle, and project model spend, provided as
 * `ctx.budget`.
 * @module @moonweaveai/cantilune-experimental-budget
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import type {} from '@moonweaveai/cantilune-experimental-duty'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type {} from '@moonweaveai/cantilune-session-projection'
import type {} from '@moonweaveai/cantilune-token-meter'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { budgetAccountDomainSpec, budgetEntryDomainSpec } from './schema.ts'
import { DEFAULT_LIMIT_RATIOS } from './ledger.ts'
import { BudgetServiceImpl } from './service.ts'
import type { BudgetService, ResidentAccountTerms } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './ledger.ts'
export * from './usage.ts'
export * from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Budget accounts, model-usage entries, and per-account breakers. */
    budget: BudgetService
  }
}

/** Cordis plugin name. */
export const name = 'budget'

/** Services the ledger needs before it starts. */
export const inject = ['storageDomain', 'residentBindings', 'tokenMeter', 'sessionProjections']

/** Largest `breakerWindowMinutes` whose millisecond window is a safe integer. */
export const MAX_BREAKER_WINDOW_MINUTES = Math.floor(Number.MAX_SAFE_INTEGER / 60_000)

/** Deployment settings of the budget ledger. */
export interface Config {
  /** Minutes of spend compared with each account's `breakerRate`. */
  breakerWindowMinutes: number
  /**
   * Terms of the accounts created at startup for unarchived residents that have none, and at rehire. Absent, no
   * account is created and a resident without one is refused.
   */
  residentBackfill?: ResidentAccountTerms | undefined
}

/** Config as written in cordis.yml. Absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Omit<Config, 'residentBackfill'>> & {
  residentBackfill?: (Pick<ResidentAccountTerms, 'dailyCostLimitUsd'> & Partial<ResidentAccountTerms>) | undefined
}

const ResidentBackfill: z<NonNullable<ConfigInput['residentBackfill']>, ResidentAccountTerms> = z.object({
  dailyCostLimitUsd: z.number().min(0.01).max(1_000_000).required(),
  monthlyDays: z.number().step(1).min(1).max(366).default(DEFAULT_LIMIT_RATIOS.monthlyDays),
  breakerDailyFraction: z.number().min(0.01).max(1).default(DEFAULT_LIMIT_RATIOS.breakerDailyFraction),
})

/** Loader config. `breakerWindowMinutes` defaults to 15 and must be a positive safe integer minute count. */
export const Config: z<ConfigInput, Config> = z.object({
  breakerWindowMinutes: z.number().step(1).min(1).max(MAX_BREAKER_WINDOW_MINUTES).default(15),
  residentBackfill: z.union([ResidentBackfill, z.const(undefined)]),
})

/** Same-process dependencies of a budget plugin built by {@link createBudgetPlugin}. */
export interface BudgetPluginOptions {
  /** Clock for breaker queries and human resets that omit an instant. */
  readonly clock: Clock
}

/** Cordis plugin structure for the budget ledger. */
export interface BudgetPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Services the ledger needs before it starts. */
  readonly inject: typeof inject
  /** Loader config. */
  readonly Config: typeof Config
  /**
   * Start the ledger.
   * @param ctx - host context with storage, resident bindings, and the token meter.
   * @param config - validated window.
   * @returns after `ctx.budget` is provided.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build a budget plugin over an explicit clock. The module itself is the plugin over `systemClock`.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createBudgetPlugin(options: BudgetPluginOptions): BudgetPlugin {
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
 * Start the budget plugin with `systemClock`.
 * @param ctx - host context.
 * @param config - validated plugin config.
 * @returns after `ctx.budget` is provided.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

/**
 * Refuse keys the schema would silently keep, and a present but empty `residentBackfill`.
 * @param config - schema output.
 */
function rejectUnusableConfig(config: Config): void {
  rejectUnknownKeys(config, ['breakerWindowMinutes', 'residentBackfill'], '')
  if (config.residentBackfill === undefined) return
  // The schema passes `null` through, which the static type excludes.
  const backfill: unknown = config.residentBackfill
  if (backfill === null) {
    throw new Error('budget: `residentBackfill` is empty. Give `dailyCostLimitUsd` or remove the key.')
  }
  rejectUnknownKeys(config.residentBackfill, ['dailyCostLimitUsd', 'monthlyDays', 'breakerDailyFraction'], 'residentBackfill.')
}

function rejectUnknownKeys(value: object, known: readonly string[], prefix: string): void {
  const unknown = Object.keys(value).find(key => !known.includes(key))
  if (unknown !== undefined) throw new Error(`budget: unknown config key "${prefix}${unknown}"`)
}

async function start(ctx: Context, config: Config, options: BudgetPluginOptions): Promise<void> {
  rejectUnusableConfig(config)
  const accounts = await ctx.storageDomain.open(budgetAccountDomainSpec)
  const entries = await openEntries(ctx, accounts)
  const service = new BudgetServiceImpl(ctx, accounts, entries, ctx.residentBindings, {
    clock: options.clock,
    breakerWindowMinutes: config.breakerWindowMinutes,
    residentBackfill: config.residentBackfill,
  })
  ctx.effect(function* () {
    // observe() logs its own recording failures instead of rejecting.
    yield ctx.on('session/event', (session, event) => { void service.observe(session, event) })
    yield ctx.on('agent/pre-step', async ({ agent, turn }, next) => {
      service.admitSession(agent.session, turn)
      return next()
    })
    // Every model request passes here, including compaction, titles, and reviews that no agent step admits.
    yield ctx.on('llm/stream', (options, next) => service.admitModelCall(options, next), { global: true, prepend: true })
    yield ctx.provide('budget', service)
    yield async () => {
      service.close()
      await service.drain()
      await entries.close()
      await accounts.close()
    }
  }, 'budget.service')
  const admission = { deny: service.admissionRefusal.bind(service) }
  await ctx.inject(['duties'], (scope) => {
    scope.effect(() => scope.duties.registerLifecycleAdmission(admission))
  })
  await ctx.inject(['residents'], async (scope) => {
    scope.effect(function* () {
      // Charter budget changes need a human editor's approval in the registry; the ledger only follows them.
      yield service.followCharterLimits({
        current: ref => scope.residents.get(ResidentId(ref))?.charter.budget.dailyCostLimitUsd,
        lastNamed: ref => scope.residents.lastNamedDailyCostLimitUsd(ResidentId(ref)),
      })
      yield scope.residents.onChange(change => service.storeCharterLimits(change.resident.id))
      yield scope.residents.registerAdmissionPrecondition(admission, 'budget')
    })
    const missing = await service.backfillResidents(scope.residents.list())
    if (missing.length > 0) {
      scope.logger.error(`budget: residents without an account are refused: ${missing.join(', ')}. `
        + 'Configure budget `residentBackfill`, repair their charter limits, or create their accounts.')
    }
  })
}

async function openEntries(
  ctx: Context,
  accounts: Domain<typeof budgetAccountDomainSpec>,
): Promise<Domain<typeof budgetEntryDomainSpec>> {
  try {
    return await ctx.storageDomain.open(budgetEntryDomainSpec)
  } catch (error) {
    await accounts.close()
    throw error
  }
}
