/**
 * WritePolicy salience scoring and discrete write-action gating.
 *
 * Covers Ch. 4.4.1 / MATH-009 (a_t^{write} in {keep_raw, encode_episode,
 * propose_fact, defer, ignore_derived}), Ch. 4.3 (protected explicit-directive
 * channel), Ch. 5.1 (strict quantity separation), and MATH-018 (topic novelty
 * from cosine similarity).
 */

import {
  MemoryMathError,
  type ProbabilityQuantity,
  type SalienceScoreQuantity,
  type SimilarityQuantity,
  assertInRange,
  assertNonNegative,
  clip,
  createSalienceScore,
} from './quantities.ts'

/** Discrete write-control action space strictly separated from deletion (Ch. 4.4.1 / MATH-009). */
export type WritePolicyAction =
  | 'keep_raw'
  | 'encode_episode'
  | 'propose_fact'
  | 'defer'
  | 'ignore_derived'

/** Deployment-configurable extraction strategy mode for write gating (Ch. 4.4.1 / Orsus v2). */
export type WriteSalienceMode = 'local_only' | 'salience' | 'comprehensive'

/** Observation speaker role category used for structural salience weighting. */
export type WriteSalienceRole = 'user' | 'assistant' | 'tool' | 'system'

/** Structured non-lexical observation signals feeding WritePolicy salience scoring. */
export interface WriteSalienceStructuralSignals {
  /** Whether the observation carries an explicit user remember/correction/hard-constraint directive (Ch. 4.3). */
  readonly explicitUserDirective: boolean
  /** Normalized state, decision, or preference change signal in [0, 1]. */
  readonly stateChangeIndicator: number
  /** Normalized verified tool or environment outcome signal in [0, 1]. */
  readonly toolOutcomeIndicator: number
  /** Normalized structural information density in [0, 1] (non-filler content proportion). */
  readonly informationDensity: number
  /** Speaker role of the observation. */
  readonly speakerRole: WriteSalienceRole
}

/** Optional deterministic write-policy scope flags from Ch. 4.4.1 WritePolicy records. */
export interface WriteSaliencePolicyFlags {
  /** When true, policy rule `review_before_promote` requires deferring promotion before consolidation. */
  readonly deferRequired: boolean
  /** When true, scope policy skips derived knowledge (`ignore_derived`); never deletes raw user data. */
  readonly ignoreDerivedPolicy: boolean
}

/** Typed input signals for WritePolicy salience scoring (Ch. 4.4.1 / MATH-009). */
export interface WriteSalienceSignals {
  /** Normalized semantic novelty in [0, 1] (e.g. topic distance (1 - cos)/2 per MATH-018). */
  readonly novelty: number
  /** Normalized surprise score in [0, 1] (e.g. bounded NLL or Bayesian surprise proxy). */
  readonly surprise: number
  /** Structural and role signals extracted upstream without language-specific regex decision lists. */
  readonly structural: WriteSalienceStructuralSignals
  /** Optional model-estimated probability that the observation merits derived memory consolidation. */
  readonly modelSalienceProbability?: ProbabilityQuantity
  /** Optional deterministic Ch. 4.4.1 policy flags overriding promotion routing. */
  readonly policyFlags?: WriteSaliencePolicyFlags
}

/** Explicit non-negative weights for combining write-salience signals (Ch. 4.4.1 / MATH-009). */
export interface WritePolicySalienceWeights {
  /** Weight w_nov >= 0 on normalized semantic novelty. */
  readonly noveltyWeight: number
  /** Weight w_surp >= 0 on normalized surprise. */
  readonly surpriseWeight: number
  /** Weight w_struct >= 0 on structural/role composite score. */
  readonly structuralWeight: number
  /** Weight w_model >= 0 on optional modelSalienceProbability (included in denominator iff signal is present). */
  readonly modelProbabilityWeight: number
  /** Sub-weight >= 0 on stateChangeIndicator inside structural composite. */
  readonly stateChangeSubWeight: number
  /** Sub-weight >= 0 on toolOutcomeIndicator inside structural composite. */
  readonly toolOutcomeSubWeight: number
  /** Sub-weight >= 0 on informationDensity inside structural composite. */
  readonly informationDensitySubWeight: number
  /** Per-role structural multipliers in [0, 1]. */
  readonly roleMultipliers: Readonly<Record<WriteSalienceRole, number>>
}

