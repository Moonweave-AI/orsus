/**
 * Operational capacity, storage sizing, GPU & KV-cache memory bounds,
 * per-stage cost accounting, queueing stability (Little's Law), read critical
 * path latency, and jittered exponential backoff.
 *
 * Covers MATH-014, MATH-080, MATH-082 through MATH-084, OPS-01 through OPS-03,
 * and Section 9.9.3 backoff.
 */

import {
  MemoryMathError,
  assertFinite,
  assertInRange,
  assertIntegerAtLeast,
  assertNonNegative,
  assertPositive,
} from './quantities.ts'

/** Exact binary gibibyte divisor 2^30 bytes (Table 9.8.1). */
export const BYTES_PER_GIB = 1024 ** 3

/** Exact decimal gigabyte divisor 10^9 bytes (Section 9.6.3). */
export const BYTES_PER_GB = 1000 ** 3

/** Per-stage cost record keeping money, tokens, calls, and latency strictly separated (MATH-014). */
export interface QueryStageCost {
  /** Stage monetary cost in USD >= 0. */
  readonly usd: number
  /** Stage token count >= 0. */
  readonly tokens: number
  /** Stage model/service invocation count >= 0. */
  readonly calls: number
  /** Stage wall-clock latency in ms >= 0. */
  readonly latencyMs: number
}

/** Five-stage query cost inputs (MATH-014). */
export interface QueryCostStages {
  /** Intent & time resolution stage C_route. */
  readonly route: QueryStageCost
  /** Indexing & reranking stage C_retrieve. */
  readonly retrieve: QueryStageCost
  /** Raw source expansion stage C_expand. */
  readonly expand: QueryStageCost
  /** Answer reasoning stage C_reason. */
  readonly reason: QueryStageCost
  /** Answer & citation verification stage C_verify. */
  readonly verify: QueryStageCost
}

/** Unit-separated totals for MATH-014 (never sums different units together). */
export interface QueryCostDecompositionResult {
  /** Total monetary cost in USD across all five stages. */
  readonly totalUsd: number
  /** Total token consumption across all five stages. */
  readonly totalTokens: number
  /** Total model/service call count across all five stages. */
  readonly totalCalls: number
  /** Sequential sum of stage latencies in ms (upper bound when stages run sequentially). */
  readonly sequentialLatencyMs: number
  /** Original per-stage records preserved verbatim. */
  readonly stages: QueryCostStages
}

/** Dense or multi-vector storage payload size in bytes, decimal GB, and binary GiB (MATH-080, OPS-01). */
export interface StorageSizeResult {
  /** Exact raw payload size in bytes. */
  readonly bytes: number
  /** Decimal gigabytes (bytes / 10^9). */
  readonly gigabytesDecimal: number
  /** Binary gibibytes (bytes / 2^30). */
  readonly gibibytesBinary: number
}

/** Total storage capacity components (OPS-01). */
export interface TotalStorageComponents {
  /** Raw media/text object storage B_raw (bytes). */
  readonly rawBytes: number
  /** Relational domain records B_records (bytes). */
  readonly recordsBytes: number
  /** Dense vector payload B_dense (bytes). */
  readonly denseVectorBytes: number
  /** ANN index graph/structures B_ANN (bytes). */
  readonly annIndexBytes: number
  /** Full-text/BM25 index B_text (bytes). */
  readonly textIndexBytes: number
  /** Audit/WAL/interaction logs B_logs (bytes). */
  readonly logsBytes: number
}

/** GPU memory breakdown components (MATH-082). */
export interface GpuMemoryComponents {
  /** Loaded parameter weights M_W (bytes). */
  readonly weightBytes: number
  /** Full-attention KV cache M_KV (bytes). */
  readonly kvCacheBytes: number
  /** Linear/recurrent/Gated-DeltaNet layer state M_state (bytes). */
  readonly linearStateBytes: number
  /** Peak forward activations M_act (bytes). */
  readonly activationBytes: number
  /** Runtime/CUDA-graph/workspace overhead M_runtime (bytes). */
  readonly runtimeBytes: number
  /** Fragmentation and burst reserve M_reserve (bytes). */
  readonly reserveBytes: number
}

