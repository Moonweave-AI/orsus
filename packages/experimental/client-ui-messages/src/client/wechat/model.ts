/** Pure ordering, merging, grouping and formatting rules of the WeChat page. */
import type { WechatContact, WechatConversation, WechatMessage } from '@moonweaveai/orsus-experimental-messages/capture-types'

/** Lists the page can show in its left column. */
export type WechatTab = 'chats' | 'groups' | 'friends'

/** Parsed `#/wechat...` address. */
export interface WechatRoute {
  readonly tab: WechatTab
  /** Open conversation, or an empty string. */
  readonly conversationId: string
}

/**
 * Parse a URL fragment of the WeChat page.
 * @param hash - fragment with its leading `#`.
 * @returns the route, or undefined when the fragment does not belong to this page.
 */
export function parseWechatRoute(hash: string): WechatRoute | undefined {
  const [area, sub = '', id = ''] = hash.replace(/^#\/?/, '').replace(/\?.*$/, '').split('/')
  if (area !== 'wechat') return undefined
  if (sub !== 'chat') return { tab: sub === 'groups' || sub === 'friends' ? sub : 'chats', conversationId: '' }
  try {
    return { tab: 'chats', conversationId: decodeURIComponent(id) }
  } catch (error) {
    void error // A malformed escape names no conversation.
    return { tab: 'chats', conversationId: '' }
  }
}

/**
 * Address of one list or one conversation.
 * @param route - list tab and optional conversation.
 * @returns the fragment with its leading `#`.
 */
export function wechatHash(route: WechatRoute): string {
  if (route.conversationId !== '') return `#/wechat/chat/${encodeURIComponent(route.conversationId)}`
  return route.tab === 'chats' ? '#/wechat' : `#/wechat/${route.tab}`
}

function older(a: WechatMessage, b: WechatMessage): number {
  if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? -1 : 1
  return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0
}

/**
 * Combine messages by `messageId`; a later copy replaces an earlier one.
 * @param current - messages already shown.
 * @param incoming - a page in any order.
 * @returns the union, oldest first.
 */
export function mergeMessages(current: readonly WechatMessage[], incoming: readonly WechatMessage[]): WechatMessage[] {
  const byId = new Map(current.map(message => [message.messageId, message]))
  for (const message of incoming) byId.set(message.messageId, message)
  return [...byId.values()].sort(older)
}

/**
 * Append a further page of a list, keeping the first copy of each entry and the page order.
 * @param current - entries already shown.
 * @param incoming - the next page.
 * @returns the combined list.
 */
export function appendEntries<T extends { readonly conversationId: string }>(current: readonly T[], incoming: readonly T[]): T[] {
  const seen = new Set(current.map(item => item.conversationId))
  return [...current, ...incoming.filter(item => !seen.has(item.conversationId))]
}

/**
 * Apply a reloaded first page of conversations to the shown list.
 * @param current - conversations already shown.
 * @param head - the newest page.
 * @returns the union ordered by newest message.
 */
export function mergeConversations(current: readonly WechatConversation[], head: readonly WechatConversation[]): WechatConversation[] {
  const fresh = new Set(head.map(item => item.conversationId))
  return [...head, ...current.filter(item => !fresh.has(item.conversationId))]
    .sort((a, b) => a.lastMessage.occurredAt < b.lastMessage.occurredAt ? 1 : a.lastMessage.occurredAt > b.lastMessage.occurredAt ? -1 : 0)
}

/** Messages of one local calendar day. */
export interface DayGroup {
  /** `YYYY-MM-DD` in local time. */
  readonly day: string
  readonly messages: readonly WechatMessage[]
}

/**
 * Local calendar day of a timestamp.
 * @param at - date to name.
 * @returns `YYYY-MM-DD`.
 */
export function dayKey(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
}

/**
 * Split an ascending message list into local calendar days.
 * @param messages - messages, oldest first.
 * @returns one group per day, in order.
 */
export function groupByDay(messages: readonly WechatMessage[]): DayGroup[] {
  const groups: { day: string; messages: WechatMessage[] }[] = []
  for (const message of messages) {
    const day = dayKey(new Date(message.occurredAt))
    const last = groups.at(-1)
    if (last?.day === day) last.messages.push(message)
    else groups.push({ day, messages: [message] })
  }
  return groups
}

/**
 * Delay before the next connection attempt: doubles with each failure up to the maximum.
 * @param failures - consecutive failed attempts, at least 1.
 * @param initialMs - delay after the first failure.
 * @param maxMs - longest delay.
 * @returns milliseconds to wait.
 */
export function reconnectDelay(failures: number, initialMs: number, maxMs: number): number {
  return Math.min(maxMs, initialMs * 2 ** Math.max(0, failures - 1))
}

/** Raster formats an image attachment may be shown in. */
const IMAGE_TYPES = /^image\/(?:png|jpeg|gif|webp|bmp|avif)$/

/**
 * Build a data URL for bytes received from the Host.
 * @param mediaType - declared type.
 * @param base64 - encoded bytes.
 * @returns the URL, or null for a type or encoding the page does not show.
 */
export function imageDataUrl(mediaType: string, base64: string): string | null {
  return IMAGE_TYPES.test(mediaType) && /^[A-Za-z0-9+/]*={0,2}$/.test(base64) ? `data:${mediaType};base64,${base64}` : null
}

/**
 * Friend or group record for a conversation among loaded contacts.
 * @param contacts - loaded contacts.
 * @param conversationId - conversation to find.
 * @returns the record, or undefined.
 */
export function contactOf(contacts: readonly WechatContact[], conversationId: string): WechatContact | undefined {
  return contacts.find(contact => contact.conversationId === conversationId)
}