/** Explicit monotonic decision thresholds for mapping salience to MATH-009 write actions. */
export interface WritePolicySalienceThresholds {
  /** Lower bound tau_defer in [0, encodeEpisodeThreshold] for borderline defer band [tau_defer, tau_ep). */
  readonly deferLowerThreshold: number
  /** Threshold tau_ep in (0, proposeFactThreshold] above which episode encoding triggers. */
  readonly encodeEpisodeThreshold: number
  /** Threshold tau_fact in [encodeEpisodeThreshold, 1] above which fact proposal triggers. */
  readonly proposeFactThreshold: number
  /** Minimum composite salience score floor in [0, 1] granted to explicit user directives (Ch. 4.3). */
  readonly directiveFloorScore: number
}

/** Partial user/deployment configuration accepted by `resolveWritePolicySalienceSpec`. */
export interface WritePolicySalienceConfig {
  /** Extraction mode (default 'salience' in DEFAULT_WRITE_POLICY_SALIENCE_SPEC). */
  readonly mode?: WriteSalienceMode
  /** Partial override of salience weights. */
  readonly weights?: Partial<Omit<WritePolicySalienceWeights, 'roleMultipliers'>> & {
    /** Partial override of per-role multipliers. */
    readonly roleMultipliers?: Partial<Readonly<Record<WriteSalienceRole, number>>>
  }
  /** Partial override of monotonic action thresholds. */
  readonly thresholds?: Partial<WritePolicySalienceThresholds>
}

/** Fully resolved, validated WritePolicy salience specification required by `scoreWriteSalience`. */
export interface WritePolicySalienceSpec {
  /** Active extraction mode. */
  readonly mode: WriteSalienceMode
  /** Validated weights with positive non-model weight sum and positive structural sub-weight sum. */
  readonly weights: WritePolicySalienceWeights
  /** Validated monotonic thresholds satisfying 0 <= defer <= encode_episode <= propose_fact <= 1. */
  readonly thresholds: WritePolicySalienceThresholds
}

/** Audit reason describing which rule selected the MATH-009 write action. */
export type WriteSalienceDecisionReason =
  | 'policy_ignore_derived'
  | 'mode_local_only'
  | 'policy_review_before_promote'
  | 'mode_comprehensive_propose_fact'
  | 'mode_comprehensive_encode_episode'
  | 'salience_above_fact_threshold'
  | 'salience_above_episode_threshold'
  | 'salience_in_defer_band'
  | 'salience_below_thresholds'

/** Itemized numerical breakdown of a WritePolicy salience evaluation. */
export interface WriteSalienceBreakdown {
  /** Normalized novelty contribution w_nov * novelty / activeWeightSum. */
  readonly noveltyTerm: number
  /** Normalized surprise contribution w_surp * surprise / activeWeightSum. */
  readonly surpriseTerm: number
  /** Normalized structural contribution w_struct * structuralScore / activeWeightSum. */
  readonly structuralTerm: number
  /** Normalized model probability contribution (0 when modelSalienceProbability is omitted). */
  readonly modelProbabilityTerm: number
  /** Raw weighted average of structural sub-signals before role multiplier. */
  readonly structuralBase: number
  /** Role multiplier applied to structuralBase. */
  readonly roleMultiplier: number
  /** Role-weighted structural score in [0, 1]. */
  readonly structuralScore: number
  /** Sum of weights active for this observation (strictly > 0). */
  readonly activeWeightSum: number
  /** Composite weighted salience score before explicit directive floor. */
  readonly baseSalience: number
  /** True iff explicitUserDirective raised effectiveSalience above baseSalience. */
  readonly directiveBoostApplied: boolean
  /** Final salience score in [0, 1] used for threshold comparison. */
  readonly effectiveSalience: number
}

