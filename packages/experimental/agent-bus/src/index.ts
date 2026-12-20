/**
 * Agent bus for resident, circle, and human envelopes, provided as `ctx.agentBus`.
 * @module @moonweaveai/orsus-experimental-agent-bus
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type { SessionEvent } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-experimental-org'
import type {} from '@moonweaveai/orsus-experimental-human-inbox'
import { BusError } from './errors.ts'
import { orgBusDirectory } from './org-directory.ts'
import { busEnvelopeDomainSpec, busThreadDomainSpec } from './schema.ts'
import { AgentBus } from './service.ts'
import type { A2aPeerClient } from './a2a.ts'
import type { AgentBusService, BusLimits, BusSessionRef } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './a2a.ts'
export * from './a2a-http.ts'
export { dedupeMembers, frameEnvelope, frameJson, memberKey, publicMember, unicodeEscape } from './frame.ts'
export { billableTokens } from './tokens.ts'
export { deliverToAgent } from './deliver.ts'
export { orgBusDirectory } from './org-directory.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Envelopes between residents, circles, and humans. */
    agentBus: AgentBusService
    /** Optional outbound A2A v1.0 peer client consumed by automations and hosts. */
    a2aPeers?: A2aPeerClient
  }
}

/** Cordis plugin name. */
export const name = 'agent-bus'

/** Cordis injected services. */
export const inject = ['storageDomain', 'residents', 'humanInbox']

/** Configuration of the agent bus. Misconfiguration fails when the loader reads it. */
export interface Config extends BusLimits {}

/** Config input as written in cordis.yml. Absent fields take the defaults. */
export type ConfigInput = Partial<Config>

/** Default maximum agent-to-agent handoff hop count shared across agent-bus and space-chat. */
export const DEFAULT_MAX_HOP = 6

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  maxHop: z.number().step(1).min(1).default(DEFAULT_MAX_HOP),
  perThreadTokenBudget: z.number().step(1).min(1).default(200_000),
  perPairMessagesPerHour: z.number().step(1).min(1).default(30),
})

/**
 * Reject a config the loader did not validate.
 * @param config - limits the plugin will enforce.
 * @throws BusError `config-invalid` when a limit is not a positive integer.
 */
export function assertBusConfig(config: BusLimits): void {
  assertPositiveInteger('maxHop', config.maxHop)
  assertPositiveInteger('perThreadTokenBudget', config.perThreadTokenBudget)
  assertPositiveInteger('perPairMessagesPerHour', config.perPairMessagesPerHour)
}

/** Failed session observation retained for ordered replay recovery. */
export interface SessionEventGap {
  readonly session: BusSessionRef
  readonly event: SessionEvent
  readonly error: unknown
}

/** Per-session FIFO event watcher that retains failed observations for replay recovery. */
export interface OrderedSessionEventWatcher {
  /** Enqueue one committed session event in FIFO order for its session. */
  enqueue(session: BusSessionRef, event: SessionEvent): void
  /** Return retained failed observations in arrival order. */
  gaps(): readonly SessionEventGap[]
  /** Replay retained failed observations in order, keeping only items that still fail. */
  replayGaps(): Promise<number>
  /** Wait for all currently queued observations to settle. */
  drain(): Promise<void>
  /** Clear pending queue handles and retained gap entries during plugin disposal. */
  clear(): void
}

const MAX_RETAINED_EVENT_GAPS = 1000

/** Controls a keyed FIFO retry queue that retains failed items up to a bounded gap limit. */
export interface OrderedRetryQueue<TItem, TGap> {
  /**
   * Append `item` to the FIFO tail for `key`.
   * @param key - partition key whose items run serially.
   * @param item - work item passed to the queue handler.
   */
  enqueue(key: string, item: TItem): void
  /** Return retained failure gaps in arrival order. */
  gaps(): readonly TGap[]
  /** Replay retained failure gaps in order, keeping only items that still fail. */
  replayGaps(): Promise<number>
  /** Wait for all currently queued items to settle. */
  drain(): Promise<void>
  /** Clear pending queue handles and retained gap entries during disposal. */
  clear(): void
}

/**
 * Create a per-key FIFO retry queue that retains failed observations for bounded replay.
 * @param run - async handler executed serially per key.
 * @param toGap - builds a retained gap entry from a failed item and its thrown error.
 * @param itemOf - extracts the item to retry from a retained gap entry.
 * @param report - receives each rejected handler error.
 * @param maxGaps - maximum retained failure gaps before dropping the oldest entry.
 * @returns ordered retry queue handle.
 */
