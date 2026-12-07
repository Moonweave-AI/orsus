/**
 * Write preparation: validation, the Zotero request body, the exact view an approver sees, the content digest that ties an
 * approval to one write, and the ledger that hands each approval to its write once.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero/write
 */

import { createHash } from 'node:crypto'
import type { ToolCallId } from '@moonweaveai/cantilune-llm'
import type { SessionId } from '@moonweaveai/cantilune-session'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { ZoteroSpec } from './config.ts'
import { ZoteroError } from './errors.ts'
import type { ZoteroItemFields, ZoteroNewCreator, ZoteroNewItem, ZoteroWriteRequest } from './types.ts'

/** A write checked and ready to send. */
export interface PreparedWrite {
  /** SHA-256 of the library and the normalized write; the gate records it and the service compares it. */
  readonly digest: string
  /** Complete text an approver reads before the write runs. */
  readonly view: string
  /** Zotero method and path below the library. */
  readonly method: 'POST' | 'PATCH'
  /** Path below the library. */
  readonly path: string
  /** JSON body. */
  readonly body: string
  /** `Last-Modified-Version` the write must still find, for an update. */
  readonly unmodifiedSince?: number | undefined
}

// One line of a field is bounded by Zotero's own field limits, not by a deployment choice, so it is a fixed limit.
const MAX_LINE = 1000
// Control characters, invisible formatting and bidirectional overrides, and line or paragraph separators: an approver would not see them.
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/u
const ITEM_TYPE = /^[A-Za-z][A-Za-z0-9]{0,63}$/

function invalid(message: string): ZoteroError {
  return new ZoteroError(message, 'ZOTERO_INPUT_INVALID')
}

function line(label: string, value: string, max = MAX_LINE): string {
  const trimmed = value.trim()
  if (trimmed === '') throw invalid(`${label} must not be empty`)
  if (HIDDEN.test(trimmed) || trimmed.length > max) throw invalid(`${label} must be one line of at most ${max} characters without control or invisible characters`)
  return trimmed
}

function prose(label: string, value: string, max: number): string {
  const collapsed = value.replace(/\s+/g, ' ').trim()
  if (collapsed === '') throw invalid(`${label} must not be empty`)
  if (HIDDEN.test(collapsed) || collapsed.length > max) throw invalid(`${label} must be at most ${max} characters without control or invisible characters`)
  return collapsed
}

function tagList(tags: readonly string[] | undefined, spec: ZoteroSpec): readonly string[] | undefined {
  if (tags === undefined) return undefined
  if (tags.length > spec.maxTags) throw invalid(`at most ${spec.maxTags} tags are accepted`)
  return tags.map(tag => line('tag', tag, 200))
}

