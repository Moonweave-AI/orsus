/**
 * Deterministic keyless grader for the systems pack evaluation suite: grades SWE-bench Verified style unified-diff
 * patch tasks, OpenTofu/Terraform IaC plan correctness checks, and OpenTelemetry trace incident analysis tasks.
 * @module @moonweaveai/cantilune-experimental-pack-systems/eval/grader
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { BenchTask, Grade, GradeInput } from '@moonweaveai/cantilune-experimental-bench'
import { Config, resolveConfig } from '../config.ts'
import { PackSystemsError } from '../errors.ts'
import { reviewIacPlan } from '../iac/analyzer.ts'
import { analyzeTraces } from '../traces/analyzer.ts'

/** Supported evaluation task categories in `eval/tasks.json`. */
export type SystemsEvalTaskKind = 'swe-patch' | 'iac-plan-review' | 'trace-incident'

/** Result of applying a unified diff to an original fixture text. */
export interface PatchApplyResult {
  /** Whether the diff parsed, targeted the expected file, and every hunk matched cleanly. */
  readonly ok: boolean
  /** Patched text when `ok` is true. */
  readonly patched?: string | undefined
  /** Failure reason when `ok` is false. */
  readonly reason?: string | undefined
}

const DEFAULT_CONFIG = resolveConfig(Config({}))

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractCodeBlock(answer: string, languages: readonly string[]): string {
  const langGroup = languages.join('|')
  const fenced = new RegExp(`\`\`\`(?:${langGroup})?\\s*\\n([\\s\\S]*?)\\n\`\`\``, 'iu').exec(answer)
  if (fenced?.[1] !== undefined) return fenced[1]
  return answer.trim()
}

/**
 * Apply a single-file unified diff patch cleanly onto an original source string.
 * @param original - original fixture file text.
 * @param diffText - unified diff text (with or without markdown fences).
 * @param expectedTarget - expected filename suffix in `---` / `+++` headers.
 * @returns patch application outcome with the patched text on success.
 */
export function applyUnifiedDiff(original: string, diffText: string, expectedTarget: string): PatchApplyResult {
  const raw = extractCodeBlock(diffText, ['diff', 'patch'])
  const lines = raw.replaceAll('\r\n', '\n').split('\n')

  const headerIndex = lines.findIndex(line => line.startsWith('--- '))
  if (headerIndex < 0) return { ok: false, reason: 'missing unified diff --- header' }
  const oldHeader = lines[headerIndex] ?? ''
  const newHeader = lines[headerIndex + 1] ?? ''
  if (!newHeader.startsWith('+++ ')) return { ok: false, reason: 'missing unified diff +++ header' }

  const normalizeHeaderPath = (header: string): string => header.slice(4).trim().split('\t')[0]?.replace(/^[ab]\//u, '') ?? ''
  const oldPath = normalizeHeaderPath(oldHeader)
  const newPath = normalizeHeaderPath(newHeader)
  if (!oldPath.endsWith(expectedTarget) || !newPath.endsWith(expectedTarget)) {
    return { ok: false, reason: `diff targets "${oldPath}" -> "${newPath}", expected "${expectedTarget}"` }
  }

  const origLines = original.replaceAll('\r\n', '\n').split('\n')
  if (origLines[origLines.length - 1] === '') origLines.pop()

  const outLines: string[] = []
  let origCursor = 0
  let index = headerIndex + 2
  let hunkCount = 0

  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim() === '') {
      index += 1
      continue
    }
    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line)
    if (hunkMatch === null) {
      return { ok: false, reason: `unexpected line outside hunk: "${line}"` }
    }
    hunkCount += 1
    const startLine = Number(hunkMatch[1])
    if (!Number.isInteger(startLine) || startLine < 1) {
      return { ok: false, reason: `invalid hunk start line: ${hunkMatch[1] ?? ''}` }
    }
    const targetCursor = startLine - 1
    if (targetCursor < origCursor || targetCursor > origLines.length) {
      return { ok: false, reason: `hunk starts at line ${String(startLine)}, out of bounds for cursor ${String(origCursor + 1)}` }
    }
    while (origCursor < targetCursor) {
      outLines.push(origLines[origCursor] ?? '')
      origCursor += 1
    }
    index += 1
    while (index < lines.length && !(lines[index] ?? '').startsWith('@@ ')) {
      const hLine = lines[index] ?? ''
      if (hLine.startsWith('\\ No newline at end of file')) {
        index += 1
        continue
      }
      const prefix = hLine[0]
      const body = hLine.slice(1)
      if (prefix === ' ') {
        if (origLines[origCursor] !== body) {
          return { ok: false, reason: `context mismatch at line ${String(origCursor + 1)}` }
        }
        outLines.push(body)
        origCursor += 1
      } else if (prefix === '-') {
        if (origLines[origCursor] !== body) {
          return { ok: false, reason: `deletion mismatch at line ${String(origCursor + 1)}` }
        }
        origCursor += 1
      } else if (prefix === '+') {
        outLines.push(body)
      } else if (hLine === '' && index === lines.length - 1) {
        break
      } else {
        return { ok: false, reason: `malformed hunk line: "${hLine}"` }
      }
      index += 1
    }
  }

  if (hunkCount === 0) return { ok: false, reason: 'diff contained no hunks' }
  while (origCursor < origLines.length) {
    outLines.push(origLines[origCursor] ?? '')
    origCursor += 1
  }
  return { ok: true, patched: `${outLines.join('\n')}\n` }
}

