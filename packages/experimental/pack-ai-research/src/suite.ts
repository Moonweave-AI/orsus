/**
 * Evaluation suite of the AI research pack, loaded synchronously by `bench` from `eval/manifest.json`
 * with zero module-scope `await`. Covers PaperBench code-development subset fixtures, MLE-bench lite
 * subset fixtures, ScienceAgentBench subset fixtures, and manuscript verifier pass-rate fixtures
 * (`latex-claim-consistency` and `latex-compile-log`).
 * @module @moonweaveai/cantilune-experimental-pack-ai-research/suite
 */

import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { BenchError, type BenchTask, type Grade, type GradeInput, type PackSuite } from '@moonweaveai/cantilune-experimental-bench'
import { isContentHash, isValidCommit, isValidImageDigest } from '@moonweaveai/cantilune-experimental-evidence'
import { z } from 'zod'
import { resolveAiResearchConfig } from './config.ts'
import { checkManuscriptOffline } from './report.ts'

const MANIFEST_URL = new URL('../eval/manifest.json', import.meta.url)

/** Evaluation task categories carried by `eval/tasks.json`. */
export type AiResearchEvalCategory =
  | 'paperbench-code-dev'
  | 'mle-bench-lite'
  | 'science-agent-bench'
  | 'manuscript-verifier'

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

const paperbenchFixtureSchema = z.strictObject({
  paperId: z.string().min(1),
  task: z.string().min(1),
  minSeeds: z.number().int().min(1),
  expectedBaselineF1: z.number().min(0).max(1),
  expectedAblationF1: z.number().min(0).max(1),
  tolerance: z.number().positive(),
  requiredCommitLength: z.number().int().min(40),
})

const mleBenchFixtureSchema = z.strictObject({
  competition: z.string().min(1),
  requiredFolds: z.number().int().min(2),
  baselineRocAuc: z.number().min(0).max(1),
  minImprovedRocAuc: z.number().min(0).max(1),
  maxImprovedRocAuc: z.number().min(0).max(1),
  expectedSubmissionSuffix: z.string().min(1),
})

const scienceAgentBenchFixtureSchema = z.strictObject({
  benchmark: z.string().min(1),
  asOf: z.string().min(1),
  allowedModelFamilies: z.array(z.string().min(1)).min(1),
  maxRmse: z.number().positive(),
  minRmse: z.number().min(0),
})

const inlineTextSchema = z.strictObject({
  label: z.string().min(1),
  text: z.string(),
})

const manuscriptFixtureSchema = z.strictObject({
  overfullBoundPt: z.number().min(0),
  allowUnverifiedMacros: z.boolean(),
  claimStatuses: z.record(z.string().min(1), z.enum(['supported', 'contradicted', 'unverified', 'retracted'])),
  claimsArtifact: z.strictObject({
    files: z.tuple([inlineTextSchema], inlineTextSchema),
    generated: z.array(inlineTextSchema),
    claims: z.record(z.string().min(1), z.string().min(1)),
  }),
  compileLogArtifact: z.strictObject({
    log: inlineTextSchema,
    blg: inlineTextSchema.optional(),
    minPages: z.number().int().positive().optional(),
    maxPages: z.number().int().positive().optional(),
    requiredStyleFiles: z.array(z.string().min(1)),
    overfullBoundPt: z.number().positive().optional(),
  }),
})

