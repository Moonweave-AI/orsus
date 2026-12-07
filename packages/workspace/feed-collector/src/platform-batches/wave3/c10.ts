/** Public feeds for wave 3 group c10. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://myanimelist.net'
const MANGA = `${ORIGIN}/topmanga.php`
type Medium = 'anime' | 'manga'
const MAX_ITEMS = 30

function character(code: number): string {
  if (!Number.isInteger(code) || code < 32 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return ''
  return String.fromCodePoint(code)
}

function decode(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex: string) => character(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]{1,7});/g, (_, digits: string) => character(Number(digits)))
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function rankedLink(href: string, medium: Medium): { id: string; url: string } | undefined {
  let parsed: URL
  try {
    parsed = new URL(href)
  } catch (error) {
    // Ranking links that are not absolute URLs are dropped.
    void error
    return undefined
  }
  if (parsed.origin !== ORIGIN || parsed.username || parsed.password || parsed.search || parsed.hash) return undefined
  let path: string
  try {
    path = decodeURIComponent(parsed.pathname)
  } catch (error) {
    // Percent-encoding that is not a path is dropped.
    void error
    return undefined
  }
  const match = /^\/(anime|manga)\/([1-9][0-9]{0,8})\/([^/]+)$/.exec(path)
  if (match?.[1] !== medium) return undefined
  const id = match[2]
  const slug = match[3]
  if (!id || !slug || slug === '.' || slug === '..') return undefined
  return { id, url: parsed.href }
}

function parseMalRanking(body: string, medium: Medium): readonly ParsedFeedItem[] {
  const expected = medium === 'anime' ? 'Top Anime' : 'Top Manga'
  const message = `Invalid MyAnimeList top ${medium}`
  if (/<title>\s*(Top Anime|Top Manga) - MyAnimeList\.net\s*<\/title>/.exec(body)?.[1] !== expected) throw new Error(message)
  const linkPattern = medium === 'anime'
    ? /<h3 class="fl-l fs14 fw-b anime_ranking_h3">\s*<a href="([^"]+)"[^>]*>\s*([^<]+?)\s*<\/a>\s*<\/h3>/
    : /<h3 class="manga_h3">\s*<a[^>]+href="([^"]+)"[^>]*>\s*([^<]+?)\s*<\/a>\s*<\/h3>/
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const match of body.matchAll(/<tr class="ranking-list">([\s\S]*?)<\/tr>/g)) {
    if (items.length >= MAX_ITEMS) break
    const row = match[1]
    if (!row) continue
    const rank = /<span class="lightLink top-anime-rank-text[^"]*">\s*([1-9][0-9]{0,2})\s*<\/span>/.exec(row)?.[1]
    const link = linkPattern.exec(row)
    const href = link?.[1]
    const rawTitle = link?.[2]
    if (!rank || !href || !rawTitle) continue
    const ranked = rankedLink(href, medium)
    const title = decode(rawTitle)
    if (!ranked || !title || seen.has(ranked.id)) continue
    seen.add(ranked.id)
    const score = /<span class="text on score-label[^"]*">(\d{1,2}\.\d{2})<\/span>/.exec(row)?.[1]
    items.push({ id: medium === 'manga' ? `manga:${ranked.id}` : ranked.id, title, url: ranked.url, summary: score ? `Rank ${rank} · ${score}` : `Rank ${rank}` })
  }
  const head = items[0]?.summary
  if (head !== 'Rank 1' && !head?.startsWith('Rank 1 · ')) throw new Error(message)
  return items
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  {
    sourceName: 'MyAnimeList',
    flow: 'F4',
    url: `${ORIGIN}/topanime.php`,
    userAgent: DEFAULT_USER_AGENT,
    parse: body => parseMalRanking(body, 'anime'),
  },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['MyAnimeList', {
    input: 'url', flows: ['F4'], format: 'xml', fixedOrigin: ORIGIN,
    resolve: (input, flow) => flow === 'F4' && input === MANGA ? new URL(MANGA) : undefined,
    parse: body => parseMalRanking(body, 'manga'),
  }],
])
