import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  type ChronologicalSupersessionRecord,
  DEFAULT_CHRONOLOGICAL_ORDER_SPEC,
  DEFAULT_CHRONOLOGICAL_TIMELINE_SPEC,
  DEFAULT_MEMR3_CONTROLLER_SPEC,
  DEFAULT_WRITE_POLICY_SALIENCE_SPEC,
  type EvidenceGapSlot,
  type EvidenceSlotObservation,
  MemoryMathError,
  type MultiLayerRankedList,
  type NullValidFromPolicy,
  type WriteSalienceSignals,
  compareChronologicalSupersession,
  createGapCoverage,
  createProbability,
  createSalienceScore,
  createSimilarity,
  evaluateEvidenceGapCoverage,
  evaluateMemR3RoundProgress,
  evaluateMemR3Stop,
  fuseMultiLayerRrf,
  isRecordVisibleAtAsOf,
  noveltyFromCosineSimilarity,
  orderChronologicalTimeline,
  resolveChronologicalOrderSpec,
  resolveChronologicalTimelineSpec,
  resolveMemR3ControllerSpec,
  resolveMultiLayerRrfSpec,
  resolveWritePolicySalienceSpec,
  scoreWriteSalience,
} from '../src/index.ts'

describe('v2 nominal quantities (SalienceScoreQuantity & GapCoverageQuantity)', () => {
  it('constructs valid SalienceScoreQuantity and GapCoverageQuantity and enforces 0/0 => null', () => {
    const sal = createSalienceScore(0.72, 'salience')
    expect(sal).toEqual({
      kind: 'salience_score',
      value: 0.72,
      mode: 'salience',
      scale: 'write_salience_unit',
    })
    expect(() => createSalienceScore(-0.01, 'salience')).toThrow(MemoryMathError)
    expect(() => createSalienceScore(1.01, 'salience')).toThrow(MemoryMathError)
    expect(() => createSalienceScore(Number.NaN, 'local_only')).toThrow(MemoryMathError)

    const emptyCov = createGapCoverage(0, 0)
    expect(emptyCov.value).toBeNull()
    expect(emptyCov.coveredWeight).toBe(0)
    expect(emptyCov.totalWeight).toBe(0)

    const partialCov = createGapCoverage(1.5, 2.0)
    expect(partialCov.value).toBeCloseTo(0.75, 12)

    const roundingCov = createGapCoverage(2.0 + 1e-13, 2.0)
    expect(roundingCov.value).toBe(1)
    expect(roundingCov.coveredWeight).toBe(2.0)

    expect(() => createGapCoverage(2.1, 2.0)).toThrow(MemoryMathError)
    expect(() => createGapCoverage(-0.1, 1.0)).toThrow(MemoryMathError)
    expect(() => createGapCoverage(0.5, -1.0)).toThrow(MemoryMathError)
  })
})