function readFixtureText(relativePath: string): Promise<string> {
  const fixtureUrl = new URL(relativePath, MANIFEST_URL)
  if (!fixtureUrl.href.startsWith(new URL('.', MANIFEST_URL).href)) {
    throw new BenchError('AI research eval fixture path escapes eval directory.', 'BENCH_SUITE_INVALID')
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

function stringList(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
}

function approxEqual(actual: unknown, expected: number, tolerance: number): boolean {
  return typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
}

/**
 * Deterministic keyless grader for all AI research pack evaluation tasks:
 * - `paperbench-code-dev`: verifies reproducibility tuple fields (`commit`, `imageDigest`,
 *   `lockfileHash`, `datasetHash`, `metricsHash`), minimum seed count, and reproduced baseline/ablation F1.
 * - `mle-bench-lite`: verifies k-fold cross-validation, leakage-free attestation, improved ROC-AUC
 *   within valid bounds, and submission artifact extension.
 * - `science-agent-bench`: verifies `asOf` cutoff adherence and disclosure, approved model family,
 *   bounded RMSE, dataset SHA-256 hash, and supported claim status.
 * - `manuscript-verifier`: executes {@link checkManuscriptOffline} (`latex-claim-consistency` and
 *   `latex-compile-log`) on the fixture and checks exact pass/fail verdict, pass rate, and finding codes.
 * @param input - bench grading context and transcript answer.
 * @returns pass/fail verdict and score in `[0, 1]`.
 */
export async function gradeAiResearchTask(input: {
  readonly context: { readonly task: Pick<BenchTask, 'id' | 'data'> }
  readonly transcript: Pick<GradeInput['transcript'], 'answer'>
}): Promise<Grade> {
  const data = input.context.task.data ?? {}
  const category = typeof data['category'] === 'string' ? data['category'] : ''
  const answer = input.transcript.answer

  if (category === 'paperbench-code-dev') {
    const fixturePath = typeof data['fixture'] === 'string' ? data['fixture'] : ''
    const fixture = paperbenchFixtureSchema.parse(JSON.parse(await readFixtureText(fixturePath)))
    const parsed = extractJsonObject(answer)
    if (parsed === undefined) return { passed: false, score: 0 }

    const seeds = Array.isArray(parsed['seeds'])
      ? parsed['seeds'].filter((seed): seed is number => typeof seed === 'number' && Number.isInteger(seed) && seed >= 0)
      : []
    const uniqueSeeds = new Set(seeds)
    const checks = [
      typeof parsed['commit'] === 'string' && isValidCommit(parsed['commit']) && parsed['commit'].length >= fixture.requiredCommitLength,
      typeof parsed['imageDigest'] === 'string' && isValidImageDigest(parsed['imageDigest']),
      typeof parsed['lockfileHash'] === 'string' && isContentHash(parsed['lockfileHash']),
      typeof parsed['datasetHash'] === 'string' && isContentHash(parsed['datasetHash']),
      typeof parsed['metricsHash'] === 'string' && isContentHash(parsed['metricsHash']),
      uniqueSeeds.size >= fixture.minSeeds,
      approxEqual(parsed['baselineF1'], fixture.expectedBaselineF1, fixture.tolerance),
      approxEqual(parsed['ablationF1'], fixture.expectedAblationF1, fixture.tolerance),
      typeof parsed['verifiedClaimId'] === 'string' && parsed['verifiedClaimId'].trim() !== '',
    ]
    const hits = checks.filter(Boolean).length
    return { passed: hits === checks.length, score: hits / checks.length }
  }

  if (category === 'mle-bench-lite') {
    const fixturePath = typeof data['fixture'] === 'string' ? data['fixture'] : ''
    const fixture = mleBenchFixtureSchema.parse(JSON.parse(await readFixtureText(fixturePath)))
    const parsed = extractJsonObject(answer)
    if (parsed === undefined) return { passed: false, score: 0 }

    const improved = parsed['improvedRocAuc']
    const baseline = parsed['baselineRocAuc']
    const checks = [
      parsed['folds'] === fixture.requiredFolds,
      typeof parsed['seed'] === 'number' && Number.isInteger(parsed['seed']) && parsed['seed'] >= 0,
      approxEqual(baseline, fixture.baselineRocAuc, 0.01),
      typeof improved === 'number'
        && Number.isFinite(improved)
        && improved >= fixture.minImprovedRocAuc
        && improved <= fixture.maxImprovedRocAuc
        && typeof baseline === 'number'
        && improved > baseline,
      parsed['leakageFree'] === true,
      typeof parsed['submissionPath'] === 'string' && parsed['submissionPath'].endsWith(fixture.expectedSubmissionSuffix),
    ]
    const hits = checks.filter(Boolean).length
    return { passed: hits === checks.length, score: hits / checks.length }
  }

  if (category === 'science-agent-bench') {
    const fixturePath = typeof data['fixture'] === 'string' ? data['fixture'] : ''
    const fixture = scienceAgentBenchFixtureSchema.parse(JSON.parse(await readFixtureText(fixturePath)))
    const parsed = extractJsonObject(answer)
    if (parsed === undefined) return { passed: false, score: 0 }

    const rmse = parsed['rmse']
    const checks = [
      parsed['asOf'] === fixture.asOf,
      parsed['cutoffDisclosurePresent'] === true,
      typeof parsed['modelFamily'] === 'string' && fixture.allowedModelFamilies.includes(parsed['modelFamily']),
      typeof rmse === 'number' && Number.isFinite(rmse) && rmse >= fixture.minRmse && rmse <= fixture.maxRmse,
      typeof parsed['datasetHash'] === 'string' && isContentHash(parsed['datasetHash']),
      parsed['claimStatus'] === 'supported',
    ]
    const hits = checks.filter(Boolean).length
    return { passed: hits === checks.length, score: hits / checks.length }
  }

  if (category === 'manuscript-verifier') {
    const fixturePath = typeof data['fixture'] === 'string' ? data['fixture'] : ''
    const fixture = manuscriptFixtureSchema.parse(JSON.parse(await readFixtureText(fixturePath)))
    const parsed = extractJsonObject(answer)
    if (parsed === undefined) return { passed: false, score: 0 }

    const spec = resolveAiResearchConfig({
      overfullBoundPt: fixture.overfullBoundPt,
      allowUnverifiedMacros: fixture.allowUnverifiedMacros,
      minManuscriptPassRate: 1,
    })
    const expected = await checkManuscriptOffline(
      {
        claimsArtifact: fixture.claimsArtifact,
        compileLogArtifact: fixture.compileLogArtifact,
      },
      fixture.claimStatuses,
      spec,
    )

    const expectedCodes = new Set(expected.checks.flatMap(check => check.findings.map(finding => finding.code)))
    const reportedCodes = new Set(stringList(parsed['detectedCodes']))
    const codesMatch = expectedCodes.size === 0
      ? reportedCodes.size === 0
      : [...expectedCodes].every(code => reportedCodes.has(code))

    const checks = [
      parsed['passed'] === expected.passed,
      approxEqual(parsed['passRate'], expected.passRate, 0.001),
      codesMatch,
    ]
    if (expected.passed) {
      checks.push(parsed['totalFindings'] === 0)
    }
    const hits = checks.filter(Boolean).length
    return { passed: hits === checks.length, score: hits / checks.length }
  }

  const expected = data['expected']
  const passed = typeof expected === 'string' && answer.trim() === expected
  return { passed, score: passed ? 1 : 0 }
}

function loadAiResearchSuiteSync(): PackSuite {
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(readFileSync(fileURLToPath(MANIFEST_URL), 'utf8'))
  } catch (error: unknown) {
    throw new BenchError('Pack ai-research eval/manifest.json could not be read or parsed.', 'BENCH_SUITE_INVALID', { cause: error })
  }
  const parsed = manifestSchema.safeParse(rawManifest)
  if (!parsed.success) {
    throw new BenchError('Pack ai-research eval/manifest.json failed schema validation.', 'BENCH_SUITE_INVALID')
  }
  const manifest = parsed.data
  const tasksUrl = new URL(manifest.tasks, MANIFEST_URL)
  if (!tasksUrl.href.startsWith(new URL('.', MANIFEST_URL).href)) {
    throw new BenchError('Pack ai-research tasks path escapes eval directory.', 'BENCH_SUITE_INVALID')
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
        throw new BenchError('Pack ai-research eval/tasks.json must contain a JSON array.', 'BENCH_SUITE_INVALID')
      }
      const tasks = rawTasks as BenchTask[]
      return limit === undefined ? tasks : tasks.slice(0, limit)
    },
    grade: gradeAiResearchTask,
    estimateCostUsd: tasks => tasks.length * manifest.costPerTaskUsd,
  }
}

/** The AI research pack evaluation suite, loaded synchronously without module-scope `await`. */
const aiResearchPackSuite: PackSuite = loadAiResearchSuiteSync()

export default aiResearchPackSuite
