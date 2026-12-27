/** Per-resident heartbeat whose agenda is built in code; an empty agenda never reaches a model. */

import type { ContentBlock } from '@moonweaveai/orsus-llm'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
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

/** Interval and jitter of one resident's heartbeat. */
export interface HeartbeatCadence {
  /** Minutes between heartbeats; an integer of at least 1. */
  readonly minutes: number
  /** Maximum deviation in minutes either way; an integer below `minutes`. */
  readonly jitterMinutes: number
}

/** Whether a resident's beat may build its agenda now. */
export type HeartbeatGateVerdict =
  | { readonly run: true }
  | {
    readonly run: false
    /** Minutes until the next attempt. Omit it to wait for the resident's regular interval. */
    readonly retryInMinutes?: number | undefined
  }

/** Options for {@link createDutyHeartbeatSource}. */
export interface DutyHeartbeatOptions {
  readonly clock: Clock
  /** Current non-archived residents; read on `start` and `sync`. */
  residents(): readonly ResidentId[]
  readonly providers: readonly AgendaProvider[]
  readonly ledger: HeartbeatLedger
  /** Minutes between heartbeats of a resident that `cadence` does not cover. */
  readonly minutes: number
  /** Maximum deviation in minutes either way; must be below `minutes`. */
  readonly jitterMinutes: number
  /**
   * Cadence of one resident, read each time the next beat is armed. Omit it to give every resident `minutes` and `jitterMinutes`.
   * @param resident - resident whose next beat is armed.
   * @returns the resident's cadence, or `undefined` to end its chain until the next `sync`.
   */
  cadence?(resident: ResidentId): HeartbeatCadence | undefined
  /**
   * Decide before the agenda is built whether this beat runs. A skipped beat builds no agenda, writes no ledger entry,
   * and emits no event. A throw is reported to `onError` and skips the beat.
   * @param resident - resident that beats.
   * @param now - beat instant.
   * @returns whether to run, and when to retry a skipped beat.
   */
  gate?(resident: ResidentId, now: Date): HeartbeatGateVerdict | Promise<HeartbeatGateVerdict>
  /**
   * Render the payload of a non-empty beat. Omit it to carry the agenda as JSON text.
   * @param resident - resident that beats.
   * @param agenda - items in provider order.
   * @param now - beat instant.
   * @returns payload blocks of the trigger event.
   */
  compose?(resident: ResidentId, agenda: readonly AgendaItem[], now: Date): readonly ContentBlock[] | Promise<readonly ContentBlock[]>
  /** Topic hint of every event, for duties whose topic key template reads `{topicHint}`. */
  readonly topicHint?: string | undefined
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
  /**
   * Drop the armed wait of one resident and arm again from its current cadence. A beat in progress re-arms itself.
   * @param resident - resident whose cadence changed.
   */
  restart(resident: ResidentId): void
}

/**
 * Create the heartbeat source for registration with `ctx.duties.registerSource`.
 * @param options - clock, residents, agenda providers, ledger, cadence, and error sink.
 * @returns a trigger source of kind `heartbeat`.
 * @throws TypeError when `minutes` or `jitterMinutes` are not integers with `0 <= jitterMinutes < minutes`.
 */
