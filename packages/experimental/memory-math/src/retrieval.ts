/**
 * Retrieval scoring, vector normalization & MRL, Reciprocal Rank Fusion,
 * FSRS activation gating, cross-encoder & late-interaction scoring,
 * Authorized Subgraph Personalized PageRank, evidence-gap stopping,
 * token budgets, compression proxy loss, MMR, and budgeted coverage selection.
 *
 * Covers B-06, MATH-010 through MATH-013, MATH-050 through MATH-061,
 * MATH-074 through MATH-079, MATH-081, RET-01 through RET-08, CTX-01, CTX-02,
 * ENC-01, ENC-02, EX-01, and EX-02.
 */

import {
  type ActivationWeightQuantity,
  type LogitQuantity,
  MemoryMathError,
  type RetrievalRelevanceQuantity,
  type SimilarityQuantity,
  assertFinite,
  assertInRange,
  assertIntegerAtLeast,
  assertNonNegative,
  assertPositive,
  assertProbabilityDistribution,
  clip,
  compareStringsDeterministic,
  createLogit,
  createRetrievalRelevance,
  createSimilarity,
  sigmoid,
} from './quantities.ts'

/** BM25 scoring hyperparameters (MATH-050, RET-01, RET-02). */
export interface Bm25Config {
  /** Term-frequency saturation k1 > 0 (standard default 1.2). */
  readonly k1?: number
  /** Document length normalization b in [0, 1] (standard default 0.75). */
  readonly b?: number
  /** Whether to deduplicate repeated query terms (default true per set notation w in q). */
  readonly deduplicateQueryTerms?: boolean
}

/** One ranked candidate item within a retrieval channel (1-based rank). */
export interface RankedCandidate {
  /** Stable unique candidate memory identifier. */
  readonly id: string
  /** 1-based rank integer >= 1 within this channel. */
  readonly rank: number
}

/** One retrieval channel participating in RRF fusion (MATH-052, RET-04). */
export interface RrfChannelInput {
  /** Channel identifier (e.g. 'bm25', 'dense', 'sparse_bge'). */
  readonly channel: string
  /** Non-negative channel weight (default 1). */
  readonly weight?: number
  /** Ranked candidates from this channel (unique IDs, 1-based integer ranks). */
  readonly candidates: readonly RankedCandidate[]
}

/** Explicit RRF configuration profile (Section 2.3 & 15.5). */
export interface RrfConfig {
  /** Explicit profile name so k=30 vs k=60 configurations are never silently conflated. */
  readonly profile: 'handwritten_baseline' | 'plastmem_pinned' | 'evidence_balanced' | 'custom'
  /** Positive smoothing constant k_RRF > 0. */
  readonly k: number
}

/** Frozen RRF config for manuscript baseline (k = 60). */
export const RRF_PROFILE_HANDWRITTEN_BASELINE: RrfConfig = {
  profile: 'handwritten_baseline',
  k: 60,
}

/** Frozen RRF config for pinned Plast-Mem commit 61110345 (k = 30). */
export const RRF_PROFILE_PLASTMEM_PINNED: RrfConfig = {
  profile: 'plastmem_pinned',
  k: 30,
}

/** Frozen RRF config for evidence-balanced primary system (k = 60). */
export const RRF_PROFILE_EVIDENCE_BALANCED: RrfConfig = {
  profile: 'evidence_balanced',
  k: 60,
}

/** Fused RRF output entry sorted by descending score with deterministic ID tie-breaking. */
export interface RrfFusedCandidate {
  /** Candidate memory identifier. */
  readonly id: string
  /** Tagged non-negative RRF relevance score. */
  readonly score: RetrievalRelevanceQuantity
  /** Per-channel 1-based ranks observed for this candidate. */
  readonly channelRanks: Readonly<Record<string, number>>
}

/** Within-list deduplication policy when multiple items map to one dedup key (Ch. 13.2 / Ch. 15.2 step 7). */
export type MultiLayerDedupStrategy = 'best_rank' | 'first_seen'

/** Rank normalization policy applied after within-list deduplication (Ch. 15.5 / MATH-052 / RET-04). */
export type MultiLayerRankNormalization = 'preserve_original_rank' | 'compact_after_dedup'

/** One ranked item inside a multi-layer retrieval list (e.g. L0 passage, L1 episode, L2 fact). */
export interface MultiLayerRankedItem<T> {
  /** Stable item identifier unique within its list. */
  readonly id: string
  /** 1-based integer rank >= 1 within this list. */
  readonly rank: number
  /** Memory pyramid layer identifier (e.g. 'L0', 'L1', 'L2'). */
  readonly layer: string
  /** Typed caller payload preserved without casting. */
  readonly payload: T
}

/** One weighted ranked list participating in multi-layer RRF fusion (Ch. 15.5 / MATH-052 / RET-04). */
export interface MultiLayerRankedList<T> {
  /** Unique non-empty list or channel identifier (e.g. 'l0_bm25', 'l1_dense', 'l2_fact'). */
  readonly listId: string
  /** Explicit non-negative list weight w_ell >= 0. */
  readonly weight: number
  /** Ranked items returned by this list. */
  readonly items: readonly MultiLayerRankedItem<T>[]
}

/** Partial configuration for multi-layer RRF fusion resolved explicitly via `resolveMultiLayerRrfSpec`. */
export interface MultiLayerRrfConfig {
  /** Frozen profile identifier (k=30 for plastmem_pinned; k=60 for evidence_balanced / handwritten_baseline). */
  readonly profile: RrfConfig['profile']
  /** Optional explicit smoothing constant k > 0 (overrides profile default when provided). */
  readonly k?: number
  /** Within-list deduplication strategy when multiple items share a dedup key (default 'best_rank'). */
  readonly withinListDedup?: MultiLayerDedupStrategy
  /** Rank normalization mode after within-list deduplication (default 'preserve_original_rank'). */
  readonly rankNormalization?: MultiLayerRankNormalization
}

/** Fully resolved and validated specification for `fuseMultiLayerRrf`. */
export interface MultiLayerRrfSpec {
  /** Frozen profile identifier recorded on the fused RetrievalRelevanceQuantity channel tag. */
  readonly profile: RrfConfig['profile']
  /** Validated smoothing constant k > 0. */
  readonly k: number
  /** Validated within-list deduplication strategy. */
  readonly withinListDedup: MultiLayerDedupStrategy
  /** Validated rank normalization policy after deduplication. */
  readonly rankNormalization: MultiLayerRankNormalization
}

/** Raw item reference collapsed under a shared multi-layer deduplication key. */
export interface MultiLayerCollapsedItem<T> {
  /** Originating list identifier. */
  readonly listId: string
  /** Original ranked item from that list. */
  readonly item: MultiLayerRankedItem<T>
}

/** One deduplicated and fused candidate output from `fuseMultiLayerRrf` (MATH-052 / RET-04). */
export interface MultiLayerRrfFusedEntry<T> {
  /** Shared deduplication key (e.g. parent observation ID or source memory ID). */
  readonly dedupKey: string
  /** Tagged non-negative fused RRF RetrievalRelevanceQuantity. */
  readonly score: RetrievalRelevanceQuantity
  /** Deterministically selected representative item for this dedupKey. */
  readonly representative: MultiLayerRankedItem<T>
  /** Effective 1-based rank used in each contributing list. */
  readonly listRanks: Readonly<Record<string, number>>
  /** Exact per-list RRF contribution w_ell / (k + r_ell). */
  readonly listContributions: Readonly<Record<string, number>>
  /** All collapsed raw items across lists in deterministic order. */
  readonly collapsedItems: readonly MultiLayerCollapsedItem<T>[]
  /** Sorted unique layer names contributing to this dedupKey. */
  readonly contributingLayers: readonly string[]
}

/** Parameters for controllable FSRS activation gating (MATH-053, RET-07). */
export interface FsrsActivationGateConfig {
  /** Minimum activation floor epsilon in [0, 1] (0 for exact manuscript B-06; > 0 for floored gating). */
  readonly epsilon: number
  /** Decay influence exponent gamma >= 0 (0 disables multiplicative gating identically). */
  readonly gamma: number
}

/** Result of yes/no causal-LLM reranker scoring (MATH-078, RET-05). */
export interface RerankerYesNoResult {
  /** Exact logit difference Delta = l_yes - l_no. */
  readonly logitDiff: LogitQuantity
  /** Uncalibrated sigmoid proxy sigma(l_yes - l_no) in (0, 1); never fact truth probability. */
  readonly proxyRelevance: RetrievalRelevanceQuantity
}

/** Normalized inputs for the interpretable multi-feature ranking formula (RET-06). */
export interface MultiFeatureRankInputs {
  /** Normalized/calibrated query relevance s_hat_rerank. */
  readonly normalizedRerankScore: number
  /** Task-family historical utility estimate u_hat (may be signed). */
  readonly utilityEstimate: number
  /** Evidence reliability and temporal match feature e_hat. */
  readonly evidenceFeature: number
  /** Normalized token/read cost >= 0. */
  readonly normalizedCost: number
}

