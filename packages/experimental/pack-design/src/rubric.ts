/**
 * Anchored design evaluation rubric and deterministic keyless grader combining W3C DTCG token validation,
 * WCAG 2.1 / APCA contrast verification, SVG craft inspection, and anchored rubric checks.
 * @module @moonweaveai/cantilune-experimental-pack-design/rubric
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { BenchTask } from '@moonweaveai/cantilune-experimental-bench'
import { z } from 'zod'
import { Config, resolveConfig, type WcagLevel } from './config.ts'
import { checkContrastBatch, type ContrastPairInput, type ContrastRole } from './contrast.ts'
import { PackDesignError } from './errors.ts'
import { checkSvgAsset } from './svg.ts'
import { parseDtcgJson } from './tokens.ts'

/** One anchored score example on a 1–5 design rubric dimension. */
export interface DesignRubricAnchor {
  /** Anchor score level (`1`, `3`, or `5`). */
  readonly score: 1 | 3 | 5
  /** Short label describing the quality tier. */
  readonly label: string
  /** Concrete observable criteria for this tier. */
  readonly criteria: readonly string[]
  /** Representative example artifact excerpt anchoring raters and automated graders. */
  readonly example: string
}

/** One dimension of the design evaluation rubric. */
export interface DesignRubricDimension {
  /** Machine-readable dimension id. */
  readonly id: 'token-validity' | 'contrast-accessibility' | 'svg-craft' | 'visual-hierarchy-spec'
  /** Display title. */
  readonly title: string
  /** Relative weight in `[0, 1]`. */
  readonly weight: number
  /** Human-rated quality anchors at scores 1, 3, and 5. */
  readonly anchors: readonly DesignRubricAnchor[]
}

/** Complete design evaluation rubric loaded from `eval/rubric.json`. */
export interface DesignRubric {
  readonly version: string
  readonly dimensions: readonly DesignRubricDimension[]
}

/** Outcome of one deterministic grading check inside {@link DesignGradeReport}. */
export interface DesignCheckVerdict {
  readonly check: string
  readonly passed: boolean
  readonly score: number
  readonly detail: string
}

/** Detailed deterministic grading result for one design evaluation task. */
export interface DesignGradeReport {
  /** True only when all required task checks pass and the aggregate score meets the task threshold. */
  readonly passed: boolean
  /** Aggregate score in `[0, 1]`. */
  readonly score: number
  /** Individual deterministic check verdicts. */
  readonly checks: readonly DesignCheckVerdict[]
}

const anchorSchema = z.strictObject({
  score: z.union([z.literal(1), z.literal(3), z.literal(5)]),
  label: z.string().min(1),
  criteria: z.array(z.string().min(1)).min(1),
  example: z.string().min(1),
})

const dimensionSchema = z.strictObject({
  id: z.union([
    z.literal('token-validity'),
    z.literal('contrast-accessibility'),
    z.literal('svg-craft'),
    z.literal('visual-hierarchy-spec'),
  ]),
  title: z.string().min(1),
  weight: z.number().min(0).max(1),
  anchors: z.array(anchorSchema).min(3),
})

const rubricSchema = z.strictObject({
  version: z.string().min(1),
  dimensions: z.array(dimensionSchema).min(1),
})

/** Default URL of the design pack's anchored rubric file. */
export const RUBRIC_URL = new URL('../eval/rubric.json', import.meta.url)

/**
 * Load and validate the anchored design rubric from JSON.
 * @param url - `file:` URL of `eval/rubric.json`; defaults to the pack's bundled rubric.
 * @returns validated {@link DesignRubric}.
 * @throws PackDesignError `DESIGN_EVAL_INVALID` when the rubric file is missing, invalid JSON, or fails schema validation.
 */
export function loadDesignRubric(url: URL = RUBRIC_URL): DesignRubric {
  let text: string
  try {
    text = readFileSync(fileURLToPath(url), 'utf8')
  } catch (error: unknown) {
    throw new PackDesignError('Design evaluation rubric file cannot be read.', 'DESIGN_EVAL_INVALID', { cause: error })
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error: unknown) {
    throw new PackDesignError('Design evaluation rubric file is not valid JSON.', 'DESIGN_EVAL_INVALID', { cause: error })
  }
  const parsed = rubricSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? 'schema mismatch'
    throw new PackDesignError(`Design evaluation rubric is invalid: ${issue}`, 'DESIGN_EVAL_INVALID')
  }
  return parsed.data
}

