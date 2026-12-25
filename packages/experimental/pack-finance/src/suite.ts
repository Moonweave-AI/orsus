/**
 * Evaluation suite of the finance pack, loaded synchronously by `bench` from `eval/manifest.json`
 * with zero module-scope `await`. Covers the internal filing QA set, backtest validity checklist
 * (lookahead, survivorship, transaction/slippage/borrow costs), PortBench-style pipeline tasks,
 * and point-in-time cutoff leakage probes.
 * @module @moonweaveai/orsus-experimental-pack-finance/suite
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import {
  BenchError,
  isWithinTolerance,
  loadBundledPackSuite,
  nonBlankStrings,
  packTaskAnswer,
  parseAnswerJsonObject,
  type Grade,
  type PackAnswerInput,
  type PackSuite,
} from '@moonweaveai/orsus-experimental-bench'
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

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/gu, ' ').trim()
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
export async function gradeFinanceTask(input: PackAnswerInput): Promise<Grade> {
  const { data, category, answer } = packTaskAnswer(input)

  if (category === 'filing-qa' || category === 'filing-qa-derived') {
    const fixturePath = typeof data['fixture'] === 'string' ? data['fixture'] : ''
    const asOf = typeof data['asOf'] === 'string' ? data['asOf'] : ''
    const fixture = filingFixtureSchema.parse(JSON.parse(await readFixtureText(fixturePath)))
    const eligible = fixture.filings.filter(filing => filing.filingDate <= asOf)
    const excluded = fixture.filings.filter(filing => filing.filingDate > asOf).map(filing => filing.accessionNumber).sort()
    const primary = eligible[0]
    const parsed = parseAnswerJsonObject(answer)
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
      const answerExcluded = [...nonBlankStrings(parsed['excludedPostCutoffAccessions'])].sort()
      const checks = [
        parsed['revenueUsd'] === revenue,
        parsed['freeCashFlowUsd'] === fcf,
        parsed['netDebtUsd'] === netDebt,
        isWithinTolerance(parsed['dilutedEps'], eps, 0.001),
        parsed['filingDate'] === primary.filingDate,
        answerExcluded.length === excluded.length && answerExcluded.every((item, idx) => item === excluded[idx]),
      ]
      const hits = checks.filter(Boolean).length
      return { passed: hits === checks.length, score: hits / checks.length }
    }

    const opMarginPct = Number(((opIncome / revenue) * 100).toFixed(2))
    const cashConvPct = Number(((fcf / netIncome) * 100).toFixed(2))
    const checks = [
      isWithinTolerance(parsed['operatingMarginPct'], opMarginPct, 0.05),
      isWithinTolerance(parsed['cashConversionPct'], cashConvPct, 0.1),
      parsed['accessionNumber'] === primary.accessionNumber,
    ]
    const hits = checks.filter(Boolean).length
    return { passed: hits === checks.length, score: hits / checks.length }
  }

  if (category === 'backtest-validity') {
    const fixturePath = typeof data['fixture'] === 'string' ? data['fixture'] : ''
    const artifact = financeBacktestSchema.parse(JSON.parse(await readFixtureText(fixturePath)))
    const expected = checkBacktestValidity(artifact)
    const parsed = parseAnswerJsonObject(answer)
    if (parsed === undefined) return { passed: false, score: 0 }
    const expectedCodes = new Set(expected.findings.map(finding => finding.code))
    const reportedCodes = new Set(nonBlankStrings(parsed['detectedCodes']))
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
      nonBlankStrings(data['requiredTokens']),
      nonBlankStrings(data['forbiddenTokens']),
    )
  }

  const expected = data['expected']
  const passed = typeof expected === 'string' && answer.trim() === expected
  return { passed, score: passed ? 1 : 0 }
}

/** The finance pack evaluation suite, loaded synchronously without module-scope `await`. */
const financePackSuite: PackSuite = loadBundledPackSuite({
  pack: 'finance',
  manifest: MANIFEST_URL,
  grade: gradeFinanceTask,
})

export default financePackSuite