/** Fitted validation weights for RET-06 multi-feature ranking. */
export interface MultiFeatureRankWeights {
  /** Weight beta_r for relevance. */
  readonly rerankWeight: number
  /** Weight beta_u for historical utility. */
  readonly utilityWeight: number
  /** Weight beta_e for evidence/temporal feature. */
  readonly evidenceWeight: number
  /** Non-negative cost penalty weight beta_c >= 0. */
  readonly costWeight: number
}

/** Semantic edge category in the memory graph (Section 7.4 & 15.8). */
export type GraphEdgeRelation =
  | 'mentions'
  | 'supports'
  | 'supersedes'
  | 'derived_from'
  | 'same_source'
  | 'related_to'
  | 'contradicts'

/** Directed weighted edge in an authorized subgraph for Personalized PageRank. */
export interface AuthorizedGraphEdge {
  /** Source node ID. */
  readonly from: string
  /** Target node ID. */
  readonly to: string
  /** Strictly positive transition weight before row normalization. */
  readonly weight: number
  /** Relation type; `contradicts` edges are rejected from positive probability propagation. */
  readonly relation: GraphEdgeRelation
  /** Authorization status inherited from source scope; false is rejected. */
  readonly authorized: boolean
}

/** Node entry in an authorized subgraph for Personalized PageRank. */
export interface AuthorizedGraphNode {
  /** Node identifier. */
  readonly id: string
  /** Authorization flag verified before subgraph construction; false is rejected. */
  readonly authorized: boolean
}

/** Configuration for Authorized Subgraph Personalized PageRank (MATH-060, MATH-061, RET-08). */
export interface AuthorizedPprConfig {
  /** Random-walk continuation probability alpha in [0, 1). */
  readonly alpha: number
  /** Explicit solver mode distinguishing steady-state convergence from fixed-hop approximation. */
  readonly mode: 'converged' | 'truncated_approx'
  /** L1 convergence threshold epsilon_graph > 0 when mode is 'converged' (default 1e-9). */
  readonly toleranceL1?: number
  /** Maximum iterations in 'converged' mode (default 1000) or exact hop count in 'truncated_approx' mode. */
  readonly maxIterations: number
}

/** Output of Authorized Subgraph Personalized PageRank (MATH-060, RET-08). */
export interface AuthorizedPprResult {
  /** Normalized node visit probabilities sorted by descending score with deterministic ID tie-break. */
  readonly ranks: readonly { readonly id: string; readonly probability: number }[]
  /** Explicit convergence status; never labels fixed-hop truncation as full-graph steady state. */
  readonly convergenceStatus: 'converged' | 'truncated_approx'
  /** Number of sparse iterations executed. */
  readonly iterations: number
  /** Final L1 norm ||r^(n) - r^(n-1)||_1. */
  readonly residualL1: number
  /** Total probability mass sum_i r_i (should be 1 within floating tolerance). */
  readonly totalMass: number
}

/** Multi-dimensional stopping state for the evidence-gap retrieval loop (MATH-010, MATH-013). */
export interface RetrievalStopState {
  /** Count of unresolved information gaps |G_k| >= 0. */
  readonly unresolvedGapCount: number
  /** Remaining token budget b_k^tok. */
  readonly remainingTokens: number
  /** Remaining wall-clock seconds b_k^sec. */
  readonly remainingSeconds: number
  /** Remaining model/search calls b_k^call. */
  readonly remainingCalls: number
  /** Completed retrieval round index k >= 0. */
  readonly round: number
  /** Maximum allowed retrieval rounds K_max >= 1. */
  readonly maxRounds: number
  /** Consecutive rounds without new validated evidence stall_k >= 0. */
  readonly stallRounds: number
  /** Maximum permitted consecutive stall rounds H >= 1. */
  readonly maxStallRounds: number
}

/** Reason codes explaining why the retrieval loop stopped (MATH-013). */
export type RetrievalStopReason =
  | 'gaps_resolved'
  | 'tokens_exhausted'
  | 'seconds_exhausted'
  | 'calls_exhausted'
  | 'max_rounds_reached'
  | 'stall_limit_reached'

/** Deterministic stop decision for iterative evidence-gap retrieval (MATH-013). */
export interface RetrievalStopDecision {
  /** True iff at least one stop condition is triggered. */
  readonly stop: boolean
  /** Exact stop conditions satisfied (empty when stop is false). */
  readonly reasons: readonly RetrievalStopReason[]
}

/** Token budget inputs for context assembly (CTX-01). */
export interface MemoryTokenBudgetInputs {
  /** Model serving context limit C_ctx >= 0. */
  readonly contextLimitTokens: number
  /** System prompt tokens B_sys >= 0. */
  readonly systemTokens: number
  /** Current user turn tokens B_user >= 0. */
  readonly userTokens: number
  /** Tool definition tokens B_tools >= 0. */
  readonly toolTokens: number
  /** Recent working trajectory tokens B_recent >= 0. */
  readonly recentTokens: number
  /** Reserved generation output tokens B_out >= 0. */
  readonly outputReserveTokens: number
  /** Template and tokenizer estimation margin B_margin >= 0. */
  readonly marginTokens: number
}

/** Exact result of CTX-01 token budget computation. */
export interface MemoryTokenBudgetResult {
  /** Raw computed B_mem (may be <= 0 when context is oversubscribed). */
  readonly memoryBudgetTokens: number
  /** Non-negative token deficit when memoryBudgetTokens < 0, else 0. */
  readonly deficitTokens: number
  /** True iff memoryBudgetTokens > 0. */
  readonly feasible: boolean
}

/** Token budget inputs for pre-call model request checking (MATH-079). */
export interface ModelRequestBudgetInputs {
  /** System prompt tokens T_sys >= 0. */
  readonly systemTokens: number
  /** Episode or query input tokens T_input >= 0. */
  readonly inputTokens: number
  /** Prior facts tokens T_prior >= 0. */
  readonly priorTokens: number
  /** Prompt-injected schema/format overhead T_schema >= 0 (0 if engine enforces schema outside prompt). */
  readonly schemaTokens: number
  /** Reserved generation output tokens T_reserve >= 0. */
  readonly reserveTokens: number
  /** Serving context limit L_serve > 0. */
  readonly serveLimitTokens: number
}

/** Result of MATH-079 pre-call request budget validation. */
export interface ModelRequestBudgetResult {
  /** Sum of all input, overhead, and output reserve tokens. */
  readonly totalRequiredTokens: number
  /** Remaining headroom L_serve - totalRequiredTokens (negative when over budget). */
  readonly remainingHeadroomTokens: number
  /** True iff totalRequiredTokens <= serveLimitTokens. */
  readonly fits: boolean
}

/** Weights for the compression proxy loss (MATH-055, ENC-01). */
export interface CompressionProxyWeights {
  /** Length penalty lambda_L >= 0. */
  readonly tokenWeight: number
  /** Omission penalty lambda_O >= 0. */
  readonly omissionWeight: number
  /** Unsupported assertion penalty lambda_H >= 0. */
  readonly unsupportedWeight: number
}

/** Candidate item for Maximal Marginal Relevance selection (MATH-057). */
export interface MmrCandidate {
  /** Stable unique candidate identifier. */
  readonly id: string
  /** Normalized relevance score Rel(d, q) on the same scale as Sim(d, a). */
  readonly relevance: number
  /** Optional rendered token cost > 0 when selecting under a hard token budget. */
  readonly renderedTokens?: number
}

/** Configuration for MMR greedy selection (MATH-057). */
export interface MmrConfig {
  /** Relevance-vs-diversity trade-off lambda in [0, 1]. */
  readonly lambda: number
  /** Maximum number of items to select (integer >= 0). */
  readonly maxItems: number
  /** Optional hard rendered token budget B_M. */
  readonly maxTokens?: number
}

/** One selected MMR item with its marginal objective value at selection time. */
export interface MmrSelectionEntry {
  /** Selected candidate ID. */
  readonly id: string
  /** Marginal MMR objective value at selection step. */
  readonly mmrScore: number
  /** Relevance component Rel(d, q). */
  readonly relevance: number
  /** Maximum redundancy max_{a in A} Sim(d, a) (0 for the first item). */
  readonly maxRedundancy: number
}

/** Weighted evidence slot requirement for coverage optimization (MATH-059, CTX-02). */
export interface CoverageRequirement {
  /** Evidence slot identifier. */
  readonly slotId: string
  /** Non-negative slot importance weight omega_j >= 0. */
  readonly weight: number
}

/** Candidate memory with rendered token cost and per-slot coverage scores (MATH-058, MATH-059, CTX-02). */
export interface CoverageCandidate {
  /** Stable unique candidate identifier. */
  readonly id: string
  /** Final rendered token cost l_d > 0 (including source ref, timestamp, conflict markers, template). */
  readonly renderedTokens: number
  /** Map from slotId to coverage score c_{jd} in [0, 1]. */
  readonly slotCoverage: Readonly<Record<string, number>>
  /** Non-negative extra relevance r_d >= 0 (MATH-059). */
  readonly extraRelevance?: number
  /** Whether this candidate is a mandatory constraint that must be reserved first when budget allows. */
  readonly mandatory?: boolean
}

