/**
 * Pure text sanitization and structured entity-reference extraction shared by both Host
 * (`controller.ts`) and Client (`model.ts`, `QuestionMode.tsx`, `entity-adapters.tsx`).
 * Uses general RFC-4122 UUID, technical key-value identifier, and structured `<scheme>://<kind>/<id>`
 * URI parsing without language-specific keyword heuristics.
 * @module @moonweaveai/orsus-experimental-client-ui-knowledge/text-sanitize
 */

/** Typed object category resolved from structured URI entity kinds or schema metadata. */
export type EmbeddedObjectReferenceKind = 'task' | 'page' | 'project' | 'comms' | 'goal' | 'session' | 'manual'

/** Structured entity reference extracted from stored text before display sanitization. */
export interface EmbeddedObjectReference {
  readonly kind: EmbeddedObjectReferenceKind
  readonly label?: string | undefined
}

const UUID_PART = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const PREFIXED_UUID_PART = `(?:[a-z][a-z0-9_-]{0,23}[-_:])?${UUID_PART}`
const UUID_RE = new RegExp(UUID_PART, 'iu')
const UUID_TOKEN_RE = new RegExp(`(?<![a-z0-9_-])${PREFIXED_UUID_PART}(?![a-z0-9_-])`, 'giu')
const TECH_ID_PAIR_RE = new RegExp(
  '\\b[a-z][a-z0-9_]*Id\\s*[=:]\\s*[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\\b',
  'giu',
)
const HEX_HASH_RE = /^[0-9a-f]{16,}$/iu
const PREFIXED_HEX_ID_RE = /^[a-z][a-z0-9_-]{1,23}[-_][0-9a-f-]{8,}$/iu
const INTERNAL_SCHEME_URI_RE = /^([a-z][a-z0-9+.-]*):\/\//iu
const MARKDOWN_LINK_RE = /\[([^\]]{1,120})\]\(([a-z][a-z0-9+.-]*):\/\/([^)\s]*)\)/giu
const BARE_SCHEME_URI_RE = /\b([a-z][a-z0-9+.-]*):\/\/([^\s)\]]+)/giu

const PUBLIC_WEB_SCHEMES: ReadonlySet<string> = new Set(['http', 'https', 'mailto'])

const ENTITY_URI_KIND_MAP: Readonly<Record<string, EmbeddedObjectReferenceKind>> = {
  task: 'task',
  project: 'project',
  page: 'page',
  doc: 'page',
  document: 'page',
  goal: 'goal',
  comms: 'comms',
  channel: 'comms',
  message: 'comms',
  session: 'session',
}

function isInternalScheme(scheme: string): boolean {
  return !PUBLIC_WEB_SCHEMES.has(scheme.toLowerCase())
}

function mapEntityKind(rawKind: string): EmbeddedObjectReferenceKind | undefined {
  return ENTITY_URI_KIND_MAP[rawKind.toLowerCase()]
}

function hasDigit(value: string): boolean {
  return /\d/.test(value)
}

/**
 * Check whether an entity name or label is an opaque machine identifier (UUID, prefixed hex ID,
 * internal entity URI, or long hex hash) that should never surface directly in the UI.
 * @param value - candidate display string.
 * @returns true when the string is or contains an opaque machine identifier.
 */
export function isOpaqueIdentifier(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return true
  if (UUID_RE.test(trimmed)) return true
  if (HEX_HASH_RE.test(trimmed)) return true
  if (PREFIXED_HEX_ID_RE.test(trimmed) && hasDigit(trimmed)) return true
  const schemeMatch = INTERNAL_SCHEME_URI_RE.exec(trimmed)
  if (schemeMatch !== null && schemeMatch[1] !== undefined && isInternalScheme(schemeMatch[1])) return true
  return false
}

/**
 * Extract a structured entity reference (e.g. `[Title](orsus://task/<id>)` or `orsus://project/<id>`)
 * from stored memory text so UI surfaces can render a typed reference chip without exposing raw IDs.
 * @param text - raw memory statement or summary.
 * @returns extracted reference kind and optional human label, or undefined when none is present.
 */
