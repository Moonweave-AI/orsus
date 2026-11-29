/**
 * Objective tree: objectives, their owners, participants, linked projects, and key results whose values follow bound records.
 * Provided as `ctx.objectives`.
 * @module @moonweaveai/dsh-experimental-objectives
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { MAX_CLOCK_DELAY_MS, systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-storage-domain'
import { objectiveDomainSpec } from './schema.ts'
import { ObjectivesEngine } from './service.ts'
import type { ObjectivesService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './progress.ts'
export { ObjectivesEngine } from './service.ts'
export type { ObjectiveDomain, ObjectivesEngineOptions } from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Objective tree and key results whose values follow bound records. */
    objectives: ObjectivesService
  }
}

/** Cordis plugin name. */
export const name = 'objectives'

/** Cordis injected services. */
export const inject = ['storageDomain']

/** Configuration of the objective service. */
export interface Config {
  /** Minutes between refreshes of every bound key result. */
  refreshMinutes: number
  /** Most bound key results resolved at the same time. */
  refreshConcurrency: number
  /** Seconds a resolver may take before its read is aborted. */
  resolveTimeoutSeconds: number
  /** Most levels of the objective tree. */
  maxDepth: number
  /** Most objectives the workspace may hold. */
  maxObjectives: number
  /** Most key results one objective may hold. */
  maxKeyResultsPerObjective: number
  /** Most history points kept per key result. */
  maxHistory: number
  /** Most check-ins one objective may hold, drafts included. */
  maxCheckInsPerObjective: number
  /** Most participants one objective may list. */
  maxParticipantsPerObjective: number
  /** Most linked projects one objective may list. */
  maxProjectsPerObjective: number
}

/** Config input as written in cordis.yml. Every field has a default. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  refreshMinutes: z.number().step(1).min(1).max(Math.floor(MAX_CLOCK_DELAY_MS / 60_000)).default(15),
  refreshConcurrency: z.number().step(1).min(1).max(32).default(4),
  resolveTimeoutSeconds: z.number().step(1).min(1).max(3600).default(30),
  maxDepth: z.number().step(1).min(1).max(32).default(6),
  maxObjectives: z.number().step(1).min(1).max(10_000).default(500),
  maxKeyResultsPerObjective: z.number().step(1).min(1).max(200).default(20),
  maxHistory: z.number().step(1).min(1).max(2000).default(200),
  maxCheckInsPerObjective: z.number().step(1).min(1).max(1000).default(200),
  maxParticipantsPerObjective: z.number().step(1).min(1).max(500).default(50),
  maxProjectsPerObjective: z.number().step(1).min(1).max(200).default(20),
})

/** Same-process dependencies for creating an objectives plugin with a custom clock or id source. */
export interface ObjectivesPluginOptions {
  /** Clock source for timestamps, the refresh interval, and resolver time limits. */
  readonly clock: Clock
  /** Mints raw id text. Omit it to use random UUID text. */
  readonly ids?: () => string
}

/** Cordis plugin structure for the objective service. */
export interface ObjectivesPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build an objectives plugin over an explicit clock. The module itself is the plugin over `systemClock`.
 * @param options - clock and optional id source.
 * @returns Cordis plugin object.
 */
export function createObjectivesPlugin(options: ObjectivesPluginOptions): ObjectivesPlugin {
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
 * Start the objectives plugin with the system clock and random ids.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: Config, options: ObjectivesPluginOptions): Promise<void> {
  const domain = await ctx.storageDomain.open(objectiveDomainSpec)
  try {
    await domain.transaction(() => undefined)
  } catch (error) {
    await domain.close()
    throw error
  }
  const engine = new ObjectivesEngine(domain, {
    refreshMinutes: config.refreshMinutes,
    refreshConcurrency: config.refreshConcurrency,
    resolveTimeoutSeconds: config.resolveTimeoutSeconds,
    maxDepth: config.maxDepth,
    maxObjectives: config.maxObjectives,
    maxKeyResultsPerObjective: config.maxKeyResultsPerObjective,
    maxHistory: config.maxHistory,
    maxCheckInsPerObjective: config.maxCheckInsPerObjective,
    maxParticipantsPerObjective: config.maxParticipantsPerObjective,
    maxProjectsPerObjective: config.maxProjectsPerObjective,
    clock: options.clock,
    ids: options.ids ?? randomUUID,
    report: (error) => { ctx.logger.error(error) },
  })
  ctx.effect(function* () {
    yield async () => {
      await engine.close()
      await domain.close()
    }
    engine.arm()
    yield ctx.provide('objectives', engine)
  }, 'objectives.service')
}
