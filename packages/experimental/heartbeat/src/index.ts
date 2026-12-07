/**
 * Heartbeat v2 (`ctx.heartbeat`): per-resident ticks with light context, silent acknowledgement, busy deferral,
 * five agenda classes, and an idle budget, driven through the duty heartbeat source.
 * @module @moonweaveai/cantilune-experimental-heartbeat
 */

import type { Context } from '@moonweaveai/cordis'
import { createDutyHeartbeatSource, type TriggerSource } from '@moonweaveai/cantilune-experimental-duty'
import type {} from '@moonweaveai/cantilune-experimental-memory'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-storage-domain'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { HeartbeatError } from './errors.ts'
import { DEFAULT_AGENDA_CLASSES, isValidAgendaClass } from './ids.ts'
import { heartbeatDomainSpec } from './schema.ts'
import { HeartbeatServiceImpl } from './service.ts'
import type { HeartbeatService } from './types.ts'

export * from './ids.ts'
export * from './errors.ts'
export * from './types.ts'
export * from './schedule.ts'
export * from './resolve.ts'
export * from './budget.ts'
export * from './context.ts'
export * from './fold.ts'
export * from './schema.ts'
export * from './commitments.ts'
export * from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Heartbeat agenda registry, busy probes, tick log and idle budget. */
    heartbeat: HeartbeatService
  }
}

/** Cordis plugin name. */
export const name = 'heartbeat'

/** Cordis injected services. */
export const inject = ['storageDomain', 'residents', 'duties']

/** Deployment configuration of the heartbeat plugin. Charter sections override the first four fields per resident. */
export interface Config {
  /** Minutes between ticks of a resident whose charter section omits the interval. */
  intervalMinutes: number
  /** Maximum jitter in minutes; must be below the interval. */
  jitterMinutes: number
  /** IANA time zone of a charter section that names none. */
  timeZone: string
  /** Share in [0, 1] of the daily cost and token limits that idle ticks may spend when a charter section omits it. */
  idleBudgetShare: number
  /** Daily idle cap per resident in US dollars; absent leaves the charter share as the only bound. */
  dailyIdleCapUsd?: number | undefined
  /** Largest number of agenda items one tick carries. */
  maxAgendaItems: number
  /** Estimated tokens of the compiled memory bundle in a tick. */
  contextTokenBudget: number
  /** Candidate facts and episodes the memory compile considers. */
  memoryLimit: number
  /** Longest working-notes excerpt in a tick, in characters. */
  notesMaxChars: number
  /** Local `HH:MM` after which the daily retrospective is due. */
  reflectAfter: string
  /** Days that stored ticks are kept. */
  retentionDays: number
  /** Longest retrospective stored as an episode summary, in characters. */
  episodeMaxChars: number
  /** Topic hint of heartbeat events; the heartbeat duty's topic key template reads it as `{topicHint}`. */
  topicHint: string
  /** Optional custom lowercase kebab-case agenda classes registered after the five built-in classes. */
  customAgendaClasses: string[]
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/u

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  intervalMinutes: z.number().step(1).min(1).default(30),
  jitterMinutes: z.number().step(1).min(0).default(5),
  timeZone: z.string().min(1).default('UTC'),
  idleBudgetShare: z.number().min(0).max(1).default(0.2),
  dailyIdleCapUsd: z.union([z.number().min(0), z.const(undefined)]),
  maxAgendaItems: z.number().step(1).min(1).default(12),
  contextTokenBudget: z.number().step(1).min(1).default(1500),
  memoryLimit: z.number().step(1).min(1).default(8),
  notesMaxChars: z.number().step(1).min(1).default(2000),
  reflectAfter: z.string().pattern(clockTime).default('21:00'),
  retentionDays: z.number().step(1).min(1).default(30),
  episodeMaxChars: z.number().step(1).min(1).default(4000),
  topicHint: z.string().min(1).default('heartbeat'),
  customAgendaClasses: z.array(z.string().min(1)).default([]),
})

/** Same-process dependencies for creating a heartbeat plugin with custom options. */
export interface HeartbeatPluginOptions {
  /** Clock source for time and timers. */
  readonly clock: Clock
  /** Uniform random source in [0, 1) for jitter. */
  readonly random: () => number
}