/**
 * Extract fenced code blocks matching a language tag (for example `json` or `svg`) from a markdown answer.
 * @param answer - raw agent answer text.
 * @param lang - language identifier (case-insensitive).
 * @returns extracted block bodies in appearance order.
 */
export function extractCodeBlocks(answer: string, lang: string): readonly string[] {
  const escaped = lang.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)
  const pattern = new RegExp(`\`\`\`${escaped}\\s*\\n([\\s\\S]*?)\`\`\``, 'giu')
  const blocks: string[] = []
  for (const match of answer.matchAll(pattern)) {
    const body = (match[1] ?? '').trim()
    if (body.length > 0) blocks.push(body)
  }
  return blocks
}

function findJsonPayload(answer: string): string | undefined {
  const fenced = extractCodeBlocks(answer, 'json')
  if (fenced.length > 0) return fenced[0]
  const trimmed = answer.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return trimmed
  return undefined
}

function findSvgPayloads(answer: string): readonly string[] {
  const fenced = extractCodeBlocks(answer, 'svg')
  if (fenced.length > 0) return fenced
  const matches = [...answer.matchAll(/<svg\b[\s\S]*?<\/svg>/giu)].map(match => match[0].trim())
  return matches
}

function parseIntData(data: Readonly<Record<string, string>> | undefined, key: string, fallback: number): number {
  const raw = data?.[key]
  if (raw === undefined) return fallback
  const num = Number.parseInt(raw, 10)
  return Number.isInteger(num) && num >= 0 ? num : fallback
}

function parseListData(data: Readonly<Record<string, string>> | undefined, key: string): readonly string[] {
  const raw = data?.[key]
  if (raw === undefined || raw.trim() === '') return []
  return raw.split(',').map(item => item.trim()).filter(item => item.length > 0)
}

function parseContrastPairsData(
  data: Readonly<Record<string, string>> | undefined,
  tokensByPath: ReadonlyMap<string, unknown>,
): readonly ContrastPairInput[] {
  const raw = data?.['contrastPairs']
  if (raw === undefined || raw.trim() === '') return []
  const pairs: ContrastPairInput[] = []
  for (const entry of raw.split(';')) {
    const trimmed = entry.trim()
    if (trimmed === '') continue
    const [pairSpec, roleSpec] = trimmed.split('|').map(part => part.trim())
    if (pairSpec === undefined) continue
    const [fgKey, bgKey] = pairSpec.split('/').map(part => part.trim())
    if (fgKey === undefined || bgKey === undefined) continue
    const fgValue = tokensByPath.get(fgKey)
    const bgValue = tokensByPath.get(bgKey)
    if (typeof fgValue === 'string' && typeof bgValue === 'string') {
      const role: ContrastRole = roleSpec === 'large-text' || roleSpec === 'ui-component' ? roleSpec : 'normal-text'
      pairs.push({ name: `${fgKey} on ${bgKey}`, foreground: fgValue, background: bgValue, role })
    }
  }
  return pairs
}

const DEFAULT_EVAL_CONFIG = resolveConfig(Config({}))

