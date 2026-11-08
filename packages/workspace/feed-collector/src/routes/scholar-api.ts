/** Anonymous scholarly catalog feeds. */
import { parseFeed } from '../parse.ts'
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

/** DOI names accepted for exact Crossref lookup. */
export const crossrefDoiPattern = /^10\.\d{4,9}\/[^\s\p{Cc}\p{Cs}]{1,480}$/u

function crossref(body: string): readonly ParsedFeedItem[] {
  const response = object(JSON.parse(body))
  const message = object(response.message)
  const items = response['message-type'] === 'work' ? [message] : message.items
  if (!Array.isArray(items)) throw new Error('Invalid Crossref works response')
  return items.flatMap((value: unknown): ParsedFeedItem[] => {
    const work = object(value)
    const title: unknown = Array.isArray(work.title) ? work.title[0] : undefined
    if (typeof work.DOI !== 'string' || !crossrefDoiPattern.test(work.DOI) || typeof title !== 'string' || !title.trim()) return []
    return [{ id: work.DOI, title: title.trim(), url: `https://doi.org/${encodeURIComponent(work.DOI)}` }]
  })
}

/** Recently updated scholarly catalog records and proceedings. */
export const scholarApiRoutes: readonly FeedRoute[] = [
  { sourceName: 'Crossref', flow: 'F5', url: 'https://api.crossref.org/works?sort=updated&order=desc&rows=5', parse: crossref },
  { sourceName: 'PMLR', flow: 'F5', url: 'https://proceedings.mlr.press/feed.xml', parse: body => parseFeed(body, 'https://proceedings.mlr.press/feed.xml').toReversed() },
]