/** Cordis plugin structure for heartbeat. */
export interface HeartbeatPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build a heartbeat plugin over explicit time and randomness; the module itself is the plugin over the system clock.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createHeartbeatPlugin(options: HeartbeatPluginOptions): HeartbeatPlugin {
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
 * Start the heartbeat plugin over the system clock and `Math.random`.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock, random: Math.random })
}
/* jscpd:ignore-end */

function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
  } catch (error: unknown) {
    throw new HeartbeatError(`heartbeat timeZone '${timeZone}' is not an IANA time zone`, 'HEARTBEAT_INVALID_SPEC', { cause: error })
  }
}

async function start(ctx: Context, config: Config, options: HeartbeatPluginOptions): Promise<void> {
  assertTimeZone(config.timeZone)
  if (config.jitterMinutes >= config.intervalMinutes) {
    throw new HeartbeatError('heartbeat jitterMinutes must be below intervalMinutes', 'HEARTBEAT_INVALID_SPEC')
  }
  const seenClasses = new Set<string>(DEFAULT_AGENDA_CLASSES)
  const customAgendaClasses: string[] = []
  for (const raw of config.customAgendaClasses) {
    const trimmed = raw.trim()
    if (!isValidAgendaClass(trimmed)) {
      throw new HeartbeatError(
        `heartbeat customAgendaClasses entry '${raw}' must be a non-empty lowercase kebab-case identifier`,
        'HEARTBEAT_INVALID_SPEC',
      )
    }
    if (seenClasses.has(trimmed)) {
      throw new HeartbeatError(
        `heartbeat customAgendaClasses contains duplicate or built-in class '${trimmed}'`,
        'HEARTBEAT_INVALID_SPEC',
      )
    }
    seenClasses.add(trimmed)
    customAgendaClasses.push(trimmed)
  }
  const domain = await ctx.storageDomain.open(heartbeatDomainSpec)
  ctx.effect(function* () {
    yield () => domain.close()
    const residents = ctx.residents
    const service = new HeartbeatServiceImpl({
      clock: options.clock,
      residents,
      duties: ctx.duties,
      memory: ctx.get('memory'),
      domain,
      logger: ctx.logger,
    }, {
      defaults: {
        intervalMinutes: config.intervalMinutes,
        jitterMinutes: config.jitterMinutes,
        timeZone: config.timeZone,
        idleBudgetShare: config.idleBudgetShare,
      },
      dailyIdleCapUsd: config.dailyIdleCapUsd,
      maxAgendaItems: config.maxAgendaItems,
      contextTokenBudget: config.contextTokenBudget,
      memoryLimit: config.memoryLimit,
      notesMaxChars: config.notesMaxChars,
      reflectAfter: config.reflectAfter,
      retentionDays: config.retentionDays,
      episodeMaxChars: config.episodeMaxChars,
      topicHint: config.topicHint,
      customAgendaClasses,
    })
    yield ctx.provide('heartbeat', service)
    yield async () => { await service.settled() }
    const source = createDutyHeartbeatSource({
      clock: options.clock,
      residents: () => service.eligible(),
      providers: [service.agenda],
      ledger: service.ledger,
      minutes: config.intervalMinutes,
      jitterMinutes: config.jitterMinutes,
      cadence: resident => service.cadence(resident),
      gate: (resident, now) => service.gate(resident, now),
      compose: (resident, agenda, now) => service.compose(resident, agenda, now),
      topicHint: config.topicHint,
      random: options.random,
      onError: (resident, error) => {
        ctx.logger.warn(`heartbeat: the tick of resident '${resident}' was skipped.`, error)
      },
    })
    // The service delivers through duty itself so it sees each admission decision; duty's own sink is unused.
    const delivering: TriggerSource = { ...source, start: () => source.start((event) => { void service.dispatch(event) }) }
    yield ctx.duties.registerSource(delivering)
    yield residents.onChange(() => { source.sync() })
    yield ctx.on('session/event', (session, event) => { service.observe(session, event) })
  }, 'heartbeat.service')
}
