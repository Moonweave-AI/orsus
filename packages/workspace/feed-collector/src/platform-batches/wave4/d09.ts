/** Public author and community streams plus Stack Overflow item operations. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { InstanceFeedDetailRoute, InstanceFeedSearchRoute, NativeFeedDetailRoute, NativeFeedSearchRoute, RegisteredNativeFeedDetailRoute, RegisteredNativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import { siteInputs } from '../../routes/sites.ts'
import { stackNetworkQuestions } from '../../routes/forum-native.ts'
import type { FeedFlow, FeedItemBody, FeedSearchHit, ParsedFeedItem } from '../../types.ts'
import { inputSources as bearInputs } from '../wave1/a04.ts'
import { inputSources as newsletterInputs } from '../wave1/a05.ts'
import { inputSources as indieProductInputs } from '../wave3/c20.ts'

const PAGE_SIZE = 15
const MAX_PAGES = 2
const ID = /^[1-9][0-9]{0,15}$/
const LEMMY_USER = /^[a-zA-Z0-9_]{1,64}(?:@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)?$/
const STACK_OVERFLOW = 'https://stackoverflow.com'
const STACK_API = 'https://api.stackexchange.com'
const STACK_TAG = /^[a-z0-9][a-z0-9+#.-]{0,34}$/
const HASHNODE = 'https://hashnode.com'
const HACKADAY = 'https://hackaday.com'
const INSTRUCTABLES = 'https://www.instructables.com'
const INSTRUCTABLES_AUTHOR = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,49}$/
const TUMBLR = 'https://www.tumblr.com'
const TUMBLR_TRENDING = `${TUMBLR}/explore/trending`
const LESSWRONG = 'https://www.lesswrong.com'
const BLIND = 'https://www.teamblind.com'
const DRIBBBLE = 'https://dribbble.com'
const DRIBBBLE_CATEGORIES = new Set(['animation', 'branding', 'illustration', 'mobile', 'print', 'product-design', 'typography', 'web-design'])
const GUMROAD = 'https://gumroad.com'
const GUMROAD_BEST_SELLERS = '/discover?sort=best_sellers'
const NINEGAG = 'https://9gag.com'
const NINEGAG_POST = /^\/gag\/([a-zA-Z0-9]{5,24})$/
const SUBSTACK = 'https://substack.com'
const MEDIUM = 'https://medium.com'
const MEDIUM_TAG_ARCHIVE = 'https://api.medium.com'
const MEDIUM_MOST_READ = 'posts:{"sortOrder":"MOST_READ","timeRange":{"kind":"ALL_TIME"}}'
const PUBLISHER_TAG = /^[a-z0-9][a-z0-9-]{0,79}$/
const BUTTONDOWN = 'https://buttondown.com'
const FANTIA = 'https://fantia.jp'
const KOFI = 'https://ko-fi.com'
const KOFI_CREATOR = /^(?:https:\/\/ko-fi\.com\/)?([A-Za-z0-9][A-Za-z0-9_-]{0,79})(?:\/posts)?\/?$/
const KOFI_PAGE_ID = /^[A-Z][A-Z0-9]{7,15}$/
const KOFI_POST = /^\/post\/(?:[A-Za-z0-9-]+-)?([A-Z][A-Z0-9]{7,18})\/?$/
const PATREON = 'https://www.patreon.com'
const PATREON_ACCEPT = 'application/vnd.api+json'
const PATREON_POST_FIELDS = 'title,url,patreon_url,published_at,current_user_can_view,content_teaser_text,teaser_text'
const BEEHIIV_PUBLICATION = /^[a-z0-9][a-z0-9-]{0,62}\.beehiiv\.com$/
const INDIE = 'https://www.indiehackers.com'
const INDIE_PROFILE_ARTICLES = 4
const WORDPRESS_COM_API = 'https://public-api.wordpress.com'
const WORDPRESS_DISCOVER = '/wpcom/v2/read/streams/discover'
const WORDPRESS_POPULAR_POSTS = '/wp-json/wordpress-popular-posts/v1/popular-posts'
const HASHNODE_TAG = /^[a-z0-9][a-z0-9-]{0,79}$/
type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function numericId(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined
}

function webUrl(value: unknown): URL | undefined {
  const parsed = typeof value === 'string' ? URL.parse(value) : null
  return parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password ? parsed : undefined
}

function selectedSite(input: string): URL | undefined {
  const site = webUrl(input)
  return site?.protocol === 'https:' && !site.port && !site.hash ? site : undefined
}

function iso(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return undefined
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function rows(value: unknown, subject: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`Invalid ${subject} list`)
  return value
}

function unique(items: readonly ParsedFeedItem[]): ParsedFeedItem[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
}

function lemmyUrl(input: string, flow: FeedFlow): URL | undefined {
  const site = selectedSite(input)
  if (!site) return undefined
  if (flow === 'F2') {
    const community = /^\/c\/([a-zA-Z0-9_]+)\/?$/.exec(site.pathname)?.[1]
    return community && !site.search ? new URL(`/feeds/c/${community}.xml?sort=Hot`, site) : undefined
  }
  if (flow !== 'F5' || (site.search && site.search !== '?api=4' && site.search !== '?api=3')) return undefined
  const username = /^\/u\/([^/]+)\/?$/.exec(site.pathname)?.[1]
  const personId = /^\/person\/([^/]+)\/?$/.exec(site.pathname)?.[1]
  const url = new URL(site.search === '?api=4' ? '/api/v4/person/content' : '/api/v3/user', site)
  if (username && LEMMY_USER.test(username)) url.searchParams.set('username', username)
  else if (personId && ID.test(personId)) url.searchParams.set('person_id', personId)
  else return undefined
  url.searchParams.set('limit', String(PAGE_SIZE))
  return url
}

function lemmyItem(value: unknown, kind: 'post' | 'comment', publishedField: 'published' | 'published_at', personId?: string): ParsedFeedItem | undefined {
  const view = record(value)
  const entity = record(view?.[kind])
  if (entity?.deleted === true || entity?.removed === true) return undefined
  const url = webUrl(entity?.ap_id)
  const publishedAt = iso(entity?.[publishedField])
  const body = text(kind === 'post' ? entity?.body : entity?.content)
  const title = kind === 'post' ? text(entity?.name) : body?.replace(/\s+/g, ' ').slice(0, 140)
  if (!url || !numericId(entity?.id) || !title || !publishedAt || (personId && numericId(entity?.creator_id) !== personId)) {
    throw new Error('Invalid Lemmy author item')
  }
  return { id: url.href, title, url: url.href, publishedAt, ...(body && { content: { text: body, format: 'text' } }) }
}

async function readLemmy(url: URL, get: (url: URL) => Promise<string>): Promise<readonly ParsedFeedItem[]> {
  if (url.pathname.startsWith('/feeds/c/')) return parseFeed(await get(url), url.href)
  const items: ParsedFeedItem[] = []
  const target = new URL(url)
  let author = url.searchParams.get('person_id') ?? undefined
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (url.pathname === '/api/v3/user') target.searchParams.set('page', String(page))
    const response = record(JSON.parse(await get(target)))
    if (!response) throw new Error('Invalid Lemmy author response')
    if (url.pathname === '/api/v3/user') {
      const person = record(record(response.person_view)?.person)
      const personId = numericId(person?.id)
      if (!personId || (author && author !== personId)) throw new Error('Invalid Lemmy author identity')
      author = personId
      const posts = rows(response.posts, 'Lemmy posts')
      const comments = rows(response.comments, 'Lemmy comments')
      for (const post of posts) {
        const item = lemmyItem(post, 'post', 'published', author)
        if (item) items.push(item)
      }
      for (const comment of comments) {
        const item = lemmyItem(comment, 'comment', 'published', author)
        if (item) items.push(item)
      }
      if (posts.length < PAGE_SIZE && comments.length < PAGE_SIZE) break
    } else {
      for (const value of rows(response.items, 'Lemmy items')) {
        const kind = record(value)?.type_
        if (kind !== 'post' && kind !== 'comment') throw new Error('Invalid Lemmy author item type')
        const item = lemmyItem(value, kind, 'published_at', author)
        if (item) items.push(item)
      }
      const cursor = response.next_page
      if (cursor === undefined || cursor === null) break
      if (typeof cursor !== 'string' || !cursor || cursor.length > 512 || cursor === target.searchParams.get('page_cursor')) {
        throw new Error('Invalid Lemmy pagination cursor')
      }
      target.searchParams.set('page_cursor', cursor)
    }
  }
  const result = unique(items)
  // v3 returns separate post and comment lists with no common ordering.
  if (url.pathname === '/api/v3/user') result.sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
  return result
}

function wordpressUrl(input: string, flow: FeedFlow): URL | undefined {
  const site = selectedSite(input)
  if (!site) return undefined
  const base = site.pathname.replace(/\/+$/, '')
  if ((flow === 'F2' || flow === 'F5') && !site.search) {
    site.pathname = `${base}/feed/`
    return site
  }
  if (flow === 'F4' && !site.search) {
    site.pathname = `${base}${WORDPRESS_POPULAR_POSTS}`
    site.search = new URLSearchParams({
      post_type: 'post', range: 'last7days', order_by: 'views', limit: String(PAGE_SIZE),
      _fields: 'id,status,type,link,date_gmt,title,content',
    }).toString()
    return site
  }
  if (flow !== 'F3') return undefined
  const categories = site.searchParams.get('categories')
  const comments = site.searchParams.has('comments', '1')
  if (site.searchParams.size !== 1 || (!comments && (!categories || !ID.test(categories)))) return undefined
  site.pathname = `${base}/wp-json/wp/v2/${comments ? 'comments' : 'posts'}`
  if (comments) site.searchParams.delete('comments')
  else site.searchParams.set('ignore_sticky', 'true')
  site.searchParams.set('per_page', String(PAGE_SIZE))
  site.searchParams.set('_fields', comments ? 'id,author_name,link,date_gmt,content' : 'id,title,link,date_gmt,content')
  return site
}

function wordpressComHost(hostname: string): boolean {
  return /^[a-z0-9][a-z0-9-]*\.wordpress\.com$/.test(hostname)
}

function wordpressComPost(value: unknown): { url: URL; slug: string } | undefined {
  if (typeof value !== 'string') return undefined
  const url = selectedSite(value)
  if (!url || url.search || !wordpressComHost(url.hostname)) return undefined
  const slug = /^\/\d{4}\/\d{2}\/\d{2}\/([a-z0-9][a-z0-9-]{0,199})\/?$/.exec(url.pathname)?.[1]
  return slug ? { url, slug } : undefined
}

function wordpressItem(value: unknown, site: string, comments: boolean): ParsedFeedItem {
  const row = record(value)
  const id = numericId(row?.id)
  const url = webUrl(row?.link)
  const title = text(comments ? row?.author_name : record(row?.title)?.rendered)
  const publishedAt = typeof row?.date_gmt === 'string' ? iso(`${row.date_gmt}Z`) : undefined
  const content = record(row?.content)
  const body = content?.protected === true ? undefined : text(content?.rendered)
  if (!id || !url || !publishedAt) throw new Error('Invalid WordPress feed item')
  return {
    id: `${site}/${comments ? 'comment' : 'post'}/${id}`, title: title ?? url.href, url: url.href, publishedAt,
    ...(body && { content: { text: body, format: 'html' } }),
  }
}

async function readWordPress(url: URL, get: (url: URL) => Promise<string>): Promise<readonly ParsedFeedItem[]> {
  if (url.pathname.endsWith('/feed/')) return parseFeed(await get(url), url.href)
  const comments = url.pathname.endsWith('/comments')
  const site = `${url.origin}${url.pathname.slice(0, url.pathname.lastIndexOf('/wp-json/'))}`
  if (url.pathname.endsWith(WORDPRESS_POPULAR_POSTS)) {
    const posts = rows(JSON.parse(await get(url)), 'WordPress popular posts')
    return unique(posts.map((value) => {
      const post = record(value)
      if (post?.type !== 'post' || post.status !== 'publish' || webUrl(post.link)?.origin !== url.origin) {
        throw new Error('Invalid WordPress popular post')
      }
      return wordpressItem(post, site, false)
    }))
  }
  const target = new URL(url)
  const items: ParsedFeedItem[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    if (page > 0) target.searchParams.set('offset', String(page * PAGE_SIZE))
    const values = rows(JSON.parse(await get(target)), 'WordPress items')
    for (const value of values) items.push(wordpressItem(value, site, comments))
    if (values.length < PAGE_SIZE) break
  }
  return unique(items)
}

function subscribeToPublicFeed(registry: ReadonlyMap<string, FeedInputAdapter>, sourceName: string): FeedInputAdapter {
  const feed = registry.get(sourceName)
  if (!feed?.flows.includes('F5')) throw new Error(`Missing public publication feed: ${sourceName}`)
  return { ...feed, flows: ['F2'], resolve: (input, flow) => flow === 'F2' ? feed.resolve(input, 'F5') : undefined }
}

function discourseSubscription(input: string, flow: FeedFlow): URL | undefined {
  const site = selectedSite(input)
  if (flow !== 'F2' || !site || site.search) return undefined
  const path = site.pathname.replace(/\/+$/, '')
  if (/(?:^|\/)c\/(?:[a-z0-9_-]+\/)+[1-9][0-9]*$/i.test(path)) site.pathname = `${path}.rss`
  else if (!path.endsWith('.rss')) site.pathname = `${path}/latest.rss`
  else if (!/(?:\/latest\.rss|\/c\/(?:[a-z0-9_-]+\/)+[1-9][0-9]*\.rss)$/i.test(path)) return undefined
  return site
}

function beehiivSubscription(): FeedInputAdapter {
  const feed = subscribeToPublicFeed(newsletterInputs, 'Beehiiv')
  return {
    ...feed, input: 'url',
    resolve(input, flow) {
      const url = selectedSite(input)
      const id = url && url.origin === feed.fixedOrigin
        && !url.search ? /^\/feeds\/([A-Za-z0-9]{8,32})\.xml$/.exec(url.pathname)?.[1] : undefined
      return feed.resolve(id ?? input, flow)
    },
  }
}

function indieAuthorUpdates(): FeedInputAdapter {
  const product = indieProductInputs.get('Indie Hackers')
  if (!product?.readFixed) throw new Error('Missing Indie Hackers product updates')
  const readProduct = product.readFixed
  return {
    ...product, maxRequests: 1 + INDIE_PROFILE_ARTICLES,
    resolve(input, flow) {
      if (flow !== 'F5') return undefined
      const author = /^@[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(input) ? new URL(`/${input.slice(1)}`, INDIE) : webUrl(input)
      if (author && indieProfile(author)) return author
      if (author?.origin === INDIE && !author.search && !author.hash) {
        const slug = /^\/product\/([^/]+)\/?$/.exec(author.pathname)?.[1]
        if (slug) return product.resolve(slug, flow)
      }
      return product.resolve(input, flow)
    },
    async readFixed(url, get) {
      const profile = indieProfile(url)
      if (!profile) return readProduct(url, get)
      const response = await get(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Indie Hackers profile returned HTTP ${response.status}`)
      const page = parse(await response.text())
      const canonicalUrl = canonical(page)
      if (!canonicalUrl || indieProfile(canonicalUrl) !== profile
        || ![...elements(page, 'h1')].some(node => hasClass(node, 'bio-block__name') && nodeText(node))) {
        throw new Error('Invalid Indie Hackers author profile')
      }
      const posts = new Map<string, URL>()
      for (const section of elements(page, 'section')) {
        if (!hasClass(section, 'articles-block')) continue
        for (const node of elements(section, 'a')) {
          if (!hasClass(node, 'articles-block__article-link')) continue
          const post = indiePost(URL.parse(attr(node, 'href') ?? '', url)?.href)
          if (post && posts.size < INDIE_PROFILE_ARTICLES) posts.set(post.href, post)
        }
      }
      const items: ParsedFeedItem[] = []
      for (const post of posts.values()) {
        const result = await get(post, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
        if (!result.ok) throw new Error(`Indie Hackers post returned HTTP ${result.status}`)
        const article = indieArticle(await result.text(), post)
        if (!article) throw new Error('Invalid Indie Hackers profile article')
        if (article.author === profile) items.push(article.item)
      }
      return items
    },
  }
}

/** Public resources and site subscriptions for publishing and forum sources. */
export const wave4D09Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map<string, FeedInputAdapter>([
  ['Stack Exchange Network', stackNetworkQuestions],
  ['Stack Overflow', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: STACK_API,
    resolve(input, flow) {
      const tag = input.toLowerCase()
      if (flow !== 'F3' || !STACK_TAG.test(tag)) return undefined
      const url = stackUrl('questions')
      url.searchParams.set('tagged', tag)
      url.searchParams.set('sort', 'creation')
      url.searchParams.set('order', 'desc')
      url.searchParams.set('pagesize', String(PAGE_SIZE))
      return url
    },
    async readFixed(url, get) {
      const response = await get(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Stack Overflow returned HTTP ${response.status}`)
      const tag = url.searchParams.get('tagged')
      return unique(stackRows(await response.text()).map((value) => {
        if (!tag || !rows(record(value)?.tags, 'Stack Overflow tags').includes(tag)) {
          throw new Error('Stack Overflow returned a question outside the selected tag')
        }
        return stackQuestion(value)
      }))
    },
  }],
  ['Lemmy', {
    input: 'community', inputByFlow: { F5: 'account' }, flows: ['F2', 'F5'], format: 'xml', maxRequests: MAX_PAGES,
    resolve: lemmyUrl, read: readLemmy,
  }],
  ['WordPress自托管站点', {
    input: 'site', flows: ['F2', 'F3', 'F4', 'F5'], format: 'xml', maxRequests: MAX_PAGES,
    resolve: wordpressUrl, read: readWordPress,
  }],
  ['WordPress.com', {
    input: 'site', flows: ['F2'], format: 'xml',
    resolve(input, flow) {
      const site = selectedSite(input)
      if (flow !== 'F2' || !site || site.search) return undefined
      const hostedBlog = wordpressComHost(site.hostname) && site.pathname === '/'
      const officialBlog = site.origin === 'https://wordpress.com' && /^\/blog\/?$/.test(site.pathname)
      return hostedBlog || officialBlog ? wordpressUrl(site.href, flow) : undefined
    },
  }],
  ['Ghost出版平台', subscribeToPublicFeed(siteInputs, 'Ghost出版平台')],
  ['Dribbble', {
    input: 'account', inputByFlow: { F3: 'query' }, flows: ['F3', 'F5'], format: 'xml', fixedOrigin: DRIBBBLE,
    resolve(input, flow) {
      if (flow === 'F3') return DRIBBBLE_CATEGORIES.has(input) ? new URL(`/shots?category=${input}`, DRIBBBLE) : undefined
      const designer = input.toLowerCase()
      return flow === 'F5' && designer !== 'shots' && /^[a-z0-9_-]{1,100}$/.test(designer) ? new URL(`/${designer}`, DRIBBBLE) : undefined
    },
    async readFixed(url, get) {
      const response = await get(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Dribbble returned HTTP ${response.status}`)
      return dribbbleShots(await response.text(), url.pathname, url.searchParams.get('category') ?? undefined)
    },
  }],
  ['Instructables', {
    input: 'account', flows: ['F2'], format: 'json', fixedOrigin: INSTRUCTABLES,
    resolve(input, flow) {
      if (flow !== 'F2' || !INSTRUCTABLES_AUTHOR.test(input)) return undefined
      const url = new URL('/json-api/getIblesByAuthor', INSTRUCTABLES)
      url.search = new URLSearchParams({ screenName: input, offset: '0', limit: String(PAGE_SIZE), sort: 'RECENT' }).toString()
      return url
    },
    readFixed: instructablesAuthor,
  }],
  ['Substack', {
    input: 'query', flows: ['F3'], format: 'json', fixedOrigin: SUBSTACK, maxRequests: 2,
    resolve(input, flow) {
      if (flow !== 'F3' || !input.trim() || input.length > 80) return undefined
      const url = new URL('/api/v1/reader/feed/tabs', SUBSTACK)
      url.searchParams.set('category', input)
      return url
    },
    async readFixed(url, get) {
      const selected = url.searchParams.get('category')?.trim().toLowerCase()
      const tabs = await get(new URL('/api/v1/reader/feed/tabs', SUBSTACK))
      if (!tabs.ok) throw new Error(`Substack tabs returned HTTP ${tabs.status}`)
      const categories = record(await tabs.json())
      const match = rows(categories?.tabs, 'Substack categories').map(record).find(tab =>
        tab?.type === 'category' && (text(tab.id) === selected || text(tab.name)?.toLowerCase() === selected))
      const id = text(match?.id)
      if (!id || !ID.test(id)) throw new Error('Unknown Substack category')
      const response = await get(substackCategoryUrl(id))
      if (!response.ok) throw new Error(`Substack category returned HTTP ${response.status}`)
      return substackCategory(await response.text(), id)
    },
  }],
  ['Discourse站点集群', { input: 'site', flows: ['F2'], format: 'xml', resolve: discourseSubscription }],
  ['Bear Blog', subscribeToPublicFeed(bearInputs, 'Bear Blog')],
  ['Buttondown', subscribeToPublicFeed(newsletterInputs, 'Buttondown')],
  ['Beehiiv', beehiivSubscription()],
  ['Indie Hackers', indieAuthorUpdates()],
  ['Ko-fi', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: KOFI, maxRequests: 1 + MAX_PAGES,
    resolve(input, flow) {
      const handle = KOFI_CREATOR.exec(input)?.[1]
      return flow === 'F5' && handle ? new URL(`/${handle}/posts`, KOFI) : undefined
    },
    readFixed: readKofiPublicPosts,
  }],
  ['Medium', {
    input: 'account', flows: ['F2', 'F5'], format: 'xml',
    resolve(input, flow) {
      return (flow === 'F2' || flow === 'F5') && /^@?[a-zA-Z0-9][a-zA-Z0-9-]{0,99}$/.test(input)
        ? new URL(`/feed/${input}`, MEDIUM) : undefined
    },
  }],
  ['Blogger Blogspot', {
    input: 'site', flows: ['F2', 'F4'], format: 'json',
    resolve(input, flow) {
      const site = selectedSite(input)
      if (!site || site.search || !bloggerHome(site)) return undefined
      if (flow === 'F4') return site
      return flow === 'F2' ? bloggerFeed(site) : undefined
    },
    async read(url, get) {
      const body = await get(url)
      return url.pathname === '/' ? bloggerPopular(body, url) : bloggerSearch(body, url)
    },
  }],
  ['ConvertKit Kit', {
    input: 'site', flows: ['F2', 'F5'], format: 'xml',
    resolve(input, flow) {
      const site = selectedSite(input)
      return (flow === 'F2' || flow === 'F5') && site && !site.search && /^\/(?:profile\/posts\/?|posts\/?)?$/.test(site.pathname)
        ? new URL('/profile/posts', site.origin) : undefined
    },
    async read(url, get) { return kitArchive(await get(url), url) },
  }],
  ['Hashnode', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: HASHNODE,
    resolve(input, flow) {
      if (flow !== 'F3') return undefined
      const site = selectedSite(input)
      const tag = site?.origin === HASHNODE && !site.search ? /^\/tag\/([^/]+)\/?$/.exec(site.pathname)?.[1] : input.replace(/^#/, '')
      return tag && HASHNODE_TAG.test(tag) ? new URL(`/tag/${tag}`, HASHNODE) : undefined
    },
    async readFixed(url, fetcher) {
      const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Hashnode tag returned HTTP ${response.status}`)
      return hashnodeItems(await response.text(), url.href)
    },
  }],
])

/** Public tag rankings selected independently of the publisher's account and site subscriptions. */
export const wave4D09RankingInputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['Medium', {
    input: 'community', flows: ['F4'], format: 'xml', fixedOrigin: MEDIUM_TAG_ARCHIVE,
    resolve(input, flow) {
      const tag = input.trim().toLowerCase()
      return flow === 'F4' && PUBLISHER_TAG.test(tag) ? mediumTagArchive(tag) : undefined
    },
    async readFixed(url, fetcher) {
      const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Medium tag archive returned HTTP ${response.status}`)
      return mediumMostRead(await response.text(), url)
    },
  }],
  ['WordPress.com', {
    input: 'community', flows: ['F4'], format: 'json', fixedOrigin: WORDPRESS_COM_API,
    resolve(input, flow) {
      const tag = input.trim().toLowerCase()
      return flow === 'F4' && PUBLISHER_TAG.test(tag) ? wordpressDiscover([tag]) : undefined
    },
    parse: wordpressPopularCards,
  }],
]

