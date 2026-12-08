/**
 * Pure isomorphic entity reference URI codec (`orsus://<kind>/<id>[?space=<spaceId>][#<anchor>]`,
 * with legacy `orsus://` read/parse compatibility),
 * lossless lexical scanner (ignoring fenced code blocks, inline code spans, and backslash escapes),
 * and shorthand prefix grammar. Zero Node or Cordis runtime dependencies so both Host and Client bundles
 * can import `@moonweaveai/orsus-entity-ref/types`.
 * @module @moonweaveai/orsus-entity-ref/types
 */

/** Canonical protocol scheme for Orsus entity references. */
export const ENTITY_URI_SCHEME = 'orsus://'

/** Legacy protocol scheme accepted on read/parse for backward compatibility. */
export const LEGACY_ENTITY_URI_SCHEME = 'dsh://'

const ACCEPTED_ENTITY_URI_SCHEMES = [ENTITY_URI_SCHEME, 'cantilune://', LEGACY_ENTITY_URI_SCHEME] as const

function matchEntityUriScheme(raw: string): string | undefined {
  for (const scheme of ACCEPTED_ENTITY_URI_SCHEMES) {
    if (raw.startsWith(scheme)) return scheme
  }
  return undefined
}

/** Presentation tier inferred from how a reference appears in prose. */
export type EntityRefDisplay = 'inline' | 'embed'

/** Syntactic form matched by the lossless entity reference scanner. */
export type EntityRefSyntax = 'uri' | 'markdown-link' | 'wikilink' | 'shorthand'

/** Canonical structured reference to any Orsus entity. */
export interface EntityRef {
  /** Entity kind identifier (e.g. `task`, `doc`, `db`, `file`, `goal`, `project`, `session`, `person`). */
  readonly kind: string
  /** Entity identifier within its kind. */
  readonly id: string
  /** Optional explicit Space identifier when cross-Space or pinned. */
  readonly spaceId?: string | undefined
  /** Optional intra-entity anchor (e.g. heading slug, line range, row id). */
  readonly anchor?: string | undefined
  /** Optional display label carried by a Markdown link or wikilink. */
  readonly label?: string | undefined
  /** Whether the reference is inline prose or a standalone line embed. */
  readonly display: EntityRefDisplay
}

/** Parsed fields of a `orsus://<kind>/<id>[?space=...][#<anchor>]` (or legacy `orsus://`) URI. */
export interface ParsedEntityUri {
  readonly kind: string
  readonly id: string
  readonly spaceId?: string | undefined
  readonly anchor?: string | undefined
  readonly raw: string
}

/** One lossless span matched inside a text document. */
export interface EntityRefMatch {
  readonly ref: EntityRef
  /** Inclusive UTF-16 start offset in the scanned text. */
  readonly start: number
  /** Exclusive UTF-16 end offset in the scanned text. */
  readonly end: number
  /** Exact matched substring. */
  readonly raw: string
  /** Syntactic form that produced this match. */
  readonly syntax: EntityRefSyntax
}

/** Declarative shorthand prefix rule mapping a token pattern (e.g. `CAN-42`, `doc:abc`) to an entity kind. */
export interface EntityPrefixRule {
  /** Short name identifying this rule in the registry. */
  readonly name: string
  /** Entity kind produced when the rule matches. */
  readonly kind: string
  /** Regular expression matching one shorthand token (compiled without global state). */
  readonly pattern: RegExp
  /**
   * Extract the canonical entity id from a regex match. Defaults to `match[1] ?? match[0]`.
   * @param match - regex match array.
   * @returns canonical entity id.
   */
  readonly extractId?: ((match: RegExpExecArray) => string) | undefined
}

/** Options controlling {@link scanEntityRefs} and {@link extractEntityRefs}. */
export interface ScanEntityRefsOptions {
  /** Shorthand prefix rules to evaluate alongside `orsus://` (and legacy `orsus://`), Markdown links, and `[[...]]` wikilinks. */
  readonly rules?: readonly EntityPrefixRule[]
  /** When false, skip shorthand prefix scanning and match only explicit URIs, links, and wikilinks. */
  readonly includeShorthand?: boolean
}

