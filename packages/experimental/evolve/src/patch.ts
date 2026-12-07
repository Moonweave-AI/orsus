/**
 * Deterministic candidate patch application supporting unified diffs and full-file replacements
 * under a strict byte bound.
 * @module @moonweaveai/cantilune-experimental-evolve/patch
 */

import { EvolveError } from './errors.ts'
import type { PatchKind } from './ports.ts'

interface Hunk {
  readonly oldStart: number
  readonly oldCount: number
  readonly newStart: number
  readonly newCount: number
  readonly lines: readonly string[]
}

const HUNK_HEADER_PATTERN = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

function splitLinesPreservingNewline(text: string): { lines: string[]; trailingNewline: boolean } {
  if (text.length === 0) return { lines: [], trailingNewline: false }
  const trailingNewline = text.endsWith('\n')
  const normalized = trailingNewline ? text.slice(0, -1) : text
  return { lines: normalized.split('\n'), trailingNewline }
}

function parseUnifiedDiff(diffText: string): readonly Hunk[] {
  const rawLines = diffText.replace(/\r\n/g, '\n').split('\n')
  const hunks: Hunk[] = []
  let index = 0

  while (index < rawLines.length) {
    const line = rawLines[index] ?? ''
    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('diff ') || line.startsWith('index ')) {
      index += 1
      continue
    }
    const header = HUNK_HEADER_PATTERN.exec(line)
    if (header === null) {
      if (line.trim().length === 0) {
        index += 1
        continue
      }
      throw new EvolveError(`unexpected line outside unified diff hunk: "${line.slice(0, 80)}"`, 'EVOLVE_PATCH_FAILED')
    }

    const oldStart = Number(header[1])
    const oldCount = header[2] === undefined ? 1 : Number(header[2])
    const newStart = Number(header[3])
    const newCount = header[4] === undefined ? 1 : Number(header[4])
    index += 1

    const hunkLines: string[] = []
    let seenOld = 0
    let seenNew = 0
    while (index < rawLines.length && (seenOld < oldCount || seenNew < newCount)) {
      const current = rawLines[index] ?? ''
      if (current === '\\ No newline at end of file') {
        index += 1
        continue
      }
      const prefix = current[0]
      if (prefix === ' ') {
        seenOld += 1
        seenNew += 1
        hunkLines.push(current)
      } else if (prefix === '-') {
        seenOld += 1
        hunkLines.push(current)
      } else if (prefix === '+') {
        seenNew += 1
        hunkLines.push(current)
      } else {
        throw new EvolveError('malformed line inside unified diff hunk', 'EVOLVE_PATCH_FAILED')
      }
      index += 1
    }

    if (seenOld !== oldCount || seenNew !== newCount) {
      throw new EvolveError('unified diff hunk line counts do not match its header', 'EVOLVE_PATCH_FAILED')
    }
    hunks.push({ oldStart, oldCount, newStart, newCount, lines: hunkLines })
  }

  if (hunks.length === 0) {
    throw new EvolveError('unified diff contains no hunks', 'EVOLVE_PATCH_FAILED')
  }
  return hunks
}

/**
 * Apply a candidate patch (unified diff or full replacement) to a parent source string.
 * @param parentSource - complete parent file content.
 * @param patch - proposed patch text.
 * @param patchKind - `'unified-diff'` or `'full'`.
 * @param maxDiffBytes - inclusive UTF-8 byte cap for `patch`.
 * @returns materialized candidate file content.
 * @throws EvolveError `EVOLVE_PATCH_FAILED` when the patch exceeds `maxDiffBytes`, is malformed, or does not match `parentSource`.
 */
export function applyCandidatePatch(
  parentSource: string,
  patch: string,
  patchKind: PatchKind,
  maxDiffBytes: number,
): string {
  const bytes = Buffer.byteLength(patch, 'utf8')
  if (bytes === 0 || bytes > maxDiffBytes) {
    throw new EvolveError(`candidate patch size ${bytes} bytes is outside (0, ${maxDiffBytes}]`, 'EVOLVE_PATCH_FAILED')
  }
  if (patchKind === 'full') return patch

  const normalizedParent = parentSource.replace(/\r\n/g, '\n')
  const { lines: sourceLines, trailingNewline } = splitLinesPreservingNewline(normalizedParent)
  const hunks = parseUnifiedDiff(patch)
  const output: string[] = []
  let sourceCursor = 0

  for (const hunk of hunks) {
    const targetIndex = hunk.oldStart === 0 ? 0 : hunk.oldStart - 1
    if (targetIndex < sourceCursor || targetIndex > sourceLines.length) {
      throw new EvolveError(`unified diff hunk line ${hunk.oldStart} is out of range`, 'EVOLVE_PATCH_FAILED')
    }
    while (sourceCursor < targetIndex) {
      const copied = sourceLines[sourceCursor]
      if (copied !== undefined) output.push(copied)
      sourceCursor += 1
    }
    for (const hunkLine of hunk.lines) {
      const prefix = hunkLine[0]
      const body = hunkLine.slice(1)
      if (prefix === ' ') {
        if (sourceCursor >= sourceLines.length || sourceLines[sourceCursor] !== body) {
          throw new EvolveError(`unified diff context mismatch at line ${sourceCursor + 1}`, 'EVOLVE_PATCH_FAILED')
        }
        output.push(body)
        sourceCursor += 1
      } else if (prefix === '-') {
        if (sourceCursor >= sourceLines.length || sourceLines[sourceCursor] !== body) {
          throw new EvolveError(`unified diff deletion mismatch at line ${sourceCursor + 1}`, 'EVOLVE_PATCH_FAILED')
        }
        sourceCursor += 1
      } else if (prefix === '+') {
        output.push(body)
      }
    }
  }

  while (sourceCursor < sourceLines.length) {
    const remaining = sourceLines[sourceCursor]
    if (remaining !== undefined) output.push(remaining)
    sourceCursor += 1
  }

  return trailingNewline || output.length > 0 ? `${output.join('\n')}${trailingNewline ? '\n' : ''}` : ''
}