/** Output of WritePolicy salience gating (Ch. 4.4.1 / MATH-009). */
export interface WriteSalienceDecision {
  /** Selected discrete write action from MATH-009. */
  readonly action: WritePolicyAction
  /** True iff async Stage 2-4 derived consolidation should run (encode_episode or propose_fact). */
  readonly shouldConsolidate: boolean
  /** Tagged SalienceScoreQuantity in [0, 1]. */
  readonly score: SalienceScoreQuantity
  /** Audit reason identifying the exact branch that determined `action`. */
  readonly decisionReason: WriteSalienceDecisionReason
  /** Complete itemized numerical breakdown for telemetry and verification. */
  readonly breakdown: WriteSalienceBreakdown
}

/**
 * Frozen engineering starting specification for WritePolicy salience scoring.
 *
 * Linked to Ch. 4.4.1 / MATH-009 (write-action separation) and Ch. 4.3 (protected
 * explicit-directive channel). Values are validation-tunable engineering defaults
 * resolved explicitly via `resolveWritePolicySalienceSpec`, never theory constants.
 */
export const DEFAULT_WRITE_POLICY_SALIENCE_SPEC: WritePolicySalienceSpec = {
  mode: 'salience',
  weights: {
    noveltyWeight: 0.3,
    surpriseWeight: 0.25,
    structuralWeight: 0.25,
    modelProbabilityWeight: 0.2,
    stateChangeSubWeight: 0.45,
    toolOutcomeSubWeight: 0.3,
    informationDensitySubWeight: 0.25,
    roleMultipliers: {
      user: 1.0,
      tool: 0.9,
      assistant: 0.65,
      system: 0.5,
    },
  },
  thresholds: {
    deferLowerThreshold: 0.35,
    encodeEpisodeThreshold: 0.45,
    proposeFactThreshold: 0.7,
    directiveFloorScore: 0.85,
  },
}

/**
 * Validate every weight, role multiplier, and threshold invariant on a WritePolicySalienceSpec.
 * @param spec - candidate salience specification.
 */