const KIND_RE = /^[a-z][a-z0-9_-]*$/u
const URI_TAIL_STOP_CHARS = new Set([' ', '\t', '\r', '\n', ')', ']', '}', '>', '"', "'", '`', ',', ';'])
const WIKILINK_KIND_RE = /^([a-z][a-z0-9_-]*):([^\s|\]#]+)(?:#([^|\]]+))?$/u

/** Built-in shorthand prefix rules shared across Host indexing and Client rendering. */
export const DEFAULT_ENTITY_PREFIX_RULES: readonly EntityPrefixRule[] = Object.freeze([
  { name: 'task-key', kind: 'task', pattern: /\b(CAN-\d+)\b/u, extractId: m => m[1] ?? m[0] },
  { name: 'doc-prefix', kind: 'doc', pattern: /\bdoc:([A-Za-z0-9._-]+)\b/u, extractId: m => m[1] ?? m[0] },
  { name: 'db-prefix', kind: 'db', pattern: /\bdb:([A-Za-z0-9._-]+)\b/u, extractId: m => m[1] ?? m[0] },
  { name: 'goal-prefix', kind: 'goal', pattern: /\bgoal:([A-Za-z0-9._-]+)\b/u, extractId: m => m[1] ?? m[0] },
  { name: 'project-prefix', kind: 'project', pattern: /\bproj:([A-Za-z0-9._-]+)\b/u, extractId: m => m[1] ?? m[0] },
  { name: 'run-prefix', kind: 'run', pattern: /\brun:([A-Za-z0-9._-]+)\b/u, extractId: m => m[1] ?? m[0] },
  { name: 'session-prefix', kind: 'session', pattern: /\bsession:([A-Za-z0-9._-]+)\b/u, extractId: m => m[1] ?? m[0] },
  { name: 'person-prefix', kind: 'person', pattern: /\bperson:([A-Za-z0-9._-]+)\b/u, extractId: m => m[1] ?? m[0] },
  { name: 'agent-prefix', kind: 'agent', pattern: /\bagent:([A-Za-z0-9._-]+)\b/u, extractId: m => m[1] ?? m[0] },
  { name: 'file-prefix', kind: 'file', pattern: /\bfile:([A-Za-z0-9._/\-]+)\b/u, extractId: m => m[1] ?? m[0] },
])

function safeDecode(value: string): string | undefined {
  try {
    return decodeURIComponent(value)
  } catch {
    return undefined
  }
}

/**
 * Format a canonical `orsus://<kind>/<id>[?space=<spaceId>][#<anchor>]` URI.
 * @param ref - entity kind, id, and optional space/anchor.
 * @returns canonical URI string.
 */
export function formatEntityUri(ref: Pick<EntityRef, 'kind' | 'id' | 'spaceId' | 'anchor'>): string {
  const kind = ref.kind.trim().toLowerCase()
  if (!KIND_RE.test(kind)) {
    throw new Error(`Invalid entity kind '${ref.kind}' for orsus:// URI`)
  }
  const id = ref.id.trim()
  if (id === '') {
    throw new Error(`Entity id for kind '${kind}' must be non-empty`)
  }
  let uri = `${ENTITY_URI_SCHEME}${kind}/${encodeURIComponent(id)}`
  if (ref.spaceId !== undefined && ref.spaceId.trim() !== '') {
    uri += `?space=${encodeURIComponent(ref.spaceId.trim())}`
  }
  if (ref.anchor !== undefined && ref.anchor.trim() !== '') {
    uri += `#${encodeURIComponent(ref.anchor.trim())}`
  }
  return uri
}

const ENTITY_KIND_ALIASES: Readonly<Record<string, string>> = {
  page: 'doc',
  document: 'doc',
  objective: 'goal',
  member: 'person',
}

function normalizeEntityKind(rawKind: string): string {
  const lower = rawKind.toLowerCase()
  return ENTITY_KIND_ALIASES[lower] ?? lower
}

/**
 * Parse an `orsus://<kind>/<id>[?space=<spaceId>][#<anchor>]` (or legacy `cantilune://` / `dsh://` or two-segment `workspace/<kind>/<id>`) URI.
 * @param raw - candidate URI string.
 * @returns parsed components, or undefined when malformed.
 */
export function parseEntityUri(raw: string): ParsedEntityUri | undefined {
  const trimmed = raw.trim()
  const scheme = matchEntityUriScheme(trimmed)
  if (scheme === undefined) return undefined
  const body = trimmed.slice(scheme.length)
  if (body === '') return undefined

  let main = body
  let anchor: string | undefined
  const hashIdx = main.indexOf('#')
  if (hashIdx >= 0) {
    const rawAnchor = main.slice(hashIdx + 1)
    main = main.slice(0, hashIdx)
    if (rawAnchor !== '') {
      const decodedAnchor = safeDecode(rawAnchor)
      if (decodedAnchor === undefined) return undefined
      anchor = decodedAnchor
    }
  }

  let spaceId: string | undefined
  const queryIdx = main.indexOf('?')
  if (queryIdx >= 0) {
    const queryStr = main.slice(queryIdx + 1)
    main = main.slice(0, queryIdx)
    for (const pair of queryStr.split('&')) {
      if (pair === '') continue
      const eq = pair.indexOf('=')
      const key = eq >= 0 ? pair.slice(0, eq) : pair
      const val = eq >= 0 ? pair.slice(eq + 1) : ''
      if (key === 'space' && val !== '') {
        const decodedSpace = safeDecode(val)
        if (decodedSpace === undefined) return undefined
        spaceId = decodedSpace
      }
    }
  }

  const slashIdx = main.indexOf('/')
  if (slashIdx <= 0) return undefined
  let kindSegment = main.slice(0, slashIdx).toLowerCase()
  let rawId = main.slice(slashIdx + 1)
  if (kindSegment === 'workspace') {
    const nestedSlash = rawId.indexOf('/')
    if (nestedSlash <= 0) return undefined
    kindSegment = rawId.slice(0, nestedSlash).toLowerCase()
    rawId = rawId.slice(nestedSlash + 1)
  }
  const kind = normalizeEntityKind(kindSegment)
  if (!KIND_RE.test(kind) || rawId === '') return undefined
  const id = safeDecode(rawId)
  if (id === undefined || id.trim() === '') return undefined

  return {
    kind,
    id,
    ...(spaceId === undefined ? {} : { spaceId }),
    ...(anchor === undefined ? {} : { anchor }),
    raw: trimmed,
  }
}

/**
 * Whether a string is a valid `orsus://` (or legacy `orsus://`) entity URI.
 * @param raw - candidate string.
 * @returns true when {@link parseEntityUri} succeeds.
 */
export function isEntityUri(raw: string): boolean {
  return parseEntityUri(raw) !== undefined
}

/**
 * Format an entity reference as a standard Markdown link `[label](orsus://...)`.
 * @param ref - reference fields and optional label.
 * @returns Markdown link string.
 */
export function formatEntityMarkdownLink(
  ref: Pick<EntityRef, 'kind' | 'id' | 'spaceId' | 'anchor' | 'label'>,
): string {
  const uri = formatEntityUri(ref)
  const label = (ref.label?.trim() || `${ref.kind}:${ref.id}`).replace(/[\[\]]/gu, '')
  return `[${label}](${uri})`
}

/**
 * Format an entity reference as a wikilink `[[kind:id|label]]` or `[[kind:id]]`.
 * @param ref - reference fields.
 * @returns wikilink string.
 */
export function formatEntityWikilink(ref: Pick<EntityRef, 'kind' | 'id' | 'label'>): string {
  const cleanLabel = ref.label?.trim().replace(/[\[\]|]/gu, '')
  if (cleanLabel !== undefined && cleanLabel !== '') {
    return `[[${ref.kind}:${ref.id}|${cleanLabel}]]`
  }
  return `[[${ref.kind}:${ref.id}]]`
}

/**
 * Stable deduplication key for an {@link EntityRef}.
 * @param ref - entity reference.
 * @returns unique key string.
 */
export function entityRefKey(ref: Pick<EntityRef, 'kind' | 'id' | 'spaceId' | 'anchor'>): string {
  return `${ref.kind}\0${ref.id}\0${ref.spaceId ?? ''}\0${ref.anchor ?? ''}`
}

interface TextSegment {
  readonly start: number
  readonly end: number
  readonly text: string
}

/** Partition prose into non-code segments by skipping fenced code blocks and inline code spans. */
function collectProseSegments(source: string): TextSegment[] {
  const segments: TextSegment[] = []
  const len = source.length
  let cursor = 0
  let segStart = 0
  let atLineStart = true

  while (cursor < len) {
    if (atLineStart) {
      let ws = cursor
      while (ws < len && (source[ws] === ' ' || source[ws] === '\t')) ws += 1
      const fenceChar = source[ws]
      if ((fenceChar === '`' || fenceChar === '~') && source[ws + 1] === fenceChar && source[ws + 2] === fenceChar) {
        let fenceLen = 3
        while (ws + fenceLen < len && source[ws + fenceLen] === fenceChar) fenceLen += 1
        if (segStart < cursor) {
          segments.push({ start: segStart, end: cursor, text: source.slice(segStart, cursor) })
        }
        // Advance past opening fence line.
        let pos = ws + fenceLen
        while (pos < len && source[pos] !== '\n') pos += 1
        if (pos < len) pos += 1
        // Scan until closing fence of at least `fenceLen` chars on its own line.
        while (pos < len) {
          let lineWs = pos
          while (lineWs < len && (source[lineWs] === ' ' || source[lineWs] === '\t')) lineWs += 1
          let closeLen = 0
          while (lineWs + closeLen < len && source[lineWs + closeLen] === fenceChar) closeLen += 1
          let lineEnd = lineWs + closeLen
          while (lineEnd < len && source[lineEnd] !== '\n') lineEnd += 1
          const rest = source.slice(lineWs + closeLen, lineEnd).trim()
          const nextPos = lineEnd < len ? lineEnd + 1 : len
          if (closeLen >= fenceLen && rest === '') {
            pos = nextPos
            break
          }
          pos = nextPos
        }
        cursor = pos
        segStart = cursor
        atLineStart = true
        continue
      }
    }

    const ch = source[cursor] ?? ''
    if (ch === '\\' && cursor + 1 < len) {
      cursor += 2
      atLineStart = false
      continue
    }

    if (ch === '`') {
      let ticks = 1
      while (cursor + ticks < len && source[cursor + ticks] === '`') ticks += 1
      const closer = '`'.repeat(ticks)
      const closeIdx = source.indexOf(closer, cursor + ticks)
      if (closeIdx >= 0) {
        if (segStart < cursor) {
          segments.push({ start: segStart, end: cursor, text: source.slice(segStart, cursor) })
        }
        cursor = closeIdx + ticks
        segStart = cursor
        atLineStart = false
        continue
      }
    }

    atLineStart = ch === '\n'
    cursor += 1
  }

  if (segStart < len) {
    segments.push({ start: segStart, end: len, text: source.slice(segStart, len) })
  }
  return segments
}

function isEscaped(source: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && source[i] === '\\'; i -= 1) backslashes += 1
  return backslashes % 2 === 1
}

