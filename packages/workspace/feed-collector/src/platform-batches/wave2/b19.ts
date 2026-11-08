/** Public feeds for wave 2 group b19. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function apolloData(body: string, message: string): Record<string, unknown> {
  const matched = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(body)
  if (!matched?.[1]) throw new Error(message)
  const pageProps = record(record(record(readJson(matched[1], message))?.props)?.pageProps)
  const data = record(record(pageProps?.apolloState)?.data)
  if (!data) throw new Error(message)
  return data
}

function wellfoundJob(data: Record<string, unknown>, ref: string): ParsedFeedItem | undefined {
  const job = record(data[ref])
  const title = typeof job?.title === 'string' ? job.title.trim() : ''
  const id = typeof job?.id === 'string' ? job.id : ''
  const slug = typeof job?.slug === 'string' ? job.slug : ''
  if (!/^[0-9]{1,12}$/.test(id) || !title || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return undefined
  const publishedAt = typeof job?.liveStartAt === 'number' ? new Date(job.liveStartAt * 1000).toISOString() : undefined
  return { id, title, url: `https://wellfound.com/jobs/${id}-${slug}`, ...(publishedAt && { publishedAt }) }
}

function parseWellfoundTrending(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Wellfound trending jobs'
  const data = apolloData(body, message)
  const trending = record(record(record(data.ROOT_QUERY)?.talent)?.seoLandingPageFeaturedJobs)?.trending
  if (!Array.isArray(trending)) throw new Error(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of trending) {
    const ref = record(value)?.__ref
    if (typeof ref !== 'string') continue
    const item = wellfoundJob(data, ref)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
  }
  if (items.length === 0) throw new Error(message)
  return items
}

function parseWellfoundSearch(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Wellfound job search'
  const data = apolloData(body, message)
  const talent = record(record(data.ROOT_QUERY)?.talent)
  const key = talent && Object.keys(talent).find(name => name.startsWith('seoLandingPageJobSearchResults'))
  const startups = key ? record(talent[key])?.startups : undefined
  if (!Array.isArray(startups)) throw new Error(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of startups) {
    const startupRef = record(value)?.__ref
    const listings = typeof startupRef === 'string' ? record(data[startupRef])?.highlightedJobListings : undefined
    if (!Array.isArray(listings)) continue
    for (const listing of listings) {
      const jobRef = record(listing)?.__ref
      if (typeof jobRef !== 'string') continue
      const item = wellfoundJob(data, jobRef)
      if (!item || seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
    }
  }
  if (items.length === 0) throw new Error(message)
  return items
}

const userAgent = DEFAULT_USER_AGENT

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Wellfound', flow: 'F1', url: 'https://wellfound.com/remote', userAgent, parse: parseWellfoundSearch },
  { sourceName: 'Wellfound', flow: 'F4', url: 'https://wellfound.com/jobs', userAgent, parse: parseWellfoundTrending },
  { sourceName: 'Wellfound', flow: 'F5', url: 'https://wellfound.com/role/r/software-engineer', userAgent, parse: parseWellfoundSearch },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
