/** First-party Kaggle and Semantic Scholar account feeds. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const KAGGLE = 'https://www.kaggle.com'
const KAGGLE_ID = '/api/i/users.UsersService/GetCurrentUserId'
const KAGGLE_PROFILE = '/api/i/users.ProfileService/GetProfile'
const KAGGLE_FOLLOW = '/api/i/users.ProfileService/ListFollowers'
const KAGGLE_STORIES = '/api/i/newsfeed.NewsfeedWebService/GetStories'
const KAGGLE_STORY_TYPES = {
  POSTED_DATASET: { field: 'dataset', title: 'title', url: 'url', label: 'dataset' },
  PUBLISHED_KERNEL: { field: 'kernel', title: 'name', url: 'url', label: 'notebook' },
  CREATED_TOPIC: { field: 'discussion', title: 'topicName', url: 'topicUrl', label: 'discussion topic' },
} as const
const KAGGLE_BOOKMARK = '/api/i/users.BookmarkService/ListAllBookmarks'
const KAGGLE_RECENT = '/api/i/users.RecentlyViewedService/GetRecentlyViewedItems'
const RECENT_LIMIT = 5
const S2 = 'https://www.semanticscholar.org'
const S2_USER = '/api/1/user'
const S2_LIBRARY = '/api/1/library/entries/all'
const PAGE_SIZE = 20
const MAX_PAGES = 4
const KAGGLE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/
const PAPER_ID = /^[a-f0-9]{40}$/

type Item = { id: string; title: string; url: string; publishedAt?: string; summary: string }

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function positiveId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,17}$/.test(value)) return value
  return undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function date(value: unknown): string | undefined {
  const instant = typeof value === 'number' ? value : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : Number.NaN
  return Number.isFinite(instant) && instant > 0 && instant < 8.64e15 ? new Date(instant).toISOString() : undefined
}

async function accountGet(fetcher: typeof fetch, url: URL, provider: string): Promise<Record<string, unknown>> {
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`${provider} returned HTTP ${response.status}`)
  const payload: unknown = await response.json()
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error(`Invalid ${provider} account response`)
  return record(payload)
}

async function kaggleActor(fetcher: typeof fetch, origin: string): Promise<string> {
  const payload = await accountGet(fetcher, new URL(KAGGLE_ID, origin), 'Kaggle')
  const id = positiveId(payload.userId) ?? positiveId(payload.id)
  if (!id) throw new FeedAuthRequiredError()
  return id
}

async function s2Actor(fetcher: typeof fetch, origin: string): Promise<string> {
  const payload = await accountGet(fetcher, new URL(S2_USER, origin), 'Semantic Scholar')
  const id = positiveId(record(payload.user).id)
  if (!id) throw new FeedAuthRequiredError()
  return id
}

const kaggleAuth = { url: KAGGLE, names: ['ka_sessionid'], verifyActor: kaggleActor }
const semanticAuth = { url: S2, names: ['tid'], verifyActor: s2Actor }

function pageLimit(args: Readonly<Record<string, unknown>>): number {
  return typeof args.limit === 'number' ? Math.min(args.limit, PAGE_SIZE * MAX_PAGES) : PAGE_SIZE
}

function kaggleStoryKind(type: unknown) {
  switch (type) {
    case 'POSTED_DATASET': case 'postedDataset': return KAGGLE_STORY_TYPES.POSTED_DATASET
    case 'PUBLISHED_KERNEL': case 'publishedKernel': return KAGGLE_STORY_TYPES.PUBLISHED_KERNEL
    case 'CREATED_TOPIC': case 'createdTopic': return KAGGLE_STORY_TYPES.CREATED_TOPIC
    default: return undefined
  }
}

async function kaggleFollowedStories(fetcher: typeof fetch, followed: ReadonlyMap<string, Item>, limit: number): Promise<readonly Item[]> {
  const items = new Map<string, Item>()
  for (let page = 1; page <= MAX_PAGES && items.size < limit; page++) {
    const url = new URL(KAGGLE_STORIES, KAGGLE)
    url.search = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) }).toString()
    const payload = await accountGet(fetcher, url, 'Kaggle')
    const { stories } = payload
    if (stories === undefined && !Object.keys(payload).length) break
    if (!Array.isArray(stories) || stories.length > PAGE_SIZE) throw new Error('Invalid Kaggle newsfeed')
    for (const value of stories) {
      const story = record(value)
      const details = record(story.storyInfo)
      const kind = kaggleStoryKind(details.storyType)
      if (!kind) continue
      const owner = record(story.ownerUser)
      const ownerId = positiveId(owner.id)
      if (!ownerId || (story.isFollowingUser !== true && !followed.has(ownerId))) continue
      const data = record(story[kind.field])
      const storyId = positiveId(details.id)
      const title = text(data[kind.title])
      const href = text(data[kind.url])
      const itemUrl = href ? URL.parse(href, KAGGLE) : null
      const publishedAt = date(story.date)
      if (!storyId || !title || !itemUrl || itemUrl.origin !== KAGGLE || itemUrl.username
        || itemUrl.password || itemUrl.pathname === '/') throw new Error('Invalid Kaggle followed content')
      const id = `story:${storyId}`
      items.set(id, {
        id, title, url: KAGGLE + itemUrl.pathname, summary: `Kaggle · followed ${kind.label}`,
        ...(publishedAt && { publishedAt }),
      })
    }
    if (stories.length < PAGE_SIZE) break
  }
  return [...items.values()].slice(0, limit)
}

const kaggleFollowing: LocalFeedReader = async ({ sessionFetch, args }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await kaggleActor(sessionFetch, KAGGLE)
  const profileUrl = new URL(KAGGLE_PROFILE, KAGGLE)
  profileUrl.searchParams.set('userId', actor)
  const profile = await accountGet(sessionFetch, profileUrl, 'Kaggle')
  const count = profile.totalUsersIFollow ?? 0
  if (positiveId(profile.userId) !== actor || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new Error('Invalid Kaggle account following count')
  }
  const limit = Math.min(pageLimit(args), count)
  const items = new Map<string, Item>()
  const cursors = new Set<string>()
  let token: string | undefined
  for (let page = 0; page < MAX_PAGES && items.size < limit; page++) {
    const url = new URL(KAGGLE_FOLLOW, KAGGLE)
    url.search = new URLSearchParams({ userId: actor, userIdType: 'FROM_USER', pageSize: String(PAGE_SIZE), ...(token && { pageToken: token }) }).toString()
    const payload = await accountGet(sessionFetch, url, 'Kaggle')
    const followers = payload.followers
    if (!Array.isArray(followers) || followers.length === 0 || followers.length > PAGE_SIZE) throw new Error('Invalid Kaggle following response')
    for (const value of followers) {
      const user = record(value)
      const id = positiveId(user.id)
      const name = text(user.userName) ?? text(user.username)
      if (!id || !name || !KAGGLE_NAME.test(name)) throw new Error('Invalid Kaggle followed profile')
      items.set(id, { id, title: text(user.displayName) ?? name, url: `${KAGGLE}/${name}`, summary: 'Kaggle · followed users' })
    }
    token = text(payload.nextPageToken)
    if (!token) break
    if (token.length > 1024 || cursors.has(token)) throw new Error('Invalid Kaggle following cursor')
    cursors.add(token)
  }
  const stories = count > 0 ? await kaggleFollowedStories(sessionFetch, items, pageLimit(args)) : []
  if (await kaggleActor(sessionFetch, KAGGLE) !== actor) throw new FeedAuthRequiredError()
  return [...stories, ...[...items.values()].slice(0, limit)]
}

async function kaggleRecent(fetcher: typeof fetch, actor: string): Promise<readonly Item[]> {
  const url = new URL(KAGGLE_RECENT, KAGGLE)
  url.search = new URLSearchParams({ userId: actor, returnedType: 'VIEWED', itemCount: String(RECENT_LIMIT) }).toString()
  const payload = await accountGet(fetcher, url, 'Kaggle')
  const { recentlyViewedItems } = payload
  if (recentlyViewedItems === undefined && !Object.keys(payload).length) return []
  if (!Array.isArray(recentlyViewedItems) || recentlyViewedItems.length > RECENT_LIMIT) throw new Error('Invalid Kaggle recent views')
  return recentlyViewedItems.map((value) => {
    const row = record(value)
    const id = positiveId(row.id)
    const type = text(row.itemType)
    const title = text(row.title)
    const href = text(row.url)
    const itemUrl = href ? URL.parse(href, KAGGLE) : null
    const publishedAt = date(row.mostRecentView)
    if (!id || !type || !/^[A-Za-z][A-Za-z0-9_]{1,55}$/.test(type) || !title || !itemUrl
      || itemUrl.origin !== KAGGLE || itemUrl.username || itemUrl.password || itemUrl.pathname === '/') {
      throw new Error('Invalid Kaggle recently viewed item')
    }
    return {
      id: `viewed:${type.toUpperCase()}:${id}`, title, url: KAGGLE + itemUrl.pathname,
      summary: 'Kaggle · recently viewed', ...(publishedAt && { publishedAt }),
    }
  })
}

const kaggleBookmarksAndHistory: LocalFeedReader = async ({ sessionFetch, args }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await kaggleActor(sessionFetch, KAGGLE)
  const url = new URL(KAGGLE_BOOKMARK, KAGGLE)
  const limit = pageLimit(args)
  url.searchParams.set('itemCount', String(limit))
  const payload = await accountGet(sessionFetch, url, 'Kaggle')
  const { bookmarks } = payload
  if (bookmarks === undefined ? Object.keys(payload).length > 0 : !Array.isArray(bookmarks)) throw new Error('Invalid Kaggle bookmarks')
  const items = new Map<string, Item>()
  const rows: readonly unknown[] = Array.isArray(bookmarks) ? bookmarks : []
  for (const value of rows.slice(0, limit)) {
    const row = record(value)
    const id = positiveId(row.bookmarkedEntityId)
    const type = text(row.bookmarkType)
    const title = text(row.title)
    const href = text(row.url)
    const url = href ? URL.parse(href, KAGGLE) : null
    if (!id || !type || !/^[A-Za-z][A-Za-z0-9_]{1,55}$/.test(type) || !title || !url
      || url.origin !== KAGGLE || url.username || url.password || url.pathname === '/') continue
    const key = `${type}:${id}`
    const publishedAt = date(row.bookmarkedDate)
    items.set(key, { id: key, title, url: url.href, ...(publishedAt && { publishedAt }), summary: 'Kaggle · bookmarks' })
  }
  if (rows.length > 0 && items.size === 0) throw new Error('No readable Kaggle bookmarks')
  for (const item of await kaggleRecent(sessionFetch, actor)) items.set(item.id, item)
  if (await kaggleActor(sessionFetch, KAGGLE) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()]
}

const semanticLibrary: LocalFeedReader = async ({ sessionFetch, args }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await s2Actor(sessionFetch, S2)
  const limit = pageLimit(args)
  const items = new Map<string, Item>()
  for (let page = 1; page <= MAX_PAGES && items.size < limit; page++) {
    const url = new URL(S2_LIBRARY, S2)
    for (const kind of ['AuthorLibraryFolder', 'Library', 'Feed']) url.searchParams.append('entrySourceTypeFilter', kind)
    url.searchParams.set('page', String(page))
    url.searchParams.set('pageSize', String(PAGE_SIZE))
    const { entries } = await accountGet(sessionFetch, url, 'Semantic Scholar')
    if (!Array.isArray(entries) || entries.length > PAGE_SIZE) throw new Error('Invalid Semantic Scholar library')
    for (const value of entries) {
      const row = record(value)
      if (row.status === 'Deleted') continue
      const id = text(row.paperId)
      const title = text(row.paperTitle)
      if (row.status !== 'Created' || !id || !PAPER_ID.test(id) || !title) throw new Error('Invalid Semantic Scholar library paper')
      const publishedAt = date(row.createdAtUtc)
      if (!items.has(id)) items.set(id, { id, title, url: `${S2}/paper/${id}`, ...(publishedAt && { publishedAt }), summary: 'Semantic Scholar · Research Library' })
    }
    if (entries.length < PAGE_SIZE) break
  }
  if (await s2Actor(sessionFetch, S2) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()].slice(0, limit)
}

/** Kaggle's followed users and their posts, saved bookmarks, and recently viewed resources. */
export const kaggleAccountFeeds = defineFeedSource('Kaggle', KAGGLE, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', authCookies: kaggleAuth,
    origin: `${KAGGLE}/newsfeed`, args: {}, parameters: [{ name: 'limit' }], maxRequests: MAX_PAGES * 2 + 3,
    fields: { summary: 'summary', publishedAt: 'publishedAt' }, read: kaggleFollowing,
  },
  F6: {
    driver: 'local', browser: true, authentication: 'required', authCookies: kaggleAuth,
    origin: KAGGLE, args: {}, parameters: [{ name: 'limit' }], maxRequests: 4,
    fields: { summary: 'summary', publishedAt: 'publishedAt' }, read: kaggleBookmarksAndHistory,
  },
}, { loginUrl: `${KAGGLE}/account/login` })

/** The signed-in Semantic Scholar Research Library. */
export const semanticScholarAccountFeeds = defineFeedSource('Semantic Scholar', S2, {
  F6: {
    driver: 'local', browser: true, authentication: 'required', authCookies: semanticAuth,
    origin: `${S2}/me/library/all`, args: {}, parameters: [{ name: 'limit' }], maxRequests: MAX_PAGES + 2,
    fields: { summary: 'summary', publishedAt: 'publishedAt' }, read: semanticLibrary,
  },
}, { loginUrl: `${S2}/me/library/all` })
