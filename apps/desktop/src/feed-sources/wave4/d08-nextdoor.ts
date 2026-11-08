/** Verified-neighbor feeds, post search, and retained post detail from Nextdoor. */
import { randomUUID } from 'node:crypto'
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://nextdoor.com'
const HOME = `${ORIGIN}/news_feed/`
const LIMIT = 20
const MAX_JSON_BYTES = 512 * 1024
const HOOD_SLUG = '[a-z0-9][a-z0-9-]{0,80}'
const FOLLOWED_NEIGHBORHOOD = new RegExp(`^https://nextdoor\\.com/neighborhood/(${HOOD_SLUG}?)--(${HOOD_SLUG})--([a-z]{2})/?$`)
const POST_ID = /^post_[1-9][0-9]{0,19}$/
const USER_ID = /^user_[1-9][0-9]{0,19}$/
const PROFILE = /^https:\/\/nextdoor\.com\/profile\/([A-Za-z0-9_-]{1,128})\/?$/
const SHARE_ID = /^[A-Za-z0-9_-]{8,64}$/
const SHARE_PATH = /^\/p\/([A-Za-z0-9_-]{8,64})\/?$/
const QUERY_TEXT = /^(?=[^\r\n]*\S)[^\u0000-\u001f\u007f]{1,160}$/
const VIEWER = 'query PersonalizedFeed { me { user { id isHoodUser } } }'
const POST_FIELDS = `__typename
  ... on FeedItemPost {
    hidden
    post { id shareId subject body createdAt { epochMillis } }
  }`
const PERSONALIZED = `query PersonalizedFeed($mainFeedArgs: MainFeedArgs!) {
  me {
    user { id isHoodUser }
    personalizedFeed(mainFeedArgs: $mainFeedArgs) {
      sortOrder
      feedItems { ${POST_FIELDS} }
    }
  }
}`
const NEIGHBORHOOD_PROFILE = `query NeighborhoodProfile($slug: String!) {
  me { user { id isHoodUser } }
  neighborhood(slug: $slug) { id slug city state isFollowedByMe }
}`
const NEIGHBORHOOD_FEED = `query ContentFromHoodFeed($slug: String!, $input: ContentFromHoodFeedArgs!) {
  me { user { id isHoodUser } }
  neighborhood(slug: $slug) {
    id slug city state isFollowedByMe
    contentFromHoodFeed(contentFromHoodFeedArgs: $input) { feedItems { ${POST_FIELDS} } }
  }
}`
const SEARCH = `query searchPost($postSearchArgs: PostSearchArgs!) {
  me { user { id isHoodUser } }
  searchPostFeed(postSearchArgs: $postSearchArgs) {
    query
    searchResultView {
      __typename
      ... on SearchResultSection {
        type
        searchResultItems { edges { node {
          contentNextdoorId contentType url adFormat title { text } body { text }
        } } }
      }
    }
  }
}`
const DETAIL = `query FeedItem($feedItemId: NextdoorID!) {
  me { user { id isHoodUser } }
  feedItem(feedItemQueryType: POST, feedItemId: $feedItemId) { ${POST_FIELDS} }
}`
const AUTHOR_FEED = `query feedActivity($input: NextdoorID!, $feedArgs: UserActivityFeedArgs!) {
  me { user { id isHoodUser } }
  user(userId: $input) {
    id secureUserId
    userProfileActivities {
      activityFeed(userActivityFeedArgs: $feedArgs) {
        nextPage
        feedItems {
          ${POST_FIELDS}
          ... on FeedItemPost { post { author { ... on UserAuthor { user { id } } } } }
        }
      }
    }
  }
}`

type Data = Record<string, unknown>
type PageResult = { kind: 'auth' | 'unsupported' } | { kind: 'ok'; actor: string; data: Data }
type Operation = {
  name: 'PersonalizedFeed' | 'NeighborhoodProfile' | 'ContentFromHoodFeed' | 'searchPost' | 'FeedItem' | 'feedActivity'
  query: string
  variables?: Data
  actor?: string
}

function object(value: unknown): Data | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

