/** Public feeds for wave 1 group a04. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const productHeaders = { 'content-type': 'application/json', 'user-agent': DEFAULT_USER_AGENT }

function fields(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function slot(payload: readonly unknown[], index: unknown): unknown {
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= payload.length) return undefined
  return payload[index]
}

function text(payload: readonly unknown[], index: unknown): string | undefined {
  const value = slot(payload, index)
  return typeof value === 'string' ? value : undefined
}

function digits(payload: readonly unknown[], index: unknown): string | undefined {
  const value = slot(payload, index)
  if (typeof value === 'string' && /^\d+$/.test(value)) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value)
  return undefined
}

function publicUrl(value: string, origin: string): URL | undefined {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.origin !== origin || url.username !== '' || url.password !== '' || url.pathname.length <= 1) return undefined
  return url
}

/** Homepage industry flashes. Rows without a Leiphone article URL are dropped. */
function parseLeiphoneNewsflash(body: string): readonly ParsedFeedItem[] {
  const payload = fields(JSON.parse(body))
  if (!payload || !Array.isArray(payload.article)) throw new Error('Invalid Leiphone newsflash')
  return payload.article.flatMap((value): ParsedFeedItem[] => {
    const entry = fields(value)
    const title = typeof entry?.title === 'string' ? entry.title.trim() : ''
    const href = typeof entry?.url === 'string' ? publicUrl(entry.url, 'https://www.leiphone.com') : undefined
    if (!title || !href) return []
    const url = `${href.origin}${href.pathname}${href.search}`
    return [{ id: url, title, url }]
  })
}

function publishedAt(value: string | undefined): string | undefined {
  if (!value || !/^\d{10}$/.test(value)) return undefined
  return new Date(Number(value) * 1000).toISOString()
}

function tmtUrl(value: string | undefined, guid: string): string {
  const fallback = `https://www.tmtpost.com/${guid}.html`
  if (!value) return fallback
  const url = publicUrl(value, 'https://www.tmtpost.com')
  if (!url || url.pathname !== `/${guid}.html`) return fallback
  return `${url.origin}${url.pathname}`
}

function hotIndex(payload: readonly unknown[]): number | undefined {
  for (const value of payload) {
    const entry = fields(value)
    if (entry && typeof entry.getHotPostList === 'number' && Number.isInteger(entry.getHotPostList)) return entry.getHotPostList
  }
  return undefined
}

/** Nuxt payload for the public hot ranking. Malformed rows are dropped. */
function parseTmtHot(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid TMTPost hot list')
  const index = hotIndex(payload)
  const hot = index === undefined ? undefined : fields(slot(payload, index))
  const list = hot ? slot(payload, hot.data) : undefined
  if (!Array.isArray(list)) throw new Error('Invalid TMTPost hot list')
  return list.flatMap((ref): ParsedFeedItem[] => {
    const post = fields(slot(payload, ref))
    if (!post) return []
    const guid = digits(payload, post.post_guid)
    const title = text(payload, post.title)?.trim() ?? ''
    if (!guid || !title) return []
    const published = publishedAt(digits(payload, post.time_published))
    return [{ id: guid, title, url: tmtUrl(text(payload, post.short_url), guid), ...(published && { publishedAt: published }) }]
  })
}

