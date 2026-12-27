/** Validates the native WeChat reading responses before the Host or a model tool receives them. */
import { createHash } from 'node:crypto'
import type { WechatAttachment, WechatChangeMarker, WechatContact, WechatContactKind, WechatContactPage,
  WechatConversation, WechatConversationPage, WechatGroupMember, WechatGroupPage, WechatMessage, WechatMessagePage } from './capture-types.ts'
import { MessageError } from './errors.ts'

/** Continuation and size of one requested page. */
export interface WechatPageRequest {
  readonly cursor?: string | undefined
  /** Integer from 1 to 1000. */
  readonly limit: number
}

/** Filter and page of a contact or conversation listing. */
export interface WechatListRequest extends WechatPageRequest {
  readonly kind?: WechatContactKind | undefined
  readonly search?: string | undefined
}

/** One stored image, encoded for transport. */
export interface WechatImage {
  readonly mediaType: string
  readonly base64: string
}

function invalid(): never {
  throw new MessageError('decode_failed', 'The native WeChat reading response is invalid.')
}
function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid()
  return value as Record<string, unknown>
}
function text(value: unknown): string { return typeof value === 'string' ? value : invalid() }
function id(value: unknown): string { return typeof value === 'string' && value !== '' ? value : invalid() }
function nullableText(value: unknown): string | null { return value === null || value === undefined ? null : text(value) }
function flag(value: unknown): boolean { return typeof value === 'boolean' ? value : invalid() }
function count(value: unknown): number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : invalid() }
function nullableCount(value: unknown): number | null { return value === null || value === undefined ? null : count(value) }
function contactKind(value: unknown): WechatContactKind {
  switch (value) {
    case 'friend': case 'group': case 'official': case 'other': return value
    default: return invalid()
  }
}
function list<T>(value: unknown, limit: number, item: (row: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > limit) invalid()
  return value.map(item)
}

/**
 * Reject a page or filter request the native service must not receive.
 * @param request - caller-selected page and filter.
 * @returns the native query fields; absent fields are omitted from the request frame.
 */
export function wechatParams(request: WechatListRequest): Readonly<Record<string, unknown>> {
  const { kind, search, cursor, limit } = request
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new MessageError('invalid_argument', 'limit must be an integer between 1 and 1000.')
  if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 8192)) {
    throw new MessageError('invalid_argument', 'cursor must be the returned nextCursor.')
  }
  if (kind !== undefined && !['friend', 'group', 'official', 'other'].includes(kind)) {
    throw new MessageError('invalid_argument', 'kind must be friend, group, official or other.')
  }
  if (search !== undefined && (typeof search !== 'string' || search.length > 512)) {
    throw new MessageError('invalid_argument', 'query must be at most 512 characters.')
  }
  return { kind, search, cursor, limit }
}

function contact(value: unknown): WechatContact {
  const row = record(value)
  return { contactId: id(row.contactId), conversationId: id(row.conversationId), kind: contactKind(row.kind), name: text(row.name),
    nickname: nullableText(row.nickname), remark: nullableText(row.remark), alias: nullableText(row.alias),
    memberCount: nullableCount(row.memberCount) }
}

/**
 * Parse one contact page.
 * @param value - native `list_contacts` response.
 * @param limit - requested page size.
 * @returns the validated page.
 */
export function readWechatContactPage(value: unknown, limit: number): WechatContactPage {
  const page = record(value), counts = record(page.counts)
  return { items: list(page.items, limit, contact), nextCursor: nullableText(page.nextCursor), version: nullableText(page.version),
    counts: { friend: count(counts.friend), group: count(counts.group), official: count(counts.official), other: count(counts.other) } }
}

function member(value: unknown): WechatGroupMember {
  const row = record(value)
  return { contactId: id(row.contactId), name: text(row.name), memberName: nullableText(row.memberName),
    nickname: nullableText(row.nickname), remark: nullableText(row.remark), friend: flag(row.friend), owner: flag(row.owner) }
}

/**
 * Parse group facts and one member page.
 * @param value - native `get_group` response.
 * @param limit - requested page size.
 * @returns the validated page; `group` is null for an unknown group.
 */
export function readWechatGroupPage(value: unknown, limit: number): WechatGroupPage {
  const page = record(value)
  let group: WechatGroupPage['group'] = null
  if (page.group !== null) {
    const row = record(page.group)
    group = { ...contact(row), ownerId: nullableText(row.ownerId), ownerName: nullableText(row.ownerName),
      announcement: nullableText(row.announcement) }
  }
  return { group, members: list(page.members, limit, member), nextCursor: nullableText(page.nextCursor) }
}