describe('v2 WritePolicy salience scoring (Ch. 4.4.1 / MATH-009)', () => {
  const baseSignals: WriteSalienceSignals = {
    novelty: 0.6,
    surprise: 0.5,
    structural: {
      explicitUserDirective: false,
      stateChangeIndicator: 0.7,
      toolOutcomeIndicator: 0.4,
      informationDensity: 0.5,
      speakerRole: 'user',
    },
  }

  it('converts cosine and unit_dot similarity to novelty and rejects late_interaction', () => {
    expect(noveltyFromCosineSimilarity(createSimilarity(1, 'cosine'))).toBe(0)
    expect(noveltyFromCosineSimilarity(createSimilarity(-1, 'unit_dot'))).toBe(1)
    expect(noveltyFromCosineSimilarity(createSimilarity(0.2, 'cosine'))).toBeCloseTo(0.4, 12)
    expect(() => noveltyFromCosineSimilarity(createSimilarity(5.2, 'late_interaction'))).toThrow(MemoryMathError)
  })

  it('resolves explicit config defaults and overrides and rejects invalid specs', () => {
    const resolvedDefault = resolveWritePolicySalienceSpec({})
    expect(resolvedDefault).toEqual(DEFAULT_WRITE_POLICY_SALIENCE_SPEC)

    const custom = resolveWritePolicySalienceSpec({
      mode: 'comprehensive',
      weights: {
        noveltyWeight: 0.4,
        surpriseWeight: 0.2,
        structuralWeight: 0.3,
        modelProbabilityWeight: 0.1,
        stateChangeSubWeight: 0.5,
        toolOutcomeSubWeight: 0.25,
        informationDensitySubWeight: 0.25,
        roleMultipliers: {
          user: 1.0,
          assistant: 0.7,
          tool: 0.8,
          system: 0.4,
        },
      },
      thresholds: {
        deferLowerThreshold: 0.2,
        encodeEpisodeThreshold: 0.4,
        proposeFactThreshold: 0.8,
        directiveFloorScore: 0.9,
      },
    })
    expect(custom.mode).toBe('comprehensive')
    expect(custom.thresholds.proposeFactThreshold).toBe(0.8)

    expect(() => resolveWritePolicySalienceSpec({
      weights: { noveltyWeight: 0, surpriseWeight: 0, structuralWeight: 0 },
    })).toThrow(MemoryMathError)
    expect(() => resolveWritePolicySalienceSpec({
      weights: { stateChangeSubWeight: 0, toolOutcomeSubWeight: 0, informationDensitySubWeight: 0 },
    })).toThrow(MemoryMathError)
    expect(() => resolveWritePolicySalienceSpec({
      thresholds: { encodeEpisodeThreshold: 0 },
    })).toThrow(MemoryMathError)
    expect(() => resolveWritePolicySalienceSpec({
      thresholds: { deferLowerThreshold: 0.5, encodeEpisodeThreshold: 0.45 },
    })).toThrow(MemoryMathError)
    expect(() => resolveWritePolicySalienceSpec({
      thresholds: { encodeEpisodeThreshold: 0.8, proposeFactThreshold: 0.7 },
    })).toThrow(MemoryMathError)
  })

  it('covers all 5 MATH-009 actions, all 3 modes, directive floor, and model probability normalization', () => {
    const spec = resolveWritePolicySalienceSpec({})

    // Low salience -> keep_raw
    const lowRes = scoreWriteSalience({
      novelty: 0.1,
      surprise: 0.1,
      structural: {
        explicitUserDirective: false,
        stateChangeIndicator: 0.0,
        toolOutcomeIndicator: 0.0,
        informationDensity: 0.1,
        speakerRole: 'assistant',
      },
    }, spec)
    expect(lowRes.action).toBe('keep_raw')
    expect(lowRes.shouldConsolidate).toBe(false)
    expect(lowRes.decisionReason).toBe('salience_below_thresholds')
    expect(lowRes.breakdown.modelProbabilityTerm).toBe(0)
    expect(lowRes.breakdown.activeWeightSum).toBeCloseTo(0.8, 12)

    // Borderline -> defer
    const deferBand = scoreWriteSalience({
      novelty: 0.4,
      surprise: 0.4,
      structural: {
        explicitUserDirective: false,
        stateChangeIndicator: 0.4,
        toolOutcomeIndicator: 0.4,
        informationDensity: 0.4,
        speakerRole: 'user',
      },
    }, spec)
    expect(deferBand.action).toBe('defer')
    expect(deferBand.shouldConsolidate).toBe(false)
    expect(deferBand.decisionReason).toBe('salience_in_defer_band')

    // Medium -> encode_episode (with modelSalienceProbability present)
    const episodeRes = scoreWriteSalience({
      ...baseSignals,
      modelSalienceProbability: createProbability(0.65, 'write_worth_consolidating', false),
    }, spec)
    expect(episodeRes.action).toBe('encode_episode')
    expect(episodeRes.shouldConsolidate).toBe(true)
    expect(episodeRes.decisionReason).toBe('salience_above_episode_threshold')
    expect(episodeRes.breakdown.activeWeightSum).toBeCloseTo(1.0, 12)
    expect(
      episodeRes.breakdown.noveltyTerm
      + episodeRes.breakdown.surpriseTerm
      + episodeRes.breakdown.structuralTerm
      + episodeRes.breakdown.modelProbabilityTerm,
    ).toBeCloseTo(episodeRes.breakdown.baseSalience, 12)

    // High -> propose_fact (directive floor applied when baseSalience < floor)
    const directiveRes = scoreWriteSalience({
      ...baseSignals,
      structural: { ...baseSignals.structural, explicitUserDirective: true },
    }, spec)
    expect(directiveRes.action).toBe('propose_fact')
    expect(directiveRes.shouldConsolidate).toBe(true)
    expect(directiveRes.breakdown.directiveBoostApplied).toBe(true)
    expect(directiveRes.score.value).toBeCloseTo(spec.thresholds.directiveFloorScore, 12)

    // High baseSalience > directiveFloorScore -> directiveBoostApplied is false
    const superHighRes = scoreWriteSalience({
      novelty: 0.98,
      surprise: 0.96,
      structural: {
        explicitUserDirective: true,
        stateChangeIndicator: 1.0,
        toolOutcomeIndicator: 0.9,
        informationDensity: 0.95,
        speakerRole: 'user',
      },
    }, spec)
    expect(superHighRes.breakdown.directiveBoostApplied).toBe(false)
    expect(superHighRes.score.value).toBeGreaterThan(spec.thresholds.directiveFloorScore)

    // Policy flags: ignore_derived and deferRequired
    const ignored = scoreWriteSalience({
      ...baseSignals,
      policyFlags: { deferRequired: false, ignoreDerivedPolicy: true },
    }, spec)
    expect(ignored.action).toBe('ignore_derived')
    expect(ignored.shouldConsolidate).toBe(false)
    expect(ignored.decisionReason).toBe('policy_ignore_derived')

    const policyDeferred = scoreWriteSalience({
      ...baseSignals,
      policyFlags: { deferRequired: true, ignoreDerivedPolicy: false },
    }, spec)
    expect(policyDeferred.action).toBe('defer')
    expect(policyDeferred.shouldConsolidate).toBe(false)
    expect(policyDeferred.decisionReason).toBe('policy_review_before_promote')

    // local_only mode
    const localSpec = resolveWritePolicySalienceSpec({ mode: 'local_only' })
    const localRes = scoreWriteSalience(baseSignals, localSpec)
    expect(localRes.action).toBe('keep_raw')
    expect(localRes.shouldConsolidate).toBe(false)
    expect(localRes.decisionReason).toBe('mode_local_only')

    // comprehensive mode (propose_fact and encode_episode branches)
    const compSpec = resolveWritePolicySalienceSpec({ mode: 'comprehensive' })
    const compEp = scoreWriteSalience(baseSignals, compSpec)
    expect(compEp.action).toBe('encode_episode')
    expect(compEp.shouldConsolidate).toBe(true)
    expect(compEp.decisionReason).toBe('mode_comprehensive_encode_episode')

    const compFact = scoreWriteSalience({
      ...baseSignals,
      structural: { ...baseSignals.structural, explicitUserDirective: true },
    }, compSpec)
    expect(compFact.action).toBe('propose_fact')
    expect(compFact.shouldConsolidate).toBe(true)
    expect(compFact.decisionReason).toBe('mode_comprehensive_propose_fact')

    // Boundary rejections
    expect(() => scoreWriteSalience({ ...baseSignals, novelty: Number.NaN }, spec)).toThrow(MemoryMathError)
    expect(() => scoreWriteSalience({ ...baseSignals, surprise: 1.5 }, spec)).toThrow(MemoryMathError)
  })

  it('satisfies bounds, additive decomposition, and monotonicity under property-based testing', () => {
    const spec = resolveWritePolicySalienceSpec({})
    const unitArb = fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true })
    const roleArb = fc.constantFrom<'user' | 'assistant' | 'tool' | 'system'>('user', 'assistant', 'tool', 'system')

    fc.assert(
      fc.property(
        unitArb,
        unitArb,
        unitArb,
        unitArb,
        unitArb,
        roleArb,
        fc.boolean(),
        fc.option(unitArb, { nil: undefined }),
        (nov, surp, sc, tool, dens, role, directive, modelProb) => {
          const signals: WriteSalienceSignals = {
            novelty: nov,
            surprise: surp,
            structural: {
              explicitUserDirective: directive,
              stateChangeIndicator: sc,
              toolOutcomeIndicator: tool,
              informationDensity: dens,
              speakerRole: role,
            },
            ...(modelProb === undefined
              ? {}
              : { modelSalienceProbability: createProbability(modelProb, 'salience', false) }),
          }
          const res = scoreWriteSalience(signals, spec)
          expect(res.score.value).toBeGreaterThanOrEqual(0)
          expect(res.score.value).toBeLessThanOrEqual(1)
          const sumTerms = res.breakdown.noveltyTerm
            + res.breakdown.surpriseTerm
            + res.breakdown.structuralTerm
            + res.breakdown.modelProbabilityTerm
          expect(Math.abs(sumTerms - res.breakdown.baseSalience)).toBeLessThan(1e-12)

          const boosted = scoreWriteSalience({
            ...signals,
            novelty: Math.min(1, nov + 0.1),
            surprise: Math.min(1, surp + 0.1),
          }, spec)
          expect(boosted.score.value).toBeGreaterThanOrEqual(res.score.value - 1e-12)
        },
      ),
      { numRuns: 100 },
    )
  })
})

