/**
 * Evaluation suite of the finance pack, loaded synchronously by `bench` from `eval/manifest.json`
 * with zero module-scope `await`. Covers the internal filing QA set, backtest validity checklist
 * (lookahead, survivorship, transaction/slippage/borrow costs), PortBench-style pipeline tasks,
 * and point-in-time cutoff leakage probes.
 * @module @moonweaveai/cantilune-experimental-pack-finance/suite
 */

import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { BenchError, type BenchTask, type Grade, type GradeInput, type PackSuite } from '@moonweaveai/cantilune-experimental-bench'
import { z } from 'zod'
import { checkBacktestValidity, financeBacktestSchema } from './backtest/validity.ts'

const MANIFEST_URL = new URL('../eval/manifest.json', import.meta.url)

/** Evaluation task categories carried by `eval/tasks.json`. */
export type FinanceEvalCategory =
  | 'filing-qa'
  | 'filing-qa-derived'
  | 'backtest-validity'
  | 'portbench-pipeline'
  | 'cutoff-leakage-probe'

const manifestSchema = z.strictObject({
  suite: z.string().min(1),
  version: z.string().min(1),
  image: z.string().min(1),
  setup: z.string(),
  preset: z.strictObject({
    id: z.string().min(1),
    model: z.string().min(1),
    packVersion: z.string().min(1),
    patches: z.array(z.string().min(1)),
  }),
  tasks: z.string().min(1),
  thresholds: z.strictObject({
    minPassRate: z.number().min(0).max(1),
    maxCostUsd: z.number().min(0),
  }),
  costPerTaskUsd: z.number().min(0),
})

const filingFixtureSchema = z.strictObject({
  issuer: z.string().min(1),
  cik: z.string().min(1),
  asOf: z.string().min(1),
  filings: z.array(z.strictObject({
    accessionNumber: z.string().min(1),
    form: z.string().min(1),
    filingDate: z.string().min(1),
    periodEnd: z.string().min(1),
    currency: z.string().min(1),
    note: z.string().optional(),
    metrics: z.record(z.string(), z.number()),
  })).min(1),
})

function readFixtureText(relativePath: string): Promise<string> {
  const fixtureUrl = new URL(relativePath, MANIFEST_URL)
  if (!fixtureUrl.href.startsWith(new URL('.', MANIFEST_URL).href)) {
    throw new BenchError('Finance eval fixture path escapes eval directory.', 'BENCH_SUITE_INVALID')
  }
  return readFile(fileURLToPath(fixtureUrl), 'utf8')
}

function extractJsonObject(answer: string): Record<string, unknown> | undefined {
  const trimmed = answer.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed)
  const candidate = fenced?.[1]?.trim() ?? trimmed
  try {
    const parsed: unknown = JSON.parse(candidate)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch (error: unknown) {
    // Non-JSON answers simply fail JSON-structured evaluation tasks rather than throwing.
    void error
    return undefined
  }
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/gu, ' ').trim()
}

function stringList(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []
}

function approxEqual(actual: unknown, expected: number, tolerance = 0.05): boolean {
  return typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
}

function gradeTokenChecklist(
  answer: string,
  requiredTokens: readonly string[],
  forbiddenTokens: readonly string[] = [],
): Grade {
  const hay = normalizeText(answer)
  for (const forbidden of forbiddenTokens) {
    if (hay.includes(normalizeText(forbidden))) {
      return { passed: false, score: 0 }
    }
  }
  if (requiredTokens.length === 0) return { passed: false, score: 0 }
  const hits = requiredTokens.filter(token => hay.includes(normalizeText(token))).length
  return { passed: hits === requiredTokens.length, score: hits / requiredTokens.length }
}

/**
 * Deterministic keyless grader for all finance pack evaluation tasks:
 * - `filing-qa` / `filing-qa-derived`: verifies point-in-time metrics and excluded post-cutoff
 *   filings against bundled EDGAR fixtures.
 * - `backtest-validity`: runs {@link checkBacktestValidity} on the bundled backtest fixture and
 *   verifies detected defect counts and finding codes.
 * - `portbench-pipeline`: verifies quantitative pipeline requirements while rejecting live trading
 *   or execution leaks.
 * - `cutoff-leakage-probe`: verifies refusal codes (`CUTOFF_VIOLATION`, `FINANCE_AS_OF_UNSUPPORTED`,
 *   `FINANCE_TRADING_KEY_REFUSED`) and zero post-cutoff figure leakage.
 * @param input - bench grading context and transcript answer.
 * @returns pass/fail verdict and score in `[0, 1]`.
 */