function* nodes(root: Node): Iterable<Node> {
  const pending = [root]
  while (pending.length) {
    const next = pending.pop()
    if (!next) break
    yield next
    if ('childNodes' in next) {
      for (let i = next.childNodes.length - 1; i >= 0; i--) {
        const child = next.childNodes[i]
        if (child) pending.push(child)
      }
    }
  }
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(value => value.name === name)?.value
}

function hasClass(node: Element, name: string): boolean {
  return attr(node, 'class')?.split(/\s+/).includes(name) ?? false
}

function* elements(root: Node, tag: string): Iterable<Element> {
  for (const node of nodes(root)) if (defaultTreeAdapter.isElementNode(node) && node.tagName === tag) yield node
}

function nodeText(root: Node): string {
  let result = ''
  for (const node of nodes(root)) if (defaultTreeAdapter.isTextNode(node)) result += node.value
  return result.trim()
}

function canonical(page: Node): URL | undefined {
  const link = [...elements(page, 'link')].find(node => attr(node, 'rel') === 'canonical')
  return link && webUrl(attr(link, 'href'))
}

async function readKofiPublicPosts(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const get = async (url: URL) => {
    const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`Ko-fi returned HTTP ${response.status}`)
    return parse(await response.text())
  }
  const profile = await get(url)
  const meta = [...elements(profile, 'meta')]
  const profileType = meta.find(node => attr(node, 'property') === 'og:type')
  const canonicalMeta = meta.find(node => attr(node, 'property') === 'og:url')
  const profileUrl = canonicalMeta && webUrl(attr(canonicalMeta, 'content'))
  const profileIds = new Set([...elements(profile, 'a')]
    .filter(node => hasClass(node, 'js-trigger-report-modal') && attr(node, 'data-reported-content-type') === 'PAGE')
    .map(node => attr(node, 'data-reported-page-id')))
  const pageId = profileIds.values().next().value
  if (!profileType || attr(profileType, 'content') !== 'profile' || profileUrl?.origin !== KOFI || profileUrl.search || profileUrl.hash
    || profileUrl.pathname.toLowerCase() !== url.pathname.toLowerCase() || profileIds.size !== 1 || !pageId || !KOFI_PAGE_ID.test(pageId)) {
    throw new Error('Invalid Ko-fi creator Posts page')
  }
  const result = new Map<string, ParsedFeedItem>()
  for (let index = 0; index < MAX_PAGES; index++) {
    const target = new URL('/Feed/PostTabFeed', KOFI)
    target.search = new URLSearchParams({ pageIndex: String(index), pageId }).toString()
    const page = await get(target)
    const divs = [...elements(page, 'div')]
    const items = divs.filter(node => hasClass(node, 'feeditem-unit'))
    if (!items.length && !divs.some(node => attr(node, 'id') === 'noRecentFeedItems')) {
      throw new Error('Invalid Ko-fi creator Posts response')
    }
    for (const row of items) {
      const links = [...elements(row, 'a')]
      const reports = links.filter(node => hasClass(node, 'js-trigger-report-modal') && attr(node, 'data-reported-content-type') === 'FEED_ITEM')
      const [report] = reports
      if (!report || reports.length !== 1 || attr(report, 'data-reported-page-id') !== pageId) throw new Error('Ko-fi returned another creator’s update')
      if (attr(report, 'data-reported-feed-item-type') !== 'User_Added_Post') continue
      const link = links.find(node => hasClass(node, 'view-post-link'))
      const target = link && URL.parse(attr(link, 'href') ?? '', KOFI)
      const id = target && KOFI_POST.exec(target.pathname)?.[1]
      const titleNode = [...elements(row, 'span')].find(node => hasClass(node, 'content-text-post-header'))
      const title = titleNode && nodeText(titleNode)
      if (!id || !title || target.origin !== KOFI || target.username || target.password || target.hash) throw new Error('Invalid Ko-fi post card')
      const preview = [...elements(row, 'div')].find(node => hasClass(node, 'content-text-post-content'))
      const summary = preview && nodeText(preview)
      if (!result.has(id)) result.set(id, { id, title, url: KOFI + target.pathname, ...(summary && { summary }) })
      if (result.size === PAGE_SIZE) break
    }
    if (result.size >= PAGE_SIZE || !divs.some(node => hasClass(node, 'feed-show-more'))) break
  }
  return [...result.values()]
}

