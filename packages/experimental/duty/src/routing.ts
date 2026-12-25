/**
 * Routing stage of the duty admission pipeline: matching trigger events to
 * candidate residents and duties.
 * @module @moonweaveai/orsus-experimental-duty/routing
 */

import { DutyId, type Charter, type DutySpec, type ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { dutyScheduleRuleKey } from './sources/schedule.ts'
import type { TriggerEvent } from './types.ts'

/** Duty id of the built-in route that carries an automation to the one resident it names. */
export const AUTOMATION_ROUTE_ID = DutyId('builtin:automation')

/** Deployment limits of the built-in automation route. */
export interface AutomationRouteLimits {
  /** Maximum automation runs one resident takes per UTC day outside its charter duties. */
  readonly automationRunsPerDay: number
}

/**
 * The built-in duty for an automation that names exactly one resident and states its ceilings. A person authorized
 * the rule, so the resident needs no charter duty for it. Runs of one rule share a work thread. Every admission stage
 * after routing still applies, except triage: the rule already chose the resident and wrote the instruction.
 * @param event - the trigger event.
 * @param limits - deployment limits.
 * @returns the duty, or undefined when the event is not such an automation.
 */
export function automationDuty(event: TriggerEvent, limits: AutomationRouteLimits): DutySpec | undefined {
  if (event.kind !== 'automation' || event.targets?.length !== 1 || event.targetDutyId !== undefined || event.limits === undefined) {
    return undefined
  }
  return {
    id: AUTOMATION_ROUTE_ID,
    kind: 'respond',
    triggers: [{ kind: 'automation', config: {} }],
    procedure: 'Follow the instruction of the automation.',
    output: 'message',
    autonomy: event.limits.autonomyCap,
    topicKey: { template: `automation:${event.origin.ref ?? event.origin.source}` },
    cooldownMs: 0,
    maxActivationsPerDay: limits.automationRunsPerDay,
  }
}

/**
 * Find the duty a candidate names in the current charter, or rebuild the built-in automation duty.
 * @param charter - the resident's current charter.
 * @param dutyId - the candidate's duty id.
 * @param event - the trigger event.
 * @param limits - deployment limits.
 * @returns the duty, or undefined when the charter no longer has it.
 */
export function currentDutyOf(
  charter: Charter, dutyId: DutyId, event: TriggerEvent, limits: AutomationRouteLimits,
): DutySpec | undefined {
  return dutyId === AUTOMATION_ROUTE_ID ? automationDuty(event, limits) : charter.duties.find(spec => spec.id === dutyId)
}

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
 * it inspects all non-archived residents and matches against duty trigger specifications. An automation that names one
 * resident without a matching duty takes the built-in automation route.
 *
 * @param event - incoming trigger event.
 * @param residents - resident service providing resident records and charters.
 * @param limits - limits of the built-in automation route.
 * @returns list of candidate (resident, duty) pairs.
 */
export function routeTriggerEvent(
  event: TriggerEvent,
  residents: ResidentService,
  limits: AutomationRouteLimits,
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
      const direct = candidates.length === 0 ? automationDuty(event, limits) : undefined
      if (direct !== undefined) candidates.push({ residentId: resident.id, duty: direct })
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