async function readPage(page: Parameters<FeedPageActor['verifyActor']>[0], operation: Operation): Promise<PageResult> {
  return page.evaluate(async ({ origin, operation, maxBytes }): Promise<PageResult> => {
    if (location.origin !== origin) return { kind: 'unsupported' }
    if (/^\/(?:login|signin|join|verify|choose_address|checkpoint)(?:\/|$)/.test(location.pathname)) return { kind: 'auth' }
    if (!/^\/news_feed\/?$/.test(location.pathname) || location.search || location.hash) return { kind: 'unsupported' }
    function record(value: unknown): Data | undefined {
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Data : undefined
    }
    function account() {
      const user = record(record(Reflect.get(globalThis, 'context'))?.userContext)
      if (!user) return undefined
      const id = user.userId
      const neighborhood = user.userNeighborhoodId
      if (user.isNeighborhoodUser !== true || user.isAgencyUser === true || user.isBusinessUser === true
        || user.isNewsPageOwner === true || user.userIsLimitedAccess === true || user.userIsSuspended === true
        || user.userIsLimitedAccessExpired === true || user.userIsIndefiniteLimitedAccess === true
        || (typeof id !== 'string' && !Number.isSafeInteger(id)) || (typeof neighborhood !== 'string' && !Number.isSafeInteger(neighborhood))
        || !/^(?:user_)?[1-9][0-9]{0,19}$/.test(String(id))
        || !/^(?:neighborhood_)?[1-9][0-9]{0,19}$/.test(String(neighborhood))) return null
      return { id: `user_${String(id).replace(/^user_/, '')}`, neighborhood: String(neighborhood) }
    }
    const before = account()
    if (before === null) return { kind: 'auth' }
    if (before === undefined) return { kind: 'unsupported' }
    const actor = `${before.id}/${before.neighborhood}`
    if (operation.actor !== undefined && operation.actor !== actor) return { kind: 'auth' }
    const csrf = /(?:^|;\s*)csrftoken=([A-Za-z0-9_-]{16,256})(?:;|$)/.exec(document.cookie)?.[1]
    if (!csrf) return { kind: 'auth' }

    const response = await fetch(new URL(`/api/gql/${operation.name}`, origin), {
      method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(7000),
      headers: { 'content-type': 'application/json', accept: 'application/json', 'X-CSRFTOKEN': csrf },
      body: JSON.stringify({ operationName: operation.name, query: operation.query, variables: operation.variables ?? {} }),
    })
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel()
      return { kind: 'auth' }
    }
    if (!response.ok || !/^(?:application\/json|application\/graphql-response\+json)(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel()
      return { kind: 'unsupported' }
    }
    const reader = response.body?.getReader()
    if (!reader) return { kind: 'unsupported' }
    let raw = ''
    let bytes = 0
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > maxBytes) return { kind: 'unsupported' }
        raw += decoder.decode(value, { stream: true })
      }
    } finally {
      await reader.cancel()
      reader.releaseLock()
    }
    const payload = record(JSON.parse(raw + decoder.decode()))
    if (payload?.errors != null && (!Array.isArray(payload.errors) || payload.errors.length !== 0)) return { kind: 'unsupported' }
    const data = record(payload?.data)
    const user = record(record(data?.me)?.user)
    const after = account()
    if (location.origin !== origin || !/^\/news_feed\/?$/.test(location.pathname) || location.search || location.hash
      || !after || after.id !== before.id || after.neighborhood !== before.neighborhood
      || user?.id !== before.id || user.isHoodUser !== true) return { kind: 'auth' }
    return data ? { kind: 'ok', actor, data } : { kind: 'unsupported' }
  }, { origin: ORIGIN, operation, maxBytes: MAX_JSON_BYTES })
}

const account: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    const result = await readPage(page, { name: 'PersonalizedFeed', query: VIEWER })
    if (result.kind === 'ok') return result.actor
    if (result.kind === 'auth') return null
    throw new Error('Nextdoor neighbor identity unavailable')
  },
}

function available(result: PageResult): Extract<PageResult, { kind: 'ok' }> {
  if (result.kind === 'auth') throw new FeedAuthRequiredError()
  if (result.kind !== 'ok') throw new Error('Nextdoor account feed is unavailable')
  return result
}

function readPosts(rows: unknown, fullBody = false) {
  if (!Array.isArray(rows)) throw new Error('Invalid Nextdoor feed list')
  const posts = new Map<string, { id: string; title: string; url: string; publishedAt: string; content: string }>()
  for (const value of rows) {
    const row = object(value)
    if (!row) throw new Error('Invalid Nextdoor feed item')
    if (row.__typename !== 'FeedItemPost' || row.hidden === true) continue
    const post = object(row.post)
    if (typeof post?.id !== 'string' || !POST_ID.test(post.id) || typeof post.shareId !== 'string'
      || !SHARE_ID.test(post.shareId) || typeof post.body !== 'string') throw new Error('Invalid Nextdoor feed post')
    const millis = object(post.createdAt)?.epochMillis
    if (typeof millis !== 'string' || !/^[0-9]{1,15}$/.test(millis)) throw new Error('Invalid Nextdoor post date')
    const body = post.body.trim()
    const title = (typeof post.subject === 'string' && post.subject.trim()) || body.split(/\r?\n/, 1)[0] || 'Nextdoor post'
    if (!posts.has(post.id)) posts.set(post.id, { id: post.id, title: title.slice(0, 512),
      url: `${ORIGIN}/p/${post.shareId}/`, publishedAt: new Date(Number(millis)).toISOString(), content: fullBody ? body : body.slice(0, 8192) })
    if (posts.size >= LIMIT) break
  }
  return [...posts.values()]
}

