/**
 * Proposal input validation and the route decision. Both are pure: the service supplies limits, policy, and trust.
 * @module @moonweaveai/dsh-experimental-signals/proposals-impact
 */

import type { TriggerTrust } from '@moonweaveai/dsh-experimental-duty'
import { flattenText, textLength } from './normalize.ts'
import { ReplanInvalid } from './proposals-errors.ts'
import type {
  KeyResultId, NewReplanProposal, ReplanChange, ReplanRoute, ReplanRouteReason,
} from './proposals-types.ts'

/** Size limits applied to one submission. */
export interface ProposalLimits {
  /** Most changes in one proposal. */
  readonly maxChanges: number
  /** Serialized JSON cap of one change patch, in UTF-16 units. */
  readonly maxPatchChars: number
  /** Evidence summary cap, in code points, after flattening. */
  readonly maxSummaryChars: number
  /** Most evidence signals. */
  readonly maxEvidenceSignals: number
  /** Most key results, and most projects, in the impact. */
  readonly maxImpactEntries: number
  /** Cap on any id in the proposal, in code points. */
  readonly maxIdChars: number
}

/** Thresholds that keep a proposal on the coordinator route. */
export interface RoutePolicy {
  /** Largest absolute schedule shift the coordinator may approve. */
  readonly lowImpactMaxScheduleDeltaDays: number
  /** Most changes the coordinator may approve in one proposal. */
  readonly lowImpactMaxChanges: number
  /** Whether untrusted evidence sends the proposal to the owner. */
  readonly untrustedRequiresOwner: boolean
}

/** Outcome of {@link classify}. */
export interface RouteDecision {
  readonly route: ReplanRoute
  readonly reason: ReplanRouteReason
}

function checkId(label: string, value: string, limits: ProposalLimits): void {
  if (value.trim() === '') throw new ReplanInvalid(`${label} is blank`)
  if (textLength(value) > limits.maxIdChars) throw new ReplanInvalid(`${label} is longer than ${limits.maxIdChars} characters`)
}

function checkDistinct(label: string, values: readonly string[], limits: ProposalLimits): void {
  const seen = new Set<string>()
  for (const value of values) {
    checkId(label, value, limits)
    if (seen.has(value)) throw new ReplanInvalid(`${label} '${value}' is listed twice`)
    seen.add(value)
  }
}

function checkChange(change: ReplanChange, limits: ProposalLimits): void {
  checkId('a change target id', change.target.id, limits)
  const keys = Object.keys(change.patch)
  if (change.op === 'cancel') {
    if (keys.length > 0) throw new ReplanInvalid(`a cancel of ${change.target.kind} '${change.target.id}' carries a patch`)
  } else if (keys.length === 0) {
    throw new ReplanInvalid(`a ${change.op} of ${change.target.kind} '${change.target.id}' has an empty patch`)
  }
  if (JSON.stringify(change.patch).length > limits.maxPatchChars) {
    throw new ReplanInvalid(`the patch of ${change.target.kind} '${change.target.id}' is over ${limits.maxPatchChars} characters`)
  }
}

/**
 * Check a submission against its limits and return it with a flattened summary.
 * @param input - the author's proposal.
 * @param limits - size limits from config.
 * @returns the input with `evidence.summary` flattened to one line.
 * @throws ReplanInvalid when a field is blank, repeated, oversized, or inconsistent with its operation.
 */
