/** Exact-identity public Apple News share-page metadata, without article body claims. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import { AppleNewsCacheError } from './apple-news-cache-types.ts'
import type { AppleNewsArticleId } from './apple-news-native-provider.ts'
import type { ParsedFeedItem } from './types.ts'

/** Parse metadata only for the exact expected first-party native article ID.
 * @param html - Bounded credential-free apple.news response.
 * @param articleID - Native producer article ID.
 * @param scope - Explicit cache view and snapshot description, separate from publication time.
 * @returns Public title and available summary, or an identity/availability failure.
 */
export function appleNewsShareMetadata(html: string, articleID: AppleNewsArticleId, scope: string): ParsedFeedItem {
  const fields = new Map<string, string>()
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(html)]
  while (pending.length) {
    const node = pending.pop()
    if (!node) continue
    if (defaultTreeAdapter.isElementNode(node) && node.tagName === 'meta') {
      const attrs = new Map(node.attrs.map(attr => [attr.name, attr.value]))
      const name = attrs.get('property') ?? attrs.get('name')
      const content = attrs.get('content')
      if (name && content) fields.set(name, content)
    }
    if ('childNodes' in node) pending.push(...node.childNodes)
  }
  const url = `https://apple.news/${articleID}`
  const argument = fields.get('apple-itunes-app')?.split(',').map(part => part.trim()).find(part => part.startsWith('app-argument='))?.slice(13)
  const title = fields.get('og:title')?.trim()
  if (argument !== url || fields.get('og:type') !== 'article' || !title || title === 'Apple News') throw new AppleNewsCacheError('failed')
  const description = fields.get('og:description')?.trim()
  return { id: articleID, url, title, summary: `${scope}${description ? `\n${description}` : ''}` }
}
