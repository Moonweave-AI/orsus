/**
 * Routing stage of the duty admission pipeline: matching trigger events to
 * candidate residents and duties.
 * @module @moonweaveai/cantilune-experimental-duty/routing
 */

import type { DutySpec, ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { dutyScheduleRuleKey } from './sources/schedule.ts'
import type { TriggerEvent } from './types.ts'

/** One candidate resident and duty matched for an event. */
export interface CandidateDuty {
  readonly residentId: ResidentId
  readonly duty: DutySpec
}

/** Check if a duty's trigger config matches the incoming event. */
function matchesTriggerConfig(
  config: Readonly<Record<string, unknown>>,
  event: TriggerEvent,
): boolean {
  for (const [key, expected] of Object.entries(config)) {
    if (key === 'source' && event.origin.source !== expected) return false
    if (key === 'ref' && event.origin.ref !== expected) return false
    if (key === 'topicHint' && event.topicHint !== expected) return false
  }
  return true
}

/**
 * Check whether any trigger of a duty accepts the event.
 * A Host `schedule` source event is accepted only by the trigger whose rule key is the event's `origin.ref`,
 * so one resident's several schedule duties are activated separately.
 */
function dutyAccepts(residentId: ResidentId, duty: DutySpec, event: TriggerEvent): boolean {
  return duty.triggers.some((trigger, index) => trigger.kind === event.kind && matchesTriggerConfig(trigger.config, event)
    && (event.kind !== 'schedule' || event.origin.source !== 'schedule'
      || event.origin.ref === dutyScheduleRuleKey(residentId, duty.id, index)))
}

/**
 * Route an incoming trigger event to matching resident duties.
 *
 * Routing evaluates explicit `event.targets` first when present. When omitted,
 * it inspects all non-archived residents and matches against duty trigger specifications.
 *
 * @param event - incoming trigger event.
 * @param residents - resident service providing resident records and charters.
 * @returns list of candidate (resident, duty) pairs.
 */
export function routeTriggerEvent(
  event: TriggerEvent,
  residents: ResidentService,
): readonly CandidateDuty[] {
  const candidates: CandidateDuty[] = []
  if (event.targetDutyId !== undefined && event.targets?.length !== 1) return candidates

  if (event.targets !== undefined && event.targets.length > 0) {
    for (const targetId of event.targets) {
      let resident: ReturnType<ResidentService['get']> | undefined
      try {
        resident = residents.get(targetId)
      } catch {
        // Target resident not found
        continue
      }
      if (!resident || resident.state === 'archived') continue

      for (const duty of resident.charter.duties) {
        if (event.targetDutyId !== undefined && duty.id !== event.targetDutyId) continue
        if (dutyAccepts(resident.id, duty, event)) {
          candidates.push({ residentId: resident.id, duty })
        }
      }
    }
    return candidates
  }

  // No explicit targets: evaluate all active residents
  for (const resident of residents.list()) {
    if (resident.state === 'archived') continue
    for (const duty of resident.charter.duties) {
      if (dutyAccepts(resident.id, duty, event)) {
        candidates.push({ residentId: resident.id, duty })
      }
    }
  }

  return candidates
}
