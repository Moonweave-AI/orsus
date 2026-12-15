/**
 * Lossless ICU UAX #29 discourse segmentation bounded strictly by physical model and span limits.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/discourse
 */

import { EmbeddedMemoryError } from './errors.ts'

/** One lossless, non-overlapping atomic discourse slice with exact UTF-16 and code-point coordinates. */
export interface AtomicDiscourseSpan {
  readonly start_code_point: number
  readonly end_code_point: number
  readonly char_start: number
  readonly char_end: number
  readonly text: string
}

function countCodePoints(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
    }
    count += 1
  }
  return count
}

function splitLinesPreservingEndings(content: string): string[] {
  const lines: string[] = []
  let start = 0
  for (let i = 0; i < content.length; i += 1) {
    const ch = content.charCodeAt(i)
    if (ch === 0x0d) {
      const end = i + 1 < content.length && content.charCodeAt(i + 1) === 0x0a ? i + 2 : i + 1
      lines.push(content.slice(start, end))
      start = end
      i = end - 1
    } else if (ch === 0x0a) {
      const end = i + 1
      lines.push(content.slice(start, end))
      start = end
    }
  }
  if (start < content.length) lines.push(content.slice(start))
  return lines
}

function isHorizontalWhitespaceOnly(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false
  }
  return text.length > 0
}

function groupWordTokens(segment: string, wordSegmenter: Intl.Segmenter): string[] {
  const raw: string[] = []
  for (const part of wordSegmenter.segment(segment)) {
    if (part.segment.length > 0) raw.push(part.segment)
  }
  const grouped: string[] = []
  for (const token of raw) {
    if (grouped.length > 0 && isHorizontalWhitespaceOnly(token)) {
      const lastIndex = grouped.length - 1
      const previous = grouped[lastIndex]
      if (previous !== undefined) {
        grouped[lastIndex] = previous + token
        continue
      }
    }
    grouped.push(token)
  }
  return grouped
}

function splitByCodePoints(text: string, fits: (piece: string) => boolean): string[] {
  const points = Array.from(text)
  const out: string[] = []
  let current = ''
  for (const point of points) {
    if (current.length > 0 && !fits(current + point)) {
      out.push(current)
      current = point
    } else {
      current += point
    }
  }
  if (current.length > 0) out.push(current)
  return out
}

function splitByGraphemes(
  text: string,
  graphemeSegmenter: Intl.Segmenter,
  fits: (piece: string) => boolean,
): string[] {
  const out: string[] = []
  let current = ''
  for (const part of graphemeSegmenter.segment(text)) {
    const g = part.segment
    if (g.length === 0) continue
    if (current.length > 0 && fits(current + g)) {
      current += g
      continue
    }
    if (current.length > 0) {
      out.push(current)
      current = ''
    }
    if (fits(g)) {
      current = g
    } else {
      out.push(...splitByCodePoints(g, fits))
    }
  }
  if (current.length > 0) out.push(current)
  return out
}

function splitOversizedSentence(
  segment: string,
  wordSegmenter: Intl.Segmenter,
  graphemeSegmenter: Intl.Segmenter,
  fits: (piece: string) => boolean,
): string[] {
  const tokens = groupWordTokens(segment, wordSegmenter)
  const out: string[] = []
  let current = ''
  for (const token of tokens) {
    if (current.length > 0 && fits(current + token)) {
      current += token
      continue
    }
    if (current.length > 0) {
      out.push(current)
      current = ''
    }
    if (fits(token)) {
      current = token
    } else {
      out.push(...splitByGraphemes(token, graphemeSegmenter, fits))
    }
  }
  if (current.length > 0) out.push(current)
  return out
}

/**
 * Partition arbitrary Unicode text into lossless atomic discourse units using Node's built-in
 * ICU UAX #29 segmenter (`sentence` -> `word` -> `grapheme` fallback bounded strictly by physical
 * embedding token and optional code-point ceilings).
 * @param content - Original UTF-16 observation text.
 * @param maxEmbedTokens - Maximum token budget of the bound document embedding model.
 * @param countTokens - Token counter aligned with the embedding model.
 * @param maxCodePoints - Optional physical Unicode code-point upper bound per span.
 * @returns Contiguous non-overlapping spans satisfying `spans.map(s => s.text).join('') === content`.
 */
export function partitionDiscourseUnits(
  content: string,
  maxEmbedTokens: number,
  countTokens: (text: string) => number,
  maxCodePoints?: number,
): readonly AtomicDiscourseSpan[] {
  if (!Number.isSafeInteger(maxEmbedTokens) || maxEmbedTokens <= 0) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', 'maxEmbedTokens must be a positive safe integer')
  }
  if (maxCodePoints !== undefined && (!Number.isSafeInteger(maxCodePoints) || maxCodePoints <= 0)) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', 'maxCodePoints must be a positive safe integer when provided')
  }
  if (content.length === 0) return []

  const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' })
  const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' })
  const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

  const fits = (piece: string): boolean => {
    if (maxCodePoints !== undefined && countCodePoints(piece) > maxCodePoints) return false
    return countTokens(piece) <= maxEmbedTokens
  }

  const pieces: string[] = []
  for (const line of splitLinesPreservingEndings(content)) {
    for (const part of sentenceSegmenter.segment(line)) {
      const sentence = part.segment
      if (sentence.length === 0) continue
      if (fits(sentence)) {
        pieces.push(sentence)
      } else {
        pieces.push(...splitOversizedSentence(sentence, wordSegmenter, graphemeSegmenter, fits))
      }
    }
  }

  const spans: AtomicDiscourseSpan[] = []
  let charCursor = 0
  let cpCursor = 0
  for (const piece of pieces) {
    const cpLen = countCodePoints(piece)
    const nextChar = charCursor + piece.length
    const nextCp = cpCursor + cpLen
    spans.push({
      start_code_point: cpCursor,
      end_code_point: nextCp,
      char_start: charCursor,
      char_end: nextChar,
      text: piece,
    })
    charCursor = nextChar
    cpCursor = nextCp
  }
  return spans
}