/** Parameters for standard decoder full-attention KV cache sizing (MATH-083). */
export interface KvCacheMemoryParams {
  /** Number of full-attention layers L >= 0 (for hybrid architectures, pass ONLY full-attention layers, not total layers!). */
  readonly fullAttentionLayers: number
  /** Number of KV heads H_KV >= 1 (use KV head count under GQA/MQA, not query head count). */
  readonly kvHeads: number
  /** Per-head dimension d_h >= 1. */
  readonly headDim: number
  /** Bytes per cached KV scalar b_cache > 0 (e.g. 2 for FP16/BF16, 1 for FP8). */
  readonly cacheBytesPerElement: number
  /** Uniform batch size B (supply together with uniformSeqLength when sequenceLengths is omitted). */
  readonly batchSize?: number
  /** Uniform cached tokens per sequence T (supply together with batchSize when sequenceLengths is omitted). */
  readonly uniformSeqLength?: number
  /** Exact per-sequence cached token counts for variable-length batches (overrides B * T). */
  readonly sequenceLengths?: readonly number[]
}

/** Per-role call statistics for model task average cost (MATH-084). */
export interface RoleTaskCostInput {
  /** Role identifier (e.g. 'router_llm', 'writer_llm', 'embedding_text'). */
  readonly role: string
  /** Average invocation count n_r >= 0 per task. */
  readonly callsPerTask: number
  /** Average input tokens T_r^in >= 0 per call. */
  readonly avgInputTokens: number
  /** Average output tokens T_r^out >= 0 per call. */
  readonly avgOutputTokens: number
  /** Unit input token price c_r^in >= 0 (unified currency unit). */
  readonly inputTokenCost: number
  /** Unit output token price c_r^out >= 0 (unified currency unit). */
  readonly outputTokenCost: number
}

/** Read-path wall-clock stage latencies in milliseconds (OPS-03). */
export interface ReadCriticalPathStages {
  /** Query planning/routing T_route >= 0 (ms). */
  readonly routeMs: number
  /** Query embedding T_embed >= 0 (ms). */
  readonly embedMs: number
  /** Parallel lexical BM25 retrieval T_BM25 >= 0 (ms). */
  readonly bm25Ms: number
  /** Parallel dense vector retrieval T_dense >= 0 (ms). */
  readonly denseMs: number
  /** Cross-encoder reranking T_rerank >= 0 (ms). */
  readonly rerankMs: number
  /** Context Pack assembly & gating T_pack >= 0 (ms). */
  readonly packMs: number
}

/** Queue stability assessment result (Section 9.9.1 & OPS-02). */
export interface QueueStabilityResult {
  /** True iff long-run arrival rate lambda < service rate mu. */
  readonly stable: boolean
  /** Traffic intensity rho = lambda / mu. */
  readonly utilization: number
  /** Available headroom mu - lambda (negative when unstable). */
  readonly spareCapacityPerSec: number
}

function validateStageCost(stage: QueryStageCost, name: string): void {
  assertNonNegative(stage.usd, `${name}.usd`)
  assertIntegerAtLeast(stage.tokens, 0, `${name}.tokens`)
  assertIntegerAtLeast(stage.calls, 0, `${name}.calls`)
  assertNonNegative(stage.latencyMs, `${name}.latencyMs`)
}

/**
 * Decompose and aggregate query cost across the five read stages without conflating units (MATH-014).
 * @param stages - per-stage USD, token, call, and latency measurements.
 * @returns unit-separated totals alongside the preserved per-stage breakdown.
 */
export function decomposeQueryCost(stages: QueryCostStages): QueryCostDecompositionResult {
  validateStageCost(stages.route, 'route')
  validateStageCost(stages.retrieve, 'retrieve')
  validateStageCost(stages.expand, 'expand')
  validateStageCost(stages.reason, 'reason')
  validateStageCost(stages.verify, 'verify')

  const list = [stages.route, stages.retrieve, stages.expand, stages.reason, stages.verify]
  let totalUsd = 0
  let totalTokens = 0
  let totalCalls = 0
  let sequentialLatencyMs = 0
  for (const s of list) {
    totalUsd += s.usd
    totalTokens += s.tokens
    totalCalls += s.calls
    sequentialLatencyMs += s.latencyMs
  }

  return {
    totalUsd,
    totalTokens,
    totalCalls,
    sequentialLatencyMs,
    stages,
  }
}

