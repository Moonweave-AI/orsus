/** Anonymous job listings and publisher updates. */
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'

function parseRemoteOk(body: string): readonly ParsedFeedItem[] {
  const entries: unknown = JSON.parse(body)
  if (!Array.isArray(entries)) throw new Error('Invalid Remote OK feed')
  return entries.flatMap((value: unknown): ParsedFeedItem[] => {
    if (!value || typeof value !== 'object') return []
    const job: Record<string, unknown> = Object.fromEntries(Object.entries(value))
    if (typeof job.id !== 'string' || !job.id || typeof job.position !== 'string' || !job.position.trim() || typeof job.url !== 'string') return []
    const publishedAt = typeof job.date === 'string' ? job.date : undefined
    return [{ id: job.id, title: job.position.trim(), url: job.url, ...(publishedAt && { publishedAt }) }]
  })
}

/** Public feeds hosted by their providers. */
export const jobApiRoutes: readonly FeedRoute[] = [
  { sourceName: 'Remote OK', flow: 'F5', url: 'https://remoteok.com/api', parse: parseRemoteOk },
]