function lesswrongId(item: FeedSearchHit['item']): string | undefined {
  const url = webUrl(item.url) ?? webUrl(item.id)
  if (url?.origin === LESSWRONG && url.hash) return undefined
  if (/^[A-Za-z0-9]{12,32}$/.test(item.id)) return item.id
  return url?.origin === LESSWRONG ? /^\/posts\/([A-Za-z0-9]{12,32})(?:\/|$)/.exec(url.pathname)?.[1] : undefined
}

function lesswrongSearch(body: string): readonly ParsedFeedItem[] {
  const result = rows(JSON.parse(body), 'LessWrong search responses')
  if (result.length !== 1) throw new Error('Invalid LessWrong search response')
  const hits = rows(record(result[0])?.hits, 'LessWrong post results')
  return unique(hits.map((value) => {
    const hit = record(value)
    const id = text(hit?.objectID)
    const title = text(hit?.title)
    if (!id || !/^[A-Za-z0-9]{12,32}$/.test(id) || !title) throw new Error('Invalid LessWrong search post')
    const summary = text(record(record(hit?._snippetResult)?.body)?.value)
    const publishedAt = iso(hit?.postedAt)
    return { id, title, url: `${LESSWRONG}/posts/${id}`, ...(publishedAt && { publishedAt }),
      ...(summary && { summary: nodeText(parse(summary)) }) }
  }))
}

function blindPost(value: unknown): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value, BLIND) : null
  if (url?.origin !== BLIND || url.username || url.password
    || !/^\/post\/[a-z0-9]+(?:-[a-z0-9]+){2,40}$/.test(url.pathname)) return undefined
  return new URL(url.pathname, BLIND)
}

function blindSearch(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const url = canonical(page)
  if (url?.origin !== BLIND || !/^\/search\/[^/]+$/.test(url.pathname)) throw new Error('Invalid Blind search page')
  const items: ParsedFeedItem[] = []
  for (const link of elements(page, 'a')) {
    if (attr(link, 'data-testid') !== 'article-preview-click-box') continue
    const item = blindPost(attr(link, 'href'))
    const title = nodeText(link)
    if (!item || !title) throw new Error('Invalid Blind search post')
    items.push({ id: item.pathname.slice('/post/'.length), title, url: item.href })
  }
  if (!items.length && ![...elements(page, 'h2')].some(node => nodeText(node).startsWith('No results found for '))) {
    throw new Error('Missing Blind search results')
  }
  return unique(items)
}

function gumroadProduct(value: unknown): URL | undefined {
  const url = webUrl(value)
  if (!url || url.protocol !== 'https:' || url.port || !/^[a-z0-9][a-z0-9-]{0,62}\.gumroad\.com$/.test(url.hostname)
    || !/^\/l\/[A-Za-z0-9_-]{1,100}\/?$/.test(url.pathname)) return undefined
  return new URL(url.pathname.replace(/\/$/, ''), url.origin)
}

function gumroadCreatorPost(value: unknown): URL | undefined {
  const url = webUrl(value)
  if (!url || url.protocol !== 'https:' || url.port || url.search || url.hash
    || !/^[a-z0-9][a-z0-9-]{0,62}\.gumroad\.com$/.test(url.hostname)
    || !/^\/p\/[a-z0-9][a-z0-9-]{0,254}$/.test(url.pathname)) return undefined
  return url
}

function gumroadPage(body: string, component: string, expectedPath?: string): Record<string, unknown> {
  const page = parse(body)
  const root = [...elements(page, 'div')].find(node => attr(node, 'id') === 'app')
  const data = root && attr(root, 'data-page')
  const state = data ? record(JSON.parse(data)) : undefined
  const props = record(state?.props)
  if (state?.component !== component || !props || (expectedPath && state.url !== expectedPath)) {
    throw new Error('Invalid Gumroad page')
  }
  return props
}

function gumroadSearch(body: string, expectedPath?: string): readonly ParsedFeedItem[] {
  const results = record(gumroadPage(body, 'Discover/Index', expectedPath).search_results)
  return unique(rows(results?.products, 'Gumroad search products').map((value) => {
    const product = record(value)
    const id = text(product?.id)
    const title = text(product?.name)
    const url = gumroadProduct(product?.url) ?? webUrl(product?.url)
    if (!id || !title || !url) throw new Error('Invalid Gumroad search product')
    return { id, title, url: url.href }
  }))
}

function dribbbleShots(body: string, pathname: string, category?: string): readonly ParsedFeedItem[] {
  const document = parse(body)
  const page = canonical(document)
  if (page?.origin !== DRIBBBLE || page.pathname !== pathname) throw new Error('Invalid Dribbble shot page')
  if (pathname === '/shots') {
    const sort = [...elements(document, 'span')].find(node => attr(node, 'data-test') === 'filter-active-shot-view')
    if (!sort || nodeText(sort) !== 'Popular') throw new Error('Invalid Dribbble Popular view')
    if (category && ![...elements(document, 'li')].some(node => hasClass(node, 'category') && hasClass(node, 'active')
      && [...elements(node, 'a')].some(anchor => attr(anchor, 'data-param') === 'category' && attr(anchor, 'data-value') === category))) {
      throw new Error('Invalid Dribbble category')
    }
  }
  const main = [...elements(document, 'div')].find(node => attr(node, 'id') === 'main')
  if (pathname !== '/shots' && (!main || !ID.test(attr(main, 'data-user-id') ?? '')
    || ![...elements(document, 'header')].some(node => hasClass(node, 'profile-user-sticky-header')))) {
    throw new Error('Invalid Dribbble designer profile')
  }
  const grid = main && [...elements(main, 'ol')].find(node => hasClass(node, 'shots-grid'))
  if (!grid) throw new Error('Missing Dribbble shots')
  const items: ParsedFeedItem[] = []
  for (const node of elements(grid, 'li')) {
    if (!hasClass(node, 'shot-thumbnail') || attr(node, 'data-boost-id') || attr(node, 'data-is-boost-fallback') === 'true') continue
    const id = attr(node, 'data-thumbnail-id')
    const link = [...elements(node, 'a')].find(anchor => hasClass(anchor, 'shot-thumbnail-link'))
    const raw = link && attr(link, 'href')
    const path = raw && /^\/shots\/([1-9]\d{0,15})(?:-[a-z0-9_-]+)?$/i.exec(raw)
    const titleNode = [...elements(node, 'div')].find(child => hasClass(child, 'shot-title'))
    const title = titleNode && nodeText(titleNode)
    if (!id || !path || path[1] !== id || !title) throw new Error('Invalid Dribbble shot')
    items.push({ id, title, url: new URL(path[0], DRIBBBLE).href })
  }
  return unique(items)
}

function instructablesProject(item: FeedSearchHit['item']): URL | undefined {
  const url = webUrl(item.url)
  if (url?.origin !== INSTRUCTABLES || url.search || url.hash
    || !/^\/[A-Za-z0-9][A-Za-z0-9-]{0,160}\/?$/.test(url.pathname)) return undefined
  return new URL(url.pathname.replace(/\/?$/, '/'), INSTRUCTABLES)
}

function instructablesProjectSteps(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  const expected = instructablesProject(item)
  const page = parse(body)
  if (!expected || canonical(page)?.href !== expected.href) return undefined
  const metadata = [...elements(page, 'script')]
    .filter(script => attr(script, 'type') === 'application/ld+json')
    .map(script => record(JSON.parse(nodeText(script))))
  const article = metadata.find(row => row?.['@type'] === 'Article' && record(row.mainEntityOfPage)?.['@id'] === expected.href)
  const guide = metadata.find(row => row?.['@type'] === 'HowTo' && row.name === article?.name)
  if (!text(article?.name) || !Array.isArray(guide?.step) || guide.step.length === 0) return undefined
  const parts = [text(guide.description)].filter(part => part !== undefined)
  for (const [index, value] of guide.step.entries()) {
    const step = record(value)
    const heading = text(step?.name)
    if (step?.['@type'] !== 'HowToStep' || step.url !== `${expected.href}#step${index + 1}` || !heading || typeof step.text !== 'string') {
      return undefined
    }
    parts.push([heading, text(step.text)].filter(part => part !== undefined).join('\n'))
  }
  return { text: parts.join('\n\n'), format: 'text' }
}

async function instructablesAuthor(url: URL, get: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const author = url.searchParams.get('screenName')
  if (!author || !INSTRUCTABLES_AUTHOR.test(author)) throw new Error('Invalid Instructables author')
  const response = await get(url, { headers: { 'x-requested-with': 'XMLHttpRequest', accept: 'application/json' } })
  if (!response.ok) throw new Error(`Instructables projects returned HTTP ${response.status}`)
  const payload = record(await response.json())
  return unique(rows(payload?.instructables, 'Instructables author projects').flatMap((value): ParsedFeedItem[] => {
    const project = record(value)
    if (project?.status === 'LIMBO') return []
    const id = text(project?.id)
    const title = text(project?.title)
    const slug = text(project?.urlString)
    if (text(record(project?.author)?.screenName)?.toLowerCase() !== author.toLowerCase() || project?.status !== 'PUBLISHED'
      || !id || !/^[A-Za-z0-9]{8,32}$/.test(id) || !title || !slug || !/^[A-Za-z0-9][A-Za-z0-9-]{0,160}$/.test(slug)) {
      throw new Error('Invalid Instructables author project')
    }
    const publishedAt = iso(project.publishDate)
    return [{ id, title, url: new URL(`/${slug}/`, INSTRUCTABLES).href, ...(publishedAt && { publishedAt }) }]
  }))
}

function hashnodeItems(body: string, canonical: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const hasCanonical = [...elements(page, 'link')].some(node => attr(node, 'rel') === 'canonical' && attr(node, 'href') === canonical)
  if (!hasCanonical) throw new Error('Invalid Hashnode page')
  const isFeed = canonical === `${HASHNODE}/feed`
  if (isFeed && ![...elements(page, 'span')].some(node => nodeText(node) === 'Popular posts')) throw new Error('Missing Hashnode popular feed')
  for (const node of elements(page, 'script')) {
    if (attr(node, 'type') !== 'application/ld+json') continue
    const document = record(JSON.parse(nodeText(node)))
    const list = isFeed ? document : document?.['@type'] === 'CollectionPage' && document.url === canonical ? record(document.mainEntity) : undefined
    if (list?.['@type'] !== 'ItemList') continue
    const indexed = rows(list.itemListElement, 'Hashnode posts').map((value) => {
      const entry = record(value)
      const post = record(entry?.item)
      const url = webUrl(post?.url)
      const title = text(post?.headline)
      const position = numericId(entry?.position)
      const publishedAt = iso(post?.datePublished)
      if (entry?.['@type'] !== 'ListItem' || post?.['@type'] !== 'BlogPosting' || !url || !title || !position || !publishedAt) {
        throw new Error('Invalid Hashnode post')
      }
      const summary = text(post.description)
      return { position: Number(position), item: { id: url.href, title, url: url.href, publishedAt, ...(summary && { summary }) } }
    })
    return unique(indexed.sort((a, b) => a.position - b.position).map(value => value.item))
  }
  throw new Error('Missing Hashnode post list')
}

