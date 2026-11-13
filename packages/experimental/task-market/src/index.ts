/**
 * Task market: calls for proposals, bids, and awards with compare-and-set task ownership.
 * Provided as `ctx.taskMarket`.
 * @module @moonweaveai/dsh-experimental-task-market
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-experimental-agent-bus'
import type {} from '@moonweaveai/dsh-experimental-org'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-project-graph'
import type {} from '@moonweaveai/dsh-storage-domain'
import type {} from '@moonweaveai/dsh-tools'
import { orgBusDirectory } from './members.ts'
import { taskCallDomainSpec } from './schema.ts'
import { TaskMarket } from './service.ts'
import { createMarketTools } from './tools.ts'
import type { TaskMarketService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './score.ts'
export * from './members.ts'
export { TaskMarket } from './service.ts'
export type { TaskCallDomain, TaskMarketOptions } from './service.ts'
export { createMarketTools, AWARD_OUTPUT, AWARD_PARAMETERS, CALL_OUTPUT, CALL_PARAMETERS } from './tools.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Calls for proposals, recorded bids, and awards that claim a single task owner. */
    taskMarket: TaskMarketService
  }
}

/** Cordis plugin name. */
export const name = 'task-market'

/** Services the market needs before it starts. */
export const inject = ['storageDomain', 'org', 'agentBus', 'projectGraph', 'tools', 'residents', 'residentBindings']

/** Deployment settings of the task market. The award floor is a protocol constant, not a tunable. */
export interface Config {}

/** Config as written in cordis.yml. */
export type ConfigInput = Config

/** Loader config. No fields; unknown keys fail at load. */
export const Config: z<ConfigInput, Config> = z.object({})

/** Same-process dependencies of a market plugin built by {@link createTaskMarketPlugin}. */
export interface TaskMarketPluginOptions {
  /** Clock for deadlines and bid timestamps. */
  readonly clock: Clock
  /** Mints raw id text. Omit it to use random UUID text. */
  readonly ids?: () => string
}

/** Cordis plugin structure for the task market. */
export interface TaskMarketPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Services the market needs before it starts. */
  readonly inject: typeof inject
  /** Loader config. */
  readonly Config: typeof Config
  /**
   * Start the market.
   * @param ctx - host context with storage, org, bus, graph, tools, and residents.
   * @param config - validated empty config.
   * @returns after `ctx.taskMarket` is provided.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/**
 * Build a task-market plugin over an explicit clock. The module itself is the plugin over `systemClock`.
 * @param options - clock and optional id source.
 * @returns Cordis plugin object.
 */
export function createTaskMarketPlugin(options: TaskMarketPluginOptions): TaskMarketPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      rejectUnknownConfig(config)
      await start(ctx, options)
    },
  }
}

/**
 * Refuse loader keys. The award floor is a protocol constant, not a setting.
 * @param config - value Cordis passed after the empty object schema.
 */
function rejectUnknownConfig(config: Config): void {
  for (const key of Object.keys(config)) {
    throw new Error(`task-market: unknown config key "${key}"`)
  }
}

/**
 * Start the task market with `systemClock` and random ids.
 * @param ctx - host context.
 * @param config - validated plugin config. Unknown keys throw.
 * @returns after `ctx.taskMarket` is provided.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  rejectUnknownConfig(config)
  await start(ctx, { clock: systemClock })
}

async function start(ctx: Context, options: TaskMarketPluginOptions): Promise<void> {
  const domain = await ctx.storageDomain.open(taskCallDomainSpec)
  try {
    const market = new TaskMarket(domain, {
      clock: options.clock,
      ids: options.ids ?? randomUUID,
      org: ctx.org,
      bus: ctx.agentBus,
      projectGraph: ctx.projectGraph,
      residents: ctx.residents,
    })
    ctx.effect(function* () {
      yield ctx.agentBus.registerDirectory(orgBusDirectory(ctx.org))
      yield ctx.agentBus.onEnvelope((envelope) => {
        void market.observeEnvelope(envelope).then((outcome) => {
          if (!outcome.recorded && envelope.act === 'bid') {
            ctx.logger.warn('Task-market bid ignored', { envelopeId: envelope.id, ...outcome })
          }
        }, (error) => {
          ctx.logger.error('Task-market bid recording failed; inspect the call before resending the bid.', error)
        })
      })
      for (const tool of createMarketTools({ market, bindings: ctx.residentBindings })) {
        yield ctx.tools.register(tool)
      }
      yield ctx.provide('taskMarket', market)
      yield async () => {
        await market.close()
        await domain.close()
      }
    }, 'task-market.service')
  } catch (error) {
    await domain.close()
    throw error
  }
}
