/** Browser-session reads for LessWrong, NeoGAF, and selected forum instances. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, FeedPublicVerificationRequiredError, type FeedPageActor, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { blindFeed } from './d09-blind.ts'
import { fishbowlAccountCommands } from './d09-fishbowl-account.ts'
import { nineGagFeedDescriptors } from './d09-ninegag.ts'
import { quoraFeedDescriptors } from './d09-quora.ts'

const LESSWRONG = 'https://www.lesswrong.com'
const NEOGAF = 'https://www.neogaf.com'
const NEOGAF_WATCHED = `${NEOGAF}/watched/threads`
const RESETERA = 'https://www.resetera.com'
const RESETERA_WATCHED = `${RESETERA}/watched/threads/all`
const XENFORO_MEMBER = /^\/members\/(?:[^/]+\.)?([1-9]\d{0,15})\/?$/
const STACK_OVERFLOW = 'https://stackoverflow.com'
const STACK_SAVES_HELP = `${STACK_OVERFLOW}/help/saves`
const MEDIUM = 'https://medium.com'
const MEDIUM_GRAPHQL = '/_/graphql'
const SUBSTACK = 'https://substack.com'
const PATREON = 'https://www.patreon.com'
const PATREON_HEADERS = { accept: 'application/vnd.api+json' }
const PATREON_FIELDS = 'title,url,patreon_url,published_at,current_user_can_view,content,teaser_text'
const PATREON_CREATOR_PATH = '/(?:c(?:w)?/)?([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:/posts)?/?'
const PATREON_POST_ID = /^[1-9]\d{0,18}$/
const GUMROAD = 'https://gumroad.com'
const GUMROAD_LIBRARY = `${GUMROAD}/library?subscriptions_only=true`
const GUMROAD_ID = /^[A-Za-z0-9_-]{8,96}={0,2}$/
const GUMROAD_FOLLOW_REQUEST_LIMIT = 300
const FISHBOWL = 'https://www.fishbowlapp.com'
const FISHBOWL_INPUT = '(?:https://www\\.fishbowlapp\\.com/bowl/)?[a-z0-9][a-z0-9-]{0,79}/?'
const FISHBOWL_RANK = `${FISHBOWL}/directory/posts`
const FISHBOWL_POST = '/post/([a-z0-9-]{1,250})/?'
const KOFI = 'https://ko-fi.com'
const KOFI_MEMBER_CREATOR = 'member:https://ko-fi\\.com/([A-Za-z0-9][A-Za-z0-9_-]{0,79})/posts/?'
const KOFI_FOLLOWING = `${KOFI}/feed?src=sidemenu`
const KOFI_POST_PATH = '/post/(?:[A-Za-z0-9-]+-)?([A-Z][A-Z0-9]{7,18})/?'
const KOFI_CREATOR_PAGES = 2
const KOFI_CREATOR_ARTICLES = 6
const FANTIA = 'https://fantia.jp'
const BEAR = 'https://bearblog.dev'
const PAGE_SIZE = 12
const MAX_FOLLOWING_PAGES = 2
const DOCUMENT_ID = /^[A-Za-z0-9]{1,64}$/
const GHOST_ID = /^[0-9a-f]{24}$/i
const UTC_DAY_MS = 86_400_000
const STACK_OPTIONS =
  /<script\b(?=[^>]*\bdata-role=["']module-args["'])(?=[^>]*\bdata-module-name=["']args\/options\.mod["'])[^>]*>([^<]*)<\/script\s*>/i

const MEDIUM_ID = /^[0-9a-f]{5,16}$/i
const MEDIUM_PAGE_SIZE = 15
const MEDIUM_VIEWER_BODY = JSON.stringify([{ operationName: 'Viewer', query: 'query Viewer { viewer { id } }', variables: {} }])
const MEDIUM_FIELDS = 'id title mediumUrl firstPublishedAt extendedPreviewContent { subtitle }'
const MEDIUM_FOLLOWING = `query FollowingFeed($paging: PagingOptions) {
  followingFeed(paging: $paging) {
    items { post { ${MEDIUM_FIELDS} } }
    pagingInfo { next { to from source } }
  }
}`
const MEDIUM_RECOMMENDED = `query RecommendedFeed($paging: PagingOptions) {
  webRecommendedFeed(paging: $paging) {
    items { post { ${MEDIUM_FIELDS} } }
    pagingInfo { next { to from source } }
  }
}`
const MEDIUM_SAVED = `query ReadingListItems($id: ID!, $paging: CatalogPagingOptionsInput!) {
  getPredefinedCatalog(userId: $id, type: READING_LIST) {
    ... on Catalog {
      id
      itemsConnection(pagingOptions: $paging) {
        items { entity { __typename ... on Post { ${MEDIUM_FIELDS} } } }
        paging { nextPageCursor { id } }
      }
    }
  }
}`
const MEDIUM_HISTORY = `query ReadingHistory($paging: PagingOptions) {
  viewer {
    id
    readingHistory {
      postPreviewConnection(paging: $paging) {
        postPreviews { postId post { ${MEDIUM_FIELDS} } }
        pagingInfo { next { to page } }
      }
    }
  }
}`

const FOLLOWING_QUERY = `query Following($limit: Int, $cutoff: Date, $offset: Int) {
  currentUser { _id }
  UltraFeedSubscriptions(limit: $limit, cutoff: $cutoff, offset: $offset) {
    cutoff
    endOffset
    results {
      type
      feedPost { post { _id title postedAt contents { html } } }
      feedCommentThread { post { _id title } comments { _id postedAt postId contents { html } } }
    }
  }
}`

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

async function patreonJson(sessionFetch: typeof fetch, url: string | URL): Promise<Record<string, unknown>> {
  const response = await sessionFetch(url, { headers: PATREON_HEADERS })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Patreon returned HTTP ${response.status}`)
  const value = record(await response.json())
  if (!value || value.errors !== undefined) throw new Error('Invalid Patreon response')
  return value
}

async function patreonActor(sessionFetch: typeof fetch): Promise<string> {
  const user = record((await patreonJson(sessionFetch, `${PATREON}/api/current_user?fields%5Buser%5D=vanity`)).data)
  const id = text(user?.id)
  if (user?.type !== 'user' || !id || !/^[1-9]\d{0,18}$/.test(id)) throw new Error('Invalid Patreon account')
  return id
}

function patreonCreatorHandle(value: unknown): string | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (url?.origin !== PATREON || url.username || url.password || url.search || url.hash) return undefined
  return new RegExp(`^${PATREON_CREATOR_PATH}$`).exec(url.pathname)?.[1]?.toLowerCase()
}

function patreonDocumentText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const document = record(JSON.parse(value))
  if (document?.type !== 'doc') throw new Error('Invalid Patreon article document')
  function nodeText(node: unknown, depth: number): string {
    const value = record(node)
    if (!value || depth > 64) throw new Error('Invalid Patreon article node')
    if (value.type === 'text') return typeof value.text === 'string' ? value.text : ''
    if (value.type === 'hardBreak') return '\n'
    if (!Array.isArray(value.content)) return ''
    const children = value.content.map(child => nodeText(child, depth + 1)).join('')
    return value.type === 'paragraph' || value.type === 'heading' || value.type === 'codeBlock' ? children + '\n\n' : children
  }
  return nodeText(document, 0).replace(/\n{3,}/g, '\n\n').trim() || undefined
}

async function patreonHtmlText(page: IPage | null, bodies: { id: string; html: string; truncated: boolean }[]) {
  if (!bodies.length) return []
  if (!page) throw new Error('Patreon post text requires a browser page')
  // Read visible text without retaining signed media and download links.
  return page.evaluate(values => values.map(({ id, html, truncated }) => {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    for (const node of doc.querySelectorAll('script, style, template, [hidden], [aria-hidden="true"]')) node.remove()
    for (const node of doc.querySelectorAll('br, p, li, blockquote')) node.after('\n')
    return { id, text: doc.body.textContent.trim(), truncated }
  }), bodies)
}

const patreonCreatorPosts: LocalFeedReader = async ({ args, page, sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const vanity = patreonCreatorHandle(args.creator)
  if (!vanity) throw new Error('Invalid Patreon creator URL')
  const actor = await patreonActor(sessionFetch)
  const campaignUrl = new URL('/api/campaigns', PATREON)
  campaignUrl.search = new URLSearchParams({
    'filter[vanity]': vanity,
    'fields[campaign]': 'url,current_user_is_free_member,current_user_has_paid_entitlement', 'json-api-version': '1.0',
  }).toString()
  const campaigns = (await patreonJson(sessionFetch, campaignUrl)).data
  const campaign = record(Array.isArray(campaigns) && campaigns.length === 1 ? campaigns[0] : undefined)
  const campaignId = text(campaign?.id)
  const membership = record(campaign?.attributes)
  if (!campaignId || !PATREON_POST_ID.test(campaignId) || campaign?.type !== 'campaign'
    || patreonCreatorHandle(membership?.url) !== vanity
    || typeof membership?.current_user_is_free_member !== 'boolean'
    || typeof membership.current_user_has_paid_entitlement !== 'boolean') throw new Error('Invalid Patreon creator campaign')
  if (!membership.current_user_is_free_member && !membership.current_user_has_paid_entitlement) {
    if (await patreonActor(sessionFetch) !== actor) throw new FeedAuthRequiredError()
    return []
  }

  const url = new URL('/api/posts', PATREON)
  url.search = new URLSearchParams({
    'filter[campaign_id]': campaignId, 'filter[is_published]': 'true', 'filter[is_draft]': 'false',
    'filter[is_suspended]': 'false', 'filter[include_drops]': 'false', sort: '-published_at', include: 'campaign',
    'fields[campaign]': 'url', 'fields[post]': `${PATREON_FIELDS},content_json_string,content_teaser_text`,
    'page[count]': '10', 'json-api-version': '1.0', 'json-api-use-default-includes': 'false',
  }).toString()
  const items = new Map<string, ParsedFeedItem>()
  const bodies: { id: string; html: string; truncated: boolean }[] = []
  for (let index = 0; index < MAX_FOLLOWING_PAGES; index++) {
    const response = await patreonJson(sessionFetch, url)
    if (!Array.isArray(response.data)) throw new Error('Invalid Patreon creator posts')
    for (const row of response.data) {
      const post = record(row)
      const attributes = record(post?.attributes)
      const campaign = record(record(record(post?.relationships)?.campaign)?.data)
      const id = text(post?.id)
      const title = text(attributes?.title)
      const href = text(attributes?.url) ?? text(attributes?.patreon_url)
      const link = href ? URL.parse(href, PATREON) : null
      const linkId = link && /^\/(?:[A-Za-z0-9_-]+\/){0,2}posts\/(?:[^/]+-)?([1-9]\d{0,18})\/?$/.exec(link.pathname)?.[1]
      if (post?.type !== 'post' || campaign?.type !== 'campaign' || campaign.id !== campaignId
        || !id || !title || !attributes || link?.origin !== PATREON || link.username || link.password || linkId !== id) {
        throw new Error('Invalid Patreon creator post')
      }
      if (attributes.current_user_can_view !== true || items.has(id)) continue
      const published = Date.parse(text(attributes.published_at) ?? '')
      const summary = text(attributes.content_teaser_text) ?? text(attributes.teaser_text)
      const body = patreonDocumentText(attributes.content_json_string)
      const html = body ? undefined : text(attributes.content)
      if (html) bodies.push({ id, html: html.slice(0, 8192), truncated: html.length > 8192 })
      items.set(id, { id, title, url: PATREON + link.pathname,
        ...(Number.isFinite(published) && { publishedAt: new Date(published).toISOString() }),
        ...(summary && { summary: summary.slice(0, 4096) }),
        ...(body && { content: { format: 'text', text: body.slice(0, 15000),
          ...(body.length > 15000 && { truncated: true }) } }),
      })
    }
    const next = record(response.links)?.next
    if (next == null || index === MAX_FOLLOWING_PAGES - 1) break
    const target = typeof next === 'string' ? URL.parse(next, url) : null
    const cursor = target?.searchParams.get('page[cursor]')
    if (target?.origin !== PATREON || target.pathname !== url.pathname || target.username || target.password
      || target.searchParams.get('filter[campaign_id]') !== campaignId
      || !cursor || cursor.length > 1024 || cursor === url.searchParams.get('page[cursor]')) {
      throw new Error('Invalid Patreon creator posts cursor')
    }
    url.searchParams.set('page[cursor]', cursor)
  }
  for (const body of await patreonHtmlText(page, bodies)) {
    const item = items.get(body.id)
    if (item && body.text) items.set(body.id, { ...item, content: { format: 'text', text: body.text,
      ...(body.truncated && { truncated: true }) } })
  }
  if (await patreonActor(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()]
}

const patreonFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!sessionFetch) throw new Error('Patreon Following requires a browser session')
  const actor = await patreonActor(sessionFetch)
  const url = new URL('/api/stream', PATREON)
  url.search = new URLSearchParams({
    'filter[is_following]': 'true', 'fields[post]': PATREON_FIELDS, 'page[cursor]': 'null',
    'json-api-use-default-includes': 'false', 'json-api-version': '1.0',
  }).toString()
  const items = new Map<string, ParsedFeedItem>()
  const bodies: { id: string; html: string; truncated: boolean }[] = []
  for (let index = 0; index < MAX_FOLLOWING_PAGES; index++) {
    const data = await patreonJson(sessionFetch, url)
    if (!Array.isArray(data.data)) throw new Error('Invalid Patreon Following feed')
    for (const value of data.data) {
      const post = record(value)
      const id = text(post?.id)
      const attributes = record(post?.attributes)
      const title = text(attributes?.title)
      if (post?.type !== 'post' || !id || !/^[1-9]\d{0,18}$/.test(id) || !title || !attributes) throw new Error('Invalid Patreon Following post')
      if (items.has(id)) continue
      const href = text(attributes.patreon_url) ?? text(attributes.url)
      const permalink = href ? URL.parse(href, PATREON) : null
      const matched = permalink && /^\/(?:[A-Za-z0-9_-]+\/)?posts\/(?:[A-Za-z0-9-]+-)?([1-9]\d{0,18})\/?$/.exec(permalink.pathname)?.[1]
      const safeLink = permalink?.origin === PATREON && !permalink.username && !permalink.password && matched === id
      const time = Date.parse(text(attributes.published_at) ?? '')
      const body = attributes.current_user_can_view === true ? text(attributes.content) : undefined
      const summary = text(attributes.teaser_text)
      items.set(id, { id, title, ...(safeLink && { url: `${PATREON}${permalink.pathname}` }),
        ...(Number.isFinite(time) && { publishedAt: new Date(time).toISOString() }),
        ...(summary && { summary: summary.slice(0, 4096) }),
      })
      if (body) bodies.push({ id, html: body.slice(0, 8192), truncated: body.length > 8192 })
    }
    const next = record(data.links)?.next
    if (next == null || index === MAX_FOLLOWING_PAGES - 1) break
    const page = typeof next === 'string' ? URL.parse(next, url) : null
    const cursor = page?.searchParams.get('page[cursor]')
    if (page?.origin !== PATREON || page.pathname !== url.pathname || page.username || page.password
      || !cursor || cursor.length > 1024 || cursor === url.searchParams.get('page[cursor]')) throw new Error('Invalid Patreon Following cursor')
    url.searchParams.set('page[cursor]', cursor)
  }
  if (await patreonActor(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  for (const body of await patreonHtmlText(page, bodies)) {
    const item = items.get(body.id)
    if (item && body.text) items.set(body.id, { ...item, content: { format: 'text', text: body.text,
      ...(body.truncated && { truncated: true }) } })
  }
  return [...items.values()]
}

const patreonSavedPosts: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Patreon Saved posts require a browser session')
  const actor = await patreonActor(sessionFetch)
  const url = new URL('/api/bookmarks', PATREON)
  url.search = new URLSearchParams({
    include: 'post', 'fields[post]': 'title,patreon_url,url,published_at,teaser_text',
    'page[count]': '15', 'json-api-use-default-includes': 'false', 'json-api-version': '1.0',
  }).toString()
  const items = new Map<string, ParsedFeedItem>()
  for (let index = 0; index < MAX_FOLLOWING_PAGES; index++) {
    const payload = await patreonJson(sessionFetch, url)
    if (!Array.isArray(payload.data)) throw new Error('Invalid Patreon Saved posts')
    const included = new Map<string, Record<string, unknown>>()
    if (payload.included !== undefined && !Array.isArray(payload.included)) throw new Error('Invalid Patreon included posts')
    for (const value of Array.isArray(payload.included) ? payload.included : []) {
      const post = record(value)
      const id = text(post?.id)
      if (id && post?.type === 'post') {
        const attributes = record(post.attributes)
        if (!attributes || included.has(id)) throw new Error('Invalid Patreon saved post')
        included.set(id, attributes)
      }
    }
    for (const value of payload.data) {
      const bookmark = record(value)
      const relation = record(record(bookmark?.relationships)?.post)
      if (bookmark?.type !== 'bookmark' || !text(bookmark.id) || !relation || !('data' in relation)) {
        throw new Error('Invalid Patreon bookmark')
      }
      if (relation.data === null) continue
      const reference = record(relation.data)
      const id = text(reference?.id)
      if (reference?.type !== 'post' || !id || !/^[1-9]\d{0,18}$/.test(id)) throw new Error('Invalid Patreon bookmark post identity')
      const attributes = included.get(id)
      const title = text(attributes?.title)
      if (!title || !attributes) throw new Error('Missing Patreon saved post')
      if (items.has(id)) continue
      const href = text(attributes.patreon_url) ?? text(attributes.url)
      const permalink = href ? URL.parse(href, PATREON) : null
      const matched = permalink && /^\/(?:(?:c(?:w)?\/)?[A-Za-z0-9_-]+\/)?posts\/(?:[A-Za-z0-9-]+-)?([1-9]\d{0,18})\/?$/
        .exec(permalink.pathname)?.[1]
      if (href && (permalink?.origin !== PATREON || permalink.username || permalink.password || matched !== id)) {
        throw new Error('Patreon returned a different saved post link')
      }
      const time = Date.parse(text(attributes.published_at) ?? '')
      const summary = text(attributes.teaser_text)
      items.set(id, { id, title, url: permalink ? `${PATREON}${permalink.pathname}` : `${PATREON}/posts/${id}`,
        ...(Number.isFinite(time) && { publishedAt: new Date(time).toISOString() }),
        ...(summary && { summary: summary.slice(0, 4096) }) })
    }
    const next = record(payload.links)?.next
    if (next == null || index === MAX_FOLLOWING_PAGES - 1) break
    const page = typeof next === 'string' ? URL.parse(next, url) : null
    const cursor = page?.searchParams.get('page[cursor]')
    if (page?.origin !== PATREON || page.pathname !== url.pathname || page.username || page.password
      || !cursor || cursor.length > 1024 || cursor === url.searchParams.get('page[cursor]')) throw new Error('Invalid Patreon Saved posts cursor')
    url.searchParams.set('page[cursor]', cursor)
  }
  if (await patreonActor(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()]
}

async function gumroadInertia(
  sessionFetch: typeof fetch, target: URL, component: string, fields: string,
): Promise<Record<string, unknown>> {
  const response = await sessionFetch(target, { headers: {
    accept: 'application/json', 'x-inertia': 'true', 'x-inertia-partial-component': component, 'x-inertia-partial-data': fields,
  } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Gumroad returned HTTP ${response.status}`)
  const state = record(await response.json())
  const path = text(state?.url)
  const reported = path ? URL.parse(path, GUMROAD) : null
  const props = record(state?.props)
  if (state?.component !== component || reported?.href !== target.href || !props) throw new Error('Invalid Gumroad account view')
  return props
}

function gumroadBuyer(props: Record<string, unknown>): string {
  if (props.logged_in_user === null) throw new FeedAuthRequiredError()
  const buyer = record(props.logged_in_user)
  const id = text(buyer?.id)
  if (!id || !GUMROAD_ID.test(id) || buyer?.confirmed !== true || record(props.current_user)?.impersonated_user) {
    throw new Error('Gumroad requires a confirmed buyer account')
  }
  return id
}

async function gumroadBuyerIdentity(sessionFetch: typeof fetch): Promise<string> {
  return gumroadBuyer(await gumroadInertia(sessionFetch, new URL('/discover', GUMROAD), 'Discover/Index', 'logged_in_user,current_user'))
}

async function gumroadSubscriptions(sessionFetch: typeof fetch, actor: string): Promise<ReadonlyMap<string, { url: URL; title: string }>> {
  const seen = new Set<string>()
  const available = new Map<string, { url: URL; title: string }>()
  let pages: number | undefined
  let total: number | undefined
  for (let page = 1; page <= (pages ?? 1); page++) {
    const libraryUrl = new URL(GUMROAD_LIBRARY)
    if (page > 1) libraryUrl.searchParams.set('page', String(page))
    const library = await gumroadInertia(sessionFetch, libraryUrl, 'Library/Index', 'logged_in_user,current_user,results,search,pagination')
    if (gumroadBuyer(library) !== actor) throw new FeedAuthRequiredError()
    const { page: reportedPage, pages: reportedPages, from, to, count } = record(library.pagination) ?? {}
    const results = library.results
    if (record(library.search)?.subscriptions_only !== true || !Array.isArray(results)
      || reportedPage !== page || typeof reportedPages !== 'number' || !Number.isSafeInteger(reportedPages) || reportedPages < page
      || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0
      || (pages !== undefined && reportedPages !== pages) || (total !== undefined && count !== total)) {
      throw new Error('Invalid Gumroad subscriptions page')
    }
    pages = reportedPages
    total = count
    const last = seen.size + results.length
    if (from !== (results.length ? seen.size + 1 : 0) || to !== last
      || (page === pages ? last !== count : !results.length || last >= count)) {
      throw new Error('Invalid Gumroad subscriptions page range')
    }
    for (const card of results) {
      const entry = record(card)
      const purchase = record(entry?.purchase)
      const id = text(purchase?.id)
      if (!id || !GUMROAD_ID.test(id.replace(/^subscription:/, '')) || seen.has(id) || !record(purchase?.subscription)) {
        throw new Error('Invalid Gumroad subscription purchase')
      }
      seen.add(id)
      if (purchase?.download_url === null) continue
      const download = text(purchase?.download_url)
      const url = download && URL.parse(download)
      const title = text(record(entry?.product)?.name)
      if (id.startsWith('subscription:') || !title || !url || url.origin !== GUMROAD
        || url.username || url.password || url.search || url.hash || !/^\/d\/[a-f0-9]{32}$/i.test(url.pathname)) {
        throw new Error('Invalid Gumroad subscription purchase')
      }
      available.set(id, { url, title })
    }
    if (pages + available.size + 2 > GUMROAD_FOLLOW_REQUEST_LIMIT) throw new Error('Gumroad subscriptions exceed the read budget')
  }
  return available
}

const gumroadSubscriptionPosts: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Gumroad subscriptions require a browser session')
  const actor = await gumroadBuyerIdentity(sessionFetch)
  const subscriptions = await gumroadSubscriptions(sessionFetch, actor)
  const items = new Map<string, ParsedFeedItem>()
  for (const [id, { url, title: productTitle }] of subscriptions) {
    const page = await gumroadInertia(sessionFetch, url, 'UrlRedirects/DownloadPage', 'logged_in_user,current_user,purchase,content')
    if (gumroadBuyer(page) !== actor) throw new FeedAuthRequiredError()
    const posts = record(page.content)?.posts
    if (record(page.purchase)?.id !== id || !Array.isArray(posts)) throw new Error('Invalid Gumroad purchase posts')
    for (const value of posts) {
      const post = record(value)
      const postId = text(post?.id)
      const title = text(post?.name)
      const date = Date.parse(text(post?.action_at) ?? '')
      if (!postId || !GUMROAD_ID.test(postId) || !title || !Number.isFinite(date)) throw new Error('Invalid Gumroad subscription post')
      if (!items.has(postId)) items.set(postId, {
        id: postId, title, publishedAt: new Date(date).toISOString(),
        summary: `Gumroad · ${productTitle} · ${title}`.slice(0, 1024),
      })
    }
  }
  if (await gumroadBuyerIdentity(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

function stackOverflowActor(html: string): string {
  const bootstrap = STACK_OPTIONS.exec(html)?.[1]
  const options = bootstrap ? record(record(JSON.parse(bootstrap))?.options) : undefined
  if (record(options?.site)?.name !== 'Stack Overflow') throw new Error('Invalid Stack Overflow account page')
  const user = record(options?.user)
  if (user?.isAnonymous === true) throw new FeedAuthRequiredError()
  const id = user?.userId
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || (user?.proxiedUserId && user.proxiedUserId !== id)) {
    throw new Error('Invalid Stack Overflow account')
  }
  return String(id)
}

async function stackOverflowHtml(sessionFetch: typeof fetch, url: URL): Promise<string> {
  const response = await sessionFetch(url, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Stack Overflow returned HTTP ${response.status}`)
  return response.text()
}

async function stackOverflowIdentity(sessionFetch: typeof fetch): Promise<string> {
  return stackOverflowActor(await stackOverflowHtml(sessionFetch, new URL(STACK_SAVES_HELP)))
}

const stackOverflowSaves: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  if (!page || !sessionFetch) throw new Error('Stack Overflow Saves requires a browser session')
  const actor = await stackOverflowIdentity(sessionFetch)
  if (args.view === 'history') {
    const items = await stackOverflowHistory(page, sessionFetch, actor)
    if (await stackOverflowIdentity(sessionFetch) !== actor) throw new FeedAuthRequiredError()
    return items
  }
  const endpoint = new URL(`/users/saves/${actor}/all`, STACK_OVERFLOW)
  endpoint.searchParams.set('sort', 'Added')
  const items = new Map<string, ParsedFeedItem>()
  for (let number = 1; number <= MAX_FOLLOWING_PAGES; number++) {
    endpoint.searchParams.set('page', String(number))
    const body = await stackOverflowHtml(sessionFetch, endpoint)
    if (stackOverflowActor(body) !== actor) throw new FeedAuthRequiredError()
    const parsed = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      const saves = doc.querySelector('.js-saves-page')
      const list = saves?.querySelector('.js-saves-post-list')
      const count = saves?.querySelector('.js-saves-count')?.getAttribute('data-saves-count')
      const rows = list && [...list.querySelectorAll('.js-saves-post-summary')]
      const next = saves?.querySelector('a.s-pagination--item[rel="next"]')?.getAttribute('href')
      if (!saves || (!rows?.length && count !== '0')) return null
      return { next, rows: (rows ?? []).map((row) => {
        const question = row.querySelector('.s-post-summary--content-title a.s-link')
        const answer = row.querySelector('.js-post-summary-answer-link')
        const answerId = row.querySelector('.s-post-summary--answer')?.getAttribute('data-post-id')
        const note = Array.from(row.querySelectorAll('.js-saved-post-note')).find(node => !node.closest('.d-none, [hidden], [aria-hidden="true"]'))
        return { title: question?.textContent.trim(), href: (answer ?? question)?.getAttribute('href'),
          id: answer ? answerId : row.getAttribute('data-post-id'), answer: !!answer, note: note?.textContent.trim().slice(0, 4096) }
      }) }
    }, body)
    if (!parsed) throw new Error('Invalid Stack Overflow Saves page')
    for (const row of parsed.rows) {
      const url = row.href ? URL.parse(row.href, STACK_OVERFLOW) : null
      const questionId = /^\/(?:questions|q)\/([1-9]\d*)(?:\/|$)/.exec(url?.pathname ?? '')?.[1]
      const answerId = /^\/a\/([1-9]\d*)(?:\/|$)/.exec(url?.pathname ?? '')?.[1]
      const linkId = row.answer ? answerId ?? (questionId ? url?.hash.slice(1) : undefined) : questionId
      if (url?.origin !== STACK_OVERFLOW || url.username || url.password || !linkId || !/^[1-9]\d{0,15}$/.test(linkId)
        || (row.id && row.id !== linkId) || !row.title) throw new Error('Invalid Stack Overflow saved post')
      const id = row.answer ? `answer:${linkId}` : linkId
      if (!items.has(id)) items.set(id, { id, title: row.title,
        url: `${STACK_OVERFLOW}/${row.answer ? 'a' : 'questions'}/${linkId}`,
        ...(row.note && { summary: `Private note\n${row.note}` }) })
    }
    if (!parsed.next || number === MAX_FOLLOWING_PAGES) break
    const next = URL.parse(parsed.next, endpoint)
    if (next?.origin !== STACK_OVERFLOW || next.pathname !== endpoint.pathname || next.searchParams.get('page') !== String(number + 1)) {
      throw new Error('Invalid Stack Overflow Saves page cursor')
    }
  }
  if (await stackOverflowIdentity(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()]
}

async function stackOverflowHistory(page: IPage, sessionFetch: typeof fetch, actor: string): Promise<readonly ParsedFeedItem[]> {
  const html = await stackOverflowHtml(sessionFetch, new URL(STACK_OVERFLOW))
  if (stackOverflowActor(html) !== actor) throw new FeedAuthRequiredError()
  return page.evaluate(({ html, origin }) => {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const sidebar = doc.querySelector('#sidebar')
    const headings = Array.from(sidebar?.querySelectorAll('h2, h3, h4, .s-sidebarwidget--header') ?? []).filter(node =>
      /^recently[\s-]+viewed\s+posts$/i.test(node.textContent.trim()))
    const panel = headings[0]?.closest('section, .s-sidebarwidget, .s-card')
    if (headings.length !== 1 || !panel || !sidebar?.contains(panel)) throw new Error('Stack Overflow Recently Viewed Posts is unavailable')
    const items = new Map<string, ParsedFeedItem>()
    for (const link of panel.querySelectorAll('a[href]')) {
      const url = URL.parse(link.getAttribute('href') ?? '', origin)
      const id = /^\/(?:questions|q)\/([1-9][0-9]{0,15})(?:\/[^/]+)?\/?$/.exec(url?.pathname ?? '')?.[1]
      const title = link.textContent.trim()
      if (url?.origin === origin && !url.username && !url.password && !url.hash && id && title && !items.has(id)) {
        items.set(id, { id, title, url: `${origin}/questions/${id}` })
      }
      if (items.size === 5) break
    }
    const empty = Array.from(panel.querySelectorAll('p, div')).some(node =>
      /^no recently[\s-]+viewed\s+posts\.?$/i.test(node.textContent.trim()))
    if (!items.size && !empty) {
      throw new Error('Stack Overflow Recently Viewed Posts is unavailable')
    }
    return [...items.values()]
  }, { html, origin: STACK_OVERFLOW })
}

async function ghostAdminJson(sessionFetch: typeof fetch, url: URL): Promise<Record<string, unknown>> {
  const response = await sessionFetch(url, { headers: { accept: 'application/json', origin: url.origin } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (response.status === 403 && response.headers.get('content-type')?.includes('application/json')) {
    const payload = record(await response.json())
    const error = Array.isArray(payload?.errors) ? record(payload.errors[0]) : undefined
    if (error?.type === 'NoPermissionError' && error.message === 'Authorization failed') throw new FeedAuthRequiredError()
  }
  if (!response.ok) throw new Error(`Ghost Admin returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (!payload || payload.errors !== undefined) throw new Error('Invalid Ghost Admin response')
  return payload
}

async function ghostAdminActor(sessionFetch: typeof fetch, origin: string): Promise<string> {
  const payload = await ghostAdminJson(sessionFetch, new URL('/ghost/api/admin/users/me/', origin))
  const user = Array.isArray(payload.users) && payload.users.length === 1 ? record(payload.users[0]) : undefined
  const id = text(user?.id)
  if (!id || !GHOST_ID.test(id)) throw new Error('Invalid Ghost staff account')
  return id
}

const ghostPopular: LocalFeedReader = async ({ instance, sessionFetch }) => {
  if (!instance || !sessionFetch) throw new Error('Ghost analytics requires a staff browser session')
  const actor = await ghostAdminActor(sessionFetch, instance)
  const target = new URL('/ghost/api/admin/stats/top-content/', instance)
  const now = Date.now()
  target.searchParams.set('post_type', 'post')
  target.searchParams.set('date_from', new Date(now - 7 * UTC_DAY_MS).toISOString().slice(0, 10))
  target.searchParams.set('date_to', new Date(now - UTC_DAY_MS).toISOString().slice(0, 10))
  target.searchParams.set('timezone', 'UTC')
  const payload = await ghostAdminJson(sessionFetch, target)
  if (!Array.isArray(payload.stats)) throw new Error('Invalid Ghost popular posts')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of payload.stats) {
    const row = record(value)
    if (row?.url_exists === false) continue
    const path = text(row?.pathname)
    const url: URL | null = path && /^\/[^/]/.test(path) ? URL.parse(path, instance) : null
    const id = text(row?.post_id)
    const title = text(row?.title)
    const visits = typeof row?.visits === 'number' || typeof row?.visits === 'string' ? Number(row.visits) : NaN
    if (row?.post_type !== 'post' || row.url_exists !== true || !url || url.origin !== instance || url.search || url.hash
      || /^\/ghost(?:\/|$)/.test(url.pathname) || !id || !GHOST_ID.test(id) || !title || !Number.isSafeInteger(visits) || visits < 1) {
      throw new Error('Invalid Ghost popular post')
    }
    if (!items.has(id)) items.set(id, { id, title, url: url.href })
  }
  if (await ghostAdminActor(sessionFetch, instance) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()]
}

async function mediumGraphql(sessionFetch: typeof fetch, body?: string): Promise<Record<string, unknown>> {
  const response = await sessionFetch(`${MEDIUM}${MEDIUM_GRAPHQL}`, {
    method: 'POST', ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body }),
  })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Medium returned HTTP ${response.status}`)
  const value: unknown = await response.json()
  const result = record(Array.isArray(value) && value.length === 1 ? value[0] : value)
  if (Array.isArray(result?.errors) && result.errors.length) {
    if (result.errors.some(error => record(record(error)?.extensions)?.code === 'UNAUTHENTICATED')) throw new FeedAuthRequiredError()
    throw new Error('Medium rejected the GraphQL query')
  }
  const data = record(result?.data)
  if (!data) throw new Error('Invalid Medium GraphQL response')
  return data
}

function mediumActor(value: unknown): string {
  if (value === null) throw new FeedAuthRequiredError()
  const id = text(record(value)?.id)
  if (!id || !MEDIUM_ID.test(id)) throw new Error('Invalid Medium account')
  return id
}

async function mediumIdentity(sessionFetch: typeof fetch, body?: string): Promise<string> {
  return mediumActor((await mediumGraphql(sessionFetch, body)).viewer)
}

function mediumPost(value: unknown): ParsedFeedItem {
  const post = record(value)
  const id = text(post?.id)
  const title = text(post?.title)
  if (!id || !MEDIUM_ID.test(id) || !title) throw new Error('Invalid Medium article')
  const provided = text(post?.mediumUrl)
  const candidate = provided ? URL.parse(provided) : null
  const url = candidate?.protocol === 'https:' && !candidate.username && !candidate.password && !candidate.port
    && (candidate.pathname.endsWith(`-${id}`) || candidate.pathname.endsWith(`/p/${id}`))
    ? `${candidate.origin}${candidate.pathname}` : `${MEDIUM}/p/${id}`
  const published = post?.firstPublishedAt
  const publishedAt = typeof published === 'number' && Number.isSafeInteger(published) && published > 0 && published <= 8_640_000_000_000_000
    ? new Date(published).toISOString() : undefined
  const summary = text(record(post?.extendedPreviewContent)?.subtitle)
  return { id, title, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
}

type MediumView = 'recommended' | 'following' | 'saved' | 'history'
type MediumPaging = { limit: number; [key: string]: number | string | { id: string } }

function mediumNext(value: unknown, view: MediumView): MediumPaging | undefined {
  if (value === null || value === undefined) return undefined
  const next = record(value)
  if (!next) throw new Error('Invalid Medium cursor')
  if (view === 'saved') {
    const id = text(next.id)
    if (!id || id.length > 256) throw new Error('Invalid Medium Reading List cursor')
    return { limit: MEDIUM_PAGE_SIZE, cursor: { id } }
  }
  const result: MediumPaging = { limit: MEDIUM_PAGE_SIZE }
  for (const key of view === 'following' || view === 'recommended' ? ['to', 'from', 'source'] : ['to', 'page']) {
    const field = next[key]
    if ((typeof field === 'number' && Number.isSafeInteger(field) && field >= 0)
      || (typeof field === 'string' && field.length > 0 && field.length <= 256)) result[key] = field
  }
  if (Object.keys(result).length === 1) throw new Error('Invalid Medium feed cursor')
  return result
}

function mediumPage(
  data: Record<string, unknown>,
  view: MediumView,
  actor: string,
): { values: readonly unknown[]; next: MediumPaging | undefined } {
  if (view === 'following' || view === 'recommended') {
    const feed = record(view === 'following' ? data.followingFeed : data.webRecommendedFeed)
    if (!Array.isArray(feed?.items)) throw new Error('Invalid Medium account feed')
    return { values: feed.items.map(item => record(item)?.post), next: mediumNext(record(feed.pagingInfo)?.next, view) }
  }
  if (view === 'saved') {
    const catalog = record(data.getPredefinedCatalog)
    const feed = record(catalog?.itemsConnection)
    if (catalog?.id !== `predefined:${actor}:READING_LIST` || !Array.isArray(feed?.items)) throw new Error('Invalid Medium Reading List')
    return {
      values: feed.items.map((item) => {
        const entity = record(item)?.entity
        return entity === null || record(entity)?.__typename === 'Post' ? entity : null
      }),
      next: mediumNext(record(feed.paging)?.nextPageCursor, view),
    }
  }
  const viewer = record(data.viewer)
  if (mediumActor(data.viewer) !== actor) throw new FeedAuthRequiredError()
  const history = record(record(viewer?.readingHistory)?.postPreviewConnection)
  if (!Array.isArray(history?.postPreviews)) throw new Error('Invalid Medium reading history')
  return {
    values: history.postPreviews.map((value) => {
      const preview = record(value)
      if (preview?.post !== null && record(preview?.post)?.id !== preview?.postId) throw new Error('Invalid Medium history article')
      return preview?.post
    }),
    next: mediumNext(record(history.pagingInfo)?.next, view),
  }
}

function mediumReader(defaultView?: 'following' | 'recommended'): LocalFeedReader {
  return async ({ sessionFetch, args }) => {
    if (!sessionFetch) throw new Error('Medium requires a browser session')
    const selected = args.view
    if (!defaultView && selected !== 'saved' && selected !== 'history') throw new Error('Invalid Medium library view')
    const view = defaultView ?? (selected === 'saved' ? 'saved' : 'history')
    const actor = await mediumIdentity(sessionFetch, MEDIUM_VIEWER_BODY)
    const operations = {
      recommended: { operationName: 'RecommendedFeed', query: MEDIUM_RECOMMENDED },
      following: { operationName: 'FollowingFeed', query: MEDIUM_FOLLOWING },
      saved: { operationName: 'ReadingListItems', query: MEDIUM_SAVED },
      history: { operationName: 'ReadingHistory', query: MEDIUM_HISTORY },
    }
    const items = new Map<string, ParsedFeedItem>()
    let paging: MediumPaging = { limit: MEDIUM_PAGE_SIZE }
    for (let page = 0; page < MAX_FOLLOWING_PAGES; page++) {
      const variables = { paging, ...(view === 'saved' && { id: actor }) }
      const data = await mediumGraphql(sessionFetch, JSON.stringify([{ ...operations[view], variables }]))
      const { values, next } = mediumPage(data, view, actor)
      for (const value of values) {
        if (value === null) continue
        const post = mediumPost(value)
        if (!items.has(post.id)) items.set(post.id, post)
      }
      if (!next || page === MAX_FOLLOWING_PAGES - 1) break
      if (JSON.stringify(next) === JSON.stringify(paging)) throw new Error('Repeated Medium feed cursor')
      paging = next
    }
    if (await mediumIdentity(sessionFetch, MEDIUM_VIEWER_BODY) !== actor) throw new FeedAuthRequiredError()
    return [...items.values()]
  }
}

function xenForoActor(html: string, name: string): string {
  const root = /<html\b[^>]*\bid="XF"[^>]*>/i.exec(html)?.[0]
  const signedIn = /\bdata-logged-in="(true|false)"/.exec(root ?? '')?.[1]
  const id = /<script\b[^>]*>[^<]*?(?:jQuery\.extend|XF\.extendObject)\(true,\s*XF\.config,\s*\{[^}]{0,200}?\buserId:\s*(\d+),/
    .exec(html)?.[1]
  if (signedIn === 'false' && id === '0') throw new FeedAuthRequiredError()
  if (signedIn !== 'true' || !id || !/^[1-9]\d{0,15}$/.test(id)) throw new Error(`Invalid ${name} account page`)
  return id
}

async function xenForoAccountPage(sessionFetch: typeof fetch, target: URL, name: string): Promise<{ actor: string; html: string }> {
  const response = await sessionFetch(target, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  const html = await response.text()
  if (response.status === 403 && /\bdata-template="login"/.test(html)) xenForoActor(html, name)
  if (!response.ok) throw new Error(`${name} returned HTTP ${response.status}`)
  return { actor: xenForoActor(html, name), html }
}

function xenForoWatched(name: string, watched: string): LocalFeedReader {
  return async ({ page, sessionFetch }) => {
    if (!page || !sessionFetch) throw new Error(`${name} Watched Threads requires a browser session`)
    let target = new URL(watched)
    const origin = target.origin
    let actor: string | undefined
    const items = new Map<string, ParsedFeedItem>()
    for (let number = 1; number <= MAX_FOLLOWING_PAGES; number++) {
      const current = await xenForoAccountPage(sessionFetch, target, name)
      if (actor && current.actor !== actor) throw new FeedAuthRequiredError()
      actor = current.actor
      const parsed = await page.evaluate((html) => {
        const doc = new DOMParser().parseFromString(html, 'text/html')
        const heading = doc.querySelector('h1.p-title-value')?.textContent.trim()
        if (!heading || !/^(?:All )?Watched threads$/i.test(heading)) return null
        const content = doc.querySelector('.p-body-content')
        if (!content) return null
        const rows = [...content.querySelectorAll('.structItem--thread')]
        if (!rows.length && ![...content.querySelectorAll('.blockMessage, .block-body')]
          .some(node => /^You (?:are not|aren't) watching any threads\.?$/i.test(node.textContent.trim()))) return null
        return {
          rows: rows.map((row) => {
            const link = row.querySelector('.structItem-title a[href^="/threads/"]')
            const id = /\bjs-threadListItem-(\d+)\b/.exec(row.className)?.[1]
            const time = row.querySelector('.structItem-startDate time')?.getAttribute('datetime')
            return { href: link?.getAttribute('href'), title: link?.textContent.trim(), id, time }
          }),
          next: content.querySelector('a.pageNav-jump--next')?.getAttribute('href'),
        }
      }, current.html)
      if (!parsed) throw new Error(`Invalid ${name} Watched Threads page`)
      for (const row of parsed.rows) {
        const url = row.href ? URL.parse(row.href, origin) : null
        const path = /^(\/threads\/[^/]+\.([1-9]\d{0,15}))(?:\/|$)/.exec(url?.pathname ?? '')
        if (url?.origin !== origin || url.username || url.password || !path?.[1] || !row.id || path[2] !== row.id || !row.title) {
          throw new Error(`Invalid ${name} watched thread`)
        }
        const time = row.time ? Date.parse(row.time) : NaN
        const publishedAt = Number.isFinite(time) ? new Date(time).toISOString() : undefined
        if (!items.has(row.id)) items.set(row.id, { id: row.id, title: row.title, url: `${origin}${path[1]}/`,
          ...(publishedAt && { publishedAt }) })
      }
      if (!parsed.next || number === MAX_FOLLOWING_PAGES) break
      const next: URL | null = URL.parse(parsed.next, target)
      if (!next || next.origin !== origin || next.username || next.password || next.pathname.replace(/\/$/, '') !== target.pathname.replace(/\/$/, '')
        || next.searchParams.get('page') !== String(number + 1)) throw new Error(`Invalid ${name} watched thread cursor`)
      target = new URL(watched)
      target.searchParams.set('page', String(number + 1))
    }
    return [...items.values()]
  }
}

function xenForoSession(name: string, watched: string) {
  return {
    driver: 'local', browser: true, authentication: 'required', origin: watched,
    authCookies: {
      url: new URL(watched).origin, names: [['xf_session', 'xf_user']],
      verifyActor: async (sessionFetch: typeof fetch) => (await xenForoAccountPage(sessionFetch, new URL(watched), name)).actor,
    },
    args: {}, maxRequests: MAX_FOLLOWING_PAGES,
  } as const
}

function xenForoMemberUrl(href: string, origin: string, tab = false): { url: URL; id: string } | undefined {
  if (!href.startsWith('/') && !href.startsWith('https://')) return
  const url = URL.parse(href, origin)
  if (!url || url.origin !== origin || url.username || url.password || url.search || url.hash) return
  const suffix = /\/recent-content\/?$/
  if (tab && !suffix.test(url.pathname)) return
  const id = XENFORO_MEMBER.exec(tab ? url.pathname.replace(suffix, '') : url.pathname)?.[1]
  if (id) return { url, id }
}

function xenForoPostings(name: string, origin: string): LocalFeedReader {
  return async ({ page, sessionFetch, args }) => {
    if (!page || !sessionFetch) throw new Error(`${name} member Postings requires a browser session`)
    const member = xenForoMemberUrl(typeof args.member === 'string' ? args.member : '', origin)
    if (!member) throw new Error(`Invalid ${name} member profile URL`)
    const profile = await xenForoAccountPage(sessionFetch, member.url, name)
    const href = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      if (doc.documentElement.dataset.template !== 'member_view') return null
      const tab = doc.querySelector('a.tabs-tab#recent-content[role="tab"]')
      return tab?.textContent.trim() === 'Postings' ? tab.getAttribute('href') : null
    }, profile.html)
    const tab = href && xenForoMemberUrl(href, origin, true)
    if (!tab || tab.id !== member.id) throw new Error(`Missing ${name} member Postings tab`)
    const postings = await xenForoAccountPage(sessionFetch, tab.url, name)
    if (postings.actor !== profile.actor) throw new FeedAuthRequiredError()
    const rows = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      if (doc.documentElement.dataset.template !== 'member_recent_content'
        || !doc.querySelector('h1.p-title-value')?.textContent.trim().startsWith('Recent content by ')) return null
      const content = doc.querySelector('.p-body-content')
      if (!content) return null
      const cards = [...content.querySelectorAll('ol.block-body > li.block-row[data-author] .contentRow-main')]
      if (!cards.length && ![...content.querySelectorAll('.blockMessage, .block-row')]
        .some(node => /^No results found\.?$/.test(node.textContent.trim()))) return null
      return cards.map((card) => {
        const link = card.querySelector('.contentRow-title a[href]')
        const author = card.querySelector('.contentRow-minor a.username[data-user-id]')
        return {
          href: link?.getAttribute('href'), title: link?.textContent.trim(),
          author: author?.getAttribute('href'), authorId: author?.getAttribute('data-user-id'),
          time: card.querySelector('.contentRow-minor time')?.getAttribute('datetime'),
          summary: card.querySelector('.contentRow-snippet')?.textContent.trim(),
        }
      })
    }, postings.html)
    if (!rows) throw new Error(`Invalid ${name} member Postings page`)
    const items = new Map<string, ParsedFeedItem>()
    for (const row of rows) {
      const author = row.author && xenForoMemberUrl(row.author, origin)
      if (!author || author.id !== member.id || row.authorId !== member.id) throw new Error(`Invalid ${name} Postings author`)
      const url = row.href ? URL.parse(row.href, origin) : null
      if (!url || url.origin !== origin || url.username || url.password || url.search) throw new Error(`Invalid ${name} Postings link`)
      const thread = /^\/threads\/(?:[^/]+\.)?([1-9]\d{0,15})(?:\/(?:post-([1-9]\d{0,15})|page-[1-9]\d*))?\/?$/.exec(url.pathname)
      const post = /^\/posts\/([1-9]\d{0,15})\/?$/.exec(url.pathname)?.[1]
      if (!thread && !post) {
        if (/^\/profile-posts\/[1-9]\d{0,15}\/?$/.test(url.pathname)) continue
        throw new Error(`Invalid ${name} Postings link`)
      }
      const anchor = /^#post-([1-9]\d{0,15})$/.exec(url.hash)?.[1]
      const postId = post ?? thread?.[2] ?? anchor
      if (!row.title || (url.hash && (!anchor || anchor !== postId))) throw new Error(`Invalid ${name} Postings item`)
      const id = postId ? `post:${postId}` : `thread:${thread?.[1]}`
      const time = row.time ? Date.parse(row.time) : NaN
      const publishedAt = Number.isFinite(time) ? new Date(time).toISOString() : undefined
      if (!items.has(id)) items.set(id, { id, title: row.title, url: url.href,
        ...(publishedAt && { publishedAt }), ...(row.summary && { summary: row.summary }) })
    }
    return [...items.values()]
  }
}

function xenForoPostingsCommand(name: string, origin: string, watched: string) {
  const selectorOrigin = origin.replaceAll('.', '\\.')
  return {
    ...xenForoSession(name, watched),
    input: { kind: 'account', argument: 'member', pattern: `(?:${selectorOrigin})?/members/(?:[^/?#]+\\.)?[1-9]\\d{0,15}/?` },
    parameters: [{ name: 'member', required: true }], read: xenForoPostings(name, origin),
  } as const
}

function lesswrongItem(postValue: unknown, commentValue?: unknown): ParsedFeedItem {
  const post = record(postValue)
  const comment = commentValue === undefined ? undefined : record(commentValue)
  const postId = text(post?._id)
  const title = text(post?.title)
  const item = comment ?? post
  const id = text(item?._id)
  const publishedAt = text(item?.postedAt)
  if (!postId || !DOCUMENT_ID.test(postId) || !title || !id || !DOCUMENT_ID.test(id)
    || !publishedAt || !Number.isFinite(Date.parse(publishedAt))
    || (commentValue !== undefined && comment?.postId !== postId)) {
    throw new Error('Invalid LessWrong Following item')
  }
  const url = new URL(`/posts/${postId}`, LESSWRONG)
  if (comment) url.hash = id
  const body = text(record(item?.contents)?.html)
  return { id, title, url: url.href, publishedAt, ...(body && { content: { text: body, format: 'html' } }) }
}

async function lesswrongQuery(
  sessionFetch: typeof fetch, query: string, variables?: Record<string, string | number | null>,
): Promise<Record<string, unknown>> {
  const response = await sessionFetch(`${LESSWRONG}/graphql`, {
    method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`LessWrong returned HTTP ${response.status}`)
  const payload = record(await response.json())
  const data = record(payload?.data)
  if (!data || (Array.isArray(payload?.errors) && payload.errors.length)) throw new Error('LessWrong rejected the query')
  return data
}

const lesswrongFollowing: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('LessWrong Following requires a browser session')
  const account = await lesswrongQuery(sessionFetch, 'query { currentUser { _id } }')
  if (account.currentUser === null) throw new FeedAuthRequiredError()
  const userId = text(record(account.currentUser)?._id)
  if (!userId || !DOCUMENT_ID.test(userId)) throw new Error('Invalid LessWrong account identity')
  const items = new Map<string, ParsedFeedItem>()
  let cutoff: string | null = null
  let offset = 0
  for (let page = 0; page < MAX_FOLLOWING_PAGES; page++) {
    const data = await lesswrongQuery(sessionFetch, FOLLOWING_QUERY, { limit: PAGE_SIZE, cutoff, offset })
    if (record(data.currentUser)?._id !== userId) throw new FeedAuthRequiredError()
    const feed = record(data.UltraFeedSubscriptions)
    if (!feed || !Array.isArray(feed.results)) throw new Error('Invalid LessWrong Following response')
    for (const result of feed.results) {
      const row = record(result)
      switch (row?.type) {
        case 'feedPost': {
          const item = lesswrongItem(record(row.feedPost)?.post)
          if (!items.has(item.id)) items.set(item.id, item)
          break
        }
        case 'feedCommentThread': {
          const thread = record(row.feedCommentThread)
          if (!thread || !Array.isArray(thread.comments)) throw new Error('Invalid LessWrong Following comment thread')
          for (const comment of thread.comments) {
            const item = lesswrongItem(thread.post, comment)
            if (!items.has(item.id)) items.set(item.id, item)
          }
          break
        }
        case 'feedSubscriptionSuggestions':
        case 'feedMarker':
          break
        default:
          throw new Error('Invalid LessWrong Following result type')
      }
    }
    if (feed.cutoff === null) break
    if (typeof feed.cutoff !== 'string' || !Number.isFinite(Date.parse(feed.cutoff)) || (cutoff && Date.parse(feed.cutoff) >= Date.parse(cutoff))
      || typeof feed.endOffset !== 'number' || !Number.isSafeInteger(feed.endOffset) || feed.endOffset <= offset) {
      throw new Error('Invalid LessWrong Following cursor')
    }
    cutoff = feed.cutoff
    offset = feed.endOffset
  }
  return [...items.values()]
}

const neogafThreads: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  if (!page || !sessionFetch || typeof args.limit !== 'number') throw new Error('NeoGAF RSS requires a browser page')
  const endpoint = `${NEOGAF}/forums/-/index.rss`
  const response = await sessionFetch(endpoint, { headers: { accept: 'application/rss+xml, application/xml, text/xml' } })
  if (!response.ok) throw new Error(`NeoGAF RSS returned HTTP ${response.status}`)
  const body = await response.text()
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(body)) throw new Error('Invalid NeoGAF RSS')
  return page.evaluate(({ body, endpoint, limit }) => {
    const doc = new DOMParser().parseFromString(body, 'application/xml')
    const channel = doc.documentElement.localName === 'rss' ? doc.documentElement.querySelector('channel') : null
    if (!channel || doc.querySelector('parsererror')) throw new Error('Invalid NeoGAF RSS')
    const items = new Map<string, ParsedFeedItem>()
    for (const item of channel.querySelectorAll(':scope > item')) {
      const link = item.querySelector('link')?.textContent.trim()
      const url = link ? URL.parse(link, endpoint) : null
      const id = url && /^\/threads\/(?:[^/]+\.)?([1-9][0-9]*)\/?$/.exec(url.pathname)?.[1]
      const title = item.querySelector('title')?.textContent.trim()
      if (!url || url.origin !== new URL(endpoint).origin || url.username || url.password || !id || !title) {
        throw new Error('Invalid NeoGAF RSS thread')
      }
      if (items.has(id)) continue
      const date = item.querySelector('pubDate')?.textContent.trim()
      const publishedAt = date && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : undefined
      const description = item.querySelector('description')?.textContent.trim()
      const summary = description ? new DOMParser().parseFromString(description, 'text/html').body.textContent.trim() : undefined
      items.set(id, { id, title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary: summary.slice(0, 4096) }) })
      if (items.size >= limit) break
    }
    return [...items.values()]
  }, { body, endpoint, limit: args.limit })
}

const neogafTrending: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('NeoGAF Trending requires a browser page')
  return page.evaluate((origin) => {
    if (location.origin !== origin || location.pathname !== '/') throw new Error('Invalid NeoGAF home page')
    const heading = [...document.querySelectorAll('h2, h3')].find(node => node.textContent.trim() === 'Trending')
    const panel = heading?.closest('.block-container, .block, [data-widget-key]')
    if (!panel) throw new Error('Missing NeoGAF Trending panel')
    const items = new Map<string, ParsedFeedItem>()
    for (const link of panel.querySelectorAll('a[href]')) {
      const url = URL.parse(link.getAttribute('href') ?? '', origin)
      const path = /^(\/threads\/(?:[^/]+\.)?([1-9]\d{0,15}))\/?$/.exec(url?.pathname ?? '')
      if (url?.origin !== origin || url.username || url.password || !path?.[1] || !path[2]) continue
      const label = link.textContent.trim() || link.getAttribute('aria-label')?.trim() || link.getAttribute('title')?.trim()
      if (!label) continue
      const title = /^Thread ['“](.+)['”]$/.exec(label)?.[1] ?? label
      if (!items.has(path[2])) items.set(path[2], { id: path[2], title, url: `${origin}${path[1]}/` })
      if (items.size === 15) break
    }
    if (!items.size) throw new Error('Invalid NeoGAF Trending panel')
    return [...items.values()]
  }, NEOGAF)
}

async function assertFishbowlPublicVerification(page: IPage, target: string): Promise<void> {
  const challenged = await page.evaluate((expected) => {
    const target = new URL(expected)
    if (location.origin !== target.origin || location.pathname !== target.pathname
      || !/^Just a moment[.…]*$/i.test(document.title.trim())) return false
    const orchestration = '/cdn-cgi/challenge-platform/'
    return Array.from(document.scripts).some((script) => {
      if (!script.src) return script.textContent.includes('window._cf_chl_opt')
        && script.textContent.includes(orchestration) && script.textContent.includes('/orchestrate/chl_page/')
      const src = URL.parse(script.src)
      return src?.origin === target.origin && src.pathname.startsWith(orchestration) && src.pathname.includes('/orchestrate/chl_page/')
    })
  }, target)
  if (challenged) throw new FeedPublicVerificationRequiredError()
}

const fishbowlPreview: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Fishbowl requires a browser page')
  const selected = text(args.bowl)
  const bowl = /^(?:https:\/\/www\.fishbowlapp\.com\/bowl\/)?([a-z0-9][a-z0-9-]{0,79})\/?$/.exec(selected ?? '')?.[1]
  if (!bowl) throw new Error('Invalid Fishbowl Bowl selector')
  const bowlPath = `/bowl/${bowl}`
  const items = new Map<string, ParsedFeedItem>()
  for (let index = 1; index <= MAX_FOLLOWING_PAGES; index++) {
    const path = index === 1 ? bowlPath : `${bowlPath}/${index}`
    const target = FISHBOWL + path
    await page.goto(target)
    await assertFishbowlPublicVerification(page, target)
    const result = await page.evaluate(({ origin, path, bowlPath, nextPath }) => {
      if (location.origin !== origin || location.pathname.replace(/\/$/, '') !== path || location.search
        || !document.querySelector('h1')?.textContent.trim()) throw new Error('Invalid Fishbowl Bowl page')
      const cards = new Map<string, ParsedFeedItem>()
      function postPath(link: HTMLAnchorElement): string | undefined {
        const url = URL.parse(link.href)
        if (url?.origin === origin && !url.username && !url.password && /^\/post\/[a-z0-9-]{1,250}\/?$/.test(url.pathname)) {
          return url.pathname.replace(/\/$/, '')
        }
      }
      for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
        const post = postPath(link)
        const excerpt = link.textContent.trim().replace(/\s+/g, ' ')
        if (!post || !excerpt ||
          /^(?:\d+\s*comments?|\d+\s*(?:min|h|d|w|m|y)|(?:a|an|\d+)\s+(?:minute|hour|day|week|month|year)s?(?: ago)?)$/i.test(excerpt)
          || cards.has(post)) continue
        let depth = 0
        for (let row = link.parentElement; row && row !== document.body && depth < 8; row = row.parentElement, depth++) {
          const links = [...row.querySelectorAll<HTMLAnchorElement>('a[href]')]
          if (links.length > 30) break
          if (links.some((candidate) => {
            const candidatePost = postPath(candidate)
            return candidatePost && candidatePost !== post
          })) break
          const sameBowl = links.some((candidate) => {
            const url = URL.parse(candidate.href)
            return url?.origin === origin && url.pathname.replace(/\/$/, '') === bowlPath
          })
          const comments = links.some(candidate => postPath(candidate) === post && /^\d+\s*comments?$/i.test(candidate.textContent.trim()))
          if (sameBowl && comments) {
            const id = post.slice('/post/'.length)
            cards.set(post, { id, title: excerpt.slice(0, 180), url: origin + post, summary: excerpt.slice(0, 512) })
            break
          }
        }
        if (cards.size === 30) break
      }
      const next = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].some((link) => {
        const url = URL.parse(link.href)
        return url?.origin === origin && !url.search && !url.hash && url.pathname.replace(/\/$/, '') === nextPath
      })
      return { items: [...cards.values()], next }
    }, { origin: FISHBOWL, path, bowlPath, nextPath: `${bowlPath}/${index + 1}` })
    if (!result.items.length) throw new Error('Fishbowl Bowl has no readable public preview')
    for (const item of result.items) if (!items.has(item.id)) items.set(item.id, item)
    if (items.size >= 30 || !result.next) break
  }
  return [...items.values()].slice(0, 30)
}

const fishbowlMostCommented: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Fishbowl ranking requires a browser page')
  await assertFishbowlPublicVerification(page, FISHBOWL_RANK)
  return page.evaluate((endpoint) => {
    const target = new URL(endpoint)
    if (location.origin !== target.origin || location.pathname.replace(/\/$/, '') !== target.pathname || location.search) {
      throw new Error('Invalid Fishbowl posts directory')
    }
    let ranked = false
    const items = new Map<string, ParsedFeedItem>()
    for (const node of document.querySelectorAll('h2, a[href]')) {
      if (node.tagName === 'H2') {
        if (ranked) break
        ranked = node.textContent.trim() === 'Most commented'
      }
      if (!ranked || !(node instanceof HTMLAnchorElement)) continue
      const url = URL.parse(node.href)
      const id = url && /^\/post\/([a-z0-9-]{1,250})\/?$/.exec(url.pathname)?.[1]
      const title = node.textContent.trim()
      if (url?.origin !== target.origin || url.username || url.password || !id || !title || items.has(id)) continue
      items.set(id, { id, title, url: `${target.origin}/post/${id}` })
      if (items.size === 30) break
    }
    if (!items.size) throw new Error('Missing Fishbowl Most commented posts')
    return [...items.values()]
  }, FISHBOWL_RANK)
}

const fishbowlPublicPost: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Fishbowl post detail requires a browser page')
  const requested = typeof args.post === 'string' ? URL.parse(args.post) : null
  if (!requested || requested.origin !== FISHBOWL || requested.username || requested.password || requested.search || requested.hash) {
    throw new Error('Invalid Fishbowl post URL')
  }
  const id = new RegExp(`^${FISHBOWL_POST}$`).exec(requested.pathname)?.[1]
  if (!id) throw new Error('Invalid Fishbowl post URL')
  const target = `${FISHBOWL}/post/${id}`
  await page.goto(target)
  await assertFishbowlPublicVerification(page, target)
  return page.evaluate(({ target, id }) => {
    const expected = new URL(target)
    function matches(url: URL | null): boolean {
      return url?.origin === expected.origin && !url.username && !url.password
        && url.pathname.replace(/\/$/, '') === expected.pathname && !url.search && !url.hash
    }
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
      ?? document.querySelector('meta[property="og:url"]')?.getAttribute('content')
    if (!matches(new URL(location.href)) || (canonical && !matches(URL.parse(canonical, target)))) {
      throw new Error('Fishbowl returned a different post page')
    }
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).filter(link =>
      matches(URL.parse(link.href)) && !link.closest('[hidden], [aria-hidden="true"]'))
    const labels = links.map(link => link.innerText.trim().replace(/\s+/g, ' '))
    const heading = document.title.replace(/\s*\|\s*Fishbowl\s*$/i, '').trim()
    const prefix = heading.replace(/(?:\.{2,}|…)$/, '').trimEnd()
    const hasCommentLink = labels.some(label => label && /^\d+\s*comments?$/i.test(label))
    const summary = labels.find(label => label && prefix && label.startsWith(prefix)
      && !/^(?:\d+\s*comments?|\d+\s*(?:min|h|d|w|m|y))$/i.test(label))
    if (!hasCommentLink || !summary || heading === document.title.trim()) throw new Error('Missing Fishbowl public post text')
    return [{ id, title: summary.slice(0, 180), url: target, summary: summary.slice(0, 2048) }]
  }, { target, id })
}

const kofiCreatorPosts: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const creator = new RegExp(`^${KOFI_MEMBER_CREATOR}$`).exec(text(args.creator) ?? '')?.[1]
  if (!creator) throw new Error('Invalid Ko-fi creator')
  const viewer = await kofiAccountPage.verifyActor(page)
  if (!viewer) throw new FeedAuthRequiredError()
  const target = new URL(`/${creator}/posts`, KOFI)
  await page.goto(target.href)
  if (await kofiAccountPage.verifyActor(page) !== viewer) throw new FeedAuthRequiredError()
  const pageId = await page.evaluate(({ origin, path }) => {
    const canonical = URL.parse(document.querySelector('meta[property="og:url"]')?.getAttribute('content') ?? '')
    if (location.origin !== origin || canonical?.origin !== origin || canonical.username || canonical.password
      || location.pathname.toLowerCase() !== path || canonical.pathname.toLowerCase() !== path || canonical.search || canonical.hash
      || document.querySelector('meta[property="og:type"]')?.getAttribute('content') !== 'profile') return null
    const ids = new Set([...document.querySelectorAll('.js-trigger-report-modal[data-reported-content-type="PAGE"]')]
      .map(row => row.getAttribute('data-reported-page-id')))
    const id = ids.values().next().value
    return ids.size === 1 && id && /^[A-Z][A-Z0-9]{7,15}$/.test(id) ? id : null
  }, { origin: KOFI, path: target.pathname.toLowerCase() })
  if (!pageId) throw new Error('Ko-fi creator page ID is unavailable')
  const articles = new Map<string, string>()
  for (let index = 0; index < KOFI_CREATOR_PAGES; index++) {
    const feed = new URL('/Feed/PostTabFeed', KOFI)
    feed.search = new URLSearchParams({ pageIndex: String(index), pageId }).toString()
    const response = await sessionFetch(feed, { headers: { accept: 'text/html' } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`Ko-fi returned HTTP ${response.status}`)
    const posts = await page.evaluate(({ body, origin, owner, postPath }) => {
      const document = new DOMParser().parseFromString(body, 'text/html')
      const rows = [...document.querySelectorAll('.feeditem-unit')]
      if (!rows.length && !document.getElementById('noRecentFeedItems')) throw new Error('Invalid Ko-fi creator Posts response')
      const pattern = new RegExp(`^${postPath}$`)
      const items = rows.flatMap((row) => {
        const report = row.querySelector('.js-trigger-report-modal[data-reported-content-type="FEED_ITEM"]')
        if (report?.getAttribute('data-reported-page-id') !== owner) throw new Error('Ko-fi returned another creator’s update')
        if (report.getAttribute('data-reported-feed-item-type') !== 'User_Added_Post') return []
        const url = URL.parse(row.querySelector('.view-post-link')?.getAttribute('href') ?? '', origin)
        const id = url && pattern.exec(url.pathname)?.[1]
        if (!id || url.origin !== origin || url.username || url.password || url.hash) throw new Error('Invalid Ko-fi post card')
        return [{ id, href: origin + url.pathname }]
      })
      return { items, more: !!document.querySelector('.feed-show-more') }
    }, { body: await response.text(), origin: KOFI, owner: pageId, postPath: KOFI_POST_PATH })
    for (const item of posts.items) {
      if (!articles.has(item.id)) articles.set(item.id, item.href)
    }
    if (!posts.more || articles.size >= KOFI_CREATOR_ARTICLES) break
  }
  const result: ParsedFeedItem[] = []
  for (const [id, href] of [...articles.entries()].slice(0, KOFI_CREATOR_ARTICLES)) {
    result.push(...await readKofiArticle(page, new URL(href), id, { creator: pageId, viewer }))
  }
  if (await kofiAccountPage.verifyActor(page) !== viewer) throw new FeedAuthRequiredError()
  return result
}

function kofiFeedItems(page: IPage): Promise<readonly ParsedFeedItem[]> {
  return page.evaluate(({ origin, postPath }) => {
    const menu = document.querySelector('a.people-you-follow[title="Updates from the creators you follow"]')
    const link = URL.parse(menu?.getAttribute('href') ?? '', origin)
    if (location.origin !== origin || location.pathname.toLowerCase() !== '/feed' || link?.origin !== origin
      || link.pathname.toLowerCase() !== '/feed') throw new Error('Invalid Ko-fi Following feed')
    const rows = [...document.querySelectorAll('.feeditem-unit')]
      .filter(row => !row.closest('[hidden], .hidden, [aria-hidden="true"]'))
    if (!rows.length) throw new Error('Missing Ko-fi Following posts')
    const pattern = new RegExp(`^${postPath}$`)
    const items = new Map<string, ParsedFeedItem>()
    for (const row of rows) {
      const text = row.querySelector('.content-link-text')
      if (!text) continue
      const title = text.querySelector('div')?.textContent.trim()
      if (!title) continue
      for (const link of text.querySelectorAll('a[href], a[onclick]')) {
        const action = /\bwindow\.location\s*=\s*['"]([^'"]+)['"]/.exec(link.getAttribute('onclick') ?? '')?.[1]
        const url = URL.parse(action ?? link.getAttribute('href') ?? '', origin)
        const id = url && pattern.exec(url.pathname)?.[1]
        if (url?.origin !== origin || url.username || url.password || !id || items.has(id)) continue
        items.set(id, { id, title, url: origin + url.pathname })
        break
      }
      if (items.size === 30) break
    }
    return [...items.values()]
  }, { origin: KOFI, postPath: KOFI_POST_PATH })
}

const kofiAccountPage: FeedPageActor = {
  url: KOFI_FOLLOWING,
  async verifyActor(page) {
    return page.evaluate((origin) => {
      if (location.origin !== origin) throw new Error('Invalid Ko-fi account page')
      const scripts = [...document.querySelectorAll('head script:not([src])')]
      for (const script of scripts) {
        const source = script.textContent
        const login = /\bvar isLoggedIn\s*=\s*['"](yes|no)['"]/.exec(source)?.[1]
        if (!login) continue
        if (login === 'no') return null
        const actor = /\bvar distinctId\s*=\s*['"]([A-Za-z0-9_-]{6,128})['"]/.exec(source)?.[1]
        if (actor) return actor
        break
      }
      throw new Error('Invalid Ko-fi account page')
    }, KOFI)
  },
}

const kofiFollowing: LocalFeedReader = ({ page }) => {
  if (!page) throw new Error('Ko-fi Following requires a browser session')
  return kofiFeedItems(page)
}

const kofiPostDetail: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Ko-fi post detail requires a browser page')
  const target = typeof args.post === 'string' ? URL.parse(args.post) : null
  const pattern = new RegExp(`^${KOFI_POST_PATH}$`)
  const id = target && pattern.exec(target.pathname)?.[1]
  if (!target || target.origin !== KOFI || target.username || target.password || target.search || target.hash || !id) {
    throw new Error('Invalid Ko-fi post URL')
  }
  return readKofiArticle(page, target, id)
}

async function readKofiArticle(page: IPage, target: URL, id: string,
  member?: { creator: string; viewer: string },
): Promise<readonly ParsedFeedItem[]> {
  await page.goto(target.href)
  if (member && await kofiAccountPage.verifyActor(page) !== member.viewer) throw new FeedAuthRequiredError()
  return page.evaluate(({ origin, id, postPath, creator }) => {
    const canonical = URL.parse(document.querySelector('meta[property="og:url"]')?.getAttribute('content') ?? '')
    if (location.origin !== origin || canonical?.origin !== origin || canonical.pathname !== location.pathname
      || canonical.username || canonical.password || canonical.search || canonical.hash
      || new RegExp(`^${postPath}$`).exec(canonical.pathname)?.[1] !== id) throw new Error('Invalid Ko-fi post page')
    const article = document.querySelector('#post-container')
    if (creator && article?.querySelector('.js-trigger-report-modal[data-reported-content-type="POST"]')
      ?.getAttribute('data-reported-page-id') !== creator) throw new Error('Ko-fi returned another creator’s post')
    const title = article?.querySelector('.article-title h1')?.textContent.trim()
    const host = article?.querySelector('.article-host')
    const content = host?.shadowRoot?.querySelector('.fr-view.article-body')
    const visible = content?.textContent.trim()
    if (!article || !title || !host || host.closest('[hidden], .hidden, [aria-hidden="true"]')
      || getComputedStyle(host).display === 'none' || !content || !visible) return []
    const featuredImage = URL.parse(article.querySelector('.article-featured-image img')?.getAttribute('src') ?? '', origin)
    if (featuredImage?.pathname.endsWith('/supporteronly.png') || content.querySelector('[onclick*="checkoutApp.initializeDonationFlow"]')) {
      return [{ id, title, url: canonical.href, summary: visible }]
    }
    if (creator) {
      const visibleText = content.cloneNode(true)
      if (!(visibleText instanceof Element)) return []
      for (const node of visibleText.querySelectorAll('script, style, template, [hidden], .hidden, [aria-hidden="true"]')) node.remove()
      for (const node of visibleText.querySelectorAll('br, p, li, blockquote')) node.after('\n')
      const body = visibleText.textContent.trim()
      return body ? [{ id, title, url: canonical.href, content: { text: body, format: 'text' } }] : []
    }
    return [{ id, title, url: canonical.href, content: { text: content.innerHTML, format: 'html' } }]
  }, { origin: KOFI, id, postPath: KOFI_POST_PATH, creator: member?.creator })
}

async function discourseIdentity(sessionFetch: typeof fetch, origin: string): Promise<number> {
  const response = await sessionFetch(`${origin}/session/current.json`, { headers: { accept: 'application/json' } })
  if (response.status === 401 || response.status === 404) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Discourse session returned HTTP ${response.status}`)
  const id = record(record(await response.json())?.current_user)?.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new Error('Invalid Discourse account identity')
  return id
}

const discourseWatched: LocalFeedReader = async ({ instance, sessionFetch }) => {
  if (!instance || !sessionFetch) throw new Error('Discourse watching requires a selected instance session')
  const account = await discourseIdentity(sessionFetch, instance)
  const endpoint = new URL('/latest.json?state=watching', instance)
  const items = new Map<string, ParsedFeedItem>()
  for (let page = 0; page < 2; page++) {
    const response = await sessionFetch(endpoint.href, { headers: { accept: 'application/json' } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`Discourse watched topics returned HTTP ${response.status}`)
    const list = record(record(await response.json())?.topic_list)
    if (!list || !Array.isArray(list.topics)) throw new Error('Invalid Discourse watched topics')
    for (const value of list.topics) {
      const topic = record(value)
      if (!topic) throw new Error('Invalid Discourse topic')
      const title = text(topic.title)
      const id = topic.id
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || !title) throw new Error('Invalid Discourse topic')
      const url = new URL(`/t/${id}`, instance).href
      const publishedAt = text(topic.created_at)
      const summary = text(topic.excerpt)
      if (!items.has(url)) items.set(url, { id: url, title, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) })
    }
    if (page === 1 || !list.more_topics_url) break
    const next: URL | null = typeof list.more_topics_url === 'string' ? URL.parse(list.more_topics_url, instance) : null
    if (!next || next.origin !== instance || next.username || next.password || next.pathname !== '/latest'
      || next.searchParams.get('state') !== 'watching' || next.searchParams.get('page') !== '1') {
      throw new Error('Invalid Discourse watched topics continuation')
    }
    endpoint.searchParams.set('page', '1')
  }
  // The anonymous endpoint ignores the watching filter.
  if (await discourseIdentity(sessionFetch, instance) !== account) throw new FeedAuthRequiredError()
  return [...items.values()]
}

function positiveId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

async function fantiaIdentity(sessionFetch: typeof fetch): Promise<string> {
  const response = await sessionFetch(`${FANTIA}/api/v1/me`, { headers: { accept: 'application/json' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Fantia account returned HTTP ${response.status}`)
  const current = record(record(await response.json())?.current_user)
  const id = positiveId(current?.id)
  if (!id) throw new Error('Invalid Fantia account identity')
  return String(id)
}

async function fantiaHtml(sessionFetch: typeof fetch, url: URL): Promise<string> {
  const response = await sessionFetch(url, { headers: { accept: 'text/html' } })
  const location = response.headers.get('location')
  if (response.status === 401 || (location && URL.parse(location, url)?.href === `${FANTIA}/sessions/signin`)) {
    throw new FeedAuthRequiredError()
  }
  if (!response.ok) throw new Error(`Fantia returned HTTP ${response.status}`)
  return response.text()
}

const fantiaFavorites: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  if (!page || !sessionFetch) throw new Error('Fantia Favorites requires a browser session')
  const view = args.view
  if (view !== 'posts' && view !== 'commissions') throw new Error('Invalid Fantia Favorites tab')
  const actor = await fantiaIdentity(sessionFetch)
  const home = await fantiaHtml(sessionFetch, new URL(FANTIA))
  const favorites = await page.evaluate(({ html, origin }) => {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const urls = new Set<string>()
    for (const link of doc.querySelectorAll('#header-nav a[href]:not([download]):not([data-method])')) {
      const label = link.getAttribute('title')?.trim() || link.textContent.trim()
      if (label !== 'お気に入り' && label !== 'Favorites') continue
      const url = URL.parse(link.getAttribute('href') ?? '', origin)
      if (url?.origin === origin && !url.username && !url.password && !url.hash && url.pathname !== '/') urls.add(url.href)
    }
    return urls.size === 1 ? urls.values().next().value : undefined
  }, { html: home, origin: FANTIA })
  if (!favorites) throw new Error('Missing Fantia Favorites navigation')
  let target: URL = new URL(favorites)
  const items = new Map<string, ParsedFeedItem>()
  let switched = false
  let pages = 0
  while (pages < MAX_FOLLOWING_PAGES) {
    const html = await fantiaHtml(sessionFetch, target)
    const result = await page.evaluate(({ html, href, view }) => {
      const target = new URL(href)
      const doc = new DOMParser().parseFromString(html, 'text/html')
      const heading = [...doc.querySelectorAll('#main :is(h1,h2,h3,h4,.panel-heading,.panel-title)')]
        .find(node => /^(?:お気に入り|Favorites)$/.test(node.textContent.trim()))
      const panel = heading?.closest('.panel, .card') ?? heading?.closest('#main')
      if (!panel) return null
      const expected = view === 'posts' ? /^(?:投稿|Posts)$/ : /^(?:コミッション|Commissions)$/
      const tabs = [...panel.querySelectorAll('a[href], [role="tab"]')]
      const tab = tabs.find(node => expected.test(node.textContent.trim()))
      if (!tab) return null
      function readLink(link: Element): URL | undefined {
        if (link.hasAttribute('download') || link.hasAttribute('data-method')) return
        const href = link.getAttribute('href')
        const url = href ? URL.parse(href, target) : null
        if (url?.origin === target.origin && !url.username && !url.password && !url.hash) return url
      }
      const tabUrl = readLink(tab)
      const currentTab = new URL(target)
      currentTab.searchParams.delete('page')
      const active = !!tab.closest('.active, .is-active, [aria-selected="true"], [aria-current="page"]')
        || tabUrl?.href === currentTab.href
      if (!active) return tabUrl && tabUrl.href !== target.href ? { switchTo: tabUrl.href } : null
      const rows = new Map<string, ParsedFeedItem>()
      for (const link of panel.querySelectorAll('a[href]')) {
        const url = readLink(link)
        const path = url && /^\/(posts|commissions)\/([1-9]\d{0,15})(?:\.html)?\/?$/.exec(url.pathname)
        if (path?.[1] !== view || !path[2] || url?.search) continue
        const title = link.getAttribute('title')?.trim()
          || link.querySelector('h2,h3,h4,h5')?.textContent.trim()
          || link.textContent.trim()
        if (!title) continue
        const id = `${view}:${path[2]}`
        if (!rows.has(id)) rows.set(id, { id, title, url: `${target.origin}/${view}/${path[2]}` })
        if (rows.size === 30) break
      }
      const empty = view === 'posts'
        ? /^(?:お気に入り(?:に登録された|登録した)投稿はありません。?|No favorite posts(?: yet)?\.?)$/
        : /^(?:お気に入り(?:に登録された|登録した)コミッションはありません。?|No favorite commissions(?: yet)?\.?)$/
      if (!rows.size && ![...panel.querySelectorAll('p, .alert, .empty-state')].some(node => empty.test(node.textContent.trim()))) return null
      const next = panel.querySelector('a[rel="next"], .pagination .next a[href]')
      return { items: [...rows.values()], next: next ? readLink(next)?.href : undefined }
    }, { html, href: target.href, view })
    if (!result) throw new Error('Invalid Fantia Favorites page')
    if (result.switchTo) {
      if (switched || pages > 0) throw new Error('Fantia Favorites tab changed')
      switched = true
      target = new URL(result.switchTo)
      continue
    }
    pages++
    for (const item of result.items ?? []) if (!items.has(item.id)) items.set(item.id, item)
    if (!result.next || items.size >= 30 || pages === MAX_FOLLOWING_PAGES) break
    const next: URL = new URL(result.next)
    const pageNumber = Number(next.searchParams.get('page'))
    const currentNumber = Number(target.searchParams.get('page') ?? '1')
    const original = new URL(target)
    original.searchParams.delete('page')
    const withoutPage = new URL(next)
    withoutPage.searchParams.delete('page')
    if (withoutPage.href !== original.href || pageNumber !== currentNumber + 1) throw new Error('Invalid Fantia Favorites cursor')
    target = next
  }
  if (await fantiaIdentity(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()].slice(0, 30)
}

const bearDiscoverSearch: LocalFeedReader = async ({ page, args }) => {
  const query = text(args.query)
  if (!page || !query) throw new Error('Bear Blog search requires a query and a browser page')
  const target = new URL('/discover/search/', BEAR)
  target.searchParams.set('query', query)
  await page.goto(target.href)
  return page.evaluate(({ href, query }) => {
    const target = new URL(href)
    const input = document.querySelector<HTMLInputElement>('main input[name="query"]')
    const list = document.querySelector('main ul.discover-posts')
    if (location.origin !== target.origin || location.pathname !== target.pathname || location.search !== target.search
      || input?.value !== query || !list || document.querySelector('main h1')?.textContent.trim() !== 'Search') {
      throw new Error('Invalid Bear Blog Discover search')
    }
    const items = new Map<string, ParsedFeedItem>()
    const rows = list.querySelectorAll(':scope > li')
    if (!rows.length) throw new Error('Missing Bear Blog search results')
    for (const row of rows) {
      const link = row.querySelector(':scope > div > a[href]')
      if (!link && row.textContent.trim() === '┬┴┬┴┤•ᴥ•ʔ├┬┴┬┴') continue
      const author = row.querySelector(':scope > div > small span a[href]')
      const post = URL.parse(link?.getAttribute('href') ?? '')
      const blog = URL.parse(author?.getAttribute('href') ?? '')
      const title = link?.textContent.trim()
      if (!post || !blog || post.protocol !== 'https:' || post.origin !== blog.origin || post.username || post.password
        || post.port || post.pathname === '/' || post.search || post.hash || !title) throw new Error('Invalid Bear Blog search post')
      items.set(post.href, { id: post.href, title, url: post.href })
    }
    return [...items.values()]
  }, { href: target.href, query })
}

async function nodebbIdentity(sessionFetch: typeof fetch, instance: string): Promise<{ uid: number; slug: string }> {
  const response = await sessionFetch(`${instance}/api/self`, { headers: { accept: 'application/json' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`NodeBB session returned HTTP ${response.status}`)
  const payload = record(await response.json())
  const uid = positiveId(payload?.uid)
  const slug = text(payload?.userslug)
  if (!uid || !slug || slug.length > 128 || slug === '.' || slug === '..' || /[/\\]/.test(slug)) {
    throw new Error('Invalid NodeBB account identity')
  }
  return { uid, slug }
}

const nodebbWatched: LocalFeedReader = async ({ instance, sessionFetch }) => {
  if (!instance || !sessionFetch) throw new Error('NodeBB watching requires a selected instance session')
  const account = await nodebbIdentity(sessionFetch, instance)
  const endpoint = new URL(`/api/user/${encodeURIComponent(account.slug)}/watched`, instance)
  const items = new Map<string, ParsedFeedItem>()
  for (let page = 1; page <= 2; page++) {
    const response = await sessionFetch(endpoint.href, { headers: { accept: 'application/json' } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`NodeBB watched topics returned HTTP ${response.status}`)
    const payload = record(await response.json())
    if (!payload || !Array.isArray(payload.topics)) throw new Error('Invalid NodeBB watched topics')
    if (positiveId(payload.uid) !== account.uid) throw new FeedAuthRequiredError()
    for (const value of payload.topics) {
      const topic = record(value)
      if (topic?.deleted === true || topic?.deleted === 1) continue
      const id = positiveId(topic?.tid)
      if (!id && typeof topic?.tid === 'string' && /^https?:\/\//.test(topic.tid)) continue
      const title = text(topic?.title)
      if (!id || !title) throw new Error('Invalid NodeBB watched topic')
      const url = new URL(`/topic/${id}`, instance).href
      const publishedAt = text(topic?.timestampISO)
      if (!items.has(url)) items.set(url, { id: url, title, url, ...(publishedAt && { publishedAt }) })
    }
    const next = record(record(payload.pagination)?.next)
    if (page === 2 || next?.active !== true) break
    if (next.page !== page + 1) throw new Error('Invalid NodeBB watched topics continuation')
    endpoint.searchParams.set('page', String(next.page))
  }
  const current = await nodebbIdentity(sessionFetch, instance)
  if (current.uid !== account.uid || current.slug !== account.slug) throw new FeedAuthRequiredError()
  return [...items.values()]
}

async function flarumIdentity(sessionFetch: typeof fetch, instance: string): Promise<number> {
  const response = await sessionFetch(`${instance}/following`, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Flarum Following returned HTTP ${response.status}`)
  const bootstrap = /<script\s+id="flarum-json-payload"\s+type="application\/json"\s*>([\s\S]*?)<\/script\s*>/i
    .exec(await response.text())?.[1]
  const account = bootstrap && record(record(JSON.parse(bootstrap))?.session)?.userId
  if (account === 0) throw new FeedAuthRequiredError()
  const id = positiveId(account)
  if (!id) throw new Error('Invalid Flarum account identity')
  return id
}

const flarumFollowing: LocalFeedReader = async ({ instance, sessionFetch }) => {
  if (!instance || !sessionFetch) throw new Error('Flarum Following requires a selected instance session')
  const account = await flarumIdentity(sessionFetch, instance)
  const endpoint = new URL('/api/discussions', instance)
  endpoint.searchParams.set('filter[subscription]', 'following')
  endpoint.searchParams.set('include', 'firstPost')
  endpoint.searchParams.set('page[limit]', String(PAGE_SIZE))
  const items = new Map<string, ParsedFeedItem>()
  for (let page = 0; page < MAX_FOLLOWING_PAGES; page++) {
    const response = await sessionFetch(endpoint.href, { headers: { accept: 'application/vnd.api+json' } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`Flarum Following discussions returned HTTP ${response.status}`)
    const payload = record(await response.json())
    if (!payload || !Array.isArray(payload.data)) throw new Error('Invalid Flarum Following discussions')
    const posts = new Map<string, string>()
    if (Array.isArray(payload.included)) for (const value of payload.included) {
      const post = record(value)
      const id = text(post?.id)
      const html = text(record(post?.attributes)?.contentHtml)
      if (post?.type === 'posts' && id && html) posts.set(id, html)
    }
    for (const value of payload.data) {
      const discussion = record(value)
      const attributes = record(discussion?.attributes)
      const id = text(discussion?.id)
      const title = text(attributes?.title)
      if (discussion?.type !== 'discussions' || !id || !/^[1-9][0-9]*$/.test(id) || !title || attributes?.subscription !== 'follow') {
        throw new Error('Invalid Flarum followed discussion')
      }
      const url = new URL(`/d/${id}`, instance).href
      const firstPost = record(record(record(discussion.relationships)?.firstPost)?.data)
      const postId = text(firstPost?.id)
      const body = firstPost?.type === 'posts' && postId ? posts.get(postId) : undefined
      const publishedAt = text(attributes.createdAt)
      if (!items.has(url)) items.set(url, { id: url, title, url, ...(publishedAt && { publishedAt }),
        ...(body && { content: { text: body, format: 'html' } }) })
    }
    const continuation = record(payload.links)?.next
    if (page + 1 === MAX_FOLLOWING_PAGES || continuation == null) break
    const next: URL | null = typeof continuation === 'string' ? URL.parse(continuation, instance) : null
    const offset = next?.searchParams.get('page[offset]')
    if (!next || next.origin !== instance || next.username || next.password || next.pathname !== endpoint.pathname
      || !offset || !/^[1-9][0-9]*$/.test(offset) || Number(offset) !== PAGE_SIZE) {
      throw new Error('Invalid Flarum Following continuation')
    }
    endpoint.searchParams.set('page[offset]', offset)
  }
  if (await flarumIdentity(sessionFetch, instance) !== account) throw new FeedAuthRequiredError()
  return [...items.values()]
}

async function substackAccount(sessionFetch: typeof fetch): Promise<{ id: number; preference: unknown }> {
  const response = await sessionFetch(`${SUBSTACK}/saved`, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Substack account page returned HTTP ${response.status}`)
  const bootstrap = /<script\b(?=[^>]*\bid="preloads-json")(?=[^>]*\btype="application\/json")[^>]*>([\s\S]*?)<\/script\s*>/i
    .exec(await response.text())?.[1]
  const payload = bootstrap && record(JSON.parse(bootstrap))
  if (!payload) throw new Error('Invalid Substack account page')
  if (payload.user == null) throw new FeedAuthRequiredError()
  const user = record(payload.user)
  const id = positiveId(user?.id)
  if (!id) throw new Error('Invalid Substack account identity')
  return { id, preference: user?.post_notification_preference ?? 'email' }
}

function substackPost(value: unknown): ParsedFeedItem {
  const post = record(value)
  const id = positiveId(post?.id)
  const title = text(post?.title)
  const url = typeof post?.canonical_url === 'string' ? URL.parse(post.canonical_url) : null
  if (!id || !title || url?.protocol !== 'https:' || url.username || url.password || url.port
    || !/^\/p\/[a-z0-9][a-z0-9-]*\/?$/.test(url.pathname)) throw new Error('Invalid Substack post')
  const publishedAt = text(post?.post_date)
  const summary = text(post?.description)
  return { id: String(id), title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
}

function substackReaderItems(payload: Record<string, unknown>): readonly ParsedFeedItem[] {
  if (!Array.isArray(payload.items)) throw new Error('Invalid Substack reader items')
  return payload.items.flatMap((value) => {
    const row = record(value)
    if (row?.type === 'post') return [substackPost(row.post)]
    if (row?.type !== 'comment') return []
    const note = record(row.comment)
    if (record(row.context)?.type !== 'note' || note?.post_id != null) return []
    const id = positiveId(note?.id)
    const handle = text(note?.handle)
    const body = text(note?.body)
    const title = body?.slice(0, 180) ?? text(note?.name)
    if (!id || !handle || !/^[A-Za-z0-9_-]{1,100}$/.test(handle) || !title) throw new Error('Invalid Substack note')
    const url = `${SUBSTACK}/@${handle}/note/c-${id}`
    const publishedAt = text(note?.date)
    return [{ id: `c-${id}`, title, url, ...(publishedAt && { publishedAt }),
      ...(body && { content: { text: body, format: 'text' as const } }) }]
  })
}

function substackInbox(payload: Record<string, unknown>): readonly ParsedFeedItem[] {
  if (!Array.isArray(payload.inboxItems) || !Array.isArray(payload.posts)) throw new Error('Invalid Substack reader inbox')
  const posts = new Map(payload.posts.map(substackPost).map(item => [item.id, item]))
  return payload.inboxItems.flatMap((value) => {
    const row = record(value)
    if (row?.type !== 'post' || row.archived_at) return []
    const id = positiveId(row.post_id)
    const post = id && posts.get(String(id))
    if (!post) throw new Error('Missing Substack inbox post')
    return [post]
  })
}

function substackReader(defaultView?: 'inbox' | 'for-you'): LocalFeedReader {
  return async ({ sessionFetch, args }) => {
    if (!sessionFetch) throw new Error('Substack requires a browser session')
    const view = defaultView ?? args.view
    if (view !== 'inbox' && view !== 'saved' && view !== 'history' && view !== 'for-you') throw new Error('Invalid Substack reader view')
    const account = (await substackAccount(sessionFetch)).id
    const listedItems = view === 'saved' || view === 'for-you'
    const path = view === 'saved' ? '/api/v1/reader/saved?filter=all'
      : view === 'for-you' ? '/api/v1/reader/feed?tab=for-you&type=base&limit=20'
        : `/api/v1/reader/posts?inboxType=${view}&limit=20`
    const endpoint = new URL(path, SUBSTACK)
    const items = new Map<string, ParsedFeedItem>()
    for (let page = 0; page < MAX_FOLLOWING_PAGES; page++) {
      const response = await sessionFetch(endpoint.href, { headers: { accept: 'application/json' } })
      if (response.status === 401) throw new FeedAuthRequiredError()
      if (!response.ok) throw new Error(`Substack reader returned HTTP ${response.status}`)
      const payload = record(await response.json())
      if (!payload) throw new Error('Invalid Substack reader response')
      const posts = listedItems ? substackReaderItems(payload) : substackInbox(payload)
      for (const item of posts) if (!items.has(item.id)) items.set(item.id, item)
      const continuation = listedItems ? payload.nextCursor : payload.more === true ? payload.cursor : null
      if (page + 1 === MAX_FOLLOWING_PAGES || (listedItems && continuation == null) || (!listedItems && payload.more !== true)) break
      const cursor = text(continuation)
      if (!cursor || cursor.length > 1024 || cursor === endpoint.searchParams.get('cursor')) throw new Error('Invalid Substack reader cursor')
      endpoint.searchParams.set('cursor', cursor)
    }
    if ((await substackAccount(sessionFetch)).id !== account) throw new FeedAuthRequiredError()
    return [...items.values()]
  }
}

const substackSession = {
  driver: 'local', browser: true, authentication: 'required', origin: SUBSTACK,
  authCookies: {
    url: SUBSTACK, names: [['substack.sid', 'connect.sid']],
    verifyActor: async (sessionFetch: typeof fetch) => String((await substackAccount(sessionFetch)).id),
  },
  args: {}, maxRequests: 2 + MAX_FOLLOWING_PAGES,
} as const

const SUBSTACK_EMAIL_LIMIT = 15

async function substackSettingsJson(sessionFetch: typeof fetch, path: string): Promise<Record<string, unknown>> {
  const response = await sessionFetch(new URL(path, SUBSTACK), { headers: { accept: 'application/json' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Substack subscription settings returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (!payload) throw new Error('Invalid Substack subscription settings')
  return payload
}

async function substackPublicationEmail(sessionFetch: typeof fetch, publication: number): Promise<boolean> {
  const config = await substackSettingsJson(sessionFetch, `/api/v1/notification_settings/publication/${publication}/delivery/config`)
  if (!Array.isArray(config.content_sections)) throw new Error('Invalid Substack publication delivery settings')
  for (const section of config.content_sections) {
    const subscriptions = record(section)?.sub_sections
    if (!Array.isArray(subscriptions)) throw new Error('Invalid Substack publication delivery section')
    for (const entry of subscriptions) {
      const mediums = record(entry)?.mediums
      if (!Array.isArray(mediums) || !mediums.every(value => typeof value === 'string')) {
        throw new Error('Invalid Substack publication delivery methods')
      }
      if (mediums.includes('email')) return true
    }
  }
  return false
}

const substackEmailSubscriptions: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Substack requires a browser session')
  const account = await substackAccount(sessionFetch)
  if (account.preference !== 'email' && account.preference !== 'all' && account.preference !== 'push') {
    throw new Error('Invalid Substack newsletter delivery preference')
  }
  const overrides = (await substackSettingsJson(sessionFetch, '/api/v1/notification_settings/delivery')).publication_ids_with_overrides ?? []
  if (!Array.isArray(overrides) || !overrides.every(value => positiveId(value) !== undefined)) {
    throw new Error('Invalid Substack publication delivery overrides')
  }
  const overridesByPublication = new Set<number>(overrides)
  const publications = new Map<number, { name: string; subdomain: string }>()
  const subscriptions = new Map<number, boolean>()
  const query = new URLSearchParams()
  for (let page = 0; page < MAX_FOLLOWING_PAGES && subscriptions.size < SUBSTACK_EMAIL_LIMIT; page++) {
    const path = '/api/v1/subscriptions/page_v2'
    const data = await substackSettingsJson(sessionFetch, query.size ? `${path}?${query}` : path)
    if (!Array.isArray(data.publications) || !Array.isArray(data.subscriptions)) throw new Error('Invalid Substack subscriptions')
    for (const value of data.publications) {
      const publication = record(value)
      const id = positiveId(publication?.id)
      const name = text(publication?.name)
      const subdomain = text(publication?.subdomain)
      if (id && name && subdomain && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain)) {
        publications.set(id, { name: name.slice(0, 512), subdomain })
      }
    }
    for (const value of data.subscriptions) {
      const subscription = record(value)
      if (positiveId(subscription?.user_id) !== account.id) throw new FeedAuthRequiredError()
      if (subscription?.membership_state !== 'subscribed' && subscription?.membership_state !== 'free_signup') continue
      const publication = positiveId(subscription.publication_id)
      if (!publication || typeof subscription.email_disabled !== 'boolean') throw new Error('Invalid Substack subscription')
      if (!subscriptions.has(publication)) subscriptions.set(publication, subscription.email_disabled)
      if (subscriptions.size >= SUBSTACK_EMAIL_LIMIT) break
    }
    if (data.nextCursor == null) break
    const cursor = text(data.nextCursor)
    if (!cursor || cursor.length > 1024 || cursor === query.get('cursor')) throw new Error('Invalid Substack subscription cursor')
    query.set('cursor', cursor)
  }
  const items: ParsedFeedItem[] = []
  for (const [id, disabled] of subscriptions) {
    const publication = publications.get(id)
    if (!publication) throw new Error('Missing Substack subscription publication')
    const email = overridesByPublication.has(id) ? await substackPublicationEmail(sessionFetch, id)
      : !disabled && account.preference !== 'push'
    if (email) items.push({ id: String(id), title: publication.name, url: `https://${publication.subdomain}.substack.com/` })
  }
  const verified = await substackAccount(sessionFetch)
  if (verified.id !== account.id || verified.preference !== account.preference) throw new FeedAuthRequiredError()
  return items
}

const mediumSession = {
  driver: 'local', browser: true, authentication: 'required', origin: MEDIUM,
  authCookies: {
    url: MEDIUM, names: ['sid', 'uid'], actorPostPath: MEDIUM_GRAPHQL, actorPostBody: MEDIUM_VIEWER_BODY,
    verifyActor: (sessionFetch: typeof fetch) => mediumIdentity(sessionFetch),
  },
  args: {}, networkOrigins: [MEDIUM], maxRequests: 2 + MAX_FOLLOWING_PAGES,
} as const

/** Platform browser feeds for this forum group. */
export const wave4D09Feeds: readonly OpenCliFeedDescriptor[] = [
  blindFeed,
  ...nineGagFeedDescriptors,
  ...quoraFeedDescriptors,
  defineFeedSource('Patreon', PATREON, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: `${PATREON}/home`,
      authCookies: { url: PATREON, names: ['session_id'], verifyActor: patreonActor },
      args: {}, maxRequests: 2 + MAX_FOLLOWING_PAGES, read: patreonFollowing,
    },
    F5: {
      driver: 'local', browser: true, authentication: 'required', origin: `${PATREON}/home`,
      authCookies: { url: PATREON, names: ['session_id'], verifyActor: patreonActor },
      args: {}, maxRequests: 3 + MAX_FOLLOWING_PAGES, read: patreonCreatorPosts,
      input: { kind: 'account', argument: 'creator', pattern: `https://www\\.patreon\\.com${PATREON_CREATOR_PATH}` },
      parameters: [{ name: 'creator', required: true }],
    },
    F6: {
      driver: 'local', browser: true, authentication: 'required', origin: `${PATREON}/home`,
      authCookies: { url: PATREON, names: ['session_id'], verifyActor: patreonActor },
      args: {}, maxRequests: 2 + MAX_FOLLOWING_PAGES, read: patreonSavedPosts,
    },
  }, { loginUrl: `${PATREON}/login` }),
  defineFeedSource('Gumroad', GUMROAD, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: `${GUMROAD}/discover`,
      authCookies: { url: GUMROAD, names: ['_gumroad_app_session'], verifyActor: gumroadBuyerIdentity },
      args: {}, maxRequests: GUMROAD_FOLLOW_REQUEST_LIMIT, read: gumroadSubscriptionPosts,
    },
  }, { loginUrl: `${GUMROAD}/login` }),
  defineFeedSource('Fishbowl', FISHBOWL, {
    ...fishbowlAccountCommands,
    F3: {
      driver: 'local', browser: true, authentication: 'anonymous', origin: FISHBOWL, args: {},
      input: { kind: 'community', argument: 'bowl', pattern: FISHBOWL_INPUT },
      parameters: [{ name: 'bowl', required: true }], read: fishbowlPreview,
    },
    F4: { driver: 'local', browser: true, authentication: 'anonymous', origin: FISHBOWL_RANK, args: {}, read: fishbowlMostCommented },
  }, {
    loginUrl: 'https://fishbowlapp.com/login',
    publicVerificationUrl: FISHBOWL_RANK,
    detail: { input: 'url', command: {
      driver: 'local', browser: true, authentication: 'anonymous', origin: FISHBOWL, args: {},
      input: { kind: 'url', argument: 'post', pattern: `https://www\\.fishbowlapp\\.com${FISHBOWL_POST}` },
      parameters: [{ name: 'post', required: true }], read: fishbowlPublicPost,
    } },
  }),
  defineFeedSource('Ko-fi', KOFI, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: KOFI_FOLLOWING,
      authPage: kofiAccountPage, args: {}, read: kofiFollowing,
    },
    F5: {
      driver: 'local', browser: true, authentication: 'required', origin: KOFI_FOLLOWING, args: {},
      authPage: kofiAccountPage, networkOrigins: [KOFI], maxRequests: KOFI_CREATOR_PAGES,
      input: { kind: 'account', argument: 'creator', pattern: KOFI_MEMBER_CREATOR },
      parameters: [{ name: 'creator', required: true }], read: kofiCreatorPosts,
    },
  }, {
    loginUrl: `${KOFI}/account/login?ReturnUrl=%2Ffeed`,
    detail: { input: 'url', command: {
      driver: 'local', browser: true, authentication: 'anonymous', origin: KOFI, args: {},
      input: { kind: 'url', argument: 'post', pattern: `https://ko-fi\\.com${KOFI_POST_PATH}` },
      parameters: [{ name: 'post', required: true }], read: kofiPostDetail,
    } },
  }),
  defineFeedSource('Fantia', FANTIA, {
    F6: {
      driver: 'local', browser: true, authentication: 'required', origin: FANTIA,
      authCookies: { url: FANTIA, names: ['_session_id'], verifyActor: fantiaIdentity },
      args: {}, maxRequests: 6, input: { kind: 'query', argument: 'view', pattern: 'posts|commissions' },
      parameters: [{ name: 'view', required: true }], read: fantiaFavorites,
    },
  }, { loginUrl: `${FANTIA}/sessions/signin` }),
  defineFeedSource('Bear Blog', BEAR, {}, {
    search: { flow: 'F4', command: {
      driver: 'local', browser: true, authentication: 'anonymous', origin: BEAR, args: {},
      input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,512}' },
      parameters: [{ name: 'query', required: true }], read: bearDiscoverSearch,
    } },
  }),
  defineFeedSource('Stack Overflow', STACK_OVERFLOW, {
    F6: {
      driver: 'local', browser: true, authentication: 'required', origin: STACK_SAVES_HELP,
      authCookies: { url: STACK_OVERFLOW, names: ['acct'], verifyActor: stackOverflowIdentity },
      inputChoices: { argument: 'view', values: ['favorites', 'history'] },
      parameters: [{ name: 'view' }],
      args: {}, maxRequests: 2 + MAX_FOLLOWING_PAGES, read: stackOverflowSaves,
    },
  }, { loginUrl: `${STACK_OVERFLOW}/users/login` }),
  defineFeedSource('Ghost出版平台', 'https://ghost.org', {
    F4: {
      driver: 'local', browser: true, authentication: 'required',
      instance: { loginPath: '/ghost/', authCookies: ['ghost-admin-api-session'], authCookiesAtLoginPath: true, verifyActor: ghostAdminActor },
      args: {}, maxRequests: 3, read: ghostPopular,
    },
  }),
  defineFeedSource('Medium', MEDIUM, {
    F1: { ...mediumSession, read: mediumReader('recommended') },
    F2: { ...mediumSession, read: mediumReader('following') },
    F6: {
      ...mediumSession, input: { kind: 'query', argument: 'view', pattern: 'saved|history' },
      parameters: [{ name: 'view', required: true }], read: mediumReader(),
    },
  }, { loginUrl: `${MEDIUM}/m/signin` }),
  defineFeedSource('LessWrong', LESSWRONG, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: `${LESSWRONG}/feed`,
      authCookies: { url: LESSWRONG, names: ['loginToken'] },
      args: {}, networkOrigins: [LESSWRONG], maxRequests: 1 + MAX_FOLLOWING_PAGES, read: lesswrongFollowing,
    },
  }, { loginUrl: `${LESSWRONG}/feed` }),
  defineFeedSource('NeoGAF', NEOGAF, {
    F2: { ...xenForoSession('NeoGAF', NEOGAF_WATCHED), read: xenForoWatched('NeoGAF', NEOGAF_WATCHED) },
    F3: {
      driver: 'local', browser: true, authentication: 'anonymous', origin: `${NEOGAF}/forums/`,
      args: {}, parameters: [{ name: 'limit' }], networkOrigins: [NEOGAF], read: neogafThreads,
    },
    F4: { driver: 'local', browser: true, authentication: 'anonymous', origin: NEOGAF, args: {}, read: neogafTrending },
    F5: xenForoPostingsCommand('NeoGAF', NEOGAF, NEOGAF_WATCHED),
  }, { loginUrl: `${NEOGAF}/login/` }),
  defineFeedSource('ResetEra', RESETERA, {
    F2: { ...xenForoSession('ResetEra', RESETERA_WATCHED), read: xenForoWatched('ResetEra', RESETERA_WATCHED) },
    F5: xenForoPostingsCommand('ResetEra', RESETERA, RESETERA_WATCHED),
  }, { loginUrl: `${RESETERA}/login/` }),
  defineFeedSource('Discourse论坛通用', 'https://meta.discourse.org', {
    F2: {
      driver: 'local', browser: true, authentication: 'required',
      instance: { loginPath: '/login', authCookies: ['_t'] },
      args: {}, maxRequests: 4, read: discourseWatched,
    },
  }),
  defineFeedSource('NodeBB论坛通用', 'https://community.nodebb.org', {
    F2: {
      driver: 'local', browser: true, authentication: 'required',
      instance: {
        loginPath: '/login', authCookies: ['express.sid'],
        verifyActor: async (sessionFetch: typeof fetch, instance: string) => String((await nodebbIdentity(sessionFetch, instance)).uid),
      },
      args: {}, maxRequests: 4, read: nodebbWatched,
    },
  }),
  defineFeedSource('Flarum论坛通用', 'https://discuss.flarum.org', {
    F2: {
      driver: 'local', browser: true, authentication: 'required',
      instance: {
        loginPath: '/following', authCookies: ['flarum_session'],
        verifyActor: async (sessionFetch: typeof fetch, instance: string) => String(await flarumIdentity(sessionFetch, instance)),
      },
      args: {}, maxRequests: 2 + MAX_FOLLOWING_PAGES, read: flarumFollowing,
    },
  }),
  defineFeedSource('Substack', SUBSTACK, {
    F1: { ...substackSession, read: substackReader('for-you') },
    F2: { ...substackSession, read: substackReader('inbox') },
    F6: {
      ...substackSession,
      input: { kind: 'query', argument: 'view', pattern: 'saved|history' },
      parameters: [{ name: 'view', required: true }], read: substackReader(),
    },
  }, { loginUrl: `${SUBSTACK}/account/login` }),
  defineFeedSource('Substack邮件订阅', SUBSTACK, {
    F2: { ...substackSession, maxRequests: 3 + MAX_FOLLOWING_PAGES + SUBSTACK_EMAIL_LIMIT, read: substackEmailSubscriptions },
  }, { loginUrl: `${SUBSTACK}/account/login` }),
]