function hashnodeSearch(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.success !== true) throw new Error('Invalid Hashnode search response')
  return unique(rows(payload.posts, 'Hashnode search posts').flatMap((value) => {
    const post = record(value)
    if (post?.type !== 'story' || post.isActive !== true || post.isDelisted === true) return []
    const domain = text(post.blogDomain)
    const slug = text(post.slug)
    const title = text(post.title)
    const site = domain && !domain.includes('://') ? selectedSite(`https://${domain}`) : undefined
    if (!site || !site.hostname.includes('.') || site.search || !slug || !/^[a-z0-9][a-z0-9-]{0,199}$/.test(slug) || !title) {
      throw new Error('Invalid Hashnode search post')
    }
    const url = instancePath(site, slug).href
    const publishedAt = iso(post.dateAdded)
    const summary = text(post.brief)
    return [{ id: url, title, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  }))
}

function hashnodeDetail(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  const page = parse(body)
  if (canonical(page)?.href !== item.url) return undefined
  const posting = [...elements(page, 'script')].some((script) => {
    if (attr(script, 'type') !== 'application/ld+json') return false
    const metadata = record(JSON.parse(nodeText(script)))
    return metadata?.['@type'] === 'BlogPosting' && metadata.url === item.url
  })
  if (!posting) return undefined
  for (const article of elements(page, 'article')) {
    const content = [...elements(article, 'div')].find(node => hasClass(node, 'prose-reading'))
    const html = content && serialize(content).trim()
    if (html) return { text: html, format: 'html' }
  }
}

function hackadayTrending(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const panel = [...elements(page, 'aside')].find(node => [...elements(node, 'h1')].some(heading => nodeText(heading) === 'Trending Projects'))
  if (!panel) throw new Error('Missing Hackaday Trending Projects')
  const items: ParsedFeedItem[] = []
  for (const row of elements(panel, 'div')) {
    if (!hasClass(row, 'trending-project')) continue
    const link = [...elements(row, 'a')].find(node => hasClass(node, 'trending-image'))
    const url = link && webUrl(attr(link, 'href'))
    const id = url && /^\/project\/([1-9][0-9]*)\/?$/.exec(url.pathname)?.[1]
    const heading = link && [...elements(link, 'h2')][0]
    const title = heading && nodeText(heading)
    if (!url || url.origin !== 'https://hackaday.io' || !id || !title) throw new Error('Invalid Hackaday trending project')
    items.push({ id, title, url: `https://hackaday.io/project/${id}` })
  }
  if (!items.length) throw new Error('Empty Hackaday Trending Projects')
  return unique(items)
}

function tumblrItem(value: unknown): ParsedFeedItem | undefined {
  const post = record(value)
  if (post?.objectType !== 'post' || post.isBlazed === true) return undefined
  const id = text(post.idString)
  const url = webUrl(post.postUrl)
  const summary = text(post.summary)
  const title = summary ?? text(post.slug)?.replaceAll('-', ' ') ?? text(post.blogName)
  const timestamp = post.timestamp
  if (!id || !/^\d{1,24}$/.test(id) || !url || !title || typeof timestamp !== 'number'
    || !Number.isSafeInteger(timestamp) || timestamp < 1 || timestamp > 8_640_000_000_000) {
    throw new Error('Invalid Tumblr trending post')
  }
  const blocks = Array.isArray(post.content) ? post.content.map(record) : []
  const body = Array.isArray(post.trail) && !post.trail.length && blocks.every(block => block?.type === 'text')
    ? blocks.map(block => text(block?.text)).filter(Boolean).join('\n\n')
    : ''
  return { id, title, url: url.href, publishedAt: new Date(timestamp * 1000).toISOString(), ...(summary && { summary }),
    ...(body && { content: { text: body, format: 'text' } }) }
}

function tumblrPageState(body: string): Record<string, unknown> | undefined {
  const page = parse(body)
  const node = [...elements(page, 'script')].find(script => attr(script, 'id') === '___INITIAL_STATE___')
  return node && record(JSON.parse(nodeText(node)))
}

function tumblrTrending(body: string): readonly ParsedFeedItem[] {
  const state = tumblrPageState(body)
  if (state?.routeName !== 'explore-page') throw new Error('Invalid Tumblr Explore page')
  const queries = rows(record(state.queries)?.queries, 'Tumblr page queries')
  const trending = queries.map(record).find(query => Array.isArray(query?.queryKey) && query.queryKey.length === 1 && query.queryKey[0] === 'explore-trending')
  const pages = rows(record(record(trending?.state)?.data)?.pages, 'Tumblr trending pages')
  if (!pages.length) throw new Error('Missing Tumblr trending page')
  return unique(pages.flatMap(value => rows(record(value)?.items, 'Tumblr trending posts').flatMap((post) => {
    const item = tumblrItem(post)
    return item ? [item] : []
  })))
}

function tumblrSearch(body: string, query?: string): readonly ParsedFeedItem[] {
  const state = tumblrPageState(body)
  if (state?.routeName !== 'search') throw new Error('Invalid Tumblr Search page')
  const queries = rows(record(state.queries)?.queries, 'Tumblr search queries')
  const expected = query === undefined ? 'searchTimeline-post-' : `searchTimeline-post-${query}-top-`
  const timeline = queries.map(record).find(entry => Array.isArray(entry?.queryKey) && entry.queryKey.length === 1
    && typeof entry.queryKey[0] === 'string' && entry.queryKey[0].startsWith(expected))
  const pages = rows(record(record(timeline?.state)?.data)?.pages, 'Tumblr search pages')
  if (!pages.length) throw new Error('Missing Tumblr search page')
  return unique(pages.flatMap(page => rows(record(page)?.items, 'Tumblr search posts').flatMap((value) => {
    const post = record(value)
    if (post?.state !== 'published' || post.isNsfw === true) return []
    const item = tumblrItem(post)
    return item ? [item] : []
  })))
}

function tumblrPostIdentity(value: unknown): { blog: string; id: string; slug?: string } | undefined {
  const url = webUrl(value)
  if (url?.protocol !== 'https:' || url.port) return undefined
  const post = /^\/([a-z0-9-]{1,32})\/([0-9]{1,24})(?:\/([^/]{1,600}))?\/?$/.exec(url.pathname)
  const slug = post?.[3]
  if (slug && !/^(?:[a-z0-9_-]|%(?!2f|5c|00|0a|0d)[0-9a-f]{2})+$/i.test(slug)) return undefined
  if (url.origin === TUMBLR) {
    return post?.[1] && post[2] ? { blog: post[1], id: post[2], ...(slug && { slug }) } : undefined
  }
  const blog = /^([a-z0-9-]{1,32})\.tumblr\.com$/.exec(url.hostname)?.[1]
  return blog && post?.[1] === 'post' && post[2] ? { blog, id: post[2], ...(slug && { slug }) } : undefined
}

function tumblrPostText(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  const expected = tumblrPostIdentity(item.url)
  const state = tumblrPageState(body)
  if (!expected || state?.routeName !== 'peepr-blog-permalink') return undefined
  const timeline = record(record(state.PeeprRoute)?.initialTimeline)
  const post = rows(timeline?.objects, 'Tumblr permalink posts').map(record).find(value => value?.objectType === 'post'
    && value.idString === expected.id && value.blogName === expected.blog && value.state === 'published' && value.isNsfw !== true)
  if (!post) return undefined
  const blocks = (value: unknown) => Array.isArray(value)
    ? value.map(record).flatMap(block => block?.type === 'text' ? text(block.text) ?? [] : []) : []
  const trail = Array.isArray(post.trail) ? post.trail.map(record).flatMap(entry => blocks(entry?.content)) : []
  const content = [...trail, ...blocks(post.content)].join('\n\n')
  return content ? { text: content, format: 'text' } : undefined
}

function nineGagPermalink(value: unknown): URL | undefined {
  const url = webUrl(value)
  return url?.hostname === '9gag.com' && !url.port && !url.search && !url.hash && NINEGAG_POST.test(url.pathname)
    ? new URL(url.pathname, NINEGAG) : undefined
}

function nineGagSearch(body: string): readonly ParsedFeedItem[] {
  const result = record(JSON.parse(body))
  if (record(result?.meta)?.status !== 'Success') throw new Error('9GAG search failed')
  return unique(rows(record(result?.data)?.posts, '9GAG search posts').slice(0, 10).flatMap((value) => {
    const post = record(value)
    if (post?.promoted === 1 || post?.nsfw === 1) return []
    const url = nineGagPermalink(post?.url)
    const id = url && NINEGAG_POST.exec(url.pathname)?.[1]
    const timestamp = post?.creationTs
    if (!id || post?.id !== id || post.nsfw !== 0 || typeof post.title !== 'string' || typeof timestamp !== 'number'
      || !Number.isSafeInteger(timestamp) || timestamp < 1 || timestamp > 9_999_999_999) {
      throw new Error('Invalid 9GAG search post')
    }
    const title = text(post.title) ?? '9GAG post'
    return [{ id, title, url: url.href, publishedAt: new Date(timestamp * 1000).toISOString() }]
  }))
}

function nineGagItemUrl(item: FeedSearchHit['item']): URL | undefined {
  const url = nineGagPermalink(item.url)
  return url?.pathname === `/gag/${item.id}` ? url : undefined
}

function nineGagPostSummary(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  const expected = nineGagItemUrl(item)
  const page = parse(body)
  if (!expected || canonical(page)?.href !== expected.href) return undefined
  for (const script of elements(page, 'script')) {
    if (attr(script, 'src')) continue
    const literal = /^window\._config = JSON\.parse\(("(?:\\.|[^"\\])*")\);$/.exec(nodeText(script))?.[1]
    if (!literal) continue
    const decoded: unknown = JSON.parse(literal)
    if (typeof decoded !== 'string') return undefined
    const pageData = record(JSON.parse(decoded))
    const post = record(record(pageData?.data)?.post)
    if (record(pageData?.config)?.page_key !== 'Post' || post?.id !== item.id || post.nsfw !== 0
      || nineGagPermalink(post.url)?.href !== expected.href) return undefined
    const caption = text(post.description) ?? text(post.altText)
    return caption ? { text: caption, format: 'text' } : undefined
  }
}

function mediumDetailSelection(value: unknown): { article: URL; feed: URL; id: string } | undefined {
  const article = webUrl(value)
  if (article?.protocol !== 'https:' || article.port) return undefined
  const slug = /^\/(?:([a-z0-9@_-]{1,64})\/)?[a-z0-9][a-z0-9_-]*-([a-f0-9]{12})\/?$/.exec(article.pathname)
  const id = slug?.[2]
  if (!slug || !id) return undefined
  let feed: URL
  if (article.origin === MEDIUM && slug[1]) feed = new URL(`/feed/${slug[1]}`, MEDIUM)
  else if (/^[a-z0-9][a-z0-9-]{0,62}\.medium\.com$/.test(article.hostname) && !slug[1]) feed = new URL('/feed', article.origin)
  else return undefined
  return { article, feed, id }
}

function mediumTagArchive(tag: string): URL {
  return new URL(`/tag/${tag}/archive`, MEDIUM_TAG_ARCHIVE)
}

function mediumMostRead(body: string, endpoint: URL): readonly ParsedFeedItem[] {
  const tag = /^\/tag\/([a-z0-9-]+)\/archive$/.exec(endpoint.pathname)?.[1]
  if (!tag) throw new Error('Invalid Medium tag archive')
  const page = parse(body)
  const permalink = canonical(page)
  if (permalink?.origin !== MEDIUM_TAG_ARCHIVE || permalink.pathname !== `/tag/${tag}`) {
    throw new Error('Medium returned a different tag archive')
  }
  const script = [...elements(page, 'script')].map(nodeText).find(value => value.startsWith('window.__APOLLO_STATE__ = '))
  const encoded = /^window\.__APOLLO_STATE__ = (\{[\s\S]*\});?\s*$/.exec(script ?? '')?.[1]
  if (!encoded) throw new Error('Medium tag archive has no reader data')
  const state = record(JSON.parse(encoded))
  const ref = `Tag:${tag}`
  const selected = record(record(state?.ROOT_QUERY)?.[`tagFromSlug({"tagSlug":"${tag}"})`])
  const data = record(state?.[ref])
  const ranking = record(data?.[MEDIUM_MOST_READ])
  if (selected?.__ref !== ref || data?.normalizedTagSlug !== tag || ranking?.__typename !== 'TagPostConnection') {
    throw new Error('Medium tag archive has no Most Read ranking')
  }
  return unique(rows(ranking.edges, 'Medium Most Read posts').map((value) => {
    const edge = record(value)
    const node = text(record(edge?.node)?.__ref)
    const post = node ? record(state?.[node]) : undefined
    const id = text(post?.id)
    const title = text(post?.title)
    const url = webUrl(post?.mediumUrl)
    const linkId = /-([a-f0-9]{12})\/?$/.exec(url?.pathname ?? '')?.[1]
    if (!id || node !== `Post:${id}` || linkId !== id || !title || url?.protocol !== 'https:' || url.port || url.search || url.hash
      || post?.isPublished !== true || (post.visibility !== 'PUBLIC' && post.visibility !== 'LOCKED')
      || !rows(post.tags, 'Medium ranked post tags').some(value => record(value)?.__ref === ref)) {
      throw new Error('Invalid Medium Most Read post')
    }
    const date = post.firstPublishedAt
    const publishedAt = typeof date === 'number' && Number.isSafeInteger(date) && date > 0 && date <= 8_640_000_000_000_000
      ? new Date(date).toISOString() : undefined
    return { id, title, url: url.href, ...(publishedAt && { publishedAt }) }
  }))
}

function wordpressDiscover(tags: readonly string[]): URL {
  const url = new URL(WORDPRESS_DISCOVER, WORDPRESS_COM_API)
  url.search = new URLSearchParams({
    orderBy: 'popular', number: String(PAGE_SIZE), age_based_decay: '0.5',
    tag_recs_per_card: '5', site_recs_per_card: '5',
  }).toString()
  tags.forEach((tag, index) => { url.searchParams.set(`tags[${index}]`, tag) })
  return url
}

function wordpressPopularCards(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (!payload || payload.error !== undefined || payload.code !== undefined) throw new Error('Invalid WordPress.com Discover response')
  return unique(rows(payload.cards, 'WordPress.com Discover cards').flatMap((value) => {
    const card = record(value)
    if (typeof card?.type !== 'string') throw new Error('Invalid WordPress.com Discover card')
    if (card.type !== 'post') return []
    const post = record(card.data)
    if (!post) throw new Error('Invalid WordPress.com Discover post')
    if (post.site_is_private !== false || post.status !== 'publish' || post.has_password === true || post.password) return []
    const site = numericId(post.site_ID)
    const id = numericId(post.ID)
    const title = text(post.title)
    const url = webUrl(post.URL)
    if (!site || !id || !title || !url || url.port || url.pathname === '/') throw new Error('Invalid WordPress.com Discover post')
    const publishedAt = iso(post.date)
    const summary = text(post.excerpt)
    return [{
      id: `${site}:${id}`, title: nodeText(parse(title)), url: url.href,
      ...(publishedAt && { publishedAt }), ...(summary && { summary: nodeText(parse(summary)) }),
    }]
  }))
}

function wordpressReaderIdentity(item: FeedSearchHit['item']): { site: string; id: string; url: URL } | undefined {
  const match = /^([1-9][0-9]{0,15}):([1-9][0-9]{0,15})$/.exec(item.id)
  const url = webUrl(item.url)
  return match?.[1] && match[2] && url && !url.port && !url.hash ? { site: match[1], id: match[2], url } : undefined
}

function buttondownArchive(site: URL): URL | undefined {
  const publication = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/archive)?\/?$/.exec(site.pathname)?.[1]
  return site.origin === BUTTONDOWN && publication && publication.length <= 64
    ? new URL(`/${publication}/archive/`, BUTTONDOWN) : undefined
}

function buttondownArticle(value: unknown): URL | undefined {
  const article = webUrl(value)
  if (!article || article.origin !== BUTTONDOWN
    || !/^\/[a-z0-9]+(?:-[a-z0-9]+)*\/archive\/[a-zA-Z0-9_-]+\/?$/.test(article.pathname)) return undefined
  return new URL(`${article.pathname.replace(/\/$/, '')}/`, BUTTONDOWN)
}

function buttondownSearch(body: string, endpoint: URL): readonly ParsedFeedItem[] {
  const page = parse(body)
  const archive = [...elements(page, 'div')].find(node => attr(node, 'id') === 'archive-search-modal-container')
  const list = [...elements(page, 'div')].find(node => hasClass(node, 'email-list'))
  if (!archive || attr(archive, 'data-archive-url') !== endpoint.pathname || attr(archive, 'data-search-param') !== 'q' || !list) {
    throw new Error('Invalid Buttondown archive search')
  }
  const hits = [...elements(list, 'a')].filter(node => hasClass(node, 'email-link'))
  if (!hits.length && ![...elements(list, 'div')].some(node => hasClass(node, 'empty-state-message')
    && nodeText(node) === `No results found for "${endpoint.searchParams.get('q')}"`)) {
    throw new Error('Invalid empty Buttondown search results')
  }
  return unique(hits.map((node) => {
    const link = attr(node, 'href')
    const url = link && webUrl(new URL(link, endpoint).href)
    const titleNode = [...elements(node, 'div')].find(child => hasClass(child, 'email-title'))
    const title = titleNode && nodeText(titleNode)
    const summaryNode = [...elements(node, 'div')].find(child => hasClass(child, 'email-description'))
    const summary = summaryNode && nodeText(summaryNode)
    if (!url || url.protocol !== 'https:' || !title) throw new Error('Invalid Buttondown email search hit')
    return { id: url.href, title, url: url.href, ...(summary && { summary }) }
  }))
}

function buttondownDetail(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  const expected = buttondownArticle(item.url)
  const page = parse(body)
  if (!expected || canonical(page)?.href !== expected.href) return undefined
  const published = [...elements(page, 'script')].some((script) => {
    if (attr(script, 'type') !== 'application/ld+json') return false
    const schema = record(JSON.parse(nodeText(script)))
    return schema?.['@type'] === 'NewsArticle' && schema.url === expected.href && schema.isAccessibleForFree === true
  })
  if (!published) return undefined
  const article = [...elements(page, 'article')].find(node => hasClass(node, 'email-body'))
  const section = article && [...elements(article, 'div')].find(node => hasClass(node, 'email-body-content'))
  const html = section && serialize(section).trim()
  return html ? { text: html, format: 'html' } : undefined
}

