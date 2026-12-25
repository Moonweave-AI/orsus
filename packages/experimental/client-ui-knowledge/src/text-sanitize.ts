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
/** Marks the memory engine adds around a record id: its kind before it, its version or part after it. */
const RECORD_ID_MARKS_RE = /^[a-z]:|(?::v\d+)?(?:#\d+)?$/giu
const INTERNAL_SCHEME_URI_RE = /^([a-z][a-z0-9+.-]*):\/\//iu
const MARKDOWN_LINK_RE = /\[([^\]]{1,120})\]\(([a-z][a-z0-9+.-]*):\/\/([^)\s]*)\)/giu
/** URI characters only, so neither the punctuation nor the unspaced CJK text after a link belongs to it. */
const BARE_SCHEME_URI_RE = /\b([a-z][a-z0-9+.-]*):\/\/([!-(*-\\^-~]*[\w/#=%~-])/giu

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
  const record = trimmed.replace(RECORD_ID_MARKS_RE, '')
  if (HEX_HASH_RE.test(record)) return true
  if (PREFIXED_HEX_ID_RE.test(record) && hasDigit(record)) return true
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

/** Stands for a removed id or link until the text around it is tidied; the private-use character occurs in no prose. */
const REMOVED = '\uE000'
/** Brackets that held nothing but removed ids and separators. */
const EMPTIED_BRACKETS_RE = /\([\s,，、;；:：-]*\uE000[\s,，、;；:：\uE000-]*\)/gu
/** A separator before a removed id that ends the clause. */
const DANGLING_SEPARATOR_RE = /\s*[,，、]\s*\uE000\s*(?=[,，、。！？.!?)]|$)/gu
/** Spaces before a removed id that closing punctuation follows. */
const DANGLING_SPACE_RE = /[ \t]+\uE000(?:[ \t]*\uE000)*(?=[.,;!?。，、！？)])/gu
/** Separators around removed ids at the start of the text. */
const DANGLING_START_RE = /^[\s:：—–\-·,，、]*\uE000[\s:：—–\-·,，、\uE000]*/u

/** Options controlling link preservation during display text sanitization. */
export interface FormatCleanMemoryTextOptions {
  /** Keep `orsus://` entity reference links intact for rich-text renderers (`EntityRichText`). */
  readonly preserveEntityLinks?: boolean | undefined
}

/**
 * Strip opaque machine UUIDs, technical `*Id=` pairs, and internal scheme URIs while preserving
 * human-readable link labels (and optionally keeping `orsus://` entity links for rich renderers).
 * Punctuation is tidied only where something was removed, so `run()` and `.env` stay as written.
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
      return REMOVED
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
    .replace(TECH_ID_PAIR_RE, REMOVED)
    .replace(UUID_TOKEN_RE, REMOVED)
    .replace(EMPTIED_BRACKETS_RE, REMOVED)
    .replace(DANGLING_SEPARATOR_RE, REMOVED)
    .replace(DANGLING_SPACE_RE, '')
    .replace(DANGLING_START_RE, '')
    .replaceAll(REMOVED, '')
    .replace(/\s{2,}/gu, ' ')
    .trim()

  const restored = preservedLinks.reduce(
    (acc, link, index) => acc.replace(`\u0000ORSUS_LINK_${index}\u0000`, link),
    cleaned,
  )
  if (restored.length > 0) return restored
  return tokenMasked
    .replaceAll(REMOVED, '')
    .replace(UUID_TOKEN_RE, '')
    .replace(/\s{2,}/gu, ' ')
    .trim()
}

/** Display fields of a remembered fact after {@link cleanFactFields}. */
export interface CleanedFactFields<V> {
  /** Reference the statement carried, if any. */
  readonly embedded: ReturnType<typeof extractEmbeddedObjectReference>
  readonly statement: string
  readonly entities: string[]
  readonly entity: string | undefined
  /** Input metadata, with `refKind` and `refLabel` added when they came from the statement. */
  readonly metadata: Readonly<Record<string, V | string>> | undefined
}

/**
 * Clean the display fields of a remembered fact: strip opaque ids and internal links from its statement and entities,
 * and keep the reference its statement carried as `refKind` and `refLabel` metadata.
 * @param fact - statement, entities and metadata of one fact.
 * @returns the cleaned fields, the extracted reference, and the input metadata when nothing had to be added.
 */
export function cleanFactFields<V>(fact: {
  readonly statement: string
  readonly entities: readonly string[]
  readonly entity?: string | undefined
  readonly metadata?: Readonly<Record<string, V>> | undefined
}): CleanedFactFields<V> {
  const embedded = extractEmbeddedObjectReference(fact.statement)
  const existingKind = typeof fact.metadata?.['refKind'] === 'string' ? fact.metadata['refKind'] : undefined
  const existingLabel = typeof fact.metadata?.['refLabel'] === 'string' ? fact.metadata['refLabel'] : undefined
  const metadata: CleanedFactFields<V>['metadata'] = embedded !== undefined
    && (existingKind === undefined || existingLabel === undefined)
    ? {
      ...fact.metadata,
      ...(existingKind === undefined ? { refKind: embedded.kind } : {}),
      ...(existingLabel === undefined && embedded.label !== undefined ? { refLabel: embedded.label } : {}),
    }
    : fact.metadata
  return {
    embedded,
    statement: formatCleanMemoryText(fact.statement),
    entities: fact.entities.filter(e => !isOpaqueIdentifier(e)),
    entity: fact.entity !== undefined && !isOpaqueIdentifier(fact.entity) ? fact.entity : undefined,
    metadata,
  }
}
