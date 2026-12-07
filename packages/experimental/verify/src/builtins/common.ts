/**
 * Helpers shared by the built-in verifiers: artifact fields, findings, and text inputs.
 * @module @moonweaveai/cantilune-experimental-verify/builtins/common
 */

import { z } from 'zod'
import type { Finding, Verdict, VerifierRuntime } from '../types.ts'

function isRelativeLabel(value: string): boolean {
  if (value.startsWith('/') || value.includes('\\') || /^[A-Za-z]:/.test(value)) return false
  if (value.split('/').includes('..')) return false
  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) <= 0x1f) return false
  }
  return true
}

/** Path relative to the working directory, with `/` separators and no `..` segment. */
export const relativePath = z.string().min(1).max(1024).refine(isRelativeLabel, 'must be a relative path with / separators and no .. segment')

/** Text to check, either read from a file in the environment or given inline under a relative label. */
export const textInput = z.union([
  z.object({ path: relativePath }).strict(),
  z.object({ text: z.string(), label: relativePath }).strict(),
])

/** One resolved text input. */
export interface LoadedText {
  /** Relative label of the text. */
  readonly label: string
  /** Text content. */
  readonly text: string
}

/**
 * Resolve a text input to its content.
 * @param input - file path or inline text.
 * @param runtime - supplies the file reader.
 * @returns label and content.
 * @throws VerifyError `VERIFY_FILE_UNREADABLE` when a named file cannot be read.
 */
export async function loadText(input: z.infer<typeof textInput>, runtime: VerifierRuntime): Promise<LoadedText> {
  if ('text' in input) return { label: input.label, text: input.text }
  return { label: input.path, text: await runtime.files.readText(input.path, runtime.options.cwd, runtime.signal) }
}

/**
 * Text of one capture group.
 * @param match - regular expression match.
 * @param index - group number; every call site names a group that takes part in each match of its pattern.
 * @returns the group text.
 */
export function group(match: RegExpExecArray, index: number): string {
  /* v8 ignore next -- a group named by a call site takes part in every match of its pattern. */
  return match[index] ?? ''
}

const ABSOLUTE_PATH = /(?:[A-Za-z]:\\|\/)(?:[^\s:'"()<>]+[\\/])+[^\s:'"()<>]*/g

/**
 * Replace absolute paths in tool output so a finding never carries an environment path.
 * @param text - tool output.
 * @returns the text with each absolute path replaced by `<path>`.
 */
export function scrubPaths(text: string): string {
  return text.replace(ABSOLUTE_PATH, '<path>')
}

/**
 * Cut text to a length, marking the cut.
 * @param text - text to bound.
 * @param max - longest result length in UTF-16 code units.
 * @returns the text, or its first `max - 1` units followed by an ellipsis.
 */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** Collects findings up to a bound and summarizes the rest in one final finding. */
export class FindingCollector {
  private readonly kept: Finding[] = []
  private total = 0

  /**
   * @param max - most findings the collector lists, including its summary.
   */
  constructor(private readonly max: number) {}

  /**
   * Record one finding.
   * @param finding - observation to keep while the bound allows.
   */
  add(finding: Finding): void {
    this.total += 1
    if (this.kept.length < this.max) this.kept.push(finding)
  }

  /**
   * Whether any finding was recorded.
   * @returns `true` when at least one was added.
   */
  get any(): boolean {
    return this.total > 0
  }

  /**
   * List the findings.
   * @returns every finding when they fit, otherwise the first ones followed by a summary of the omitted count.
   */
  list(): readonly Finding[] {
    if (this.total <= this.max) return this.kept
    const shown = this.kept.slice(0, this.max - 1)
    return [...shown, { code: 'FINDINGS_OMITTED', message: `${this.total - shown.length} more findings were omitted` }]
  }
}

/**
 * Verdict of a deterministic check: supported without findings, contradicted with them.
 * @param findings - observations collected by the check.
 * @param subject - checked content to hash as the claim's source.
 * @returns the verdict with confidence `1`.
 */
export function deterministicVerdict(findings: FindingCollector, subject: Verdict['subject']): Verdict {
  return { status: findings.any ? 'contradicted' : 'supported', confidence: 1, findings: findings.list(), subject }
}
