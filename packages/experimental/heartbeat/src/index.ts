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
import {
  createDefaultAgendaProviders,
  type DefaultHealthFinding,
  type DefaultInboxPendingItem,
  type DefaultMaintenanceSignal,
} from './default-agendas.ts'
import type { DreamContextFinding, IcebreakerCard, IcebreakerSynthesizer, ReservoirThoughtPreview } from './dreamer.ts'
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
  /** Optional authorized read-only workspace roots scanned by the Dreamer during cold start. */
  dreamerWorkspaceRoots: string[]
  /** Automatically schedule cold-start and periodic idle Dreamer sweeps (respecting pause and backoff). */
  dreamerAutoEnabled: boolean
  /** Initial startup delay in milliseconds before the first cold-start Dreamer sweep. */
  dreamerInitialDelayMs: number
  /** Minutes between periodic idle Dreamer sweeps. */
  dreamerIntervalMinutes: number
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
  dreamerWorkspaceRoots: z.array(z.string().min(1)).default([]),
  dreamerAutoEnabled: z.boolean().default(true),
  dreamerInitialDelayMs: z.number().step(1).min(100).default(15_000),
  dreamerIntervalMinutes: z.number().step(1).min(1).default(30),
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
    post?(item: {
      readonly kind: string
      readonly to: readonly string[]
      readonly from: { readonly kind: 'agent'; readonly resident: ResidentId }
      readonly title: string
      readonly body: string
      readonly basis: { readonly trigger: string }
      readonly section?: string
    }): Promise<unknown>
  } | undefined
  get(key: 'environmentTakeover'): { list(): readonly unknown[] } | undefined
  get(key: 'environments'): {
    list?(): readonly {
      readonly id: string
      readonly status?: string
      readonly state?: string
      readonly healthy?: boolean
      readonly cdpConnected?: boolean
      readonly cdpUrl?: string
      readonly error?: string
    }[]
  } | undefined
  get(key: 'browser'): {
    status?(): { readonly connected?: boolean; readonly cdpReady?: boolean; readonly error?: string } | undefined
  } | undefined
  get(key: 'cuaRoutines'): {
    listDue?(now: Date): readonly { readonly id: string; readonly name: string; readonly zeroToken?: boolean }[]
    runZeroToken?(id: string): Promise<{ readonly ok: boolean; readonly summary?: string } | undefined>
  } | undefined
  get(key: 'workspaceDomain'): {
    query?(kind: string, filter: Record<string, unknown>, actor: { readonly kind: 'human'; readonly id: string; readonly spaceId: string }): {
      readonly items?: readonly Record<string, unknown>[]
    }
  } | undefined
  get(key: 'spaceRegistry'): {
    listSpaces?(): readonly { readonly id: string; readonly name?: string; readonly archived?: boolean; readonly deleted?: boolean }[]
    listMembers?(spaceId: string): readonly { readonly principalId: string; readonly role?: string; readonly status?: string }[]
    listMounts?(spaceId: string): readonly { readonly path?: string; readonly rootPath?: string }[]
  } | undefined
  get(key: 'intervention'): {
    canInterruptNow?(human: string): { readonly allowed: boolean; readonly presence?: { readonly isIdle?: boolean } }
    listThoughts?(query?: { readonly human?: string; readonly limit?: number }): readonly {
      readonly id: string
      readonly topic: string
      readonly summary: string
      readonly effectiveScore: number
    }[]
    onChange?(listener: () => void): () => void
  } | undefined
  get(key: 'llm'): {
    listProviders?(): readonly string[]
    complete?(request: {
      readonly messages: readonly { readonly role: 'system' | 'user'; readonly content: string }[]
      readonly maxTokens?: number
    }): Promise<{ readonly text?: string; readonly content?: readonly { readonly type: string; readonly text?: string }[] }>
  } | undefined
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
        id: entry.id,
        title: entry.title,
        kind: entry.kind,
        ...(entry.expiresAt === undefined ? {} : { dueAt: new Date(entry.expiresAt).toISOString() }),
      }))
  } catch (_error: unknown) {
    // An unavailable inbox skips personal digest collection without failing the beat.
    return []
  }
}