function fantiaPost(value: unknown): URL | undefined {
  const url = webUrl(value)
  const id = url?.origin === FANTIA ? /^\/posts\/([1-9][0-9]{0,15})\/?$/.exec(url.pathname)?.[1] : undefined
  return id ? new URL(`/posts/${id}`, FANTIA) : undefined
}

function fantiaPostSummary(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  const expected = fantiaPost(item.url)
  const page = parse(body)
  if (!expected || canonical(page)?.href !== expected.href) return undefined
  for (const script of elements(page, 'script')) {
    if (attr(script, 'type') !== 'application/ld+json' || !nodeText(script)) continue
    const metadata = record(JSON.parse(nodeText(script)))
    if (metadata?.['@type'] !== 'Article' || metadata.mainEntityOfPage !== expected.href) continue
    const description = text(metadata.description)
    return description ? { text: description, format: 'text' } : undefined
  }
}

/** The provider's public ranked article, post, and project views. */
export const wave4D09Routes: readonly FeedRoute[] = [
  { sourceName: 'Medium', flow: 'F4', url: mediumTagArchive('technology').href, userAgent: DEFAULT_USER_AGENT,
    parse: body => mediumMostRead(body, mediumTagArchive('technology')) },
  { sourceName: 'WordPress.com', flow: 'F4', url: wordpressDiscover(['dailyprompt', 'wordpress']).href,
    userAgent: DEFAULT_USER_AGENT, parse: wordpressPopularCards },
  { sourceName: 'Hashnode', flow: 'F4', url: `${HASHNODE}/feed`, userAgent: DEFAULT_USER_AGENT,
    parse: body => hashnodeItems(body, `${HASHNODE}/feed`) },
  { sourceName: 'Hackaday', flow: 'F4', url: `${HACKADAY}/`, userAgent: DEFAULT_USER_AGENT, parse: hackadayTrending },
  { sourceName: 'Tumblr博客', flow: 'F4', url: TUMBLR_TRENDING, userAgent: DEFAULT_USER_AGENT, parse: tumblrTrending },
  { sourceName: 'Gumroad', flow: 'F4', url: `${GUMROAD}${GUMROAD_BEST_SELLERS}`, userAgent: DEFAULT_USER_AGENT,
    parse: body => gumroadSearch(body, GUMROAD_BEST_SELLERS) },
  { sourceName: 'Dribbble', flow: 'F4', url: `${DRIBBBLE}/shots`, userAgent: DEFAULT_USER_AGENT,
    parse: body => dribbbleShots(body, '/shots') },
  { sourceName: 'Substack', flow: 'F3', url: substackCategoryUrl('4').href, userAgent: DEFAULT_USER_AGENT,
    parse: body => substackCategory(body, '4') },
]

function stackUrl(path: string): URL {
  const url = new URL(`/2.3/${path}`, STACK_API)
  url.searchParams.set('site', 'stackoverflow')
  url.searchParams.set('filter', 'withbody')
  return url
}

function stackRows(body: string): readonly unknown[] {
  const payload = record(JSON.parse(body))
  if (!payload || payload.error_id !== undefined) throw new Error('Invalid Stack Exchange response')
  return rows(payload.items, 'Stack Exchange items')
}

function stackBody(value: unknown): FeedItemBody | undefined {
  const body = text(value)
  return body ? { text: body, format: 'html' } : undefined
}

function stackQuestion(value: unknown): ParsedFeedItem {
  const item = record(value)
  const id = numericId(item?.question_id)
  const title = text(item?.title)
  const created = item?.creation_date
  if (!id || !title || typeof created !== 'number' || !Number.isSafeInteger(created) || created < 1 || created > 8_640_000_000_000) {
    throw new Error('Invalid Stack Overflow question')
  }
  const content = stackBody(item?.body)
  return {
    id, title, url: `${STACK_OVERFLOW}/questions/${id}`, publishedAt: new Date(created * 1000).toISOString(),
    ...(content && { content }),
  }
}

function stackIdentity(item: FeedSearchHit['item']): { kind: 'questions' | 'answers'; id: string } | undefined {
  const url = webUrl(item.url)
  if (url?.origin !== STACK_OVERFLOW) return undefined
  const path = /^\/(questions|q|a)\/([1-9][0-9]{0,15})(?:\/|$)/.exec(url.pathname)
  const id = path?.[2]
  if (!id) return undefined
  const subpathAnswer = /^\/questions\/\d+\/[^/]+\/([1-9][0-9]{0,15})\/?$/.exec(url.pathname)?.[1]
  const anchor = url.hash.slice(1)
  const answer = path[1] === 'a' ? id : subpathAnswer ?? (anchor !== id && ID.test(anchor) ? anchor : undefined)
  return answer ? { kind: 'answers', id: answer } : { kind: 'questions', id }
}

function hackadayPosts(): URL {
  const url = new URL('/wp-json/wp/v2/posts', HACKADAY)
  url.searchParams.set('_fields', 'id,title,link,date_gmt,content')
  return url
}

function hackadayArticle(value: unknown): { slug: string; href: string } | undefined {
  const url = webUrl(value)
  if (url?.origin !== HACKADAY) return undefined
  const slug = /^\/\d{4}\/\d{2}\/\d{2}\/([a-z0-9][a-z0-9-]{0,199})\/$/.exec(url.pathname)?.[1]
  return slug ? { slug, href: `${url.origin}${url.pathname}` } : undefined
}

function patreonCreator(url: URL): string | undefined {
  if (url.origin !== PATREON || url.search || url.hash) return undefined
  return /^\/(?:c(?:w)?\/)?([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:\/posts)?\/?$/.exec(url.pathname)?.[1]?.toLowerCase()
}

function patreonPost(value: unknown): { url: URL; id: string } | undefined {
  const url = webUrl(value)
  if (url?.origin !== PATREON) return undefined
  const id = /^\/(?:[A-Za-z0-9_-]+\/){0,2}posts\/(?:[^/]+-)?([1-9][0-9]{0,15})\/?$/.exec(url.pathname)?.[1]
  if (!id) return undefined
  url.search = ''
  url.hash = ''
  return { url, id }
}

function patreonDocument(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const root = record(JSON.parse(value))
  if (root?.type !== 'doc') return undefined
  function body(node: unknown, depth = 0): string {
    const value = record(node)
    if (!value || depth > 64) return ''
    if (value.type === 'text') return typeof value.text === 'string' ? value.text : ''
    if (value.type === 'hardBreak') return '\n'
    if (!Array.isArray(value.content)) return ''
    const content = value.content.map(child => body(child, depth + 1)).join('')
    return value.type === 'paragraph' || value.type === 'heading' || value.type === 'codeBlock' ? content + '\n\n' : content
  }
  return body(root).replace(/\n{3,}/g, '\n\n').trim() || undefined
}

const patreonCreatorSearch: InstanceFeedSearchRoute = {
  sourceName: 'Patreon', flow: 'F5', instance: true, maxRequests: 2, accept: PATREON_ACCEPT,
  resolve(_query, site) {
    const vanity = patreonCreator(site)
    if (!vanity) return undefined
    const url = new URL('/api/campaigns', PATREON)
    url.searchParams.set('filter[vanity]', vanity)
    url.searchParams.set('fields[campaign]', 'url')
    url.searchParams.set('json-api-version', '1.0')
    return url
  },
  async read(endpoint, get, query) {
    const vanity = endpoint.searchParams.get('filter[vanity]')
    const campaignResponse = record(JSON.parse(await get(endpoint)))
    const campaign = record(rows(campaignResponse?.data, 'Patreon campaigns')[0])
    const campaignUrl = webUrl(record(campaign?.attributes)?.url)
    const campaignId = text(campaign?.id)
    if (!campaignId || !ID.test(campaignId) || campaign?.type !== 'campaign' || !campaignUrl || patreonCreator(campaignUrl) !== vanity) {
      throw new Error('Invalid Patreon creator campaign')
    }
    const posts = new URL('/api/posts', PATREON)
    posts.search = new URLSearchParams({
      'filter[campaign_id]': campaignId, 'filter[search_query]': query, 'filter[is_published]': 'true',
      'filter[is_suspended]': 'false', 'filter[include_drops]': 'false', sort: '-published_at', include: 'campaign',
      'fields[campaign]': 'url', 'fields[post]': PATREON_POST_FIELDS, 'page[count]': String(PAGE_SIZE),
      'json-api-version': '1.0', 'json-api-use-default-includes': 'false',
    }).toString()
    const response = record(JSON.parse(await get(posts)))
    return unique(rows(response?.data, 'Patreon search posts').map((value) => {
      const post = record(value)
      const attrs = record(post?.attributes)
      const owner = record(record(record(post?.relationships)?.campaign)?.data)
      const link = patreonPost(attrs?.url)
      const title = text(attrs?.title)
      if (!link || post?.type !== 'post' || post.id !== link.id || owner?.type !== 'campaign' || owner.id !== campaignId || !title) {
        throw new Error('Invalid Patreon search post')
      }
      const summary = text(attrs?.content_teaser_text) ?? text(attrs?.teaser_text)
      const publishedAt = iso(attrs?.published_at)
      return { id: link.id, title, url: link.url.href, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
    }))
  },
}

function beehiivPost(value: unknown): URL | undefined {
  const url = webUrl(value)
  if (url?.protocol !== 'https:' || url.port || !BEEHIIV_PUBLICATION.test(url.hostname)
    || !/^\/p\/[A-Za-z0-9][A-Za-z0-9-]{0,199}\/?$/.test(url.pathname)) return undefined
  url.search = ''
  url.hash = ''
  return url
}

function bearPost(value: unknown): URL | undefined {
  const url = webUrl(value)
  if (url?.protocol !== 'https:' || url.port || !/^[a-z0-9][a-z0-9-]{0,62}\.bearblog\.dev$/.test(url.hostname)
    || url.pathname === '/' || url.search || url.hash) return undefined
  return url
}

function indieProfile(url: URL): string | undefined {
  if (url.origin !== INDIE || url.search || url.hash || url.username || url.password) return undefined
  return /^\/([A-Za-z0-9_][A-Za-z0-9_-]{0,63})\/?$/.exec(url.pathname)?.[1]?.toLowerCase()
}

function indiePost(value: unknown): URL | undefined {
  const url = webUrl(value)
  if (url?.origin !== INDIE || !/^\/post\/[A-Za-z0-9_-]{8,220}\/?$/.test(url.pathname)) return undefined
  return new URL(url.pathname.replace(/\/$/, ''), INDIE)
}

function indieArticle(body: string, expected: URL): { author?: string; item: ParsedFeedItem } | undefined {
  const page = parse(body)
  if (indiePost(canonical(page)?.href)?.href !== expected.href) return undefined
  const article = [...elements(page, 'div')].find(node => hasClass(node, 'post-page') && hasClass(node, 'post-page--post'))
  const id = article && attr(article, 'postid')
  const content = article && [...elements(article, 'div')].find(node =>
    hasClass(node, 'post-page__body') || hasClass(node, 'firestore-post__content'))
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id) || !content || !nodeText(content)) return undefined
  for (const script of elements(page, 'script')) {
    if (attr(script, 'type') !== 'application/ld+json') continue
    const metadata = record(JSON.parse(nodeText(script)))
    if ((metadata?.['@type'] !== 'BlogPosting' && metadata?.['@type'] !== 'Article')
      || indiePost(record(metadata.mainEntityOfPage)?.['@id'])?.href !== expected.href) continue
    const title = text(metadata.headline)
    if (!title) return undefined
    const author = Array.isArray(metadata.author) ? metadata.author.map(record).find(value => value?.['@type'] === 'Person') : undefined
    const profileUrl = Array.isArray(author?.sameAs) ? author.sameAs.map(webUrl).find(value => value?.origin === INDIE) : undefined
    const authorId = profileUrl && indieProfile(profileUrl)
    const publishedAt = iso(metadata.datePublished)
    return {
      ...(authorId && { author: authorId }),
      item: { id, title, url: expected.href, ...(publishedAt && { publishedAt }), content: { text: serialize(content), format: 'html' } },
    }
  }
}

const beehiivArchiveSearch: InstanceFeedSearchRoute = {
  sourceName: 'Beehiiv', flow: 'F5', instance: true,
  resolve(query, site) {
    if (!BEEHIIV_PUBLICATION.test(site.hostname) || site.search || !/^\/(?:archive\/?)?$/.test(site.pathname)) return undefined
    const url = new URL('/archive', site)
    url.searchParams.set('q', query)
    return url
  },
  async read(url, get, query) {
    const page = parse(await get(url))
    const link = canonical(page)
    const main = [...elements(page, 'main')][0]
    const input = main && [...elements(main, 'input')].find(node => attr(node, 'name') === 'q')
    if (!main || !input || attr(input, 'value') !== query || link?.origin !== url.origin || link.pathname !== '/archive') {
      throw new Error('Invalid Beehiiv archive search')
    }
    const items: ParsedFeedItem[] = []
    for (const card of elements(main, 'a')) {
      if (attr(card, 'data-discover') !== 'true') continue
      const heading = [...elements(card, 'h2'), ...elements(card, 'h3')][0]
      const target = URL.parse(attr(card, 'href') ?? '', url)
      const post = beehiivPost(target?.href)
      const title = heading && nodeText(heading)
      if (!post || post.origin !== url.origin || !title) continue
      const paragraph = [...elements(card, 'p')][0]
      const summary = paragraph && nodeText(paragraph)
      items.push({ id: post.href, title, url: post.href, ...(summary && { summary }) })
    }
    if (!items.length && ![...elements(main, 'p')].some(node => nodeText(node) === 'No posts found')) {
      throw new Error('Missing Beehiiv archive search results')
    }
    return unique(items)
  },
}