describe('v2 MemR3 Stop_k and evidence gap coverage (Ch. 4.4.3 / MATH-010..013)', () => {
  it('resolves MemR3 controller spec and rejects invalid bounds', () => {
    expect(resolveMemR3ControllerSpec({})).toEqual(DEFAULT_MEMR3_CONTROLLER_SPEC)
    const custom = resolveMemR3ControllerSpec({
      maxRounds: 4,
      maxStallRounds: 2,
      slotSatisfiedThreshold: 0.75,
      minCoverageGainForProgress: 0.05,
      expandSourceCoverageFloor: 0.2,
    })
    expect(custom.maxRounds).toBe(4)
    expect(custom.slotSatisfiedThreshold).toBe(0.75)

    expect(() => resolveMemR3ControllerSpec({ maxRounds: 0 })).toThrow(MemoryMathError)
    expect(() => resolveMemR3ControllerSpec({ maxStallRounds: 0 })).toThrow(MemoryMathError)
    expect(() => resolveMemR3ControllerSpec({ slotSatisfiedThreshold: 0 })).toThrow(MemoryMathError)
    expect(() => resolveMemR3ControllerSpec({ slotSatisfiedThreshold: 1.1 })).toThrow(MemoryMathError)
    expect(() => resolveMemR3ControllerSpec({ minCoverageGainForProgress: -0.01 })).toThrow(MemoryMathError)
  })

  it('evaluates weighted/required gap coverage, handles 0/0 => null, and rejects malformed inputs', () => {
    const spec = resolveMemR3ControllerSpec({})
    const slots: EvidenceGapSlot[] = [
      { slotId: 'target_entity', weight: 2.0, required: true },
      { slotId: 'time_constraint', weight: 1.0, required: true },
      { slotId: 'nice_to_have', weight: 1.0, required: false },
    ]
    const evidence: EvidenceSlotObservation[] = [
      { evidenceId: 'e1', slotScores: { target_entity: 0.9, time_constraint: 0.3, unknown_slot: 0.5 } },
      { evidenceId: 'e2', slotScores: { target_entity: 0.6, time_constraint: 0.85, nice_to_have: 0.4 } },
    ]
    const res = evaluateEvidenceGapCoverage(slots, evidence, spec)
    expect(res.perSlotAchieved).toEqual({
      target_entity: 0.9,
      time_constraint: 0.85,
      nice_to_have: 0.4,
    })
    expect(res.weightedCoverage.value).toBeCloseTo((2.0 * 0.9 + 1.0 * 0.85 + 1.0 * 0.4) / 4.0, 12)
    expect(res.requiredCoverage.value).toBeCloseTo((2.0 * 0.9 + 1.0 * 0.85) / 3.0, 12)
    expect(res.resolvedSlotIds).toEqual(['target_entity', 'time_constraint'])
    expect(res.unresolvedSlotIds).toEqual(['nice_to_have'])
    expect(res.unresolvedRequiredSlotIds).toEqual([])
    expect(res.allRequiredResolved).toBe(true)

    // Unresolved required slot case
    const partial = evaluateEvidenceGapCoverage(slots, [evidence[0]!], spec)
    expect(partial.unresolvedRequiredSlotIds).toEqual(['time_constraint'])
    expect(partial.allRequiredResolved).toBe(false)

    // 0/0 empty or zero-weight slots -> value: null
    const emptyRes = evaluateEvidenceGapCoverage([], [], spec)
    expect(emptyRes.weightedCoverage.value).toBeNull()
    expect(emptyRes.requiredCoverage.value).toBeNull()
    expect(emptyRes.allRequiredResolved).toBe(true)

    // Guard checks
    expect(() => evaluateEvidenceGapCoverage([{ slotId: '', weight: 1, required: true }], [], spec))
      .toThrow(MemoryMathError)
    expect(() => evaluateEvidenceGapCoverage([
      { slotId: 's1', weight: 1, required: true },
      { slotId: 's1', weight: 2, required: false },
    ], [], spec)).toThrow(MemoryMathError)
    expect(() => evaluateEvidenceGapCoverage(slots, [{ evidenceId: '', slotScores: {} }], spec))
      .toThrow(MemoryMathError)
    expect(() => evaluateEvidenceGapCoverage(slots, [
      { evidenceId: 'e1', slotScores: {} },
      { evidenceId: 'e1', slotScores: {} },
    ], spec)).toThrow(MemoryMathError)
    expect(() => evaluateEvidenceGapCoverage(slots, [
      { evidenceId: 'e1', slotScores: { target_entity: 1.2 } },
    ], spec)).toThrow(MemoryMathError)
  })

  it('tracks round-to-round marginal coverage progress and stall counter deterministically', () => {
    const spec = resolveMemR3ControllerSpec({ minCoverageGainForProgress: 0.05 })
    const prev = createGapCoverage(0.4, 1.0)
    const nextBig = createGapCoverage(0.6, 1.0)
    const nextTiny = createGapCoverage(0.42, 1.0)
    const empty = createGapCoverage(0, 0)

    const prog = evaluateMemR3RoundProgress(prev, nextBig, 2, 1, spec)
    expect(prog.coverageDelta).toBeCloseTo(0.2, 12)
    expect(prog.madeProgress).toBe(true)
    expect(prog.nextStallRounds).toBe(0)

    const stalledDelta = evaluateMemR3RoundProgress(prev, nextTiny, 1, 0, spec)
    expect(stalledDelta.coverageDelta).toBeCloseTo(0.02, 12)
    expect(stalledDelta.madeProgress).toBe(false)
    expect(stalledDelta.nextStallRounds).toBe(1)

    const stalledZeroEvidence = evaluateMemR3RoundProgress(prev, nextBig, 0, 1, spec)
    expect(stalledZeroEvidence.madeProgress).toBe(false)
    expect(stalledZeroEvidence.nextStallRounds).toBe(2)

    const unweightedProg = evaluateMemR3RoundProgress(empty, empty, 1, 2, spec)
    expect(unweightedProg.coverageDelta).toBeNull()
    expect(unweightedProg.madeProgress).toBe(true)
    expect(unweightedProg.nextStallRounds).toBe(0)
  })

  it('evaluates Stop_k and recommends MATH-012 actions across continue/expand/answer/abstain', () => {
    const spec = resolveMemR3ControllerSpec({
      maxRounds: 3,
      maxStallRounds: 1,
      expandSourceCoverageFloor: 0.25,
    })

    // Gaps resolved -> stop + answer
    const answered = evaluateMemR3Stop({
      round: 1,
      stallRounds: 0,
      unresolvedGapCount: 0,
      budget: { remainingTokens: 1000, remainingSeconds: 5, remainingCalls: 2 },
      acquiredEvidenceCount: 3,
      unexpandedSourceCount: 1,
      currentCoverage: createGapCoverage(1, 1),
    }, spec)
    expect(answered.stop).toBe(true)
    expect(answered.reasons).toEqual(['gaps_resolved'])
    expect(answered.recommendedAction).toBe('answer')
    expect(answered.permittedActions).toEqual(['answer'])

    // Budget exhausted with acquired evidence -> stop + abstain (answer also permitted with gaps)
    const exhaustedWithEv = evaluateMemR3Stop({
      round: 1,
      stallRounds: 0,
      unresolvedGapCount: 2,
      budget: { remainingTokens: 0, remainingSeconds: 5, remainingCalls: 2 },
      acquiredEvidenceCount: 2,
      unexpandedSourceCount: 1,
      currentCoverage: createGapCoverage(0.5, 1),
    }, spec)
    expect(exhaustedWithEv.stop).toBe(true)
    expect(exhaustedWithEv.reasons).toEqual(['tokens_exhausted'])
    expect(exhaustedWithEv.recommendedAction).toBe('abstain')
    expect(exhaustedWithEv.permittedActions).toEqual(['abstain', 'answer'])

    // Stall limit reached with zero evidence -> stop + abstain only
    const stalledEmpty = evaluateMemR3Stop({
      round: 1,
      stallRounds: 1,
      unresolvedGapCount: 2,
      budget: { remainingTokens: 1000, remainingSeconds: 5, remainingCalls: 2 },
      acquiredEvidenceCount: 0,
      unexpandedSourceCount: 0,
      currentCoverage: createGapCoverage(0, 1),
    }, spec)
    expect(stalledEmpty.stop).toBe(true)
    expect(stalledEmpty.reasons).toEqual(['stall_limit_reached'])
    expect(stalledEmpty.permittedActions).toEqual(['abstain'])

    // Continue with unexpanded hits and sufficient coverage -> expand_source
    const expandStep = evaluateMemR3Stop({
      round: 1,
      stallRounds: 0,
      unresolvedGapCount: 1,
      budget: { remainingTokens: 800, remainingSeconds: 4, remainingCalls: 2 },
      acquiredEvidenceCount: 2,
      unexpandedSourceCount: 2,
      currentCoverage: createGapCoverage(0.5, 1),
    }, spec)
    expect(expandStep.stop).toBe(false)
    expect(expandStep.recommendedAction).toBe('expand_source')
    expect(expandStep.permittedActions).toEqual(['retrieve', 'expand_source', 'reflect'])

    // Continue with no unexpanded hits -> retrieve (expand_source excluded)
    const retrieveStep = evaluateMemR3Stop({
      round: 0,
      stallRounds: 0,
      unresolvedGapCount: 2,
      budget: { remainingTokens: 800, remainingSeconds: 4, remainingCalls: 3 },
      acquiredEvidenceCount: 0,
      unexpandedSourceCount: 0,
      currentCoverage: createGapCoverage(0, 0),
    }, spec)
    expect(retrieveStep.stop).toBe(false)
    expect(retrieveStep.recommendedAction).toBe('retrieve')
    expect(retrieveStep.permittedActions).toEqual(['retrieve', 'reflect'])

    // Guard: unexpandedSourceCount > acquiredEvidenceCount
    expect(() => evaluateMemR3Stop({
      round: 0,
      stallRounds: 0,
      unresolvedGapCount: 1,
      budget: { remainingTokens: 100, remainingSeconds: 5, remainingCalls: 1 },
      acquiredEvidenceCount: 1,
      unexpandedSourceCount: 2,
      currentCoverage: createGapCoverage(0.5, 1),
    }, spec)).toThrow(MemoryMathError)
  })

  it('satisfies gap-coverage monotonicity as evidence accumulates (property test)', () => {
    const spec = resolveMemR3ControllerSpec({})
    const unitArb = fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true })

    fc.assert(
      fc.property(
        fc.double({ min: 0.1, max: 5, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.1, max: 5, noNaN: true, noDefaultInfinity: true }),
        unitArb,
        unitArb,
        unitArb,
        unitArb,
        (w1, w2, a1, a2, b1, b2) => {
          const slots: EvidenceGapSlot[] = [
            { slotId: 's1', weight: w1, required: true },
            { slotId: 's2', weight: w2, required: true },
          ]
          const r1 = evaluateEvidenceGapCoverage(
            slots,
            [{ evidenceId: 'e1', slotScores: { s1: a1, s2: a2 } }],
            spec,
          )
          const r2 = evaluateEvidenceGapCoverage(
            slots,
            [
              { evidenceId: 'e1', slotScores: { s1: a1, s2: a2 } },
              { evidenceId: 'e2', slotScores: { s1: b1, s2: b2 } },
            ],
            spec,
          )
          expect(r2.weightedCoverage.value!).toBeGreaterThanOrEqual(r1.weightedCoverage.value! - 1e-12)
          expect(r2.unresolvedRequiredSlotIds.length).toBeLessThanOrEqual(r1.unresolvedRequiredSlotIds.length)
        },
      ),
      { numRuns: 100 },
    )
  })
})