/**
 * Compute raw dense or multi-vector payload storage B_dense = N_v * d * b bytes (MATH-080, OPS-01).
 * @param vectorOrDocCount - number of vectors N_v (or documents N_d when vectorsPerDoc > 1).
 * @param dimensions - vector dimensionality d >= 1.
 * @param bytesPerComponent - bytes per scalar component (default 4 for float32; 2 for float16).
 * @param vectorsPerDoc - average vectors per document r >= 1 (default 1 for single-vector dense).
 * @returns exact bytes, decimal GB, and binary GiB.
 */
export function denseVectorStorageBytes(
  vectorOrDocCount: number,
  dimensions: number,
  bytesPerComponent = 4,
  vectorsPerDoc = 1,
): StorageSizeResult {
  assertNonNegative(vectorOrDocCount, 'vectorOrDocCount')
  assertIntegerAtLeast(dimensions, 1, 'dimensions')
  assertPositive(bytesPerComponent, 'bytesPerComponent')
  assertPositive(vectorsPerDoc, 'vectorsPerDoc')
  const bytes = vectorOrDocCount * vectorsPerDoc * dimensions * bytesPerComponent
  return {
    bytes,
    gigabytesDecimal: bytes / BYTES_PER_GB,
    gibibytesBinary: bytes / BYTES_PER_GIB,
  }
}

/**
 * Sum total storage capacity estimate across raw, relational, vector, ANN, text, and log components (OPS-01).
 * @param components - per-component byte budgets.
 * @returns total storage in bytes, decimal GB, and binary GiB.
 */
export function totalStorageEstimateBytes(components: TotalStorageComponents): StorageSizeResult {
  assertNonNegative(components.rawBytes, 'rawBytes')
  assertNonNegative(components.recordsBytes, 'recordsBytes')
  assertNonNegative(components.denseVectorBytes, 'denseVectorBytes')
  assertNonNegative(components.annIndexBytes, 'annIndexBytes')
  assertNonNegative(components.textIndexBytes, 'textIndexBytes')
  assertNonNegative(components.logsBytes, 'logsBytes')
  const bytes = components.rawBytes
    + components.recordsBytes
    + components.denseVectorBytes
    + components.annIndexBytes
    + components.textIndexBytes
    + components.logsBytes
  return {
    bytes,
    gigabytesDecimal: bytes / BYTES_PER_GB,
    gibibytesBinary: bytes / BYTES_PER_GIB,
  }
}

/**
 * Compute theoretical GPU model weight memory lower bound M_W = (P * b_W) / 8 bytes (MATH-082, Table 9.8.1).
 * @param parameterCount - actual loaded parameter count P >= 0 (all resident experts for MoE!).
 * @param bitsPerWeight - nominal bits per parameter b_W > 0 (e.g. 16 for BF16/FP16, 4 for 4-bit).
 * @returns weight lower bound in bytes, decimal GB, and binary GiB.
 */
export function gpuWeightMemoryLowerBound(
  parameterCount: number,
  bitsPerWeight: number,
): StorageSizeResult {
  assertNonNegative(parameterCount, 'parameterCount')
  assertPositive(bitsPerWeight, 'bitsPerWeight')
  const bytes = (parameterCount * bitsPerWeight) / 8
  return {
    bytes,
    gigabytesDecimal: bytes / BYTES_PER_GB,
    gibibytesBinary: bytes / BYTES_PER_GIB,
  }
}

/**
 * Sum total GPU memory requirement across weights, KV cache, linear state, activations, runtime, and reserve (MATH-082).
 * @param components - per-component GPU memory bytes.
 * @returns total GPU memory in bytes, decimal GB, and binary GiB.
 */
export function gpuTotalMemoryEstimate(components: GpuMemoryComponents): StorageSizeResult {
  assertNonNegative(components.weightBytes, 'weightBytes')
  assertNonNegative(components.kvCacheBytes, 'kvCacheBytes')
  assertNonNegative(components.linearStateBytes, 'linearStateBytes')
  assertNonNegative(components.activationBytes, 'activationBytes')
  assertNonNegative(components.runtimeBytes, 'runtimeBytes')
  assertNonNegative(components.reserveBytes, 'reserveBytes')
  const bytes = components.weightBytes
    + components.kvCacheBytes
    + components.linearStateBytes
    + components.activationBytes
    + components.runtimeBytes
    + components.reserveBytes
  return {
    bytes,
    gigabytesDecimal: bytes / BYTES_PER_GB,
    gibibytesBinary: bytes / BYTES_PER_GIB,
  }
}

