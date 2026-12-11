/**
 * Iterative MemR3 evidence-gap controller mathematics: weighted slot coverage,
 * marginal round progress / stall tracking, and deterministic multi-dimensional
 * stopping with executable action recommendations.
 *
 * Covers Ch. 4.4.3 / MATH-010 (chi_k), MATH-011 (ValidateAndMerge progress),
 * MATH-012 (A_read action space), MATH-013 (Stop_k), and Ch. 15.9 (EvidenceState).
 */

import {
  type GapCoverageQuantity,
  MemoryMathError,
  assertFinite,
  assertInRange,
  assertIntegerAtLeast,
  assertNonNegative,
  compareStringsDeterministic,
  createGapCoverage,
} from './quantities.ts'
import {
  type RetrievalStopReason,
  evaluateRetrievalStop,
} from './retrieval.ts'

/** Executable retrieval controller action space (Ch. 4.4.3 / MATH-012). */
export type MemR3ReadAction =
  | 'retrieve'
  | 'expand_source'
  | 'reflect'
  | 'answer'
  | 'abstain'

/** Partial configuration for the MemR3 evidence-gap controller resolved via `resolveMemR3ControllerSpec`. */
export interface MemR3ControllerConfig {
  /** Maximum retrieval rounds K_max >= 1 (Ch. 4.4.3 / MATH-013). */
  readonly maxRounds?: number
  /** Maximum consecutive stall rounds H >= 1 before halting (Ch. 4.4.3 / MATH-013). */
  readonly maxStallRounds?: number
  /** Per-slot coverage threshold tau_slot in (0, 1] required to close a gap slot (Ch. 15.9). */
  readonly slotSatisfiedThreshold?: number
  /** Minimum weighted coverage gain delta_progress in [0, 1] required to reset stall_k (Ch. 4.4.3). */
  readonly minCoverageGainForProgress?: number
  /** Minimum weighted coverage floor in [0, 1] at which expanding acquired sources is preferred over blind retrieve. */
  readonly expandSourceCoverageFloor?: number
}

/** Fully resolved and validated MemR3 controller specification. */
export interface MemR3ControllerSpec {
  /** Maximum retrieval rounds K_max >= 1. */
  readonly maxRounds: number
  /** Maximum consecutive stall rounds H >= 1. */
  readonly maxStallRounds: number
  /** Per-slot coverage threshold tau_slot in (0, 1]. */
  readonly slotSatisfiedThreshold: number
  /** Minimum weighted coverage gain delta_progress in [0, 1]. */
  readonly minCoverageGainForProgress: number
  /** Minimum weighted coverage floor in [0, 1] to recommend `expand_source` when unexpanded hits exist. */
  readonly expandSourceCoverageFloor: number
}

/** One required or optional evidence slot inside the query EvidenceState (Ch. 4.4.3 / Ch. 15.9). */
export interface EvidenceGapSlot {
  /** Unique non-empty slot identifier (e.g. 'target_entity', 'time_constraint'). */
  readonly slotId: string
  /** Non-negative slot importance weight omega_j >= 0. */
  readonly weight: number
  /** Whether leaving this slot unresolved keeps it in the formal gap set G_k (MATH-010, MATH-013). */
  readonly required: boolean
}

/** Validated evidence item contributing per-slot coverage scores to E_k (Ch. 4.4.3 / MATH-011). */
export interface EvidenceSlotObservation {
  /** Non-empty evidence item identifier (used for uniqueness validation). */
  readonly evidenceId: string
  /** Map from slotId to validated coverage score c_{j,e} in [0, 1]. */
  readonly slotScores: Readonly<Record<string, number>>
}

