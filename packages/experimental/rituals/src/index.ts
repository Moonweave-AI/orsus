/**
 * Ritual engine for stand-ups, weekly and monthly reviews, sprints, war rooms, and retrospectives.
 * Provided as `ctx.rituals`.
 * @module @moonweaveai/dsh-experimental-rituals
 */

import { organizationOwner } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-experimental-org'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-storage-domain'
import { RitualInvalid } from './errors.ts'
import { validateSchedule } from './schedule.ts'
import { ritualDomainSpec } from './schema.ts'
import { RitualEngine } from './service.ts'
import { buildTemplates } from './templates.ts'
import type { TemplateSettings } from './templates.ts'
import type { RitualService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './schedule.ts'
export * from './templates.ts'
export { RitualEngine } from './service.ts'
export type { RitualDomain, RitualEngineOptions } from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Ritual definitions, scheduling, and delivery. */
    rituals: RitualService
  }
}

/** Cordis plugin name. */
export const name = 'rituals'

/** Cordis injected services. */
export const inject = ['storageDomain', 'humanInbox', 'duties', 'org', 'residents']

/** Configuration of the ritual engine. */
export interface Config {
  /** Human principal who receives an alert when a phase could not reach a member. */
  ownerPrincipal: string
  /** IANA zone of the template schedules. */
  defaultTimeZone: string
  /** Lines each stand-up participant writes. */
  standupLines: number
  /** Minutes from a stand-up or sprint occurrence to the facilitator phase. */
  facilitatorDelayMinutes: number
  /** Weeks in a sprint. */
  sprintWeeks: number
  /** Local `HH:mm` of the daily stand-up on working days. */
  standupTime: string
  /** Local `HH:mm` of the Friday weekly review. */
  weeklyReviewTime: string
  /** Local `HH:mm` of the monthly review on the first of the month. */
  monthlyObjectivesTime: string
  /** Local `HH:mm` of sprint planning on the first Monday of a sprint. */
  sprintPlanningTime: string
  /** Local `HH:mm` of sprint review on the last Friday of a sprint. */
  sprintReviewTime: string
  /** Local `HH:mm` of the retrospective on the last Friday of a sprint. */
  retroTime: string
  /** Minutes a missed occurrence is still run when the engine starts. */
  catchUpMinutes: number
  /** Most participants one ritual may have. */
  maxParticipants: number
}

/** Config input as written in cordis.yml. `ownerPrincipal` is required. */
export type ConfigInput = Partial<Omit<Config, 'ownerPrincipal'>> & { ownerPrincipal: string }

const clockTime = z.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/)

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  ownerPrincipal: z.string().min(1).required(),
  defaultTimeZone: z.string().min(1).default('UTC'),
  standupLines: z.number().step(1).min(1).max(20).default(3),
  facilitatorDelayMinutes: z.number().step(1).min(0).max(1440).default(30),
  sprintWeeks: z.number().step(1).min(1).max(8).default(2),
  standupTime: clockTime.default('09:30'),
  weeklyReviewTime: clockTime.default('16:00'),
  monthlyObjectivesTime: clockTime.default('10:00'),
  sprintPlanningTime: clockTime.default('10:00'),
  sprintReviewTime: clockTime.default('15:00'),
  retroTime: clockTime.default('16:00'),
  catchUpMinutes: z.number().step(1).min(0).default(60),
  maxParticipants: z.number().step(1).min(1).default(24),
})

/** Same-process dependencies for creating a ritual plugin with a custom clock or id source. */
export interface RitualsPluginOptions {
  /** Clock source for scheduling and timestamps. */
  readonly clock: Clock
  /** Mints raw ritual id text. Omit it to use random UUID text. */
  readonly ids?: () => string
}

/** Cordis plugin structure for the ritual engine. */
export interface RitualsPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/**
 * Build a ritual plugin over an explicit clock. The module itself is the plugin over `systemClock`.
 * @param options - clock and optional id source.
 * @returns Cordis plugin object.
 */
export function createRitualsPlugin(options: RitualsPluginOptions): RitualsPlugin {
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
 * Start the ritual plugin with the system clock and random ids.
 * @param ctx - host context.
 * @param config - validated plugin config.
 * @throws RitualInvalid when a configured zone or time does not produce a valid template schedule.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}

function settingsOf(config: Config): Omit<TemplateSettings, 'anchorDate'> {
  const { ownerPrincipal: _owner, catchUpMinutes: _catchUp, maxParticipants: _max, defaultTimeZone, ...rest } = config
  return { ...rest, timeZone: defaultTimeZone }
}

async function start(ctx: Context, config: Config, options: RitualsPluginOptions): Promise<void> {
  if (config.ownerPrincipal.trim().length === 0) throw new RitualInvalid('ownerPrincipal is blank')
  const settings = settingsOf(config)
  const anchorDate = options.clock.now().toISOString().slice(0, 10)
  for (const template of buildTemplates({ ...settings, anchorDate })) validateSchedule(template.schedule)
  const domain = await ctx.storageDomain.open(ritualDomainSpec)
  let engine: RitualEngine | undefined
  try {
    await domain.transaction(() => undefined)
    engine = new RitualEngine(domain, {
      clock: options.clock,
      ids: options.ids ?? randomUUID,
      ports: { inbox: ctx.humanInbox, duties: ctx.duties, org: ctx.org, residents: ctx.residents },
      get ownerPrincipal() { return organizationOwner(ctx, config.ownerPrincipal) },
      settings,
      catchUpMinutes: config.catchUpMinutes,
      maxParticipants: config.maxParticipants,
      report: (error) => { ctx.logger.error(error) },
    })
    await engine.recover()
    const activeEngine = engine
    ctx.effect(function* () {
      yield async () => {
        await activeEngine.close()
        await domain.close()
      }
      yield ctx.provide('rituals', activeEngine)
    }, 'rituals.service')
  } catch (error) {
    await engine?.close()
    await domain.close()
    throw error
  }
}
