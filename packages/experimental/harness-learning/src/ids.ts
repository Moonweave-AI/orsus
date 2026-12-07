/**
 * Branded identifiers of the harness-learning service.
 * @module @moonweaveai/cantilune-experimental-harness-learning/ids
 */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identifies one mined incident derived from a Session trace, negative feedback, or watchdog record. */
export type MinedIncidentId = Branded<'MinedIncidentId'>

/**
 * Brand a mined incident identifier.
 * @param value - deterministic incident id.
 * @returns the branded incident id.
 */
export function MinedIncidentId(value: string): MinedIncidentId {
  return brandString<MinedIncidentId>(value)
}

/** Identifies one extracted evaluation case. */
export type EvalCaseId = Branded<'EvalCaseId'>

/**
 * Brand an evaluation case identifier.
 * @param value - deterministic evaluation case id.
 * @returns the branded evaluation case id.
 */
export function EvalCaseId(value: string): EvalCaseId {
  return brandString<EvalCaseId>(value)
}

/** Identifies one candidate skill or charter prompt proposal. */
export type LearningProposalId = Branded<'LearningProposalId'>

/**
 * Brand a learning proposal identifier.
 * @param value - proposal id minted by the learner or service.
 * @returns the branded proposal id.
 */
export function LearningProposalId(value: string): LearningProposalId {
  return brandString<LearningProposalId>(value)
}

/** Identifies one end-to-end harness-learning cycle. */
export type LearningCycleId = Branded<'LearningCycleId'>

/**
 * Brand a learning cycle identifier.
 * @param value - cycle id minted when a cycle starts.
 * @returns the branded cycle id.
 */
export function LearningCycleId(value: string): LearningCycleId {
  return brandString<LearningCycleId>(value)
}

/** Identifies one published version of a skill or charter prompt. */
export type PublishedVersionId = Branded<'PublishedVersionId'>

/**
 * Brand a published version identifier.
 * @param value - immutable published version id.
 * @returns the branded published version id.
 */
export function PublishedVersionId(value: string): PublishedVersionId {
  return brandString<PublishedVersionId>(value)
}

/** Identifies one human approval decision record. */
export type ApprovalDecisionId = Branded<'ApprovalDecisionId'>

/**
 * Brand an approval decision identifier.
 * @param value - approval decision id issued by the approval gate.
 * @returns the branded approval decision id.
 */
export function ApprovalDecisionId(value: string): ApprovalDecisionId {
  return brandString<ApprovalDecisionId>(value)
}