/** Result of evaluating evidence-gap coverage for the current EvidenceState (Ch. 4.4.3 / Ch. 15.9). */
export interface EvidenceGapCoverageResult {
  /** Weighted coverage across all declared slots (value is null when total weight === 0). */
  readonly weightedCoverage: GapCoverageQuantity
  /** Weighted coverage across `required: true` slots only (value is null when required total weight === 0). */
  readonly requiredCoverage: GapCoverageQuantity
  /** Per-slot maximum achieved coverage max_{e in E_k} c_{j,e} in [0, 1]. */
  readonly perSlotAchieved: Readonly<Record<string, number>>
  /** Deterministically sorted slot IDs with achieved coverage >= spec.slotSatisfiedThreshold. */
  readonly resolvedSlotIds: readonly string[]
  /** Deterministically sorted slot IDs with achieved coverage < spec.slotSatisfiedThreshold. */
  readonly unresolvedSlotIds: readonly string[]
  /** Deterministically sorted required slot IDs still unresolved (the formal gap set G_k). */
  readonly unresolvedRequiredSlotIds: readonly string[]
  /** True iff G_k = empty (all required slots are resolved). */
  readonly allRequiredResolved: boolean
}

/** Round-to-round marginal coverage progress and deterministic stall counter update (MATH-011 / MATH-013). */
export interface MemR3RoundProgressResult {
  /** Weighted coverage delta current - previous, or null when either coverage value is null (0/0). */
  readonly coverageDelta: number | null
  /** True iff new validated evidence arrived and met spec.minCoverageGainForProgress. */
  readonly madeProgress: boolean
  /** Updated consecutive stall counter stall_{k+1} (0 on progress, else previousStallRounds + 1). */
  readonly nextStallRounds: number
}

/** Multi-dimensional remaining budget vector b_k = (b_k^tok, b_k^sec, b_k^call) (MATH-010 / MATH-013). */
export interface MemR3BudgetVector {
  /** Remaining token budget b_k^tok. */
  readonly remainingTokens: number
  /** Remaining wall-clock seconds b_k^sec. */
  readonly remainingSeconds: number
  /** Remaining model/search calls b_k^call. */
  readonly remainingCalls: number
}

/** Full MemR3 loop state evaluated at retrieval round k (MATH-010 / MATH-012 / MATH-013). */
export interface MemR3LoopState {
  /** Completed retrieval round index k >= 0. */
  readonly round: number
  /** Consecutive rounds without effective evidence progress stall_k >= 0. */
  readonly stallRounds: number
  /** Count of unresolved required information gaps |G_k| >= 0. */
  readonly unresolvedGapCount: number
  /** Remaining multi-dimensional budget vector b_k (never summed across units). */
  readonly budget: MemR3BudgetVector
  /** Count of validated evidence items currently in E_k >= 0. */
  readonly acquiredEvidenceCount: number
  /** Count of acquired evidence items whose raw Layer 0 context window has not yet been expanded >= 0. */
  readonly unexpandedSourceCount: number
  /** Current weighted evidence gap coverage quantity. */
  readonly currentCoverage: GapCoverageQuantity
}

/** Deterministic MemR3 stop decision paired with permitted and recommended MATH-012 actions. */
export interface MemR3StopDecision {
  /** True iff Stop_k = 1 under MATH-013. */
  readonly stop: boolean
  /** Exact stop conditions triggered (empty when stop is false). */
  readonly reasons: readonly RetrievalStopReason[]
  /** Permitted MATH-012 actions given current state and budget. */
  readonly permittedActions: readonly MemR3ReadAction[]
  /** Recommended next MATH-012 action for the controller loop. */
  readonly recommendedAction: MemR3ReadAction
}

/**
 * Frozen engineering starting specification for the MemR3 evidence-gap controller.
 *
 * Linked to Ch. 4.4.3 / MATH-010..013, Ch. 15.9, and Orsus Memory v2 Phase 2 (k = 1..3).
 * Resolved explicitly via `resolveMemR3ControllerSpec`; never defaulted inside execution paths.
 */
export const DEFAULT_MEMR3_CONTROLLER_SPEC: MemR3ControllerSpec = {
  maxRounds: 3,
  maxStallRounds: 1,
  slotSatisfiedThreshold: 0.8,
  minCoverageGainForProgress: 1e-3,
  expandSourceCoverageFloor: 0.01,
}

/**
 * Validate all invariants on a MemR3ControllerSpec.
 * @param spec - candidate MemR3 controller specification.
 */
