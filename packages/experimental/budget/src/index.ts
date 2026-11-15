/**
 * Budget ledger for resident, circle, and project model spend, provided as
 * `ctx.budget`.
 * @module @moonweaveai/dsh-experimental-budget
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-session-projection'
import type {} from '@moonweaveai/dsh-token-meter'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import { budgetAccountDomainSpec, budgetEntryDomainSpec } from './schema.ts'
import { BudgetServiceImpl } from './service.ts'
import type { BudgetService } from './types.ts'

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
}

/** Config as written in cordis.yml. Absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Loader config. `breakerWindowMinutes` defaults to 15 and must be a positive safe integer minute count. */
export const Config: z<ConfigInput, Config> = z.object({
  breakerWindowMinutes: z.number().step(1).min(1).max(MAX_BREAKER_WINDOW_MINUTES).default(15),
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

async function start(ctx: Context, config: Config, options: BudgetPluginOptions): Promise<void> {
  const accounts = await ctx.storageDomain.open(budgetAccountDomainSpec)
  const entries = await openEntries(ctx, accounts)
  const service = new BudgetServiceImpl(ctx, accounts, entries, ctx.residentBindings, {
    clock: options.clock,
    breakerWindowMinutes: config.breakerWindowMinutes,
  })
  ctx.effect(function* () {
    yield ctx.on('session/event', (session, event) => service.observe(session, event))
    yield ctx.on('agent/pre-step', async ({ agent, turn }, next) => {
      service.admitSession(agent.session.id, turn)
      return next()
    })
    yield ctx.provide('budget', service)
    yield async () => {
      service.close()
      await service.drain()
      await entries.close()
      await accounts.close()
    }
  }, 'budget.service')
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
