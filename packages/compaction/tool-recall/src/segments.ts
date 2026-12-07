/**
 * Pure reconstruction of recallable compacted segments from a Session log: the
 * segment index, the exact transcript of one segment, and character paging.
 * @module @moonweaveai/cantilune-tool-recall/segments
 */

import { isCompactCheckpointSource } from '@moonweaveai/cantilune-compaction'
import type { CompactionId } from '@moonweaveai/cantilune-compaction'
import type { ContentBlock } from '@moonweaveai/cantilune-llm'
import { deriveEventMessage } from '@moonweaveai/cantilune-session'
import type { SessionEvent, SessionSeq } from '@moonweaveai/cantilune-session'

/** One committed compaction: the summary that replaced a span and the span's original events. */
export interface RecallSegment {
  /** Stable identity shared with the `compaction/*` events and the checkpoint message source. */
  readonly id: CompactionId
  /** Surface-position bounds of the replaced span. */
  readonly shadowedRange: { readonly start: SessionSeq; readonly end: SessionSeq }
  /** Seqs of every replaced surface node, in surface order. */
  readonly shadowedSeqs: readonly SessionSeq[]
  /** Heuristic token count of the replaced span. */
  readonly shadowedTokenCount: number
  /** Plain text of the summary the model saw. */
  readonly summaryText: string
}

/** One page of a rendered transcript. */
export interface TranscriptPage {
  /** The page text. */
  readonly text: string
  /** Character offset of the first character of {@link text}. */
  readonly offset: number
  /** Offset to request next, absent on the final page. */
  readonly nextOffset?: number
  /** Total characters of the complete transcript. */
  readonly totalChars: number
}

function textOf(blocks: readonly ContentBlock[]): string {
  return blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

/**
 * Index every committed compaction in log order. A `compaction/summary` counts
 * once its replacement checkpoint message, which carries the same id, follows;
 * a summary without that message replaced nothing.
 * @param events - the complete Session log in seq order.
 * @returns the committed segments, oldest first.
 */
export function collectSegments(events: readonly SessionEvent[]): RecallSegment[] {
  const pending = new Map<CompactionId, SessionEvent<'compaction/summary'>>()
  const segments: RecallSegment[] = []
  for (const event of events) {
    if (event.type === 'compaction/summary') {
      pending.set(event.data.compactionId, event)
    } else if (event.type === 'user/message' && isCompactCheckpointSource(event.data.source)) {
      const summary = pending.get(event.data.source.compactionId)
      if (summary === undefined) continue
      pending.delete(event.data.source.compactionId)
      segments.push({
        id: summary.data.compactionId,
        shadowedRange: summary.data.shadowedRange,
        shadowedSeqs: summary.data.shadowedSeqs,
        shadowedTokenCount: summary.data.shadowedTokenCount,
        summaryText: textOf(summary.data.summary),
      })
    }
  }
  return segments
}

function renderBlock(block: ContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text
    case 'reasoning':
      return `[reasoning] ${block.text}`
    case 'tool-call':
      return `[tool-call ${block.name}] ${block.arguments}`
    default:
      // Merge-extensible block union: any other block is named, not expanded.
      return `[${block.type}]`
  }
}

/**
 * Render a segment's original logged messages as text. Events that derive no
 * message are skipped; every other event becomes a `#<seq> <role>` header
 * followed by one line per content block. The rendering reads the original
 * message content: it applies no logged message projection, names image and
 * file blocks by type, and omits the tool-call id and error flag of a tool
 * result, so it is not a byte-exact copy of what the model received.
 * @param events - the complete Session log in seq order.
 * @param segment - the segment to render.
 * @returns the complete transcript; it is a pure function of the log.
 */
export function renderSegment(events: readonly SessionEvent[], segment: RecallSegment): string {
  const entries: string[] = []
  for (const seq of segment.shadowedSeqs) {
    const event = events[seq]
    const message = event === undefined ? null : deriveEventMessage(event)
    if (message === null) continue
    entries.push(`#${seq} ${message.role}\n${message.content.map(renderBlock).join('\n')}`)
  }
  return entries.join('\n\n')
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xD800 && code <= 0xDBFF
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xDC00 && code <= 0xDFFF
}

/**
 * Cut one page from a transcript without splitting a surrogate pair.
 * @param transcript - the complete transcript.
 * @param offset - first character of the page.
 * @param pageChars - nominal page size; a page grows by one character rather than split a pair.
 * @returns the page and its continuation offset, or `undefined` when `offset` is outside the transcript or inside a surrogate pair.
 */
export function pageTranscript(transcript: string, offset: number, pageChars: number): TranscriptPage | undefined {
  const totalChars = transcript.length
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > totalChars
    || (offset > 0 && offset < totalChars
      && isHighSurrogate(transcript.charCodeAt(offset - 1)) && isLowSurrogate(transcript.charCodeAt(offset)))) {
    return undefined
  }
  let end = Math.min(totalChars, offset + pageChars)
  if (end < totalChars && isHighSurrogate(transcript.charCodeAt(end - 1))) {
    end = end - 1 > offset ? end - 1 : end + 1
  }
  return {
    text: transcript.slice(offset, end),
    offset,
    ...end < totalChars ? { nextOffset: end } : {},
    totalChars,
  }
}
