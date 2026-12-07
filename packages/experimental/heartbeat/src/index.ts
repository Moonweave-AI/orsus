/**
 * Heartbeat v2 (`ctx.heartbeat`): unified multi-source proactive event bus, ephemeral scratchpads, silent
 * suppression, failure/burst circuit breakers, default personal proactive agendas, read-only cold-start Dreamer,
 * and interruptible isolated async background tasks.
 * @module @moonweaveai/orsus-experimental-heartbeat
 */

import type { Context } from '@moonweaveai/cordis'
import { createDutyHeartbeatSource, type TriggerSource } from '@moonweaveai/orsus-experimental-duty'
import type {} from '@moonweaveai/orsus-experimental-memory'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type {} from '@moonweaveai/orsus-storage-domain'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { createDefaultAgendaProviders, type DefaultInboxPendingItem } from './default-agendas.ts'
import { HeartbeatError } from './errors.ts'
import { DEFAULT_AGENDA_CLASSES, isValidAgendaClass } from './ids.ts'
import { heartbeatDomainSpec } from './schema.ts'
import { HeartbeatServiceImpl } from './service.ts'
import type { HeartbeatService } from './types.ts'

export * from './ids.ts'
export * from './errors.ts'
export * from './types.ts'
export * from './suppression.ts'
export * from './scratchpad.ts'
export * from './circuit-breaker.ts'
export * from './event-bus.ts'
export * from './dreamer.ts'
export * from './async-tasks.ts'
export * from './default-agendas.ts'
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
    /** Unified proactive heartbeat runtime: multi-source event bus, scratchpads, breakers, dreamer, and async tasks. */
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
  /** Automatically register built-in zero-config health, inbox/task digest, and maintenance agenda providers. */
  enableDefaultAgendas: boolean
  /** Consecutive tick failures before tripping the circuit breaker. */
  circuitFailureThreshold: number
  /** Maximum notifying ticks inside `circuitBurstWindowMs` before tripping the spam breaker. */
  circuitBurstLimit: number
  /** Sliding window in milliseconds for burst detection. */
  circuitBurstWindowMs: number
  /** Initial exponential backoff duration in milliseconds. */
  circuitBaseBackoffMs: number
  /** Maximum exponential backoff duration in milliseconds. */
  circuitMaxBackoffMs: number
  /** Optional directory for read-only Dreamer checkpoint notes; defaults to `$ORSUS_HOME/agent_notes`. */
  dreamerNotesDir?: string | undefined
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
  enableDefaultAgendas: z.boolean().default(true),
  circuitFailureThreshold: z.number().step(1).min(1).default(3),
  circuitBurstLimit: z.number().step(1).min(1).default(5),
  circuitBurstWindowMs: z.number().step(1).min(1000).default(300_000),
  circuitBaseBackoffMs: z.number().step(1).min(1000).default(60_000),
  circuitMaxBackoffMs: z.number().step(1).min(1000).default(3_600_000),
  dreamerNotesDir: z.union([z.string().min(1), z.const(undefined)]),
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

interface OptionalProactiveHostContext {
  get(key: 'humanInbox'): {
    list?(filter?: { readonly state?: string }): readonly {
      readonly id: string
      readonly title: string
      readonly kind: string
      readonly state?: string
      readonly expiresAt?: number
    }[]
  } | undefined
  get(key: 'environmentTakeover'): { list(): readonly unknown[] } | undefined
}

interface OptionalDutyUserActivity {
  onUserActivity?(
    listener: (activity: { readonly residentId?: ResidentId | undefined; readonly conversationId?: string | undefined }) => void,
  ): () => void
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

function readPendingInboxItems(ctx: Context): readonly DefaultInboxPendingItem[] {
  const host: OptionalProactiveHostContext = ctx
  const inbox = host.get('humanInbox')
  if (inbox === undefined || typeof inbox.list !== 'function') return []
  try {
    return inbox.list({ state: 'open' })
      .filter(entry => entry.state === undefined || entry.state === 'open')
      .slice(0, 8)
      .map(entry => ({
        id: String(entry.id),
        title: entry.title,
        kind: entry.kind,
        ...(entry.expiresAt === undefined ? {} : { dueAt: new Date(entry.expiresAt).toISOString() }),
      }))
  } catch (_error: unknown) {
    // An unavailable inbox skips personal digest collection without failing the beat.
    return []
  }
}

async function start(ctx: Context, config: Config, options: HeartbeatPluginOptions): Promise<void> {
  assertTimeZone(config.timeZone)
  if (config.jitterMinutes >= config.intervalMinutes) {
    throw new HeartbeatError('heartbeat jitterMinutes must be below intervalMinutes', 'HEARTBEAT_INVALID_SPEC')
  }
  if (config.circuitBaseBackoffMs > config.circuitMaxBackoffMs) {
    throw new HeartbeatError('heartbeat circuitBaseBackoffMs must not exceed circuitMaxBackoffMs', 'HEARTBEAT_INVALID_SPEC')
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
      circuitBreaker: {
        failureThreshold: config.circuitFailureThreshold,
        burstLimit: config.circuitBurstLimit,
        burstWindowMs: config.circuitBurstWindowMs,
        baseBackoffMs: config.circuitBaseBackoffMs,
        maxBackoffMs: config.circuitMaxBackoffMs,
      },
      dreamerNotesDir: config.dreamerNotesDir,
    })
    yield () => { service.dispose() }
    yield ctx.provide('heartbeat', service)
    yield async () => { await service.settled() }
    if (config.enableDefaultAgendas) {
      const builtIns = createDefaultAgendaProviders({
        peekQueuedEvents: resident => service.eventBus.peekQueued(resident),
        listCircuitBreakers: () => service.listCircuitBreakers(),
        listUnconsumedDreamNotes: () => service.listDreamNotes({ includeConsumed: false }),
        listAsyncTasks: () => service.listAsyncTasks(),
        readPendingInbox: () => readPendingInboxItems(ctx),
      })
      for (const registration of builtIns) {
        yield service.registerAgenda(registration.agendaClass, registration.provider)
      }
    }
    const hostContext: OptionalProactiveHostContext = ctx
    yield service.registerBusyProbe({
      name: 'environment-takeover',
      isBusy: () => (hostContext.get('environmentTakeover')?.list().length ?? 0) > 0,
    })
    const dutyHooks: OptionalDutyUserActivity = ctx.duties
    if (typeof dutyHooks.onUserActivity === 'function') {
      yield dutyHooks.onUserActivity((activity) => {
        service.interruptForUserActivity({
          ...(activity.residentId === undefined ? {} : { residentId: activity.residentId }),
          ...(activity.conversationId === undefined ? {} : { scopeKey: activity.conversationId }),
          note: 'user-activity',
        })
      })
    }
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
