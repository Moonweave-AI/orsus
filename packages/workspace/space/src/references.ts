/**
 * Portable page, project, and conversation links, plus legacy prose page links.
 * @module @moonweaveai/cantilune-space/src/references
 */

import { z } from 'zod'

const PAGE_LINK = /\[\[([0-9a-fA-F-]{8,})\]\]/g
const LINK_PREFIX = '#cantilune-content='
const identifier = z.string().min(1)
const offset = z.number().int().nonnegative()

/** Half-open source offsets, or an exact block in the pinned page revision. */
export const spaceContentAnchor = z.union([
  z.object({ unit: z.enum(['char', 'line']), start: offset, end: offset }).strict()
    .refine(value => value.end > value.start, 'the source range must be nonempty'),
  z.object({ unit: z.literal('block'), blockId: identifier, start: offset.optional(), end: offset.optional() }).strict()
    .refine(value => value.start === undefined && value.end === undefined
      || value.start !== undefined && value.end !== undefined && value.end > value.start, 'block offsets must form one nonempty range'),
  z.object({ unit: z.literal('blocks'), ranges: z.array(z.object({ blockId: identifier, start: offset, end: offset }).strict()
    .refine(value => value.end > value.start, 'each selected block range must be nonempty')).min(1).readonly() }).strict(),
])

/** Portable identities; an anchored source always includes its immutable revision or file digest. */
export const spaceContentReference = z.union([
  z.object({ type: z.literal('page'), spaceId: identifier, pageId: identifier, revisionId: identifier.optional(),
    anchor: spaceContentAnchor.optional() }).strict().refine(value => value.anchor === undefined || value.revisionId !== undefined,
    'a page selection needs its revision'),
  z.object({ type: z.literal('project'), spaceId: identifier, mountId: identifier.nullable(), path: z.string(),
    kind: z.enum(['file', 'directory']), digest: identifier.optional(), anchor: spaceContentAnchor.optional() }).strict()
    .refine(value => value.anchor === undefined || value.kind === 'file' && value.digest !== undefined
      && value.anchor.unit !== 'block' && value.anchor.unit !== 'blocks',
    'a file selection needs its digest'),
  z.object({ type: z.literal('session'), sessionId: identifier, seq: offset.optional() }).strict(),
])

/** Validated reference target shared by workspace and conversation surfaces. */
export type SpaceContentReference = z.infer<typeof spaceContentReference>
/** Validated half-open text offsets or page block selection. */
export type SpaceContentAnchor = z.infer<typeof spaceContentAnchor>

/**
 * Encode an internal target using a browser-safe URL fragment.
 * @param reference - exact target and optional fixed selection.
 * @returns portable link that contains no local absolute path or copied body.
 */