/** Configuration for budgeted coverage optimization (MATH-058, MATH-059, CTX-02). */
export interface CoverageOptimizationConfig {
  /** Weight mu >= 0 on additive relevance sum r_d (MATH-059, default 0). */
  readonly relevanceWeightMu?: number
  /** Redundancy penalty lambda_d >= 0 (CTX-02, default 0). */
  readonly redundancyWeightLambda?: number
  /** Optional set redundancy function Redundancy(A) >= 0 used when redundancyWeightLambda > 0. */
  readonly redundancyFn?: (selectedIds: readonly string[]) => number
  /**
   * When true and costs are non-uniform with redundancyWeightLambda === 0, compares the
   * marginal-gain-per-token greedy set against the best feasible single item (classic knapsack safeguard).
   */
  readonly useBestOfSingleAndGreedy?: boolean
}

/** Explicit theoretical guarantee classification documenting MATH-059 / CTX-02 preconditions. */
export type CoverageTheoreticalGuarantee =
  | 'monotone_submodular_cardinality_1_minus_1_over_e'
  | 'monotone_submodular_knapsack_best_of_two'
  | 'auditable_heuristic_no_submodular_guarantee'

/** Output of budgeted coverage selection (MATH-058, MATH-059, CTX-02). */
export interface CoverageSelectionResult {
  /** Selected candidate IDs in selection order. */
  readonly selectedIds: readonly string[]
  /** Total rendered tokens consumed (guaranteed <= budgetTokens). */
  readonly totalTokens: number
  /** Evaluated utility U(A, q) of the selected set. */
  readonly utility: number
  /** Per-slot achieved maximum coverage max_{d in A} c_{jd} (0 when A is empty). */
  readonly slotCoverageAchieved: Readonly<Record<string, number>>
  /** Explicit annotation of which theoretical approximation guarantee (if any) applies. */
  readonly theoreticalGuarantee: CoverageTheoreticalGuarantee
  /** Mandatory candidate IDs that could not fit inside budgetTokens. */
  readonly unplacedMandatoryIds: readonly string[]
}

/**
 * Compute positive-IDF BM25 inverse document frequency (MATH-050, RET-02).
 * IDF(w) = log(1 + (N - n_w + 0.5) / (n_w + 0.5)).
 * @param docCountN - total indexed documents N >= 0.
 * @param docFreqNw - document frequency n_w in [0, N].
 * @returns non-negative IDF value.
 */
export function bm25Idf(docCountN: number, docFreqNw: number): number {
  assertIntegerAtLeast(docCountN, 0, 'docCountN')
  assertIntegerAtLeast(docFreqNw, 0, 'docFreqNw')
  if (docFreqNw > docCountN) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `Document frequency n_w (${docFreqNw}) cannot exceed total documents N (${docCountN})`,
    )
  }
  return Math.log(1 + (docCountN - docFreqNw + 0.5) / (docFreqNw + 0.5))
}

/**
 * Compute BM25 lexical relevance score using the positive-IDF variant (MATH-050, RET-01, RET-02).
 * @param queryTerms - tokenized query terms.
 * @param docTermFreqs - term frequency map tf(w, d) >= 0 for the candidate document.
 * @param docLength - tokenized document length |d| >= 0.
 * @param avgDocLength - corpus average document length L_bar > 0.
 * @param docCountN - corpus document count N >= 0.
 * @param docFreqs - map of corpus document frequencies n_w in [0, N].
 * @param config - BM25 parameters (k1 > 0, b in [0, 1], query term deduplication).
 * @returns tagged non-negative BM25 RetrievalRelevanceQuantity.
 */
export function bm25Score(
  queryTerms: readonly string[],
  docTermFreqs: Readonly<Record<string, number>>,
  docLength: number,
  avgDocLength: number,
  docCountN: number,
  docFreqs: Readonly<Record<string, number>>,
  config: Bm25Config = {},
): RetrievalRelevanceQuantity {
  const k1 = config.k1 ?? 1.2
  const b = config.b ?? 0.75
  const deduplicate = config.deduplicateQueryTerms ?? true
  assertPositive(k1, 'bm25.k1')
  assertInRange(b, 0, 1, 'bm25.b')
  assertNonNegative(docLength, 'docLength')
  assertPositive(avgDocLength, 'avgDocLength')
  assertIntegerAtLeast(docCountN, 0, 'docCountN')

  const terms = deduplicate ? [...new Set(queryTerms)] : queryTerms
  const lengthNorm = 1 - b + b * (docLength / avgDocLength)
  let score = 0
  for (const term of terms) {
    const tf = docTermFreqs[term] ?? 0
    assertNonNegative(tf, `tf(${term})`)
    if (tf === 0) continue
    const df = docFreqs[term] ?? 0
    const idf = bm25Idf(docCountN, df)
    score += idf * ((tf * (k1 + 1)) / (tf + k1 * lengthNorm))
  }
  return createRetrievalRelevance(score, 'bm25', 'bm25_nonnegative')
}

/**
 * Compute Euclidean L2 norm ||v||_2 of a finite real vector.
 * @param vector - non-empty numeric vector.
 * @returns non-negative L2 norm.
 */
export function l2Norm(vector: readonly number[]): number {
  if (vector.length === 0) {
    throw new MemoryMathError('ZERO_NORM', 'Vector must be non-empty')
  }
  let sumSq = 0
  for (const [i, x] of vector.entries()) {
    assertFinite(x, `vector[${i}]`)
    sumSq += x * x
  }
  return Math.sqrt(sumSq)
}

/**
 * L2-normalize an embedding vector while rejecting non-finite or near-zero-norm outputs (MATH-074, ENC-02).
 * Never turns a zero vector into a silently accepted embedding.
 * @param vector - raw embedding vector.
 * @param minNormEps - minimum acceptable L2 norm > 0 (default 1e-12).
 * @returns unit-length normalized vector.
 */
export function normalizeVector(vector: readonly number[], minNormEps = 1e-12): number[] {
  assertPositive(minNormEps, 'minNormEps')
  const norm = l2Norm(vector)
  if (norm <= minNormEps) {
    throw new MemoryMathError(
      'ZERO_NORM',
      `Embedding norm (${norm}) is <= minNormEps (${minNormEps}); refuse to index degenerate vector`,
    )
  }
  return vector.map(x => x / norm)
}

/**
 * Compute dense cosine similarity s_dense(q, d) (MATH-051, RET-03).
 * Rejects dimension mismatch, non-finite values, and zero/near-zero norms.
 * @param queryVector - query vector e(q).
 * @param docVector - document vector e(d).
 * @param minNormEps - minimum acceptable norm (default 1e-12).
 * @returns tagged SimilarityQuantity in [-1, 1].
 */
export function cosineSimilarity(
  queryVector: readonly number[],
  docVector: readonly number[],
  minNormEps = 1e-12,
): SimilarityQuantity {
  assertPositive(minNormEps, 'minNormEps')
  if (queryVector.length === 0 || docVector.length === 0) {
    throw new MemoryMathError('ZERO_NORM', 'Vectors for cosineSimilarity must be non-empty')
  }
  if (queryVector.length !== docVector.length) {
    throw new MemoryMathError(
      'DIMENSION_MISMATCH',
      `cosineSimilarity dimension mismatch: ${queryVector.length} vs ${docVector.length}`,
    )
  }
  let dot = 0
  let normSqQ = 0
  let normSqD = 0
  for (const [i, q] of queryVector.entries()) {
    const d = docVector[i] ?? Number.NaN
    assertFinite(q, `queryVector[${i}]`)
    assertFinite(d, `docVector[${i}]`)
    dot += q * d
    normSqQ += q * q
    normSqD += d * d
  }
  const normQ = Math.sqrt(normSqQ)
  const normD = Math.sqrt(normSqD)
  if (normQ <= minNormEps || normD <= minNormEps) {
    throw new MemoryMathError(
      'ZERO_NORM',
      `Zero or near-zero vector norm in cosineSimilarity (normQ=${normQ}, normD=${normD})`,
    )
  }
  return createSimilarity(clip(dot / (normQ * normD), -1, 1), 'cosine')
}

/**
 * Compute dot similarity and unit-sphere squared L2 distance ||z_q - z_d||^2 = 2 - 2 z_q^T z_d (MATH-075).
 * Explicitly verifies unit normalization of both inputs so unnormalized vectors are never conflated.
 * @param unitQuery - unit-norm query vector.
 * @param unitDoc - unit-norm document vector.
 * @param unitTolerance - allowed deviation of ||z||_2 from 1 (default 1e-5).
 * @returns unit dot similarity and exact squared Euclidean distance.
 */
export function unitDotAndSquaredDistance(
  unitQuery: readonly number[],
  unitDoc: readonly number[],
  unitTolerance = 1e-5,
): { readonly similarity: SimilarityQuantity; readonly squaredL2Distance: number } {
  assertPositive(unitTolerance, 'unitTolerance')
  if (unitQuery.length !== unitDoc.length) {
    throw new MemoryMathError(
      'DIMENSION_MISMATCH',
      `unitDotAndSquaredDistance dimension mismatch: ${unitQuery.length} vs ${unitDoc.length}`,
    )
  }
  const normQ = l2Norm(unitQuery)
  const normD = l2Norm(unitDoc)
  if (Math.abs(normQ - 1) > unitTolerance || Math.abs(normD - 1) > unitTolerance) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `MATH-075 requires unit vectors within ${unitTolerance}; received norms (${normQ}, ${normD})`,
    )
  }
  let dot = 0
  for (let i = 0; i < unitQuery.length; i += 1) {
    dot += (unitQuery[i] ?? 0) * (unitDoc[i] ?? 0)
  }
  const clampedDot = clip(dot, -1, 1)
  return {
    similarity: createSimilarity(clampedDot, 'unit_dot'),
    squaredL2Distance: Math.max(0, 2 - 2 * clampedDot),
  }
}

