/**
 * Unified multi-source proactive event bus handling messages, heartbeats, crons, hooks, and webhooks
 * through a single typed queue with deduplication, priority ordering, and source lifecycle management.
 * @module @moonweaveai/orsus-experimental-heartbeat/event-bus
 */

import { randomUUID } from 'node:crypto'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { HeartbeatError } from './errors.ts'
import { ProactiveEventId } from './ids.ts'

/** Origin family of a proactive event entering the unified heartbeat bus. */
export const PROACTIVE_EVENT_SOURCES = ['message', 'heartbeat', 'cron', 'hook', 'webhook'] as const

/** One origin family of a {@link ProactiveEvent}. */
export type ProactiveEventSourceKind = (typeof PROACTIVE_EVENT_SOURCES)[number]

/** Priority levels ordered from lowest to highest urgency. */
export const PROACTIVE_EVENT_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const

/** Priority level of a {@link ProactiveEvent}. */
export type ProactiveEventPriority = (typeof PROACTIVE_EVENT_PRIORITIES)[number]

/** Lifecycle state of a proactive event. */
export type ProactiveEventStatus = 'queued' | 'dispatched' | 'suppressed' | 'failed'

/** Input accepted by {@link ProactiveEventBus.enqueueEvent}. */
export interface ProactiveEventInput {
  /** Which intake family produced the event. */
  readonly source: ProactiveEventSourceKind
  /** Stable producer label (for example `telegram`, `github-webhook`, `daily-cron`). */
  readonly sourceName: string
  /** Machine-readable event category (for example `channel-inbound`, `cron-due`, `workspace-hook`). */
  readonly kind: string
  /** Concise human-readable description shown to agenda builders and telemetry feeds. */
  readonly summary: string
  /** Priority level; defaults to `normal`. */
  readonly priority?: ProactiveEventPriority | undefined
  /** Optional target resident; omitted events target the active personal proactive workspace. */
  readonly residentId?: ResidentId | undefined
  /** Optional deduplication key; duplicate keys inside the dedupe window are suppressed cleanly. */
  readonly dedupeKey?: string | undefined
  /** Optional structured JSON-safe metadata carried with the event. */
  readonly payload?: Readonly<Record<string, unknown>> | undefined
  /** Optional occurrence time in epoch milliseconds; defaults to the current clock reading. */
  readonly occurredAt?: number | undefined
}

/** Normalized proactive event stored in the unified queue and recent-event history. */
export interface ProactiveEvent {
  readonly id: ProactiveEventId
  readonly source: ProactiveEventSourceKind
  readonly sourceName: string
  readonly kind: string
  readonly summary: string
  readonly priority: ProactiveEventPriority
  readonly residentId?: ResidentId | undefined
  readonly dedupeKey?: string | undefined
  readonly payload?: Readonly<Record<string, unknown>> | undefined
  /** Epoch milliseconds when the underlying event occurred. */
  readonly occurredAt: number
  /** Epoch milliseconds when the bus accepted the event. */
  readonly receivedAt: number
  /** Epoch milliseconds when the event left the queue. */
  readonly processedAt?: number | undefined
  readonly status: ProactiveEventStatus
  /** Machine-readable reason when suppressed or failed. */
  readonly reason?: string | undefined
}

/** Filter accepted by {@link ProactiveEventBus.listRecentEvents}. */
export interface ProactiveEventQuery {
  readonly source?: ProactiveEventSourceKind | undefined
  readonly residentId?: ResidentId | undefined
  readonly status?: ProactiveEventStatus | undefined
  /** Maximum number of events returned; defaults to 50. */
  readonly limit?: number | undefined
}

/** Producer registered onto the proactive event bus via {@link ProactiveEventBus.registerEventSource}. */
export interface ProactiveEventSource {
  /** Stable producer identifier. */
  readonly name: string
  /** Intake family this producer belongs to. */
  readonly kind: ProactiveEventSourceKind
  /**
   * Begin producing events into `emit`.
   * @param emit - submits one event into the unified proactive bus.
   * @returns a disposer stopping the producer.
   */
  start(emit: (input: ProactiveEventInput) => Promise<ProactiveEvent>): () => void
}

