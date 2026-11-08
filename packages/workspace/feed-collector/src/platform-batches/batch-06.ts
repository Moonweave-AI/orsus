/** Public article updates for the sixth platform batch. */
import type { FeedRoute } from '../routes.ts'
import type { FeedInputAdapter } from '../input-routes.ts'
import type { ParsedFeedItem } from '../types.ts'

function parseYicai(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid Yicai latest articles')
  return payload.flatMap((value: unknown): ParsedFeedItem[] => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return []
    const entry = Object.fromEntries(Object.entries(value))
    if (typeof entry.NewsID !== 'number' || typeof entry.NewsTitle !== 'string' || !entry.NewsTitle.trim() || typeof entry.url !== 'string' || !/^\/(?:news|video)\/\d+\.html$/.test(entry.url)) return []
    return [{ id: String(entry.NewsID), title: entry.NewsTitle.trim(), url: `https://www.yicai.com${entry.url}`, ...(typeof entry.CreateDate === 'string' && { publishedAt: entry.CreateDate }) }]
  })
}

/** Recent articles supplied by first-party APIs. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '第一财经', flow: 'F5', url: 'https://www.yicai.com/api/ajax/getlatest?page=1&pagesize=30', parse: parseYicai },
]

/** Selected-resource feeds for this batch. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