/**
 * Truncate a Matryoshka (MRL) embedding to its leading `targetDim` coordinates and L2-renormalize (MATH-076).
 * @param vector - full-dimension embedding vector of length D.
 * @param targetDim - retained prefix dimension d satisfying 1 <= d <= D.
 * @param minNormEps - minimum acceptable truncated norm before normalization (default 1e-12).
 * @returns unit-length d-dimensional vector z^(d).
 */
export function mrlTruncateAndNormalize(
  vector: readonly number[],
  targetDim: number,
  minNormEps = 1e-12,
): number[] {
  assertIntegerAtLeast(targetDim, 1, 'targetDim')
  if (targetDim > vector.length) {
    throw new MemoryMathError(
      'DIMENSION_MISMATCH',
      `MRL targetDim (${targetDim}) exceeds vector length (${vector.length})`,
    )
  }
  for (const [i, x] of vector.entries()) {
    assertFinite(x, `vector[${i}]`)
  }
  return normalizeVector(vector.slice(0, targetDim), minNormEps)
}

function reciprocalRankContribution(rank: number, weight: number, k: number): number {
  return weight / (k + rank)
}

/**
 * Score one candidate whose contributing channel ranks are already deduplicated.
 * @param ranks - At most one positive integer rank and non-negative weight per channel.
 * @param k - Positive RRF smoothing constant.
 * @returns Weighted reciprocal-rank sum, or zero for an empty set.
 */
export function scoreReciprocalRanks(
  ranks: readonly { readonly rank: number; readonly weight: number }[],
  k: number,
): number {
  if (ranks.length === 0) return 0
  assertPositive(k, 'rrf.k')
  let score = 0
  for (const { rank, weight } of ranks) {
    assertIntegerAtLeast(rank, 1, 'rrf.rank')
    assertNonNegative(weight, 'rrf.weight')
    score += reciprocalRankContribution(rank, weight, k)
  }
  assertNonNegative(score, 'rrf.score')
  return score
}

/**
 * Fuse ranked retrieval channels using Reciprocal Rank Fusion (B-06, MATH-052, RET-04, EX-01).
 * Enforces 1-based integer ranks, rejects duplicate candidate IDs within a single channel,
 * and breaks equal-score ties deterministically by ascending candidate ID.
 * @param channels - list of ranked channels with optional non-negative weights.
 * @param config - explicit RRF profile and smoothing constant k > 0.
 * @returns candidates sorted by descending RRF score, then ascending ID.
 */
export function reciprocalRankFusion(
  channels: readonly RrfChannelInput[],
  config: RrfConfig,
): RrfFusedCandidate[] {
  assertPositive(config.k, 'rrf.k')
  const scoreMap = new Map<string, number>()
  const rankMap = new Map<string, Record<string, number>>()
  const seenChannels = new Set<string>()

  for (const ch of channels) {
    if (seenChannels.has(ch.channel)) {
      throw new MemoryMathError('INVALID_PARAMETERS', `Duplicate RRF channel name '${ch.channel}'`)
    }
    seenChannels.add(ch.channel)
    const weight = ch.weight ?? 1
    assertNonNegative(weight, `channel(${ch.channel}).weight`)
    const seenInChannel = new Set<string>()

    for (const item of ch.candidates) {
      assertIntegerAtLeast(item.rank, 1, `channel(${ch.channel}).rank(${item.id})`)
      if (seenInChannel.has(item.id)) {
        throw new MemoryMathError(
          'INVALID_PARAMETERS',
          `Duplicate candidate '${item.id}' in RRF channel '${ch.channel}'`,
        )
      }
      seenInChannel.add(item.id)
      const contrib = reciprocalRankContribution(item.rank, weight, config.k)
      scoreMap.set(item.id, (scoreMap.get(item.id) ?? 0) + contrib)
      let perChannel = rankMap.get(item.id)
      if (perChannel === undefined) {
        perChannel = {}
        rankMap.set(item.id, perChannel)
      }
      perChannel[ch.channel] = item.rank
    }
  }

  const fused: RrfFusedCandidate[] = []
  for (const [id, totalScore] of scoreMap.entries()) {
    fused.push({
      id,
      score: createRetrievalRelevance(totalScore, `rrf:${config.profile}`, 'rrf_nonnegative'),
      channelRanks: rankMap.get(id) ?? {},
    })
  }

  fused.sort((a, b) => {
    if (b.score.value !== a.score.value) return b.score.value - a.score.value
    return compareStringsDeterministic(a.id, b.id)
  })
  return fused
}

/**
 * Resolve a partial MultiLayerRrfConfig into a validated MultiLayerRrfSpec (Ch. 15.5 / MATH-052 / RET-04).
 * Resolves profile-specific k (30 for `plastmem_pinned`, 60 for other profiles) explicitly here;
 * `fuseMultiLayerRrf` applies zero inline defaults.
 * @param config - multi-layer RRF configuration with explicit profile.
 * @returns fully populated and validated MultiLayerRrfSpec.
 */
export function resolveMultiLayerRrfSpec(config: MultiLayerRrfConfig): MultiLayerRrfSpec {
  const defaultK = config.profile === 'plastmem_pinned' ? 30 : 60
  const k = config.k === undefined ? defaultK : config.k
  assertPositive(k, 'multiLayerRrf.k')
  const withinListDedup: MultiLayerDedupStrategy = config.withinListDedup === undefined
    ? 'best_rank'
    : config.withinListDedup
  const rankNormalization: MultiLayerRankNormalization = config.rankNormalization === undefined
    ? 'preserve_original_rank'
    : config.rankNormalization
  return {
    profile: config.profile,
    k,
    withinListDedup,
    rankNormalization,
  }
}

/**
 * Fuse N weighted ranked lists across memory layers (e.g. L0 + L1 + L2) with explicit key deduplication
 * (Ch. 2.3 B-06, Ch. 13.2, Ch. 15.2 step 7, Ch. 15.5 MATH-052 / RET-04).
 *
 * Within each list, items mapping to the same `dedupKey` are collapsed according to
 * `spec.withinListDedup` (`best_rank` prevents multi-chunk documents from double-counting in RRF),
 * optionally re-compacted (`compact_after_dedup`), and then fused across lists via
 * `sum_ell w_ell / (k + r_ell)`. Ties break deterministically by ascending `dedupKey`.
 * @param lists - N weighted ranked lists with unique non-empty listIds and explicit non-negative weights.
 * @param spec - resolved MultiLayerRrfSpec from `resolveMultiLayerRrfSpec`.
 * @param getDedupKey - pure function mapping `(item, listId)` to a non-empty deduplication key.
 * @returns fused entries sorted by descending RRF score, then ascending `dedupKey`.
 */