/**
 * Estimate standard full-attention KV cache memory M_KV = 2 * L * totalCachedTokens * H_KV * d_h * b_cache (MATH-083).
 * For hybrid architectures (e.g. Qwen3.5/3.6 Gated DeltaNet), supply ONLY the full-attention layer count for `L`.
 * @param params - KV cache architectural dimensions and batch token counts.
 * @returns KV cache size in bytes, decimal GB, and binary GiB.
 */
export function kvCacheMemoryBytes(params: KvCacheMemoryParams): StorageSizeResult {
  assertIntegerAtLeast(params.fullAttentionLayers, 0, 'fullAttentionLayers')
  assertIntegerAtLeast(params.kvHeads, 1, 'kvHeads')
  assertIntegerAtLeast(params.headDim, 1, 'headDim')
  assertPositive(params.cacheBytesPerElement, 'cacheBytesPerElement')

  let totalCachedTokens: number
  if (params.sequenceLengths !== undefined) {
    totalCachedTokens = 0
    for (const [i, len] of params.sequenceLengths.entries()) {
      assertIntegerAtLeast(len, 0, `sequenceLengths[${i}]`)
      totalCachedTokens += len
    }
  } else {
    if (params.batchSize === undefined || params.uniformSeqLength === undefined) {
      throw new MemoryMathError(
        'INVALID_PARAMETERS',
        'kvCacheMemoryBytes requires either sequenceLengths or both batchSize and uniformSeqLength',
      )
    }
    assertIntegerAtLeast(params.batchSize, 0, 'batchSize')
    assertIntegerAtLeast(params.uniformSeqLength, 0, 'uniformSeqLength')
    totalCachedTokens = params.batchSize * params.uniformSeqLength
  }

  const bytes = 2
    * params.fullAttentionLayers
    * totalCachedTokens
    * params.kvHeads
    * params.headDim
    * params.cacheBytesPerElement
  return {
    bytes,
    gigabytesDecimal: bytes / BYTES_PER_GB,
    gibibytesBinary: bytes / BYTES_PER_GIB,
  }
}

/**
 * Compute average model task cost C = sum_r n_r (c_r^in T_r^in + c_r^out T_r^out) + C_GPU + C_storage (MATH-084).
 * Do not double-count hardware depreciation into both per-token prices and localGpuCost.
 * @param roles - per-role token counts, call counts, and token prices in one unified currency unit.
 * @param localGpuCost - unamortized local GPU cost C_GPU >= 0 (default 0).
 * @param localStorageCost - storage cost C_storage >= 0 (default 0).
 * @returns total average cost and per-role cost breakdown.
 */
export function modelTaskAverageCost(
  roles: readonly RoleTaskCostInput[],
  localGpuCost = 0,
  localStorageCost = 0,
): { readonly totalCost: number; readonly perRoleCost: Readonly<Record<string, number>> } {
  assertNonNegative(localGpuCost, 'localGpuCost')
  assertNonNegative(localStorageCost, 'localStorageCost')
  const perRoleCost: Record<string, number> = {}
  let roleSum = 0
  for (const [i, r] of roles.entries()) {
    assertNonNegative(r.callsPerTask, `roles[${i}].callsPerTask`)
    assertNonNegative(r.avgInputTokens, `roles[${i}].avgInputTokens`)
    assertNonNegative(r.avgOutputTokens, `roles[${i}].avgOutputTokens`)
    assertNonNegative(r.inputTokenCost, `roles[${i}].inputTokenCost`)
    assertNonNegative(r.outputTokenCost, `roles[${i}].outputTokenCost`)
    const cost = r.callsPerTask * (r.inputTokenCost * r.avgInputTokens + r.outputTokenCost * r.avgOutputTokens)
    perRoleCost[r.role] = (perRoleCost[r.role] ?? 0) + cost
    roleSum += cost
  }
  return {
    totalCost: roleSum + localGpuCost + localStorageCost,
    perRoleCost,
  }
}

/**
 * Compute steady-state average work-in-progress via Little's Law L = lambda * W (OPS-02, [S10]).
 * @param arrivalRatePerSec - steady-state arrival rate lambda >= 0 (tasks/sec).
 * @param meanWaitSec - steady-state mean residence time W >= 0 (seconds).
 * @returns average tasks in system L.
 */
