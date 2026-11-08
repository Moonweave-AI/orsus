/** Selected Nextdoor public feeds and their first-party post pages. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://nextdoor.com'
const SLUG = '[a-z0-9][a-z0-9-]{0,159}'
const NEIGHBORHOOD = new RegExp(`^/neighborhood/(${SLUG})/?$`)
const CITY = new RegExp(`^/city/(${SLUG})/?$`)
const AGENCY = new RegExp(`^/agency-detail/([a-z]{2})/(${SLUG})/(${SLUG})/?$`)
const AGENCY_POST = new RegExp(`^/agency-post/([a-z]{2})/(${SLUG})/(${SLUG})/(${SLUG}-([1-9][0-9]{0,19}))/?$`)
const BUSINESS = /^\/pages\/([a-z0-9][a-z0-9_-]{0,159})\/?$/
const PUBLIC_POST = /^\/p\/([A-Za-z0-9_-]{8,64})\/?$/
const AGENCY_ID = /^agency_([1-9][0-9]{0,15})$/
const POST_ID = /^post_([1-9][0-9]{0,19})$/
const LIMIT = 20

type State = Record<string, unknown>

function object(value: unknown): State | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function stateFromHtml(html: string): State | undefined {
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(html)]
  let result: State | undefined
  while (pending.length) {
    const node = pending.pop()
    if (!node) break
    if ('childNodes' in node) pending.push(...node.childNodes)
    if (!defaultTreeAdapter.isElementNode(node) || node.tagName !== 'script' || !node.attrs.some(attr => attr.name === 'id' && attr.value === '__NEXT_DATA__')) continue
    if (result || !node.attrs.some(attr => attr.name === 'type' && attr.value === 'application/json')) throw new Error('Invalid Nextdoor page data')
    const content = node.childNodes.flatMap(child => defaultTreeAdapter.isTextNode(child) ? [child.value] : []).join('')
    result = object(JSON.parse(content))
    if (!result) throw new Error('Invalid Nextdoor page data')
  }
  return result
}

function apolloState(state: State | undefined): State | undefined {
  return object(object(object(state?.props)?.pageProps)?.apolloState)
}

function rootValue(cache: State, name: string): State | undefined {
  return argumentField(object(cache.ROOT_QUERY), name)
}

function argumentField(root: State | undefined, name: string): State | undefined {
  const matches = Object.entries(root ?? {}).filter(([key]) => key.startsWith(`${name}({`) && key.endsWith('})'))
  return matches.length === 1 ? object(matches[0]?.[1]) : undefined
}

function reference(cache: State, value: unknown, prefix: string): State | undefined {
  const ref = object(value)?.__ref
  if (typeof ref !== 'string' || !ref.startsWith(prefix + ':') || !Object.hasOwn(cache, ref)) return undefined
  const entity = object(cache[ref])
  return entity?.__typename === prefix && typeof entity.id === 'string' && ref === `${prefix}:${entity.id}` ? entity : undefined
}

function toItem(id: string, url: URL | undefined, value: unknown, date: unknown, subject?: unknown): ParsedFeedItem {
  if (typeof value !== 'string' || typeof date !== 'string' || !Number.isFinite(Date.parse(date))) throw new Error('Invalid Nextdoor post')
  const body = value.trim()
  const title = (typeof subject === 'string' && subject.trim()) || body.split(/\r?\n/, 1)[0] || 'Nextdoor post'
  return { id, ...(url && { url: url.href }), title: title.slice(0, 512), publishedAt: new Date(date).toISOString(),
    ...(body && { content: { text: body.slice(0, 8192), format: 'text', ...(body.length > 8192 && { truncated: true as const }) } }) }
}

function businessPosts(cache: State, slug: string): ParsedFeedItem[] {
  const query = object(cache.ROOT_QUERY)
  const pageArgs = JSON.stringify({ entityPageArgs: { urlSlug: slug } })
  const feedArgs = JSON.stringify({ orgPagesFeedArgs: { businessSlug: slug, limitResponsesTo: 'FeedItemOrgPagesActivity' } })
  const page = reference(cache, query?.[`entityPage(${pageArgs})`], 'EntityPage')
  const feed = object(query?.[`orgPagesFeed(${feedArgs})`])
  if (typeof page?.id !== 'string' || !/^entity_[1-9][0-9]{0,19}$/.test(page.id) || page.urlSlug !== slug
    || feed?.__typename !== 'OrgPagesFeed' || !Array.isArray(feed.feedItems) || feed.feedItems.length !== 1) {
    throw new Error('Invalid Nextdoor business scope')
  }
  const module = object(feed.feedItems[0])
  const activity = argumentField(module, 'activityFeed')
  if (module?.__typename !== 'FeedItemOrgPagesActivity' || activity?.__typename !== 'Feed' || !Array.isArray(activity.feedItems)) {
    throw new Error('Missing Nextdoor business activity')
  }
  const posts = new Map<string, ParsedFeedItem>()
  for (const row of activity.feedItems.slice(0, LIMIT).map(object)) {
    if (row?.__typename !== 'FeedItemPost') continue
    const post = reference(cache, row.post, 'Post')
    const id = typeof post?.id === 'string' ? POST_ID.exec(post.id)?.[1] : undefined
    const author = object(post?.author)
    if (!id || !post || post.legacyPostId !== id || row.contentId !== id || author?.__typename !== 'EntityPageAuthor'
      || object(author.page)?.__ref !== `EntityPage:${page.id}`) throw new Error('Invalid Nextdoor business post')
    const millis = object(post.createdAt)?.epochMillis
    if (typeof millis !== 'string' || !/^[0-9]{1,15}$/.test(millis)) throw new Error('Invalid Nextdoor business post date')
    if (!posts.has(id)) posts.set(id, toItem(`post_${id}`, undefined, post.body, new Date(Number(millis)).toISOString(), post.subject))
  }
  return [...posts.values()]
}

function publicPost(row: State): ParsedFeedItem {
  const url = typeof row.link === 'string' ? URL.parse(row.link) : null
  const id = url?.origin === ORIGIN && !url.username && !url.password && PUBLIC_POST.exec(url.pathname)?.[1]
  if (!url || !id || row.__typename !== 'SeoPost') throw new Error('Invalid Nextdoor public post')
  return toItem(id, new URL(`/p/${id}/`, ORIGIN), row.body, row.creationDate)
}

function publicPosts(rows: unknown, neighborhood?: string): ParsedFeedItem[] {
  if (!Array.isArray(rows)) throw new Error('Missing Nextdoor public post list')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const row = object(value)
    if (!row) throw new Error('Invalid Nextdoor public post')
    if (neighborhood !== undefined && row.authorNeighborhood !== neighborhood) continue
    const item = publicPost(row)
    if (!items.has(item.id)) items.set(item.id, item)
    if (items.size >= LIMIT) break
  }
  return [...items.values()]
}

function agencyPosts(cache: State, root: State, state: string, city: string, slug: string): ParsedFeedItem[] {
  const agency = reference(cache, root.agencyV2, 'SeoAgencyV2')
  const id = typeof agency?.id === 'string' ? AGENCY_ID.exec(agency.id)?.[1] : undefined
  if (!id || agency?.link !== slug || !Array.isArray(root.postsV2)) throw new Error('Invalid Nextdoor agency scope')
  const posts = new Map<string, ParsedFeedItem>()
  for (const value of root.postsV2.slice(0, LIMIT)) {
    const row = object(value)
    const post = reference(cache, row?.post, 'Post')
    const postId = typeof post?.id === 'string' ? POST_ID.exec(post.id)?.[1] : undefined
    const author = object(post?.author)
    if (row?.__typename !== 'SeoAgencyPost' || author?.authorType !== 'CITY_AGENCY'
      || object(author.page)?.__ref !== `MunicipalPage:page_${id}` || !postId || !post) throw new Error('Unexpected Nextdoor agency post author')
    const url = typeof row.link === 'string' ? URL.parse(row.link, ORIGIN) : null
    const prefix = `/agency-post/${state}/${city}/${slug}/`
    const tail = url?.pathname.startsWith(prefix) && url.pathname.slice(prefix.length)
    if (url?.origin !== ORIGIN || url.username || url.password || url.search || url.hash || !tail
      || !new RegExp(`^${SLUG}-${postId}/?$`).test(tail)) throw new Error('Invalid Nextdoor agency post link')
    const millis = object(post.createdAt)?.epochMillis
    if (typeof millis !== 'string' || !/^[0-9]{1,15}$/.test(millis)) throw new Error('Invalid Nextdoor agency post date')
    if (!posts.has(postId)) posts.set(postId, toItem(postId, url, post.body, new Date(Number(millis)).toISOString(), post.subject))
  }
  return [...posts.values()]
}

function readPage(html: string, url: URL): ParsedFeedItem[] {
  const state = stateFromHtml(html)
  const query = object(state?.query)
  const cache = apolloState(state)
  if (!query || !cache) throw new Error('Nextdoor public page unavailable')
  const neighborhoodSlug = NEIGHBORHOOD.exec(url.pathname)?.[1]
  const citySlug = CITY.exec(url.pathname)?.[1]
  const agency = AGENCY.exec(url.pathname)
  if (neighborhoodSlug && state?.page === '/neighborhood/[neighborhood]' && query.neighborhood === neighborhoodSlug) {
    const root = rootValue(cache, 'seoNeighborhood')
    const neighborhood = reference(cache, root?.neighborhood, 'Neighborhood')
    if (root?.__typename !== 'SeoNeighborhood' || typeof neighborhood?.shortName !== 'string' || !neighborhood.shortName
      || typeof neighborhood.slug !== 'string' || typeof neighborhood.city !== 'string' || typeof neighborhood.state !== 'string'
      || neighborhoodSlug !== [neighborhood.slug, neighborhood.city.toLowerCase().replaceAll(' ', '-'), neighborhood.state.toLowerCase()].join('--')) {
      throw new Error('Invalid Nextdoor neighborhood scope')
    }
    return publicPosts(root.trendingPosts, neighborhood.shortName)
  }
  if (citySlug && state?.page === '/city/[city__state]' && query.city__state === citySlug) {
    const city = reference(cache, rootValue(cache, 'seoCity'), 'SeoCity')
    if (typeof city?.state !== 'string' || typeof city.name !== 'string'
      || citySlug !== `${city.name.toLowerCase().replaceAll(' ', '-')}--${city.state.toLowerCase()}`) throw new Error('Invalid Nextdoor city scope')
    return publicPosts(city.trendingPosts)
  }
  if (agency?.[1] && agency[2] && agency[3] && state?.page === '/agency-detail/[state]/[city]/[agency_slug]'
    && query.state === agency[1] && query.city === agency[2] && query.agency_slug === agency[3]) {
    const root = rootValue(cache, 'seoAgencyDetail')
    if (root?.__typename !== 'SeoAgencyDetail') throw new Error('Missing Nextdoor public agency')
    return agencyPosts(cache, root, agency[1], agency[2], agency[3])
  }
  const business = BUSINESS.exec(url.pathname)?.[1]
  if (business && state?.page === '/pages/[business]' && query.business === business) return businessPosts(cache, business)
  throw new Error('Unexpected Nextdoor public page scope')
}

function detailSelection(item: Parameters<NativeFeedDetailRoute['parse']>[1]) {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash) return undefined
  const share = PUBLIC_POST.exec(url.pathname)?.[1]
  if (share && (item.id === share || POST_ID.test(item.id))) {
    return { kind: 'shared', share, url: new URL(`/p/${share}/`, ORIGIN) } as const
  }
  const agency = AGENCY_POST.exec(url.pathname)
  if (agency?.[1] && agency[2] && agency[3] && agency[4] && agency[5] === item.id) {
    return { kind: 'agency', state: agency[1], city: agency[2], slug: agency[3], story: agency[4],
      url: new URL(`${url.pathname.replace(/\/$/, '')}/`, ORIGIN) } as const
  }
}

/** Read a retained post from its exact public share or agency page. */
export const nextdoorPublicDetail: NativeFeedDetailRoute = {
  sourceName: 'Nextdoor',
  accept: 'text/html',
  desktopPreferred: 'signed-in',
  resolve: item => detailSelection(item)?.url,
  parse(body, item) {
    const selection = detailSelection(item)
    if (!selection) return undefined
    const state = stateFromHtml(body)
    const query = object(state?.query)
    const cache = apolloState(state)
    if (!query || !cache) return undefined
    if (selection.kind === 'agency') {
      if (state?.page !== '/agency-post/[state]/[city]/[agency_slug]/[story_id]' || query.story_id !== selection.story
        || query.state !== selection.state || query.city !== selection.city || query.agency_slug !== selection.slug) return undefined
      const root = rootValue(cache, 'seoAgencyDetail')
      if (root?.__typename !== 'SeoAgencyDetail') return undefined
      return agencyPosts(cache, root, selection.state, selection.city, selection.slug)
        .find(post => post.id === item.id && post.url === selection.url.href)?.content
    }
    if (state?.page !== '/p/[share_id]' || query.share_id !== selection.share) return undefined
    const root = object(cache.ROOT_QUERY)
    const postArgs = JSON.stringify({ feedItemId: `sharedPost_${selection.share}`, feedItemQueryType: 'POST' })
    const feedItem = object(root?.[`feedItem(${postArgs})`])
    const post = reference(cache, feedItem?.post, 'Post')
    if (feedItem?.__typename !== 'FeedItemPost' || typeof post?.id !== 'string' || !POST_ID.test(post.id)
      || (item.id !== selection.share && item.id !== post.id) || typeof post.body !== 'string') return undefined
    const content = post.body.trim()
    return content ? { text: content.slice(0, 8192), format: 'text', ...(content.length > 8192 && { truncated: true }) } : undefined
  },
}

const PATHS: Partial<Record<FeedFlow, readonly RegExp[]>> = { F3: [NEIGHBORHOOD], F4: [CITY], F5: [AGENCY, BUSINESS] }

/** Selected public feeds that require neither a Nextdoor session nor partner credentials. */
export const nextdoorPublicInputs: FeedInputAdapter = {
  input: 'url', flows: ['F3', 'F4', 'F5'], format: 'json', fixedOrigin: ORIGIN,
  resolve(input, flow) {
    const url = URL.parse(input)
    if (url?.origin !== ORIGIN || url.username || url.password || url.search || url.hash) return undefined
    if (!PATHS[flow]?.some(path => path.test(url.pathname))) return undefined
    return new URL(url.pathname.replace(/\/?$/, '/'), ORIGIN)
  },
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok || !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      throw new Error(`Nextdoor public page returned HTTP ${response.status}`)
    }
    if (response.url && response.url !== url.href) throw new Error('Unexpected Nextdoor public page redirect')
    return readPage(await response.text(), url)
  },
}