function validateWritePolicySalienceSpec(spec: WritePolicySalienceSpec): void {
  const { weights, thresholds } = spec
  assertNonNegative(weights.noveltyWeight, 'weights.noveltyWeight')
  assertNonNegative(weights.surpriseWeight, 'weights.surpriseWeight')
  assertNonNegative(weights.structuralWeight, 'weights.structuralWeight')
  assertNonNegative(weights.modelProbabilityWeight, 'weights.modelProbabilityWeight')
  assertNonNegative(weights.stateChangeSubWeight, 'weights.stateChangeSubWeight')
  assertNonNegative(weights.toolOutcomeSubWeight, 'weights.toolOutcomeSubWeight')
  assertNonNegative(weights.informationDensitySubWeight, 'weights.informationDensitySubWeight')

  const baseWeightSum = weights.noveltyWeight + weights.surpriseWeight + weights.structuralWeight
  if (baseWeightSum <= 0) {
    throw new MemoryMathError(
      'EMPTY_DENOMINATOR',
      'noveltyWeight + surpriseWeight + structuralWeight must be > 0 so scoring remains defined without model probability',
    )
  }
  const structuralSubSum = weights.stateChangeSubWeight
    + weights.toolOutcomeSubWeight
    + weights.informationDensitySubWeight
  if (structuralSubSum <= 0) {
    throw new MemoryMathError(
      'EMPTY_DENOMINATOR',
      'stateChangeSubWeight + toolOutcomeSubWeight + informationDensitySubWeight must be > 0',
    )
  }

  assertInRange(weights.roleMultipliers.user, 0, 1, 'weights.roleMultipliers.user')
  assertInRange(weights.roleMultipliers.assistant, 0, 1, 'weights.roleMultipliers.assistant')
  assertInRange(weights.roleMultipliers.tool, 0, 1, 'weights.roleMultipliers.tool')
  assertInRange(weights.roleMultipliers.system, 0, 1, 'weights.roleMultipliers.system')

  assertInRange(thresholds.deferLowerThreshold, 0, 1, 'thresholds.deferLowerThreshold')
  assertInRange(thresholds.encodeEpisodeThreshold, 0, 1, 'thresholds.encodeEpisodeThreshold')
  assertInRange(thresholds.proposeFactThreshold, 0, 1, 'thresholds.proposeFactThreshold')
  assertInRange(thresholds.directiveFloorScore, 0, 1, 'thresholds.directiveFloorScore')

  if (thresholds.encodeEpisodeThreshold <= 0) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `thresholds.encodeEpisodeThreshold must be in (0, 1], received ${thresholds.encodeEpisodeThreshold}`,
    )
  }
  if (thresholds.deferLowerThreshold > thresholds.encodeEpisodeThreshold) {
    throw new MemoryMathError(
      'INVALID_PARAMETERS',
      `thresholds.deferLowerThreshold (${thresholds.deferLowerThreshold}) cannot exceed encodeEpisodeThreshold (${thresholds.encodeEpisodeThreshold})`,
    )
  }
  if (thresholds.encodeEpisodeThreshold > thresholds.proposeFactThreshold) {
    throw new MemoryMathError(
      'INVALID_PARAMETERS',
      `thresholds.encodeEpisodeThreshold (${thresholds.encodeEpisodeThreshold}) cannot exceed proposeFactThreshold (${thresholds.proposeFactThreshold})`,
    )
  }
}

/**
 * Convert a cosine or unit-dot SimilarityQuantity in [-1, 1] into normalized topic novelty
 * `(1 - s) / 2` in [0, 1] (Ch. 5.2 / MATH-018).
 * Rejects unbounded `late_interaction` similarities so incompatible scales are never conflated.
 * @param similarity - tagged cosine or unit-dot similarity against nearest prior memory.
 * @returns normalized novelty score in [0, 1].
 */
export function noveltyFromCosineSimilarity(similarity: SimilarityQuantity): number {
  if (similarity.metric === 'late_interaction') {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      'noveltyFromCosineSimilarity requires metric cosine or unit_dot, not unbounded late_interaction',
    )
  }
  assertInRange(similarity.value, -1, 1, 'similarity.value')
  return clip((1 - similarity.value) / 2, 0, 1)
}

/**
 * Resolve a partial WritePolicySalienceConfig into a validated WritePolicySalienceSpec (Ch. 4.4.1 / MATH-009).
 * All defaulting happens explicitly in this resolver step; `scoreWriteSalience` applies zero inline defaults.
 * @param config - explicit configuration overrides (pass `{}` to adopt DEFAULT_WRITE_POLICY_SALIENCE_SPEC).
 * @returns fully populated and validated WritePolicySalienceSpec.
 */
