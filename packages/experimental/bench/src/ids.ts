/**
 * Branded identifiers of the benchmark runner.
 * @module @moonweaveai/cantilune-experimental-bench/ids
 */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identifies one benchmark run; minted when the run starts. */
export type BenchRunId = Branded<'BenchRunId'>

/**
 * Brand a benchmark run identifier.
 * @param value - run id minted by the service or read from storage.
 * @returns the same string carrying the `BenchRunId` brand.
 */
export function BenchRunId(value: string): BenchRunId {
  return brandString<BenchRunId>(value)
}

/** Key of one row in `bench_results`: `<run id>|<task id>`. */
export type BenchResultKey = Branded<'BenchResultKey'>

/**
 * Build the `bench_results` key of one task result.
 * @param runId - run that executed the task.
 * @param taskId - task id; it never contains `|`.
 * @returns the branded row key.
 */
export function benchResultKey(runId: BenchRunId, taskId: string): BenchResultKey {
  return brandString<BenchResultKey>(`${runId}|${taskId}`)
}

/** Key of one row in `bench_baselines`: `<suite id>|<model>`. */
export type BenchBaselineKey = Branded<'BenchBaselineKey'>

/**
 * Build the `bench_baselines` key of one suite and model.
 * @param suite - suite id; it never contains `|`.
 * @param model - model id as recorded on the run; it may contain `|`, which is safe because the suite id comes first.
 * @returns the branded row key.
 */
export function benchBaselineKey(suite: string, model: string): BenchBaselineKey {
  return brandString<BenchBaselineKey>(`${suite}|${model}`)
}