function readEnvironmentHealthFindings(ctx: Context): readonly DefaultHealthFinding[] {
  const host: OptionalProactiveHostContext = ctx
  const findings: DefaultHealthFinding[] = []
  try {
    const envs = host.get('environments')?.list?.() ?? []
    for (const env of envs) {
      const state = env.status ?? env.state ?? ''
      if (env.healthy === false || state === 'error' || state === 'unhealthy' || state === 'degraded') {
        findings.push({
          id: `env:${env.id}`,
          summary: `Environment '${env.id}' is ${state || 'unhealthy'}${env.error === undefined ? '' : `: ${env.error}`}`,
        })
      }
      if (env.cdpUrl !== undefined && env.cdpConnected === false) {
        findings.push({
          id: `cdp:${env.id}`,
          summary: `Browser CDP connection for environment '${env.id}' is disconnected`,
        })
      }
    }
  } catch (_error: unknown) {
    // Unavailable environment service is skipped without failing the heartbeat check.
  }
  try {
    const browser = host.get('browser')?.status?.()
    if (browser !== undefined && (browser.connected === false || browser.cdpReady === false)) {
      findings.push({
        id: 'browser-cdp',
        summary: browser.error !== undefined && browser.error.trim() !== ''
          ? `Browser CDP check failed: ${browser.error}`
          : 'Browser CDP endpoint is not ready',
      })
    }
  } catch (_error: unknown) {
    // Unavailable browser probe skips cleanly.
  }
  return findings
}

async function readFacilityMaintenanceSignals(ctx: Context, now: Date): Promise<readonly DefaultMaintenanceSignal[]> {
  const host: OptionalProactiveHostContext = ctx
  const signals: DefaultMaintenanceSignal[] = []
  const routines = host.get('cuaRoutines')
  if (routines !== undefined && typeof routines.listDue === 'function') {
    try {
      const due = routines.listDue(now)
      for (const routine of due) {
        if (routine.zeroToken !== false && typeof routines.runZeroToken === 'function') {
          try {
            const outcome = await routines.runZeroToken(routine.id)
            if (outcome !== undefined) {
              signals.push({
                id: `routine:${routine.id}`,
                summary: outcome.summary ?? `Compiled routine '${routine.name}' ${outcome.ok ? 'completed' : 'needs attention'}`,
              })
            }
          } catch (_error: unknown) {
            signals.push({
              id: `routine-err:${routine.id}`,
              summary: `Compiled routine '${routine.name}' failed during zero-token maintenance`,
            })
          }
        } else {
          signals.push({
            id: `routine-due:${routine.id}`,
            summary: `Routine '${routine.name}' is due for scheduled maintenance`,
          })
        }
      }
    } catch (_error: unknown) {
      // Unavailable routine registry skips maintenance execution cleanly.
    }
  }
  return signals
}

function collectWorkspaceDreamFindings(ctx: Context): readonly DreamContextFinding[] {
  const host: OptionalProactiveHostContext = ctx
  const findings: DreamContextFinding[] = []
  const inbox = readPendingInboxItems(ctx)
  for (const item of inbox.slice(0, 4)) {
    findings.push({
      source: `inbox:${item.id}`,
      finding: `Pending ${item.kind}: ${item.title}`,
    })
  }
  const registry = host.get('spaceRegistry')
  const domain = host.get('workspaceDomain')
  if (registry !== undefined && domain !== undefined && typeof registry.listSpaces === 'function' && typeof domain.query === 'function') {
    try {
      const spaces = registry.listSpaces().filter(space => !space.archived && !space.deleted)
      for (const space of spaces.slice(0, 2)) {
        const members = registry.listMembers?.(space.id) ?? []
        const owner = members.find(member => member.status === 'active' && member.role === 'owner') ?? members.find(member => member.status === 'active')
        if (owner === undefined) continue
        const actor = { kind: 'human' as const, id: owner.principalId, spaceId: space.id }
        for (const kind of ['task', 'goal', 'project', 'doc'] as const) {
          try {
            const page = domain.query(kind, {}, actor)
            const items = (page.items ?? []).filter(entry => entry['trashed'] !== true && entry['archived'] !== true)
            if (items.length > 0) {
              const titles = items
                .slice(0, 3)
                .map(entry => typeof entry['title'] === 'string' ? entry['title'] : typeof entry['name'] === 'string' ? entry['name'] : '')
                .filter(Boolean)
              findings.push({
                source: `space:${space.id}:${kind}`,
                finding: `Workspace ${kind}s (${items.length}): ${titles.join(', ') || `${items.length} active`}`,
              })
            }
          } catch (_error: unknown) {
            // Unregistered entity kind in this workspace is skipped cleanly.
          }
        }
      }
    } catch (_error: unknown) {
      // Unavailable workspace domain skips entity inspection safely.
    }
  }
  return findings
}