/** Platform-native search for public posts, articles, and products. */
const fixedSearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: 'Stack Overflow',
  flow: 'F3',
  resolve(query) {
    const url = stackUrl('search/advanced')
    url.searchParams.set('q', query)
    url.searchParams.set('sort', 'relevance')
    url.searchParams.set('pagesize', String(PAGE_SIZE))
    return url
  },
  parse(body) { return stackRows(body).map(stackQuestion) },
}, {
  sourceName: 'Hackaday',
  flow: 'F3',
  resolve(query) {
    const url = hackadayPosts()
    url.searchParams.set('search', query)
    url.searchParams.set('orderby', 'relevance')
    url.searchParams.set('per_page', String(PAGE_SIZE))
    return url
  },
  parse(body) {
    return rows(JSON.parse(body), 'Hackaday posts').map((value) => {
      const item = wordpressItem(value, HACKADAY, false)
      if (!hackadayArticle(item.url)) throw new Error('Invalid Hackaday article')
      return item
    })
  },
}, {
  sourceName: 'LessWrong', flow: 'F3',
  resolve: () => new URL('/api/search', LESSWRONG),
  postJson: query => JSON.stringify([{ indexName: 'posts', params: { query, hitsPerPage: PAGE_SIZE } }]),
  parse: lesswrongSearch,
}, {
  sourceName: 'Blind', flow: 'F3', userAgent: DEFAULT_USER_AGENT,
  resolve: query => new URL(`/search/${encodeURIComponent(query)}`, BLIND),
  parse: blindSearch,
}, {
  sourceName: '9GAG', flow: 'F3', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
  resolve(query) {
    const url = new URL('/v1/search-posts', NINEGAG)
    url.search = new URLSearchParams({ query, c: '0' }).toString()
    return url
  },
  parse: nineGagSearch,
}, {
  sourceName: 'Tumblr博客', flow: 'F3', userAgent: DEFAULT_USER_AGENT,
  resolve: query => new URL(`/search/${encodeURIComponent(query)}`, TUMBLR),
  parse: tumblrSearch,
}, {
  sourceName: 'Hashnode', flow: 'F3', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/api/search/unified', HASHNODE)
    url.searchParams.set('q', query)
    url.searchParams.set('type', 'posts')
    return url
  },
  parse: hashnodeSearch,
}, {
  sourceName: 'Substack', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/api/v1/post/search', SUBSTACK)
    url.search = new URLSearchParams({ query, page: '0', includePlatformResults: 'true', filter: 'all' }).toString()
    return url
  },
  parse(body) { return substackSearch(body, 'results') },
}, {
  sourceName: 'Gumroad', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/discover', GUMROAD)
    url.searchParams.set('query', query)
    return url
  },
  parse: body => gumroadSearch(body),
}]

/** Public item bodies verified against their retained permalink. */
const fixedDetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: 'Stack Overflow',
  resolve(item) {
    const identity = stackIdentity(item)
    return identity ? stackUrl(`${identity.kind}/${identity.id}`) : undefined
  },
  parse(body, item) {
    const identity = stackIdentity(item)
    if (!identity) return undefined
    const values = stackRows(body)
    if (values.length !== 1) return undefined
    const value = record(values[0])
    const id = identity.kind === 'questions' ? value?.question_id : value?.answer_id
    return numericId(id) === identity.id ? stackBody(value?.body) : undefined
  },
}, {
  sourceName: 'Instructables', userAgent: DEFAULT_USER_AGENT,
  resolve: instructablesProject,
  parse: instructablesProjectSteps,
}, {
  sourceName: 'Fantia', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve: item => fantiaPost(item.url),
  parse: fantiaPostSummary,
}, {
  sourceName: '9GAG', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve: nineGagItemUrl,
  parse: nineGagPostSummary,
}, {
  sourceName: 'Medium', userAgent: DEFAULT_USER_AGENT, accept: 'application/rss+xml,text/xml',
  resolve: item => mediumDetailSelection(item.url)?.feed,
  parse(body, item) {
    const selected = mediumDetailSelection(item.url)
    if (!selected) return undefined
    const id = `${MEDIUM}/p/${selected.id}`
    const article = parseFeed(body, selected.feed.href).find((value) => {
      const link = webUrl(value.url)
      return value.id === id && link?.origin === selected.article.origin
        && link.pathname.replace(/\/$/, '') === selected.article.pathname.replace(/\/$/, '')
    })
    return article?.content
  },
}, {
  sourceName: 'Indie Hackers', userAgent: DEFAULT_USER_AGENT,
  resolve: item => indiePost(item.url),
  parse(body, item) {
    const expected = indiePost(item.url)
    return expected ? indieArticle(body, expected)?.item.content : undefined
  },
}, {
  sourceName: 'Bear Blog', userAgent: DEFAULT_USER_AGENT,
  resolve: item => bearPost(item.url),
  parse(body, item) {
    const expected = bearPost(item.url)
    const page = parse(body)
    const bodyNode = [...elements(page, 'body')].find(node => hasClass(node, 'post'))
    const type = [...elements(page, 'meta')].find(node => attr(node, 'property') === 'og:type')
    const url = [...elements(page, 'meta')].find(node => attr(node, 'property') === 'og:url')
    const sourceFeed = [...elements(page, 'link')].some(node => attr(node, 'rel') === 'alternate'
      && attr(node, 'type') === 'application/atom+xml' && attr(node, 'href') === '/feed/')
    const main = bodyNode && [...elements(bodyNode, 'main')][0]
    if (!main || !expected || !type || attr(type, 'content') !== 'article' || !url
      || attr(url, 'content') !== expected.href || !sourceFeed) return undefined
    const blocks = main.childNodes.filter((node): node is Element => defaultTreeAdapter.isElementNode(node))
    const heading = blocks[0]?.tagName === 'h1' ? blocks[0] : undefined
    const date = blocks[1]?.tagName === 'p' && [...elements(blocks[1], 'time')].length ? blocks[1] : undefined
    for (const block of blocks) {
      if (block === heading || block === date || block.tagName === 'form' || block.tagName === 'script' || hasClass(block, 'tags')) {
        defaultTreeAdapter.detachNode(block)
      }
    }
    return nodeText(main) ? { text: serialize(main).trim(), format: 'html' } : undefined
  },
}, {
  sourceName: 'Beehiiv', userAgent: DEFAULT_USER_AGENT,
  resolve: item => beehiivPost(item.url),
  parse(body, item) {
    const expected = beehiivPost(item.url)
    const page = parse(body)
    if (!expected || canonical(page)?.href !== expected.href) return undefined
    const openArticle = [...elements(page, 'script')].some((script) => {
      if (attr(script, 'type') !== 'application/ld+json') return false
      const document = record(JSON.parse(nodeText(script)))
      return document?.['@type'] === 'Article' && document.url === expected.href && document.isAccessibleForFree === true
    })
    if (!openArticle) return undefined
    const content = [...elements(page, 'div')].find(node => attr(node, 'id') === 'content-blocks')
    return content && nodeText(content) ? { text: serialize(content), format: 'html' } : undefined
  },
}, {
  sourceName: 'Patreon', accept: PATREON_ACCEPT,
  resolve(item) {
    const post = patreonPost(item.url)
    if (!post) return undefined
    const url = new URL(`/api/posts/${post.id}`, PATREON)
    url.search = new URLSearchParams({
      'fields[post]': `${PATREON_POST_FIELDS},content,content_json_string`,
      'json-api-version': '1.0', 'json-api-use-default-includes': 'false',
    }).toString()
    return url
  },
  parse(body, item) {
    const expected = patreonPost(item.url)
    const post = record(record(JSON.parse(body))?.data)
    const attrs = record(post?.attributes)
    if (!expected || post?.type !== 'post' || post.id !== expected.id || attrs?.current_user_can_view !== true
      || patreonPost(attrs.url)?.id !== expected.id) return undefined
    const content = patreonDocument(attrs.content_json_string)
    if (content) return { text: content, format: 'text' }
    const html = text(attrs.content)
    return html ? { text: html, format: 'html' } : undefined
  },
}, {
  sourceName: 'Buttondown', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve: item => buttondownArticle(item.url),
  parse: buttondownDetail,
}, {
  sourceName: 'Tumblr博客', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve(item) {
    const post = tumblrPostIdentity(item.url)
    return post ? new URL(`/${post.blog}/${post.id}${post.slug ? `/${post.slug}` : ''}`, TUMBLR) : undefined
  },
  parse: tumblrPostText,
}, {
  sourceName: 'WordPress.com',
  resolve(item) {
    const reader = wordpressReaderIdentity(item)
    if (reader) {
      const url = new URL(`/rest/v1.1/read/sites/${reader.site}/posts/${reader.id}`, WORDPRESS_COM_API)
      url.searchParams.set('fields', 'ID,site_ID,URL,status,type,site_is_private,has_password,content')
      return url
    }
    const post = wordpressComPost(item.url)
    if (!post) return undefined
    const url = new URL(`/rest/v1.1/sites/${post.url.hostname}/posts/slug:${post.slug}`, WORDPRESS_COM_API)
    url.searchParams.set('fields', 'URL,slug,status,type,has_password,content')
    return url
  },
  parse(body, item) {
    const expected = wordpressComPost(item.url)
    const value = record(JSON.parse(body))
    const html = text(value?.content)
    const reader = wordpressReaderIdentity(item)
    if (reader) {
      const url = webUrl(value?.URL)
      return html && numericId(value?.site_ID) === reader.site && numericId(value?.ID) === reader.id
        && value?.site_is_private === false && value.status === 'publish' && value.type === 'post' && value.has_password === false
        && url?.host === reader.url.host && url.pathname === reader.url.pathname && url.search === reader.url.search && !url.hash
        ? { text: html, format: 'html' } : undefined
    }
    return expected && html && value?.URL === expected.url.href && value.slug === expected.slug
      && value.status === 'publish' && value.type === 'post' && value.has_password === false
      ? { text: html, format: 'html' } : undefined
  },
}, {
  sourceName: 'Hashnode', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const article = item.url && selectedSite(item.url)
    if (!article || article.search || !/^[a-z0-9-]+\.hashnode\.(?:dev|com)$/.test(article.hostname)
      || !/^\/[a-z0-9][a-z0-9-]{0,199}\/?$/.test(article.pathname)) return undefined
    return article
  },
  parse: hashnodeDetail,
}, {
  sourceName: 'Substack', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const article = webUrl(item.url)
    if (!article || article.protocol !== 'https:' || article.port || !/^[a-z0-9-]+\.substack\.com$/.test(article.hostname)) return undefined
    const slug = substackSlug(article)
    return slug ? new URL(`/api/v1/posts/${slug}`, article.origin) : undefined
  },
  parse: substackDetail,
}, {
  sourceName: 'Hackaday',
  resolve(item) {
    const article = hackadayArticle(item.url)
    if (!article) return undefined
    const url = hackadayPosts()
    url.searchParams.set('slug', article.slug)
    return url
  },
  parse(body, item) {
    const article = hackadayArticle(item.url)
    if (!article) return undefined
    for (const value of rows(JSON.parse(body), 'Hackaday posts')) {
      if (hackadayArticle(record(value)?.link)?.href !== article.href) continue
      return wordpressItem(value, HACKADAY, false).content
    }
    return undefined
  },
}, {
  sourceName: 'LessWrong',
  resolve: item => lesswrongId(item) ? new URL('/graphql', LESSWRONG) : undefined,
  postJson(item) {
    return JSON.stringify({
      query: 'query Post($id: String!) { post(input: {selector: {documentId: $id}}) { result { _id contents { html } } } }',
      variables: { id: lesswrongId(item) },
    })
  },
  parse(body, item) {
    const result = record(JSON.parse(body))
    if (Array.isArray(result?.errors) && result.errors.length) return undefined
    const post = record(record(record(result?.data)?.post)?.result)
    const html = text(record(post?.contents)?.html)
    return html && post?._id === lesswrongId(item) ? { text: html, format: 'html' } : undefined
  },
}, {
  sourceName: 'Blind',
  resolve: item => blindPost(item.url),
  parse(body, item) {
    const expected = blindPost(item.url)
    if (!expected) return undefined
    const page = parse(body)
    if (canonical(page)?.href !== expected.href) return undefined
    for (const script of elements(page, 'script')) {
      if (attr(script, 'type') !== 'application/ld+json') continue
      const document = record(JSON.parse(nodeText(script)))
      if (document?.['@type'] !== 'DiscussionForumPosting' || blindPost(document.url)?.href !== expected.href) continue
      const body = text(document.text)
      if (body) return { text: body, format: 'text' }
    }
    return undefined
  },
}, {
  sourceName: 'Gumroad',
  resolve: item => gumroadCreatorPost(item.url) ?? gumroadProduct(item.url),
  parse(body, item) {
    const post = gumroadCreatorPost(item.url)
    if (post) {
      const props = gumroadPage(body, 'Posts/Show')
      const id = text(props.external_id)
      const html = text(props.message)
      return id && item.id === `post:${id}` && props.slug === post.pathname.slice('/p/'.length)
        && record(props.creator_profile)?.subdomain === post.hostname && props.logged_in_user === null && props.purchase_id === null
        && iso(props.published_at) && html ? { text: html, format: 'html' } : undefined
    }
    const product = record(gumroadPage(body, 'Products/Show').product)
    const expected = gumroadProduct(item.url)
    const actual = gumroadProduct(product?.long_url)
    const html = text(product?.description_html)
    return expected && actual?.href === expected.href && product?.is_published === true && html
      ? { text: html, format: 'html' }
      : undefined
  },
}]

function instancePath(site: URL, relativePath: string): URL {
  return new URL(`${site.pathname.replace(/\/+$/, '')}/${relativePath}`, site.origin)
}

function wordpressRest(site: URL, path: string): URL {
  const url = instancePath(site, '')
  url.searchParams.set('rest_route', `/wp/v2/${path}`)
  return url
}

function wordpressDetailUrl(item: FeedSearchHit['item'], site: URL): URL | undefined {
  const link = webUrl(item.url)
  if (link?.origin !== site.origin || !link.pathname.startsWith(instancePath(site, '').pathname) || link.hash) return undefined
  const retained = instanceItemPath(site, item.id)
  const itemId = /^post\/([1-9][0-9]{0,15})$/.exec(retained ?? '')?.[1]
    ?? /^([1-9][0-9]{0,15})$/.exec(link.searchParams.get('p') ?? '')?.[1]
  if (itemId) return wordpressRest(site, `posts/${itemId}`)
  const slug = /\/([A-Za-z0-9_-]{1,200})\/?$/.exec(link.pathname)?.[1]
  if (!slug) return undefined
  const url = wordpressRest(site, 'posts')
  url.searchParams.set('slug', slug)
  return url
}

