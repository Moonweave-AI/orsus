/** Validates the delivered article response from the native process. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { MessageError } from './errors.ts'

/** One bounded page of delivered WeChat articles, newest receipt first. */
export interface WechatArticlePage extends WechatArticleFence {
  /** The exact publisher ID is used for local selection before projecting feed metadata. */
  items: { publisher: string; item: ParsedFeedItem }[]
  /** Cursor for the same native account, source, and grants. */
  nextCursor: string | null
}

/** Native authorization for one canonical source and deletion generation. */
export interface WechatArticleFence {
  sourceKey: string
  generation: string | null
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 253_402_300_799
}

function nullableText(value: unknown, maxLength: number): value is string | null {
  return value === null || (typeof value === 'string' && value.trim() !== '' && value.length <= maxLength)
}

/**
 * Validate the native authorization fields shared by scope and page replies.
 * @param reply - native IPC result.
 * @returns the canonical source key and current deletion generation, or null if unavailable.
 */
export function readWechatArticleFence(reply: unknown): WechatArticleFence | null {
  if (record(reply)) {
    if (reply.available === false) return null
    if (typeof reply.sourceKey === 'string' && /^[a-f0-9]{64}$/.test(reply.sourceKey)
      && (reply.generation === null || (typeof reply.generation === 'string'
        && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(reply.generation)))) {
      return { sourceKey: reply.sourceKey, generation: reply.generation }
    }
  }
  throw new MessageError('invalid_argument', 'The native WeChat article query returned invalid authorization.')
}

function readItem(value: unknown): WechatArticlePage['items'][number] | undefined {
  if (!record(value) || typeof value.id !== 'string' || !/^[a-f0-9]{64}$/.test(value.id) || !record(value.article)) return undefined
  const { publisher, publisherName, title, url, digest, receivedAt, publishedAt } = value.article
  if (typeof publisher !== 'string' || !/^gh_[A-Za-z0-9_]{1,80}$/.test(publisher)
    || !nullableText(publisherName, 512) || typeof title !== 'string' || !title.trim() || title.length > 2048
    || typeof url !== 'string' || url.length > 4096 || !nullableText(digest, 4096)
    || !timestamp(receivedAt) || (publishedAt !== null && !timestamp(publishedAt))) return undefined
  const target = URL.parse(url)
  if (target?.origin !== 'https://mp.weixin.qq.com' || target.username || target.password || target.hash
    || (target.pathname !== '/s' && !/^\/s\/[A-Za-z0-9_-]{8,64}$/.test(target.pathname))) return undefined
  return {
    publisher,
    item: {
      id: value.id, title, url,
      summary: digest === null ? (publisherName ?? publisher) : `${publisherName ?? publisher}\n${digest}`,
      ...(publishedAt !== null && { publishedAt: new Date(publishedAt * 1000).toISOString() }),
    },
  }
}

/**
 * Parse a page returned by the native process and reject account or source mismatches.
 * @param reply - native IPC result.
 * @param account - authorized account selected by the Host.
 * @param source - capture source selected by the Host.
 * @param limit - maximum requested page size.
 * @returns a page of received article metadata, or null when source capture is unavailable.
 */
export function readWechatArticlePage(reply: unknown, account: string, source: string, limit: number): WechatArticlePage | null {
  if (record(reply)) {
    if (reply.available === false) return null
    if (reply.accountId === account && reply.sourceId === source && Array.isArray(reply.items) && reply.items.length <= limit
      && (reply.nextCursor === null || (typeof reply.nextCursor === 'string' && reply.nextCursor.length <= 512))) {
      const items = reply.items.map(readItem)
      const fence = readWechatArticleFence(reply)
      if (fence !== null && items.every(item => item !== undefined) && new Set(items.map(row => row.item.id)).size === items.length) {
        return { ...fence, items, nextCursor: reply.nextCursor }
      }
    }
  }
  throw new MessageError('invalid_argument', 'The native WeChat article query returned invalid records.')
}

/**
 * Collect one publisher from at most three pages, filtering locally for older native runtimes.
 * @param publisher - Exact publisher identifier supplied by the owner.
 * @param limit - Maximum number of returned articles.
 * @param readPage - Native page query bound to the current account and grant key. New runtimes select the publisher before paging.
 * @returns Matching articles, or undefined if an authorized page is unavailable.
 */
export async function collectWechatPublisherArticles(
  publisher: string, limit: number, readPage: (limit: number, cursor: string | undefined) => Promise<WechatArticlePage | null>,
): Promise<ParsedFeedItem[] | undefined> {
  if (!/^gh_[A-Za-z0-9_]{1,80}$/.test(publisher)) return undefined
  const items = new Map<string, ParsedFeedItem>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (let index = 0; index < 3; index++) {
    const page = await readPage(100, cursor)
    if (!page) return undefined
    for (const row of page.items) {
      if (row.publisher !== publisher || items.has(row.item.id)) continue
      items.set(row.item.id, row.item)
      if (items.size === limit) return [...items.values()]
    }
    if (page.nextCursor === null) break
    if (cursors.has(page.nextCursor)) throw new MessageError('invalid_argument', 'The native WeChat article query repeated a cursor.')
    cursors.add(page.nextCursor)
    cursor = page.nextCursor
  }
  return [...items.values()]
}
