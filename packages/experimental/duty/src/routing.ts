/**
 * Routing stage of the duty admission pipeline: matching trigger events to
 * candidate residents and duties.
 * @module @moonweaveai/dsh-experimental-duty/routing
 */

import type { DutySpec, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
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
        const matchesKind = duty.triggers.some(
          t => t.kind === event.kind && matchesTriggerConfig(t.config, event),
        )
        if (matchesKind) {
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
      const matchesKind = duty.triggers.some(
        t => t.kind === event.kind && matchesTriggerConfig(t.config, event),
      )
      if (matchesKind) {
        candidates.push({ residentId: resident.id, duty })
      }
    }
  }

  return candidates
}
