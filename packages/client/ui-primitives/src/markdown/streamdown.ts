/**
 * Streamdown incomplete-Markdown healer for smooth, zero-flicker streaming.
 *
 * While a model streams tokens, Markdown constructs (fenced code blocks,
 * inline code, bold/italic emphasis, links, and display math) frequently sit
 * half-open at the end of the buffer. Healing closes those open delimiters
 * conservatively on the streaming tail without mutating settled blocks, and
 * detects unterminated generative-UI fences (`ui`, `widget`, `json-render`,
 * `a2ui`) so the renderer can show a progressive skeleton card until JSON
 * settles.
 */

/** Fenced code languages handled as declarative generative-UI widgets. */
export const INTELLIGENT_UI_FENCE_LANGS: ReadonlySet<string> = new Set([
  'ui',
  'widget',
  'json-render',
  'a2ui',
])

/** Result of inspecting a streaming Markdown buffer. */
export interface StreamingMarkdownAnalysis {
  /** Healed Markdown string safe to pass to the mdast parser while streaming. */
  readonly healed: string
  /** True when the buffer ends inside an unterminated generative-UI fence. */
  readonly hasUnclosedUiFence: boolean
  /** Normalized language of the trailing unclosed UI fence, if any. */
  readonly unclosedUiLang?: string | undefined
  /** True when the buffer ends inside any unterminated fenced code block. */
  readonly hasUnclosedFence?: boolean | undefined
}

interface FenceInfo {
  readonly marker: '`' | '~'
  readonly length: number
  readonly lang: string
}

/** Match a CommonMark opening fence line (up to 3 leading spaces). */
function parseOpeningFence(line: string): FenceInfo | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line)
  if (match === null) return undefined
  const run = match[1]
  if (run === undefined) return undefined
  const rest = match[2] ?? ''
  const marker = run[0] as '`' | '~'
  // CommonMark: backtick info strings cannot contain backticks.
  if (marker === '`' && rest.includes('`')) return undefined
  const langMatch = /^\s*([\w-]+)/.exec(rest)
  return {
    marker,
    length: run.length,
    lang: (langMatch?.[1] ?? '').toLowerCase(),
  }
}

/** True when `line` closes `fence` according to CommonMark rules. */
function isClosingFence(line: string, fence: FenceInfo): boolean {
  let indent = 0
  while (indent < 3 && line[indent] === ' ') indent += 1
  let run = indent
  while (line[run] === fence.marker) run += 1
  return run - indent >= fence.length && /^[ \t]*$/.test(line.slice(run))
}

/** Heal unclosed inline Markdown tokens on the trailing paragraph/line segment. */
function healInlineTail(segment: string): string {
  let out = segment
  // 1. Track inline code spans (backtick runs).
  let inCodeLen = 0
  let i = 0
  while (i < out.length) {
    if (out[i] === '\\' && inCodeLen === 0) {
      i += 2
      continue
    }
    if (out[i] === '`') {
      let run = 0
      while (i + run < out.length && out[i + run] === '`') run += 1
      if (inCodeLen === 0) {
        inCodeLen = run
      } else if (run === inCodeLen) {
        inCodeLen = 0
      }
      i += run
      continue
    }
    i += 1
  }
  if (inCodeLen > 0) {
    return `${out}${'`'.repeat(inCodeLen)}`
  }

  // 2. Close a trailing unterminated inline link `[label](url...` (outside code spans).
  const openLink = /\[([^\]\n]+)\]\(([^)\n]*)$/.exec(out)
  if (openLink !== null) {
    const dest = openLink[2] ?? ''
    if (dest.trim() === '' || /^(?:https?:\/\/|mailto:|#|\/)/i.test(dest.trim())) {
      out = `${out})`
    }
  }

  // 3. Scan the last paragraph (after the last blank line) outside inline code for
  //    unmatched `**`, `~~`, and `*` emphasis delimiters.
  const paraStart = Math.max(out.lastIndexOf('\n\n'), out.lastIndexOf('\r\n\r\n'))
  const tailStart = paraStart === -1 ? 0 : paraStart + 2
  const para = out.slice(tailStart)

  let boldOpen = false
  let strikeOpen = false
  let emOpen = false
  let codeSpan = 0
  let p = 0
  while (p < para.length) {
    const ch = para[p]
    if (ch === undefined) break
    if (ch === '\\' && codeSpan === 0) {
      p += 2
      continue
    }
    if (ch === '`') {
      let run = 0
      while (p + run < para.length && para[p + run] === '`') run += 1
      if (codeSpan === 0) codeSpan = run
      else if (run === codeSpan) codeSpan = 0
      p += run
      continue
    }
    if (codeSpan > 0) {
      p += 1
      continue
    }
    if (ch === '~' && para[p + 1] === '~') {
      strikeOpen = !strikeOpen
      p += 2
      continue
    }
    if (ch === '*') {
      // Ignore list bullet markers `* ` at the beginning of a line.
      const atLineStart = p === 0 || para[p - 1] === '\n' || /^\s*$/.test(para.slice(para.lastIndexOf('\n', p - 1) + 1, p))
      if (atLineStart && para[p + 1] === ' ') {
        p += 2
        continue
      }
      if (para[p + 1] === '*') {
        boldOpen = !boldOpen
        p += 2
        continue
      }
      // Single `*`: if bold is open and this `*` sits at the very end of the buffer,
      // the stream is halfway through writing the closing `**`.
      if (boldOpen && p === para.length - 1) {
        return `${out}*`
      }
      const prev = p > 0 ? para[p - 1] : undefined
      const next = para[p + 1]
      const canOpen = next !== undefined && !/\s/.test(next)
      const canClose = prev !== undefined && !/\s/.test(prev)
      if (!emOpen && canOpen) emOpen = true
      else if (emOpen && canClose) emOpen = false
      p += 1
      continue
    }
    p += 1
  }

  let suffix = ''
  if (emOpen && !/\s$/.test(out)) suffix += '*'
  if (boldOpen && !/\s$/.test(out)) suffix += '**'
  if (strikeOpen && !/\s$/.test(out)) suffix += '~~'
  return suffix === '' ? out : `${out}${suffix}`
}

