/** Deliver a duty's recurring schedule triggers through Host recurring dispatch. */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { DutyId, ResidentId, TriggerSpec } from '@moonweaveai/cantilune-experimental-resident/types'
import { TriggerEventId, type DutyService, type ActivatedDecision, type CoalescedDecision } from '../types.ts'

/** Named timing source of one scheduled trigger. */
export interface DutyScheduleEntry {
  /** Resident that owns the duty. */
  readonly resident: ResidentId
  /** Duty that declares the trigger. */
  readonly duty: DutyId
  /** Position of the trigger in the duty's trigger list; distinguishes several schedules of one duty. */
  readonly index: number
  /** The `schedule` trigger config: `cron` (zone defaults to UTC) or `everyMinutes`, and optional `jitterMinutes` (default 0). */
  readonly trigger: TriggerSpec
}

/** Host timing rule accepted by the recurring dispatch provider, with a provider-branded id. */
export interface DutyDispatchRule<RuleId extends string> {
  readonly id: RuleId
  readonly timing: { readonly kind: 'every'; readonly everySeconds: number }
    | { readonly kind: 'cron'; readonly cron: { readonly expression: string; readonly time_zone: string } }
  /** Maximum delay in minutes; the provider fixes the offset per rule and nominal occurrence. */
  readonly jitterMinutes: number
}

/** One eligible occurrence delivered by the recurring dispatch provider. */
export interface DutyDispatchOccurrence<RuleId extends string> {
  /** Stable across redelivery of this nominal occurrence. */
  readonly id: string
  readonly ruleId: RuleId
  /** Nominal UTC target in ISO 8601, before jitter. */
  readonly scheduledAt: string
}

/** Control handle returned by the recurring dispatch provider. */
export interface DutyDispatchRegistration {
  /** Reconcile durable timing with the current entries and arm the timer. */
  refresh(): Promise<void>
  /** Stop dispatch and drain in-flight work. */
  dispose(this: void): Promise<void>
}

/**
 * Structural view of the Host `scheduleDispatch` service.
 * The provider brands owner and rule ids, so the caller supplies the brand constructors it uses.
 */
export interface DutyScheduleHost<Owner extends string, RuleId extends string> {
  /** Brand constructor for rule ids. */
  readonly ruleId: (value: string) => RuleId
  /** Brand constructor for the owner id. */
  readonly owner: (value: string) => Owner
  /**
   * Register one owner's rules and dispatch callback.
   * @param source - owner, current rules, and the callback that accepts each occurrence.
   * @returns refresh and dispose operations.
   */
  register(source: {
    readonly owner: Owner
    rules(): readonly DutyDispatchRule<RuleId>[]
    dispatch(occurrence: DutyDispatchOccurrence<RuleId>, signal: AbortSignal): Promise<void | { readonly retryAt: string }>
  }): DutyDispatchRegistration
}

/** Options for {@link registerDutySchedules}. */
export interface DutyScheduleOptions {
  /** Stable owner id for this registration, unique among Host dispatch owners. */
  readonly owner: string
  /**
   * Flush the current Session state after admission; reject if persistence does not acknowledge it.
   * @param sessionId - Session that received the trigger.
   * @param eventId - Stable identity of the admitted trigger message.
   * @param signal - Cancels dispatch when the registration unloads.
   * @returns Completion after the current Session state is flushed.
   */
  flush(sessionId: SessionId, eventId: TriggerEventId, signal: AbortSignal): Promise<void>
  /** Complete current schedule triggers of all duties; read on every refresh and every occurrence. */
  entries(): readonly DutyScheduleEntry[]
  /**
   * Record an occurrence whose delivery to admission threw. The error is then rethrown to the Host provider,
   * which leaves the occurrence pending, persists failure metadata, and logs it. A failed sink is reported with the delivery error.
   * @param entry - the schedule trigger whose occurrence failed.
   * @param scheduledAt - nominal UTC target of the occurrence in ISO 8601.
   * @param error - failure raised by admission.
   */
  onError(entry: DutyScheduleEntry, scheduledAt: string, error: unknown): void | Promise<void>
}

