/**
 * Row model of the Changes view: which rows each file has, how high they are, and which of them are on screen, so a
 * large difference draws only what is visible.
 */
import {
  hunkHeader, hunkRows, renderedHunks, splitRows, type DiffRow, type FileDiffHunk, type SplitRow,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { DiffSide, ReviewFile, ReviewThread } from '@moonweaveai/orsus-experimental-code-review/types'

/** Height of one unwrapped line, in pixels; wrapped lines are measured. */
export const LINE_HEIGHT = 22
/** Height of a file's header row. */
export const HEADER_HEIGHT = 44
/** Space between two files. */
export const FILE_GAP = 16
/** Pixels drawn above and below the visible part. */
export const OVERSCAN = 600
/** A file with more hunk or changed lines than this starts folded. */
export const LARGE_FILE_LINES = 500
/** Maximum characters drawn on one diff line before clipping. */
export const MAX_DIFF_LINE_CHARS = 4000

/** A line or range the member is writing about. */
export interface CommentTarget {
  readonly path: string
  readonly side: DiffSide
  readonly line: number
  readonly startLine?: number | undefined
}

/** One row under a file header. */
export type FileRow =
  | { readonly type: 'hunk'; readonly id: string; readonly hunk: number; readonly text: string }
  | { readonly type: 'line'; readonly id: string; readonly hunk: number; readonly row: DiffRow }
  | { readonly type: 'pair'; readonly id: string; readonly hunk: number; readonly row: SplitRow }
  | { readonly type: 'thread'; readonly id: string; readonly thread: ReviewThread }
  | { readonly type: 'composer'; readonly id: string; readonly target: CommentTarget }
  | { readonly type: 'note'; readonly id: string; readonly note: 'binary' | 'oversized' | 'empty' | 'truncated' }

/**
 * Count the total lines across all text hunks of one file.
 * @param file - the changed file.
 * @returns total hunk line count, or `0` for non-text comparisons.
 */
export function hunkLineCount(file: ReviewFile): number {
  if (file.diff.kind !== 'text') return 0
  return file.diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0)
}

function clipDiffLine(line: string): string {
  const limit = MAX_DIFF_LINE_CHARS + 1
  return line.length <= limit ? line : `${line.slice(0, limit)}…`
}

/**
 * Cap total hunk lines at `MAX_RENDERED_LINES` and clip overlong lines per row.
 * @param hunks - served hunks of a text diff.
 * @returns bounded hunks and whether lines were truncated.
 */
export function preparedHunks(hunks: readonly FileDiffHunk[]): {
  readonly hunks: readonly FileDiffHunk[]
  readonly truncated: boolean
} {
  const { hunks: capped, truncated } = renderedHunks(hunks)
  const clipped = capped.map(hunk => (
    hunk.lines.some(line => line.length > MAX_DIFF_LINE_CHARS + 1)
      ? { ...hunk, lines: hunk.lines.map(clipDiffLine) }
      : hunk
  ))
  return { hunks: clipped, truncated }
}

/**
 * Where a comment on this line belongs: additions and context lines on the new side, deletions on the old side.
 * @param row - a numbered line.
 * @returns side and number.
 */
export function anchorOf(row: DiffRow): { side: DiffSide; line: number } {
  return row.kind === 'del' ? { side: 'old', line: row.old as number } : { side: 'new', line: row.new as number }
}

/**
 * The anchors of one drawn row, either side of a pair.
 * @param row - a line or pair row.
 * @returns zero to two anchors.
 */
export function rowAnchors(row: FileRow): readonly { side: DiffSide; line: number }[] {
  if (row.type === 'line') {
    const own = anchorOf(row.row)
    return row.row.kind === 'context' ? [own, { side: 'old', line: row.row.old as number }] : [own]
  }
  if (row.type !== 'pair') return []
  return [
    ...row.row.left === undefined ? [] : [{ side: 'old' as const, line: row.row.left.no }],
    ...row.row.right === undefined ? [] : [{ side: 'new' as const, line: row.row.right.no }],
  ]
}

function changed(row: FileRow): boolean {
  if (row.type === 'line') return row.row.kind !== 'context'
  return row.type === 'pair' && (row.row.left?.kind === 'del' || row.row.right?.kind === 'add')
}

/**
 * Indexes of the first row of every run of changed lines.
 * @param rows - a file's rows.
 * @returns the indexes in order.
 */
export function changeStarts(rows: readonly FileRow[]): number[] {
  const starts: number[] = []
  let inside = false
  rows.forEach((row, index) => {
    if (row.type === 'thread' || row.type === 'composer') return
    const now = changed(row)
    if (now && !inside) starts.push(index)
    inside = now
  })
  return starts
}

