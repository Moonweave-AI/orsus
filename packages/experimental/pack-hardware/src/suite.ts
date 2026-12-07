/**
 * Evaluation suite of the hardware pack, loaded by `bench` from `eval/manifest.json` without
 * module-scope `await`. Covers VerilogEval/RTLLM RTL checks, EmbedGym-style firmware checks,
 * KiCad ERC/DRC coordinate triage, seeded waveform setup-time violation detection, and datasheet
 * C register header generation.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/suite
 */

import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { BenchError, type BenchTask, type Grade, type GradeInput, type PackSuite } from '@moonweaveai/cantilune-experimental-bench'
import { z } from 'zod'
import { Config, resolveConfig } from './config.ts'
import { generateRegisterHeader } from './datasheet/header.ts'
import { parseDatasheetMarkdown } from './datasheet/parse.ts'
import { parseKicadDrcReport, parseKicadErcReport } from './kicad/report.ts'
import { measureSetupHold } from './waveform/analysis.ts'
import { parseVcd } from './waveform/vcd.ts'

const MANIFEST_URL = new URL('../eval/manifest.json', import.meta.url)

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
    // Non-JSON answers simply fail the JSON task grader rather than throwing.
    void error
    return undefined
  }
}

function readFixtureText(relativePath: string): Promise<string> {
  const fixtureUrl = new URL(relativePath, MANIFEST_URL)
  if (!fixtureUrl.href.startsWith(new URL('.', MANIFEST_URL).href)) {
    throw new BenchError('Hardware eval fixture path escapes eval directory.', 'BENCH_SUITE_INVALID')
  }
  return readFile(fileURLToPath(fixtureUrl), 'utf8')
}

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function normalizedText(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

/**
 * Deterministic keyless grader for the hardware pack evaluation suite.
 * Evaluates VerilogEval/RTLLM style RTL answers, EmbedGym-style firmware answers, KiCad ERC/DRC
 * coordinate triage against bundled JSON fixtures, seeded waveform setup-time violation detection
 * against the bundled VCD fixture, and datasheet C register header generation against the bundled
 * datasheet fixture.
 * @param input - task context and model transcript answer.
 * @returns pass/fail grade with fractional score in `[0, 1]` and diagnostic details.
 */
export async function hardwarePackGrade(input: {
  readonly context: { readonly task: Pick<BenchTask, 'id' | 'data'> }
  readonly transcript: Pick<GradeInput['transcript'], 'answer'>
}): Promise<Grade> {
  const data = input.context.task.data ?? {}
  const kind = data['kind']
  const answer = input.transcript.answer
  const settings = resolveConfig(Config({}))

  if (kind === 'verilogeval' || kind === 'embedgym') {
    const required = stringArray(data['requiredTokens'])
    if (required.length === 0) return { passed: false, score: 0 }
    const hay = normalizedText(answer)
    const matched = required.filter(token => hay.includes(normalizedText(token)))
    const score = matched.length / required.length
    return { passed: matched.length === required.length, score }
  }

  if (kind === 'kicad-report') {
    const ercFixture = typeof data['ercFixture'] === 'string' ? data['ercFixture'] : ''
    const drcFixture = typeof data['drcFixture'] === 'string' ? data['drcFixture'] : ''
    const erc = parseKicadErcReport(await readFixtureText(ercFixture), settings.maxReportBytes)
    const drc = parseKicadDrcReport(await readFixtureText(drcFixture), settings.maxReportBytes)
    const clearance = drc.findings.find(finding => finding.rule === 'clearance')
    const parsed = extractJsonObject(answer)
    if (parsed === undefined || clearance === undefined) {
      return { passed: false, score: 0 }
    }
    const answerNets = [...stringArray(parsed['clearanceNets'])].sort()
    const expectedNets = [...clearance.nets].sort()
    const checks = [
      parsed['ercErrorCount'] === erc.errorCount,
      parsed['drcErrorCount'] === drc.errorCount,
      parsed['clearanceXMm'] === clearance.xMm,
      parsed['clearanceYMm'] === clearance.yMm,
      answerNets.length === expectedNets.length && answerNets.every((net, idx) => net === expectedNets[idx]),
    ]
    const hits = checks.filter(Boolean).length
    return { passed: hits === checks.length, score: hits / checks.length }
  }

  if (kind === 'waveform-setup-hold') {
    const vcdFixture = typeof data['vcdFixture'] === 'string' ? data['vcdFixture'] : ''
    const clockSignal = typeof data['clockSignal'] === 'string' ? data['clockSignal'] : ''
    const dataSignal = typeof data['dataSignal'] === 'string' ? data['dataSignal'] : ''
    const clockEdge = data['clockEdge'] === 'falling' ? 'falling' : 'rising'
    const requiredSetupPs = typeof data['requiredSetupPs'] === 'number' ? data['requiredSetupPs'] : 0
    const requiredHoldPs = typeof data['requiredHoldPs'] === 'number' ? data['requiredHoldPs'] : 0
    const trace = parseVcd(await readFixtureText(vcdFixture), vcdFixture, settings)
    const expected = measureSetupHold(trace, {
      clockSignal,
      dataSignal,
      clockEdge,
      requiredSetupPs,
      requiredHoldPs,
    })
    const firstViolation = expected.violations[0]
    const parsed = extractJsonObject(answer)
    if (parsed === undefined || firstViolation === undefined) {
      return { passed: false, score: 0 }
    }
    const checks = [
      parsed['violated'] === true,
      parsed['clockTimePs'] === firstViolation.clockTimePs,
      parsed['setupMarginPs'] === firstViolation.setupMarginPs,
    ]
    const hits = checks.filter(Boolean).length
    return { passed: hits === checks.length, score: hits / checks.length }
  }

  if (kind === 'datasheet-header') {
    const datasheetFixture = typeof data['datasheetFixture'] === 'string' ? data['datasheetFixture'] : ''
    const requiredDefines = stringArray(data['requiredDefines'])
    const spec = parseDatasheetMarkdown(await readFixtureText(datasheetFixture), {
      sourceFile: `eval/${datasheetFixture}`,
      maxReportBytes: settings.maxReportBytes,
    })
    // Ensure our reference generator itself satisfies the expected macros before grading the model answer.
    const referenceHeader = generateRegisterHeader(spec, { guardPrefix: settings.registerHeaderGuardPrefix })
    const checks = requiredDefines.filter(line => referenceHeader.includes(line))
    if (checks.length !== requiredDefines.length) {
      return { passed: false, score: 0 }
    }
    const matched = requiredDefines.filter(line => answer.includes(line))
    return {
      passed: matched.length === requiredDefines.length,
      score: requiredDefines.length === 0 ? 0 : matched.length / requiredDefines.length,
    }
  }

  const passed = answer.trim() === data['expected']
  return { passed, score: passed ? 1 : 0 }
}

function loadHardwareSuiteSync(): PackSuite {
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(readFileSync(fileURLToPath(MANIFEST_URL), 'utf8'))
  } catch (error: unknown) {
    throw new BenchError('Pack hardware eval/manifest.json could not be read or parsed.', 'BENCH_SUITE_INVALID', { cause: error })
  }
  const parsed = manifestSchema.safeParse(rawManifest)
  if (!parsed.success) {
    throw new BenchError('Pack hardware eval/manifest.json failed schema validation.', 'BENCH_SUITE_INVALID')
  }
  const manifest = parsed.data
  const tasksUrl = new URL(manifest.tasks, MANIFEST_URL)
  if (!tasksUrl.href.startsWith(new URL('.', MANIFEST_URL).href)) {
    throw new BenchError('Pack hardware tasks path escapes eval directory.', 'BENCH_SUITE_INVALID')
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
        throw new BenchError('Pack hardware eval/tasks.json must contain a JSON array.', 'BENCH_SUITE_INVALID')
      }
      const tasks = rawTasks as BenchTask[]
      return limit === undefined ? tasks : tasks.slice(0, limit)
    },
    grade: hardwarePackGrade,
    estimateCostUsd: tasks => tasks.length * manifest.costPerTaskUsd,
  }
}

/** The hardware pack evaluation suite, ready for `ctx.bench` registration. */
const hardwarePackSuite: PackSuite = loadHardwareSuiteSync()

export default hardwarePackSuite