function isStandaloneLine(source: string, start: number, end: number): boolean {
  let lineStart = start
  while (lineStart > 0 && source[lineStart - 1] !== '\n' && source[lineStart - 1] !== '\r') lineStart -= 1
  let lineEnd = end
  while (lineEnd < source.length && source[lineEnd] !== '\n' && source[lineEnd] !== '\r') lineEnd += 1
  const before = source.slice(lineStart, start).trim()
  const after = source.slice(end, lineEnd).trim()
  return before === '' && after === ''
}

function trimTrailingPunctuation(raw: string): string {
  const minLength = matchEntityUriScheme(raw)?.length ?? ENTITY_URI_SCHEME.length
  let end = raw.length
  while (end > minLength) {
    const last = raw[end - 1] ?? ''
    if (last === '.' || last === '!' || last === '?' || last === ':') {
      end -= 1
      continue
    }
    break
  }
  return raw.slice(0, end)
}

function overlaps(ranges: readonly { readonly start: number; readonly end: number }[], start: number, end: number): boolean {
  for (const existing of ranges) {
    if (start < existing.end && end > existing.start) return true
  }
  return false
}

/**
 * Scan text for all entity references (`[label](orsus://...)`, bare `orsus://...`, legacy `orsus://...`,
 * `[[kind:id|label]]`, and shorthand prefixes such as `CAN-42`) while ignoring fenced code blocks, inline code
 * spans, and backslash escapes.
 * @param text - source Markdown or plain prose.
 * @param options - optional custom prefix rules and shorthand toggle.
 * @returns non-overlapping matches sorted in ascending document order.
 */
