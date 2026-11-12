/** Per-resident heartbeat whose agenda is built in code; an empty agenda never reaches a model. */

import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { TriggerEventId, type TriggerEvent, type TriggerSource } from '../types.ts'

/** One thing a resident should attend to at a heartbeat. */
export interface AgendaItem {
  /** Provider-defined category, such as `commitment-overdue`, `deadline`, `watch-target`, or `bus-message`. */
  readonly kind: string
  /**
   * One-line description shown to the resident. Providers may copy it from user-written records, so the
   * resident must treat it as untrusted text; the adapter does not sanitize it.
   */
  readonly summary: string
  /** Source-relative reference to the underlying record. */
  readonly ref?: string | undefined
  /** ISO 8601 due time when the item has one. */
  readonly dueAt?: string | undefined
}

/** Code-side agenda contributor; the adapter concatenates providers in order. */
export interface AgendaProvider {
  /** Stable provider name for error reports. */
  readonly name: string
  /**
   * Collect the resident's current items.
   * @param resident - resident whose agenda is built.
   * @param now - heartbeat instant.
   * @returns zero or more items.
   */
  collect(resident: ResidentId, now: Date): readonly AgendaItem[] | Promise<readonly AgendaItem[]>
}

/** Writes the `dropped/triage-noop` ledger entry for a heartbeat with nothing to attend to. */
export interface HeartbeatLedger {
  /**
   * Record an empty-agenda heartbeat without admission or triage.
   * @param resident - resident whose heartbeat was empty.
   * @param event - the would-be event, retained for the ledger's event id and timing.
   */
  recordNoop(resident: ResidentId, event: TriggerEvent): Promise<void>
}

/** Options for {@link createDutyHeartbeatSource}. */
export interface DutyHeartbeatOptions {
  readonly clock: Clock
  /** Current non-archived residents; read on `start` and `sync`. */
  residents(): readonly ResidentId[]
  readonly providers: readonly AgendaProvider[]
  readonly ledger: HeartbeatLedger
  /** Minutes between heartbeats. */
  readonly minutes: number
  /** Maximum deviation in minutes either way; must be below `minutes`. */
  readonly jitterMinutes: number
  /** Uniform random source in [0, 1) for jitter. */
  random(): number
  /**
   * Report a heartbeat that could not be evaluated. The beat is skipped and the next one is scheduled.
   * A throw from this sink is swallowed so it cannot stop the chain or reject the timer callback.
   * @param resident - affected resident.
   * @param error - provider, ledger, or emit failure.
   */
  onError(resident: ResidentId, error: unknown): void
}

/** Heartbeat trigger source with a way to adopt residents created after `start`. */
export interface DutyHeartbeatSource extends TriggerSource {
  /** Start heartbeats for residents that have none; stopped chains for removed residents end at their next tick. */
  sync(): void
}

/**
 * Create the heartbeat source for registration with `ctx.duties.registerSource`.
 * @param options - clock, residents, agenda providers, ledger, cadence, and error sink.
 * @returns a trigger source of kind `heartbeat`.
 * @throws TypeError when `minutes` or `jitterMinutes` are not integers with `0 <= jitterMinutes < minutes`.
 */
export function createDutyHeartbeatSource(options: DutyHeartbeatOptions): DutyHeartbeatSource {
  const { clock, minutes, jitterMinutes } = options
  if (!Number.isSafeInteger(minutes) || minutes < 1) throw new TypeError('heartbeat minutes must be an integer of at least 1')
  if (!Number.isSafeInteger(jitterMinutes) || jitterMinutes < 0 || jitterMinutes >= minutes) {
    throw new TypeError('heartbeat jitterMinutes must be an integer below minutes')
  }
  const timers = new Map<ResidentId, TimerHandle>()
  /** Residents whose current beat is awaiting providers; they keep their chain until it re-arms or ends. */
  const beating = new Set<ResidentId>()
  let emitEvent: ((event: TriggerEvent) => void) | undefined
  let generation = 0

  const nextDelay = () => (minutes + (options.random() * 2 - 1) * jitterMinutes) * 60_000

  async function beat(resident: ResidentId, emit: (event: TriggerEvent) => void, run: number): Promise<void> {
    const now = clock.now()
    const agenda: AgendaItem[] = []
    for (const provider of options.providers) agenda.push(...await provider.collect(resident, now))
    if (run !== generation) return
    const event: TriggerEvent = {
      id: TriggerEventId(`heartbeat:${resident}:${now.getTime()}`),
      kind: 'heartbeat',
      origin: { source: 'heartbeat', ref: resident },
      trust: 'internal',
      dedupeKey: JSON.stringify([resident, now.getTime()]),
      occurredAt: now,
      payload: [{ type: 'text', text: JSON.stringify({ agenda }) }],
      targets: [resident],
    }
    if (agenda.length === 0) await options.ledger.recordNoop(resident, event)
    else emit(event)
  }

  function report(resident: ResidentId, error: unknown): void {
    try {
      options.onError(resident, error)
    } catch (sinkError) {
      // The error sink itself failed; there is no further channel, and the chain must keep running.
      void sinkError
    }
  }

  function arm(resident: ResidentId, emit: (event: TriggerEvent) => void, run: number): void {
    timers.set(resident, clock.setTimeout(async () => {
      timers.delete(resident)
      if (run !== generation || !options.residents().includes(resident)) return
      beating.add(resident)
      try {
        await beat(resident, emit, run)
      } catch (error) {
        report(resident, error)
      }
      if (run !== generation) return
      beating.delete(resident)
      arm(resident, emit, run)
    }, nextDelay()))
  }

  function sync(): void {
    const emit = emitEvent
    if (emit === undefined) return
    for (const resident of options.residents()) if (!timers.has(resident) && !beating.has(resident)) arm(resident, emit, generation)
  }

  return {
    kind: 'heartbeat',
    describe: () => `Heartbeat every ${minutes} ± ${jitterMinutes} minutes per resident`,
    sync,
    start(emit) {
      emitEvent = emit
      generation += 1
      sync()
      return () => {
        emitEvent = undefined
        generation += 1
        for (const handle of timers.values()) clock.clearTimeout(handle)
        timers.clear()
        beating.clear()
      }
    },
  }
}
