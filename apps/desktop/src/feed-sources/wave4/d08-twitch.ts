/** Twitch account streams and recent viewed videos, plus public search and detail. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { list, record, text } from './d01-transport.ts'

const SITE = 'https://www.twitch.tv'
const GQL = 'https://gql.twitch.tv'
const CLIENT = 'kimne78kx3ncx6brgo4mv6wki5h1ko'
const LOGIN = '[A-Za-z0-9_]{1,25}'
const ID = '[1-9][0-9]{0,19}'
const LOGIN_VALUE = new RegExp(`^${LOGIN}$`)
const ID_VALUE = new RegExp(`^${ID}$`)
const VIDEO_PATH = new RegExp(`^/videos/(${ID})$`)
const CHANNEL_PATH = new RegExp(`^/(${LOGIN})/about$`)
const NATIVE_URL = `https://www\\.twitch\\.tv/(?:videos/${ID}|${LOGIN}/about)`
const VIDEO_FIELDS = 'id title description createdAt'
const CHANNEL_FIELDS = 'id login displayName description'
const SEARCH = `query($q: String!) { searchFor(userQuery: $q, platform: "web") {
  videos { items { ${VIDEO_FIELDS} } }
  channels { items { ${CHANNEL_FIELDS} } }
} }`
const FOLLOWING = 'query { currentUser { id followedLiveUsers(first: 20) { edges { node { id login stream { id title createdAt } } } } } }'
const VIEWED = `query { currentUser { id viewedVideos(first: 20) { edges {
  history { updatedAt } node { ${VIDEO_FIELDS} }
} } } }`
const FOLLOWED_CHANNELS = 'query { currentUser { id follows(first: 100) { pageInfo { hasNextPage } edges { node { id login } } } } }'
const CLIP_BATCH = 10
const CLIP = /^[A-Za-z0-9_-]{1,128}$/

async function request(
  fetcher: typeof fetch,
  query: string,
  variables: Record<string, string>,
  token?: string,
): Promise<Record<string, unknown>> {
  const response = await fetcher(`${GQL}/gql`, {
    method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', 'client-id': CLIENT,
      ...(token && { authorization: `OAuth ${token}` }) },
    body: JSON.stringify({ query, variables }),
  })
  if (response.status === 401 && token) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Twitch returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (Array.isArray(payload.errors) && payload.errors.length > 0) throw new Error('Twitch rejected the request')
  return record(payload.data)
}

async function twitchOwner(context: Parameters<LocalFeedReader>[0], query: string): Promise<Record<string, unknown>> {
  if (!context.page) throw new Error('Missing Twitch session')
  const cookies = await context.page.getCookies({ url: SITE })
  const token = cookies.find(cookie => cookie.name === 'auth-token')?.value
  if (!token || !/^[A-Za-z0-9_-]{10,256}$/.test(token)) throw new FeedAuthRequiredError()
  const data = await request(context.fetch, query, {}, token)
  if (data.currentUser === null) throw new FeedAuthRequiredError()
  const owner = record(data.currentUser)
  if (!ID_VALUE.test(text(owner.id))) throw new Error('Missing Twitch account identity')
  return owner
}

const readTwitchFollowing: LocalFeedReader = async (context) => {
  const owner = await twitchOwner(context, FOLLOWING)
  const rows = list(record(owner.followedLiveUsers).edges, 'Twitch Following live channels')
  const seen = new Set<string>()
  return rows.flatMap((value) => {
    const broadcaster = record(record(value).node)
    const login = text(broadcaster.login).toLowerCase()
    const stream = record(broadcaster.stream)
    const id = text(stream.id)
    const title = text(stream.title)
    if (!LOGIN_VALUE.test(login) || !ID_VALUE.test(id) || !title || seen.has(id)) return []
    const timestamp = text(stream.createdAt)
    const publishedAt = Number.isFinite(Date.parse(timestamp)) ? timestamp : undefined
    seen.add(id)
    return [{ id, title, url: `${SITE}/${login}`, ...(publishedAt && { publishedAt }) }]
  }).slice(0, 20)
}

function completeEdges(value: unknown, label: string): readonly unknown[] {
  const connection = record(value)
  if (record(connection.pageInfo).hasNextPage !== false) throw new Error(`${label} exceeds the available collection window`)
  return list(connection.edges, label)
}

const readFollowedClips: LocalFeedReader = async (context) => {
  const owner = await twitchOwner(context, FOLLOWED_CHANNELS)
  const followed = new Map<string, string>()
  const membership = completeEdges(owner.follows, 'Twitch followed channels')
  if (membership.length > 100) throw new Error('Twitch followed channels exceed the available collection window')
  for (const edge of membership) {
    const actor = record(record(edge).node)
    const id = text(actor.id)
    const login = text(actor.login).toLowerCase()
    if (!ID_VALUE.test(id) || !LOGIN_VALUE.test(login) || (followed.has(login) && followed.get(login) !== id)) {
      throw new Error('Invalid Twitch followed channel')
    }
    followed.set(login, id)
  }
  const channels = [...followed]
  const clips = new Map<string, { id: string; title: string; url: string; publishedAt: string }>()
  for (let i = 0; i < channels.length; i += CLIP_BATCH) {
    const batch = channels.slice(i, i + CLIP_BATCH)
    const variables = Object.fromEntries(batch.map(([login], index) => [`login${index}`, login]))
    const args = batch.map((_, index) => `$login${index}: String!`).join(', ')
    const queries = batch.map((_, index) => `channel${index}: user(login: $login${index}) { id clips(first: 100, criteria: { period: LAST_WEEK, sort: VIEWS_DESC }) {
      pageInfo { hasNextPage } edges { node { id slug title createdAt broadcaster { id } } } } }`).join('\n')
    const result = await request(context.fetch, `query(${args}) { ${queries} }`, variables)
    for (const [index, [, channelId]] of batch.entries()) {
      const channel = record(result[`channel${index}`])
      if (channel.id !== channelId) throw new Error('Twitch clips did not match the followed channel')
      for (const edge of completeEdges(channel.clips, 'Twitch followed channel clips')) {
        const clip = record(record(edge).node)
        const id = text(clip.id)
        const slug = text(clip.slug)
        const title = text(clip.title)
        const createdAt = Date.parse(text(clip.createdAt))
        if (record(clip.broadcaster).id !== channelId || !ID_VALUE.test(id) || !CLIP.test(slug)
          || !title || !Number.isFinite(createdAt)) continue
        clips.set(id, { id, title, url: `https://clips.twitch.tv/${slug}`, publishedAt: new Date(createdAt).toISOString() })
      }
    }
  }
  return [...clips.values()]
    .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt) || left.id.localeCompare(right.id)).slice(0, 20)
}

function twitchAccount(read: LocalFeedReader, maxRequests: number): FeedCommand {
  return { driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${SITE}/directory/following/live`,
    authCookies: { url: SITE, names: ['auth-token'] }, networkOrigins: [GQL], maxRequests, read }
}

function video(value: unknown) {
  const row = record(value)
  const id = text(row.id)
  const title = text(row.title)
  if (!ID_VALUE.test(id) || !title) return undefined
  const content = text(row.description)
  const timestamp = text(row.createdAt)
  const publishedAt = Number.isFinite(Date.parse(timestamp)) ? timestamp : undefined
  return { id, title, url: `${SITE}/videos/${id}`, ...(content && { content }), ...(publishedAt && { publishedAt }) }
}

const readTwitchHistory: LocalFeedReader = async (context) => {
  const owner = await twitchOwner(context, VIEWED)
  const edges = list(record(owner.viewedVideos).edges, 'Twitch watched videos')
  const seen = new Set<string>()
  return edges.flatMap((value) => {
    const edge = record(value)
    const item = video(edge.node)
    const watched = Date.parse(text(record(edge.history).updatedAt))
    if (!item || !Number.isFinite(watched) || seen.has(item.id)) return []
    seen.add(item.id)
    return [{ ...item, summary: `Last watched ${new Date(watched).toISOString()}` }]
  }).slice(0, 20)
}

function channel(value: unknown) {
  const row = record(value)
  const id = text(row.id)
  const login = text(row.login).toLowerCase()
  const title = text(row.displayName)
  if (!ID_VALUE.test(id) || !LOGIN_VALUE.test(login) || !title) return undefined
  const content = text(row.description)
  return { id: `channel:${id}`, title, url: `${SITE}/${login}/about`, ...(content && { content }) }
}

const searchTwitch: LocalFeedReader = async ({ args, fetch }) => {
  const q = text(args.query)
  if (!q || q.length > 160) throw new Error('Invalid Twitch query')
  const result = record((await request(fetch, SEARCH, { q })).searchFor)
  const videos = list(record(result.videos).items, 'Twitch search videos')
  const channels = list(record(result.channels).items, 'Twitch search channels')
  const items = new Map<string, NonNullable<ReturnType<typeof video> | ReturnType<typeof channel>>>()
  for (const row of [...videos.slice(0, 10).map(video), ...channels.slice(0, 10).map(channel)]) {
    if (row && !items.has(row.id)) items.set(row.id, row)
  }
  return [...items.values()]
}

const detailTwitch: LocalFeedReader = async ({ args, fetch }) => {
  const url = URL.parse(text(args.url))
  if (!url || url.origin !== SITE || url.username || url.password) throw new Error('Invalid Twitch item URL')
  const id = VIDEO_PATH.exec(url.pathname)?.[1]
  if (id) {
    const data = await request(fetch, `query($id: ID!) { video(id: $id) { ${VIDEO_FIELDS} } }`, { id })
    const item = video(data.video)
    return item?.id === id && item.content ? [item] : []
  }
  const login = CHANNEL_PATH.exec(url.pathname)?.[1]?.toLowerCase()
  if (!login) throw new Error('Invalid Twitch item URL')
  const data = await request(fetch, `query($login: String!) { user(login: $login) { ${CHANNEL_FIELDS} } }`, { login })
  const item = channel(data.user)
  return item?.url === `${SITE}/${login}/about` && item.content ? [item] : []
}

function operation(kind: 'query' | 'url', pattern: string, read: LocalFeedReader): FeedCommand {
  return {
    driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: [GQL], maxRequests: 1,
    input: { kind, argument: kind, pattern }, parameters: [{ name: kind, required: true }], read,
  }
}

/** Signed-in followed streams and recent watched videos, with public channel and video search. */
export const twitchOperations: OpenCliFeedDescriptor = defineFeedSource('Twitch', SITE, {
  F2: twitchAccount(readTwitchFollowing, 1),
  F6: twitchAccount(readTwitchHistory, 1),
}, {
  loginUrl: `${SITE}/login`,
  search: { flow: 'F5', command: operation('query', '(?=[^\\r\\n]*\\S)[^\\x00-\\x1F\\x7F]{1,160}', searchTwitch) },
  detail: { input: 'url', command: operation('url', NATIVE_URL, detailTwitch) },
})

/** The newest clips in the latest-week pages of every channel followed by the signed-in account. */
export const twitchClipsFollowing: OpenCliFeedDescriptor = defineFeedSource('Twitch Clips', SITE, {
  F2: twitchAccount(readFollowedClips, 11),
}, { loginUrl: `${SITE}/login` })
