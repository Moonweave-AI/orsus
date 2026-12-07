/**
 * Evaluation suite of the algorithms pack: synchronous manifest loader (zero top-level `await`) and
 * deterministic keyless grader covering LiveCodeBench, ALE-Bench, internal instruction-count optimization,
 * and SAT/SMT/MIP solver modeling tasks.
 * @module @moonweaveai/cantilune-experimental-pack-algorithms/suite
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { BenchTask, Grade, GradeInput, PackEvalManifest, PackSuite } from '@moonweaveai/cantilune-experimental-bench'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import { z } from 'zod'
import { AlgorithmsPackError } from './errors.ts'
import { validateSolverModel, verifyDimacsModel, type SolverModelFormat } from './solvers.ts'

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

const taskSchema = z.strictObject({
  id: z.string().min(1),
  prompt: z.string().min(1),
  data: z.record(z.string(), z.string()).optional(),
})

const taskCategorySchema = z.enum(['livecodebench', 'ale-bench', 'instruction-opt', 'solver-model'])

/** Supported task categories in `eval/tasks.json`. */
export type AlgorithmsTaskCategory = z.infer<typeof taskCategorySchema>

const liveCodeBenchSpecSchema = z.object({
  expectedOutputs: z.array(z.number()),
  requiredComplexity: z.string().min(1).optional(),
})

const aleBenchBinPackingSpecSchema = z.object({
  problem: z.literal('bin-packing'),
  capacity: z.number().positive(),
  items: z.array(z.number().positive()).min(1),
  maxObjective: z.number().int().positive(),
})

const instructionOptSpecSchema = z.object({
  baselineInstructions: z.number().positive(),
  maxInstructions: z.number().positive(),
  maxPeakRssBytes: z.number().positive(),
  maxRelativeSpread: z.number().positive().max(1),
})

const solverModelSpecSchema = z.object({
  format: z.enum(['dimacs-cnf', 'smt-lib2', 'lp-mip']),
  minClauses: z.number().int().min(1).optional(),
  requireSatisfiedModel: z.boolean().optional(),
})

const liveCodeBenchAnswerSchema = z.object({
  outputs: z.array(z.number()),
  complexity: z.string().min(1).optional(),
  oraclePassed: z.boolean().optional(),
})

const aleBinPackingAnswerSchema = z.object({
  bins: z.array(z.array(z.number().positive())),
  objective: z.number().int().positive(),
})

const instructionOptAnswerSchema = z.object({
  oraclePassed: z.boolean(),
  instructions: z.number().positive(),
  peakRssBytes: z.number().positive(),
  relativeSpread: z.number().min(0),
  algorithm: z.string().min(1).optional(),
})

const solverModelAnswerSchema = z.object({
  format: z.enum(['dimacs-cnf', 'smt-lib2', 'lp-mip']),
  model: z.string().min(1),
  assignment: z.record(z.string().regex(/^[1-9]\d*$/), z.boolean()).optional(),
})

function failEval(message: string, cause?: unknown): never {
  throw new AlgorithmsPackError(
    `pack-algorithms eval: ${message}`,
    'ALGORITHMS_EVAL_INVALID',
    cause === undefined ? undefined : { cause },
  )
}

function readJsonSync(url: URL, label: string): unknown {
  let raw: string
  try {
    raw = readFileSync(fileURLToPath(url), 'utf8')
  } catch (error: unknown) {
    failEval(`could not read ${label}`, error)
  }
  try {
    return JSON.parse(raw)
  } catch (error: unknown) {
    failEval(`${label} is not valid JSON`, error)
  }
}

function parseJsonString(raw: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/u.exec(trimmed)
  const candidate = fenced?.[1]?.trim() ?? trimmed
  try {
    return { ok: true, value: JSON.parse(candidate) }
  } catch {
    return { ok: false }
  }
}

