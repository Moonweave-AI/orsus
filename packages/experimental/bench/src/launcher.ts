/**
 * Benchmark campaign launcher: validates a campaign request, runs `estimate` across every requested suite before
 * provisioning any environment, enforces the remaining benchmark cap, executes one suite at a time, writes a JSON
 * dashboard export, and optionally adopts each complete run as baseline (`setBaseline`) or compares it against the
 * stored baseline (`gate`).
 * @module @moonweaveai/cantilune-experimental-bench/launcher
 */

import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
import { z } from 'zod'
import { BenchError } from './errors.ts'
import type {
  BenchBaselineRecord,
  BenchEstimate,
  BenchExport,
  BenchGateResult,
  BenchRunOptions,
  BenchRunRecord,
  BenchService,
} from './types.ts'

/** Default D1 monthly benchmark cost cap in USD. */
export const DEFAULT_D1_BENCHMARK_CAP_USD = 80

/** Campaign post-run action applied to every suite after `run` finishes. */
export type BenchCampaignMode = 'baseline' | 'gate' | 'report'

/** Unvalidated caller input of {@link runBenchCampaign}. */
export interface BenchCampaignRequest {
  /** Ordered suite ids to estimate and execute one at a time. */
  readonly suites: readonly string[]
  /** Post-run action: `baseline` calls `setBaseline`, `gate` calls `gate`, `report` skips both; defaults to `report`. */
  readonly mode?: BenchCampaignMode | undefined
  /** Optional model override forwarded to `estimate` and `run`. */
  readonly model?: string | undefined
  /** Optional pack version override forwarded to `estimate` and `run`. */
  readonly packVersion?: string | undefined
  /** Optional positive integer task limit per suite. */
  readonly taskLimit?: number | undefined
  /** Optional campaign budget ceiling in USD, intersected with the service's remaining cap. */
  readonly maxBudgetUsd?: number | undefined
  /** Optional file path where the JSON dashboard export is written atomically. */
  readonly exportPath?: string | undefined
  /** Optional cancellation signal forwarded to `estimate` and `run`. */
  readonly signal?: AbortSignal | undefined
}

/** Validated specification produced by {@link resolveCampaignSpec}. */
export interface BenchCampaignSpec {
  /** Non-empty unique suite ids in execution order. */
  readonly suites: readonly string[]
  /** Post-run action. */
  readonly mode: BenchCampaignMode
  /** Model override, or `undefined` to use each suite's preset model. */
  readonly model: string | undefined
  /** Pack version override, or `undefined` to use each suite's preset pack version. */
  readonly packVersion: string | undefined
  /** Task limit per suite, or `undefined` for each suite's default. */
  readonly taskLimit: number | undefined
  /** Optional campaign budget ceiling in USD. */
  readonly maxBudgetUsd: number | undefined
  /** Optional JSON dashboard export destination path. */
  readonly exportPath: string | undefined
  /** Optional cancellation signal. */
  readonly signal: AbortSignal | undefined
}

/** Outcome of one suite executed inside a campaign. */
export interface BenchSuiteCampaignOutcome {
  /** Suite id. */
  readonly suite: string
  /** Pre-run estimate observed immediately before this suite started. */
  readonly estimate: BenchEstimate
  /** Stored run record returned by `ctx.bench.run`. */
  readonly run: BenchRunRecord
  /** Stored baseline pointer when `mode` is `baseline`. */
  readonly baseline?: BenchBaselineRecord | undefined
  /** Regression gate verdict when `mode` is `gate`. */
  readonly gate?: BenchGateResult | undefined
}

/** Aggregate result returned by {@link runBenchCampaign}. */
export interface BenchCampaignResult {
  /** Post-run action executed for the campaign. */
  readonly mode: BenchCampaignMode
  /** True when every suite ended `complete` and, in `gate` mode, every suite passed the regression gate. */
  readonly passed: boolean
  /** Per-suite outcomes in execution order. */
  readonly outcomes: readonly BenchSuiteCampaignOutcome[]
  /** Suite ids whose regression gate failed in `gate` mode; empty otherwise. */
  readonly regressedSuites: readonly string[]
  /** Sum of pre-flight estimates across all requested suites in USD. */
  readonly totalEstimateUsd: number
  /** Sum of recorded run costs across all executed suites in USD. */
  readonly totalCostUsd: number
  /** Dashboard JSON document exported from `ctx.bench`. */
  readonly dashboard: BenchExport
  /** Path where the dashboard JSON was written, or `undefined` when no file write was requested. */
  readonly exportPath: string | undefined
}