const readRecommended: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Nextdoor feed requires its browser page')
  const { data } = available(await readPage(page, { name: 'PersonalizedFeed', query: PERSONALIZED,
    variables: { mainFeedArgs: { pageSize: LIMIT, nextPage: null, sortOrder: 'FOR_YOU' } } }))
  const feed = object(object(data.me)?.personalizedFeed)
  if (feed?.sortOrder !== 'FOR_YOU') throw new Error('Unexpected Nextdoor recommendation scope')
  return readPosts(feed.feedItems)
}

function followedNeighborhood(value: unknown, slug: string, city: string, state: string): Data {
  const row = object(value)
  if (typeof row?.id !== 'string' || !/^neighborhood_[1-9][0-9]{0,19}$/.test(row.id)
    || row.slug !== slug
    || typeof row.city !== 'string' || row.city.toLowerCase().replaceAll(' ', '-') !== city
    || typeof row.state !== 'string' || row.state.toLowerCase() !== state || row.isFollowedByMe !== true) {
    throw new Error('Selected Nextdoor neighborhood is not followed')
  }
  return row
}

const readFollowing: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Nextdoor feed requires its browser page')
  const selection = typeof args.neighborhood === 'string' ? FOLLOWED_NEIGHBORHOOD.exec(args.neighborhood) : undefined
  if (!selection?.[1] || !selection[2] || !selection[3]) throw new Error('Invalid Nextdoor neighborhood URL')
  const [, slug, city, state] = selection
  const before = available(await readPage(page, { name: 'NeighborhoodProfile', query: NEIGHBORHOOD_PROFILE, variables: { slug } }))
  const followed = followedNeighborhood(before.data.neighborhood, slug, city, state)
  const result = available(await readPage(page, { name: 'ContentFromHoodFeed', query: NEIGHBORHOOD_FEED, actor: before.actor,
    variables: { slug, input: { pageSize: LIMIT, supportedFeatures: { isNMARollupEnabled: true,
      rollupItemTypes: ['LIST_CARD', 'IMAGE_CARD'], rollupTypes: ['CAROUSEL', 'LIST'] } } } }))
  const neighborhood = followedNeighborhood(result.data.neighborhood, slug, city, state)
  if (result.actor !== before.actor) throw new FeedAuthRequiredError()
  if (neighborhood.id !== followed.id) throw new Error('Nextdoor neighborhood changed')
  return readPosts(object(neighborhood.contentFromHoodFeed)?.feedItems)
}

const searchPosts: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new FeedAuthRequiredError()
  const query = args.query
  if (typeof query !== 'string' || !QUERY_TEXT.test(query)) throw new Error('Invalid Nextdoor search query')
  const { data } = available(await readPage(page, { name: 'searchPost', query: SEARCH, variables: {
    postSearchArgs: { query, queryId: randomUUID(), requestId: randomUUID(), searchSessionId: randomUUID(),
      clientContextId: randomUUID(), enableSpellCorrection: false, filters: [] },
  } }))
  const result = object(data.searchPostFeed)
  if (result?.query !== query || !Array.isArray(result.searchResultView)) throw new Error('Invalid Nextdoor post search')
  const items = new Map<string, { id: string; title: string; url?: string; summary?: string }>()
  for (const section of result.searchResultView.map(object)) {
    if (section?.__typename !== 'SearchResultSection' || section.type !== 'POST') continue
    const edges = object(section.searchResultItems)?.edges
    if (!Array.isArray(edges)) throw new Error('Missing Nextdoor post results')
    for (const edge of edges) {
      const node = object(object(edge)?.node)
      if (node?.contentType !== 'POST' || node.adFormat != null) continue
      const id = node.contentNextdoorId
      if (typeof id !== 'string' || !POST_ID.test(id)) throw new Error('Invalid Nextdoor search post identity')
      const candidate = typeof node.url === 'string' ? URL.parse(node.url, ORIGIN) : undefined
      const share = candidate?.origin === ORIGIN && !candidate.username && !candidate.password && SHARE_PATH.exec(candidate.pathname)?.[1]
      const title = object(node.title)?.text
      const body = object(node.body)?.text
      const summary = typeof body === 'string' ? body.trim() : ''
      const heading = (typeof title === 'string' && title.trim()) || summary.split(/\r?\n/, 1)[0] || 'Nextdoor post'
      if (!items.has(id)) items.set(id, { id, title: heading.slice(0, 512),
        ...(share && { url: `${ORIGIN}/p/${share}/` }), ...(summary && { summary: summary.slice(0, 8192) }) })
      if (items.size >= LIMIT) return [...items.values()]
    }
  }
  return [...items.values()]
}

