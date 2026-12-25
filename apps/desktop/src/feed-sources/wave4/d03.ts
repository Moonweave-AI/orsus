/** Session-backed readers for Chinese publishing and knowledge sources. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { d03PublicDocumentFeeds } from './d03-documents.ts'
import { feishuPublicWikiFeed } from './d03-feishu.ts'
import { flomoFeed } from './d03-flomo.ts'
import { jianshuSearchFeed } from './d03-jianshu.ts'
import { ifanrSearchFeed } from './d03-ifanr.ts'
import { wave4D03PrivateFeeds } from './d03-private.ts'
import { doubanReadFeed } from './d03-public.ts'

const XIMALAYA = 'https://www.ximalaya.com'
const XIMALAYA_PAGE_SIZE = 30
const XIMALAYA_PAGE_LIMIT = 4
const SOUND_PATH = /^\/sound\/([1-9]\d{0,14})\/?$/
const XIMALAYA_AUTH = { url: XIMALAYA, names: ['1&_token'] }

interface Sound {
  id: string
  title: string
  url: string
  publishedAt?: string
}

function sound(id: string, title: string): Sound {
  return { id, title, url: `${XIMALAYA}/sound/${id}` }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function soundId(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const id = String(value)
  return /^[1-9]\d{0,14}$/.test(id) ? id : undefined
}

function subscribedSound(value: Record<string, unknown>): Sound | undefined {
  const { lastUptrackUrl, lastUptrackTitle, lastUptrackAt } = value
  if (!lastUptrackUrl && !lastUptrackTitle) return undefined
  if (typeof lastUptrackUrl !== 'string') throw new Error('Ximalaya subscription update lacks a track link')
  const link = new URL(lastUptrackUrl, XIMALAYA)
  const id = link.origin === XIMALAYA && !link.username && !link.password ? SOUND_PATH.exec(link.pathname)?.[1] : undefined
  if (!id || typeof lastUptrackTitle !== 'string' || !lastUptrackTitle.trim()) throw new Error('Invalid Ximalaya subscription update')
  const publishedAt = typeof lastUptrackAt === 'number' && lastUptrackAt >= 1e12 && lastUptrackAt < 1e13
    ? new Date(lastUptrackAt).toISOString()
    : undefined
  return { ...sound(id, lastUptrackTitle.trim()), ...(publishedAt && { publishedAt }) }
}

function likedSound(value: Record<string, unknown>): Sound {
  const id = soundId(value.trackId)
  const title = typeof value.trackTitle === 'string' ? value.trackTitle.trim() : ''
  if (!id || !title) throw new Error('Invalid Ximalaya liked track')
  return sound(id, title)
}

// The paging fields come from orsus-ximalaya's MIT mySubscriptions and likeTracks.
// The publisher's subscription UI uses lastUptrackUrl for the latest episode.
function ximalayaReader(kind: 'subscriptions' | 'likes'): LocalFeedReader {
  const subscriptions = kind === 'subscriptions'
  const endpoint = subscriptions ? '/revision/my/getSubscriptionSynthesize' : '/revision/my/getLikeTracks'
  const parseSound = subscriptions ? subscribedSound : likedSound
  return async ({ sessionFetch }) => {
    if (!sessionFetch) throw new Error('Ximalaya requires a browser session')
    const sounds = new Map<string, Sound>()
    for (let page = 1; page <= XIMALAYA_PAGE_LIMIT; page++) {
      const url = new URL(endpoint, XIMALAYA)
      url.searchParams.set('pageNum', String(page))
      url.searchParams.set('pageSize', String(XIMALAYA_PAGE_SIZE))
      const response = await sessionFetch(url, { headers: { accept: 'application/json' } })
      if (response.status === 401) throw new FeedAuthRequiredError()
      if (!response.ok) throw new Error(`Ximalaya ${kind} returned HTTP ${response.status}`)
      const payload = record(await response.json())
      if (payload?.ret === 401 || payload?.isNeedLogin === true) throw new FeedAuthRequiredError()
      const data = record(payload?.data)
      const entries = data?.[subscriptions ? 'albumsInfo' : 'tracksList']
      if (payload?.ret !== 200 || !data || !Array.isArray(entries) || entries.length > XIMALAYA_PAGE_SIZE) {
        throw new Error(`Invalid Ximalaya ${kind} list`)
      }
      const responsePage = data[subscriptions ? 'page' : 'pageNum']
      if (responsePage !== undefined && responsePage !== page) throw new Error(`Invalid Ximalaya ${kind} page`)
      for (const entry of entries) {
        const row = record(entry)
        if (!row) throw new Error(`Invalid Ximalaya ${kind} entry`)
        const sound = parseSound(row)
        if (sound && !sounds.has(sound.id)) sounds.set(sound.id, sound)
      }
      const hasMore = !subscriptions && typeof data.hasMore === 'boolean'
        ? data.hasMore
        : typeof data.totalCount === 'number' && page * XIMALAYA_PAGE_SIZE < data.totalCount
      if (!hasMore) break
      if (entries.length === 0) throw new Error(`Missing Ximalaya ${kind} page`)
    }
    return [...sounds.values()]
  }
}

const searchXimalaya: LocalFeedReader = async ({ fetch, args }) => {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query || query.length > 200) throw new Error('Invalid Ximalaya search query')
  const url = new URL('/revision/search', XIMALAYA)
  url.search = new URLSearchParams({
    core: 'track', kw: query, page: '1', rows: '20', spellchecker: 'true', condition: 'relation', device: 'web',
  }).toString()
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Ximalaya search returned HTTP ${response.status}`)
  const payload = record(await response.json())
  const result = record(record(payload?.data)?.result)
  const docs = record(result?.response)?.docs
  if (payload?.ret !== 200 || !Array.isArray(docs)) throw new Error('Invalid Ximalaya search response')
  const found = new Map<string, Sound>()
  for (const entry of docs) {
    const doc = record(entry)
    const id = soundId(doc?.id)
    const title = typeof doc?.title === 'string' ? doc.title.trim() : ''
    if (!id || !title) throw new Error('Invalid Ximalaya search result')
    if (!found.has(id)) found.set(id, sound(id, title))
  }
  return [...found.values()]
}

const readXimalayaDetail: LocalFeedReader = async ({ fetch, args }) => {
  if (typeof args.url !== 'string') throw new Error('Missing Ximalaya item URL')
  const link = new URL(args.url)
  if (link.origin !== XIMALAYA || link.username || link.password) throw new Error('Invalid Ximalaya item URL')
  const track = SOUND_PATH.exec(link.pathname)?.[1]
  const album = /^\/album\/([1-9]\d{0,14})\/?$/.exec(link.pathname)?.[1]
  if (!track && !album) throw new Error('Invalid Ximalaya item URL')
  const url = new URL(track ? '/revision/track/simple' : '/revision/album/v1/simple', XIMALAYA)
  url.search = track ? `trackId=${track}` : `albumId=${album}`
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Ximalaya item returned HTTP ${response.status}`)
  const payload = record(await response.json())
  const data = record(payload?.data)
  const item = record(data?.[track ? 'trackInfo' : 'albumPageMainInfo'])
  const id = soundId(track ? item?.trackId : data?.albumId)
  const title = item?.[track ? 'title' : 'albumTitle']
  if (payload?.ret !== 200 || !id || id !== (track ?? album) || typeof title !== 'string' || !title.trim()) {
    throw new Error('Invalid or inaccessible Ximalaya item')
  }
  const intro = item?.shortIntro
  const summary = typeof intro === 'string'
    ? intro.replace(/<\/(?:p|div)>/gi, ' ').replace(/<[^>]+>/g, '').trim()
    : undefined
  return [{ id, title: title.trim(), url: `${XIMALAYA}/${track ? 'sound' : 'album'}/${id}`, ...(summary && { summary }) }]
}

/** Ximalaya's shared web account and public item operations. */
export const ximalayaColumnFeed = defineFeedSource('喜马拉雅专栏', XIMALAYA, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', authCookies: XIMALAYA_AUTH, origin: XIMALAYA,
    args: {}, maxRequests: XIMALAYA_PAGE_LIMIT, read: ximalayaReader('subscriptions'),
  },
  F6: {
    driver: 'local', browser: true, authentication: 'required', authCookies: XIMALAYA_AUTH, origin: XIMALAYA,
    args: {}, maxRequests: XIMALAYA_PAGE_LIMIT, read: ximalayaReader('likes'),
  },
}, {
  loginUrl: `${XIMALAYA}/my/subscribed`,
  search: {
    flow: 'F5',
    command: {
      driver: 'local', browser: false, args: {}, parameters: [{ name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: '.{1,200}' }, read: searchXimalaya,
    },
  },
  detail: {
    input: 'url',
    command: {
      driver: 'local', browser: false, args: {}, parameters: [{ name: 'url', required: true }],
      input: { kind: 'url', argument: 'url', pattern: 'https://www\\.ximalaya\\.com/(?:sound|album)/[1-9][0-9]{0,14}/?' },
      read: readXimalayaDetail,
    },
  },
})

/** Account feeds and native item operations backed by Desktop. */
export const wave4D03Feeds: readonly OpenCliFeedDescriptor[] = [
  ...wave4D03PrivateFeeds,
  ximalayaColumnFeed,
  doubanReadFeed,
  ifanrSearchFeed,
  jianshuSearchFeed,
  flomoFeed,
  feishuPublicWikiFeed,
  ...d03PublicDocumentFeeds,
]