/** Configuration bounds for {@link ProactiveEventBus}. */
export interface ProactiveEventBusOptions {
  readonly clock: Clock
  /** Maximum historical events retained in memory. */
  readonly maxHistory: number
  /** Deduplication window in milliseconds for identical `dedupeKey` values. */
  readonly dedupeWindowMs: number
  /** Optional sink notified whenever the queue or history changes. */
  readonly onChange?: (() => void) | undefined
  /** Optional error sink for asynchronous source emission failures. */
  readonly onSourceError?: ((sourceName: string, error: unknown) => void) | undefined
}

const PRIORITY_RANK: Readonly<Record<ProactiveEventPriority, number>> = {
  low: 0,
  normal: 1,
  high: 2,
  urgent: 3,
}

const DEFAULT_LIMIT = 50

/** Unified multi-source proactive event queue backing `ctx.heartbeat`. */
export class ProactiveEventBus {
  private readonly history: ProactiveEvent[] = []
  private readonly queued = new Map<ProactiveEventId, ProactiveEvent>()
  private readonly dedupeSeen = new Map<string, number>()
  private readonly sources = new Map<ProactiveEventSource, () => void>()

  /** @param options - clock, retention ceiling, dedupe window, and change notification hooks. */
  constructor(private readonly options: ProactiveEventBusOptions) {}

  /**
   * Validate, deduplicate, and enqueue one proactive event.
   * @param input - incoming event from a message, heartbeat, cron, hook, or webhook producer.
   * @returns the normalized event record (`queued`, or `suppressed` if deduplicated).
   * @throws HeartbeatError `HEARTBEAT_INVALID_EVENT` when required fields are blank or invalid.
   */
  enqueueEvent(input: ProactiveEventInput): Promise<ProactiveEvent> {
    if (!PROACTIVE_EVENT_SOURCES.includes(input.source)) {
      throw new HeartbeatError(`proactive event source '${String(input.source)}' is unsupported`, 'HEARTBEAT_INVALID_EVENT')
    }
    const sourceName = input.sourceName.trim()
    const kind = input.kind.trim()
    const summary = input.summary.trim()
    if (sourceName === '' || kind === '' || summary === '') {
      throw new HeartbeatError('proactive event requires non-empty sourceName, kind, and summary', 'HEARTBEAT_INVALID_EVENT')
    }
    const priority = input.priority ?? 'normal'
    if (!PROACTIVE_EVENT_PRIORITIES.includes(priority)) {
      throw new HeartbeatError(`proactive event priority '${String(priority)}' is unsupported`, 'HEARTBEAT_INVALID_EVENT')
    }
    const now = this.options.clock.now().getTime()
    const occurredAt = input.occurredAt ?? now
    if (!Number.isFinite(occurredAt) || occurredAt < 0) {
      throw new HeartbeatError('proactive event occurredAt must be a nonnegative finite timestamp', 'HEARTBEAT_INVALID_EVENT')
    }
    this.pruneDedupe(now)
    const dedupeKey = input.dedupeKey?.trim() === '' ? undefined : input.dedupeKey?.trim()
    const scopedDedupe = dedupeKey === undefined ? undefined : `${input.source}:${sourceName}:${input.residentId ?? '*'}:${dedupeKey}`
    const duplicate = scopedDedupe !== undefined && this.dedupeSeen.has(scopedDedupe)
    const id = ProactiveEventId(`pevt:${now}:${randomUUID()}`)
    const record: ProactiveEvent = {
      id,
      source: input.source,
      sourceName,
      kind,
      summary,
      priority,
      ...(input.residentId === undefined ? {} : { residentId: input.residentId }),
      ...(dedupeKey === undefined ? {} : { dedupeKey }),
      ...(input.payload === undefined ? {} : { payload: input.payload }),
      occurredAt,
      receivedAt: now,
      status: duplicate ? 'suppressed' : 'queued',
      ...(duplicate ? { processedAt: now, reason: 'duplicate' } : {}),
    }
    if (!duplicate) {
      if (scopedDedupe !== undefined) this.dedupeSeen.set(scopedDedupe, now)
      this.queued.set(id, record)
    }
    this.appendHistory(record)
    this.options.onChange?.()
    return Promise.resolve(record)
  }