/** Admission failed; the occurrence remains pending and may already have reached the resident. */
export class DutyScheduleDeliveryError extends Error {
  override readonly name = 'DutyScheduleDeliveryError'
  /** Stable failure code for logs and callers that branch on delivery failure. */
  readonly code = 'DUTY_SCHEDULE_DELIVERY_FAILED'

  /**
   * @param entry - Schedule trigger whose delivery failed.
   * @param scheduledAt - Nominal UTC occurrence.
   * @param cause - Admission failure, including any failure of its recording sink.
   */
  constructor(readonly entry: DutyScheduleEntry, readonly scheduledAt: string, cause: unknown) {
    super(`Duty ${JSON.stringify(entry.duty)} schedule delivery failed at ${scheduledAt}; inspect admission before retrying.`, { cause })
  }
}

/** A `schedule` trigger config the adapter cannot turn into a Host timing rule. */
export class DutyScheduleTriggerError extends TypeError {
  override readonly name = 'DutyScheduleTriggerError'

  /**
   * @param entry - offending trigger.
   * @param field - config key at fault.
   * @param message - requirement the value failed.
   */
  constructor(readonly entry: DutyScheduleEntry, readonly field: 'cron' | 'timeZone' | 'everyMinutes' | 'jitterMinutes', message: string) {
    super(`duty ${JSON.stringify(entry.duty)} of resident ${JSON.stringify(entry.resident)} schedule trigger ${entry.index}: ${message}`)
  }
}

/**
 * Identity of one schedule trigger across restarts and events.
 * @param resident - resident that owns the duty.
 * @param duty - duty that declares the trigger.
 * @param index - position of the trigger in the duty's trigger list.
 * @returns the Host rule id and the `origin.ref` of events the trigger produces.
 */
export function dutyScheduleRuleKey(resident: ResidentId, duty: DutyId, index: number): string {
  return JSON.stringify([resident, duty, index])
}

function requireInteger(entry: DutyScheduleEntry, field: 'everyMinutes' | 'jitterMinutes', value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value * 60_000) || value < minimum || !Number.isInteger(value)) {
    throw new DutyScheduleTriggerError(entry, field, `${field} must be an integer of at least ${minimum} with safe millisecond precision`)
  }
  return value
}

function parseTiming(entry: DutyScheduleEntry): DutyDispatchRule<string>['timing'] {
  const { cron, timeZone = 'UTC', everyMinutes } = entry.trigger.config
  if ((cron === undefined) === (everyMinutes === undefined)) {
    throw new DutyScheduleTriggerError(entry, cron === undefined ? 'everyMinutes' : 'cron', 'needs exactly one of cron or everyMinutes')
  }
  if (everyMinutes !== undefined) {
    return { kind: 'every', everySeconds: requireInteger(entry, 'everyMinutes', everyMinutes, 1) * 60 }
  }
  if (typeof cron !== 'string') throw new DutyScheduleTriggerError(entry, 'cron', 'cron must be a string')
  if (typeof timeZone !== 'string') throw new DutyScheduleTriggerError(entry, 'timeZone', 'timeZone must be a string')
  return { kind: 'cron', cron: { expression: cron, time_zone: timeZone } }
}