function httpUrl(value: string): string {
  const trimmed = line('url', value, 2000)
  if (!URL.canParse(trimmed) || !/^https?:$/.test(new URL(trimmed).protocol)) throw invalid('url must be an http or https address')
  return trimmed
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Convert plain note text to the escaped HTML Zotero stores.
 * @param note - plain text; blank lines separate paragraphs.
 * @returns HTML paragraphs with every markup character escaped.
 */
export function noteHtml(note: string): string {
  // A lone carriage return would show an approver in a terminal a different line than the one stored.
  return note.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(paragraph => paragraph.trim()).filter(paragraph => paragraph !== '')
    .map(paragraph => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br/>')}</p>`).join('')
}

function itemType(value: string): string {
  const trimmed = value.trim()
  if (!ITEM_TYPE.test(trimmed)) throw invalid('itemType must be a Zotero item type such as journalArticle')
  return trimmed
}

/** Descriptive fields shared by a new item and an update; every field is optional here. */
interface Descriptive {
  readonly title?: string | undefined
  readonly date?: string | undefined
  readonly doi?: string | undefined
  readonly url?: string | undefined
  readonly abstract?: string | undefined
  readonly tags?: readonly string[] | undefined
}

function descriptive(fields: Descriptive, spec: ZoteroSpec): Record<string, unknown> {
  const tags = tagList(fields.tags, spec)
  return {
    ...fields.title === undefined ? {} : { title: line('title', fields.title) },
    ...fields.date === undefined ? {} : { date: line('date', fields.date, 100) },
    ...fields.doi === undefined ? {} : { DOI: line('doi', fields.doi, 200) },
    ...fields.url === undefined ? {} : { url: httpUrl(fields.url) },
    ...fields.abstract === undefined ? {} : { abstractNote: prose('abstract', fields.abstract, spec.maxAbstractChars) },
    ...tags === undefined ? {} : { tags: tags.map(tag => ({ tag })) },
  }
}

function creatorOf(creator: ZoteroNewCreator): Record<string, string> {
  if (creator.name !== undefined) {
    if (creator.firstName !== undefined || creator.lastName !== undefined) throw invalid('a creator takes either name or firstName and lastName')
    return { creatorType: 'author', name: line('creator name', creator.name) }
  }
  if (creator.firstName === undefined || creator.lastName === undefined) throw invalid('a creator needs name, or both firstName and lastName')
  return { creatorType: 'author', firstName: line('creator firstName', creator.firstName), lastName: line('creator lastName', creator.lastName) }
}

function itemFields(item: ZoteroNewItem, spec: ZoteroSpec): Record<string, unknown> {
  const creators = item.creators ?? []
  if (creators.length > spec.maxCreators) throw invalid(`at most ${spec.maxCreators} creators are accepted`)
  const named = creators.length === 0 ? {} : { creators: creators.map(creatorOf) }
  return { itemType: itemType(item.itemType), ...descriptive(item, spec), ...named }
}

function updateFields(fields: ZoteroItemFields, spec: ZoteroSpec): Record<string, unknown> {
  const body = descriptive(fields, spec)
  if (Object.keys(body).length === 0) throw invalid('an update needs at least one field')
  return body
}

function describe(body: Record<string, unknown>): string[] {
  return Object.entries(body).map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
}

/**
 * Validate a write and prepare its request, approval view, and digest.
 * @param request - the write.
 * @param spec - resolved settings, for the library and the content limit.
 * @returns the prepared write.
 * @throws {@link ZoteroError} with `ZOTERO_INPUT_INVALID` when a field is malformed, the update names no field, or the
 *   content is longer than `maxWriteChars`.
 */
export function prepareWrite(request: ZoteroWriteRequest, spec: ZoteroSpec): PreparedWrite {
  const library = `${spec.libraryType}/${spec.libraryId}`
  let prepared: Omit<PreparedWrite, 'digest' | 'view'> & { readonly summary: readonly string[] }
  switch (request.kind) {
    case 'add-item': {
      const collections = request.collections ?? []
      if (collections.length > spec.maxCollections) throw invalid(`at most ${spec.maxCollections} collections are accepted`)
      const body = { ...itemFields(request.item, spec), ...collections.length === 0 ? {} : { collections: [...collections] } }
      prepared = { method: 'POST', path: '/items', body: JSON.stringify([body]), summary: ['Add this item.', ...describe(body)] }
      break
    }
    case 'add-note': {
      if (HIDDEN.test(request.note.replace(/[\n\r\t]/g, ''))) throw invalid('note must not contain control or invisible characters')
      const html = noteHtml(request.note)
      if (html === '') throw invalid('note must not be empty')
      const tags = tagList(request.tags, spec)
      const body = { itemType: 'note', parentItem: request.parentItem, note: html, ...tags === undefined ? {} : { tags: tags.map(tag => ({ tag })) } }
      prepared = { method: 'POST', path: '/items', body: JSON.stringify([body]), summary: [`Attach this note to item ${request.parentItem}.`, ...describe(body)] }
      break
    }
    case 'update-item': {
      if (!Number.isInteger(request.version) || request.version < 0) throw invalid('version must be a non-negative integer')
      const body = updateFields(request.fields, spec)
      prepared = {
        method: 'PATCH',
        path: `/items/${request.key}`,
        body: JSON.stringify(body),
        unmodifiedSince: request.version,
        summary: [`Change item ${request.key}, which must still be at library version ${request.version}.`, ...describe(body)],
      }
      break
    }
    /* v8 ignore next 2 -- the switch is exhaustive over the closed union. */
    default:
      return assertNever(request)
  }
  const view = [`Write to the Zotero ${spec.libraryType} library ${spec.libraryId}; this is a publish action.`, ...prepared.summary].join('\n')
  if (view.length + prepared.body.length > spec.maxWriteChars) throw invalid('the write is longer than the approval display limit')
  const digest = createHash('sha256').update(JSON.stringify([library, prepared.method, prepared.path, prepared.body, prepared.unmodifiedSince ?? null])).digest('hex')
  return { digest, view, method: prepared.method, path: prepared.path, body: prepared.body, unmodifiedSince: prepared.unmodifiedSince }
}

/** One recorded approval: the digest of the shown content until a write consumes it, and the release of the call's fresh-approval mark. */
interface Approved {
  readonly digest: string | undefined
  readonly release: (() => void) | undefined
}

/**
 * Digests of content approved at the gate, keyed by Session and call id; a write consumes its call's entry once. Each Session
 * keeps at most `maxPerSession` entries, so one Session cannot drop another Session's pending approval.
 */
export class ApprovedWrites {
  private readonly sessions = new Map<SessionId, Map<ToolCallId, Approved>>()

  /**
   * @param maxPerSession - most entries one Session keeps; the oldest is dropped beyond it.
   */
  constructor(private readonly maxPerSession: number) {}

  /**
   * Remember what the approver was shown for a call.
   * @param sessionId - Session of the call.
   * @param callId - tool call id.
   * @param digest - digest of the shown write.
   * @param release - drops the call's fresh-approval mark; runs when the entry is forgotten or evicted.
   */
  record(sessionId: SessionId, callId: ToolCallId, digest: string, release?: () => void): void {
    const entries = this.sessions.get(sessionId) ?? new Map<ToolCallId, Approved>()
    this.sessions.set(sessionId, entries)
    entries.get(callId)?.release?.()
    entries.delete(callId)
    entries.set(callId, { digest, release })
    for (const stale of [...entries.keys()].slice(0, Math.max(0, entries.size - this.maxPerSession))) {
      entries.get(stale)?.release?.()
      entries.delete(stale)
    }
  }

  /**
   * Consume the entry of a call.
   * @param sessionId - Session of the call.
   * @param callId - tool call id.
   * @returns the digest, or `undefined` when the gate recorded none or an earlier write used it.
   */
  take(sessionId: SessionId, callId: ToolCallId): string | undefined {
    const entries = this.sessions.get(sessionId)
    const entry = entries?.get(callId)
    // The entry stays until the call finishes so its fresh-approval mark is released, but its digest is spent.
    if (entry !== undefined) entries?.set(callId, { digest: undefined, release: entry.release })
    return entry?.digest
  }

  /**
   * Drop the entry of a call that finished, whatever its outcome, and release its fresh-approval mark.
   * @param sessionId - Session of the call.
   * @param callId - tool call id.
   */
  forget(sessionId: SessionId, callId: ToolCallId): void {
    const entries = this.sessions.get(sessionId)
    entries?.get(callId)?.release?.()
    entries?.delete(callId)
    if (entries?.size === 0) this.sessions.delete(sessionId)
  }

  /** Drop every entry and release every mark; runs when the plugin unloads. */
  clear(): void {
    for (const entries of this.sessions.values()) for (const entry of entries.values()) entry.release?.()
    this.sessions.clear()
  }
}
