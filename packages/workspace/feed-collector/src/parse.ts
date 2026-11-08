/** Bounded-response normalization for RSS, Atom, and JSON Feed. */
import { assertNever } from '@moonweaveai/dsh-util-values'
import { SyntaxValidator } from 'fast-xml-validator'
import { parseFeed as parseDocument } from 'feedsmith'
import type { FeedItemBody, ParsedFeedItem } from './types.ts'
export type { ParsedFeedItem } from './types.ts'

function normalize(
  id: string | undefined,
  title: string | undefined,
  link: string | undefined,
  publishedAt: string | undefined,
  summary: string | undefined,
  base: string,
  content?: FeedItemBody,
): ParsedFeedItem[] {
  let url: string | undefined
  if (link) {
    try {
      const parsed = new URL(link, base)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') url = parsed.href
    } catch (error) {
      // Invalid links are omitted from the item.
      void error
    }
  }
  id ||= url
  title ||= id
  return id && title ? [{ id, title, ...(url && { url }), ...(publishedAt && { publishedAt }),
    ...(summary && { summary }), ...(content?.text && { content }) }] : []
}

/** Parse RSS 1.0, RSS 2.0, Atom, or JSON Feed items.
 * @param body - Feed document.
 * @param sourceUrl - Feed URL used to resolve relative links.
 * @returns Normalized items with stable identifiers and titles.
 */
export function parseFeed(body: string, sourceUrl: string): readonly ParsedFeedItem[] {
  if (!body.trimStart().startsWith('{')) {
    // RSS descriptions can contain an HTML document as literal CDATA.
    for (const token of body.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!\s*(\w+)/g)) {
      if (token[1] && /^(?:DOCTYPE|ENTITY)$/i.test(token[1])) throw new Error('XML declarations with entities are not supported')
    }
    SyntaxValidator.validate(body)
  }
  const result = parseDocument(body)
  switch (result.format) {
    case 'rss':
      return (result.feed.items ?? []).flatMap(item =>
        normalize(item.guid?.value, item.title, item.link, item.pubDate, item.description, sourceUrl,
          item.content?.encoded ? { text: item.content.encoded, format: 'html' } : undefined))
    case 'rdf':
      return (result.feed.items ?? []).flatMap(item =>
        normalize(item.rdf?.about, item.title, item.link, item.dc?.dates?.[0], item.description, sourceUrl,
          item.content?.encoded ? { text: item.content.encoded, format: 'html' } : undefined))
    case 'atom':
      return (result.feed.entries ?? []).flatMap(item => normalize(
        item.id, item.title?.value, item.links?.find(link => !link.rel || link.rel === 'alternate')?.href,
        item.published ?? item.updated, item.summary?.value, sourceUrl,
        item.content?.value ? { text: item.content.value,
          format: item.content.type === 'html' || item.content.type === 'xhtml' ? 'html' : 'text' } : undefined,
      ))
    case 'json':
      return (result.feed.items ?? []).flatMap(item =>
        normalize(item.id, item.title, item.url, item.date_published, item.summary ?? item.content_text, sourceUrl,
          item.content_text ? { text: item.content_text, format: 'text' }
            : item.content_html ? { text: item.content_html, format: 'html' } : undefined))
    default: return assertNever(result)
  }
}