function gradeTokenCheck(task: Pick<BenchTask, 'data'>, answer: string): {
  readonly verdict: DesignCheckVerdict
  readonly tokensByPath: Map<string, unknown>
} {
  const tokensByPath = new Map<string, unknown>()
  const payload = findJsonPayload(answer)
  if (payload === undefined) {
    return {
      verdict: { check: 'dtcg-tokens', passed: false, score: 0, detail: 'No JSON DTCG token block found in answer.' },
      tokensByPath,
    }
  }
  try {
    const validation = parseDtcgJson(payload, DEFAULT_EVAL_CONFIG)
    for (const token of validation.tokens) tokensByPath.set(token.path, token.value)
    const minTokens = parseIntData(task.data, 'minTokens', 1)
    const minAliases = parseIntData(task.data, 'minAliases', 0)
    const requiredTokens = parseListData(task.data, 'requiredTokens')
    const missingRequired = requiredTokens.filter(path => !tokensByPath.has(path))

    const failures: string[] = []
    if (!validation.valid) failures.push(`${String(validation.issues.length)} DTCG validation issue(s)`)
    if (validation.stats.total < minTokens) {
      failures.push(`found ${String(validation.stats.total)} tokens, expected at least ${String(minTokens)}`)
    }
    if (validation.stats.aliases < minAliases) {
      failures.push(`found ${String(validation.stats.aliases)} aliases, expected at least ${String(minAliases)}`)
    }
    if (missingRequired.length > 0) {
      failures.push(`missing required tokens: ${missingRequired.join(', ')}`)
    }
    const passed = failures.length === 0
    return {
      verdict: {
        check: 'dtcg-tokens',
        passed,
        score: passed ? 1 : (validation.valid ? 0.5 : 0),
        detail: passed
          ? `Valid DTCG document with ${String(validation.stats.total)} tokens and ${String(validation.stats.aliases)} aliases.`
          : `DTCG check failed: ${failures.join('; ')}.`,
      },
      tokensByPath,
    }
  } catch (error: unknown) {
    return {
      verdict: {
        check: 'dtcg-tokens',
        passed: false,
        score: 0,
        detail: error instanceof Error ? error.message : 'DTCG JSON could not be parsed.',
      },
      tokensByPath,
    }
  }
}

function gradeContrastCheck(
  task: Pick<BenchTask, 'data'>,
  tokensByPath: ReadonlyMap<string, unknown>,
): DesignCheckVerdict {
  const expectedSpec = task.data?.['contrastPairs'] ?? ''
  const expectedCount = expectedSpec.split(';').map(part => part.trim()).filter(Boolean).length
  const pairs = parseContrastPairsData(task.data, tokensByPath)
  if (pairs.length < expectedCount || pairs.length === 0) {
    return {
      check: 'wcag-apca-contrast',
      passed: false,
      score: 0,
      detail: `Resolved only ${String(pairs.length)} of ${String(expectedCount)} required token color pairs for contrast checking.`,
    }
  }
  const level: WcagLevel = task.data?.['wcagLevel'] === 'AAA' ? 'AAA' : 'AA'
  try {
    const batch = checkContrastBatch(pairs, {
      wcagLevel: level,
      minApcaBodyLc: DEFAULT_EVAL_CONFIG.minApcaBodyLc,
      minApcaLargeLc: DEFAULT_EVAL_CONFIG.minApcaLargeLc,
    })
    const score = batch.total === 0 ? 0 : (batch.total - batch.failedCount) / batch.total
    return {
      check: 'wcag-apca-contrast',
      passed: batch.passed,
      score: Math.round(score * 1000) / 1000,
      detail: batch.passed
        ? `All ${String(batch.total)} color pairs passed WCAG ${level} and APCA thresholds.`
        : `${String(batch.failedCount)} of ${String(batch.total)} pairs failed: ${batch.failures.map(item => `${item.name} (${item.failureReason ?? 'failed'})`).join('; ')}.`,
    }
  } catch (error: unknown) {
    return {
      check: 'wcag-apca-contrast',
      passed: false,
      score: 0,
      detail: error instanceof Error ? error.message : 'Contrast evaluation failed on invalid color.',
    }
  }
}

