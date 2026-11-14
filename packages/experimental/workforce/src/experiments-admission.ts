/**
 * Admission hook that assigns a trial version before duty delivery.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-admission
 */

import type { DutyAdmissionHook } from '@moonweaveai/dsh-experimental-duty'
import type { ExperimentService } from './experiments-types.ts'

/**
 * Build the duty hook that assigns the next trial version before the trigger is delivered.
 * The assignment's trigger id is the trigger event id. An invalid event time uses the trial clock.
 * @param experiments - the trial service that records the assignment.
 * @returns a hook for `ctx.duties.beforeDelivery`.
 */
export function experimentAdmissionHook(
  experiments: Pick<ExperimentService, 'noteTrigger'>,
): DutyAdmissionHook {
  return async (trigger) => {
    const at = trigger.event.occurredAt.getTime()
    await experiments.noteTrigger({
      residentId: trigger.residentId,
      dutyId: trigger.dutyId,
      triggerId: trigger.event.id,
      ...(Number.isInteger(at) && at >= 0 ? { at } : {}),
    })
  }
}