describe('v2 multi-layer RRF fusion with dedup key (Ch. 15.5 / MATH-052 / RET-04)', () => {
  interface Payload {
    readonly parentId: string
    readonly text: string
  }

  it('resolves profile defaults and fuses L0+L1+L2 with within-list dedup and compaction', () => {
    const plastSpec = resolveMultiLayerRrfSpec({ profile: 'plastmem_pinned' })
    expect(plastSpec.k).toBe(30)
    expect(plastSpec.withinListDedup).toBe('best_rank')
    expect(plastSpec.rankNormalization).toBe('preserve_original_rank')

    const balSpec = resolveMultiLayerRrfSpec({ profile: 'evidence_balanced' })
    expect(balSpec.k).toBe(60)
    expect(() => resolveMultiLayerRrfSpec({ profile: 'custom', k: 0 })).toThrow(MemoryMathError)

    const lists: MultiLayerRankedList<Payload>[] = [
      {
        listId: 'l0_bm25',
        weight: 1.0,
        items: [
          { id: 'l0_c1', rank: 1, layer: 'L0', payload: { parentId: 'obs_A', text: 'chunk 1' } },
          { id: 'l0_c2', rank: 2, layer: 'L0', payload: { parentId: 'obs_A', text: 'chunk 2' } },
          { id: 'l0_c3', rank: 3, layer: 'L0', payload: { parentId: 'obs_B', text: 'chunk 3' } },
        ],
      },
      {
        listId: 'l1_episode',
        weight: 0.8,
        items: [
          { id: 'ep_B', rank: 1, layer: 'L1', payload: { parentId: 'obs_B', text: 'episode B' } },
          { id: 'ep_A', rank: 4, layer: 'L1', payload: { parentId: 'obs_A', text: 'episode A' } },
        ],
      },
      {
        listId: 'l2_fact',
        weight: 1.2,
        items: [
          { id: 'fact_A', rank: 2, layer: 'L2', payload: { parentId: 'obs_A', text: 'fact A' } },
        ],
      },
    ]

    // preserve_original_rank: obs_A gets rank 1 in l0_bm25 (chunk 2 collapsed), rank 4 in l1, rank 2 in l2
    const fused = fuseMultiLayerRrf(lists, balSpec, item => item.payload.parentId)
    expect(fused.map(e => e.dedupKey)).toEqual(['obs_A', 'obs_B'])
    const entryA = fused[0]!
    expect(entryA.score.value).toBeCloseTo(1.0 / 61 + 0.8 / 64 + 1.2 / 62, 12)
    expect(entryA.representative.id).toBe('fact_A') // 1.2/62 > 1.0/61 > 0.8/64
    expect(entryA.contributingLayers).toEqual(['L0', 'L1', 'L2'])
    expect(entryA.collapsedItems.map(c => c.item.id)).toEqual(['l0_c1', 'l0_c2', 'ep_A', 'fact_A'])

    const entryB = fused[1]!
    expect(entryB.score.value).toBeCloseTo(1.0 / 63 + 0.8 / 61, 12)
    expect(entryB.listRanks).toEqual({ l0_bm25: 3, l1_episode: 1 })

    // compact_after_dedup: obs_B moves from rank 3 -> rank 2 in l0_bm25 because l0_c2 collapsed!
    const compactSpec = resolveMultiLayerRrfSpec({
      profile: 'evidence_balanced',
      withinListDedup: 'best_rank',
      rankNormalization: 'compact_after_dedup',
    })
    const compacted = fuseMultiLayerRrf(lists, compactSpec, item => item.payload.parentId)
    const compactB = compacted.find(e => e.dedupKey === 'obs_B')!
    expect(compactB.listRanks['l0_bm25']).toBe(2)
    expect(compactB.score.value).toBeCloseTo(1.0 / 62 + 0.8 / 61, 12)

    // first_seen dedup + tie-break branches
    const firstSeenSpec = resolveMultiLayerRrfSpec({
      profile: 'evidence_balanced',
      withinListDedup: 'first_seen',
    })
    const tiedLists: MultiLayerRankedList<Payload>[] = [
      {
        listId: 'b_list',
        weight: 1,
        items: [
          { id: 'x2', rank: 5, layer: 'L0', payload: { parentId: 'p1', text: 'first' } },
          { id: 'x1', rank: 1, layer: 'L0', payload: { parentId: 'p1', text: 'better' } },
        ],
      },
      {
        listId: 'a_list',
        weight: 1,
        items: [
          { id: 'y1', rank: 5, layer: 'L1', payload: { parentId: 'p1', text: 'equal_a' } },
          { id: 'z1', rank: 5, layer: 'L1', payload: { parentId: 'p0', text: 'tie_p0' } },
        ],
      },
    ]
    const firstSeenRes = fuseMultiLayerRrf(tiedLists, firstSeenSpec, item => item.payload.parentId)
    expect(firstSeenRes[0]!.listRanks['b_list']).toBe(5)
    expect(firstSeenRes[0]!.representative.id).toBe('y1') // equal contrib & rank, 'a_list' < 'b_list'

    // best_rank equal-rank ID tie-break within list
    const equalRankInList: MultiLayerRankedList<Payload>[] = [
      {
        listId: 'l0',
        weight: 1,
        items: [
          { id: 'b_item', rank: 2, layer: 'L0', payload: { parentId: 'k1', text: 'b' } },
          { id: 'a_item', rank: 2, layer: 'L0', payload: { parentId: 'k1', text: 'a' } },
          { id: 'c_item', rank: 1, layer: 'L0', payload: { parentId: 'k0', text: 'c' } },
          { id: 'd_item', rank: 1, layer: 'L0', payload: { parentId: 'k2', text: 'd' } },
        ],
      },
    ]
    const equalRes = fuseMultiLayerRrf(equalRankInList, balSpec, item => item.payload.parentId)
    expect(equalRes.map(e => e.dedupKey)).toEqual(['k0', 'k2', 'k1'])
    expect(equalRes[2]!.representative.id).toBe('a_item')

    // Validation guards
    expect(() => fuseMultiLayerRrf([{ listId: '', weight: 1, items: [] }], balSpec, i => i.id))
      .toThrow(MemoryMathError)
    expect(() => fuseMultiLayerRrf([
      { listId: 'l0', weight: 1, items: [] },
      { listId: 'l0', weight: 1, items: [] },
    ], balSpec, i => i.id)).toThrow(MemoryMathError)
    expect(() => fuseMultiLayerRrf([
      { listId: 'l0', weight: -0.1, items: [] },
    ], balSpec, i => i.id)).toThrow(MemoryMathError)
    expect(() => fuseMultiLayerRrf([
      { listId: 'l0', weight: 1, items: [{ id: '', rank: 1, layer: 'L0', payload: { parentId: 'p', text: '' } }] },
    ], balSpec, i => i.payload.parentId)).toThrow(MemoryMathError)
    expect(() => fuseMultiLayerRrf([
      { listId: 'l0', weight: 1, items: [{ id: 'i1', rank: 1, layer: '', payload: { parentId: 'p', text: '' } }] },
    ], balSpec, i => i.payload.parentId)).toThrow(MemoryMathError)
    expect(() => fuseMultiLayerRrf([
      {
        listId: 'l0',
        weight: 1,
        items: [
          { id: 'i1', rank: 1, layer: 'L0', payload: { parentId: 'p', text: '' } },
          { id: 'i1', rank: 2, layer: 'L0', payload: { parentId: 'p', text: '' } },
        ],
      },
    ], balSpec, i => i.payload.parentId)).toThrow(MemoryMathError)
    expect(() => fuseMultiLayerRrf([
      { listId: 'l0', weight: 1, items: [{ id: 'i1', rank: 1, layer: 'L0', payload: { parentId: '', text: '' } }] },
    ], balSpec, i => i.payload.parentId)).toThrow(MemoryMathError)
  })

  it('is permutation-invariant over list order and deduplication-invariant for worse duplicate chunks (property test)', () => {
    const spec = resolveMultiLayerRrfSpec({ profile: 'evidence_balanced' })
    fc.assert(
      fc.property(
        fc.double({ min: 0.1, max: 3, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.1, max: 3, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 20 }),
        (w1, w2, r1, r2, extraDelta) => {
          const listA: MultiLayerRankedList<string> = {
            listId: 'list_a',
            weight: w1,
            items: [
              { id: 'a_p1', rank: r1, layer: 'L0', payload: 'parent_1' },
              { id: 'a_p2', rank: r2, layer: 'L0', payload: 'parent_2' },
            ],
          }
          const listADup: MultiLayerRankedList<string> = {
            listId: 'list_a',
            weight: w1,
            items: [
              ...listA.items,
              { id: 'a_p1_dup', rank: r1 + extraDelta, layer: 'L0', payload: 'parent_1' },
            ],
          }
          const listB: MultiLayerRankedList<string> = {
            listId: 'list_b',
            weight: w2,
            items: [
              { id: 'b_p2', rank: r1, layer: 'L2', payload: 'parent_2' },
              { id: 'b_p1', rank: r2, layer: 'L2', payload: 'parent_1' },
            ],
          }

          const resAB = fuseMultiLayerRrf([listA, listB], spec, i => i.payload)
          const resBA = fuseMultiLayerRrf([listB, listA], spec, i => i.payload)
          const resDup = fuseMultiLayerRrf([listADup, listB], spec, i => i.payload)

          expect(resBA.map(e => e.dedupKey)).toEqual(resAB.map(e => e.dedupKey))
          expect(resBA.map(e => e.representative.id)).toEqual(resAB.map(e => e.representative.id))
          expect(resDup.map(e => e.dedupKey)).toEqual(resAB.map(e => e.dedupKey))
          for (const [idx, entry] of resAB.entries()) {
            expect(resBA[idx]!.score.value).toBeCloseTo(entry.score.value, 12)
            expect(resDup[idx]!.score.value).toBeCloseTo(entry.score.value, 12)
          }
        },
      ),
      { numRuns: 100 },
    )
  })
})