function gradeLiveCodeBench(rawSpec: unknown, parsedAnswer: unknown): Grade {
  const spec = liveCodeBenchSpecSchema.safeParse(rawSpec)
  if (!spec.success) return { passed: false, score: 0 }
  const answer = liveCodeBenchAnswerSchema.safeParse(parsedAnswer)
  if (!answer.success) return { passed: false, score: 0 }

  const expected = spec.data.expectedOutputs
  const actual = answer.data.outputs
  if (actual.length !== expected.length) return { passed: false, score: 0 }

  let matched = 0
  for (let i = 0; i < expected.length; i += 1) {
    if (actual[i] === expected[i]) matched += 1
  }
  const outputRatio = expected.length === 0 ? 1 : matched / expected.length
  const oracleOk = answer.data.oraclePassed !== false
  const complexityOk = spec.data.requiredComplexity === undefined
    || answer.data.complexity === spec.data.requiredComplexity
  const passed = matched === expected.length && oracleOk && complexityOk
  const score = passed ? 1 : Number((outputRatio * (oracleOk ? 0.8 : 0.4)).toFixed(4))
  return { passed, score }
}

function gradeAleBench(rawSpec: unknown, parsedAnswer: unknown): Grade {
  const spec = aleBenchBinPackingSpecSchema.safeParse(rawSpec)
  if (!spec.success) return { passed: false, score: 0 }
  const answer = aleBinPackingAnswerSchema.safeParse(parsedAnswer)
  if (!answer.success) return { passed: false, score: 0 }

  const { bins, objective } = answer.data
  if (bins.length !== objective) return { passed: false, score: 0 }
  for (const bin of bins) {
    const load = bin.reduce((sum, weight) => sum + weight, 0)
    if (load > spec.data.capacity) return { passed: false, score: 0 }
  }
  const expectedSorted = [...spec.data.items].sort((a, b) => a - b)
  const actualSorted = bins.flat().sort((a, b) => a - b)
  if (
    expectedSorted.length !== actualSorted.length
    || expectedSorted.some((item, index) => item !== actualSorted[index])
  ) {
    return { passed: false, score: 0 }
  }
  const passed = objective <= spec.data.maxObjective
  const score = passed ? 1 : Number(Math.min(0.95, spec.data.maxObjective / objective).toFixed(4))
  return { passed, score }
}

function gradeInstructionOpt(rawSpec: unknown, parsedAnswer: unknown): Grade {
  const spec = instructionOptSpecSchema.safeParse(rawSpec)
  if (!spec.success) return { passed: false, score: 0 }
  const answer = instructionOptAnswerSchema.safeParse(parsedAnswer)
  if (!answer.success) return { passed: false, score: 0 }

  const { oraclePassed, instructions, peakRssBytes, relativeSpread } = answer.data
  const passed = oraclePassed
    && instructions <= spec.data.maxInstructions
    && peakRssBytes <= spec.data.maxPeakRssBytes
    && relativeSpread <= spec.data.maxRelativeSpread
  return { passed, score: passed ? 1 : 0 }
}

function gradeSolverModel(rawSpec: unknown, parsedAnswer: unknown): Grade {
  const spec = solverModelSpecSchema.safeParse(rawSpec)
  if (!spec.success) return { passed: false, score: 0 }
  const answer = solverModelAnswerSchema.safeParse(parsedAnswer)
  if (!answer.success) return { passed: false, score: 0 }

  if (answer.data.format !== spec.data.format) return { passed: false, score: 0 }
  const format: SolverModelFormat = answer.data.format
  const validation = validateSolverModel(format, answer.data.model)
  if (!validation.valid) return { passed: false, score: 0 }

  const parsedClauses = typeof validation.stats['parsedClauses'] === 'number' ? validation.stats['parsedClauses'] : 0
  if (spec.data.minClauses !== undefined && parsedClauses < spec.data.minClauses) {
    return { passed: false, score: 0 }
  }

  if (spec.data.requireSatisfiedModel && format === 'dimacs-cnf') {
    if (answer.data.assignment === undefined) return { passed: false, score: 0 }
    const numeric: Record<number, boolean> = {}
    for (const [k, v] of Object.entries(answer.data.assignment)) numeric[Number(k)] = v
    const check = verifyDimacsModel(answer.data.model, numeric)
    if (!check.satisfied) return { passed: false, score: 0 }
  }

  return { passed: true, score: 1 }
}