export function fuseMultiLayerRrf<T>(
  lists: readonly MultiLayerRankedList<T>[],
  spec: MultiLayerRrfSpec,
  getDedupKey: (item: MultiLayerRankedItem<T>, listId: string) => string,
): MultiLayerRrfFusedEntry<T>[] {
  assertPositive(spec.k, 'spec.k')

  interface DedupGroupAccum {
    score: number
    representative: MultiLayerRankedItem<T>
    repContribution: number
    repRank: number
    repListId: string
    listRanks: Record<string, number>
    listContributions: Record<string, number>
    collapsedItems: MultiLayerCollapsedItem<T>[]
    layers: Set<string>
  }

  interface WithinListWinner {
    readonly dedupKey: string
    item: MultiLayerRankedItem<T>
    readonly firstOrder: number
    readonly collapsed: MultiLayerRankedItem<T>[]
  }

  const seenLists = new Set<string>()
  const groups = new Map<string, DedupGroupAccum>()

  for (const list of lists) {
    if (list.listId.length === 0) {
      throw new MemoryMathError('INVALID_PARAMETERS', 'MultiLayerRankedList.listId must be non-empty')
    }
    if (seenLists.has(list.listId)) {
      throw new MemoryMathError('INVALID_PARAMETERS', `Duplicate multi-layer RRF listId '${list.listId}'`)
    }
    seenLists.add(list.listId)
    assertNonNegative(list.weight, `list(${list.listId}).weight`)

    const seenItemIds = new Set<string>()
    const listWinners = new Map<string, WithinListWinner>()

    for (const [idx, item] of list.items.entries()) {
      if (item.id.length === 0) {
        throw new MemoryMathError('INVALID_PARAMETERS', `Empty item.id in list '${list.listId}'`)
      }
      if (item.layer.length === 0) {
        throw new MemoryMathError('INVALID_PARAMETERS', `Empty item.layer for item '${item.id}' in list '${list.listId}'`)
      }
      if (seenItemIds.has(item.id)) {
        throw new MemoryMathError('INVALID_PARAMETERS', `Duplicate item '${item.id}' in list '${list.listId}'`)
      }
      seenItemIds.add(item.id)
      assertIntegerAtLeast(item.rank, 1, `list(${list.listId}).rank(${item.id})`)

      const dedupKey = getDedupKey(item, list.listId)
      if (dedupKey.length === 0) {
        throw new MemoryMathError(
          'INVALID_PARAMETERS',
          `getDedupKey returned empty key for item '${item.id}' in list '${list.listId}'`,
        )
      }

      const existing = listWinners.get(dedupKey)
      if (existing === undefined) {
        listWinners.set(dedupKey, { dedupKey, item, firstOrder: idx, collapsed: [item] })
      } else {
        existing.collapsed.push(item)
        if (spec.withinListDedup === 'best_rank') {
          const betterRank = item.rank < existing.item.rank
          const tieBetterId = item.rank === existing.item.rank
            && compareStringsDeterministic(item.id, existing.item.id) < 0
          if (betterRank || tieBetterId) {
            existing.item = item
          }
        }
      }
    }

    const orderedWinners = [...listWinners.values()]
    orderedWinners.sort((a, b) => {
      if (a.item.rank !== b.item.rank) return a.item.rank - b.item.rank
      return a.firstOrder - b.firstOrder
    })

    for (const [compactIdx, winner] of orderedWinners.entries()) {
      const effectiveRank = spec.rankNormalization === 'compact_after_dedup'
        ? compactIdx + 1
        : winner.item.rank
      const contribution = list.weight / (spec.k + effectiveRank)
      const rawItems = winner.collapsed

      const group = groups.get(winner.dedupKey)
      if (group === undefined) {
        const layers = new Set<string>()
        const collapsedItems: MultiLayerCollapsedItem<T>[] = []
        for (const raw of rawItems) {
          layers.add(raw.layer)
          collapsedItems.push({ listId: list.listId, item: raw })
        }
        groups.set(winner.dedupKey, {
          score: contribution,
          representative: winner.item,
          repContribution: contribution,
          repRank: effectiveRank,
          repListId: list.listId,
          listRanks: { [list.listId]: effectiveRank },
          listContributions: { [list.listId]: contribution },
          collapsedItems,
          layers,
        })
      } else {
        group.score += contribution
        group.listRanks[list.listId] = effectiveRank
        group.listContributions[list.listId] = contribution
        for (const raw of rawItems) {
          group.layers.add(raw.layer)
          group.collapsedItems.push({ listId: list.listId, item: raw })
        }

        const betterContribution = contribution > group.repContribution
        const equalContribution = contribution === group.repContribution
        const betterRank = equalContribution && effectiveRank < group.repRank
        const equalRank = equalContribution && effectiveRank === group.repRank
        const listCmp = compareStringsDeterministic(list.listId, group.repListId)
        const betterList = equalRank && listCmp < 0
        const betterId = equalRank && listCmp === 0
          && compareStringsDeterministic(winner.item.id, group.representative.id) < 0

        if (betterContribution || betterRank || betterList || betterId) {
          group.representative = winner.item
          group.repContribution = contribution
          group.repRank = effectiveRank
          group.repListId = list.listId
        }
      }
    }
  }

  const fused: MultiLayerRrfFusedEntry<T>[] = []
  for (const [dedupKey, group] of groups.entries()) {
    const contributingLayers = [...group.layers].sort(compareStringsDeterministic)
    group.collapsedItems.sort((a, b) => {
      const listCmp = compareStringsDeterministic(a.listId, b.listId)
      if (listCmp !== 0) return listCmp
      if (a.item.rank !== b.item.rank) return a.item.rank - b.item.rank
      return compareStringsDeterministic(a.item.id, b.item.id)
    })
    fused.push({
      dedupKey,
      score: createRetrievalRelevance(group.score, `multi_layer_rrf:${spec.profile}`, 'rrf_nonnegative'),
      representative: group.representative,
      listRanks: group.listRanks,
      listContributions: group.listContributions,
      collapsedItems: group.collapsedItems,
      contributingLayers,
    })
  }

  fused.sort((a, b) => {
    if (b.score.value !== a.score.value) return b.score.value - a.score.value
    return compareStringsDeterministic(a.dedupKey, b.dedupKey)
  })
  return fused
}

/**
 * Apply controllable FSRS activation gate s_base * [epsilon + (1 - epsilon) * R]^gamma (B-06, MATH-053, RET-07, EX-02).
 * Rejects negative scores and signed reranker logits to prevent ordering inversion.
 * When gamma === 0, evaluates the gate multiplier directly as 1 to avoid 0^0 ambiguity.
 * @param baseScore - non-negative retrieval score or RetrievalRelevanceQuantity.
 * @param activation - FSRS activation weight R in [0, 1] (raw number or ActivationWeightQuantity).
 * @param config - floor epsilon in [0, 1] and decay exponent gamma >= 0.
 * @returns gated non-negative score and the exact applied gate multiplier.
 */
export function applyFsrsActivationGate(
  baseScore: number | RetrievalRelevanceQuantity,
  activation: number | ActivationWeightQuantity,
  config: FsrsActivationGateConfig,
): { readonly gatedScore: number; readonly gateMultiplier: number } {
  let rawBase: number
  if (typeof baseScore === 'number') {
    rawBase = assertFinite(baseScore, 'baseScore')
  } else {
    if (baseScore.scale === 'reranker_signed_logit' || baseScore.scale === 'multi_feature_signed') {
      throw new MemoryMathError(
        'NEGATIVE_SCORE_FOR_ACTIVATION_GATE',
        `Cannot apply multiplicative FSRS activation gate to signed score scale '${baseScore.scale}'; map to non-negative scale first`,
      )
    }
    rawBase = assertFinite(baseScore.value, 'baseScore.value')
  }
  if (rawBase < 0) {
    throw new MemoryMathError(
      'NEGATIVE_SCORE_FOR_ACTIVATION_GATE',
      `FSRS activation gate requires baseScore >= 0 to avoid reversing rank order, received ${rawBase}`,
    )
  }

  const r = typeof activation === 'number' ? activation : activation.value
  assertInRange(r, 0, 1, 'activationWeight')
  assertInRange(config.epsilon, 0, 1, 'epsilon')
  assertNonNegative(config.gamma, 'gamma')

  if (config.gamma === 0) {
    return { gatedScore: rawBase, gateMultiplier: 1 }
  }
  const inner = config.epsilon + (1 - config.epsilon) * r
  const multiplier = inner ** config.gamma
  return {
    gatedScore: rawBase * multiplier,
    gateMultiplier: multiplier,
  }
}

/**
 * Map a single cross-encoder raw logit to (0, 1) via sigmoid (MATH-077).
 * Output is explicitly tagged as an uncalibrated relevance proxy, not factual truth probability.
 * @param rawLogit - finite reranker logit l_i.
 * @param channel - reranker identifier (default 'cross_encoder').
 * @returns tagged LogitQuantity and RetrievalRelevanceQuantity.
 */
export function rerankerSigmoid(
  rawLogit: number,
  channel = 'cross_encoder',
): { readonly logit: LogitQuantity; readonly proxyRelevance: RetrievalRelevanceQuantity } {
  assertFinite(rawLogit, 'rawLogit')
  return {
    logit: createLogit(rawLogit, channel),
    proxyRelevance: createRetrievalRelevance(sigmoid(rawLogit), channel, 'reranker_sigmoid_proxy'),
  }
}

/**
 * Compute causal-LLM yes/no reranker logit difference and softmax/sigmoid score (MATH-078, RET-05).
 * s_i = exp(l_yes) / (exp(l_yes) + exp(l_no)) = sigma(l_yes - l_no).
 * @param logitYes - raw logit for the `yes` token.
 * @param logitNo - raw logit for the `no` token.
 * @param channel - reranker identifier (default 'qwen3_reranker_yes_no').
 * @returns exact logit difference and uncalibrated proxy relevance score.
 */
export function rerankerYesNoLogitDiff(
  logitYes: number,
  logitNo: number,
  channel = 'qwen3_reranker_yes_no',
): RerankerYesNoResult {
  assertFinite(logitYes, 'logitYes')
  assertFinite(logitNo, 'logitNo')
  const diff = logitYes - logitNo
  return {
    logitDiff: createLogit(diff, channel),
    proxyRelevance: createRetrievalRelevance(sigmoid(diff), channel, 'reranker_sigmoid_proxy'),
  }
}

/**
 * Compute MaxSim late-interaction score S_late(q, d) = sum_{i=1}^{|q|} max_{1<=j<=|d|} u_i^T v_j (MATH-081).
 * Expects padding tokens to be stripped prior to calling; validates non-empty finite matching dimensions.
 * @param queryTokenVectors - non-empty array of query token vectors u_i.
 * @param docTokenVectors - non-empty array of document token vectors v_j.
 * @returns tagged late-interaction SimilarityQuantity.
 */