describe('v2 chronological supersession ordering & bitemporal timeline (Ch. 5.6 / MATH-030 / MATH-031 / Ch. 24.3)', () => {
  const dec01 = Date.UTC(2026, 11, 1, 0, 0, 0)
  const dec05_1500 = Date.UTC(2026, 11, 5, 15, 0, 0)
  const dec05_1501 = Date.UTC(2026, 11, 5, 15, 1, 0)
  const dec05_1502 = Date.UTC(2026, 11, 5, 15, 2, 0)
  const dec05_1505 = Date.UTC(2026, 11, 5, 15, 5, 0)
  const dec10 = Date.UTC(2026, 11, 10, 0, 0, 0)

  it('reproduces Ch. 24.3 bitemporal rows exactly across current-knowledge and past-knowledge As-Of queries', () => {
    const f1r1: ChronologicalSupersessionRecord = {
      id: 'F1-r1',
      validFromMs: dec01,
      validToMs: null,
      recordedFromMs: dec01,
      recordedToMs: dec05_1502,
      seq: 1,
    }
    const f1r2: ChronologicalSupersessionRecord = {
      id: 'F1-r2',
      validFromMs: dec01,
      validToMs: dec05_1500,
      recordedFromMs: dec05_1502,
      recordedToMs: null,
      seq: 2,
    }
    const f2r1: ChronologicalSupersessionRecord = {
      id: 'F2-r1',
      validFromMs: dec05_1500,
      validToMs: null,
      recordedFromMs: dec05_1502,
      recordedToMs: null,
      seq: 3,
    }

    // Current-knowledge query about 15:01 (tau_v = 15:01, tau_r = 15:05) -> only F2-r1 visible
    expect(isRecordVisibleAtAsOf(f1r1, { validAtMs: dec05_1501, recordedAtMs: dec05_1505 }, false, true)).toBe(false)
    expect(isRecordVisibleAtAsOf(f1r2, { validAtMs: dec05_1501, recordedAtMs: dec05_1505 }, false, true)).toBe(false)
    expect(isRecordVisibleAtAsOf(f2r1, { validAtMs: dec05_1501, recordedAtMs: dec05_1505 }, false, true)).toBe(true)

    // Past-knowledge query at 15:01 (tau_v = 15:01, tau_r = 15:01) -> only F1-r1 visible, F2-r1 not_yet_recorded!
    const spec = resolveChronologicalTimelineSpec({})
    expect(spec).toEqual(DEFAULT_CHRONOLOGICAL_TIMELINE_SPEC)
    const pastTimeline = orderChronologicalTimeline(
      [f2r1, f1r2, f1r1],
      { validAtMs: dec05_1501, recordedAtMs: dec05_1501 },
      spec,
    )
    expect(pastTimeline.entries.map(e => [e.record.id, e.status])).toEqual([
      ['F1-r1', 'current_latest'],
      ['F1-r2', 'not_yet_recorded'],
      ['F2-r1', 'not_yet_recorded'],
    ])
    expect(pastTimeline.visibleIds).toEqual(['F1-r1'])
    expect(pastTimeline.currentLatestIds).toEqual(['F1-r1'])

    // Current-knowledge timeline at 15:05 -> F1-r1 superseded, F1-r2 earlier, F2-r1 current_latest
    const currentTimeline = orderChronologicalTimeline(
      [f2r1, f1r1, f1r2],
      { validAtMs: dec05_1505, recordedAtMs: dec05_1505 },
      spec,
    )
    expect(currentTimeline.entries.map(e => [e.record.id, e.status])).toEqual([
      ['F1-r1', 'superseded'],
      ['F1-r2', 'earlier'],
      ['F2-r1', 'current_latest'],
    ])
    expect(currentTimeline.visibleIds).toEqual(['F2-r1'])
    expect(currentTimeline.currentLatestIds).toEqual(['F2-r1'])
  })

  it('handles scheduled_future, unknown validFromMs, single- vs multi-valued slots, and invalid records', () => {
    expect(resolveChronologicalOrderSpec({})).toEqual(DEFAULT_CHRONOLOGICAL_ORDER_SPEC)

    const undated: ChronologicalSupersessionRecord = {
      id: 'undated',
      validFromMs: null,
      validToMs: null,
      recordedFromMs: dec01,
      recordedToMs: null,
      seq: 1,
    }
    const activeA: ChronologicalSupersessionRecord = {
      id: 'active_a',
      validFromMs: dec01,
      validToMs: null,
      recordedFromMs: dec01,
      recordedToMs: null,
      seq: 2,
    }
    const activeB: ChronologicalSupersessionRecord = {
      id: 'active_b',
      validFromMs: dec05_1500,
      validToMs: null,
      recordedFromMs: dec05_1502,
      recordedToMs: null,
      seq: 3,
    }
    const futurePlan: ChronologicalSupersessionRecord = {
      id: 'future_plan',
      validFromMs: dec10,
      validToMs: null,
      recordedFromMs: dec05_1502,
      recordedToMs: null,
      seq: 4,
    }

    // Single-valued slot: active_a is superseded by active_b; undated is earlier (not visible); future_plan is scheduled_future
    const singleSpec = resolveChronologicalTimelineSpec({
      order: { nullValidFromPolicy: 'nulls_last', allowZeroWidthInterval: true },
      treatUnknownValidFromAsVisible: false,
      singleValuedSlot: true,
    })
    const singleRes = orderChronologicalTimeline(
      [futurePlan, undated, activeB, activeA],
      { validAtMs: dec05_1505, recordedAtMs: dec05_1505 },
      singleSpec,
    )
    expect(singleRes.entries.map(e => [e.record.id, e.status])).toEqual([
      ['active_a', 'superseded'],
      ['active_b', 'current_latest'],
      ['future_plan', 'scheduled_future'],
      ['undated', 'earlier'],
    ])

    // Multi-valued slot with unknown validFromMs visible
    const multiSpec = resolveChronologicalTimelineSpec({
      treatUnknownValidFromAsVisible: true,
      singleValuedSlot: false,
    })
    const multiRes = orderChronologicalTimeline(
      [activeA, activeB, undated],
      { validAtMs: dec05_1505, recordedAtMs: dec05_1505 },
      multiSpec,
    )
    expect(multiRes.currentLatestIds).toEqual(['active_a', 'active_b', 'undated'])
    expect(isRecordVisibleAtAsOf(undated, { validAtMs: dec05_1505, recordedAtMs: dec05_1505 }, true, true)).toBe(true)

    // Explicit tie-break hierarchy: validFromMs -> recordedFromMs -> seq -> validToMs -> recordedToMs -> id
    const baseRec: ChronologicalSupersessionRecord = {
      id: 'b_id',
      validFromMs: dec01,
      validToMs: dec05_1500,
      recordedFromMs: dec01,
      recordedToMs: dec05_1502,
      seq: 5,
    }
    expect(compareChronologicalSupersession(
      baseRec,
      { ...baseRec, recordedToMs: null },
      DEFAULT_CHRONOLOGICAL_ORDER_SPEC,
    )).toBe(-1)
    expect(compareChronologicalSupersession(
      { ...baseRec, recordedToMs: null },
      baseRec,
      DEFAULT_CHRONOLOGICAL_ORDER_SPEC,
    )).toBe(1)
    expect(compareChronologicalSupersession(
      { ...baseRec, id: 'a_id' },
      baseRec,
      DEFAULT_CHRONOLOGICAL_ORDER_SPEC,
    )).toBe(-1)
    expect(compareChronologicalSupersession(
      { ...baseRec, id: 'c_id' },
      baseRec,
      DEFAULT_CHRONOLOGICAL_ORDER_SPEC,
    )).toBe(1)
    expect(compareChronologicalSupersession(
      baseRec,
      baseRec,
      DEFAULT_CHRONOLOGICAL_ORDER_SPEC,
    )).toBe(0)

    // Validation errors
    expect(() => compareChronologicalSupersession(
      { ...activeA, id: '' },
      activeB,
      DEFAULT_CHRONOLOGICAL_ORDER_SPEC,
    )).toThrow(MemoryMathError)
    expect(() => compareChronologicalSupersession(
      { ...activeA, validFromMs: dec05_1500, validToMs: dec01 },
      activeB,
      DEFAULT_CHRONOLOGICAL_ORDER_SPEC,
    )).toThrow(MemoryMathError)
    expect(() => compareChronologicalSupersession(
      { ...activeA, recordedFromMs: dec05_1500, recordedToMs: dec01 },
      activeB,
      DEFAULT_CHRONOLOGICAL_ORDER_SPEC,
    )).toThrow(MemoryMathError)
    const strictIntervalSpec = resolveChronologicalOrderSpec({ allowZeroWidthInterval: false })
    expect(() => compareChronologicalSupersession(
      { ...activeA, validFromMs: dec01, validToMs: dec01 },
      activeB,
      strictIntervalSpec,
    )).toThrow(MemoryMathError)
    expect(() => compareChronologicalSupersession(
      { ...activeA, recordedFromMs: dec01, recordedToMs: dec01 },
      activeB,
      strictIntervalSpec,
    )).toThrow(MemoryMathError)
    expect(() => orderChronologicalTimeline(
      [activeA, activeA],
      { validAtMs: dec05_1505, recordedAtMs: dec05_1505 },
      singleSpec,
    )).toThrow(MemoryMathError)
  })

  it('satisfies reflexivity, antisymmetry, and transitivity under all 3 nullValidFromPolicy modes (property test)', () => {
    const tsArb = fc.integer({ min: 0, max: 20 })
    const recArb = fc.record({
      id: fc.constantFrom('a', 'b', 'c', 'd'),
      validFromMs: fc.option(tsArb, { nil: null }),
      validEndDelta: fc.option(fc.integer({ min: 0, max: 10 }), { nil: null }),
      recordedFromMs: tsArb,
      recEndDelta: fc.option(fc.integer({ min: 0, max: 10 }), { nil: null }),
      seq: fc.integer({ min: 0, max: 5 }),
    }).map((r): ChronologicalSupersessionRecord => ({
      id: r.id,
      validFromMs: r.validFromMs,
      validToMs: r.validFromMs === null
        ? (r.validEndDelta === null ? null : r.validEndDelta + 5)
        : (r.validEndDelta === null ? null : r.validFromMs + r.validEndDelta),
      recordedFromMs: r.recordedFromMs,
      recordedToMs: r.recEndDelta === null ? null : r.recordedFromMs + r.recEndDelta,
      seq: r.seq,
    }))

    const policies: readonly NullValidFromPolicy[] = ['nulls_last', 'nulls_first', 'fallback_to_recorded_from']
    for (const policy of policies) {
      const spec = resolveChronologicalOrderSpec({ nullValidFromPolicy: policy })
      fc.assert(
        fc.property(recArb, recArb, recArb, (a, b, c) => {
          expect(compareChronologicalSupersession(a, a, spec)).toBe(0)
          const ab = compareChronologicalSupersession(a, b, spec)
          const ba = compareChronologicalSupersession(b, a, spec)
          expect(ab).toBe(-ba === 0 ? 0 : -ba)

          const bc = compareChronologicalSupersession(b, c, spec)
          const ac = compareChronologicalSupersession(a, c, spec)
          if (ab <= 0 && bc <= 0) {
            expect(ac).toBeLessThanOrEqual(0)
          }
          if (ab >= 0 && bc >= 0) {
            expect(ac).toBeGreaterThanOrEqual(0)
          }
        }),
        { numRuns: 150 },
      )
    }
  })
})