function validateMemR3ControllerSpec(spec: MemR3ControllerSpec): void {
  assertIntegerAtLeast(spec.maxRounds, 1, 'spec.maxRounds')
  assertIntegerAtLeast(spec.maxStallRounds, 1, 'spec.maxStallRounds')
  assertInRange(spec.slotSatisfiedThreshold, 0, 1, 'spec.slotSatisfiedThreshold')
  if (spec.slotSatisfiedThreshold <= 0) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `spec.slotSatisfiedThreshold must be in (0, 1], received ${spec.slotSatisfiedThreshold}`,
    )
  }
  assertInRange(spec.minCoverageGainForProgress, 0, 1, 'spec.minCoverageGainForProgress')
  assertInRange(spec.expandSourceCoverageFloor, 0, 1, 'spec.expandSourceCoverageFloor')
}

/**
 * Resolve a partial MemR3ControllerConfig into a validated MemR3ControllerSpec (Ch. 4.4.3 / MATH-013).
 * All defaulting happens explicitly here; evaluation functions take a resolved spec with zero inline defaults.
 * @param config - explicit configuration overrides (pass `{}` to adopt DEFAULT_MEMR3_CONTROLLER_SPEC).
 * @returns fully populated and validated MemR3ControllerSpec.
 */
export function resolveMemR3ControllerSpec(config: MemR3ControllerConfig): MemR3ControllerSpec {
  const def = DEFAULT_MEMR3_CONTROLLER_SPEC
  const spec: MemR3ControllerSpec = {
    maxRounds: config.maxRounds === undefined ? def.maxRounds : config.maxRounds,
    maxStallRounds: config.maxStallRounds === undefined ? def.maxStallRounds : config.maxStallRounds,
    slotSatisfiedThreshold: config.slotSatisfiedThreshold === undefined
      ? def.slotSatisfiedThreshold
      : config.slotSatisfiedThreshold,
    minCoverageGainForProgress: config.minCoverageGainForProgress === undefined
      ? def.minCoverageGainForProgress
      : config.minCoverageGainForProgress,
    expandSourceCoverageFloor: config.expandSourceCoverageFloor === undefined
      ? def.expandSourceCoverageFloor
      : config.expandSourceCoverageFloor,
  }
  validateMemR3ControllerSpec(spec)
  return spec
}

/**
 * Evaluate weighted evidence-gap coverage and unresolved required slot set G_k (Ch. 4.4.3 / Ch. 15.9).
 *
 * Computes `achieved_j = max_{e in E_k} c_{j,e}` per slot, marks slot `j` resolved iff
 * `achieved_j >= spec.slotSatisfiedThreshold`, and returns a nominal `GapCoverageQuantity`
 * whose value is `null` (NA) whenever total weight is 0 rather than fabricating 0 or 1.
 * @param slots - declared evidence requirement slots with non-negative weights and required flags.
 * @param evidenceItems - validated evidence items in E_k with unique non-empty IDs and [0, 1] slot scores.
 * @param spec - resolved MemR3ControllerSpec.
 * @returns weighted/required GapCoverageQuantity, per-slot maxima, and deterministically sorted gap sets.
 */
