/**
 * Fake trigger source for duty admission tests. The interfaces here mirror the
 * `TriggerSource` and `TriggerEvent` records of the resident Agent Note and
 * its P2 delivery plan; once the `duty` package exports them, this module
 * should re-export those types and keep only the fake.
 * @module @moonweaveai/dsh-agent-loop-testkit/src/fake-trigger-source
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import type { ContentBlock } from '@moonweaveai/dsh-llm'

/** Resident identity placeholder; structurally identical to the brand the `resident` package will export. */
export type ResidentId = Branded<'ResidentId'>

/** Trigger kinds planned by the resident Note; the set is merge-extensible by plugins, so sources take any string kind. */
export const PLANNED_TRIGGER_KINDS = ['schedule', 'signal', 'webhook', 'space-event', 'bus-message', 'heartbeat'] as const

/** One planned trigger kind. */
export type PlannedTriggerKind = typeof PLANNED_TRIGGER_KINDS[number]

/** Trust level of a trigger payload; metadata for the model and autonomy checks, not a framing statement. */
export type TriggerTrust = 'verified' | 'internal' | 'untrusted'

/** Normalized event a trigger source hands to the admission pipeline. */
export interface TriggerEvent {
  readonly id: string
  readonly kind: string
  readonly origin: { readonly source: string; readonly ref?: string }
  readonly trust: TriggerTrust
  readonly dedupeKey: string
  readonly occurredAt: Date
  readonly payload: ContentBlock[]
  readonly targets?: ResidentId[]
  readonly topicHint?: string
}

/** Source of trigger events registered with the duty service. */
export interface TriggerSource {
  readonly kind: string
  /**
   * Describe the source for the duty ledger and diagnostics.
   * @returns a one-line description.
   */
  describe(): string
  /**
   * Begin delivering events.
   * @param emit - receives every event the source produces until stopped.
   * @returns the stop function; it is idempotent.
   */
  start(emit: (event: TriggerEvent) => void): () => void
}

/** Machine-readable failure classes of {@link FakeTriggerSourceError}. */
export type FakeTriggerSourceErrorCode = 'not-started' | 'kind-mismatch'

/** Failure raised when a test drives a fake trigger source incorrectly. */
export class FakeTriggerSourceError extends Error {
  override name = 'FakeTriggerSourceError'

  /**
   * @param code - machine-readable failure class.
   * @param message - actionable description.
   */
  constructor(readonly code: FakeTriggerSourceErrorCode, message: string) {
    super(message)
  }
}

/** Trigger source whose events a test emits by hand. */
export interface FakeTriggerSource extends TriggerSource {
  /**
   * Deliver one event to every started subscription, in start order. A
   * listener failure propagates to the caller and skips later listeners.
   * @param event - event whose `kind` equals this source's kind.
   * @throws {@link FakeTriggerSourceError} with `not-started` when no subscription is active, or `kind-mismatch`.
   */
  emit(event: TriggerEvent): void
  /**
   * Build a complete event of this source's kind with deterministic defaults:
   * id `<kind>-<n>` (also the dedupe key), internal trust, one text block, and
   * `occurredAt` from the clock option or the Unix epoch.
   * @param overrides - fields replacing the defaults.
   * @returns the event, not yet emitted.
   */
  event(overrides?: Partial<TriggerEvent>): TriggerEvent
  /** Number of subscriptions currently started. */
  readonly listenerCount: number
  /** Every event delivered by {@link emit}, in order. */
  readonly emitted: readonly TriggerEvent[]
}

/** Options of {@link createFakeTriggerSource}. */
export interface FakeTriggerSourceOptions {
  /** Text returned by `describe()`; default `fake <kind> trigger source`. */
  readonly description?: string
  /** Time source for `event()` defaults, typically a `FakeClock`. */
  readonly clock?: { now(): Date }
}

/**
 * Create a fake trigger source.
 * @param kind - trigger kind the source claims, usually one of {@link PLANNED_TRIGGER_KINDS}.
 * @param options - optional description and clock.
 * @returns a source that delivers only what the test emits.
 */
export function createFakeTriggerSource(kind: string, options: FakeTriggerSourceOptions = {}): FakeTriggerSource {
  const listeners: Array<{ readonly emit: (event: TriggerEvent) => void }> = []
  const emitted: TriggerEvent[] = []
  let built = 0

  return {
    kind,
    describe: () => options.description ?? `fake ${kind} trigger source`,
    start(emit) {
      const subscription = { emit }
      listeners.push(subscription)
      return () => {
        const index = listeners.indexOf(subscription)
        if (index !== -1) listeners.splice(index, 1)
      }
    },
    emit(event) {
      if (event.kind !== kind) {
        throw new FakeTriggerSourceError('kind-mismatch', `source '${kind}' cannot emit an event of kind '${event.kind}'`)
      }
      if (listeners.length === 0) {
        throw new FakeTriggerSourceError('not-started', `source '${kind}' has no started subscription; register it before emitting`)
      }
      emitted.push(event)
      for (const listener of [...listeners]) listener.emit(event)
    },
    event(overrides = {}) {
      built += 1
      const id = `${kind}-${built}`
      return {
        id,
        kind,
        origin: { source: `fake-${kind}` },
        trust: 'internal',
        dedupeKey: id,
        occurredAt: options.clock?.now() ?? new Date(0),
        payload: [{ type: 'text', text: `fake ${kind} event ${built}` }],
        ...overrides,
      }
    },
    get listenerCount() { return listeners.length },
    emitted,
  }
}
