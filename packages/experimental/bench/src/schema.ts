/**
 * Durable Zod schemas and storage domain specifications of the benchmark runner: `bench_run` (tables
 * `bench_runs` and `bench_baselines`) and `bench_result` (table `bench_results`).
 * @module @moonweaveai/cantilune-experimental-bench/schema
 */

import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import {
  BenchRunId,
  type BenchBaselineKey,
  type BenchResultKey,
} from './ids.ts'
import type { BenchArtifact, BenchBaselineRecord, BenchResultRecord, BenchRunRecord } from './types.ts'

const epochMs = z.number().int().nonnegative()
const count = z.number().int().nonnegative()
const money = z.number().nonnegative()
const fraction = z.number().min(0).max(1)
const nonEmptyString = z.string().min(1)
const runIdSchema = nonEmptyString.transform(value => BenchRunId(value))

const artifactSchema: z.ZodType<BenchArtifact> = z.object({ label: nonEmptyString, locator: nonEmptyString })

/** Durable schema for one row in `bench_runs`. */
export const benchRunRecordSchema: z.ZodType<BenchRunRecord> = z.object({
  id: runIdSchema,
  suite: nonEmptyString,
  suiteVersion: nonEmptyString,
  preset: nonEmptyString,
  model: nonEmptyString,
  packVersion: nonEmptyString,
  status: z.enum(['running', 'complete', 'capped', 'failed', 'cancelled', 'interrupted']),
  startedAt: epochMs,
  finishedAt: epochMs.optional(),
  taskCount: count,
  executed: count,
  passed: count,
  passRate: fraction,
  costUsd: money,
  estimateUsd: money,
  durationMs: count,
})

/** Durable schema for one row in `bench_baselines`. */
export const benchBaselineRecordSchema: z.ZodType<BenchBaselineRecord> = z.object({
  suite: nonEmptyString,
  model: nonEmptyString,
  runId: runIdSchema,
  setAt: epochMs,
})

/** Durable schema for one row in `bench_results`. */
export const benchResultRecordSchema: z.ZodType<BenchResultRecord> = z.object({
  runId: runIdSchema,
  taskId: nonEmptyString,
  suite: nonEmptyString,
  model: nonEmptyString,
  packVersion: nonEmptyString,
  status: z.enum(['passed', 'failed', 'error']),
  score: fraction,
  costUsd: money,
  inputTokens: count,
  outputTokens: count,
  durationMs: count,
  startedAt: epochMs,
  finishedAt: epochMs,
  sessionId: nonEmptyString.optional(),
  artifacts: z.array(artifactSchema),
  errorCode: nonEmptyString.optional(),
})

/** Storage domain specification for `bench_run`. Version 1. */
export const benchRunDomainSpec = defineDomain({
  name: 'bench_run',
  version: 1,
  tables: {
    bench_runs: domainTable<BenchRunId, BenchRunRecord>(benchRunRecordSchema),
    bench_baselines: domainTable<BenchBaselineKey, BenchBaselineRecord>(benchBaselineRecordSchema),
  },
})

/** Storage domain specification for `bench_result`. Version 1. */
export const benchResultDomainSpec = defineDomain({
  name: 'bench_result',
  version: 1,
  tables: {
    bench_results: domainTable<BenchResultKey, BenchResultRecord>(benchResultRecordSchema),
  },
})

/** Opened handle of the `bench_run` storage domain. */
export type BenchRunDomain = Domain<typeof benchRunDomainSpec>

/** Opened handle of the `bench_result` storage domain. */
export type BenchResultDomain = Domain<typeof benchResultDomainSpec>

/**
 * Open the `bench_run` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openBenchRunDomain(facility: DomainFacility): Promise<BenchRunDomain> {
  return facility.open(benchRunDomainSpec)
}

/**
 * Open the `bench_result` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openBenchResultDomain(facility: DomainFacility): Promise<BenchResultDomain> {
  return facility.open(benchResultDomainSpec)
}