function attachment(value: unknown): WechatAttachment {
  const row = record(value)
  return { mediaId: id(row.mediaId), kind: id(row.kind), name: nullableText(row.name), state: id(row.state) }
}

function message(value: unknown): WechatMessage {
  const row = record(value), occurredAt = text(row.occurredAt)
  if (!Number.isFinite(Date.parse(occurredAt)) || !Array.isArray(row.attachments)) invalid()
  return { messageId: id(row.messageId), conversationId: id(row.conversationId), senderId: text(row.senderId),
    senderName: nullableText(row.senderName), fromSelf: flag(row.fromSelf), text: text(row.content), occurredAt,
    attachments: row.attachments.map(attachment) }
}

/**
 * Parse one newest-first message page of a single conversation.
 * @param value - native `get_messages` response.
 * @param conversationId - requested conversation; records of another conversation are refused.
 * @param limit - requested page size.
 * @returns the validated page.
 */
export function readWechatMessagePage(value: unknown, conversationId: string, limit: number): WechatMessagePage {
  const page = record(value), items = list(page.items, limit, message)
  if (items.some(item => item.conversationId !== conversationId)) invalid()
  return { items, nextCursor: nullableText(page.nextCursor) }
}

function conversation(value: unknown): WechatConversation {
  const row = record(value), conversationId = id(row.conversationId), lastMessage = message(row.lastMessage)
  if (lastMessage.conversationId !== conversationId) invalid()
  return { conversationId, name: nullableText(row.conversationName),
    kind: row.kind === null || row.kind === undefined ? null : contactKind(row.kind),
    memberCount: nullableCount(row.memberCount), lastMessage }
}

/**
 * Parse one page of recently active conversations.
 * @param value - native `recent_conversations` response.
 * @param limit - requested page size.
 * @returns the validated page.
 */
export function readWechatConversationPage(value: unknown, limit: number): WechatConversationPage {
  const page = record(value)
  return { items: list(page.items, limit, conversation), nextCursor: nullableText(page.nextCursor) }
}

/**
 * Parse the change marker of one account.
 * @param value - native `get_change_marker` response.
 * @returns the validated marker.
 */
export function readWechatChangeMarker(value: unknown): WechatChangeMarker {
  const row = record(value)
  if (typeof row.messages !== 'string' || !/^\d+$/.test(row.messages) || (row.contacts !== null && typeof row.contacts !== 'string')) invalid()
  return { messages: row.messages, contacts: row.contacts }
}

/**
 * Assemble a stored image from its chunks and verify the stored length and digest.
 * @param read - reads the chunk at a byte offset; null when the record is not readable.
 * @param mediaId - requested record.
 * @param maxBytes - largest image returned.
 * @returns the image, or null when it is unavailable, not a PNG, JPEG, GIF or WebP, or larger than maxBytes.
 */
export async function readWechatImageChunks(
  read: (offset: number) => Promise<unknown>, mediaId: string, maxBytes: number,
): Promise<WechatImage | null> {
  const value = await read(0)
  if (value === null) return null
  const first = record(value)
  if (first.state !== 'available') return null
  const mediaType = first.mime, size = count(first.size), sha256 = text(first.sha256)
  if ((mediaType !== 'image/png' && mediaType !== 'image/jpeg' && mediaType !== 'image/gif' && mediaType !== 'image/webp')
    || size > maxBytes) return null
  const parts: Buffer[] = [], hash = createHash('sha256')
  let row = first, offset = 0
  while (true) {
    if (row.state !== 'available' || row.mediaId !== mediaId || row.sha256 !== sha256 || row.size !== size || row.offset !== offset) invalid()
    const bytes = Buffer.from(text(row.data), 'base64')
    offset += bytes.length
    if (offset > size || (bytes.length === 0 && size !== 0)) invalid()
    parts.push(bytes)
    hash.update(bytes)
    if (row.nextOffset === null) break
    if (row.nextOffset !== offset) invalid()
    const next = await read(offset)
    if (next === null) return null
    row = record(next)
  }
  if (offset !== size || hash.digest('hex') !== sha256) invalid()
  return { mediaType, base64: Buffer.concat(parts).toString('base64') }
}