export function resolveWritePolicySalienceSpec(
  config: WritePolicySalienceConfig,
): WritePolicySalienceSpec {
  const def = DEFAULT_WRITE_POLICY_SALIENCE_SPEC
  const cfgW = config.weights
  const cfgRoles = cfgW === undefined ? undefined : cfgW.roleMultipliers
  const cfgT = config.thresholds

  const spec: WritePolicySalienceSpec = {
    mode: config.mode === undefined ? def.mode : config.mode,
    weights: {
      noveltyWeight: cfgW === undefined || cfgW.noveltyWeight === undefined
        ? def.weights.noveltyWeight
        : cfgW.noveltyWeight,
      surpriseWeight: cfgW === undefined || cfgW.surpriseWeight === undefined
        ? def.weights.surpriseWeight
        : cfgW.surpriseWeight,
      structuralWeight: cfgW === undefined || cfgW.structuralWeight === undefined
        ? def.weights.structuralWeight
        : cfgW.structuralWeight,
      modelProbabilityWeight: cfgW === undefined || cfgW.modelProbabilityWeight === undefined
        ? def.weights.modelProbabilityWeight
        : cfgW.modelProbabilityWeight,
      stateChangeSubWeight: cfgW === undefined || cfgW.stateChangeSubWeight === undefined
        ? def.weights.stateChangeSubWeight
        : cfgW.stateChangeSubWeight,
      toolOutcomeSubWeight: cfgW === undefined || cfgW.toolOutcomeSubWeight === undefined
        ? def.weights.toolOutcomeSubWeight
        : cfgW.toolOutcomeSubWeight,
      informationDensitySubWeight: cfgW === undefined || cfgW.informationDensitySubWeight === undefined
        ? def.weights.informationDensitySubWeight
        : cfgW.informationDensitySubWeight,
      roleMultipliers: {
        user: cfgRoles === undefined || cfgRoles.user === undefined
          ? def.weights.roleMultipliers.user
          : cfgRoles.user,
        assistant: cfgRoles === undefined || cfgRoles.assistant === undefined
          ? def.weights.roleMultipliers.assistant
          : cfgRoles.assistant,
        tool: cfgRoles === undefined || cfgRoles.tool === undefined
          ? def.weights.roleMultipliers.tool
          : cfgRoles.tool,
        system: cfgRoles === undefined || cfgRoles.system === undefined
          ? def.weights.roleMultipliers.system
          : cfgRoles.system,
      },
    },
    thresholds: {
      deferLowerThreshold: cfgT === undefined || cfgT.deferLowerThreshold === undefined
        ? def.thresholds.deferLowerThreshold
        : cfgT.deferLowerThreshold,
      encodeEpisodeThreshold: cfgT === undefined || cfgT.encodeEpisodeThreshold === undefined
        ? def.thresholds.encodeEpisodeThreshold
        : cfgT.encodeEpisodeThreshold,
      proposeFactThreshold: cfgT === undefined || cfgT.proposeFactThreshold === undefined
        ? def.thresholds.proposeFactThreshold
        : cfgT.proposeFactThreshold,
      directiveFloorScore: cfgT === undefined || cfgT.directiveFloorScore === undefined
        ? def.thresholds.directiveFloorScore
        : cfgT.directiveFloorScore,
    },
  }

  validateWritePolicySalienceSpec(spec)
  return spec
}

/**
 * Evaluate WritePolicy salience and select a discrete MATH-009 write action (Ch. 4.4.1 / MATH-009).
 *
 * Strictly pure and default-free: all weights, role multipliers, and monotonic thresholds
 * must come from a resolved `WritePolicySalienceSpec`. `ignore_derived` only skips derived
 * knowledge creation and never signals deletion of raw user observations.
 * @param signals - typed novelty, surprise, structural/role signals, optional model probability, and policy flags.
 * @param spec - fully resolved WritePolicySalienceSpec from `resolveWritePolicySalienceSpec`.
 * @returns discrete MATH-009 action, consolidation boolean, tagged SalienceScoreQuantity, and itemized breakdown.
 */
