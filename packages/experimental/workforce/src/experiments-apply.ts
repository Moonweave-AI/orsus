/**
 * Charter patches that apply one trial version, and the protected-field check those patches share with amendments.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-apply
 */

import { PROTECTED_FIELDS } from '@moonweaveai/dsh-experimental-resident'
import type { ProtectedField } from '@moonweaveai/dsh-experimental-resident'
import type {
  Charter, CharterDraft, CharterPatch, DutyId, SkillRef,
} from '@moonweaveai/dsh-experimental-resident/types'
import type { ExperimentKept, ExperimentSubject } from './experiments-types.ts'

type MutablePatch = { -readonly [K in keyof CharterPatch]: CharterPatch[K] }

const COPIERS: { [K in keyof CharterDraft]-?: (patch: MutablePatch, charter: Charter) => void } = {
  capabilities: (patch, charter) => {
    if (charter.capabilities !== undefined) patch.capabilities = charter.capabilities
  },
  role: (patch, charter) => { patch.role = charter.role },
  purpose: (patch, charter) => { patch.purpose = charter.purpose },
  domains: (patch, charter) => { patch.domains = charter.domains },
  accountabilities: (patch, charter) => { patch.accountabilities = charter.accountabilities },
  duties: (patch, charter) => { patch.duties = charter.duties },
  autonomy: (patch, charter) => { patch.autonomy = charter.autonomy },
  budget: (patch, charter) => { patch.budget = charter.budget },
  scopes: (patch, charter) => { patch.scopes = charter.scopes },
  escalation: (patch, charter) => { patch.escalation = charter.escalation },
  quietHours: (patch, charter) => { patch.quietHours = charter.quietHours },
  presetId: (patch, charter) => { patch.presetId = charter.presetId },
  personaPage: (patch, charter) => { patch.personaPage = charter.personaPage },
  kpis: (patch, charter) => { patch.kpis = charter.kpis },
}

/**
 * Compare two JSON values without regard to object key order.
 * @param left - a charter field or patch value.
 * @param right - the other value.
 * @returns whether they encode the same JSON value.
 */
export function sameJson(left: unknown, right: unknown): boolean {
  return stableJson(left) === stableJson(right)
}

/**
 * Protected fields whose patch value differs from the current charter.
 * @param charter - the current charter.
 * @param patch - the amendment.
 * @returns the protected fields the amendment would change, in charter order.
 */
export function protectedFieldsChanged(charter: Charter, patch: CharterPatch): ProtectedField[] {
  return PROTECTED_FIELDS.filter(field => Object.hasOwn(patch, field) && !sameJson(charter[field], patch[field]))
}

/**
 * Whether every field in the patch already equals the charter.
 * @param charter - the current charter.
 * @param patch - the amendment.
 * @returns true when applying the patch would change nothing.
 */
export function charterMatches(charter: Charter, patch: CharterPatch): boolean {
  for (const key of Object.keys(COPIERS) as (keyof CharterDraft)[]) {
    if (Object.hasOwn(patch, key) && !sameJson(charter[key], patch[key])) return false
  }
  return true
}

/**
 * Capture the current value of every field either version replaces.
 * @param charter - the charter at the start of the trial.
 * @param left - version A.
 * @param right - version B.
 * @returns a patch that restores those fields.
 */
export function baselineOf(charter: Charter, left: CharterPatch, right: CharterPatch): CharterPatch {
  const patch: MutablePatch = {}
  for (const key of Object.keys(COPIERS) as (keyof CharterDraft)[]) {
    if (Object.hasOwn(left, key) || Object.hasOwn(right, key)) COPIERS[key](patch, charter)
  }
  return patch
}

/**
 * Whether the duty survives a charter patch. An omitted `duties` field keeps the current duties.
 * @param charter - the current charter.
 * @param patch - the amendment.
 * @param dutyId - the duty under trial.
 * @returns true when the patched charter still names the duty.
 */
export function keepsDuty(charter: Charter, patch: CharterPatch, dutyId: DutyId): boolean {
  const duties = patch.duties ?? charter.duties
  return duties.some(duty => duty.id === dutyId)
}

/**
 * Apply one version over the fields captured at the start.
 * A field only the other version changes returns to that captured value.
 * @param baseline - every field either version replaces.
 * @param selected - the version to put into effect.
 * @returns the patch to amend.
 */
function overBaseline(baseline: CharterPatch, selected: CharterPatch): CharterPatch {
  return { ...baseline, ...selected }
}

/**
 * The charter patch that puts `kept` into effect.
 * Charter versions are applied over the captured baseline, including fields only the other version changes.
 * @param charter - the current charter. Skill versions rewrite only the trial duty's procedure.
 * @param dutyId - the duty under trial.
 * @param subject - the stored versions.
 * @param kept - the version to apply, or the captured baseline.
 * @returns the patch, or `undefined` when a skill version's duty is no longer on the charter.
 */
export function variantPatch(
  charter: Charter,
  dutyId: DutyId,
  subject: ExperimentSubject,
  kept: ExperimentKept,
): CharterPatch | undefined {
  if (subject.kind === 'charter') {
    if (kept === 'baseline') return subject.baseline
    return overBaseline(subject.baseline, kept === 'a' ? subject.a : subject.b)
  }
  const duty = charter.duties.find(item => item.id === dutyId)
  if (duty === undefined) return undefined
  const procedure: SkillRef | string = kept === 'baseline' ? subject.baseline : { skill: kept === 'a' ? subject.a : subject.b }
  return { duties: charter.duties.map(item => item.id === dutyId ? { ...item, procedure } : item) }
}

function stableJson(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
  if (Array.isArray(value)) return `[${value.map(item => stableJson(item)).join(',')}]`
  const entries = Object.entries(value).filter(([, item]) => item !== undefined)
  entries.sort(([left], [right]) => left < right ? -1 : 1)
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`
}