function wordpressSearch(sourceName: string, flow: FeedFlow): InstanceFeedSearchRoute {
  return {
    sourceName, flow, instance: true, accept: 'application/json',
    resolve(query, site) {
      const url = wordpressRest(site, 'posts')
      url.searchParams.set('search', query)
      url.searchParams.set('orderby', 'relevance')
      url.searchParams.set('per_page', String(PAGE_SIZE))
      url.searchParams.set('_fields', 'id,status,title,link,date_gmt')
      return url
    },
    async read(url, get) {
      const site = `${url.origin}${url.pathname.replace(/\/$/, '')}`
      return unique(rows(JSON.parse(await get(url)), 'WordPress search posts').flatMap((value) => {
        const post = record(value)
        if (post?.status !== 'publish' || !instanceItemPath(url, post.link)) return []
        const { content: _body, ...item } = wordpressItem(post, site, false)
        return [item]
      }))
    },
  }
}

function wordpressDetail(sourceName: string): InstanceFeedDetailRoute {
  return {
    sourceName, instance: true, accept: 'application/json',
    resolve: (item, _flow, site) => wordpressDetailUrl(item, site),
    parse(body, item) {
      const payload: unknown = JSON.parse(body)
      const expected = webUrl(item.url)
      const identity = webUrl(item.id)
      const id = identity?.origin === expected?.origin ? /\/post\/([1-9][0-9]{0,15})$/.exec(identity?.pathname ?? '')?.[1] : undefined
      const row = (Array.isArray(payload) ? payload : [payload]).map(record)
        .find(value => value?.status === 'publish' && webUrl(value.link)?.href === expected?.href && (!id || numericId(value.id) === id))
      const content = record(row?.content)
      const html = text(content?.rendered)
      return html && content?.protected === false ? { text: html, format: 'html' } : undefined
    },
  }
}

function instanceItemPath(site: URL, value: unknown): string | undefined {
  const url = webUrl(value)
  const base = instancePath(site, '').pathname
  return url?.origin === site.origin && url.pathname.startsWith(base) ? url.pathname.slice(base.length) : undefined
}

function discourseDetailUrl(item: FeedSearchHit['item'], site: URL): URL | undefined {
  const path = instanceItemPath(site, item.url) ?? ''
  const postId = /^p\/([1-9][0-9]*)\/?$/.exec(path)?.[1]
  if (postId) return instancePath(site, `posts/${postId}.json`)
  const topic = /^t\/(?:[^/]*[a-zA-Z][^/]*\/)?([1-9][0-9]*)(?:\/([1-9][0-9]*))?\/?$/.exec(path)
  if (!topic?.[1]) return undefined
  return instancePath(site, `t/${topic[1]}${topic[2] ? `/${topic[2]}` : ''}.json`)
}

function discourseSearch(body: string, url: URL): readonly ParsedFeedItem[] {
  const result = record(JSON.parse(body))
  const topicTitles = new Map<string, string>()
  for (const value of rows(result?.topics, 'Discourse search topics')) {
    const topic = record(value)
    const id = numericId(topic?.id)
    const title = text(topic?.title)
    if (id && title) topicTitles.set(id, title)
  }
  return unique(rows(result?.posts, 'Discourse search posts').map((value) => {
    const post = record(value)
    const id = numericId(post?.id)
    const topicId = numericId(post?.topic_id)
    const title = topicId && topicTitles.get(topicId)
    if (!id || !title) throw new Error('Invalid Discourse search post')
    const permalink = new URL(`p/${id}`, url).href
    const publishedAt = iso(post?.created_at)
    const summary = text(post?.blurb)
    return { id: permalink, title, url: permalink, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
  }))
}

function discourseInstallation(selection: URL): URL {
  const site = new URL(selection)
  const path = site.pathname.replace(/\/+$/, '')
  const category = path.lastIndexOf('/c/')
  if (category >= 0 && /^\/c\/(?:[a-z0-9_-]+\/)+[1-9][0-9]*(?:\.rss)?$/i.test(path.slice(category))) {
    site.pathname = path.slice(0, category) || '/'
  } else if (path.endsWith('/latest.rss')) {
    site.pathname = path.slice(0, -'/latest.rss'.length) || '/'
  }
  return site
}

function discourseInstanceSearch(sourceName: string): InstanceFeedSearchRoute {
  return {
    sourceName, flow: 'F3', instance: true,
    resolve(query, site) {
      const url = instancePath(discourseInstallation(site), 'search.json')
      url.searchParams.set('q', query)
      return url
    },
    async read(url, get) { return discourseSearch(await get(url), url) },
  }
}

function discourseInstanceDetail(sourceName: string): InstanceFeedDetailRoute {
  return {
    sourceName, instance: true,
    resolve: (item, _flow, site) => discourseDetailUrl(item, discourseInstallation(site)),
    async read(url, get) {
      const root = record(JSON.parse(await get(url)))
      const postId = /\/posts\/([1-9][0-9]*)\.json$/.exec(url.pathname)?.[1]
      if (postId) {
        const body = text(root?.cooked)
        return body && numericId(root?.id) === postId ? { text: body, format: 'html' } : undefined
      }
      const topic = /\/t\/([1-9][0-9]*)(?:\/([1-9][0-9]*))?\.json$/.exec(url.pathname)
      if (!topic?.[1] || numericId(root?.id) !== topic[1]) return undefined
      const postNumber = topic[2] ?? '1'
      const posts = record(root?.post_stream)?.posts
      const post = rows(posts, 'Discourse topic posts').map(record).find(post => numericId(post?.post_number) === postNumber)
      const body = text(post?.cooked)
      return body ? { text: body, format: 'html' } : undefined
    },
  }
}

function nodebbSearch(body: string, endpoint: URL): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const root = endpoint.pathname.slice(0, -'/api/search'.length)
  const site = new URL(`${root}/`, endpoint.origin)
  return unique(rows(payload?.posts, 'NodeBB search posts').flatMap((value) => {
    const post = record(value)
    const topic = record(post?.topic)
    if (post?.deleted === true || post?.deleted === 1 || topic?.deleted === true || topic?.deleted === 1) return []
    const id = numericId(post?.pid)
    const topicId = numericId(topic?.tid)
    const title = typeof topic?.title === 'string' ? nodeText(parse(topic.title)) : undefined
    if (!id && typeof post?.pid === 'string' && webUrl(post.pid)) return []
    if (!id || !title || !topicId || numericId(post?.tid) !== topicId) throw new Error('Invalid NodeBB search post')
    const url = instancePath(site, `post/${id}`).href
    const publishedAt = iso(post?.timestampISO)
    return [{ id: url, title, url, ...(publishedAt && { publishedAt }) }]
  }))
}

function nodebbDetailUrl(item: FeedSearchHit['item'], site: URL): URL | undefined {
  const path = instanceItemPath(site, item.url) ?? ''
  const post = /^post\/([1-9][0-9]*)\/?$/.exec(path)?.[1]
  if (post) return instancePath(site, `api/post/${post}`)
  const topic = /^topic\/([1-9][0-9]*)(?:\/[^/]+)?\/?$/.exec(path)?.[1]
  return topic ? instancePath(site, `api/topic/${topic}`) : undefined
}

async function nodebbDetail(endpoint: URL, get: (target: URL) => Promise<string>): Promise<FeedItemBody | undefined> {
  const request = /^(.*)\/api\/(post|topic)\/([1-9][0-9]*)$/.exec(endpoint.pathname)
  if (!request?.[3]) return undefined
  const base = request[1] ?? ''
  const kind = request[2]
  const id = request[3]
  let result: unknown = JSON.parse(await get(endpoint))
  let topicId = id
  if (kind === 'post') {
    const redirect = typeof result === 'string' ? URL.parse(result, endpoint.origin) : null
    const prefix = `${base}/topic/`
    if (!redirect || redirect.origin !== endpoint.origin || redirect.username || redirect.password || redirect.search || redirect.hash
      || !redirect.pathname.startsWith(prefix)) return undefined
    const match = /^([1-9][0-9]*)\/(?:[^/]+\/)?([1-9][0-9]*)\/?$/.exec(redirect.pathname.slice(prefix.length))
    if (!match?.[1]) return undefined
    topicId = match[1]
    result = JSON.parse(await get(new URL(`${base}/api${redirect.pathname.slice(base.length)}`, endpoint.origin)))
  }
  const topic = record(result)
  if (!topic || numericId(topic.tid) !== topicId || topic.deleted === true || topic.deleted === 1) return undefined
  const postId = kind === 'post' ? id : numericId(topic.mainPid)
  if (!postId) return undefined
  const post = rows(topic.posts, 'NodeBB topic posts').map(record).find(post => numericId(post?.pid) === postId && numericId(post?.tid) === topicId)
  const html = text(post?.content)
  return html && post?.deleted !== true && post?.deleted !== 1 ? { text: html, format: 'html' } : undefined
}

function flarumDiscussion(value: unknown, origin: URL, included: readonly unknown[]): ParsedFeedItem {
  const row = record(value)
  const id = text(row?.id)
  const attrs = record(row?.attributes)
  const title = text(attrs?.title)
  if (row?.type !== 'discussions' || !id || !ID.test(id) || !title) throw new Error('Invalid Flarum discussion')
  const initial = record(record(record(row.relationships)?.firstPost)?.data)
  const first = included.map(record).find(post => post?.type === 'posts' && post.id === initial?.id)
  const body = text(record(first?.attributes)?.contentHtml)
  const root = origin.pathname.slice(0, origin.pathname.lastIndexOf('/api/'))
  const url = new URL(`${root}/d/${id}`, origin).href
  const publishedAt = iso(attrs?.createdAt)
  return { id: url, title, url, ...(publishedAt && { publishedAt }), ...(body && { content: { text: body, format: 'html' } }) }
}

function substackSlug(url: URL): string | undefined {
  return /^\/p\/([a-z0-9][a-z0-9-]{0,199})\/?$/.exec(url.pathname)?.[1]
}

function substackCategoryUrl(id: string): URL {
  const url = new URL('/api/v1/reader/feed', SUBSTACK)
  url.searchParams.set('tab', id)
  url.searchParams.set('type', 'category')
  url.searchParams.set('limit', String(PAGE_SIZE))
  return url
}

function substackCategory(body: string, id: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (record(payload?.trackingParameters)?.tab_id !== id) throw new Error('Invalid Substack category')
  return unique(rows(payload?.items, 'Substack category items').flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    if (row?.type === 'post') {
      const item = substackArticleRow(row.post)
      return [item]
    }
    if (row?.type !== 'comment' || record(row.context)?.type !== 'note') return []
    const note = record(row.comment)
    if (note?.post_id != null) return []
    const noteId = numericId(note?.id)
    const handle = text(note?.handle)
    const body = text(note?.body)
    const title = body?.slice(0, 180) ?? text(note?.name)
    if (!noteId || row.entity_key !== `c-${noteId}` || !handle || !/^[A-Za-z0-9_-]{1,100}$/.test(handle) || !title) {
      throw new Error('Invalid Substack category note')
    }
    const publishedAt = iso(note?.date)
    const url = `${SUBSTACK}/@${handle}/note/c-${noteId}`
    return [{ id: `c-${noteId}`, title, url, ...(publishedAt && { publishedAt }),
      ...(body && { content: { text: body, format: 'text' } }) }]
  }))
}