export function scoreWriteSalience(
  signals: WriteSalienceSignals,
  spec: WritePolicySalienceSpec,
): WriteSalienceDecision {
  validateWritePolicySalienceSpec(spec)
  assertInRange(signals.novelty, 0, 1, 'signals.novelty')
  assertInRange(signals.surprise, 0, 1, 'signals.surprise')
  assertInRange(signals.structural.stateChangeIndicator, 0, 1, 'signals.structural.stateChangeIndicator')
  assertInRange(signals.structural.toolOutcomeIndicator, 0, 1, 'signals.structural.toolOutcomeIndicator')
  assertInRange(signals.structural.informationDensity, 0, 1, 'signals.structural.informationDensity')
  if (signals.modelSalienceProbability !== undefined) {
    assertInRange(signals.modelSalienceProbability.value, 0, 1, 'signals.modelSalienceProbability.value')
  }

  const { weights, thresholds } = spec
  const structuralSubSum = weights.stateChangeSubWeight
    + weights.toolOutcomeSubWeight
    + weights.informationDensitySubWeight
  const structuralBase = (
    weights.stateChangeSubWeight * signals.structural.stateChangeIndicator
    + weights.toolOutcomeSubWeight * signals.structural.toolOutcomeIndicator
    + weights.informationDensitySubWeight * signals.structural.informationDensity
  ) / structuralSubSum
  const roleMultiplier = weights.roleMultipliers[signals.structural.speakerRole]
  const structuralScore = clip(structuralBase * roleMultiplier, 0, 1)

  const hasModelProb = signals.modelSalienceProbability !== undefined
  const activeModelWeight = hasModelProb ? weights.modelProbabilityWeight : 0
  const activeWeightSum = weights.noveltyWeight
    + weights.surpriseWeight
    + weights.structuralWeight
    + activeModelWeight

  const noveltyTerm = (weights.noveltyWeight * signals.novelty) / activeWeightSum
  const surpriseTerm = (weights.surpriseWeight * signals.surprise) / activeWeightSum
  const structuralTerm = (weights.structuralWeight * structuralScore) / activeWeightSum
  const modelProbabilityTerm = signals.modelSalienceProbability === undefined
    ? 0
    : (activeModelWeight * signals.modelSalienceProbability.value) / activeWeightSum

  const baseSalience = clip(noveltyTerm + surpriseTerm + structuralTerm + modelProbabilityTerm, 0, 1)
  const directiveBoostApplied = signals.structural.explicitUserDirective
    && thresholds.directiveFloorScore > baseSalience
  const effectiveSalience = directiveBoostApplied ? thresholds.directiveFloorScore : baseSalience

  const score = createSalienceScore(effectiveSalience, spec.mode)

  let action: WritePolicyAction
  let decisionReason: WriteSalienceDecisionReason
  if (signals.policyFlags !== undefined && signals.policyFlags.ignoreDerivedPolicy) {
    action = 'ignore_derived'
    decisionReason = 'policy_ignore_derived'
  } else if (spec.mode === 'local_only') {
    action = 'keep_raw'
    decisionReason = 'mode_local_only'
  } else if (signals.policyFlags !== undefined && signals.policyFlags.deferRequired) {
    action = 'defer'
    decisionReason = 'policy_review_before_promote'
  } else if (spec.mode === 'comprehensive') {
    if (effectiveSalience >= thresholds.proposeFactThreshold || signals.structural.explicitUserDirective) {
      action = 'propose_fact'
      decisionReason = 'mode_comprehensive_propose_fact'
    } else {
      action = 'encode_episode'
      decisionReason = 'mode_comprehensive_encode_episode'
    }
  } else if (effectiveSalience >= thresholds.proposeFactThreshold) {
    action = 'propose_fact'
    decisionReason = 'salience_above_fact_threshold'
  } else if (effectiveSalience >= thresholds.encodeEpisodeThreshold) {
    action = 'encode_episode'
    decisionReason = 'salience_above_episode_threshold'
  } else if (effectiveSalience >= thresholds.deferLowerThreshold) {
    action = 'defer'
    decisionReason = 'salience_in_defer_band'
  } else {
    action = 'keep_raw'
    decisionReason = 'salience_below_thresholds'
  }

  const shouldConsolidate = action === 'encode_episode' || action === 'propose_fact'
  return {
    action,
    shouldConsolidate,
    score,
    decisionReason,
    breakdown: {
      noveltyTerm,
      surpriseTerm,
      structuralTerm,
      modelProbabilityTerm,
      structuralBase,
      roleMultiplier,
      structuralScore,
      activeWeightSum,
      baseSalience,
      directiveBoostApplied,
      effectiveSalience,
    },
  }
}