export function littlesLaw(arrivalRatePerSec: number, meanWaitSec: number): number {
  assertNonNegative(arrivalRatePerSec, 'arrivalRatePerSec')
  assertNonNegative(meanWaitSec, 'meanWaitSec')
  return arrivalRatePerSec * meanWaitSec
}

/**
 * Evaluate queue stability condition lambda < mu (Section 9.9.1).
 * @param arrivalRatePerSec - arrival rate lambda >= 0 (tasks/sec).
 * @param serviceRatePerSec - end-to-end worker service rate mu > 0 (tasks/sec).
 * @returns stability boolean, utilization rho = lambda / mu, and spare capacity.
 */
export function evaluateQueueStability(
  arrivalRatePerSec: number,
  serviceRatePerSec: number,
): QueueStabilityResult {
  assertNonNegative(arrivalRatePerSec, 'arrivalRatePerSec')
  assertPositive(serviceRatePerSec, 'serviceRatePerSec')
  return {
    stable: arrivalRatePerSec < serviceRatePerSec,
    utilization: arrivalRatePerSec / serviceRatePerSec,
    spareCapacityPerSec: serviceRatePerSec - arrivalRatePerSec,
  }
}

/**
 * Compute read-path critical latency approximation under parallel BM25 + dense branches (OPS-03).
 * T_read = T_route + T_embed + max(T_BM25, T_dense) + T_rerank + T_pack.
 * @param stages - wall-clock stage durations in milliseconds.
 * @returns critical-path wall-clock latency in milliseconds.
 */
export function readCriticalPathLatencyMs(stages: ReadCriticalPathStages): number {
  assertNonNegative(stages.routeMs, 'routeMs')
  assertNonNegative(stages.embedMs, 'embedMs')
  assertNonNegative(stages.bm25Ms, 'bm25Ms')
  assertNonNegative(stages.denseMs, 'denseMs')
  assertNonNegative(stages.rerankMs, 'rerankMs')
  assertNonNegative(stages.packMs, 'packMs')
  return stages.routeMs
    + stages.embedMs
    + Math.max(stages.bm25Ms, stages.denseMs)
    + stages.rerankMs
    + stages.packMs
}

/**
 * Compute bounded jittered exponential backoff delay d_j = min(d_max, d_0 * 2^j) * u_j (Section 9.9.3).
 * Accepts an explicit jitter factor `u_j` so callers and tests stay 100% deterministic.
 * @param attemptIndex - zero-based retry index j >= 0.
 * @param initialDelayMs - base delay d_0 > 0 in milliseconds.
 * @param maxDelayMs - upper pre-jitter cap d_max >= d_0 in milliseconds.
 * @param jitterFactor - multiplicative jitter u_j within [minJitter, maxJitter] (default bounds [0.5, 1.5]).
 * @param minJitter - lower jitter bound > 0 (default 0.5).
 * @param maxJitter - upper jitter bound >= minJitter (default 1.5).
 * @returns scheduled retry wait delay in milliseconds.
 */
export function jitteredExponentialBackoffMs(
  attemptIndex: number,
  initialDelayMs: number,
  maxDelayMs: number,
  jitterFactor: number,
  minJitter = 0.5,
  maxJitter = 1.5,
): number {
  assertIntegerAtLeast(attemptIndex, 0, 'attemptIndex')
  assertPositive(initialDelayMs, 'initialDelayMs')
  assertFinite(maxDelayMs, 'maxDelayMs')
  if (maxDelayMs < initialDelayMs) {
    throw new MemoryMathError('INVALID_PARAMETERS', `maxDelayMs (${maxDelayMs}) must be >= initialDelayMs (${initialDelayMs})`)
  }
  assertPositive(minJitter, 'minJitter')
  assertFinite(maxJitter, 'maxJitter')
  if (maxJitter < minJitter) {
    throw new MemoryMathError('INVALID_PARAMETERS', `maxJitter (${maxJitter}) must be >= minJitter (${minJitter})`)
  }
  assertInRange(jitterFactor, minJitter, maxJitter, 'jitterFactor')

  // Guard 2^j overflow for very large retry indices by comparing against maxDelayMs / initialDelayMs.
  const exponentLimit = Math.log2(maxDelayMs / initialDelayMs)
  const cappedBase = attemptIndex >= exponentLimit ? maxDelayMs : Math.min(maxDelayMs, initialDelayMs * (2 ** attemptIndex))
  return cappedBase * jitterFactor
}
