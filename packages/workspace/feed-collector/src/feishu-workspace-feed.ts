/** Read selected Feishu workspace resources under the owner's OpenAPI grant. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'
import type { feishuWorkspaceSelection } from './feishu-selection.ts'
import type { ParsedFeedItem } from './types.ts'

type Selection = NonNullable<ReturnType<typeof feishuWorkspaceSelection>>
type Read = (path: string, query: Record<string, string>) => Promise<unknown>

const DOC_READ = 'docx:document:readonly'
const BASE_READ = 'base:record:read'
const BASE_HISTORY = 'base:history:read'
const OFFLINE = 'offline_access'
const PAGE_SIZE = 20
const HISTORY_SCAN_PAGES = 3
const MAX_BODY = 8_192
const OPEN_ID = /^ou_[A-Za-z0-9_-]{8,96}$/
const POSITIVE_DECIMAL = /^[1-9][0-9]{0,19}$/
const RECORD_VALUE_TYPES = new Set(['text', 'number', 'select', 'checkbox', 'datetime'])

/** User scopes the generated Feed app requests on Feishu. */
export const feishuWorkspaceScopes = [DOC_READ, BASE_READ, BASE_HISTORY, OFFLINE] as const

/** Report workspace capabilities granted by the provider without exposing credentials.
 * @param scopes - Granted Feishu user scopes.
 * @returns Selectable workspace read kinds.
 */
export function feishuWorkspaceAccess(scopes: readonly string[]): Selection['kind'][] {
  const kinds = { [BASE_READ]: 'records', [BASE_HISTORY]: 'record-history', [DOC_READ]: 'document-history' } as const
  return Object.entries(kinds).filter(([scope]) => scopes.includes(scope)).map(([, kind]) => kind)
}

const recordsSchema = z.object({
  fields: z.array(z.string().min(1).max(512)).max(500),
  field_id_list: z.array(z.string().min(1).max(128)).max(500),
  field_type_list: z.array(z.string().max(64)).max(500),
  record_id_list: z.array(z.string().regex(/^rec[A-Za-z0-9]{4,96}$/)).max(PAGE_SIZE),
  data: z.array(z.array(z.unknown()).max(500)).max(PAGE_SIZE),
  rev: z.number().int().nonnegative().optional(),
  has_more: z.boolean().optional(),
})
const recordActors = z.array(z.object({ id: z.string().min(1).max(128) })).max(200)
const recordTime = z.iso.datetime({ offset: true })

const docsHistorySchema = z.object({
  entries: z.array(z.object({
    history_version_id: z.string().regex(POSITIVE_DECIMAL),
    revision_id: z.number().int().positive(),
    name: z.string().optional(),
    description: z.string().optional(),
    edit_time: z.iso.datetime({ offset: true }),
    editor_ids: z.array(z.string().regex(OPEN_ID)).max(200),
  })).max(PAGE_SIZE),
  has_more: z.boolean(),
  page_token: z.string().min(1).max(2048).optional(),
})

const versionSchema = z.union([z.number().int().positive(), z.string().regex(POSITIVE_DECIMAL)])
const recordHistorySchema = z.object({
  items: z.array(z.object({
    version: versionSchema,
    activity_type: z.string().regex(/^[a-z_]{1,40}$/),
    create_time: z.number().int().min(1).max(8_640_000_000_000),
    operator: z.string().max(512).optional(),
    field_changes: z.array(z.object({ field_name: z.string().max(512), field_type: z.string().max(64).optional(),
      before: z.unknown().optional(), after: z.unknown().optional(),
    })).max(500).optional(),
  })).max(PAGE_SIZE),
  has_more: z.boolean().optional(),
  next_max_version: versionSchema.optional(),
})

/** Select the exact granted user scope for the requested Feishu resource.
 * @param selection - Validated workspace feed selection.
 * @returns Scope required for the requested read.
 */
export function feishuWorkspaceScope(selection: Selection): string {
  switch (selection.kind) {
    case 'records': return BASE_READ
    case 'record-history': return BASE_HISTORY
    case 'document-history': return DOC_READ
  }
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data)
  if (!parsed.success) throw new FeedAccountError('protocol')
  return parsed.data
}

function item(id: string, title: string, url: URL, text: string, publishedAt?: string, omitted = false): ParsedFeedItem {
  const body = Buffer.from(text)
  const bounded = body.length <= MAX_BODY ? text : new TextDecoder().decode(body.subarray(0, MAX_BODY), { stream: true })
  return {
    id, title: title.trim().slice(0, 512) || id, url: url.href,
    ...(publishedAt && { publishedAt }),
    ...(bounded.trim() && { content: {
      format: 'text', text: bounded,
      ...((omitted || body.length > MAX_BODY) && { truncated: true as const }),
    } }),
  }
}