export function contentReferenceLink(reference: SpaceContentReference): string {
  const value = encodeURIComponent(JSON.stringify(spaceContentReference.parse(reference)))
    .replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${LINK_PREFIX}${value}`
}

/**
 * Decode a workspace content link without granting access to its target.
 * @param value - fragment or absolute document URL.
 * @returns validated target, or null for a different or malformed link.
 */
export function parseContentReferenceLink(value: string): SpaceContentReference | null {
  try {
    const hash = value.startsWith('#') ? value : new URL(value).hash
    if (!hash.startsWith(LINK_PREFIX)) return null
    const parsed = spaceContentReference.safeParse(JSON.parse(decodeURIComponent(hash.slice(LINK_PREFIX.length))))
    return parsed.success ? parsed.data : null
  } catch (error) { void error; return null }
}

/**
 * Read explicit internal links from authored source without following or authorizing them.
 * @param text - persisted text or Markdown.
 * @returns valid references in authored order.
 */
export function contentReferences(text: string): SpaceContentReference[] {
  return [...text.matchAll(/#cantilune-content=[^\s)<>"']+/g)].flatMap((match) => {
    const reference = parseContentReferenceLink(match[0])
    return reference === null ? [] : [reference]
  })
}

/** One actual occurrence in immutable source text, independent of logical target deduplication. */
export interface PageReferenceOccurrence {
  readonly pageId: string
  readonly spaceId?: string
  readonly revisionId?: string
  readonly anchor?: SpaceContentAnchor
  readonly offset: number
  readonly length: number
  readonly ordinal: number
}

/**
 * Locate every authored page-link occurrence without following it or fabricating historical positions.
 * @param text - Exact persisted revision text; offsets count UTF-16 code units.
 * @returns source-ordered occurrences, retaining repeated links to the same target.
 */
export function pageReferenceOccurrences(text: string): PageReferenceOccurrence[] {
  const found: Omit<PageReferenceOccurrence, 'ordinal'>[] = []
  for (const match of text.matchAll(PAGE_LINK)) {
    if (match[1] !== undefined) found.push({ pageId: match[1], offset: match.index, length: match[0].length })
  }
  for (const match of text.matchAll(/#cantilune-content=[^\s)<>"']+/g)) {
    const ref = parseContentReferenceLink(match[0])
    if (ref?.type !== 'page') continue
    found.push({ pageId: ref.pageId, spaceId: ref.spaceId,
      ...(ref.revisionId === undefined ? {} : { revisionId: ref.revisionId }), ...(ref.anchor === undefined ? {} : { anchor: ref.anchor }),
      offset: match.index, length: match[0].length })
  }
  return found.sort((a, b) => a.offset - b.offset).map((value, ordinal) => ({ ...value, ordinal }))
}

/**
 * Page ids linked from one body.
 * @param text - prose that may contain `[[pageId]]` links.
 * @returns unique ids in first-seen order.
 */
export function pageReferences(text: string): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(PAGE_LINK)) {
    const id = match[1]
    /* v8 ignore next -- regex capture is present whenever the pattern matches */
    if (id === undefined) continue
    if (seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  for (const reference of contentReferences(text)) {
    if (reference.type !== 'page' || seen.has(reference.pageId)) continue
    seen.add(reference.pageId)
    ids.push(reference.pageId)
  }
  return ids
}

/** One reference written in text, with the identity under which a rewrite may keep it. */
export interface AuthoredReference {
  /** Two occurrences with one key name the same target. */
  readonly key: string
  readonly kind: 'a [[page]] link' | 'a workspace page link' | 'a project file link' | 'a conversation link' | 'a malformed workspace link'
  /** Present for a link that names a page, with the space and fixed revision it also names. */
  readonly page?: { readonly pageId: string; readonly spaceId?: string; readonly revisionId?: string }
}

const WIKI_TARGET = /\[\[\s*([0-9a-fA-F-]{8,})(?=[\s#|\]])/g
const CONTENT_TOKEN = /cantilune-content=[^\s)<>"']*/g
const PROJECT_TOKEN = /cantilune-project=[^)>"'\n]*/g
const NAMED_ENTITIES: Readonly<Record<string, string>> = { num: '#', equals: '=', percnt: '%', lbrack: '[', lsqb: '[',
  rbrack: ']', rsqb: ']' }

/** Undo the Markdown character references and backslash escapes that can spell a link without its literal text. */
function decodeMarkdown(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-z]+));/g, (match, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined) return NAMED_ENTITIES[name] ?? match
    // The pattern captures exactly one of the three groups, so hex digits remain when the others are absent.
    const code = Number(decimal ?? `0x${String(hex)}`)
    return code <= 0x10ffff ? String.fromCodePoint(code) : match
  }).replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

function writtenReferences(text: string): AuthoredReference[] {
  const found: AuthoredReference[] = []
  for (const match of text.matchAll(WIKI_TARGET)) {
    const pageId = String(match[1])
    found.push({ key: `page:${pageId}`, kind: 'a [[page]] link', page: { pageId } })
  }
  // An unreadable link keeps the rest of its line as identity, so a truncated token cannot stand for another target.
  const malformed = (index: number): AuthoredReference => {
    const end = text.indexOf('\n', index)
    return { key: `malformed:${text.slice(index, end < 0 ? text.length : end)}`, kind: 'a malformed workspace link' }
  }
  for (const match of text.matchAll(CONTENT_TOKEN)) {
    const reference = parseContentReferenceLink(`#${match[0]}`)
    if (reference === null) found.push(malformed(match.index))
    else if (reference.type === 'page') {
      found.push({ key: `page:${reference.pageId}`, kind: 'a workspace page link', page: { pageId: reference.pageId,
        spaceId: reference.spaceId, ...(reference.revisionId === undefined ? {} : { revisionId: reference.revisionId }) } })
    } else {
      found.push({ key: `target:${JSON.stringify(reference)}`,
        kind: reference.type === 'project' ? 'a project file link' : 'a conversation link' })
    }
  }
  for (const match of text.matchAll(PROJECT_TOKEN)) found.push({ key: match[0], kind: 'a project file link' })
  return found
}

/**
 * Find the references a replacement text adds. Page links are identified by page id, other links by their exact
 * target. Literal text and its Markdown-decoded form are each compared with the same form of the replaced text.
 * @param next - replacement text.
 * @param previous - text being replaced.
 * @returns references of `next` whose target `previous` does not name.
 */
export function introducedReferences(next: string, previous: string): AuthoredReference[] {
  return [(text: string) => text, decodeMarkdown].flatMap((form) => {
    const kept = new Set(writtenReferences(form(previous)).map(reference => reference.key))
    return writtenReferences(form(next)).filter(reference => !kept.has(reference.key))
  })
}