export function validateProposal(input: NewReplanProposal, limits: ProposalLimits): NewReplanProposal {
  checkId('the circle id', input.circleId, limits)
  if (input.changes.length === 0) throw new ReplanInvalid('the proposal has no changes')
  if (input.changes.length > limits.maxChanges) throw new ReplanInvalid(`the proposal has more than ${limits.maxChanges} changes`)
  const targets = new Set<string>()
  for (const change of input.changes) {
    checkChange(change, limits)
    const key = `${change.target.kind}\u001f${change.target.id}`
    if (targets.has(key)) throw new ReplanInvalid(`${change.target.kind} '${change.target.id}' is changed twice`)
    targets.add(key)
  }
  const { impact, evidence } = input
  if (impact.projects.length === 0) throw new ReplanInvalid('the impact names no project')
  if (impact.projects.length > limits.maxImpactEntries) {
    throw new ReplanInvalid(`the impact names more than ${limits.maxImpactEntries} projects`)
  }
  if (impact.keyResults.length > limits.maxImpactEntries) {
    throw new ReplanInvalid(`the impact names more than ${limits.maxImpactEntries} key results`)
  }
  checkDistinct('a project id', impact.projects, limits)
  checkDistinct('a key result id', impact.keyResults, limits)
  if (!Number.isFinite(impact.scheduleDeltaDays)) throw new ReplanInvalid('scheduleDeltaDays is not a finite number')
  if (evidence.signals.length === 0) throw new ReplanInvalid('the evidence names no signal')
  if (evidence.signals.length > limits.maxEvidenceSignals) {
    throw new ReplanInvalid(`the evidence names more than ${limits.maxEvidenceSignals} signals`)
  }
  checkDistinct('an evidence signal id', evidence.signals, limits)
  const summary = flattenText(evidence.summary, limits.maxSummaryChars)
  if (summary === '') throw new ReplanInvalid('the evidence summary is blank')
  return { ...input, evidence: { ...evidence, summary } }
}

/**
 * Choose who may decide a proposal. The changes are inspected as well as the declared impact, so a
 * proposal cannot lower its route by under-declaring schedule, milestone, or key-result effects.
 * Unrecognized fields and edits require owner review because their effects cannot be verified.
 * @param impact - declared impact.
 * @param changes - the proposed edits.
 * @param trust - weakest trust among the evidence signals.
 * @param policy - thresholds from config.
 * @returns the route and the first rule that decided it.
 */
export function classify(
  impact: { readonly keyResults: readonly KeyResultId[]; readonly scheduleDeltaDays: number },
  changes: readonly ReplanChange[],
  trust: TriggerTrust,
  policy: RoutePolicy,
): RouteDecision {
  if (impact.keyResults.length > 0) return { route: 'owner', reason: 'key-result' }
  if (changes.some(change => change.target.kind === 'milestone')) return { route: 'owner', reason: 'milestone' }
  if (changes.some(change => Object.keys(change.patch).some(key => /key.?result/i.test(key)))) {
    return { route: 'owner', reason: 'key-result' }
  }
  if (changes.some(change => Object.keys(change.patch).some(key => /milestone/i.test(key)))) {
    return { route: 'owner', reason: 'milestone' }
  }
  // Absolute dates cannot establish a delta without the prior graph record. Owner review is required.
  const deltas = changes.map(change => change.patch.scheduleDeltaDays)
  if (deltas.some(delta => typeof delta === 'number' && Math.abs(delta) > policy.lowImpactMaxScheduleDeltaDays)) {
    return { route: 'owner', reason: 'schedule' }
  }
  if (changes.some(change => Object.keys(change.patch).some(key => /date|due|start|end|schedule|duration/i.test(key)
    && key !== 'scheduleDeltaDays'))) return { route: 'owner', reason: 'schedule' }
  if (Math.abs(impact.scheduleDeltaDays) > policy.lowImpactMaxScheduleDeltaDays) return { route: 'owner', reason: 'schedule' }
  if (changes.length > policy.lowImpactMaxChanges) return { route: 'owner', reason: 'size' }
  if (changes.some(change => change.target.kind !== 'task' || change.op !== 'update'
    || Object.entries(change.patch).some(([key, value]) => {
      switch (key) {
        case 'title': case 'description': case 'ownerPrincipalId': return typeof value !== 'string'
        case 'expectedRevision': return typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1
        case 'scheduleDeltaDays': return typeof value !== 'number' || !Number.isFinite(value)
        default: return true
      }
    }))) return { route: 'owner', reason: 'unverifiable' }
  if (trust === 'untrusted' && policy.untrustedRequiresOwner) return { route: 'owner', reason: 'untrusted' }
  return { route: 'coordinator', reason: 'low-impact' }
}