  /**
   * Start a proactive event producer and route its emitted events through {@link enqueueEvent}.
   * @param source - event source adapter.
   * @returns an idempotent disposer stopping the producer.
   */
  registerEventSource(source: ProactiveEventSource): () => void {
    if (this.sources.has(source)) {
      throw new HeartbeatError(`proactive event source '${source.name}' is already registered`, 'HEARTBEAT_INVALID_EVENT')
    }
    const stop = source.start(async (input) => {
      try {
        return await this.enqueueEvent(input)
      } catch (error: unknown) {
        this.options.onSourceError?.(source.name, error)
        throw error
      }
    })
    this.sources.set(source, stop)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      const stopper = this.sources.get(source)
      if (stopper !== undefined) {
        this.sources.delete(source)
        stopper()
      }
    }
  }

  /**
   * List recent events newest first, optionally filtered by source, resident, or status.
   * @param query - optional filter and limit.
   * @returns matching events newest first.
   */
  listRecentEvents(query: ProactiveEventQuery = {}): readonly ProactiveEvent[] {
    const limit = query.limit ?? DEFAULT_LIMIT
    return this.history
      .filter(event => (query.source === undefined || event.source === query.source)
        && (query.residentId === undefined || event.residentId === query.residentId)
        && (query.status === undefined || event.status === query.status))
      .slice(-limit)
      .reverse()
  }

  /**
   * Peek pending queued events ordered by descending priority, then oldest first.
   * @param residentId - when provided, matches events targeting this resident plus broadcast (untargeted) events.
   * @returns queued events ready for collection.
   */
  peekQueued(residentId?: ResidentId): readonly ProactiveEvent[] {
    return [...this.queued.values()]
      .filter(event => residentId === undefined || event.residentId === undefined || event.residentId === residentId)
      .sort((left, right) => PRIORITY_RANK[right.priority] - PRIORITY_RANK[left.priority] || left.receivedAt - right.receivedAt)
  }

  /**
   * Drain queued events for a cycle and mark them `dispatched` in history.
   * @param residentId - optional resident filter; untargeted events are included.
   * @param limit - maximum number of events to drain.
   * @returns drained events in priority order.
   */
  drainQueued(residentId?: ResidentId, limit: number = DEFAULT_LIMIT): readonly ProactiveEvent[] {
    const selected = this.peekQueued(residentId).slice(0, limit)
    if (selected.length === 0) return []
    const now = this.options.clock.now().getTime()
    const drained: ProactiveEvent[] = []
    for (const event of selected) {
      this.queued.delete(event.id)
      const updated: ProactiveEvent = { ...event, status: 'dispatched', processedAt: now }
      this.replaceInHistory(updated)
      drained.push(updated)
    }
    this.options.onChange?.()
    return drained
  }

  /**
   * Mark a specific event as failed or suppressed.
   * @param id - event id.
   * @param status - terminal status (`suppressed` or `failed`).
   * @param reason - machine-readable cause.
   */
  resolveEvent(id: ProactiveEventId, status: 'dispatched' | 'suppressed' | 'failed', reason?: string): void {
    const now = this.options.clock.now().getTime()
    const existing = this.queued.get(id) ?? this.history.find(entry => entry.id === id)
    if (existing === undefined) return
    this.queued.delete(id)
    const updated: ProactiveEvent = {
      ...existing,
      status,
      processedAt: now,
      ...(reason === undefined ? {} : { reason }),
    }
    this.replaceInHistory(updated)
    this.options.onChange?.()
  }

  /** Stop every registered event source cleanly. */
  dispose(): void {
    for (const stop of [...this.sources.values()]) stop()
    this.sources.clear()
  }

  private pruneDedupe(nowMs: number): void {
    const cutoff = nowMs - this.options.dedupeWindowMs
    for (const [key, at] of this.dedupeSeen) {
      if (at <= cutoff) this.dedupeSeen.delete(key)
    }
  }

  private appendHistory(record: ProactiveEvent): void {
    this.history.push(record)
    while (this.history.length > this.options.maxHistory) this.history.shift()
  }

  private replaceInHistory(updated: ProactiveEvent): void {
    const index = this.history.findIndex(entry => entry.id === updated.id)
    if (index >= 0) this.history[index] = updated
  }
}