function gradeSvgCheck(task: Pick<BenchTask, 'data'>, answer: string): DesignCheckVerdict {
  const svgs = findSvgPayloads(answer)
  const minIcons = parseIntData(task.data, 'minSvgCount', 1)
  if (svgs.length < minIcons) {
    return {
      check: 'svg-hygiene',
      passed: false,
      score: 0,
      detail: `Found ${String(svgs.length)} SVG block(s), expected at least ${String(minIcons)}.`,
    }
  }
  const requireCurrentColor = task.data?.['requireCurrentColor'] === 'true'
  const expectedViewBox = task.data?.['expectedViewBox']
  let validCount = 0
  const failures: string[] = []
  for (let index = 0; index < svgs.length; index += 1) {
    const result = checkSvgAsset(svgs[index] as string, {
      maxSvgBytes: DEFAULT_EVAL_CONFIG.maxSvgBytes,
      maxSvgElements: DEFAULT_EVAL_CONFIG.maxSvgElements,
      requireCurrentColor,
      expectedViewBox,
    })
    const hasMetadataWarning = result.metrics.hasEditorMetadata
    if (result.valid && !hasMetadataWarning) {
      validCount += 1
    } else {
      const codes = result.issues.map(issue => issue.code).join(', ')
      failures.push(`svg[${String(index)}]: ${codes}`)
    }
  }
  const passed = failures.length === 0
  const score = Math.round((validCount / svgs.length) * 1000) / 1000
  return {
    check: 'svg-hygiene',
    passed,
    score,
    detail: passed
      ? `All ${String(svgs.length)} SVG assets passed viewBox, security, and SVGO hygiene checks.`
      : `SVG hygiene failed: ${failures.join('; ')}.`,
  }
}

function gradeRubricSections(task: Pick<BenchTask, 'data'>, answer: string): DesignCheckVerdict {
  const required = parseListData(task.data, 'requiredSections')
  const lower = answer.toLowerCase()
  const matched = required.filter(keyword => lower.includes(keyword.toLowerCase()))
  const missing = required.filter(keyword => !lower.includes(keyword.toLowerCase()))
  const passed = missing.length === 0
  const score = required.length === 0 ? 1 : Math.round((matched.length / required.length) * 1000) / 1000
  return {
    check: 'rubric-sections',
    passed,
    score,
    detail: passed
      ? `Answer covers all ${String(required.length)} anchored rubric sections.`
      : `Missing required rubric sections: ${missing.join(', ')}.`,
  }
}

/**
 * Grade a design pack task answer deterministically without calling an external LLM.
 * Inspects task metadata (`kind`, `minTokens`, `minAliases`, `requiredTokens`, `contrastPairs`,
 * `wcagLevel`, `minSvgCount`, `expectedViewBox`, `requireCurrentColor`, `requiredSections`, `expected`)
 * and runs the pack's real DTCG, WCAG/APCA, and SVG checkers.
 * @param task - benchmark task declaration with `data`.
 * @param answer - raw agent answer string.
 * @returns deterministic {@link DesignGradeReport} with per-check verdicts and aggregate score in `[0, 1]`.
 */
export function gradeDesignAnswer(task: Pick<BenchTask, 'id' | 'data'>, answer: string): DesignGradeReport {
  const kind = task.data?.['kind'] ?? 'exact'
  const checks: DesignCheckVerdict[] = []

  if (kind === 'exact') {
    const expected = task.data?.['expected'] ?? ''
    const passed = answer.trim() === expected
    checks.push({
      check: 'exact-answer',
      passed,
      score: passed ? 1 : 0,
      detail: passed ? 'Answer matched expected string.' : 'Answer did not match expected string.',
    })
  } else {
    let tokensByPath: ReadonlyMap<string, unknown> = new Map()
    if (kind === 'tokens-and-contrast' || kind === 'prototype-rubric' || kind === 'slide-tokens') {
      const tokenOutcome = gradeTokenCheck(task, answer)
      checks.push(tokenOutcome.verdict)
      tokensByPath = tokenOutcome.tokensByPath
    }
    if (task.data?.['contrastPairs'] !== undefined) {
      checks.push(gradeContrastCheck(task, tokensByPath))
    }
    if (kind === 'svg-icons' || task.data?.['minSvgCount'] !== undefined) {
      checks.push(gradeSvgCheck(task, answer))
    }
    if (task.data?.['requiredSections'] !== undefined) {
      checks.push(gradeRubricSections(task, answer))
    }
  }

  if (checks.length === 0) {
    return { passed: false, score: 0, checks: [{ check: 'unknown-kind', passed: false, score: 0, detail: `Unsupported design task kind "${kind}".` }] }
  }

  const totalScore = checks.reduce((sum, item) => sum + item.score, 0) / checks.length
  const roundedScore = Math.round(totalScore * 1000) / 1000
  const passed = checks.every(item => item.passed)
  return { passed, score: roundedScore, checks }
}