/** Options accepted by {@link createBenchLauncherPlugin}. */
export interface BenchLauncherOptions {
  /** Campaign specification executed once `ctx.bench` is mounted. */
  readonly campaign: BenchCampaignRequest
  /** Optional callback receiving the finished campaign result. */
  readonly onResult?: ((result: BenchCampaignResult) => void | Promise<void>) | undefined
}

/** Cordis plugin that executes one benchmark campaign against `ctx.bench` when mounted. */
export interface BenchLauncherPlugin {
  /** Cordis plugin name. */
  readonly name: 'bench-launcher'
  /** Required Cordis services. */
  readonly inject: readonly ['bench']
  /**
   * Run the configured campaign against `ctx.bench` and deliver its result.
   * @param ctx - Host Cordis context with `ctx.bench` mounted.
   * @returns resolution once the campaign and any `onResult` hook complete.
   */
  apply(ctx: Context): Promise<void>
}

const nonEmptyString = z.string().trim().min(1)

const campaignSchema = z.object({
  suites: z.array(nonEmptyString).min(1),
  mode: z.enum(['baseline', 'gate', 'report']).default('report'),
  model: nonEmptyString.optional(),
  packVersion: nonEmptyString.optional(),
  taskLimit: z.number().int().min(1).optional(),
  maxBudgetUsd: z.number().min(0).optional(),
  exportPath: z.string().min(1).refine(value => !value.includes('\0'), 'no NUL bytes').optional(),
})

function firstIssue(error: z.ZodError): string {
  return error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
}

/**
 * Validate and normalize a benchmark campaign request before touching `ctx.bench`.
 * @param request - caller-provided campaign options.
 * @returns validated specification with explicit defaults resolved.
 * @throws BenchError `BENCH_OPTIONS_INVALID` when any field is missing, out of range, or repeats a suite id.
 */
export function resolveCampaignSpec(request: BenchCampaignRequest): BenchCampaignSpec {
  const parsed = campaignSchema.safeParse({
    suites: request.suites,
    mode: request.mode,
    model: request.model,
    packVersion: request.packVersion,
    taskLimit: request.taskLimit,
    maxBudgetUsd: request.maxBudgetUsd,
    exportPath: request.exportPath,
  })
  if (!parsed.success) {
    throw new BenchError(`Bench campaign request is invalid at "${firstIssue(parsed.error)}".`, 'BENCH_OPTIONS_INVALID')
  }
  const seen = new Set<string>()
  for (const suite of parsed.data.suites) {
    if (seen.has(suite)) {
      throw new BenchError(`Bench campaign repeats suite "${suite}".`, 'BENCH_OPTIONS_INVALID')
    }
    seen.add(suite)
  }
  return {
    suites: parsed.data.suites,
    mode: parsed.data.mode,
    model: parsed.data.model,
    packVersion: parsed.data.packVersion,
    taskLimit: parsed.data.taskLimit,
    maxBudgetUsd: parsed.data.maxBudgetUsd,
    exportPath: parsed.data.exportPath,
    signal: request.signal,
  }
}

function runOptionsOf(spec: BenchCampaignSpec, suite: string): BenchRunOptions {
  return {
    suite,
    model: spec.model,
    packVersion: spec.packVersion,
    taskLimit: spec.taskLimit,
    signal: spec.signal,
  }
}

function effectiveRemainingUsd(ledgerRemainingUsd: number, maxBudgetUsd: number | undefined, spentInCampaignUsd: number): number {
  if (maxBudgetUsd === undefined) return ledgerRemainingUsd
  return Math.min(ledgerRemainingUsd, Math.max(0, maxBudgetUsd - spentInCampaignUsd))
}

async function writeDashboardJson(exportPath: string, dashboard: BenchExport): Promise<void> {
  const payload = `${JSON.stringify(dashboard, null, 2)}\n`
  const temporaryPath = `${exportPath}.${randomUUID()}.tmp`
  try {
    await mkdir(dirname(exportPath), { recursive: true })
    await writeFile(temporaryPath, payload, 'utf8')
    await rename(temporaryPath, exportPath)
  } catch (error: unknown) {
    await rm(temporaryPath, { force: true })
    throw new BenchError('The benchmark dashboard export could not be written.', 'BENCH_ARTIFACT_FAILED', { cause: error })
  }
}