const readDetail: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new FeedAuthRequiredError()
  const id = args.id
  if (typeof id !== 'string' || !POST_ID.test(id)) throw new Error('Invalid Nextdoor post identity')
  const { data } = available(await readPage(page, { name: 'FeedItem', query: DETAIL,
    variables: { feedItemId: id.slice('post_'.length) } }))
  const item = readPosts(data.feedItem == null ? [] : [data.feedItem], true)[0]
  return item?.id === id ? [item] : []
}

const readAuthor: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new FeedAuthRequiredError()
  const selection = args.profile
  const slug = typeof selection === 'string' ? PROFILE.exec(selection)?.[1] : undefined
  if (selection !== 'self' && !slug) throw new Error('Invalid Nextdoor profile URL')
  const { actor } = available(await readPage(page, { name: 'PersonalizedFeed', query: VIEWER }))
  const owner = actor.replace(/\/[\s\S]*$/, '')
  const selected = slug === undefined ? owner : /^[1-9][0-9]{0,19}$/.test(slug) ? `user_${slug}` : `secureUser_${slug}`
  const posts = new Map<string, ReturnType<typeof readPosts>[number]>()
  const cursors = new Set<string>()
  let nextPage: string | undefined
  let profileId: string | undefined
  for (let index = 0; index < 10; index++) {
    const { data } = available(await readPage(page, { name: 'feedActivity', query: AUTHOR_FEED, actor, variables: {
      input: selected, feedArgs: { feedRequestId: randomUUID(), pageSize: 10, ...(nextPage && { nextPage }) },
    } }))
    const user = object(data.user)
    const author = user?.id
    const secureId = user?.secureUserId
    const matchesSecureId = selected.startsWith('secureUser_') && typeof secureId === 'string'
      && secureId.replace(/^secureUser_/, '') === slug
    if (!user || typeof author !== 'string' || !USER_ID.test(author)
      || (selected !== author && !matchesSecureId) || (profileId && profileId !== author)) {
      throw new Error('Nextdoor profile identity did not match')
    }
    profileId = author
    const feed = object(object(user.userProfileActivities)?.activityFeed)
    if (!Array.isArray(feed?.feedItems) || feed.feedItems.length > 10) throw new Error('Invalid Nextdoor profile posts')
    const authored = feed.feedItems.filter((item) => {
      const post = object(object(item)?.post)
      return object(object(post?.author)?.user)?.id === author
    })
    for (const item of readPosts(authored, true)) posts.set(item.id, item)
    if (posts.size >= LIMIT || feed.nextPage === null || feed.nextPage === '') return [...posts.values()].slice(0, LIMIT)
    if (typeof feed.nextPage !== 'string' || feed.nextPage.length > 2048 || cursors.has(feed.nextPage)) {
      throw new Error('Invalid Nextdoor profile posts cursor')
    }
    nextPage = feed.nextPage
    cursors.add(nextPage)
  }
  throw new Error('Nextdoor profile posts exceed the read budget')
}

const neighborCommand = { driver: 'local', browser: true, authentication: 'required', origin: HOME, authPage: account, args: {},
  fields: { content: 'content', contentFormat: 'text' } } as const

/** Use the verified neighbor's native recommendation, followed neighborhood, and post operations. */
export const nextdoorAccountFeed = defineFeedSource('Nextdoor', ORIGIN, {
  F1: { ...neighborCommand, read: readRecommended },
  F2: { ...neighborCommand, parameters: [{ name: 'neighborhood', required: true }], input: { kind: 'community', argument: 'neighborhood',
    pattern: FOLLOWED_NEIGHBORHOOD.source.slice(1, -1) }, read: readFollowing },
  F5: { ...neighborCommand, parameters: [{ name: 'profile', required: true }], input: { kind: 'account', argument: 'profile',
    pattern: `self|${PROFILE.source.slice(1, -1)}` }, read: readAuthor },
}, {
  loginUrl: HOME,
  search: { flow: 'F3', command: { ...neighborCommand, parameters: [{ name: 'query', required: true }],
    input: { kind: 'query', argument: 'query', pattern: QUERY_TEXT.source.slice(1, -1) }, read: searchPosts } },
  detail: { input: 'id', command: { ...neighborCommand, parameters: [{ name: 'id', required: true }],
    input: { kind: 'account', argument: 'id', pattern: POST_ID.source.slice(1, -1) }, read: readDetail } },
})
