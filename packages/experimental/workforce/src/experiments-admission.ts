/**
 * Admission hook that assigns a trial version before duty delivery.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-admission
 */

import type { DutyAdmissionHook } from '@moonweaveai/dsh-experimental-duty'
import type { ExperimentService } from './experiments-types.ts'

/**
 * Build the duty hook that assigns the next trial version before the trigger is delivered.
 * The assignment's trigger id is the trigger event id. An invalid event time is omitted, and the trial clock is the application time.
 * The source event time is recorded separately and does not set the application time.
 * When the trial assigns the trigger, the hook stores that version's identity on the trigger.
 * @param experiments - the trial service that records the assignment.
 * @returns a hook for `ctx.duties.beforeDelivery`.
 */
export function experimentAdmissionHook(
  experiments: Pick<ExperimentService, 'noteTrigger'>,
): DutyAdmissionHook {
  return async (trigger) => {
    const occurredAt = trigger.event.occurredAt.getTime()
    const assignment = await experiments.noteTrigger({
      residentId: trigger.residentId,
      dutyId: trigger.dutyId,
      triggerId: trigger.event.id,
      ...(Number.isInteger(occurredAt) && occurredAt >= 0 ? { occurredAt } : {}),
    })
    if (assignment === undefined) return
    trigger.experiment = { variant: assignment.variant, ...assignment.identity }
  }
}
