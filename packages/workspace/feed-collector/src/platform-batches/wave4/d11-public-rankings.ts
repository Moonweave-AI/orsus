/** Public provider rankings shared by HTTP and Desktop readers. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, text } from './d11-html.ts'

type Element = DefaultTreeAdapterTypes.Element

const AP_ORIGIN = 'https://apnews.com'
/** AP's public homepage includes its editorially displayed Most Read ranking. */
export const AP_HOME = `${AP_ORIGIN}/`
/** Exact English-language Expedia 2026 Island Hot List release. */
export const EXPEDIA_ISLANDS = 'https://www.expedia.com/newsroom/expedia-reveals-2026-island-hot-list-the-next-wave-of-trending-islands/'

/** Read the ordered destinations from the canonical Expedia release.
 * @param body - HTML from the English 2026 Island Hot List release.
 * @returns The ten destinations with the displayed order, growth and publisher description.
 */
export function expediaIslandRanking(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const address = canonical && attribute(canonical, 'href')
  if (address !== EXPEDIA_ISLANDS) throw new Error('Invalid Expedia Island Hot List edition')
  let ranking = false
  for (const node of elements(page)) {
    if (node.tagName === 'h2') {
      if (ranking) break
      ranking = /^Expedia[’']s 2026 Island Hot List$/i.test(text(node))
    }
    if (!ranking || node.tagName !== 'ol') continue
    const start = attribute(node, 'start')
    if (start && start !== '1') break
    const entries = node.childNodes.filter((child): child is Element => defaultTreeAdapter.isElementNode(child) && child.tagName === 'li')
    if (entries.length !== 10) break
    const items = new Map<string, ParsedFeedItem>()
    let previousGrowth = Infinity
    for (const [index, entry] of entries.entries()) {
      const value = text(entry)
      const match = /^(.+?)\s*\(\+(\d{1,3})%\)\s*[–—-]\s*(.+)$/.exec(value)
      const growth = Number(match?.[2])
      if (!match?.[1] || !match[3] || growth > previousGrowth || (attribute(entry, 'value') ?? String(index + 1)) !== String(index + 1)) {
        throw new Error('Invalid Expedia Island Hot List entry')
      }
      previousGrowth = growth
      const title = match[1].trim()
      const id = `2026:${title.normalize('NFKC').toLowerCase()}`
      if (items.has(id)) throw new Error('Duplicate Expedia Island Hot List destination')
      items.set(id, { id, title, url: EXPEDIA_ISLANDS, summary: `#${index + 1} · +${growth}% YoY flight searches · ${match[3]}` })
    }
    return [...items.values()]
  }
  throw new Error('Incomplete Expedia Island Hot List ranking')
}

/** Extract AP's ordered Most Read headlines from its public homepage.
 * @param body - HTML from the AP homepage.
 * @returns The provider's ranked headlines.
 */
export function apMostRead(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  let inRanking = false
  for (const node of elements(page)) {
    if (node.tagName === 'h2') {
      if (inRanking) break
      inRanking = text(node).toLowerCase() === 'most read'
    }
    if (!inRanking || node.tagName !== 'ol') continue
    const start = attribute(node, 'start')
    if (start && start !== '1') break
    const entries = node.childNodes.filter((child): child is Element => defaultTreeAdapter.isElementNode(child) && child.tagName === 'li')
    if (entries.length < 2 || entries.length > 10) break
    const items = new Map<string, ParsedFeedItem>()
    for (const [index, entry] of entries.entries()) {
      const headline = element(entry, child => /^h[3-6]$/.test(child.tagName))
      const link = headline && element(headline, child => child.tagName === 'a')
      const href = link && attribute(link, 'href')
      const url = href ? URL.parse(href, AP_HOME) : null
      const id = url && /^\/article\/(?:[a-z0-9-]+-)?([a-f0-9]{32})\/?$/i.exec(url.pathname)?.[1]?.toLowerCase()
      const title = headline && text(headline)
      if (!url || url.origin !== AP_ORIGIN || url.username || url.password || !id || !title || items.has(id)
        || (attribute(entry, 'value') ?? String(index + 1)) !== String(index + 1)) throw new Error('Invalid AP Most Read entry')
      items.set(id, { id, title, url: `${url.origin}${url.pathname}`, summary: `AP Most Read · #${index + 1}` })
    }
    return [...items.values()]
  }
  throw new Error('AP Most Read list is unavailable')
}
