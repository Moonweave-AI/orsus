/** Lossless ICU UAX #29 discourse segmentation under a caller-supplied size limit. */

/** One lossless, non-overlapping atomic discourse slice with exact UTF-16 and code-point coordinates. */
export interface AtomicDiscourseSpan {
  readonly start_code_point: number
  readonly end_code_point: number
  readonly char_start: number
  readonly char_end: number
  readonly text: string
}

/**
 * Count Unicode code points, taking a surrogate pair as one.
 * @param text - UTF-16 text.
 * @returns Code-point length.
 */
export function countCodePoints(text: string): number {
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
  const grouped: string[] = []
  for (const { segment: token } of wordSegmenter.segment(segment)) {
    const previous = grouped.at(-1)
    if (previous !== undefined && isHorizontalWhitespaceOnly(token)) {
      grouped[grouped.length - 1] = previous + token
      continue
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
  out.push(current)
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
 * Partition text into contiguous pieces that each satisfy `fits`, splitting at lines and sentences first, then at
 * words, graphemes and code points.
 * @param content - Original UTF-16 text.
 * @param fits - Whether one piece is within the caller's limit.
 * @returns Spans whose texts concatenate to `content`.
 */
export function partitionLosslessText(content: string, fits: (piece: string) => boolean): readonly AtomicDiscourseSpan[] {
  if (content.length === 0) return []

  const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' })
  const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' })
  const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

  const pieces: string[] = []
  for (const line of splitLinesPreservingEndings(content)) {
    for (const part of sentenceSegmenter.segment(line)) {
      const sentence = part.segment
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