async function readFixture(evalDirUrl: URL, relativeFixture: string): Promise<string> {
  const url = new URL(relativeFixture, evalDirUrl)
  if (!url.href.startsWith(evalDirUrl.href)) {
    throw new PackSystemsError(`Eval fixture path "${relativeFixture}" escapes eval directory.`, 'SYSTEMS_EVAL_INVALID')
  }
  return readFile(fileURLToPath(url), 'utf8')
}

function parseJsonAnswer(answer: string): Record<string, unknown> | undefined {
  const candidate = extractCodeBlock(answer, ['json'])
  try {
    const parsed: unknown = JSON.parse(candidate)
    return isRecord(parsed) ? parsed : undefined
  } catch (_error: unknown) {
    // Unparseable answer is scored as a failing grade by the caller.
    return undefined
  }
}

function gradeSwePatch(original: string, data: Readonly<Record<string, string>>, answer: string): Grade {
  const targetFile = data['targetFile'] ?? ''
  const applied = applyUnifiedDiff(original, answer, targetFile)
  if (!applied.ok || applied.patched === undefined) return { passed: false, score: 0 }

  const mustContain = (data['mustContain'] ?? '').split('|').map(item => item.trim()).filter(Boolean)
  const mustNotContain = (data['mustNotContain'] ?? '').split('|').map(item => item.trim()).filter(Boolean)
  const totalChecks = 1 + mustContain.length + mustNotContain.length
  let passedChecks = 1

  for (const token of mustContain) {
    if (applied.patched.includes(token)) passedChecks += 1
  }
  for (const forbidden of mustNotContain) {
    if (!applied.patched.includes(forbidden)) passedChecks += 1
  }
  const score = Math.round((passedChecks / totalChecks) * 1000) / 1000
  return { passed: passedChecks === totalChecks, score }
}

function gradeIacPlanReview(planJson: string, answer: string): Grade {
  const expected = reviewIacPlan(planJson, DEFAULT_CONFIG)
  const parsed = parseJsonAnswer(answer)
  if (parsed === undefined) return { passed: false, score: 0 }

  const reportedPassed = typeof parsed['passed'] === 'boolean'
    ? parsed['passed']
    : isRecord(parsed['summary']) && typeof parsed['summary']['passed'] === 'boolean'
      ? parsed['summary']['passed']
      : undefined
  const verdictOk = reportedPassed === expected.summary.passed

  const reportedRules = new Set<string>()
  const reportedAddresses = new Set<string>()
  if (Array.isArray(parsed['findings'])) {
    for (const item of parsed['findings']) {
      if (!isRecord(item)) continue
      if (typeof item['rule'] === 'string') reportedRules.add(item['rule'])
      if (typeof item['address'] === 'string') reportedAddresses.add(item['address'])
    }
  }
  if (Array.isArray(parsed['rules'])) {
    for (const rule of parsed['rules']) {
      if (typeof rule === 'string') reportedRules.add(rule)
    }
  }
  if (Array.isArray(parsed['addresses'])) {
    for (const address of parsed['addresses']) {
      if (typeof address === 'string') reportedAddresses.add(address)
    }
  }

  const expectedRules = [...new Set(expected.findings.map(finding => finding.rule))]
  const expectedAddresses = [...new Set(expected.findings.map(finding => finding.address))]

  const ruleRecall = expectedRules.length === 0
    ? (reportedRules.size === 0 ? 1 : 0)
    : expectedRules.filter(rule => reportedRules.has(rule)).length / expectedRules.length
  const addressRecall = expectedAddresses.length === 0
    ? (reportedAddresses.size === 0 ? 1 : 0)
    : expectedAddresses.filter(address => reportedAddresses.has(address)).length / expectedAddresses.length

  const score = Math.round(((verdictOk ? 0.4 : 0) + ruleRecall * 0.4 + addressRecall * 0.2) * 1000) / 1000
  const passed = verdictOk && ruleRecall === 1 && addressRecall === 1
  return { passed, score }
}