async function records(selection: Extract<Selection, { kind: 'records' }>, get: Read): Promise<ParsedFeedItem[]> {
  const { base, table, view, author } = selection
  const path = `/open-apis/base/v3/bases/${base}/tables/${table}/records`
  const query = { limit: String(PAGE_SIZE), ...(view && { view_id: view }) }
  const start = selection.offset ?? 0
  const first = parse(recordsSchema, await get(path, { ...query, offset: String(start) }))
  const initial = projectRecords(selection, first)
  if (!author || !first.has_more || initial.length >= PAGE_SIZE) return initial

  const fields = first.fields.filter((_field, index) =>
    first.field_type_list[index] === 'created_by' || first.field_type_list[index] === 'updated_by')
  // An explicit filter replaces the provider's saved view filters.
  const filter = !view && start === 0 && new Set(first.fields).size === first.fields.length
    ? JSON.stringify({ logic: 'or', conditions: fields.map(field => [field, 'intersects', [{ id: author }]]) }) : undefined
  const seen = new Set(filter ? [] : first.record_id_list)
  const items = filter ? [] : initial
  if (!filter && !first.data.length) throw new FeedAccountError('protocol')
  let offset = filter ? 0 : start + first.data.length
  while (items.length < PAGE_SIZE) {
    const page = parse(recordsSchema, await get(path, { ...query, offset: String(offset), ...(filter && { filter }) }))
    if (page.rev !== first.rev || page.field_id_list.length !== first.field_id_list.length
      || page.field_id_list.some((id, index) => id !== first.field_id_list[index]
        || page.fields[index] !== first.fields[index] || page.field_type_list[index] !== first.field_type_list[index])
      || page.record_id_list.some(id => seen.has(id))) throw new FeedAccountError('protocol')
    for (const id of page.record_id_list) seen.add(id)
    items.push(...projectRecords(selection, page))
    if (!page.has_more) break
    if (!page.data.length) throw new FeedAccountError('protocol')
    offset += page.data.length
  }
  return items.slice(0, PAGE_SIZE)
}

