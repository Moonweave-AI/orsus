/**
 * Display forms of an approval's tool call text. Both keep every stored character readable: nothing is cut, and
 * characters that render invisibly or reorder their neighbours are named by code point.
 */

/** A run of text shown as written, or one character shown as its code point. */
export type TextSegment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'hidden'; readonly code: string }

/**
 * Controls other than tab and line feed, format characters (bidirectional overrides and isolates, zero-width and tag
 * characters), line and paragraph separators, default-ignorable code points, spaces other than U+0020, the blank
 * braille pattern, lone surrogates, and private-use characters.
 */
const HIDDEN = /(?![\t\n ])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}⠀]/gu

/**
 * Split text so that disguising characters can be rendered visibly.
 * @param text - stored text.
 * @returns the segments in order; they cover the whole input.
 */
export function revealHidden(text: string): readonly TextSegment[] {
  const segments: TextSegment[] = []
  let from = 0
  for (const match of text.matchAll(HIDDEN)) {
    if (match.index > from) segments.push({ kind: 'text', text: text.slice(from, match.index) })
    /* v8 ignore next -- a match is never empty; the fallback only satisfies the optional return type. */
    const point = match[0].codePointAt(0) ?? 0
    segments.push({ kind: 'hidden', code: `U+${point.toString(16).toUpperCase().padStart(4, '0')}` })
    from = match.index + match[0].length
  }
  if (from < text.length) segments.push({ kind: 'text', text: text.slice(from) })
  return segments
}

/** Deepest indentation step, so deeply nested arguments cannot grow the text quadratically. */
const MAX_INDENT = 16

/** Stored argument text as the page shows it. */
export interface ArgumentText {
  /** Whether the stored text is valid JSON. */
  readonly valid: boolean
  /** Valid JSON with line breaks and indentation added; otherwise the stored text unchanged. */
  readonly text: string
}

/**
 * Lay out stored argument JSON for reading. Only whitespace between tokens changes. The value is never serialized
 * again, which would round large numbers and drop repeated keys.
 * @param stored - argument text stored on the item.
 * @returns the text to show and whether it parsed.
 */
export function argumentText(stored: string): ArgumentText {
  try {
    JSON.parse(stored)
  } catch (_error: unknown) {
    // SyntaxError: the page shows the stored text as it is and says it is not valid JSON.
    return { valid: false, text: stored }
  }
  /* v8 ignore next -- text that parsed as JSON has at least one token. */
  const tokens = stored.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/gu) ?? []
  const out: string[] = []
  let depth = 0
  const newline = (): string => `\n${'  '.repeat(Math.min(depth, MAX_INDENT))}`
  tokens.forEach((token, index) => {
    if (token === '{' || token === '[') {
      depth++
      const next = tokens[index + 1]
      out.push(token, next === '}' || next === ']' ? '' : newline())
    } else if (token === '}' || token === ']') {
      depth--
      const previous = tokens[index - 1]
      out.push(previous === '{' || previous === '[' ? '' : newline(), token)
    } else if (token === ',') out.push(token, newline())
    else out.push(token, token === ':' ? ' ' : '')
  })
  return { valid: true, text: out.join('') }
}