function createOptionalLlmSynthesizer(ctx: Context): IcebreakerSynthesizer {
  return async ({ notes, thoughts, highlights }) => {
    const host: OptionalProactiveHostContext = ctx
    const llm = host.get('llm')
    if (llm === undefined || typeof llm.complete !== 'function') return undefined
    if (typeof llm.listProviders === 'function' && llm.listProviders().length === 0) return undefined
    const promptLines = [
      'Summarize the following read-only workspace exploration notes and thoughts into a concise 1-2 sentence check-in.',
      'Return JSON: {"title":"...","summary":"..."}',
      ...highlights.slice(0, 6).map(line => `- ${line}`),
      ...notes.slice(0, 2).map(note => `Note (${note.topic}): ${note.summary}`),
      ...thoughts.slice(0, 2).map(thought => `Thought (${thought.topic}): ${thought.summary}`),
    ]
    const response = await llm.complete({
      messages: [
        { role: 'system', content: 'You are a concise workspace assistant producing brief proactive check-ins.' },
        { role: 'user', content: promptLines.join('\n') },
      ],
      maxTokens: 200,
    })
    const rawText = response.text
      ?? response.content?.flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('')
      ?? ''
    const trimmed = rawText.trim()
    if (trimmed === '') return undefined
    try {
      const parsed = JSON.parse(trimmed) as { readonly title?: unknown; readonly summary?: unknown }
      if (typeof parsed.summary === 'string' && parsed.summary.trim() !== '') {
        return {
          title: typeof parsed.title === 'string' && parsed.title.trim() !== '' ? parsed.title.trim() : (notes[0]?.topic ?? 'Workspace Check-In'),
          summary: parsed.summary.trim(),
        }
      }
    } catch (_error: unknown) {
      // Plain text LLM response falls back to using the text directly as summary.
    }
    return {
      title: notes[0]?.topic ?? thoughts[0]?.topic ?? 'Workspace Check-In',
      summary: trimmed.slice(0, 240),
    }
  }
}

async function deliverIcebreakerCard(ctx: Context, card: IcebreakerCard): Promise<void> {
  const host: OptionalProactiveHostContext = ctx
  const inbox = host.get('humanInbox')
  if (inbox === undefined || typeof inbox.post !== 'function') return
  const registry = host.get('spaceRegistry')
  const recipients: string[] = []
  if (registry !== undefined && typeof registry.listSpaces === 'function' && typeof registry.listMembers === 'function') {
    for (const space of registry.listSpaces()) {
      if (space.archived || space.deleted) continue
      const owner = registry.listMembers(space.id).find(member => member.status === 'active' && member.role === 'owner')
      if (owner !== undefined && !recipients.includes(owner.principalId)) recipients.push(owner.principalId)
    }
  }
  const to = recipients.length > 0 ? recipients : ['$local']
  const body = card.highlights.length > 0
    ? `${card.summary}\n\n${card.highlights.map(line => `- ${line}`).join('\n')}`
    : card.summary
  await inbox.post({
    kind: 'brief',
    to,
    from: { kind: 'agent', resident: ctx.residents.list()[0]?.id ?? ('personal' as ResidentId) },
    title: card.title,
    body,
    basis: { trigger: `dreamer-icebreaker:${card.id}` },
    section: 'notify',
  })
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
      dreamerWorkspaceRoots: config.dreamerWorkspaceRoots,
      dreamerAutoEnabled: config.dreamerAutoEnabled,
      dreamerInitialDelayMs: config.dreamerInitialDelayMs,
      dreamerIntervalMinutes: config.dreamerIntervalMinutes,
      dreamerLlmSynthesizer: createOptionalLlmSynthesizer(ctx),
      onDeliverIcebreaker: card => deliverIcebreakerCard(ctx, card),
      isOpportuneForDelivery: () => {
        const iv = (ctx as OptionalProactiveHostContext).get('intervention')
        return iv?.canInterruptNow?.('$local').allowed ?? true
      },
      readEligibleThoughts: (): readonly ReservoirThoughtPreview[] => {
        const iv = (ctx as OptionalProactiveHostContext).get('intervention')
        return (iv?.listThoughts?.({ limit: 5 }) ?? []).map(item => ({
          id: item.id,
          topic: item.topic,
          summary: item.summary,
          effectiveScore: item.effectiveScore,
        }))
      },
    })
    yield () => { service.dispose() }
    yield ctx.provide('heartbeat', service)
    yield async () => { await service.settled() }
    yield service.registerDreamContextProvider({
      name: 'workspace-entities',
      inspect: () => collectWorkspaceDreamFindings(ctx),
    })
    if (config.enableDefaultAgendas) {
      const builtIns = createDefaultAgendaProviders({
        peekQueuedEvents: resident => service.eventBus.peekQueued(resident),
        listCircuitBreakers: () => service.listCircuitBreakers(),
        listUnconsumedDreamNotes: () => service.listDreamNotes({ includeConsumed: false }),
        listAsyncTasks: () => service.listAsyncTasks(),
        readPendingInbox: () => readPendingInboxItems(ctx),
        readHealthFindings: () => readEnvironmentHealthFindings(ctx),
        readMaintenanceSignals: (_resident, now) => readFacilityMaintenanceSignals(ctx, now),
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
    const interventionRef = hostContext.get('intervention')
    if (interventionRef !== undefined && typeof interventionRef.onChange === 'function') {
      yield interventionRef.onChange(() => {
        const readiness = interventionRef.canInterruptNow?.('$local')
        if (readiness?.presence?.isIdle === true) {
          service.resumeIdleTasks()
        }
      })
    }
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