export function createOrderedRetryQueue<TItem, TGap>(
  run: (item: TItem) => Promise<void>,
  toGap: (item: TItem, error: unknown) => TGap,
  itemOf: (gap: TGap) => TItem,
  report: (error: unknown) => void,
  maxGaps: number,
): OrderedRetryQueue<TItem, TGap> {
  const tails = new Map<string, Promise<void>>()
  const retained: TGap[] = []
  const recordGap = (gap: TGap): void => {
    retained.push(gap)
    if (retained.length > maxGaps) retained.shift()
  }
  const runOne = async (item: TItem): Promise<void> => {
    try {
      await run(item)
    } catch (error: unknown) {
      recordGap(toGap(item, error))
      report(error)
    }
  }
  return {
    enqueue(key, item) {
      const prev = tails.get(key) ?? Promise.resolve()
      const next = prev.then(() => runOne(item))
      tails.set(key, next)
      void next.finally(() => {
        if (tails.get(key) === next) tails.delete(key)
      })
    },
    gaps: () => [...retained],
    async replayGaps(): Promise<number> {
      const snapshot = retained.splice(0, retained.length)
      let replayed = 0
      for (const gap of snapshot) {
        const item = itemOf(gap)
        try {
          await run(item)
          replayed += 1
        } catch (error: unknown) {
          recordGap(toGap(item, error))
          report(error)
        }
      }
      return replayed
    },
    async drain(): Promise<void> {
      await Promise.allSettled([...tails.values()])
    },
    clear(): void {
      tails.clear()
      retained.length = 0
    },
  }
}

/**
 * Create a per-session FIFO watcher over `observe` so concurrent session events never run out of order
 * and rejected observations remain replayable instead of vanishing silently.
 * @param observe - async bus observation handler.
 * @param report - receives each rejected observation error.
 * @param maxGaps - maximum retained failure gaps before dropping the oldest entry.
 * @returns ordered watcher handle.
 */
export function createOrderedSessionEventWatcher(
  observe: (session: BusSessionRef, event: SessionEvent) => Promise<void>,
  report: (error: unknown) => void,
  maxGaps = MAX_RETAINED_EVENT_GAPS,
): OrderedSessionEventWatcher {
  const queue = createOrderedRetryQueue<{ readonly session: BusSessionRef; readonly event: SessionEvent }, SessionEventGap>(
    ({ session, event }) => observe(session, event),
    ({ session, event }, error) => ({ session, event, error }),
    gap => ({ session: gap.session, event: gap.event }),
    report,
    maxGaps,
  )
  return {
    enqueue: (session, event) => { queue.enqueue(String(session.id), { session, event }) },
    gaps: () => queue.gaps(),
    replayGaps: () => queue.replayGaps(),
    drain: () => queue.drain(),
    clear: () => { queue.clear() },
  }
}

/**
 * Run one session observation and report a rejection.
 * The plugin registers this on `session/event`. A rejection does not undo the committed event.
 * @param observe - bus observation.
 * @param session - session that appended the event.
 * @param event - the appended event.
 * @param report - receives a rejected observation.
 */
export function watchSessionEvent(
  observe: (session: BusSessionRef, event: SessionEvent) => Promise<void>,
  session: BusSessionRef,
  event: SessionEvent,
  report: (error: unknown) => void,
): void {
  void observe(session, event).catch((error: unknown) => {
    report(error)
  })
}

/** Same-process dependencies for a bus plugin with a test clock or id source. */
export interface AgentBusPluginOptions {
  /** Clock for timestamps and the pair-rate window. */
  readonly clock: Clock
  /** Id source. The service prefixes thread and envelope ids. Defaults to a random UUID. */
  readonly createId?: () => string
}

/** Cordis plugin structure for the agent bus. */
export interface AgentBusPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build an agent-bus plugin over an explicit clock. The module itself uses `systemClock`.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createAgentBusPlugin(options: AgentBusPluginOptions): AgentBusPlugin {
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
 * Start the agent bus with the system clock.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

function assertPositiveInteger(field: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new BusError('config-invalid', `${field} must be a positive integer.`)
  }
}

async function start(ctx: Context, config: Config, options: AgentBusPluginOptions): Promise<void> {
  assertBusConfig(config)
  const threads = await ctx.storageDomain.open(busThreadDomainSpec)
  const envelopes = await ctx.storageDomain.open(busEnvelopeDomainSpec)
  const bus = new AgentBus(
    threads,
    envelopes,
    ctx.residents,
    ctx.humanInbox,
    ctx.get('residentBindings'),
    options.clock,
    config,
    options.createId ?? randomUUID,
    (error) => { ctx.logger.error(error) },
  )
  const directory = ctx.inject(['org'], (scope) => {
    scope.effect(() => bus.registerDirectory(orgBusDirectory(scope.org)), 'agent-bus.org-directory')
  })
  const watcher = createOrderedSessionEventWatcher(
    (item, recorded) => bus.observe(item, recorded),
    (error) => { ctx.logger.error(error) },
  )
  ctx.effect(function* () {
    yield () => threads.close()
    yield () => envelopes.close()
    yield ctx.on('session/event', (session, event) => {
      watcher.enqueue(session, event)
    })
    yield ctx.provide('agentBus', bus)
    yield () => {
      watcher.clear()
      bus.stop()
    }
    yield () => { void directory.dispose() }
  }, 'agent-bus.service')
}