export function evaluateEvidenceGapCoverage(
  slots: readonly EvidenceGapSlot[],
  evidenceItems: readonly EvidenceSlotObservation[],
  spec: MemR3ControllerSpec,
): EvidenceGapCoverageResult {
  validateMemR3ControllerSpec(spec)

  const slotTrackers: { readonly slot: EvidenceGapSlot; achieved: number }[] = []
  const slotById = new Map<string, { readonly slot: EvidenceGapSlot; achieved: number }>()
  for (const slot of slots) {
    if (slot.slotId.length === 0) {
      throw new MemoryMathError('INVALID_PARAMETERS', 'EvidenceGapSlot.slotId must be non-empty')
    }
    if (slotById.has(slot.slotId)) {
      throw new MemoryMathError('INVALID_PARAMETERS', `Duplicate EvidenceGapSlot '${slot.slotId}'`)
    }
    assertNonNegative(slot.weight, `slot(${slot.slotId}).weight`)
    const tracker = { slot, achieved: 0 }
    slotTrackers.push(tracker)
    slotById.set(slot.slotId, tracker)
  }

  const seenEvidence = new Set<string>()
  for (const item of evidenceItems) {
    if (item.evidenceId.length === 0) {
      throw new MemoryMathError('INVALID_PARAMETERS', 'EvidenceSlotObservation.evidenceId must be non-empty')
    }
    if (seenEvidence.has(item.evidenceId)) {
      throw new MemoryMathError(
        'INVALID_PARAMETERS',
        `Duplicate evidenceId '${item.evidenceId}' in EvidenceSlotObservation list`,
      )
    }
    seenEvidence.add(item.evidenceId)
    for (const [slotId, score] of Object.entries(item.slotScores)) {
      assertInRange(score, 0, 1, `evidence(${item.evidenceId}).slotScores[${slotId}]`)
      const tracker = slotById.get(slotId)
      if (tracker !== undefined && score > tracker.achieved) {
        tracker.achieved = score
      }
    }
  }

  let totalWeight = 0
  let coveredWeight = 0
  let requiredTotalWeight = 0
  let requiredCoveredWeight = 0
  const perSlotAchieved: Record<string, number> = {}
  const resolvedSlotIds: string[] = []
  const unresolvedSlotIds: string[] = []
  const unresolvedRequiredSlotIds: string[] = []

  for (const { slot, achieved } of slotTrackers) {
    perSlotAchieved[slot.slotId] = achieved
    totalWeight += slot.weight
    coveredWeight += slot.weight * achieved
    if (slot.required) {
      requiredTotalWeight += slot.weight
      requiredCoveredWeight += slot.weight * achieved
    }
    if (achieved >= spec.slotSatisfiedThreshold) {
      resolvedSlotIds.push(slot.slotId)
    } else {
      unresolvedSlotIds.push(slot.slotId)
      if (slot.required) {
        unresolvedRequiredSlotIds.push(slot.slotId)
      }
    }
  }

  resolvedSlotIds.sort(compareStringsDeterministic)
  unresolvedSlotIds.sort(compareStringsDeterministic)
  unresolvedRequiredSlotIds.sort(compareStringsDeterministic)

  return {
    weightedCoverage: createGapCoverage(coveredWeight, totalWeight),
    requiredCoverage: createGapCoverage(requiredCoveredWeight, requiredTotalWeight),
    perSlotAchieved,
    resolvedSlotIds,
    unresolvedSlotIds,
    unresolvedRequiredSlotIds,
    allRequiredResolved: unresolvedRequiredSlotIds.length === 0,
  }
}

/**
 * Compute round-to-round marginal coverage progress and update consecutive stall counter stall_k (MATH-011 / MATH-013).
 *
 * A round counts as progress iff `newlyAcceptedEvidenceCount > 0` AND either weighted coverage
 * is undefined (`null`, e.g. unweighted discovery mode) or `current - previous >= spec.minCoverageGainForProgress`.
 * @param previousCoverage - GapCoverageQuantity before the round.
 * @param currentCoverage - GapCoverageQuantity after ValidateAndMerge.
 * @param newlyAcceptedEvidenceCount - integer count >= 0 of validated new evidence items accepted in this round.
 * @param previousStallRounds - integer stall_k >= 0 prior to this round.
 * @param spec - resolved MemR3ControllerSpec.
 * @returns coverageDelta, madeProgress flag, and updated nextStallRounds.
 */