function projectRecords(selection: Extract<Selection, { kind: 'records' }>, page: z.output<typeof recordsSchema>): ParsedFeedItem[] {
  const { url, base, table, author } = selection
  if (page.fields.length !== page.field_type_list.length || page.fields.length !== page.field_id_list.length
    || page.record_id_list.length !== page.data.length || new Set(page.record_id_list).size !== page.data.length) {
    throw new FeedAccountError('protocol')
  }
  const actorFields = page.field_type_list.flatMap((type, index) =>
    type === 'created_by' || type === 'updated_by' ? [{ type, index }] : [])
  const editedAt = page.field_type_list.indexOf('updated_at')
  const createdAt = page.field_type_list.indexOf('created_at')
  if (author && actorFields.length === 0) throw new FeedAccountError('unavailable')
  return page.data.flatMap((row, index) => {
    if (row.length !== page.fields.length) throw new FeedAccountError('protocol')
    const record = page.record_id_list[index]
    if (record === undefined) throw new FeedAccountError('protocol')
    const matches = (type: string) => actorFields.some(field =>
      field.type === type && row[field.index] !== null && parse(recordActors, row[field.index]).some(actor => actor.id === author))
    const activity = author && (matches('updated_by') ? 'Edited' : matches('created_by') ? 'Created' : undefined)
    if (author && !activity) return []
    const time = recordTime.safeParse(row[activity === 'Created' ? createdAt : editedAt])
    const fallback = author ? undefined : recordTime.safeParse(row[createdAt])
    const publishedAt = time.success ? time.data : fallback?.success ? fallback.data : undefined
    const values: string[] = []
    let omitted = false
    for (const [column, value] of row.entries()) {
      if (value === null) continue
      const kind = page.field_type_list[column]
      if (kind === 'attachment') { omitted = true; continue }
      values.push(`${page.fields[column]}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    }
    const body = [`Record ${record}`, ...(activity ? [`${activity} by ${author}`, 'Current values'] : []), ...values].join('\n')
    const version = createHash('sha256').update(body).update(publishedAt ?? '').digest('base64url')
    return [item(`feishu-base:${base}:${table}:${record}:${version}`, values[0] ?? `Record ${record}`, url, body, publishedAt, omitted)]
  })
}

async function docHistory(selection: Extract<Selection, { kind: 'document-history' }>, get: Read): Promise<ParsedFeedItem[]> {
  const { document, author, url } = selection
  const rows = new Map<string, ParsedFeedItem>()
  const seen = new Set<string>()
  let cursor: string | undefined
  for (let pageIndex = 0; author || pageIndex < HISTORY_SCAN_PAGES; pageIndex++) {
    const page = parse(docsHistorySchema, await get(`/open-apis/docs_ai/v1/documents/${document}/histories`, {
      page_size: String(PAGE_SIZE), ...(cursor && { page_token: cursor }),
    }))
    for (const revision of page.entries) {
      if (author && !revision.editor_ids.includes(author)) continue
      const version = revision.history_version_id
      const id = `feishu-doc-version:${document}:${version}`
      rows.set(id, item(id, revision.name || `Document revision ${revision.revision_id}`, url, [
        `Revision ${revision.revision_id}`,
        `Editors: ${revision.editor_ids.join(', ') || 'Unknown'}`,
        revision.description,
      ].filter(Boolean).join('\n'), revision.edit_time))
    }
    if (!page.has_more || rows.size >= PAGE_SIZE) break
    cursor = page.page_token
    if (!cursor || seen.has(cursor)) throw new FeedAccountError('protocol')
    seen.add(cursor)
  }
  return [...rows.values()].sort((a, b) => Date.parse(b.publishedAt ?? '') - Date.parse(a.publishedAt ?? '')).slice(0, PAGE_SIZE)
}

async function recordHistory(selection: Extract<Selection, { kind: 'record-history' }>, get: Read): Promise<ParsedFeedItem[]> {
  const { base, table, record } = selection
  const items = new Map<string, ParsedFeedItem>()
  let cursor = selection.before
  for (let index = 0; index < HISTORY_SCAN_PAGES; index++) {
    const page = parse(recordHistorySchema, await get(`/open-apis/base/v3/bases/${base}/record_history`, {
      table_id: table, record_id: record, page_size: String(PAGE_SIZE), ...(cursor && { max_version: cursor }),
    }))
    for (const change of page.items) {
      if (cursor && BigInt(change.version) > BigInt(cursor)) throw new FeedAccountError('protocol')
      const row = projectRecordHistory(selection, change)
      if (items.has(row.id)) throw new FeedAccountError('protocol')
      items.set(row.id, row)
    }
    if (!page.has_more) break
    const next = page.next_max_version
    if (!next || (cursor && BigInt(next) >= BigInt(cursor))) throw new FeedAccountError('protocol')
    cursor = String(next)
  }
  return [...items.values()]
}

function projectRecordHistory(selection: Extract<Selection, { kind: 'record-history' }>, change: z.output<typeof recordHistorySchema>['items'][number]): ParsedFeedItem {
  const { base, table, record, url } = selection
  const id = `feishu-base-history:${base}:${table}:${record}:${change.version}`
  let omitted = false
  const fields = change.field_changes?.filter(field => field.field_name).map((field) => {
    if (field.field_type && RECORD_VALUE_TYPES.has(field.field_type)) {
      const before = displayRecordValue(field.before)
      const after = displayRecordValue(field.after)
      if (before !== undefined && after !== undefined) return `${field.field_name}: ${before} → ${after}`
    }
    if (field.before !== undefined || field.after !== undefined) omitted = true
    return field.field_name
  }) ?? []
  return item(id, `Record ${record} · ${change.activity_type}`, url, [
    `Version ${change.version}`,
    `Operator: ${change.operator || 'Unknown'}`,
    ...(fields.length > 0 ? [`Fields: ${fields.join(', ')}`] : []),
  ].join('\n'), new Date(change.create_time * 1000).toISOString(), omitted)
}

function displayRecordValue(value: unknown): string | undefined {
  if (value === null) return '—'
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value) && value.every(entry => typeof entry === 'string')) return value.join(', ')
}

/** Read an exact selected Feishu Docx history or Base table or record.
 * @param selection - Validated owner selection.
 * @param get - Bounded fixed-origin OpenAPI requester using the owner's token.
 * @returns The bounded feed snapshot or version events.
 */
export function readFeishuWorkspace(selection: Selection, get: Read): Promise<ParsedFeedItem[]> {
  switch (selection.kind) {
    case 'records': return records(selection, get)
    case 'record-history': return recordHistory(selection, get)
    case 'document-history': return docHistory(selection, get)
  }
}