/** Cancel the dispatch wait while its service retains ownership of the underlying operation. */
async function abortable<T>(signal: AbortSignal, work: () => T | Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers<never>()
  const abort = () => { cancelled.reject(signal.reason) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([work(), cancelled.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

/**
 * Register duty schedule triggers as a recurring Host dispatch owner.
 * Each occurrence becomes an internal-trust `schedule` event targeted at the owning resident whose
 * `origin.ref` is the trigger's {@link dutyScheduleRuleKey}, so routing activates only the declaring duty.
 * The Host provider keeps the timing durable across restarts, delivers only the latest missed occurrence per rule,
 * and redelivers an unacknowledged occurrence; the `dedupeKey` is stable per duty trigger and nominal occurrence.
 * Quiet-hours decisions leave the nominal occurrence pending; Host owns the durable retry without a Duty timer.
 * Activated and coalesced decisions acknowledge after flushing the current Session state, without waiting for message logging.
 * Failed flushes retain the admitted decision so redelivery retries persistence without repeating admission.
 * @param duties - admission service that records the decision.
 * @param host - Host recurring dispatch service.
 * @param options - owner id, the live entry list, and the delivery failure sink.
 * @returns the registration; call `refresh()` after the entry list changes.
 * @throws DutyScheduleTriggerError from `refresh()` when a trigger config is invalid; the Host leaves its timer disarmed.
 */
export function registerDutySchedules<Owner extends string, RuleId extends string>(
  duties: Pick<DutyService, 'deliver'>,
  host: DutyScheduleHost<Owner, RuleId>,
  options: DutyScheduleOptions,
): DutyDispatchRegistration {
  const lookup = (): Map<string, DutyScheduleEntry> => new Map(options.entries()
    .filter(entry => entry.trigger.kind === 'schedule')
    .map(entry => [dutyScheduleRuleKey(entry.resident, entry.duty, entry.index), entry]))
  const pending = new Map<string, { readonly ruleId: RuleId; readonly decision: ActivatedDecision | CoalescedDecision }>()
  return host.register({
    owner: host.owner(options.owner),
    rules: () => {
      const entries = lookup()
      for (const [id, admission] of pending) {
        if (!entries.has(admission.ruleId)) pending.delete(id)
      }
      return [...entries].map(([key, entry]) => {
        const { jitterMinutes = 0 } = entry.trigger.config
        return {
          id: host.ruleId(key),
          timing: parseTiming(entry),
          jitterMinutes: requireInteger(entry, 'jitterMinutes', jitterMinutes, 0),
        }
      })
    },
    async dispatch(occurrence, signal) {
      signal.throwIfAborted()
      const entry = lookup().get(occurrence.ruleId)
      if (entry === undefined) return
      const dedupeKey = JSON.stringify([entry.resident, entry.duty, entry.index, occurrence.scheduledAt])
      try {
        const decision = pending.get(occurrence.id)?.decision ?? await abortable(signal, () => duties.deliver({
          id: TriggerEventId(`schedule:${dedupeKey}`),
          kind: 'schedule',
          origin: { source: 'schedule', ref: occurrence.ruleId },
          trust: 'internal',
          dedupeKey,
          occurredAt: new Date(occurrence.scheduledAt),
          payload: [{ type: 'text', text: JSON.stringify({ duty: entry.duty, scheduledAt: occurrence.scheduledAt }) }],
          targets: [entry.resident],
          topicHint: entry.duty,
        }, { deferredRedelivery: 'caller' }))
        switch (decision.decision) {
          case 'deferred': return { retryAt: decision.until.toISOString() }
          case 'activated':
          case 'coalesced':
            pending.set(occurrence.id, { ruleId: occurrence.ruleId, decision })
            await abortable(signal, () => options.flush(decision.sessionId, decision.eventId, signal))
            pending.delete(occurrence.id)
            return
          case 'dropped': return
          /* v8 ignore next -- AdmissionDecision is a closed union; all decisions are handled above. */
          default: return assertNever(decision, 'schedule admission decision')
        }
      } catch (error) {
        try {
          await abortable(signal, () => options.onError(entry, occurrence.scheduledAt, error))
        } catch (sinkError) {
          throw new DutyScheduleDeliveryError(entry, occurrence.scheduledAt, new AggregateError([error, sinkError]))
        }
        throw new DutyScheduleDeliveryError(entry, occurrence.scheduledAt, error)
      }
    },
  })
}
