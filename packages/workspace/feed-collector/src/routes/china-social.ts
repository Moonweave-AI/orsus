/** Public community feeds hosted by their respective platforms. */
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function parseBilibili(body: string): readonly ParsedFeedItem[] {
  const response = object(JSON.parse(body))
  const entries = object(response.data).list
  if (response.code !== 0 || !Array.isArray(entries)) throw new Error('Invalid Bilibili popular feed')
  return entries.flatMap((value): ParsedFeedItem[] => {
    const item = object(value)
    if (typeof item.bvid !== 'string' || !/^BV[A-Za-z0-9]{10}$/.test(item.bvid) || typeof item.title !== 'string' || !item.title.trim()) return []
    const date = typeof item.pubdate === 'number' ? new Date(item.pubdate * 1000) : undefined
    const publishedAt = date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined
    return [{ id: item.bvid, title: item.title.trim(), url: `https://www.bilibili.com/video/${item.bvid}`, ...(publishedAt && { publishedAt }) }]
  })
}

/** Anonymous community topic streams. */
export const chinaSocialRoutes: readonly FeedRoute[] = [
  { sourceName: 'Bilibili', flow: 'F4', url: 'https://api.bilibili.com/x/web-interface/popular?ps=20&pn=1', parse: parseBilibili },
  { sourceName: 'SegmentFault思否', flow: 'F3', url: 'https://segmentfault.com/feeds' },
  { sourceName: 'Linux.do', flow: 'F3', url: 'https://linux.do/latest.rss' },
]