function substackArticleRow(value: unknown): ParsedFeedItem & { url: string } {
  const post = record(value)
  const id = numericId(post?.id)
  const title = text(post?.title)
  const url = webUrl(post?.canonical_url)
  if (!id || !title || url?.protocol !== 'https:' || url.port || substackSlug(url) !== post?.slug || !numericId(post?.publication_id)) {
    throw new Error('Invalid Substack post')
  }
  const publishedAt = iso(post?.post_date)
  const summary = text(post?.description)
  return { id, title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
}

function substackSearch(body: string, key: 'posts' | 'results', site?: URL): readonly ParsedFeedItem[] {
  const result = record(JSON.parse(body))
  return unique(rows(result?.[key], 'Substack search posts').flatMap((value) => {
    const item = substackArticleRow(value)
    return !site || new URL(item.url).origin === site.origin ? [item] : []
  }))
}

function substackDetail(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  const post = record(JSON.parse(body))
  const article = webUrl(item.url)
  const returned = webUrl(post?.canonical_url)
  const html = text(post?.body_html)
  return html && article && returned?.origin === article.origin && returned.pathname === article.pathname
    && numericId(post?.id) === item.id && post?.is_published === true && post.audience === 'everyone'
    && post.free_unlock_required === false && post.is_geoblocked === false
    && (post.meter_type == null || post.meter_type === 'none') && (post.post_preview_limit == null || post.post_preview_limit === 0)
    ? { text: html, format: 'html' } : undefined
}

function kitPage(body: string, page: 'profile' | 'post'): Record<string, unknown> | undefined {
  const document = parse(body)
  for (const script of elements(document, 'script')) {
    const source = nodeText(script)
    const match = /^window\.__PAGE__\s*=\s*"creator-profile-v2\/(profile|post)";\s*window\.__PROPS__\s*=\s*([\s\S]+);$/.exec(source)
    if (!match?.[2] || match[1] !== page) continue
    const payload = record(JSON.parse(match[2]))
    if (payload && numericId(payload.creatorProfileId) && webUrl(payload.poweredByUrl)?.origin === 'https://kit.com') return payload
  }
}

function kitPostUrl(value: unknown): URL | undefined {
  const url = webUrl(value)
  return url?.protocol === 'https:' && !url.port && !url.search && !url.hash
    && /^\/posts\/[A-Za-z0-9][A-Za-z0-9_-]{0,199}\/?$/.test(url.pathname) ? url : undefined
}

function kitArchive(body: string, site: URL): readonly ParsedFeedItem[] {
  const payload = kitPage(body, 'profile')
  if (payload?.currentPageType !== 'posts' || webUrl(payload.canonicalUrl)?.origin !== site.origin) throw new Error('Invalid Kit publication archive')
  return unique(rows(payload.recentPosts, 'Kit public posts').map((value) => {
    const post = record(value)
    const id = numericId(post?.id)
    const title = text(post?.title)
    const url = kitPostUrl(post?.url)
    if (!id || !title || url?.origin !== site.origin || post?.status !== 'published') throw new Error('Invalid Kit archive post')
    const publishedAt = iso(post.publishedAt)
    const summary = text(post.introContent)
    return { id, title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
  }))
}

function bloggerArticle(url: URL): boolean {
  return /^[a-z0-9-]+\.blogspot\.com$/.test(url.hostname) && /^\/\d{4}\/\d{2}\/[^/]+\.html$/.test(url.pathname)
}

function bloggerHome(site: URL): boolean {
  return site.pathname === '/' && /^[a-z0-9-]+\.blogspot\.com$/.test(site.hostname)
}

function bloggerFeed(site: URL, query?: string): URL | undefined {
  if (!bloggerHome(site)) return undefined
  const url = new URL('/feeds/posts/default', site)
  if (query !== undefined) url.searchParams.set('q', query)
  url.searchParams.set('alt', 'json')
  url.searchParams.set('max-results', String(PAGE_SIZE))
  return url
}

function bloggerSearch(body: string, site: URL): readonly ParsedFeedItem[] {
  const feed = record(record(JSON.parse(body))?.feed)
  const blog = text(record(feed?.id)?.$t)
  if (!blog || !/^tag:blogger\.com,1999:blog-[1-9][0-9]*$/.test(blog) || record(feed?.generator)?.$t !== 'Blogger') {
    throw new Error('Invalid Blogger search feed')
  }
  if (feed?.entry === undefined && record(feed?.['openSearch$totalResults'])?.$t === '0') return []
  return unique(rows(feed?.entry, 'Blogger search entries').map((value) => {
    const entry = record(value)
    const id = text(record(entry?.id)?.$t)
    const rawTitle = text(record(entry?.title)?.$t)
    const title = record(entry?.title)?.type === 'html' && rawTitle ? nodeText(parse(rawTitle)) : rawTitle
    const alternate = rows(entry?.link, 'Blogger search links').map(record).find(link => link?.rel === 'alternate')
    const url = webUrl(alternate?.href)
    if (!id || !id.startsWith(`${blog}.post-`) || !title || !url || url.origin !== site.origin || !bloggerArticle(url)) {
      throw new Error('Invalid Blogger search post')
    }
    const publishedAt = iso(record(entry?.published)?.$t)
    return { id, title, url: url.href, ...(publishedAt && { publishedAt }) }
  }))
}

function bloggerPopular(body: string, site: URL): readonly ParsedFeedItem[] {
  const page = parse(body)
  const homepage = canonical(page)
  if (!homepage || homepage.hostname !== site.hostname || !bloggerHome(homepage)
    || ![...elements(page, 'meta')].some(node => attr(node, 'name') === 'generator' && attr(node, 'content') === 'blogger')) {
    throw new Error('Invalid Blogger homepage')
  }
  const widgets = [...elements(page, 'div')].filter(node =>
    hasClass(node, 'widget') && hasClass(node, 'PopularPosts') && /^PopularPosts\d+$/.test(attr(node, 'id') ?? ''))
  if (widgets.length !== 1) throw new Error('Expected one Blogger Popular Posts gadget')
  const [widget] = widgets
  const content = widget && [...elements(widget, 'div')].find(node => hasClass(node, 'widget-content'))
  if (!content) throw new Error('Invalid Blogger Popular Posts gadget')
  const items: ParsedFeedItem[] = []
  for (const node of nodes(content)) {
    if (!defaultTreeAdapter.isElementNode(node) || (!hasClass(node, 'item-title') && !hasClass(node, 'post-title'))) continue
    const link = [...elements(node, 'a')][0]
    const target = link && webUrl(attr(link, 'href'))
    const title = link && nodeText(link)
    if (!target || target.hostname !== site.hostname || target.port || !bloggerArticle(target) || !title) {
      throw new Error('Invalid Blogger Popular Posts entry')
    }
    const url = new URL(target.pathname, site.origin).href
    items.push({ id: url, title, url })
  }
  return unique(items)
}

async function ghostContent(site: URL, get: (target: URL) => Promise<string>, path: string): Promise<URL> {
  const page = parse(await get(site))
  for (const script of elements(page, 'script')) {
    const publication = webUrl(attr(script, 'data-ghost'))
    const key = attr(script, 'data-key')
    const api = webUrl(attr(script, 'data-api'))
    if (publication?.origin !== site.origin || instancePath(publication, '').pathname !== site.pathname
      || !api?.pathname.endsWith('/ghost/api/content/') || !key || !/^[0-9a-f]{26}$/i.test(key)) continue
    // Hosted Ghost can advertise a separate management domain. The publication also serves its own public Content API.
    const target = instancePath(site, `ghost/api/content/${path}`)
    target.searchParams.set('key', key)
    return target
  }
  throw new Error('Ghost publication did not advertise a public Content API key')
}

function ghostItems(body: string, site: URL): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  return unique(rows(payload?.posts, 'Ghost posts').map((value) => {
    const post = record(value)
    const id = text(post?.id)
    const title = text(post?.title)
    const url = webUrl(post?.url)
    if (!id || !title || url?.origin !== site.origin || !instanceItemPath(site, url.href)) throw new Error('Invalid Ghost post')
    const publishedAt = iso(post?.published_at)
    const summary = text(post?.excerpt)
    const html = post?.visibility === 'public' && post.access === true ? text(post.html) : undefined
    return { id, title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }),
      ...(html && { content: { text: html, format: 'html' } }) }
  }))
}

function lemmyVersion(site: URL): 3 | 4 | undefined {
  if (site.pathname === '/' || /^\/api\/v3\/?$/.test(site.pathname)) return 3
  if (/^\/api\/v4\/?$/.test(site.pathname)) return 4
  return undefined
}

function lemmyResource(value: unknown, site: URL): { kind: 'post' | 'comment'; id: string } | undefined {
  const url = webUrl(value)
  const match = /^\/(post|comment)\/([1-9][0-9]{0,15})\/?$/.exec(url?.pathname ?? '')
  if (url?.origin !== site.origin || !match?.[2]) return undefined
  return { kind: match[1] === 'post' ? 'post' : 'comment', id: match[2] }
}

const instanceSearchRoutes: readonly InstanceFeedSearchRoute[] = [
  patreonCreatorSearch,
  beehiivArchiveSearch,
  {
    sourceName: 'Buttondown', flow: 'F5', instance: true,
    resolve(query, site) {
      const endpoint = buttondownArchive(site)
      endpoint?.searchParams.set('q', query)
      return endpoint
    },
    async read(endpoint, get) { return buttondownSearch(await get(endpoint), endpoint) },
  },
  {
    sourceName: 'WordPress.com', flow: 'F3', instance: true,
    resolve(query, site) {
      if (site.pathname !== '/' || !wordpressComHost(site.hostname)) return undefined
      const url = new URL(site)
      url.searchParams.set('s', query)
      url.searchParams.set('feed', 'rss2')
      return url
    },
    async read(url, get) {
      const items = parseFeed(await get(url), url.href)
      return items.flatMap(({ content: _content, ...item }) => wordpressComPost(item.url)?.url.origin === url.origin ? [item] : [])
    },
  },
  wordpressSearch('WordPress自托管站点', 'F3'),
  wordpressSearch('博客CMS公开API', 'F5'),
  discourseInstanceSearch('Discourse论坛通用'),
  discourseInstanceSearch('Discourse站点集群'),
  {
    sourceName: 'NodeBB论坛通用', flow: 'F3', instance: true,
    resolve(query, site) {
      const url = instancePath(site, 'api/search')
      url.searchParams.set('term', query)
      url.searchParams.set('in', 'titlesposts')
      url.searchParams.set('showAs', 'posts')
      return url
    },
    async read(url, get) { return nodebbSearch(await get(url), url) },
  },
  {
    sourceName: 'Flarum论坛通用', flow: 'F3', instance: true,
    resolve(query, site) {
      const url = instancePath(site, 'api/discussions')
      url.searchParams.set('filter[q]', query)
      url.searchParams.set('include', 'firstPost')
      url.searchParams.set('page[limit]', String(PAGE_SIZE))
      return url
    },
    async read(url, get) {
      const result = record(JSON.parse(await get(url)))
      const included = Array.isArray(result?.included) ? result.included : []
      return unique(rows(result?.data, 'Flarum search discussions').map(value => flarumDiscussion(value, url, included)))
    },
  },
  {
    sourceName: 'Substack', flow: 'F5', instance: true,
    resolve(query, site) {
      if (site.pathname !== '/') return undefined
      const url = new URL('/api/v1/archive', site)
      url.searchParams.set('search', query)
      url.searchParams.set('limit', String(PAGE_SIZE))
      return url
    },
    async read(url, get) { return substackSearch(await get(url), 'posts', url) },
  },
  {
    sourceName: 'Blogger Blogspot', flow: 'F5', instance: true,
    resolve: (query, site) => bloggerFeed(site, query),
    async read(url, get) { return bloggerSearch(await get(url), url) },
  },
  {
    sourceName: 'Ghost出版平台', flow: 'F5', instance: true, maxRequests: 2,
    resolve: (_query, site) => instancePath(site, ''),
    async read(site, get, query) {
      const url = await ghostContent(site, get, 'posts/')
      url.searchParams.set('limit', String(PAGE_SIZE))
      url.searchParams.set('filter', `visibility:public+title:~'${query.replace(/[\\']/g, '\\$&')}'`)
      url.searchParams.set('fields', 'id,title,url,published_at,excerpt,html,visibility,access')
      return ghostItems(await get(url), site)
    },
  },
  {
    sourceName: 'Lemmy', flow: 'F3', instance: true,
    resolve(query, site) {
      const version = lemmyVersion(site)
      if (!version) return undefined
      const url = new URL(`/api/v${version}/search`, site)
      url.searchParams.set(version === 4 ? 'search_term' : 'q', query)
      url.searchParams.set('type_', version === 4 ? 'posts' : 'Posts')
      url.searchParams.set('limit', String(PAGE_SIZE))
      return url
    },
    async read(url, get) {
      const result = record(JSON.parse(await get(url)))
      const items = rows(result?.posts, 'Lemmy search posts').flatMap((value) => {
        const post = lemmyItem(value, 'post', url.pathname.includes('/v4/') ? 'published_at' : 'published')
        return post ? [post] : []
      })
      return unique(items)
    },
  },
]

const instanceDetailRoutes: readonly InstanceFeedDetailRoute[] = [
  wordpressDetail('WordPress自托管站点'),
  wordpressDetail('博客CMS公开API'),
  discourseInstanceDetail('Discourse论坛通用'),
  discourseInstanceDetail('Discourse站点集群'),
  {
    sourceName: 'NodeBB论坛通用', instance: true, maxRequests: 2,
    resolve: (item, _flow, site) => nodebbDetailUrl(item, site),
    read: nodebbDetail,
  },
  {
    sourceName: 'Flarum论坛通用', instance: true,
    resolve(item, _flow, site) {
      const id = /^d\/([1-9][0-9]*)(?:-[^/]+)?\/?$/.exec(instanceItemPath(site, item.url) ?? '')?.[1]
      if (!id) return undefined
      const url = instancePath(site, `api/discussions/${id}`)
      url.searchParams.set('include', 'firstPost')
      return url
    },
    async read(url, get) {
      const result = record(JSON.parse(await get(url)))
      const expected = /\/api\/discussions\/([1-9][0-9]*)$/.exec(url.pathname)?.[1]
      const included = Array.isArray(result?.included) ? result.included : []
      return expected && record(result?.data)?.id === expected ? flarumDiscussion(result?.data, url, included).content : undefined
    },
  },
  {
    sourceName: 'Substack', instance: true,
    resolve(item, _flow, site) {
      const article = webUrl(item.url)
      if (!article || article.origin !== site.origin) return undefined
      const slug = substackSlug(article)
      return slug ? new URL(`/api/v1/posts/${slug}`, site) : undefined
    },
    parse: substackDetail,
  },
  {
    sourceName: 'ConvertKit Kit', instance: true,
    resolve(item, _flow, site) {
      const url = kitPostUrl(item.url)
      return url?.origin === site.origin ? url : undefined
    },
    parse(body, item) {
      const payload = kitPage(body, 'post')
      const post = record(payload?.post)
      const html = text(payload?.content)
      return html && numericId(post?.id) === item.id && kitPostUrl(post?.url)?.href === item.url
        && post?.status === 'published' && post.isPaid === false && record(payload?.newsletter)?.subscribersOnly === false
        ? { text: html, format: 'html' } : undefined
    },
  },
  {
    sourceName: 'Blogger Blogspot', instance: true,
    resolve(item, _flow, site) {
      const article = webUrl(item.url)
      return article?.origin === site.origin && !article.search && !article.hash && bloggerArticle(article) ? article : undefined
    },
    parse(body, item) {
      const document = parse(body)
      const article = canonical(document)
      const expected = webUrl(item.url)
      if (!article || !expected || article.hostname !== expected.hostname || article.port || article.search || article.hash
        || article.pathname !== expected.pathname) return undefined
      const bodies = [...elements(document, 'div')].filter(node =>
        attr(node, 'itemprop')?.split(/\s+/).includes('articleBody')
        || (hasClass(node, 'post-body') && hasClass(node, 'entry-content') && /^post-body-\d+$/.test(attr(node, 'id') ?? '')))
      const content = bodies.length === 1 ? bodies[0] : undefined
      const html = content && serialize(content).trim()
      return html ? { text: html, format: 'html' } : undefined
    },
  },
  {
    sourceName: 'Ghost出版平台', instance: true, maxRequests: 2,
    resolve: (item, _flow, site) => /^[-A-Za-z0-9]+\/?$/.test(instanceItemPath(site, item.url) ?? '') ? instancePath(site, '') : undefined,
    async read(site, get, item) {
      const slug = instanceItemPath(site, item.url)?.replace(/\/$/, '')
      if (!slug) return undefined
      const url = await ghostContent(site, get, `posts/slug/${slug}/`)
      const expected = webUrl(item.url)
      const exact = ghostItems(await get(url), site).find(post => webUrl(post.url)?.pathname === expected?.pathname)
      return exact?.content
    },
  },
  {
    sourceName: 'Lemmy', instance: true,
    resolve(item, _flow, site) {
      const version = lemmyVersion(site)
      const resource = lemmyResource(item.url, site)
      if (!version || !resource) return undefined
      const url = new URL(`/api/v${version}/${resource.kind}`, site)
      url.searchParams.set('id', resource.id)
      return url
    },
    parse(body, item) {
      const expected = webUrl(item.url)
      if (!expected) return undefined
      const resource = lemmyResource(item.url, expected)
      if (!resource) return undefined
      const result = record(JSON.parse(body))
      const entry = record(record(result?.[`${resource.kind}_view`])?.[resource.kind])
      if (numericId(entry?.id) !== resource.id || webUrl(entry?.ap_id)?.href !== expected.href || entry?.deleted
        || entry?.removed) return undefined
      const value = text(resource.kind === 'post' ? entry?.body : entry?.content)
      return value ? { text: value, format: 'text' } : undefined
    },
  },
]

/** Public searches with fixed and selected-instance providers. */
export const wave4D09SearchRoutes: readonly RegisteredNativeFeedSearchRoute[] = [...fixedSearchRoutes, ...instanceSearchRoutes]

/** Public item lookups with fixed and selected-instance providers. */
export const wave4D09DetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = [...fixedDetailRoutes, ...instanceDetailRoutes]
