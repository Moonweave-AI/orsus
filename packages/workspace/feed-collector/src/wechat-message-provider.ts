/** Host-only access to delivered subscription articles from the optional WeChat message runtime. */
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import type { FeedFlow, FeedItemBody, ParsedFeedItem } from './types.ts'

/** Exact native identifier of a WeChat public account. */
export type WechatPublisherId = Branded<'WechatPublisherId'>

/** The provider selects a single currently authorized local WeChat source. */
export interface WechatMessageFeedProvider {
  /**
   * Check whether the active native runtime can query delivered articles.
   * @returns Whether the native reader and an unambiguous source selection are present.
   */
  available(): boolean
  /**
   * Resolve the current source and grants for retained-snapshot access.
   * @param signal - cancellation for this scope check.
   * @returns an opaque account key, or null if article capture is unavailable.
   */
  accountKey(signal: AbortSignal): Promise<string | null>
  /**
   * Read the newest received articles in the current scope.
   * @param limit - maximum number of articles to read.
   * @param signal - cancellation for this collection.
   * @param accountKey - expected source and grants from the collector's authorization check.
   * @returns received article metadata, or undefined if the source is unavailable or its scope changed.
   */
  read(limit: number, signal: AbortSignal, accountKey: string): Promise<ParsedFeedItem[] | undefined>
  /**
   * Read recent delivered articles from one publisher within the same authorized source.
   * @param publisher - Exact WeChat publisher identifier, not its display name.
   * @param limit - Maximum number of articles to read.
   * @param signal - Cancellation for this collection.
   * @param accountKey - Expected source and grants from the collector's authorization check.
   * @returns Matching received articles, or undefined if the source is unavailable or its scope changed.
   */
  readPublisher?(publisher: WechatPublisherId, limit: number, signal: AbortSignal,
    accountKey: string): Promise<ParsedFeedItem[] | undefined>
}

/**
 * Identify flows backed by authorized local subscription messages.
 * @param name - Catalog source name.
 * @param flow - Requested flow.
 * @returns Whether the requested flow belongs to the message provider.
 */
export function wechatMessageFlow(name: string | undefined, flow: FeedFlow): boolean {
  return flow === 'F2' && (name === '微信公众号订阅' || name === '微信公众号文章')
    || flow === 'F5' && name === '微信公众号文章'
}

/** Selection accepted by the authorized local article provider. */
export type WechatMessageSelection = { readonly kind: 'received' } | { readonly kind: 'publisher'; readonly id: WechatPublisherId }

/**
 * Resolve the default recent-articles feed or an exact local publisher selection.
 * @param name - Catalog source name.
 * @param flow - Requested flow.
 * @param resource - Selected publisher identifier when required.
 * @returns The selection, or undefined when it does not identify a supported feed.
 */
export function wechatMessageSelection(name: string | undefined, flow: FeedFlow, resource?: string): WechatMessageSelection | undefined {
  if (!wechatMessageFlow(name, flow)) return undefined
  if (flow === 'F2') return resource === undefined ? { kind: 'received' } : undefined
  return resource && /^gh_[A-Za-z0-9_]{1,80}$/.test(resource) ? { kind: 'publisher', id: brandString<WechatPublisherId>(resource) } : undefined
}

const origin = 'https://mp.weixin.qq.com'
const articleParameters = {
  __biz: /^[A-Za-z0-9+/_-]{6,40}={0,2}$/,
  mid: /^[1-9][0-9]{0,19}$/,
  idx: /^[1-9][0-9]{0,3}$/,
  sn: /^[a-f0-9]{32}$/,
}

function articleUrl(value: string): URL | undefined {
  const url = URL.parse(value)
  if (!url || url.origin !== origin || url.username || url.password) return undefined
  if (/^\/s\/[A-Za-z0-9_-]{8,64}\/?$/.test(url.pathname)) return new URL(url.pathname.replace(/\/$/, ''), origin)
  if (url.pathname !== '/s') return undefined
  const normalized = new URL('/s', origin)
  for (const [key, pattern] of Object.entries(articleParameters)) {
    const value = url.searchParams.get(key)
    if (!value || !pattern.test(value) || url.searchParams.getAll(key).length !== 1) return undefined
    normalized.searchParams.set(key, value)
  }
  return normalized
}

type ArticleResponse = {
  readonly url: string
  readonly statusCode: number
  readonly truncated: boolean
  readonly body: { readonly kind: string; readonly content?: unknown }
}

/**
 * Read visible article text after the caller authorizes a retained WeChat subscription item.
 * @param value - Retained article URL from the message provider.
 * @param fetchPage - Credential-free bounded HTTPS fetcher pinned to the requested origin.
 * @returns Visible text from the same article, or undefined for a gated or unavailable body.
 */
export async function readWechatMessageArticle(
  value: string | undefined,
  fetchPage: (url: URL) => Promise<ArticleResponse>,
): Promise<FeedItemBody | undefined> {
  const target = value === undefined ? undefined : articleUrl(value)
  if (target === undefined) return undefined
  const response = await fetchPage(target)
  if (response.statusCode !== 200 || response.truncated || articleUrl(response.url)?.href !== target.href
    || response.body.kind !== 'html' || typeof response.body.content !== 'string') return undefined
  const { JSDOM } = await import('jsdom')
  const { window } = new JSDOM(response.body.content, { url: target.href })
  try {
    const doc = window.document
    if (doc.querySelector('#js_verify_page, #captcha-form, #js_pay_read, meta[http-equiv="refresh" i]')) return undefined
    const title = doc.querySelector('.rich_media_title')?.textContent.trim()
    const body = doc.querySelector('#js_content, #js_image_desc')
    if (!title || !body) return undefined
    for (const node of body.querySelectorAll('script, style, template, [hidden], [aria-hidden="true"]')) node.remove()
    const text = body.textContent.trim()
    return text ? { format: 'text', text } : undefined
  } finally {
    window.close()
  }
}
