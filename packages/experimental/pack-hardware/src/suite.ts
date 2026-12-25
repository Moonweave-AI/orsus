/**
 * Evaluation suite of the hardware pack, loaded by `bench` from `eval/manifest.json` without
 * module-scope `await`. Covers VerilogEval/RTLLM RTL checks, EmbedGym-style firmware checks,
 * KiCad ERC/DRC coordinate triage, seeded waveform setup-time violation detection, and datasheet
 * C register header generation.
 * @module @moonweaveai/orsus-experimental-pack-hardware/suite
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import {
  BenchError,
  loadBundledPackSuite,
  packTaskAnswer,
  parseAnswerJsonObject,
  type Grade,
  type PackAnswerInput,
  type PackSuite,
} from '@moonweaveai/orsus-experimental-bench'
import { Config, resolveConfig } from './config.ts'
import { generateRegisterHeader } from './datasheet/header.ts'
import { parseDatasheetMarkdown } from './datasheet/parse.ts'
import { parseKicadDrcReport, parseKicadErcReport } from './kicad/report.ts'
import { measureSetupHold } from './waveform/analysis.ts'
import { parseVcd } from './waveform/vcd.ts'

const MANIFEST_URL = new URL('../eval/manifest.json', import.meta.url)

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
export async function hardwarePackGrade(input: PackAnswerInput): Promise<Grade> {
  const { data, answer } = packTaskAnswer(input)
  const kind = data['kind']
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
    const parsed = parseAnswerJsonObject(answer)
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
    const parsed = parseAnswerJsonObject(answer)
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

/** The hardware pack evaluation suite, ready for `ctx.bench` registration. */
const hardwarePackSuite: PackSuite = loadBundledPackSuite({
  pack: 'hardware',
  manifest: MANIFEST_URL,
  grade: hardwarePackGrade,
})

export default hardwarePackSuite
