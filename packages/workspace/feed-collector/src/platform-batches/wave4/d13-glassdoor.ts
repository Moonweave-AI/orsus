/** Public Glassdoor Community text and native job search. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://www.glassdoor.com'
const PUBLIC_API = 'https://api.glassdoor.com'
const GRAPH = `${PUBLIC_API}/graph`
const JOB_SEARCH = `${PUBLIC_API}/job-search-next/bff/jobSearchResultsQuery`
const HANDLE = '[a-z0-9]+(?:-[a-z0-9]+)*'
const BOWL_PATH = new RegExp(`^/Community/(${HANDLE})$`)
const POST_HANDLE = new RegExp(`^${HANDLE}$`)
const OBJECT_ID = /^[a-f0-9]{24}$/
const COUNT = 20

const BOWL = `query GetBowlDetailsCG($params: GetBowlDetailsParams!) {
  getBowlDetailsCG(params: $params) { ... on Feed { _id handleUrl isVisible isLocked } }
}`
const POSTS = `query GetBowlPostsCG($params: GetFishbowlBowlPostsParams!, $query: GetFishbowlBowlPostsQuery) {
  getBowlPostsCG(params: $params, query: $query) {
    posts {
      _id handleUrl canonicalURL date
      messageData {
        ... on TextMessageData { text }
        ... on ImageMessageData { text }
        ... on MultiImageMessageData { text }
        ... on ShortVideoMessageData { text }
        ... on PollMessageData { text }
        ... on PromptMessageData { text }
      }
    }
  }
}`

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function bowlHandle(url: URL | null, origin: string): string | undefined {
  if (!url || url.origin !== origin || url.username || url.password || url.search || url.hash || url.pathname.length > 132) return undefined
  return BOWL_PATH.exec(url.pathname)?.[1]
}

async function graph(fetcher: typeof fetch, query: string, variables: object) {
  const response = await fetcher(GRAPH, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', accept: 'application/json', 'gd-csrf-token': '1',
      'apollographql-client-name': 'fishbowl', 'apollographql-client-version': '1.0',
      origin: PUBLIC_API, referer: `${PUBLIC_API}/Community/index.htm`,
    },
    body: JSON.stringify([{ operationName: null, query, variables }]),
  })
  if (!response.ok) throw new Error(`Glassdoor Community returned HTTP ${response.status}`)
  const value: unknown = await response.json()
  const payload = record(Array.isArray(value) && value.length === 1 ? value[0] : value)
  if ('errors' in payload || !('data' in payload)) throw new Error('Glassdoor Community response unavailable')
  return record(payload.data)
}

function bowlPosts(value: unknown, bowl: string): readonly ParsedFeedItem[] {
  if (!Array.isArray(value) || value.length > COUNT) throw new Error('Invalid Glassdoor Bowl posts')
  const items = new Map<string, ParsedFeedItem>()
  for (const row of value) {
    const post = record(row)
    const id = post._id
    const slug = post.handleUrl
    if (typeof id !== 'string' || !OBJECT_ID.test(id) || typeof slug !== 'string' || slug.length > 160 || !POST_HANDLE.test(slug)) {
      throw new Error('Invalid Glassdoor Bowl post identity')
    }
    const url = `${ORIGIN}/Community/${bowl}/${slug}`
    if (post.canonicalURL !== null && (typeof post.canonicalURL !== 'string' || URL.parse(post.canonicalURL, ORIGIN)?.href !== url)) {
      throw new Error('Glassdoor Bowl post belongs to a different resource')
    }
    const value = record(post.messageData).text
    const body = typeof value === 'string' ? value.trim() : ''
    if (!body || items.has(id)) continue
    const date = post.date
    if (typeof date !== 'string' || !Number.isFinite(Date.parse(date))) throw new Error('Invalid Glassdoor Bowl post date')
    const limit = 24_000
    items.set(id, {
      id, title: body.replace(/\s+/g, ' ').slice(0, 180), url, publishedAt: date,
      content: { text: body.slice(0, limit), format: 'text', ...(body.length > limit && { truncated: true }) },
    })
  }
  return [...items.values()]
}

/** Latest text-bearing posts from the exact visible, unlocked Glassdoor Bowl. */
export const glassdoorBowlPosts: FeedInputAdapter = {
  input: 'url', flows: ['F3'], format: 'json', fixedOrigin: PUBLIC_API, maxRequests: 2,
  resolve(input, flow) {
    const target = URL.parse(input)
    return flow === 'F3' && target && bowlHandle(target, ORIGIN) ? new URL(target.pathname, PUBLIC_API) : undefined
  },
  async readFixed(target, fetcher) {
    const handle = bowlHandle(target, PUBLIC_API)
    if (!handle) throw new Error('Invalid Glassdoor Bowl URL')
    const details = await graph(fetcher, BOWL, { params: { idOrHandleUrl: handle } })
    const bowl = record(details.getBowlDetailsCG)
    if (bowl.handleUrl !== handle || typeof bowl._id !== 'string' || !OBJECT_ID.test(bowl._id)
      || bowl.isVisible !== true || bowl.isLocked !== false) {
      throw new Error('Selected public Glassdoor Bowl unavailable')
    }
    const result = await graph(fetcher, POSTS, { params: { idOrHandleUrl: bowl._id }, query: { sort: 'byDate', count: COUNT } })
    return bowlPosts(record(result.getBowlPostsCG).posts, handle)
  },
}