function gradeTraceIncident(traceJson: string, answer: string): Grade {
  const expected = analyzeTraces(traceJson, DEFAULT_CONFIG)
  const parsed = parseJsonAnswer(answer)
  if (parsed === undefined) return { passed: false, score: 0 }

  const primary = expected.rootCauses[0]
  let reportedService: string | undefined = typeof parsed['rootCauseService'] === 'string' ? parsed['rootCauseService'] : undefined
  let reportedOperation: string | undefined = typeof parsed['rootCauseOperation'] === 'string' ? parsed['rootCauseOperation'] : undefined
  if (Array.isArray(parsed['rootCauses']) && isRecord(parsed['rootCauses'][0])) {
    const first = parsed['rootCauses'][0]
    if (typeof first['service'] === 'string') reportedService ??= first['service']
    if (typeof first['operation'] === 'string') reportedOperation ??= first['operation']
  }

  const hasCascadeExpected = expected.cascades.length > 0
  const hasStormExpected = expected.retryStorms.length > 0
  const reportedCascade = typeof parsed['hasErrorCascade'] === 'boolean'
    ? parsed['hasErrorCascade']
    : typeof parsed['cascadeCount'] === 'number'
      ? parsed['cascadeCount'] > 0
      : Array.isArray(parsed['cascades'])
        ? parsed['cascades'].length > 0
        : undefined
  const reportedStorm = typeof parsed['hasRetryStorm'] === 'boolean'
    ? parsed['hasRetryStorm']
    : typeof parsed['retryStormCount'] === 'number'
      ? parsed['retryStormCount'] > 0
      : Array.isArray(parsed['retryStorms'])
        ? parsed['retryStorms'].length > 0
        : undefined

  let checksPassed = 0
  const totalChecks = 4
  if (primary === undefined || reportedService === primary.service) checksPassed += 1
  if (primary === undefined || reportedOperation === primary.operation) checksPassed += 1
  if (reportedCascade === hasCascadeExpected) checksPassed += 1
  if (reportedStorm === hasStormExpected) checksPassed += 1

  return {
    passed: checksPassed === totalChecks,
    score: Math.round((checksPassed / totalChecks) * 1000) / 1000,
  }
}

/**
 * Grade one systems-pack evaluation task deterministically without any model call or external network access.
 * @param input - task context (providing `task.data`) and transcript answer.
 * @param evalDirUrl - base `file:` URL of the pack's `eval/` directory.
 * @returns passing verdict and normalized score in `[0, 1]`.
 * @throws PackSystemsError `SYSTEMS_EVAL_INVALID` when task metadata lacks a valid `kind` or `fixture`.
 */
export async function gradeSystemsTask(
  input: {
    readonly context: { readonly task: Pick<BenchTask, 'id' | 'data'> }
    readonly transcript: Pick<GradeInput['transcript'], 'answer'>
  },
  evalDirUrl: URL,
): Promise<Grade> {
  const data = input.context.task.data
  const kind = data?.['kind']
  const fixture = data?.['fixture']
  if (data === undefined || kind === undefined || fixture === undefined) {
    throw new PackSystemsError(`Task "${input.context.task.id}" is missing required eval data (kind, fixture).`, 'SYSTEMS_EVAL_INVALID')
  }
  const content = await readFixture(evalDirUrl, fixture)
  switch (kind) {
    case 'swe-patch':
      return gradeSwePatch(content, data, input.transcript.answer)
    case 'iac-plan-review':
      return gradeIacPlanReview(content, input.transcript.answer)
    case 'trace-incident':
      return gradeTraceIncident(content, input.transcript.answer)
    default:
      throw new PackSystemsError(`Task "${input.context.task.id}" has unsupported kind "${kind}".`, 'SYSTEMS_EVAL_INVALID')
  }
}