/**
 * Rows under one file header: hunks and lines, each followed by its threads and an open composer. Threads whose line
 * is not part of the difference follow at the end.
 * @param file - the changed file.
 * @param threads - line threads of this file.
 * @param split - side by side.
 * @param target - the line being commented on, if it is in this file.
 * @returns the rows in order.
 */
export function fileRows(
  file: ReviewFile, threads: readonly ReviewThread[], split: boolean, target: CommentTarget | undefined,
): FileRow[] {
  const rows: FileRow[] = []
  const waiting = new Set(threads)
  let composer = target
  const after = (row: FileRow): void => {
    rows.push(row)
    for (const anchor of rowAnchors(row)) {
      for (const thread of waiting) {
        if (thread.outdated || thread.side !== anchor.side || thread.line !== anchor.line) continue
        waiting.delete(thread)
        rows.push({ type: 'thread', id: `thread:${thread.id}`, thread })
      }
      if (composer !== undefined && composer.side === anchor.side && composer.line === anchor.line) {
        rows.push({ type: 'composer', id: 'composer', target: composer })
        composer = undefined
      }
    }
  }
  const diff = file.diff
  if (diff.kind !== 'text') rows.push({ type: 'note', id: 'note', note: diff.kind })
  else if (diff.hunks.length === 0) rows.push({ type: 'note', id: 'note', note: 'empty' })
  else {
    const { hunks, truncated } = preparedHunks(diff.hunks)
    hunks.forEach((hunk, at) => {
      rows.push({ type: 'hunk', id: `hunk:${at}`, hunk: at, text: hunkHeader(hunk) })
      if (split) splitRows(hunk).forEach((row, index) => { after({ type: 'pair', id: `pair:${at}:${index}`, hunk: at, row }) })
      else hunkRows(hunk).forEach((row, index) => { after({ type: 'line', id: `line:${at}:${index}`, hunk: at, row }) })
    })
    if (truncated) rows.push({ type: 'note', id: 'truncated', note: 'truncated' })
  }
  for (const thread of waiting) rows.push({ type: 'thread', id: `thread:${thread.id}`, thread })
  return rows
}

/**
 * Signature of a difference; a viewed mark ends when it changes.
 * @param file - the changed file.
 * @returns a short text.
 */
export function diffSignature(file: ReviewFile): string {
  let hash = 0
  if (file.diff.kind === 'text') {
    for (const hunk of file.diff.hunks) {
      for (const line of hunk.lines) {
        hash = (Math.imul(hash, 31) + line.length) | 0
        const headEnd = Math.min(line.length, MAX_DIFF_LINE_CHARS)
        for (let at = 0; at < headEnd; at += 1) hash = (Math.imul(hash, 31) + line.charCodeAt(at)) | 0
        const tailStart = Math.max(headEnd, line.length - 256)
        for (let at = tailStart; at < line.length; at += 1) hash = (Math.imul(hash, 31) + line.charCodeAt(at)) | 0
      }
    }
  }
  return `${file.status}:${file.additions}:${file.deletions}:${hash}`
}

/**
 * Height a row takes before it has been measured.
 * @param row - the row.
 * @returns pixels.
 */
export function estimateHeight(row: FileRow): number {
  switch (row.type) {
    case 'thread': return 72 + row.thread.comments.length * 48
    case 'composer': return 168
    case 'note': return 40
    case 'hunk': return 26
    default: return LINE_HEIGHT
  }
}

/** The part of a file's rows to draw. */
export interface RowWindow {
  /** First drawn row. */
  readonly start: number
  /** Row after the last drawn one. */
  readonly end: number
  /** Height of the rows before `start`. */
  readonly before: number
  /** Height of the rows from `end`. */
  readonly after: number
}

/**
 * Running offsets of row heights; entry `i` is where row `i` starts and the last entry is the total.
 * @param heights - row heights.
 * @returns offsets, one longer than the input.
 */
export function offsetsOf(heights: readonly number[]): number[] {
  const offsets = [0]
  for (const height of heights) offsets.push((offsets.at(-1) as number) + height)
  return offsets
}

/**
 * Select the rows that intersect a visible range.
 * @param offsets - from {@link offsetsOf}.
 * @param from - top of the range relative to the first row.
 * @param to - bottom of the range.
 * @returns the window.
 */
export function windowOfRows(offsets: readonly number[], from: number, to: number): RowWindow {
  const count = offsets.length - 1
  const total = offsets[count] as number
  let low = 0
  let high = count
  while (low < high) {
    const middle = (low + high) >> 1
    if ((offsets[middle + 1] as number) <= from) low = middle + 1
    else high = middle
  }
  let end = low
  while (end < count && (offsets[end] as number) < to) end += 1
  return { start: low, end, before: offsets[low] as number, after: total - (offsets[end] as number) }
}