export function evaluateMemR3RoundProgress(
  previousCoverage: GapCoverageQuantity,
  currentCoverage: GapCoverageQuantity,
  newlyAcceptedEvidenceCount: number,
  previousStallRounds: number,
  spec: MemR3ControllerSpec,
): MemR3RoundProgressResult {
  validateMemR3ControllerSpec(spec)
  assertIntegerAtLeast(newlyAcceptedEvidenceCount, 0, 'newlyAcceptedEvidenceCount')
  assertIntegerAtLeast(previousStallRounds, 0, 'previousStallRounds')
  if (previousCoverage.value !== null) {
    assertInRange(previousCoverage.value, 0, 1, 'previousCoverage.value')
  }
  if (currentCoverage.value !== null) {
    assertInRange(currentCoverage.value, 0, 1, 'currentCoverage.value')
  }

  const coverageDelta = previousCoverage.value !== null && currentCoverage.value !== null
    ? currentCoverage.value - previousCoverage.value
    : null

  const meetsCoverageGain = coverageDelta === null
    ? true
    : coverageDelta >= spec.minCoverageGainForProgress
  const madeProgress = newlyAcceptedEvidenceCount > 0 && meetsCoverageGain
  const nextStallRounds = madeProgress ? 0 : previousStallRounds + 1

  return {
    coverageDelta,
    madeProgress,
    nextStallRounds,
  }
}

/**
 * Evaluate deterministic MemR3 stopping condition Stop_k and select permitted/recommended MATH-012 actions.
 *
 * Delegates exact multi-dimensional stopping to `evaluateRetrievalStop` (MATH-013) without ever
 * adding tokens, seconds, and calls, and derives executable actions strictly from gap count,
 * acquired evidence, unexpanded source count, and resolved `spec`.
 * @param state - current MemR3LoopState at round k.
 * @param spec - resolved MemR3ControllerSpec.
 * @returns stop decision, exact stop reasons, permitted actions, and recommended next action.
 */
export function evaluateMemR3Stop(
  state: MemR3LoopState,
  spec: MemR3ControllerSpec,
): MemR3StopDecision {
  validateMemR3ControllerSpec(spec)
  assertIntegerAtLeast(state.acquiredEvidenceCount, 0, 'state.acquiredEvidenceCount')
  assertIntegerAtLeast(state.unexpandedSourceCount, 0, 'state.unexpandedSourceCount')
  if (state.unexpandedSourceCount > state.acquiredEvidenceCount) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `unexpandedSourceCount (${state.unexpandedSourceCount}) cannot exceed acquiredEvidenceCount (${state.acquiredEvidenceCount})`,
    )
  }
  assertFinite(state.budget.remainingTokens, 'state.budget.remainingTokens')
  assertFinite(state.budget.remainingSeconds, 'state.budget.remainingSeconds')
  assertFinite(state.budget.remainingCalls, 'state.budget.remainingCalls')
  if (state.currentCoverage.value !== null) {
    assertInRange(state.currentCoverage.value, 0, 1, 'state.currentCoverage.value')
  }

  const baseStop = evaluateRetrievalStop({
    unresolvedGapCount: state.unresolvedGapCount,
    remainingTokens: state.budget.remainingTokens,
    remainingSeconds: state.budget.remainingSeconds,
    remainingCalls: state.budget.remainingCalls,
    round: state.round,
    maxRounds: spec.maxRounds,
    stallRounds: state.stallRounds,
    maxStallRounds: spec.maxStallRounds,
  })

  if (baseStop.stop) {
    if (state.unresolvedGapCount === 0) {
      return {
        stop: true,
        reasons: baseStop.reasons,
        permittedActions: ['answer'],
        recommendedAction: 'answer',
      }
    }
    const permitted: readonly MemR3ReadAction[] = state.acquiredEvidenceCount > 0
      ? ['abstain', 'answer']
      : ['abstain']
    return {
      stop: true,
      reasons: baseStop.reasons,
      permittedActions: permitted,
      recommendedAction: 'abstain',
    }
  }

  const canExpand = state.unexpandedSourceCount > 0
  const permittedActions: readonly MemR3ReadAction[] = canExpand
    ? ['retrieve', 'expand_source', 'reflect']
    : ['retrieve', 'reflect']

  const coverageMeetsExpandFloor = state.currentCoverage.value !== null
    && state.currentCoverage.value >= spec.expandSourceCoverageFloor
  const recommendedAction: MemR3ReadAction = canExpand && coverageMeetsExpandFloor
    ? 'expand_source'
    : 'retrieve'

  return {
    stop: false,
    reasons: baseStop.reasons,
    permittedActions,
    recommendedAction,
  }
}
