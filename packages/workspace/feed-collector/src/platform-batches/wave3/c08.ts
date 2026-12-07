/** Public feeds for wave 3 group c08. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const STORY_LIMIT = 30

function decodeHtml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#039;', "'")
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replaceAll('&nbsp;', ' ')
}

function storyPath(href: string): string | undefined {
  const match = /^https:\/\/arstechnica\.com\/([a-z0-9-]+\/\d{4}\/\d{2}\/[a-z0-9-]+)\/$/.exec(href)
  if (!match) return undefined
  return match[1]
}

/** Homepage Most Read list. Stories outside that list are ignored. */
function parseArsMostRead(body: string): readonly ParsedFeedItem[] {
  const start = body.indexOf('class="component-most-read')
  const end = start < 0 ? -1 : body.indexOf('most-read-customize', start)
  if (start < 0 || end < 0) throw new Error('Invalid Ars most read')
  const section = body.slice(start, end)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  const rankMark = String.raw`<span class="shrink-0 text-green-400">(\d{1,2})\.</span>`
  const linkMark = String.raw`[\s\S]{0,500}?<a class="most-read-title[^"]*"\s+href="([^"]*)">([^<]*)</a>`
  const pattern = new RegExp(`${rankMark}${linkMark}`, 'g')
  for (const match of section.matchAll(pattern)) {
    if (items.length >= STORY_LIMIT) break
    const rank = Number(String(match[1]))
    if (rank !== items.length + 1) continue
    const title = decodeHtml(String(match[3])).replace(/\s+/g, ' ').trim()
    if (!title) continue
    const path = storyPath(String(match[2]))
    if (!path || seen.has(path)) continue
    seen.add(path)
    items.push({ id: path, title: title.slice(0, 512), url: `https://arstechnica.com/${path}/` })
  }
  if (items.length === 0) throw new Error('Invalid Ars most read')
  return items
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Ars Technica', flow: 'F4', url: 'https://arstechnica.com/', userAgent: DEFAULT_USER_AGENT, parse: parseArsMostRead },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