export function createDutyHeartbeatSource(options: DutyHeartbeatOptions): DutyHeartbeatSource {
  const { clock, minutes, jitterMinutes } = options
  const fallback = checkedCadence({ minutes, jitterMinutes })
  const timers = new Map<ResidentId, TimerHandle>()
  /** Residents whose current beat is awaiting providers; they keep their chain until it re-arms or ends. */
  const beating = new Set<ResidentId>()
  let emitEvent: ((event: TriggerEvent) => void) | undefined
  let generation = 0

  /** Delay to the next regular beat, or `undefined` when the resident's chain ends. */
  const regularDelay = (resident: ResidentId): number | undefined => {
    const cadence = options.cadence === undefined ? fallback : options.cadence(resident)
    if (cadence === undefined) return undefined
    const checked = checkedCadence(cadence)
    return (checked.minutes + (options.random() * 2 - 1) * checked.jitterMinutes) * 60_000
  }

  /** Run one beat; resolves to the retry delay in milliseconds of a gated beat that asked for one, otherwise `undefined`. */
  async function beat(resident: ResidentId, emit: (event: TriggerEvent) => void, run: number): Promise<number | undefined> {
    const now = clock.now()
    if (options.gate !== undefined) {
      const verdict = await options.gate(resident, now)
      if (run !== generation) return undefined
      if (!verdict.run) return verdict.retryInMinutes === undefined ? undefined : verdict.retryInMinutes * 60_000
    }
    const agenda: AgendaItem[] = []
    for (const provider of options.providers) agenda.push(...await provider.collect(resident, now))
    if (run !== generation) return undefined
    const payload = agenda.length === 0 || options.compose === undefined
      ? [{ type: 'text', text: JSON.stringify({ agenda }) } satisfies ContentBlock]
      : await options.compose(resident, agenda, now)
    if (run !== generation) return undefined
    const event: TriggerEvent = {
      id: TriggerEventId(`heartbeat:${resident}:${now.getTime()}`),
      kind: 'heartbeat',
      origin: { source: 'heartbeat', ref: resident },
      trust: 'internal',
      dedupeKey: JSON.stringify([resident, now.getTime()]),
      occurredAt: now,
      payload,
      targets: [resident],
      ...options.topicHint === undefined ? {} : { topicHint: options.topicHint },
    }
    if (agenda.length === 0) await options.ledger.recordNoop(resident, event)
    else emit(event)
    return undefined
  }

  function report(resident: ResidentId, error: unknown): void {
    try {
      options.onError(resident, error)
    } catch (sinkError) {
      // The error sink itself failed; there is no further channel, and the chain must keep running.
      void sinkError
    }
  }

  function arm(resident: ResidentId, emit: (event: TriggerEvent) => void, run: number, retryMs?: number): void {
    let delay = retryMs
    if (delay === undefined) {
      try {
        delay = regularDelay(resident)
      } catch (error) {
        report(resident, error)
        return
      }
      if (delay === undefined) return
    }
    timers.set(resident, clock.setTimeout(async () => {
      timers.delete(resident)
      if (run !== generation || !options.residents().includes(resident)) return
      beating.add(resident)
      let retry: number | undefined
      try {
        retry = await beat(resident, emit, run)
      } catch (error) {
        report(resident, error)
      }
      if (run !== generation) return
      beating.delete(resident)
      arm(resident, emit, run, retry)
    }, delay))
  }

  function sync(): void {
    const emit = emitEvent
    if (emit === undefined) return
    for (const resident of options.residents()) if (!timers.has(resident) && !beating.has(resident)) arm(resident, emit, generation)
  }

  return {
    kind: 'heartbeat',
    describe: () => `Heartbeat every ${minutes} ± ${jitterMinutes} minutes per resident${options.cadence === undefined ? '' : ' unless a resident sets its own cadence'}`,
    sync,
    restart(resident) {
      const handle = timers.get(resident)
      if (handle === undefined) return
      clock.clearTimeout(handle)
      timers.delete(resident)
      sync()
    },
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

/**
 * Validate a cadence.
 * @param cadence - interval and jitter to check.
 * @returns the same cadence.
 * @throws TypeError when `minutes` is not an integer of at least 1, or `jitterMinutes` is not an integer in `[0, minutes)`.
 */
function checkedCadence(cadence: HeartbeatCadence): HeartbeatCadence {
  const { minutes, jitterMinutes } = cadence
  if (!Number.isSafeInteger(minutes) || minutes < 1) throw new TypeError('heartbeat minutes must be an integer of at least 1')
  if (!Number.isSafeInteger(jitterMinutes) || jitterMinutes < 0 || jitterMinutes >= minutes) {
    throw new TypeError('heartbeat jitterMinutes must be an integer below minutes')
  }
  return cadence
}