function forumSlug(value: string): string | undefined {
  const slug = value.toLowerCase()
  if (slug.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return undefined
  return slug
}

function userIdFrom(body: unknown): string | undefined {
  const id = fields(fields(fields(fields(body)?.data)?.user)?.result)?._id
  return typeof id === 'string' && /^[A-Za-z0-9]{8,40}$/.test(id) ? id : undefined
}

function postPath(id: string, slug: unknown): string {
  if (typeof slug === 'string' && slug.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return `/posts/${id}/${slug}`
  return `/posts/${id}`
}

function postedAt(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 ? value : undefined
}

function postItem(value: unknown, origin: string): ParsedFeedItem[] {
  const post = fields(value)
  const id = post?._id
  const title = typeof post?.title === 'string' ? post.title.trim() : ''
  if (typeof id !== 'string' || !/^[A-Za-z0-9]{8,40}$/.test(id) || !title) return []
  const published = postedAt(post?.postedAt)
  return [{ id, title, url: `${origin}${postPath(id, post?.slug)}`, ...(published && { publishedAt: published }) }]
}

function postItems(body: unknown, origin: string, invalid: string): readonly ParsedFeedItem[] {
  const results = fields(fields(fields(body)?.data)?.posts)?.results
  if (!Array.isArray(results)) throw new Error(invalid)
  return results.flatMap(value => postItem(value, origin))
}

/** Public posts by one selected forum account. */
function forumPosts(sourceName: 'LessWrong' | 'Alignment Forum', origin: 'https://www.lesswrong.com' | 'https://www.alignmentforum.org'): FeedInputAdapter {
  const invalid = `Invalid ${sourceName} user posts`
  return {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: origin, maxRequests: 2,
    resolve(input, flow) {
      const slug = forumSlug(input)
      if (flow !== 'F5' || !slug) return undefined
      const url = new URL('/graphql', origin)
      url.searchParams.set('user', slug)
      return url
    },
    async readFixed(url, fetcher) {
      const slug = forumSlug(url.searchParams.get('user') ?? '')
      if (!slug) throw new Error(invalid)
      const endpoint = `${origin}/graphql`
      const userResponse = await fetcher(endpoint, {
        method: 'POST', headers: productHeaders,
        body: JSON.stringify({ query: `query { user(input: {selector: {slug: "${slug}"}}) { result { _id } } }` }),
      })
      if (!userResponse.ok) throw new Error(invalid)
      const userId = userIdFrom(await userResponse.json())
      if (!userId) throw new Error(invalid)
      const postsResponse = await fetcher(endpoint, {
        method: 'POST', headers: productHeaders,
        body: JSON.stringify({ query: `query { posts(input: {terms: {view: "userPosts", userId: "${userId}", limit: 20}}) { results { _id title slug postedAt } } }` }),
      })
      if (!postsResponse.ok) throw new Error(invalid)
      return postItems(await postsResponse.json(), origin, invalid)
    },
  }
}

function accountFeed(input: string, flow: string, accepted: string, pattern: RegExp, url: (id: string) => URL): URL | undefined {
  if (flow !== accepted || !pattern.test(input)) return undefined
  return url(input)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'InfoQ中国', flow: 'F4', url: 'https://www.infoq.cn/feed', userAgent: DEFAULT_USER_AGENT },
  { sourceName: '新智元', flow: 'F5', url: 'https://aiera.com.cn/feed/' },
  { sourceName: '极客公园', flow: 'F4', url: 'https://www.geekpark.net/rss' },
  { sourceName: '钛媒体', flow: 'F4', url: 'https://www.tmtpost.com/hot/_payload.json', parse: parseTmtHot },
  { sourceName: '雷峰网', flow: 'F4', url: 'https://www.leiphone.com/site/YejieKuaixun', parse: parseLeiphoneNewsflash },
  { sourceName: 'Vimeo', flow: 'F1', url: 'https://vimeo.com/channels/staffpicks/videos/rss' },
  { sourceName: 'Vimeo', flow: 'F4', url: 'https://vimeo.com/channels/bestoftheyear/videos/rss' },
  { sourceName: 'Alignment Forum', flow: 'F4', url: 'https://www.alignmentforum.org/feed.xml?view=frontpage' },
  { sourceName: 'LessWrong', flow: 'F1', url: 'https://www.lesswrong.com/feed.xml?view=curated' },
  { sourceName: 'LessWrong', flow: 'F4', url: 'https://www.lesswrong.com/feed.xml?view=frontpage' },
  { sourceName: 'Bear Blog', flow: 'F4', url: 'https://bearblog.dev/discover/feed/', userAgent: DEFAULT_USER_AGENT },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['萌娘百科', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://zh.moegirl.org.cn',
    resolve(input, flow) {
      if (flow !== 'F5' || !/^[\p{L}\p{N}](?:[ \p{L}\p{N}_·.-]{0,78}[\p{L}\p{N}])?$/u.test(input)) return undefined
      const url = new URL('/api.php', 'https://zh.moegirl.org.cn')
      url.searchParams.set('action', 'feedcontributions')
      url.searchParams.set('user', input)
      url.searchParams.set('feedformat', 'atom')
      return url
    },
  }],
  ['Vimeo', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://vimeo.com',
    resolve: (input, flow) => accountFeed(input, flow, 'F5', /^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/, id => new URL(`https://vimeo.com/${id}/videos/rss`)),
  }],
  ['Alignment Forum', forumPosts('Alignment Forum', 'https://www.alignmentforum.org')],
  ['LessWrong', forumPosts('LessWrong', 'https://www.lesswrong.com')],
  ['Lobsters', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://lobste.rs',
    resolve: (input, flow) => accountFeed(input, flow, 'F5', /^[A-Za-z0-9][A-Za-z0-9_-]{0,24}$/, id => new URL(`https://lobste.rs/~${id}/stories.rss`)),
  }],
  ['Bear Blog', {
    input: 'account', flows: ['F5'], format: 'xml',
    resolve(input, flow) {
      const slug = input.toLowerCase()
      if (flow !== 'F5' || slug.length > 63 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return undefined
      return new URL(`https://${slug}.bearblog.dev/feed/`)
    },
  }],
])