export function lateInteractionScore(
  queryTokenVectors: readonly (readonly number[])[],
  docTokenVectors: readonly (readonly number[])[],
): SimilarityQuantity {
  if (queryTokenVectors.length === 0 || docTokenVectors.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'lateInteractionScore requires non-empty query and doc token vectors')
  }
  const firstQ = queryTokenVectors[0]
  if (firstQ === undefined || firstQ.length === 0) {
    throw new MemoryMathError('DIMENSION_MISMATCH', 'Token vectors must be non-empty')
  }
  const dim = firstQ.length
  for (let i = 0; i < queryTokenVectors.length; i += 1) {
    const u = queryTokenVectors[i]
    if (u === undefined || u.length !== dim) {
      throw new MemoryMathError('DIMENSION_MISMATCH', `Query token vector ${i} has mismatched dimension`)
    }
    for (let k = 0; k < dim; k += 1) assertFinite(u[k] ?? Number.NaN, `query[${i}][${k}]`)
  }
  for (let j = 0; j < docTokenVectors.length; j += 1) {
    const v = docTokenVectors[j]
    if (v === undefined || v.length !== dim) {
      throw new MemoryMathError('DIMENSION_MISMATCH', `Doc token vector ${j} has mismatched dimension`)
    }
    for (let k = 0; k < dim; k += 1) assertFinite(v[k] ?? Number.NaN, `doc[${j}][${k}]`)
  }

  let total = 0
  for (const u of queryTokenVectors) {
    let best = -Infinity
    for (const v of docTokenVectors) {
      let dot = 0
      for (let k = 0; k < dim; k += 1) {
        dot += (u[k] ?? 0) * (v[k] ?? 0)
      }
      if (dot > best) best = dot
    }
    total += best
  }
  return createSimilarity(total, 'late_interaction')
}

/**
 * Evaluate the interpretable multi-feature ranking formula (RET-06).
 * s(m, q) = beta_r * s_rerank + beta_u * u + beta_e * e - beta_c * cost.
 * @param inputs - normalized relevance, utility, evidence, and cost features.
 * @param weights - fitted validation weights.
 * @returns tagged signed multi-feature RetrievalRelevanceQuantity.
 */
export function multiFeatureRankScore(
  inputs: MultiFeatureRankInputs,
  weights: MultiFeatureRankWeights,
): RetrievalRelevanceQuantity {
  assertFinite(inputs.normalizedRerankScore, 'normalizedRerankScore')
  assertFinite(inputs.utilityEstimate, 'utilityEstimate')
  assertFinite(inputs.evidenceFeature, 'evidenceFeature')
  assertNonNegative(inputs.normalizedCost, 'normalizedCost')

  assertFinite(weights.rerankWeight, 'rerankWeight')
  assertFinite(weights.utilityWeight, 'utilityWeight')
  assertFinite(weights.evidenceWeight, 'evidenceWeight')
  assertNonNegative(weights.costWeight, 'costWeight')

  const score = weights.rerankWeight * inputs.normalizedRerankScore
    + weights.utilityWeight * inputs.utilityEstimate
    + weights.evidenceWeight * inputs.evidenceFeature
    - weights.costWeight * inputs.normalizedCost
  return createRetrievalRelevance(score, 'multi_feature_ranker', 'multi_feature_signed')
}

/**
 * Solve sparse iterative Personalized PageRank on an authorized subgraph (MATH-060, MATH-061, RET-08).
 *
 * Enforces:
 * - Every node and edge in the subgraph MUST carry `authorized: true`.
 * - `contradicts` edges are rejected because contradictions belong in the counter-evidence channel.
 * - Dangling nodes (zero outgoing edge weight) redistribute mass back to `seedDistribution` so sum(r) = 1.
 * - Explicit `mode: 'converged' | 'truncated_approx'` avoids presenting fixed-hop truncation as steady state.
 * @param nodes - authorized subgraph nodes.
 * @param edges - authorized positive-weight directed edges (excluding `contradicts`).
 * @param seedDistribution - seed probabilities by node ID. The solver renormalizes sums within 1e-6 of 1.
 * @param config - continuation probability alpha in [0, 1), mode, tolerance, and maxIterations.
 * @returns ranked visit probabilities, convergence status, iteration count, residual L1, and total mass.
 */
export function authorizedSubgraphPpr(
  nodes: readonly AuthorizedGraphNode[],
  edges: readonly AuthorizedGraphEdge[],
  seedDistribution: Readonly<Record<string, number>>,
  config: AuthorizedPprConfig,
): AuthorizedPprResult {
  if (nodes.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'Authorized subgraph must contain at least one node')
  }
  assertFinite(config.alpha, 'alpha')
  if (config.alpha < 0 || config.alpha >= 1) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `PPR alpha must lie in [0, 1), received ${config.alpha}`)
  }
  assertIntegerAtLeast(config.maxIterations, 1, 'maxIterations')
  const toleranceL1 = config.toleranceL1 ?? 1e-9
  assertPositive(toleranceL1, 'toleranceL1')

  const nodeIndex = new Map<string, number>()
  const nodeIds: string[] = []
  for (const node of nodes) {
    if (!node.authorized) {
      throw new MemoryMathError(
        'OUT_OF_DOMAIN',
        `Unauthorized node '${node.id}' must be excluded before PPR subgraph construction`,
      )
    }
    if (nodeIndex.has(node.id)) {
      throw new MemoryMathError('INVALID_PARAMETERS', `Duplicate node '${node.id}' in authorized subgraph`)
    }
    nodeIndex.set(node.id, nodeIds.length)
    nodeIds.push(node.id)
  }

  const n = nodeIds.length
  const vq = new Array<number>(n).fill(0)
  for (const [id, prob] of Object.entries(seedDistribution)) {
    const idx = nodeIndex.get(id)
    if (idx === undefined) {
      throw new MemoryMathError('INVALID_PARAMETERS', `Seed node '${id}' is not present in authorized subgraph`)
    }
    vq[idx] = prob
  }
  assertProbabilityDistribution(vq, 'seedDistribution', 1e-6)
  const seedTotal = vq.reduce((total, prob) => total + prob, 0)
  const seed = vq.map(prob => prob / seedTotal)

  const rowOffsets = new Uint32Array(n + 1)
  const fromIndices = new Uint32Array(edges.length)
  const toIndices = new Uint32Array(edges.length)
  const transitions = new Float64Array(edges.length)
  const maxWeights = new Float64Array(n)

  for (const [index, edge] of edges.entries()) {
    if (!edge.authorized) {
      throw new MemoryMathError(
        'OUT_OF_DOMAIN',
        `Unauthorized edge '${edge.from}' -> '${edge.to}' must be filtered before PPR propagation`,
      )
    }
    if (edge.relation === 'contradicts') {
      throw new MemoryMathError(
        'INVALID_PARAMETERS',
        `Contradiction edge '${edge.from}' -> '${edge.to}' cannot enter positive PPR propagation; route to counter-evidence channel`,
      )
    }
    assertPositive(edge.weight, `edge(${edge.from}->${edge.to}).weight`)
    const fromIdx = nodeIndex.get(edge.from)
    const toIdx = nodeIndex.get(edge.to)
    if (fromIdx === undefined || toIdx === undefined) {
      throw new MemoryMathError(
        'INVALID_PARAMETERS',
        `Edge '${edge.from}' -> '${edge.to}' references node outside authorized subgraph`,
      )
    }
    fromIndices[index] = fromIdx
    toIndices[index] = toIdx
    rowOffsets[fromIdx + 1] = (rowOffsets[fromIdx + 1] ?? 0) + 1
    maxWeights[fromIdx] = Math.max(maxWeights[fromIdx] ?? 0, edge.weight)
  }

  for (let i = 1; i <= n; i += 1) {
    rowOffsets[i] = (rowOffsets[i] ?? 0) + (rowOffsets[i - 1] ?? 0)
  }
  const insertAt = rowOffsets.slice(0, n)
  const targets = new Uint32Array(edges.length)
  for (const [index, edge] of edges.entries()) {
    const source = fromIndices[index] ?? 0
    const slot = insertAt[source] ?? 0
    insertAt[source] = slot + 1
    targets[slot] = toIndices[index] ?? 0
    transitions[slot] = edge.weight / (maxWeights[source] ?? 0)
  }

  // Each non-empty CSR row contains a unit weight after scaling by its largest edge.
  for (let i = 0; i < n; i += 1) {
    const start = rowOffsets[i] ?? 0
    const end = rowOffsets[i + 1] ?? 0
    let scaledTotal = 0
    for (let slot = start; slot < end; slot += 1) scaledTotal += transitions[slot] ?? 0
    for (let slot = start; slot < end; slot += 1) {
      transitions[slot] = (transitions[slot] ?? 0) / scaledTotal
    }
  }

  let r = Float64Array.from(seed)
  let nextR = new Float64Array(n)
  const teleportWeight = 1 - config.alpha
  let residualL1 = Number.POSITIVE_INFINITY
  let iterations = 0
  let converged = false

  for (let iter = 1; iter <= config.maxIterations; iter += 1) {
    for (let i = 0; i < n; i += 1) {
      nextR[i] = teleportWeight * (seed[i] ?? 0)
    }

    let danglingMass = 0
    for (let i = 0; i < n; i += 1) {
      const ri = r[i] ?? 0
      if (ri === 0) continue
      const start = rowOffsets[i] ?? 0
      const end = rowOffsets[i + 1] ?? 0
      if (start === end) {
        danglingMass += ri
        continue
      }
      const scale = config.alpha * ri
      for (let slot = start; slot < end; slot += 1) {
        const target = targets[slot] ?? 0
        nextR[target] = (nextR[target] ?? 0) + scale * (transitions[slot] ?? 0)
      }
    }

    if (danglingMass > 0) {
      const danglingReturn = config.alpha * danglingMass
      for (let i = 0; i < n; i += 1) {
        nextR[i] = (nextR[i] ?? 0) + danglingReturn * (seed[i] ?? 0)
      }
    }

    let l1 = 0
    for (let i = 0; i < n; i += 1) {
      l1 += Math.abs((nextR[i] ?? 0) - (r[i] ?? 0))
    }
    const prior = r
    r = nextR
    nextR = prior
    residualL1 = l1
    iterations = iter

    if (config.mode === 'converged' && l1 < toleranceL1) {
      converged = true
      break
    }
  }

  let totalMass = 0
  const ranks: { readonly id: string; readonly probability: number }[] = []
  for (let i = 0; i < n; i += 1) {
    const prob = r[i] ?? 0
    totalMass += prob
    const id = nodeIds[i]
    if (id !== undefined) {
      ranks.push({ id, probability: prob })
    }
  }
  ranks.sort((a, b) => {
    if (b.probability !== a.probability) return b.probability - a.probability
    return compareStringsDeterministic(a.id, b.id)
  })

  return {
    ranks,
    convergenceStatus: config.mode === 'converged' && converged ? 'converged' : 'truncated_approx',
    iterations,
    residualL1,
    totalMass,
  }
}