export function scanEntityRefs(text: string, options: ScanEntityRefsOptions = {}): EntityRefMatch[] {
  if (text === '') return []
  const matches: EntityRefMatch[] = []
  const excluded: { readonly start: number; readonly end: number }[] = []
  const segments = collectProseSegments(text)

  // Pass 1: Markdown links `[label](orsus://...)` (and legacy `cantilune://`, `dsh://`) and embed links
  const mdLinkRe = /(!?)\[([^\]\n]*)\]\(((?:orsus|cantilune|dsh):\/\/[^)\s]+)\)/gu
  for (const seg of segments) {
    mdLinkRe.lastIndex = 0
    for (let m = mdLinkRe.exec(seg.text); m !== null; m = mdLinkRe.exec(seg.text)) {
      const start = seg.start + m.index
      const end = start + m[0].length
      if (isEscaped(text, start)) {
        excluded.push({ start, end })
        continue
      }
      const uriRaw = m[3]
      if (uriRaw === undefined) continue
      const parsed = parseEntityUri(uriRaw)
      if (parsed === undefined) continue
      const bang = m[1] === '!'
      const label = m[2]?.trim()
      const display: EntityRefDisplay = bang || isStandaloneLine(text, start, end) ? 'embed' : 'inline'
      matches.push({
        ref: {
          kind: parsed.kind,
          id: parsed.id,
          ...(parsed.spaceId === undefined ? {} : { spaceId: parsed.spaceId }),
          ...(parsed.anchor === undefined ? {} : { anchor: parsed.anchor }),
          ...(label === undefined || label === '' ? {} : { label }),
          display,
        },
        start,
        end,
        raw: m[0],
        syntax: 'markdown-link',
      })
    }
  }

  // Pass 2: Wikilinks `[[kind:id|label]]`, `[[orsus://...|label]]`, `[[orsus://...|label]]`, and `![[...]]`
  const wikiRe = /(!?)\[\[([^\]\n]+)\]\]/gu
  for (const seg of segments) {
    wikiRe.lastIndex = 0
    for (let m = wikiRe.exec(seg.text); m !== null; m = wikiRe.exec(seg.text)) {
      const start = seg.start + m.index
      const end = start + m[0].length
      if (isEscaped(text, start)) {
        excluded.push({ start, end })
        continue
      }
      if (overlaps(matches, start, end) || overlaps(excluded, start, end)) continue
      const bang = m[1] === '!'
      const inner = (m[2] ?? '').trim()
      const pipeIdx = inner.indexOf('|')
      const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim()
      const labelPart = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : undefined

      let ref: EntityRef | undefined
      if (matchEntityUriScheme(targetPart) !== undefined) {
        const parsed = parseEntityUri(targetPart)
        if (parsed !== undefined) {
          ref = {
            kind: parsed.kind,
            id: parsed.id,
            ...(parsed.spaceId === undefined ? {} : { spaceId: parsed.spaceId }),
            ...(parsed.anchor === undefined ? {} : { anchor: parsed.anchor }),
            ...(labelPart === undefined || labelPart === '' ? {} : { label: labelPart }),
            display: bang || isStandaloneLine(text, start, end) ? 'embed' : 'inline',
          }
        }
      } else {
        const km = WIKILINK_KIND_RE.exec(targetPart)
        if (km !== null && km[1] !== undefined && km[2] !== undefined) {
          ref = {
            kind: km[1].toLowerCase(),
            id: km[2],
            ...(km[3] === undefined || km[3] === '' ? {} : { anchor: km[3] }),
            ...(labelPart === undefined || labelPart === '' ? {} : { label: labelPart }),
            display: bang || isStandaloneLine(text, start, end) ? 'embed' : 'inline',
          }
        }
      }
      if (ref !== undefined) {
        matches.push({ ref, start, end, raw: m[0], syntax: 'wikilink' })
      }
    }
  }

  // Pass 3: Bare `orsus://...` and legacy `orsus://...` URIs
  for (const seg of segments) {
    let searchFrom = 0
    for (;;) {
      let idx = -1
      let matchedScheme: string | undefined
      for (const scheme of ACCEPTED_ENTITY_URI_SCHEMES) {
        const found = seg.text.indexOf(scheme, searchFrom)
        if (found >= 0 && (idx < 0 || found < idx)) {
          idx = found
          matchedScheme = scheme
        }
      }
      if (idx < 0 || matchedScheme === undefined) break
      let cursor = idx + matchedScheme.length
      while (cursor < seg.text.length && !URI_TAIL_STOP_CHARS.has(seg.text[cursor] ?? '')) cursor += 1
      const candidate = trimTrailingPunctuation(seg.text.slice(idx, cursor))
      const start = seg.start + idx
      const end = start + candidate.length
      searchFrom = idx + Math.max(candidate.length, matchedScheme.length)
      if (isEscaped(text, start) || overlaps(matches, start, end) || overlaps(excluded, start, end)) continue
      const parsed = parseEntityUri(candidate)
      if (parsed === undefined) continue
      matches.push({
        ref: {
          kind: parsed.kind,
          id: parsed.id,
          ...(parsed.spaceId === undefined ? {} : { spaceId: parsed.spaceId }),
          ...(parsed.anchor === undefined ? {} : { anchor: parsed.anchor }),
          display: isStandaloneLine(text, start, end) ? 'embed' : 'inline',
        },
        start,
        end,
        raw: candidate,
        syntax: 'uri',
      })
    }
  }

  // Pass 4: Shorthand prefix rules (`CAN-42`, `doc:abc`, etc.)
  if (options.includeShorthand !== false) {
    const rules = options.rules ?? DEFAULT_ENTITY_PREFIX_RULES
    for (const rule of rules) {
      const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`
      const regex = new RegExp(rule.pattern.source, flags)
      for (const seg of segments) {
        regex.lastIndex = 0
        for (let m = regex.exec(seg.text); m !== null; m = regex.exec(seg.text)) {
          if (m[0].length === 0) {
            regex.lastIndex += 1
            continue
          }
          const start = seg.start + m.index
          const end = start + m[0].length
          if (isEscaped(text, start) || overlaps(matches, start, end) || overlaps(excluded, start, end)) continue
          const id = (rule.extractId ? rule.extractId(m) : (m[1] ?? m[0])).trim()
          if (id === '') continue
          matches.push({
            ref: {
              kind: rule.kind,
              id,
              display: 'inline',
            },
            start,
            end,
            raw: m[0],
            syntax: 'shorthand',
          })
        }
      }
    }
  }

  matches.sort((a, b) => a.start - b.start || a.end - b.end)
  return matches
}

/**
 * Extract deduplicated {@link EntityRef} targets referenced in a text document in first-seen order.
 * @param text - source Markdown or plain prose.
 * @param options - optional custom prefix rules and shorthand toggle.
 * @returns deduplicated entity references.
 */
export function extractEntityRefs(text: string, options: ScanEntityRefsOptions = {}): EntityRef[] {
  const seen = new Set<string>()
  const out: EntityRef[] = []
  for (const match of scanEntityRefs(text, options)) {
    const key = entityRefKey(match.ref)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(match.ref)
  }
  return out
}

/**
 * Replace matched entity references in text while preserving every unmatched byte verbatim.
 * @param text - source text.
 * @param replacer - replacement function for each match.
 * @param options - scanner options.
 * @returns transformed text.
 */
export function replaceEntityRefs(
  text: string,
  replacer: (match: EntityRefMatch) => string,
  options: ScanEntityRefsOptions = {},
): string {
  const matches = scanEntityRefs(text, options)
  if (matches.length === 0) return text
  const parts: string[] = []
  let cursor = 0
  for (const match of matches) {
    if (match.start > cursor) parts.push(text.slice(cursor, match.start))
    parts.push(replacer(match))
    cursor = match.end
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts.join('')
}

/**
 * Truncate prose containing `orsus://` (and legacy `cantilune://` / `dsh://`) references by visible
 * character budget without ever slicing inside a Markdown link, wikilink, or entity URI token.
 * @param text - source Markdown or plain prose.
 * @param maxVisibleChars - maximum visible character length before appending an ellipsis.
 * @param options - scanner options passed to {@link scanEntityRefs}.
 * @returns entity-safe truncated string preserving intact reference syntax.
 */
export function truncateEntitySafeText(
  text: string,
  maxVisibleChars: number,
  options: ScanEntityRefsOptions = {},
): string {
  const normalized = text.replace(/\s+/gu, ' ').trim()
  if (normalized === '' || maxVisibleChars <= 0) return ''
  const matches = scanEntityRefs(normalized, options)
  if (matches.length === 0) {
    return normalized.length <= maxVisibleChars ? normalized : `${normalized.slice(0, Math.max(1, maxVisibleChars - 1)).trimEnd()}…`
  }

  const parts: string[] = []
  let cursor = 0
  let visibleCount = 0
  let truncated = false

  const appendPlain = (segment: string): boolean => {
    if (segment === '') return false
    const remaining = maxVisibleChars - visibleCount
    if (remaining <= 0) {
      truncated = true
      return true
    }
    if (segment.length <= remaining) {
      parts.push(segment)
      visibleCount += segment.length
      return false
    }
    const sliceLen = Math.max(0, remaining - 1)
    if (sliceLen > 0) parts.push(segment.slice(0, sliceLen).trimEnd())
    visibleCount = maxVisibleChars
    truncated = true
    return true
  }

  for (const match of matches) {
    if (match.start > cursor) {
      if (appendPlain(normalized.slice(cursor, match.start))) break
    }
    const visibleLabel = match.ref.label?.trim() || match.ref.id
    const visibleLen = Math.max(1, visibleLabel.length)
    if (visibleCount > 0 && visibleCount + visibleLen > maxVisibleChars) {
      truncated = true
      break
    }
    parts.push(match.raw)
    visibleCount += visibleLen
    cursor = match.end
    if (visibleCount >= maxVisibleChars) {
      if (cursor < normalized.length) truncated = true
      break
    }
  }

  if (!truncated && cursor < normalized.length) {
    appendPlain(normalized.slice(cursor))
  }

  const out = parts.join('').trimEnd()
  return truncated ? `${out}…` : out
}

/**
 * Strip `orsus://` (and legacy `cantilune://` / `dsh://`) reference markup to plain human-readable labels
 * for single-line sidebar previews and accessibility labels.
 * @param text - source Markdown or prose containing entity references.
 * @param options - scanner options passed to {@link scanEntityRefs}.
 * @returns readable plain text with entity markup replaced by labels.
 */
export function stripEntityRefLinksToText(
  text: string,
  options: ScanEntityRefsOptions = {},
): string {
  return replaceEntityRefs(
    text,
    match => match.ref.label?.trim() || match.ref.id,
    options,
  )
}