/**
 * Analyze and heal an in-flight Markdown stream so incomplete fences, inline
 * code, emphasis, links, and display math never flash broken raw syntax.
 * @param text - Accumulated raw Markdown source from the stream.
 * @returns Healed Markdown plus metadata about any trailing unclosed UI fence.
 */
export function analyzeStreamingMarkdown(text: string): StreamingMarkdownAnalysis {
  if (text === '') {
    return { healed: '', hasUnclosedUiFence: false }
  }
  const lines = text.split(/\r?\n/)
  let openFence: FenceInfo | undefined
  let inDisplayMath = false
  let lastStructuralEndOffset = 0
  let offset = 0

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line === undefined) continue
    const lineEnd = offset + line.length + (index < lines.length - 1 ? 1 : 0)
    if (openFence !== undefined) {
      if (isClosingFence(line, openFence)) {
        openFence = undefined
        lastStructuralEndOffset = lineEnd
      }
      offset = lineEnd
      continue
    }

    if (inDisplayMath) {
      if (/^\s*\$\$\s*$/.test(line)) {
        inDisplayMath = false
        lastStructuralEndOffset = lineEnd
      }
      offset = lineEnd
      continue
    }

    const fence = parseOpeningFence(line)
    if (fence !== undefined) {
      openFence = fence
      offset = lineEnd
      continue
    }

    // Standalone `$$` display math block delimiter on its own line.
    if (/^\s*\$\$\s*$/.test(line)) {
      inDisplayMath = true
      offset = lineEnd
      continue
    }

    // Inline `$$ ...` starting a display math span without closing on the same line.
    const trimmed = line.trim()
    if (trimmed.startsWith('$$') && trimmed.length > 2 && !trimmed.slice(2).includes('$$')) {
      inDisplayMath = true
      offset = lineEnd
      continue
    }

    offset = lineEnd
  }

  if (openFence !== undefined) {
    const closeLine = openFence.marker.repeat(openFence.length)
    const needsNewline = text.length > 0 && !text.endsWith('\n') && !text.endsWith('\r')
    const healed = `${text}${needsNewline ? '\n' : ''}${closeLine}`
    const isUi = INTELLIGENT_UI_FENCE_LANGS.has(openFence.lang)
    return {
      healed,
      hasUnclosedUiFence: isUi,
      hasUnclosedFence: true,
      ...(isUi ? { unclosedUiLang: openFence.lang } : {}),
    }
  }

  if (inDisplayMath) {
    const needsNewline = text.length > 0 && !text.endsWith('\n') && !text.endsWith('\r')
    return {
      healed: `${text}${needsNewline ? '\n' : ''}$$`,
      hasUnclosedUiFence: false,
    }
  }

  // Only heal inline syntax in the text following the last closed block fence/math.
  const prefix = text.slice(0, lastStructuralEndOffset)
  const tail = text.slice(lastStructuralEndOffset)
  return {
    healed: `${prefix}${healInlineTail(tail)}`,
    hasUnclosedUiFence: false,
  }
}

/**
 * Gracefully close unterminated Markdown syntax while streaming so incomplete
 * code fences, inline code, bold/italic, links, and display math (`$$`) never
 * flash broken raw syntax.
 * @param text - Accumulated raw Markdown source from a streaming response.
 * @returns Healed Markdown ready for incremental or full rendering.
 */
export function healStreamingMarkdown(text: string): string {
  return analyzeStreamingMarkdown(text).healed
}