export function extractEmbeddedObjectReference(text: string): EmbeddedObjectReference | undefined {
  const mdRegex = new RegExp(MARKDOWN_LINK_RE.source, MARKDOWN_LINK_RE.flags)
  let mdMatch = mdRegex.exec(text)
  while (mdMatch !== null) {
    const rawLabel = mdMatch[1]?.trim()
    const scheme = mdMatch[2]
    const rest = mdMatch[3]
    if (scheme !== undefined && rest !== undefined && isInternalScheme(scheme)) {
      const slashIdx = rest.indexOf('/')
      const kindSegment = slashIdx > 0 ? rest.slice(0, slashIdx) : rest
      const kind = mapEntityKind(kindSegment)
      if (kind !== undefined) {
        const label = rawLabel !== undefined && rawLabel.length > 0 && !isOpaqueIdentifier(rawLabel)
          ? rawLabel
          : undefined
        return { kind, ...(label === undefined ? {} : { label }) }
      }
    }
    mdMatch = mdRegex.exec(text)
  }

  const bareRegex = new RegExp(BARE_SCHEME_URI_RE.source, BARE_SCHEME_URI_RE.flags)
  let bareMatch = bareRegex.exec(text)
  while (bareMatch !== null) {
    const scheme = bareMatch[1]
    const rest = bareMatch[2]
    if (scheme !== undefined && rest !== undefined && isInternalScheme(scheme)) {
      const slashIdx = rest.indexOf('/')
      const kindSegment = slashIdx > 0 ? rest.slice(0, slashIdx) : rest
      const kind = mapEntityKind(kindSegment)
      if (kind !== undefined) return { kind }
    }
    bareMatch = bareRegex.exec(text)
  }

  return undefined
}

/** Options controlling link preservation during display text sanitization. */
export interface FormatCleanMemoryTextOptions {
  /** Keep `orsus://` entity reference links intact for rich-text renderers (`EntityRichText`). */
  readonly preserveEntityLinks?: boolean | undefined
}

/**
 * Strip opaque machine UUIDs, technical `*Id=` pairs, and internal scheme URIs while preserving
 * human-readable link labels (and optionally keeping `orsus://` entity links for rich renderers).
 * @param text - stored statement, citation excerpt, lifecycle reason, or episode summary.
 * @param options - optional link preservation flags for rich-text surfaces.
 * @returns sanitized readable prose with zero raw UUIDs.
 */
export function formatCleanMemoryText(text: string, options?: FormatCleanMemoryTextOptions): string {
  const preserveEntityLinks = options?.preserveEntityLinks === true
  const withoutLinks = text
    .replace(MARKDOWN_LINK_RE, (full, label: string, scheme: string) => {
      if (preserveEntityLinks && scheme.toLowerCase() === 'orsus') return full
      return label
    })
    .replace(BARE_SCHEME_URI_RE, (full, scheme: string) => {
      const lower = scheme.toLowerCase()
      if (PUBLIC_WEB_SCHEMES.has(lower)) return full
      if (preserveEntityLinks && lower === 'orsus') return full
      return ''
    })

  // Protect preserved `orsus://...` links from UUID stripping when rich links are kept.
  const preservedLinks: string[] = []
  const tokenMasked = preserveEntityLinks
    ? withoutLinks.replace(/\[([^\]]{1,120})\]\(orsus:\/\/[^)\s]+\)|\borsus:\/\/[^\s)\]]+/giu, (match) => {
      const placeholder = `\u0000ORSUS_LINK_${preservedLinks.length}\u0000`
      preservedLinks.push(match)
      return placeholder
    })
    : withoutLinks

  const cleaned = tokenMasked
    .replace(TECH_ID_PAIR_RE, '')
    .replace(UUID_TOKEN_RE, '')
    .replace(/\(\s*[,，、;；:：-]*\s*\)/gu, '')
    .replace(/\s*[,，、]\s*(?=[,，、。！？.!?]|$)/gu, '')
    .replace(/[ \t]+([.,;!?。，、！？])/gu, '$1')
    .replace(/^[\s:：—–\-·,，、]+/u, '')
    .replace(/\s{2,}/gu, ' ')
    .trim()

  const restored = preservedLinks.reduce(
    (acc, link, index) => acc.replace(`\u0000ORSUS_LINK_${index}\u0000`, link),
    cleaned,
  )
  if (restored.length > 0) return restored
  return tokenMasked
    .replace(UUID_TOKEN_RE, '')
    .replace(/\s{2,}/gu, ' ')
    .trim()
}
