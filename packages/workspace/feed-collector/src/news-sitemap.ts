/** Google News sitemap parsing for publishers that expose no feed. */
import type { ParsedFeedItem } from './types.ts'

function decodeXml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function elementText(block: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(block)
  if (!match?.[1]) return undefined
  const text = decodeXml(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/<[^>]+>/g, '').trim()
  return text || undefined
}

/**
 * Parse the titled entries of a Google News sitemap whose locations a publisher pattern accepts.
 * @param body - Sitemap XML.
 * @param message - Error message when the document is not a news sitemap.
 * @param location - Accepted article URL pattern.
 * @returns One item per accepted entry, identified by its location.
 */
export function newsSitemapItems(body: string, message: string, location: RegExp): readonly ParsedFeedItem[] {
  if (!body.includes('<urlset') || !body.includes('http://www.sitemaps.org/schemas/sitemap/0.9')) throw new Error(message)
  return body.split('<url>').slice(1).flatMap((block): ParsedFeedItem[] => {
    const end = block.indexOf('</url>')
    if (end < 0) return []
    const entry = block.slice(0, end)
    const loc = elementText(entry, 'loc')
    const title = elementText(entry, 'news:title')
    const publishedAt = elementText(entry, 'news:publication_date')
    if (!loc || !title || !location.test(loc)) return []
    return [{ id: loc, title, url: loc, ...(publishedAt && { publishedAt }) }]
  })
}
