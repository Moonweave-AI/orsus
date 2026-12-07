/**
 * Evaluation suite of the science pack, loaded by `bench` from `eval/manifest.json`.
 * Covers deterministic fixture subsets for ScienceAgentBench, SciAgentArena, SCI-AGENT-EXAM,
 * Lean 4 / Z3 formal proof verification, and shared `/cache` reuse.
 * @module @moonweaveai/cantilune-experimental-pack-science/suite
 */

import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import {
  BenchError,
  type BenchTask,
  type Grade,
  type GradeInput,
  type PackEvalManifest,
  type PackSuite,
} from '@moonweaveai/cantilune-experimental-bench'

/** Evaluation task categories carried by `eval/tasks.json`. */
export type ScienceEvalCategory =
  | 'scienceagentbench'
  | 'sciagentarena'
  | 'sci-agent-exam'
  | 'lean-proof'
  | 'cache-reuse'

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim()
}

function parseStringList(raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim() === '') return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
  } catch (_syntaxError: unknown) {
    // Non-JSON task data cannot supply a valid criteria list and scores zero.
    return []
  }
}

function extractExamChoice(answer: string): string | undefined {
  const finalMatch = /final\s*answer\s*[:\-]\s*([A-D])\b/i.exec(answer)
  if (finalMatch?.[1] !== undefined) return finalMatch[1].toUpperCase()
  const trimmed = answer.trim()
  if (/^[A-D]$/i.test(trimmed)) return trimmed.toUpperCase()
  return undefined
}

function gradeKeyPoints(answer: string, requiredPoints: readonly string[], forbiddenPatterns: readonly string[] = []): Grade {
  const normalized = normalizeText(answer)
  for (const forbidden of forbiddenPatterns) {
    if (normalized.includes(normalizeText(forbidden))) {
      return { passed: false, score: 0 }
    }
  }
  if (requiredPoints.length === 0) return { passed: false, score: 0 }
  const matched = requiredPoints.filter(point => normalized.includes(normalizeText(point)))
  const score = matched.length / requiredPoints.length
  return { passed: matched.length === requiredPoints.length, score }
}

function gradeLeanProof(answer: string, data: Readonly<Record<string, string>>): Grade {
  if (/\bsorry\b/.test(answer) || /\badmit\b/.test(answer)) {
    return { passed: false, score: 0 }
  }
  const required = parseStringList(data['requiredSubstrings'])
  return gradeKeyPoints(answer, required)
}

/**
 * Deterministic grader for all science pack evaluation task kinds:
 * - `sci-agent-exam`: exact multiple-choice letter (`A`–`D`).
 * - `sciagentarena`: all required scientific key points present.
 * - `scienceagentbench`: required output values/artifacts present and no forbidden placeholders.
 * - `lean-proof`: theorem/proof terms present with zero `sorry` or `admit`.
 * - `cache-reuse`: shared `/cache` paths and zero-redownload assertions present.
 * @param input - bench grading input with task data and final transcript answer.
 * @returns pass/fail boolean and fractional score in `[0, 1]`.
 */
export function gradeScienceTask(input: {
  readonly context: { readonly task: Pick<BenchTask, 'id' | 'data'> }
  readonly transcript: Pick<GradeInput['transcript'], 'answer'>
}): Promise<Grade> {
  const data = input.context.task.data
  if (data === undefined) {
    return Promise.resolve({ passed: false, score: 0 })
  }
  const category = data['category'] ?? ''
  const answer = input.transcript.answer

  switch (category) {
    case 'sci-agent-exam': {
      const expected = (data['expectedChoice'] ?? '').trim().toUpperCase()
      const chosen = extractExamChoice(answer)
      const passed = expected !== '' && chosen === expected
      return Promise.resolve({ passed, score: passed ? 1 : 0 })
    }
    case 'sciagentarena': {
      return Promise.resolve(gradeKeyPoints(answer, parseStringList(data['points'])))
    }
    case 'scienceagentbench': {
      return Promise.resolve(gradeKeyPoints(
        answer,
        parseStringList(data['expectedOutputs']),
        parseStringList(data['forbiddenPatterns']),
      ))
    }
    case 'lean-proof': {
      return Promise.resolve(gradeLeanProof(answer, data))
    }
    case 'cache-reuse': {
      return Promise.resolve(gradeKeyPoints(
        answer,
        parseStringList(data['requiredPoints']),
        parseStringList(data['forbiddenPatterns']),
      ))
    }
    default: {
      const expected = data['expected']
      const passed = expected !== undefined && answer.trim() === expected
      return Promise.resolve({ passed, score: passed ? 1 : 0 })
    }
  }
}

const MANIFEST_SCHEMA: z.ZodType<PackEvalManifest> = z.strictObject({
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

const MANIFEST_URL = new URL('../eval/manifest.json', import.meta.url)

function loadScienceSuiteSync(manifestUrl: URL): PackSuite {
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(readFileSync(fileURLToPath(manifestUrl), 'utf8'))
  } catch (error: unknown) {
    /* v8 ignore next -- bundled eval/manifest.json is always readable valid JSON. */
    throw new BenchError('Science pack eval/manifest.json cannot be read or parsed.', 'BENCH_SUITE_INVALID', { cause: error })
  }
  const parsed = MANIFEST_SCHEMA.safeParse(rawManifest)
  /* v8 ignore start -- bundled eval/manifest.json matches MANIFEST_SCHEMA and keeps tasks inside eval/. */
  if (!parsed.success) {
    const where = parsed.error.issues[0]?.path.map(String).join('.') ?? 'root'
    throw new BenchError(`Science pack eval/manifest.json is invalid at "${where}".`, 'BENCH_SUITE_INVALID')
  }
  const manifest = parsed.data
  const tasksUrl = new URL(manifest.tasks, manifestUrl)
  if (!tasksUrl.href.startsWith(new URL('.', manifestUrl).href)) {
    throw new BenchError('Science pack eval/manifest.json tasks path escapes eval directory.', 'BENCH_SUITE_INVALID')
  }
  /* v8 ignore stop */
  return {
    id: manifest.suite,
    version: manifest.version,
    image: manifest.image,
    setup: manifest.setup,
    preset: manifest.preset,
    thresholds: manifest.thresholds,
    loadTasks: async ({ limit }): Promise<readonly BenchTask[]> => {
      const raw: unknown = JSON.parse(await readFile(fileURLToPath(tasksUrl), 'utf8'))
      /* v8 ignore next 3 -- bundled eval/tasks.json always holds a JSON array. */
      if (!Array.isArray(raw)) {
        throw new BenchError('Science pack eval tasks file must hold a JSON array.', 'BENCH_SUITE_INVALID')
      }
      const typed = raw as BenchTask[]
      return limit === undefined ? typed : typed.slice(0, limit)
    },
    grade: gradeScienceTask,
    estimateCostUsd: tasks => tasks.length * manifest.costPerTaskUsd,
  }
}

/** The science pack suite: tasks and thresholds from `eval/`, graded by {@link gradeScienceTask}. */
const suite: PackSuite = loadScienceSuiteSync(MANIFEST_URL)

export default suite