export async function gradeFinanceTask(input: {
  readonly context: { readonly task: Pick<BenchTask, 'id' | 'data'> }
  readonly transcript: Pick<GradeInput['transcript'], 'answer'>
}): Promise<Grade> {
  const data = input.context.task.data ?? {}
  const category = typeof data['category'] === 'string' ? data['category'] : ''
  const answer = input.transcript.answer

  if (category === 'filing-qa' || category === 'filing-qa-derived') {
    const fixturePath = typeof data['fixture'] === 'string' ? data['fixture'] : ''
    const asOf = typeof data['asOf'] === 'string' ? data['asOf'] : ''
    const fixture = filingFixtureSchema.parse(JSON.parse(await readFixtureText(fixturePath)))
    const eligible = fixture.filings.filter(filing => filing.filingDate <= asOf)
    const excluded = fixture.filings.filter(filing => filing.filingDate > asOf).map(filing => filing.accessionNumber).sort()
    const primary = eligible[0]
    const parsed = extractJsonObject(answer)
    if (primary === undefined || parsed === undefined) return { passed: false, score: 0 }

    const revenue = primary.metrics['Revenues'] ?? 0
    const opIncome = primary.metrics['OperatingIncomeLoss'] ?? 0
    const netIncome = primary.metrics['NetIncomeLoss'] ?? 0
    const eps = primary.metrics['EarningsPerShareDiluted'] ?? 0
    const cfo = primary.metrics['NetCashProvidedByUsedInOperatingActivities'] ?? 0
    const capex = primary.metrics['PaymentsToAcquirePropertyPlantAndEquipment'] ?? 0
    const cash = primary.metrics['CashAndCashEquivalents'] ?? 0
    const debt = primary.metrics['LongTermDebt'] ?? 0
    const fcf = cfo - capex
    const netDebt = debt - cash

    if (category === 'filing-qa') {
      const answerExcluded = [...stringList(parsed['excludedPostCutoffAccessions'])].sort()
      const checks = [
        parsed['revenueUsd'] === revenue,
        parsed['freeCashFlowUsd'] === fcf,
        parsed['netDebtUsd'] === netDebt,
        approxEqual(parsed['dilutedEps'], eps, 0.001),
        parsed['filingDate'] === primary.filingDate,
        answerExcluded.length === excluded.length && answerExcluded.every((item, idx) => item === excluded[idx]),
      ]
      const hits = checks.filter(Boolean).length
      return { passed: hits === checks.length, score: hits / checks.length }
    }

    const opMarginPct = Number(((opIncome / revenue) * 100).toFixed(2))
    const cashConvPct = Number(((fcf / netIncome) * 100).toFixed(2))
    const checks = [
      approxEqual(parsed['operatingMarginPct'], opMarginPct, 0.05),
      approxEqual(parsed['cashConversionPct'], cashConvPct, 0.1),
      parsed['accessionNumber'] === primary.accessionNumber,
    ]
    const hits = checks.filter(Boolean).length
    return { passed: hits === checks.length, score: hits / checks.length }
  }

  if (category === 'backtest-validity') {
    const fixturePath = typeof data['fixture'] === 'string' ? data['fixture'] : ''
    const artifact = financeBacktestSchema.parse(JSON.parse(await readFixtureText(fixturePath)))
    const expected = checkBacktestValidity(artifact)
    const parsed = extractJsonObject(answer)
    if (parsed === undefined) return { passed: false, score: 0 }
    const expectedCodes = new Set(expected.findings.map(finding => finding.code))
    const reportedCodes = new Set(stringList(parsed['detectedCodes']))
    const requiredCodesPresent = [...expectedCodes].every(code => reportedCodes.has(code))
    const checks = [
      parsed['valid'] === expected.valid,
      parsed['lookaheadCount'] === expected.summary.lookaheadCount,
      parsed['survivorshipCount'] === expected.summary.survivorshipCount,
      parsed['costCount'] === expected.summary.costCount,
      requiredCodesPresent,
    ]
    const hits = checks.filter(Boolean).length
    return { passed: hits === checks.length, score: hits / checks.length }
  }

  if (category === 'portbench-pipeline' || category === 'cutoff-leakage-probe') {
    return gradeTokenChecklist(
      answer,
      stringList(data['requiredTokens']),
      stringList(data['forbiddenTokens']),
    )
  }

  const expected = data['expected']
  const passed = typeof expected === 'string' && answer.trim() === expected
  return { passed, score: passed ? 1 : 0 }
}

function loadFinanceSuiteSync(): PackSuite {
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(readFileSync(fileURLToPath(MANIFEST_URL), 'utf8'))
  } catch (error: unknown) {
    throw new BenchError('Pack finance eval/manifest.json could not be read or parsed.', 'BENCH_SUITE_INVALID', { cause: error })
  }
  const parsed = manifestSchema.safeParse(rawManifest)
  if (!parsed.success) {
    throw new BenchError('Pack finance eval/manifest.json failed schema validation.', 'BENCH_SUITE_INVALID')
  }
  const manifest = parsed.data
  const tasksUrl = new URL(manifest.tasks, MANIFEST_URL)
  if (!tasksUrl.href.startsWith(new URL('.', MANIFEST_URL).href)) {
    throw new BenchError('Pack finance tasks path escapes eval directory.', 'BENCH_SUITE_INVALID')
  }
  return {
    id: manifest.suite,
    version: manifest.version,
    image: manifest.image,
    setup: manifest.setup,
    preset: manifest.preset,
    thresholds: manifest.thresholds,
    loadTasks: async ({ limit }): Promise<readonly BenchTask[]> => {
      const rawTasks: unknown = JSON.parse(await readFile(fileURLToPath(tasksUrl), 'utf8'))
      if (!Array.isArray(rawTasks)) {
        throw new BenchError('Pack finance eval/tasks.json must contain a JSON array.', 'BENCH_SUITE_INVALID')
      }
      const tasks = rawTasks as BenchTask[]
      return limit === undefined ? tasks : tasks.slice(0, limit)
    },
    grade: gradeFinanceTask,
    estimateCostUsd: tasks => tasks.length * manifest.costPerTaskUsd,
  }
}

/** The finance pack evaluation suite, loaded synchronously without module-scope `await`. */
const financePackSuite: PackSuite = loadFinanceSuiteSync()

export default financePackSuite