/**
 * Evaluate deterministic multi-dimensional retrieval stopping rule Stop_k (MATH-013).
 * Checks each budget dimension independently without adding tokens, seconds, and calls.
 * @param state - current evidence gap count, multi-dimensional budget, round, and stall counters.
 * @returns stop flag and all satisfied stop reasons.
 */
export function evaluateRetrievalStop(state: RetrievalStopState): RetrievalStopDecision {
  assertIntegerAtLeast(state.unresolvedGapCount, 0, 'unresolvedGapCount')
  assertFinite(state.remainingTokens, 'remainingTokens')
  assertFinite(state.remainingSeconds, 'remainingSeconds')
  assertFinite(state.remainingCalls, 'remainingCalls')
  assertIntegerAtLeast(state.round, 0, 'round')
  assertIntegerAtLeast(state.maxRounds, 1, 'maxRounds')
  assertIntegerAtLeast(state.stallRounds, 0, 'stallRounds')
  assertIntegerAtLeast(state.maxStallRounds, 1, 'maxStallRounds')

  const reasons: RetrievalStopReason[] = []
  if (state.unresolvedGapCount === 0) reasons.push('gaps_resolved')
  if (state.remainingTokens <= 0) reasons.push('tokens_exhausted')
  if (state.remainingSeconds <= 0) reasons.push('seconds_exhausted')
  if (state.remainingCalls <= 0) reasons.push('calls_exhausted')
  if (state.round >= state.maxRounds) reasons.push('max_rounds_reached')
  if (state.stallRounds >= state.maxStallRounds) reasons.push('stall_limit_reached')

  return {
    stop: reasons.length > 0,
    reasons,
  }
}

/**
 * Compute exact available memory context budget B_mem (CTX-01).
 * All inputs must be measured under the same answer-model tokenizer.
 * @param inputs - context limit and reserved token budgets per section.
 * @returns raw B_mem, deficit when non-positive, and feasibility boolean.
 */
export function computeMemoryTokenBudget(inputs: MemoryTokenBudgetInputs): MemoryTokenBudgetResult {
  assertIntegerAtLeast(inputs.contextLimitTokens, 0, 'contextLimitTokens')
  assertIntegerAtLeast(inputs.systemTokens, 0, 'systemTokens')
  assertIntegerAtLeast(inputs.userTokens, 0, 'userTokens')
  assertIntegerAtLeast(inputs.toolTokens, 0, 'toolTokens')
  assertIntegerAtLeast(inputs.recentTokens, 0, 'recentTokens')
  assertIntegerAtLeast(inputs.outputReserveTokens, 0, 'outputReserveTokens')
  assertIntegerAtLeast(inputs.marginTokens, 0, 'marginTokens')

  const memoryBudgetTokens = inputs.contextLimitTokens
    - inputs.systemTokens
    - inputs.userTokens
    - inputs.toolTokens
    - inputs.recentTokens
    - inputs.outputReserveTokens
    - inputs.marginTokens

  return {
    memoryBudgetTokens,
    deficitTokens: memoryBudgetTokens < 0 ? -memoryBudgetTokens : 0,
    feasible: memoryBudgetTokens > 0,
  }
}

/**
 * Verify pre-call model request token budget T_sys + T_input + T_prior + T_schema + T_reserve <= L_serve (MATH-079).
 * @param inputs - token counts for the target model tokenizer and serve limit.
 * @returns total required tokens, remaining headroom, and feasibility boolean.
 */
export function checkModelRequestBudget(inputs: ModelRequestBudgetInputs): ModelRequestBudgetResult {
  assertIntegerAtLeast(inputs.systemTokens, 0, 'systemTokens')
  assertIntegerAtLeast(inputs.inputTokens, 0, 'inputTokens')
  assertIntegerAtLeast(inputs.priorTokens, 0, 'priorTokens')
  assertIntegerAtLeast(inputs.schemaTokens, 0, 'schemaTokens')
  assertIntegerAtLeast(inputs.reserveTokens, 0, 'reserveTokens')
  assertIntegerAtLeast(inputs.serveLimitTokens, 1, 'serveLimitTokens')

  const totalRequiredTokens = inputs.systemTokens
    + inputs.inputTokens
    + inputs.priorTokens
    + inputs.schemaTokens
    + inputs.reserveTokens
  const remainingHeadroomTokens = inputs.serveLimitTokens - totalRequiredTokens
  return {
    totalRequiredTokens,
    remainingHeadroomTokens,
    fits: totalRequiredTokens <= inputs.serveLimitTokens,
  }
}

/**
 * Evaluate the engineering compression proxy loss L_compress(z, x) (MATH-055, ENC-01).
 * @param tokenCount - tokenizer length Tokens(z) >= 0.
 * @param omissionCount - omitted critical decisions/negations/numbers/dates/entities >= 0.
 * @param unsupportedCount - unsupported assertions added without source evidence >= 0.
 * @param weights - non-negative weights (lambda_L, lambda_O, lambda_H).
 * @returns non-negative proxy loss.
 */
export function compressionProxyLoss(
  tokenCount: number,
  omissionCount: number,
  unsupportedCount: number,
  weights: CompressionProxyWeights,
): number {
  assertNonNegative(tokenCount, 'tokenCount')
  assertNonNegative(omissionCount, 'omissionCount')
  assertNonNegative(unsupportedCount, 'unsupportedCount')
  assertNonNegative(weights.tokenWeight, 'weights.tokenWeight')
  assertNonNegative(weights.omissionWeight, 'weights.omissionWeight')
  assertNonNegative(weights.unsupportedWeight, 'weights.unsupportedWeight')
  return weights.tokenWeight * tokenCount
    + weights.omissionWeight * omissionCount
    + weights.unsupportedWeight * unsupportedCount
}

/**
 * Greedily select diverse candidates using Maximal Marginal Relevance (MATH-057).
 * Defines redundancy as 0 when the selected set A is empty, and breaks ties deterministically by ID.
 * @param candidates - candidate items with normalized relevance scores.
 * @param similarityFn - pairwise redundancy Sim(d, a) on a scale compatible with candidate relevance.
 * @param config - lambda in [0, 1], maxItems, and optional hard maxTokens cap.
 * @returns ordered list of selected entries with marginal MMR breakdowns.
 */
export function selectMmr(
  candidates: readonly MmrCandidate[],
  similarityFn: (idA: string, idB: string) => number,
  config: MmrConfig,
): MmrSelectionEntry[] {
  assertInRange(config.lambda, 0, 1, 'mmr.lambda')
  assertIntegerAtLeast(config.maxItems, 0, 'mmr.maxItems')
  if (config.maxTokens !== undefined) {
    assertNonNegative(config.maxTokens, 'mmr.maxTokens')
  }

  const seen = new Set<string>()
  for (const c of candidates) {
    if (seen.has(c.id)) {
      throw new MemoryMathError('INVALID_PARAMETERS', `Duplicate candidate ID '${c.id}' in selectMmr`)
    }
    seen.add(c.id)
    assertFinite(c.relevance, `candidate(${c.id}).relevance`)
    if (c.renderedTokens !== undefined) {
      assertPositive(c.renderedTokens, `candidate(${c.id}).renderedTokens`)
    }
  }

  const remaining = new Map(candidates.map(c => [c.id, c]))
  const selected: MmrSelectionEntry[] = []
  let tokensUsed = 0

  while (selected.length < config.maxItems && remaining.size > 0) {
    let bestEntry: MmrSelectionEntry | null = null
    let bestTokens = 0

    for (const cand of remaining.values()) {
      const candTokens = cand.renderedTokens ?? 0
      if (config.maxTokens !== undefined && tokensUsed + candTokens > config.maxTokens) {
        continue
      }
      let maxSim = 0
      if (selected.length > 0) {
        maxSim = -Infinity
        for (const chosen of selected) {
          const sim = assertFinite(similarityFn(cand.id, chosen.id), `Sim(${cand.id}, ${chosen.id})`)
          if (sim > maxSim) maxSim = sim
        }
      }
      const mmrScore = config.lambda * cand.relevance - (1 - config.lambda) * maxSim
      if (
        bestEntry === null
        || mmrScore > bestEntry.mmrScore
        || (mmrScore === bestEntry.mmrScore && compareStringsDeterministic(cand.id, bestEntry.id) < 0)
      ) {
        bestEntry = {
          id: cand.id,
          mmrScore,
          relevance: cand.relevance,
          maxRedundancy: maxSim,
        }
        bestTokens = candTokens
      }
    }

    if (bestEntry === null) break
    selected.push(bestEntry)
    remaining.delete(bestEntry.id)
    tokensUsed += bestTokens
  }

  return selected
}