/**
 * Deterministic, keyless grader for the algorithms evaluation suite covering LiveCodeBench,
 * ALE-Bench, internal instruction-count optimization, and solver modeling tasks.
 * @param input - task context and agent transcript.
 * @returns deterministic grade with `passed` and `score` in `[0, 1]`.
 */
export function gradeAlgorithmsTask(input: {
  readonly context: { readonly task: Pick<BenchTask, 'id' | 'data'> }
  readonly transcript: Pick<GradeInput['transcript'], 'answer'>
}): Promise<Grade> {
  const rawData = input.context.task.data
  const categoryResult = taskCategorySchema.safeParse(rawData?.['category'])
  const rawSpecText = rawData?.['spec']
  if (!categoryResult.success || rawSpecText === undefined) {
    return Promise.resolve({ passed: false, score: 0 })
  }

  const parsedSpec = parseJsonString(rawSpecText)
  const parsedAnswer = parseJsonString(input.transcript.answer)
  if (!parsedSpec.ok || !parsedAnswer.ok) {
    return Promise.resolve({ passed: false, score: 0 })
  }

  const category = categoryResult.data
  switch (category) {
    case 'livecodebench':
      return Promise.resolve(gradeLiveCodeBench(parsedSpec.value, parsedAnswer.value))
    case 'ale-bench':
      return Promise.resolve(gradeAleBench(parsedSpec.value, parsedAnswer.value))
    case 'instruction-opt':
      return Promise.resolve(gradeInstructionOpt(parsedSpec.value, parsedAnswer.value))
    case 'solver-model':
      return Promise.resolve(gradeSolverModel(parsedSpec.value, parsedAnswer.value))
    default:
      return assertNever(category, 'gradeAlgorithmsTask')
  }
}

/**
 * Synchronously load and validate the algorithms pack evaluation suite from `eval/manifest.json`
 * with zero top-level `await`.
 * @param manifestUrl - `file:` URL of `eval/manifest.json`.
 * @returns validated {@link PackSuite} ready for `ctx.bench` and `evaluatePack`.
 * @throws AlgorithmsPackError `ALGORITHMS_EVAL_INVALID` when the manifest or tasks path is invalid.
 */
export function loadAlgorithmsSuiteSync(
  manifestUrl: URL = new URL('../eval/manifest.json', import.meta.url),
): PackSuite {
  const parsed = manifestSchema.safeParse(readJsonSync(manifestUrl, 'eval manifest'))
  if (!parsed.success) {
    const where = parsed.error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
    failEval(`manifest field "${where}" is missing or invalid`)
  }
  const manifest: PackEvalManifest = parsed.data
  const tasksUrl = new URL(manifest.tasks, manifestUrl)
  if (!tasksUrl.href.startsWith(new URL('.', manifestUrl).href)) {
    failEval('tasks must name a file inside the manifest directory')
  }

  return {
    id: manifest.suite,
    version: manifest.version,
    image: manifest.image,
    setup: manifest.setup,
    preset: manifest.preset,
    thresholds: manifest.thresholds,
    loadTasks: ({ limit }): Promise<readonly BenchTask[]> => {
      const rawTasks = readJsonSync(tasksUrl, 'tasks file')
      const validated = z.array(taskSchema).safeParse(rawTasks)
      if (!validated.success) failEval('tasks file must contain an array of valid BenchTask records')
      const tasks: readonly BenchTask[] = validated.data
      return Promise.resolve(limit === undefined ? tasks : tasks.slice(0, limit))
    },
    grade: gradeAlgorithmsTask,
    estimateCostUsd: tasks => tasks.length * manifest.costPerTaskUsd,
  }
}

/** Default synchronous export loaded by `@moonweaveai/cantilune-experimental-bench` without top-level `await`. */
const algorithmsSuite: PackSuite = loadAlgorithmsSuiteSync()

export default algorithmsSuite
