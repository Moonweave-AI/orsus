/** Xiaoyuzhou read-only account data through the first-party web login session. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const WEB = 'https://www.xiaoyuzhoufm.com'
const PORTAL = 'https://podcaster.xiaoyuzhoufm.com'
const API = 'https://api.xiaoyuzhoufm.com'
const ID = /^[a-f0-9]{24}$/
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const DETAIL = 'https://www\\.xiaoyuzhoufm\\.com/(?:episode|podcast)/[a-f0-9]{24}'
const SUBSCRIPTION_PAGES = 4
const SUBSCRIPTION_SHOWS = 12
const HISTORY_ITEMS = 15
const fields = { publishedAt: 'publishedAt', summary: 'summary', content: 'content', contentFormat: 'text' } as const

interface Item {
  id: string
  title: string
  url: string
  publishedAt?: string
  summary?: string
  content?: string
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function array(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('Xiaoyuzhou returned an invalid list')
  return value
}

function instant(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : undefined
}

function item(raw: unknown, kind: 'episode' | 'podcast'): Item {
  const row = object(raw)
  const id = text(kind === 'episode' ? row?.eid : row?.pid)
  const title = text(row?.title)
  if (!id || !ID.test(id) || !title) throw new Error('Xiaoyuzhou returned invalid podcast metadata')
  const publishedAt = kind === 'episode' ? instant(row?.pubDate) : instant(row?.latestEpisodePubDate)
  const summary = text(row?.brief) ?? text(row?.description)
  return { id, title, url: `${WEB}/${kind}/${id}`, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
}

async function request(
  sessionFetch: typeof fetch | null | undefined, path: string, params?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const response = await sessionFetch(`${API}${path}`, {
    headers: {
      accept: 'application/json',
      'x-jike-allow-app-token-in-cookie': 'true',
      ...(params && { 'content-type': 'application/json' }),
      ...(path === '/v1/discovery-feed/list' && { 'abtest-info': '{"old_user_discovery_feed":"enable"}' }),
    },
    ...(params && { method: 'POST', body: JSON.stringify(params) }),
  })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Xiaoyuzhou returned HTTP ${response.status}`)
  const payload = object(await response.json())
  if (payload?.code === 401 || payload?.code === 403) throw new FeedAuthRequiredError()
  if (!payload || !('data' in payload) || (payload.code !== undefined && payload.code !== 0 && payload.code !== 200)) {
    throw new Error('Xiaoyuzhou rejected the request')
  }
  return payload
}

const discovery: LocalFeedReader = async ({ sessionFetch }) => {
  const result = await request(sessionFetch, '/v1/discovery-feed/list', { returnAll: 'false', loadMoreKey: 'discoveryTopic' })
  for (const raw of array(result.data)) {
    const block = object(raw)
    if (block?.type !== 'DISCOVERY_COLLECTION') continue
    for (const entry of array(block.data)) {
      const module = object(entry)
      if (module?.moduleType !== 'HPR_MULTI_RECALL' || module.targetType !== 'PODCAST') continue
      const items = new Map<string, Item>()
      for (const target of array(module.target)) {
        const podcast = item(object(target)?.podcast, 'podcast')
        if (!items.has(podcast.id)) items.set(podcast.id, podcast)
      }
      return [...items.values()]
    }
  }
  throw new Error('Xiaoyuzhou returned no personal recommendation module')
}

const subscriptions: LocalFeedReader = async ({ sessionFetch }) => {
  const podcasts = new Map<string, Item>()
  let cursor: Record<string, unknown> | undefined
  const seen = new Set<number>()
  for (let page = 0; page < SUBSCRIPTION_PAGES; page++) {
    const result = await request(sessionFetch, '/v1/subscription/list', {
      limit: '20', sortOrder: 'desc', sortBy: 'subscribedAt', ...(cursor && { loadMoreKey: cursor }),
    })
    const rows = array(result.data)
    for (const raw of rows) {
      const podcast = item(raw, 'podcast')
      if (!podcasts.has(podcast.id)) podcasts.set(podcast.id, podcast)
    }
    if (result.loadMoreKey == null) break
    cursor = object(result.loadMoreKey)
    const skip = cursor?.skip
    if (!rows.length || typeof skip !== 'number' || !Number.isSafeInteger(skip) || skip <= 0 || seen.has(skip)) {
      throw new Error('Xiaoyuzhou returned an invalid subscription continuation')
    }
    seen.add(skip)
  }
  const selected = [...podcasts.values()]
    .sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
    .slice(0, SUBSCRIPTION_SHOWS)
  const items = new Map<string, Item>()
  for (const podcast of selected) {
    for (const episode of await podcastEpisodes(sessionFetch, podcast.id, '3')) {
      if (!items.has(episode.id)) items.set(episode.id, { ...episode, summary: podcast.title })
    }
  }
  return [...items.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

async function podcastEpisodes(sessionFetch: typeof fetch | null | undefined, pid: string, limit: string): Promise<Item[]> {
  const payload = await request(sessionFetch, '/v1/episode/list', { pid, order: 'desc', limit })
  const items = new Map<string, Item>()
  for (const row of array(payload.data)) {
    if (object(row)?.pid !== pid) throw new Error('Xiaoyuzhou returned an episode from a different podcast')
    const episode = item(row, 'episode')
    if (!items.has(episode.id)) items.set(episode.id, episode)
  }
  return [...items.values()]
}

const episodes: LocalFeedReader = ({ args, sessionFetch }) => {
  const pid = text(args.input)?.toLowerCase()
  if (!pid || !ID.test(pid)) throw new Error('Invalid Xiaoyuzhou podcast ID')
  return podcastEpisodes(sessionFetch, pid, '20')
}

const library: LocalFeedReader = async ({ sessionFetch }) => {
  const history = new Map<string, Item>()
  let cursor: string | undefined
  for (let page = 0; page < 2 && history.size < HISTORY_ITEMS; page++) {
    const payload = await request(sessionFetch, '/v1/episode-played/list-history', cursor ? { loadMoreKey: cursor } : {})
    const rows = array(payload.data)
    for (const raw of rows) {
      const entry = item(object(raw)?.episode, 'episode')
      if (!history.has(entry.id)) history.set(entry.id, entry)
      if (history.size === HISTORY_ITEMS) break
    }
    if (payload.loadMoreKey == null || payload.loadMoreKey === '') break
    const next = text(payload.loadMoreKey)
    if (!next || next === cursor || !rows.length) throw new Error('Xiaoyuzhou returned an invalid history continuation')
    cursor = next
  }
  const items: Item[] = []
  if (history.size > 0) {
    const result = await request(sessionFetch, '/v1/playback-progress/list', { eids: [...history.keys()] })
    const progress = new Map<string, string | undefined>()
    for (const raw of array(result.data)) {
      const row = object(raw)
      const id = text(row?.eid)
      if (!id || !history.has(id) || progress.has(id)) throw new Error('Xiaoyuzhou returned invalid playback progress')
      const playedAt = instant(row?.playedAt)
      if (row?.playedAt !== null && !playedAt) throw new Error('Xiaoyuzhou returned an invalid playback time')
      progress.set(id, playedAt)
    }
    for (const [id, episode] of history) {
      if (!progress.has(id)) throw new Error('Xiaoyuzhou omitted playback progress')
      const { publishedAt: _publishedAt, ...metadata } = episode
      const playedAt = progress.get(id)
      items.push({ ...metadata, id: `played:${id}`, summary: '收听历史', ...(playedAt && { publishedAt: playedAt }) })
    }
  }
  const favorites = await request(sessionFetch, '/v1/favorite/list', {})
  const seen = new Set<string>()
  for (const raw of array(favorites.data)) {
    const entry = item(raw, 'episode')
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    items.push({ ...entry, id: `favorite:${entry.id}`, summary: '收藏' })
    if (seen.size === HISTORY_ITEMS) break
  }
  return items
}

const top: LocalFeedReader = async ({ sessionFetch }) => {
  const items: Item[] = []
  for (const [category, name] of [
    ['HOT_EPISODES_IN_24_HOURS', '最热榜'],
    ['SKYROCKET_EPISODES', '锋芒榜'],
    ['NEW_STAR_EPISODES', '新星榜'],
  ]) {
    const payload = await request(sessionFetch, `/v1/top-list/get?category=${category}`)
    const chart = object(payload.data)
    const day = instant(chart?.publishDate)?.slice(0, 10)
    if (!chart || chart.category !== category || !day) throw new Error('Xiaoyuzhou returned an invalid chart')
    const rows = array(chart.items).slice(0, 10)
    for (const [index, raw] of rows.entries()) {
      const episode = item(object(raw)?.item, 'episode')
      items.push({ ...episode, id: `${category}:${episode.id}`, summary: `${name} #${index + 1} · ${day}` })
    }
  }
  return items
}

const search: LocalFeedReader = async ({ args, sessionFetch }) => {
  const keyword = text(args.input)
  if (!keyword || !new RegExp(`^${QUERY}$`).test(keyword)) throw new Error('Invalid Xiaoyuzhou search query')
  const result = await request(sessionFetch, '/v1/search/create', {
    keyword, type: 'ALL', limit: '20', sourcePageName: '4', currentPageName: '4',
  })
  const rows = array(result.data)
  const items = new Map<string, Item>()
  for (const raw of rows) {
    const row = object(raw)
    if (row?.type === 'PODCAST' || row?.type === 'EPISODE') {
      const entry = item(row, row.type === 'PODCAST' ? 'podcast' : 'episode')
      if (!items.has(entry.id)) items.set(entry.id, entry)
    }
  }
  return [...items.values()]
}

const detail: LocalFeedReader = async ({ args, fetch }) => {
  const url = args.input
  if (typeof url !== 'string' || !new RegExp(`^${DETAIL}$`).test(url)) throw new Error('Invalid feed resource')
  const kind = new URL(url).pathname.startsWith('/episode/') ? 'episode' : 'podcast'
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Xiaoyuzhou returned HTTP ${response.status}`)
  const body = await response.text()
  const state = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(body)?.[1]
  const root = object(state ? JSON.parse(state) : undefined)
  const props = object(object(root?.props)?.pageProps)
  const row = object(props?.[kind])
  const entry = item(row, kind)
  if (entry.url !== url) throw new Error('Xiaoyuzhou returned an invalid resource')
  const description = text(row?.description)
  const content = (kind === 'episode' ? text(row?.shownotes) : undefined)
    ?? description?.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const { summary: _summary, ...metadata } = entry
  return [{ ...metadata, ...(content && { content }) }]
}

function accountCommand(read: LocalFeedReader, maxRequests: number): Extract<FeedCommand, { driver: 'local' }> {
  return {
    driver: 'local', browser: true, authentication: 'required', origin: PORTAL,
    authCookies: { url: API, names: ['x-jike-access-token'] },
    args: {}, maxRequests, networkOrigins: [API], fields, read,
  }
}

/** Account recommendations, subscription updates, charts, episodes, library, and item operations. */
export const xiaoyuzhouFeed = defineFeedSource('小宇宙', WEB, {
  F1: accountCommand(discovery, 1),
  F2: accountCommand(subscriptions, SUBSCRIPTION_PAGES + SUBSCRIPTION_SHOWS),
  F4: accountCommand(top, 3),
  F5: {
    ...accountCommand(episodes, 1), parameters: [{ name: 'input', required: true }],
    input: { kind: 'channel', argument: 'input', pattern: '[a-fA-F0-9]{24}' },
  },
  F6: accountCommand(library, 4),
}, {
  loginUrl: PORTAL,
  search: { flow: 'F4', command: {
    ...accountCommand(search, 1), parameters: [{ name: 'input', required: true }],
    input: { kind: 'query', argument: 'input', pattern: QUERY },
  } },
  detail: { input: 'url', command: {
    driver: 'local', browser: false, args: {}, networkOrigins: [WEB], fields: { ...fields, contentFormat: 'html' }, read: detail,
    parameters: [{ name: 'input', required: true }], input: { kind: 'url', argument: 'input', pattern: DETAIL },
  } },
})