/**
 * Evaluate coverage-based context utility U(A, q) (MATH-059, CTX-02).
 * U(A, q) = sum_j omega_j * max_{d in A} c_{jd} + mu * sum_{d in A} r_d - lambda_d * Redundancy(A),
 * with max over the empty set defined as 0.
 * @param selected - selected candidate subset A.
 * @param requirements - weighted evidence slot requirements.
 * @param config - additive relevance weight mu >= 0 and optional redundancy penalty.
 * @returns total utility and achieved per-slot maximum coverage.
 */
export function evaluateCoverageUtility(
  selected: readonly CoverageCandidate[],
  requirements: readonly CoverageRequirement[],
  config: CoverageOptimizationConfig = {},
): { readonly utility: number; readonly slotCoverageAchieved: Readonly<Record<string, number>> } {
  const mu = config.relevanceWeightMu ?? 0
  const lambdaD = config.redundancyWeightLambda ?? 0
  assertNonNegative(mu, 'relevanceWeightMu')
  assertNonNegative(lambdaD, 'redundancyWeightLambda')
  if (lambdaD > 0 && config.redundancyFn === undefined) {
    throw new MemoryMathError(
      'INVALID_PARAMETERS',
      'redundancyFn must be supplied whenever redundancyWeightLambda > 0',
    )
  }

  const slotCoverageAchieved: Record<string, number> = {}
  let coverageSum = 0
  for (const req of requirements) {
    assertNonNegative(req.weight, `requirement(${req.slotId}).weight`)
    let maxCov = 0
    for (const cand of selected) {
      const cov = cand.slotCoverage[req.slotId] ?? 0
      assertInRange(cov, 0, 1, `candidate(${cand.id}).slotCoverage[${req.slotId}]`)
      if (cov > maxCov) maxCov = cov
    }
    slotCoverageAchieved[req.slotId] = maxCov
    coverageSum += req.weight * maxCov
  }

  let extraRelSum = 0
  for (const cand of selected) {
    const r = cand.extraRelevance ?? 0
    assertNonNegative(r, `candidate(${cand.id}).extraRelevance`)
    extraRelSum += r
  }

  const redundancyPenalty = lambdaD > 0 && config.redundancyFn !== undefined
    ? lambdaD * assertNonNegative(config.redundancyFn(selected.map(c => c.id)), 'redundancyFn')
    : 0

  return {
    utility: coverageSum + mu * extraRelSum - redundancyPenalty,
    slotCoverageAchieved,
  }
}

/**
 * Select context evidence under a hard rendered-token knapsack budget (MATH-058, MATH-059, CTX-02).
 * Reserves budget for `mandatory` constraints first, then runs marginal-gain-per-token greedy
 * selection with deterministic ID tie-breaking. Explicitly annotates whether classic submodular
 * approximation guarantees apply based on cost uniformity and redundancy penalty preconditions.
 * @param candidates - candidate memories with rendered token costs l_d > 0.
 * @param requirements - weighted evidence slots.
 * @param budgetTokens - hard memory token budget B_M >= 0.
 * @param config - objective weights and knapsack comparison options.
 * @returns selected IDs, token consumption, utility, slot coverage, and guarantee classification.
 */
export function selectBudgetedCoverageGreedy(
  candidates: readonly CoverageCandidate[],
  requirements: readonly CoverageRequirement[],
  budgetTokens: number,
  config: CoverageOptimizationConfig = {},
): CoverageSelectionResult {
  assertNonNegative(budgetTokens, 'budgetTokens')
  const lambdaD = config.redundancyWeightLambda ?? 0
  const mu = config.relevanceWeightMu ?? 0
  assertNonNegative(lambdaD, 'redundancyWeightLambda')
  assertNonNegative(mu, 'relevanceWeightMu')
  if (lambdaD > 0 && config.redundancyFn === undefined) {
    throw new MemoryMathError(
      'INVALID_PARAMETERS',
      'redundancyFn must be supplied whenever redundancyWeightLambda > 0',
    )
  }

  const seen = new Set<string>()
  for (const cand of candidates) {
    if (seen.has(cand.id)) {
      throw new MemoryMathError('INVALID_PARAMETERS', `Duplicate candidate ID '${cand.id}'`)
    }
    seen.add(cand.id)
    assertPositive(cand.renderedTokens, `candidate(${cand.id}).renderedTokens`)
    if (cand.extraRelevance !== undefined) {
      assertNonNegative(cand.extraRelevance, `candidate(${cand.id}).extraRelevance`)
    }
  }

  const mandatory = candidates.filter(c => c.mandatory === true)
    .sort((a, b) => compareStringsDeterministic(a.id, b.id))
  const optional = candidates.filter(c => c.mandatory !== true)

  const fixedSelected: CoverageCandidate[] = []
  const unplacedMandatoryIds: string[] = []
  let fixedTokens = 0

  for (const m of mandatory) {
    if (fixedTokens + m.renderedTokens <= budgetTokens) {
      fixedSelected.push(m)
      fixedTokens += m.renderedTokens
    } else {
      unplacedMandatoryIds.push(m.id)
    }
  }

  const runGreedy = (base: readonly CoverageCandidate[], startTokens: number): {
    selected: CoverageCandidate[]
    totalTokens: number
    evalResult: { readonly utility: number; readonly slotCoverageAchieved: Readonly<Record<string, number>> }
  } => {
    const chosen = [...base]
    let usedTokens = startTokens
    let currentEval = evaluateCoverageUtility(chosen, requirements, config)
    const remaining = new Map(optional.map(c => [c.id, c]))

    while (remaining.size > 0) {
      let bestCand: CoverageCandidate | null = null
      let bestRatio = -Infinity
      let bestEval = currentEval

      for (const cand of remaining.values()) {
        if (usedTokens + cand.renderedTokens > budgetTokens) continue
        const trial = [...chosen, cand]
        const trialEval = evaluateCoverageUtility(trial, requirements, config)
        const marginalGain = trialEval.utility - currentEval.utility
        if (marginalGain <= 0) continue
        const ratio = marginalGain / cand.renderedTokens
        if (
          bestCand === null
          || ratio > bestRatio
          || (ratio === bestRatio && compareStringsDeterministic(cand.id, bestCand.id) < 0)
        ) {
          bestCand = cand
          bestRatio = ratio
          bestEval = trialEval
        }
      }

      if (bestCand === null) break
      chosen.push(bestCand)
      usedTokens += bestCand.renderedTokens
      currentEval = bestEval
      remaining.delete(bestCand.id)
    }

    return { selected: chosen, totalTokens: usedTokens, evalResult: currentEval }
  }

  const greedyRun = runGreedy(fixedSelected, fixedTokens)
  let winner = greedyRun

  const allUniformCost = optional.length <= 1
    || optional.every(c => c.renderedTokens === optional[0]?.renderedTokens)
  const useBestOfTwo = config.useBestOfSingleAndGreedy === true && lambdaD === 0 && !allUniformCost

  if (useBestOfTwo) {
    for (const cand of optional) {
      if (fixedTokens + cand.renderedTokens > budgetTokens) continue
      const singleSet = [...fixedSelected, cand]
      const singleEval = evaluateCoverageUtility(singleSet, requirements, config)
      if (singleEval.utility > winner.evalResult.utility) {
        winner = {
          selected: singleSet,
          totalTokens: fixedTokens + cand.renderedTokens,
          evalResult: singleEval,
        }
      }
    }
  }

  let guarantee: CoverageTheoreticalGuarantee
  if (lambdaD > 0) {
    guarantee = 'auditable_heuristic_no_submodular_guarantee'
  } else if (allUniformCost) {
    guarantee = 'monotone_submodular_cardinality_1_minus_1_over_e'
  } else if (useBestOfTwo) {
    guarantee = 'monotone_submodular_knapsack_best_of_two'
  } else {
    guarantee = 'auditable_heuristic_no_submodular_guarantee'
  }

  return {
    selectedIds: winner.selected.map(c => c.id),
    totalTokens: winner.totalTokens,
    utility: winner.evalResult.utility,
    slotCoverageAchieved: winner.evalResult.slotCoverageAchieved,
    theoreticalGuarantee: guarantee,
    unplacedMandatoryIds,
  }
}