/** Glassdoor’s public United States job search using the provider’s first result page. */
export const glassdoorJobSearch: NativeFeedSearchRoute = {
  sourceName: 'Glassdoor',
  flow: 'F1',
  resolve: () => new URL(JOB_SEARCH),
  read: {
    maxRequests: 1,
    async get(url, fetcher, keyword) {
      const response = await fetcher(url, {
        method: 'POST',
        headers: {
          accept: 'application/json', 'content-type': 'application/json', 'gd-csrf-token': '1',
          origin: url.origin, referer: `${url.origin}/Job/index.htm`,
        },
        body: JSON.stringify({
          excludeJobListingIds: [], filterParams: [], includeIndeedJobAttributes: true, keyword,
          locationId: 1, locationType: 'COUNTRY', numJobsToShow: 30, originalPageUrl: `${ORIGIN}/Job/index.htm`,
          pageCursor: '', pageNumber: 1, pageType: 'SERP', parameterUrlInput: '', queryString: '', seoFriendlyUrlInput: '', seoUrl: false,
        }),
      })
      if (!response.ok) throw new Error('Glassdoor Jobs search unavailable')
      return response.text()
    },
  },
  parse(body) {
    const payload = record(JSON.parse(body))
    const results = record(record(payload.data).jobListings)
    if (payload.errors || !Array.isArray(results.jobListings) || results.jobListings.length > 30
      || (!results.jobListings.length && results.totalJobsCount !== 0)) throw new Error('Invalid Glassdoor Jobs results')
    const items = new Map<string, ParsedFeedItem>()
    for (const entry of results.jobListings) {
      const listing = record(record(entry).jobview)
      const job = record(listing.job)
      const header = record(listing.header)
      const id = typeof job.listingId === 'number' && Number.isSafeInteger(job.listingId) ? String(job.listingId) : job.listingId
      const title = typeof job.jobTitleText === 'string' ? job.jobTitleText.trim().slice(0, 512) : ''
      const url = typeof header.seoJobLink === 'string' ? URL.parse(header.seoJobLink) : null
      if (typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id) || !title || url?.origin !== ORIGIN
        || url.username || url.password || !url.pathname.startsWith('/job-listing/')
        || url.searchParams.getAll('jl').length !== 1 || url.searchParams.get('jl') !== id || header.expired === true || items.has(id)) continue
      url.hash = ''
      url.search = new URLSearchParams({ jl: id }).toString()
      const fragments: readonly unknown[] = Array.isArray(job.descriptionFragmentsText) ? job.descriptionFragmentsText.slice(0, 3) : []
      const summary = [record(header.employer).name, header.locationName, ...fragments]
        .flatMap(value => typeof value === 'string' && value.trim() ? [value.trim().slice(0, 512)] : []).join(' · ')
      items.set(id, { id, title, url: url.href, ...(summary && { summary }) })
    }
    if (!items.size && results.jobListings.length) throw new Error('Glassdoor Jobs result identity did not match')
    return [...items.values()]
  },
}
