/**
 * A file comparison with line numbers and syntax color, unified or side by side, shared by every page that shows changes.
 * The exported rows and highlight hook let a page that draws only the visible lines reuse the same line drawing.
 */
import { Fragment, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import type { HTMLAttributes, ReactNode, UIEvent } from 'react'
import { Button } from './Button.tsx'
import { languageForPath, useCodeHighlighter } from './code-highlighting.ts'
import type { CodeHighlighter, HighlightSpan } from './code-highlighting.ts'
import { SkeletonRows } from './ds/Skeleton.tsx'
import { formatUiPrimitiveText } from './locales.ts'
import css from './FileDiff.module.css'

/** One hunk of a comparison; every line starts with `+`, `-`, or a space. */
export interface FileDiffHunk {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly lines: readonly string[]
}

/** One file's comparison: text hunks, or the reason there are none. */
export type FileDiffData =
  | { readonly kind: 'binary' | 'oversized'; readonly path: string; readonly display: string }
  | {
    readonly kind: 'text'
    readonly path: string
    readonly display: string
    readonly before: boolean
    readonly after: boolean
    readonly coarse: boolean
    readonly hunks: readonly FileDiffHunk[]
  }

/** A comparison, or why there is none yet. */
export type FileDiffState = FileDiffData | 'missing' | 'error' | 'loading'

/** Localized copy of {@link FileDiff}. */
export interface FileDiffLabels {
  readonly loading: string
  readonly missing: string
  readonly error: string
  readonly retry: string
  readonly binary: string
  readonly oversized: string
  readonly created: string
  readonly deleted: string
  readonly unchanged: string
  readonly coarse: string
  /** Note shown when only the first `count` lines are drawn. */
  readonly truncated: (count: number) => string
  /** Optional control label to reveal the remaining `count` characters of a clipped long line. */
  readonly showFullLine?: ((count: number) => string) | undefined
}

/** Maximum rendered lines per comparison. */
export const MAX_RENDERED_LINES = 5000

/** Maximum UTF-16 code units drawn per diff line before an explicit reveal action. */
export const MAX_DIFF_LINE_CHARS = 4096

/** One drawn line of a hunk with its line numbers on each side. */
export interface DiffRow {
  kind: 'add' | 'del' | 'context'
  old: number | undefined
  new: number | undefined
  text: string
}

/** One side-by-side row: the old side, the new side, or both. */
export interface SplitRow {
  left?: { no: number; text: string; kind: 'del' | 'context' }
  right?: { no: number; text: string; kind: 'add' | 'context' }
}

/** Colored runs of one hunk by line number on each side; a side is `undefined` until the grammar has loaded. */
export interface DiffHunkHighlights {
  old: ReadonlyMap<number, readonly HighlightSpan[]> | undefined
  new: ReadonlyMap<number, readonly HighlightSpan[]> | undefined
}

const BIDI_CONTROL_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/
const BIDI_SPLIT_RE = /([\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069])/g

function clipCodeUnits(text: string, limit: number): string {
  if (text.length <= limit) return text
  const prev = text.charCodeAt(limit - 1)
  const end = prev >= 0xd800 && prev <= 0xdbff ? limit - 1 : limit
  return text.slice(0, end)
}

function clipHighlightSpans(spans: readonly HighlightSpan[], limit: number): readonly HighlightSpan[] {
  let total = 0
  for (const span of spans) total += span.text.length
  if (total <= limit) return spans
  const clipped: HighlightSpan[] = []
  let remaining = limit
  for (const span of spans) {
    if (remaining <= 0) break
    if (span.text.length <= remaining) {
      clipped.push(span)
      remaining -= span.text.length
    } else {
      const piece = clipCodeUnits(span.text, remaining)
      if (piece.length > 0) clipped.push({ ...span, text: piece })
      break
    }
  }
  return clipped
}

function renderBidiSafeSegment(segment: string, keyPrefix: string): ReactNode {
  if (!BIDI_CONTROL_RE.test(segment)) return segment
  const parts = segment.split(BIDI_SPLIT_RE)
  const nodes: ReactNode[] = []
  for (let idx = 0; idx < parts.length; idx += 1) {
    const part = parts[idx]
    if (part === undefined || part === '') continue
    if (part.length === 1 && BIDI_CONTROL_RE.test(part)) {
      const hex = part.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
      nodes.push(
        <span key={`${keyPrefix}-bidi-${idx}`} className={css.bidiBadge} data-bidi-control={hex}>
          {formatUiPrimitiveText('diff.bidiBadge', { code: hex })}
        </span>,
      )
    } else {
      nodes.push(<bdi key={`${keyPrefix}-txt-${idx}`}>{part}</bdi>)
    }
  }
  return nodes
}

function highlightedSide(rows: readonly DiffRow[], side: 'old' | 'new', highlighter: CodeHighlighter): DiffHunkHighlights['old'] {
  const source = rows.flatMap((row) => {
    const no = row[side]
    return no === undefined ? [] : [{ no, text: clipCodeUnits(row.text, MAX_DIFF_LINE_CHARS) }]
  })
  if (source.length === 0) return new Map()
  const highlighted = highlighter(source.map(line => line.text).join('\n'))
  if (highlighted === undefined) return undefined
  return new Map(source.map((line, index) => {
    // Shiki omits one terminal empty token row; retain an aligned empty run for that source line.
    return [line.no, highlighted[index] ?? []]
  }))
}

function hunkHighlights(hunk: FileDiffHunk, highlighter: CodeHighlighter): DiffHunkHighlights {
  const rows = hunkRows(hunk)
  return { old: highlightedSide(rows, 'old', highlighter), new: highlightedSide(rows, 'new', highlighter) }
}

function DiffText({
  text,
  spans,
  showFullLine,
  localeHint,
}: {
  text: string
  spans: readonly HighlightSpan[] | undefined
  showFullLine?: ((count: number) => string) | undefined
  localeHint?: string | undefined
}): ReactNode {
  const [expandedText, setExpandedText] = useState<string | undefined>(undefined)
  const overlong = text.length > MAX_DIFF_LINE_CHARS
  const isClipped = overlong && expandedText !== text
  const visibleText = isClipped ? clipCodeUnits(text, MAX_DIFF_LINE_CHARS) : text
  const hiddenChars = text.length - visibleText.length
  const effectiveSpans = spans === undefined || (overlong && !isClipped)
    ? undefined
    : clipHighlightSpans(spans, visibleText.length)

  return (
    <span className={css.text} data-diff-code={effectiveSpans === undefined ? undefined : ''}>
      {effectiveSpans === undefined
        ? renderBidiSafeSegment(visibleText, 'plain')
        : effectiveSpans.map((span, index) => (
          <Fragment key={index}>
            <span style={span.style}>{renderBidiSafeSegment(span.text, `sp-${index}`)}</span>
          </Fragment>
        ))}
      {isClipped && (
        <Button
          size="xs"
          variant="secondary"
          className={css.longLineBtn}
          onClick={(event) => {
            event.stopPropagation()
            setExpandedText(text)
          }}
        >
          {showFullLine !== undefined
            ? showFullLine(hiddenChars)
            : formatUiPrimitiveText('diff.showLongLine', { n: String(hiddenChars) }, localeHint)}
        </Button>
      )}
    </span>
  )
}

/**
 * Number a hunk's lines: context lines count on both sides, deletions on the
 * old side, additions on the new side.
 * @param hunk - a served hunk.
 * @returns the rows in order.
 */
export function hunkRows(hunk: FileDiffHunk): DiffRow[] {
  let oldNo = hunk.oldStart
  let newNo = hunk.newStart
  return hunk.lines.map((line) => {
    const text = line.slice(1)
    switch (line[0]) {
      case '+': return { kind: 'add', old: undefined, new: newNo++, text }
      case '-': return { kind: 'del', old: oldNo++, new: undefined, text }
      default: return { kind: 'context', old: oldNo++, new: newNo++, text }
    }
  })
}

/**
 * Pair a hunk's lines for the side-by-side view: each run of deletions is
 * aligned with the run of additions that follows it, row by row, and context
 * lines sit on both sides.
 * @param hunk - a served hunk.
 * @returns the rows in order.
 */
export function splitRows(hunk: FileDiffHunk): SplitRow[] {
  const rows: SplitRow[] = []
  let dels: NonNullable<SplitRow['left']>[] = []
  let adds: NonNullable<SplitRow['right']>[] = []
  const flush = (): void => {
    for (let at = 0; at < Math.max(dels.length, adds.length); at += 1) {
      const left = dels[at]
      const right = adds[at]
      rows.push({ ...left === undefined ? {} : { left }, ...right === undefined ? {} : { right } })
    }
    dels = []
    adds = []
  }
  for (const row of hunkRows(hunk)) {
    if (row.kind === 'del') dels.push({ no: row.old as number, text: row.text, kind: 'del' })
    else if (row.kind === 'add') adds.push({ no: row.new as number, text: row.text, kind: 'add' })
    else {
      flush()
      rows.push({ left: { no: row.old as number, text: row.text, kind: 'context' }, right: { no: row.new as number, text: row.text, kind: 'context' } })
    }
  }
  flush()
  return rows
}

/**
 * The hunks to draw, cut at {@link MAX_RENDERED_LINES} lines in total.
 * @param hunks - served hunks.
 * @returns the hunks with the last one shortened as needed, and whether anything was cut.
 */
export function renderedHunks(hunks: readonly FileDiffHunk[]): { hunks: FileDiffHunk[]; truncated: boolean } {
  let budget = MAX_RENDERED_LINES
  const kept: FileDiffHunk[] = []
  for (const hunk of hunks) {
    if (budget === 0) return { hunks: kept, truncated: true }
    kept.push(hunk.lines.length <= budget ? hunk : { ...hunk, lines: hunk.lines.slice(0, budget) })
    budget -= Math.min(budget, hunk.lines.length)
  }
  return { hunks: kept, truncated: hunks.some((hunk, at) => kept[at] !== hunk) }
}

/** The one-line fact about a text comparison worth stating above its hunks, if any. */
function noteOf(diff: Extract<FileDiffData, { kind: 'text' }>): 'created' | 'deleted' | 'unchanged' | undefined {
  if (!diff.before) return 'created'
  if (!diff.after) return 'deleted'
  if (diff.hunks.length === 0) return 'unchanged'
  return undefined
}

/**
 * Render a file comparison with the same states and highlighting wherever changes are shown.
 * Addition-only and deletion-only comparisons use one column without changing the requested layout.
 * @param props - comparison state, layout choices, retry action, and localized copy.
 * @returns the comparison or its loading, unavailable, or error state.
 */
export function FileDiff({ state, split, wrap, retry, labels }: {
  state: FileDiffState | undefined
  split: boolean
  wrap: boolean
  retry: () => void
  labels: FileDiffLabels
}): ReactNode {
  if (state === undefined || state === 'loading') return <SkeletonRows className={css.loading ?? ''} label={labels.loading} />
  if (state === 'missing') return <p className={css.status}>{labels.missing}</p>
  if (state === 'error') {
    return <div className={css.status}><span>{labels.error}</span><Button size="sm" onClick={retry}>{labels.retry}</Button></div>
  }
  if (state.kind !== 'text') return <p className={css.status}>{labels[state.kind]}</p>
  const hasAdditions = state.hunks.some(hunk => hunk.lines.some(line => line.startsWith('+')))
  const hasDeletions = state.hunks.some(hunk => hunk.lines.some(line => line.startsWith('-')))
  const oneSided = hasAdditions !== hasDeletions
  return <TextDiff diff={state} split={split && !oneSided} wrap={wrap} labels={labels} />
}

/** The kind a paired row carries: a deletion or addition on either side, otherwise context. */
function splitRowKind(row: SplitRow): DiffRow['kind'] {
  return row.left?.kind === 'del' ? 'del' : row.right?.kind === 'add' ? 'add' : 'context'
}

/**
 * The `@@` header of one hunk.
 * @param hunk - a served hunk.
 * @returns the header line.
 */
export function hunkHeader(hunk: FileDiffHunk): string {
  return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`
}

/**
 * The side-by-side view without wrapping: two columns that clip their long
 * lines and scroll together on both axes, so a long line on one side never
 * runs under the other and both sides show the same rows and columns of text.
 * Every line is one fixed-height row, which keeps the sides aligned.
 * The columns suppress elastic overscroll while retaining native in-range scrolling.
 */
function SplitColumns({
  hunks,
  highlights,
  labels,
}: {
  hunks: readonly FileDiffHunk[]
  highlights: readonly DiffHunkHighlights[]
  labels: FileDiffLabels
}): ReactNode {
  const paired = useMemo(() => hunks.map(hunk => ({ header: hunkHeader(hunk), rows: splitRows(hunk) })), [hunks])
  const columns = useRef<Record<'left' | 'right', HTMLDivElement | null>>({ left: null, right: null })
  const offsets = useRef({ left: { scrollLeft: 0, scrollTop: 0 }, right: { scrollLeft: 0, scrollTop: 0 } })
  const follow = (side: 'left' | 'right') => (event: UIEvent<HTMLDivElement>): void => {
    const peer = side === 'left' ? 'right' : 'left'
    const other = columns.current[peer]
    /* v8 ignore next -- Both column refs are attached before browser scroll events can run. */
    if (other === null) return
    for (const axis of ['scrollLeft', 'scrollTop'] as const) {
      const value = event.currentTarget[axis]
      if (offsets.current[side][axis] === value) continue
      offsets.current[side][axis] = value
      other[axis] = value
      // Record the browser-clamped offset so its scroll event cannot pull the source back.
      offsets.current[peer][axis] = other[axis]
    }
  }
  return (
    <div className={css.columns}>
      {(['left', 'right'] as const).map(side => (
        <div key={side} className={css.column} data-diff-side={side}
          ref={(element) => { columns.current[side] = element }} onScroll={follow(side)}>
          {paired.map((hunk, position) => (
            <section key={position} className={css.hunk}>
              <div className={css.hunkHeader} data-diff-hunk-header>{hunk.header}</div>
              {hunk.rows.map((row, at) => {
                const cell = row[side]
                const spans = cell === undefined ? undefined : highlights[position]?.[side === 'left' ? 'old' : 'new']?.get(cell.no)
                return (
                  <div key={at} className={`${css.sideLine} ${cell === undefined ? css.empty : css[cell.kind]}`} data-diff-line={splitRowKind(row)}>
                    <span className={css.number}>{cell?.no ?? ''}</span>
                    <DiffText text={cell?.text ?? ''} spans={spans} showFullLine={labels.showFullLine} localeHint={labels.loading} />
                  </div>
                )
              })}
            </section>
          ))}
        </div>
      ))}
    </div>
  )
}

/**
 * Highlight both sides of each hunk in the language of the path.
 * @param path - file path that selects the grammar.
 * @param hunks - hunks to color.
 * @returns one entry per hunk, in order.
 */
export function useDiffHighlights(path: string, hunks: readonly FileDiffHunk[]): readonly DiffHunkHighlights[] {
  const highlighter = useCodeHighlighter(languageForPath(path))
  return useMemo(() => hunks.map(hunk => hunkHighlights(hunk, highlighter)), [hunks, highlighter])
}

/** Attributes a page adds to one drawn line, such as selection data or a comment button. */
export interface DiffLineExtras extends HTMLAttributes<HTMLDivElement> {
  /** Positioned content drawn inside the line, outside the column grid. */
  readonly children?: ReactNode
  /** Optional localized label builder for revealing clipped characters of an overlong line. */
  readonly showFullLine?: ((count: number) => string) | undefined
  /** Optional already-localized caller string used to match Chinese or English fallback copy. */
  readonly localeHint?: string | undefined
}

/**
 * One line of the unified view with both line numbers and the change sign.
 * @param props - the numbered line, its hunk highlights, and page attributes.
 * @returns the line.
 */
export function DiffUnifiedLine({ row, highlights, showFullLine, localeHint, className, children, ...rest }: {
  row: DiffRow
  highlights: DiffHunkHighlights | undefined
} & DiffLineExtras): ReactNode {
  const spans = row.kind === 'add' ? highlights?.new?.get(row.new as number) : highlights?.old?.get(row.old as number)
  return (
    <div {...rest} className={clsx(css.line, css[row.kind], className)} data-diff-line={row.kind}>
      <span className={css.number}>{row.old ?? ''}</span>
      <span className={css.number}>{row.new ?? ''}</span>
      <span className={css.sign}>{row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '}</span>
      <DiffText text={row.text} spans={spans} showFullLine={showFullLine} localeHint={localeHint} />
      {children}
    </div>
  )
}

/**
 * One paired line of the side-by-side view.
 * @param props - the paired line, its hunk highlights, and page attributes.
 * @returns the line.
 */
export function DiffSplitLine({ row, highlights, showFullLine, localeHint, className, children, ...rest }: {
  row: SplitRow
  highlights: DiffHunkHighlights | undefined
} & DiffLineExtras): ReactNode {
  return (
    <div {...rest} className={clsx(css.splitLine, className)} data-diff-line={splitRowKind(row)}>
      <span className={clsx(css.cell, row.left === undefined ? css.empty : css[row.left.kind])}>
        <span className={css.number}>{row.left?.no ?? ''}</span>
        <DiffText
          text={row.left?.text ?? ''}
          spans={row.left === undefined ? undefined : highlights?.old?.get(row.left.no)}
          showFullLine={showFullLine}
          localeHint={localeHint}
        />
      </span>
      <span className={clsx(css.cell, row.right === undefined ? css.empty : css[row.right.kind])}>
        <span className={css.number}>{row.right?.no ?? ''}</span>
        <DiffText
          text={row.right?.text ?? ''}
          spans={row.right === undefined ? undefined : highlights?.new?.get(row.right.no)}
          showFullLine={showFullLine}
          localeHint={localeHint}
        />
      </span>
      {children}
    </div>
  )
}

/** The hunks of a text comparison with their line numbers, unified or side by side. */
function TextDiff({ diff, split, wrap, labels }: {
  diff: Extract<FileDiffData, { kind: 'text' }>
  split: boolean
  wrap: boolean
  labels: FileDiffLabels
}): ReactNode {
  const note = noteOf(diff)
  const { hunks, truncated } = useMemo(() => renderedHunks(diff.hunks), [diff.hunks])
  const highlights = useDiffHighlights(diff.path, hunks)
  return (
    <div className={css.body} data-review-view={split ? 'split' : 'unified'} data-review-wrap={wrap || undefined}>
      {note !== undefined && <p className={css.note} data-diff-note={hunks.length === 0 ? 'empty' : 'metadata'}>{labels[note]}</p>}
      {diff.coarse && <p className={css.note} data-diff-coarse>{labels.coarse}</p>}
      {truncated && <p className={css.note} data-diff-truncated>{labels.truncated(MAX_RENDERED_LINES)}</p>}
      {split && !wrap ? <SplitColumns hunks={hunks} highlights={highlights} labels={labels} /> : hunks.map((hunk, position) => (
        <section key={position} className={css.hunk}>
          <div className={css.hunkHeader} data-diff-hunk-header>{hunkHeader(hunk)}</div>
          {split
            ? splitRows(hunk).map((row, at) => (
              <DiffSplitLine
                key={at}
                row={row}
                highlights={highlights[position]}
                showFullLine={labels.showFullLine}
                localeHint={labels.loading}
              />
            ))
            : hunkRows(hunk).map((row, at) => (
              <DiffUnifiedLine
                key={at}
                row={row}
                highlights={highlights[position]}
                showFullLine={labels.showFullLine}
                localeHint={labels.loading}
              />
            ))}
        </section>
      ))}
    </div>
  )
}