/**
 * Execute a cost-capped benchmark campaign (`estimate -> run -> setBaseline | gate`) one suite at a time and export
 * the dashboard JSON document.
 * @param bench - mounted `ctx.bench` service.
 * @param request - campaign suites, mode, budget ceiling, and export options.
 * @returns per-suite outcomes, aggregate spend, regression verdict, and dashboard export.
 * @throws BenchError `BENCH_OPTIONS_INVALID` on malformed options; `BENCH_CAP_EXCEEDED` before launching any
 *   environment when the pre-flight estimate exceeds the remaining cap or campaign budget; `BENCH_ARTIFACT_FAILED`
 *   when writing the JSON dashboard export fails; and any failure raised by `estimate`, `run`, `setBaseline`, or `gate`.
 */
export async function runBenchCampaign(bench: BenchService, request: BenchCampaignRequest): Promise<BenchCampaignResult> {
  const spec = resolveCampaignSpec(request)
  const preflight: BenchEstimate[] = []
  for (const suite of spec.suites) {
    preflight.push(await bench.estimate(runOptionsOf(spec, suite)))
  }
  const totalEstimateUsd = preflight.reduce((sum, item) => sum + item.estimateUsd, 0)
  const ledgerRemainingUsd = Math.min(...preflight.map(item => item.remainingUsd))
  const preflightRemainingUsd = effectiveRemainingUsd(ledgerRemainingUsd, spec.maxBudgetUsd, 0)
  if (preflight.some(item => !item.withinCap) || totalEstimateUsd > preflightRemainingUsd) {
    throw new BenchError(
      `Bench campaign for ${spec.suites.join(', ')} is estimated at ${totalEstimateUsd} USD and ${preflightRemainingUsd} USD of the cap remain; nothing was started.`,
      'BENCH_CAP_EXCEEDED',
      { estimateUsd: totalEstimateUsd, remainingUsd: preflightRemainingUsd },
    )
  }

  const outcomes: BenchSuiteCampaignOutcome[] = []
  let totalCostUsd = 0
  for (const [index, initialEstimate] of preflight.entries()) {
    const { suite } = initialEstimate
    const estimate = index === 0 ? initialEstimate : await bench.estimate(runOptionsOf(spec, suite))
    const remainingUsd = effectiveRemainingUsd(estimate.remainingUsd, spec.maxBudgetUsd, totalCostUsd)
    if (!estimate.withinCap || estimate.estimateUsd > remainingUsd) {
      throw new BenchError(
        `Suite ${suite} is estimated at ${estimate.estimateUsd} USD and ${remainingUsd} USD of the cap remain; stopped before starting it.`,
        'BENCH_CAP_EXCEEDED',
        { estimateUsd: estimate.estimateUsd, remainingUsd },
      )
    }
    const run = await bench.run(runOptionsOf(spec, suite))
    totalCostUsd += run.costUsd
    const baseline = spec.mode === 'baseline' ? await bench.setBaseline(run.id) : undefined
    const gate = spec.mode === 'gate' ? bench.gate(run.id) : undefined
    outcomes.push({ suite, estimate, run, baseline, gate })
  }

  const exportFilter = spec.suites.length === 1
    ? { suite: spec.suites[0], model: spec.model, packVersion: spec.packVersion }
    : { model: spec.model, packVersion: spec.packVersion }
  const dashboard = bench.export(exportFilter)
  if (spec.exportPath !== undefined) {
    await writeDashboardJson(spec.exportPath, dashboard)
  }

  const regressedSuites = outcomes
    .filter(outcome => outcome.gate !== undefined && !outcome.gate.passed)
    .map(outcome => outcome.suite)
  const passed = outcomes.every(outcome => outcome.run.status === 'complete' && (outcome.gate === undefined || outcome.gate.passed))

  return {
    mode: spec.mode,
    passed,
    outcomes,
    regressedSuites,
    totalEstimateUsd,
    totalCostUsd,
    dashboard,
    exportPath: spec.exportPath,
  }
}

/**
 * Build a Cordis plugin that executes one validated benchmark campaign against `ctx.bench` on mount.
 * @param options - campaign request and optional result hook.
 * @returns Cordis plugin object injecting `bench`.
 */
export function createBenchLauncherPlugin(options: BenchLauncherOptions): BenchLauncherPlugin {
  return {
    name: 'bench-launcher',
    inject: ['bench'],
    apply: async (ctx) => {
      const result = await runBenchCampaign(ctx.bench, options.campaign)
      await options.onResult?.(result)
    },
  }
}
