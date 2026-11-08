/** Public social and video reads for wave 4 group d08. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { nostrFollowing } from '../../routes/nostr-native.ts'
import { inputSources as wave1VideoInputs } from '../wave1/a18.ts'
import { inputSources as nicoInputs } from '../wave2/b04.ts'
import { bitchuteNativeDetail, bitchuteNativeSearch } from '../wave2/b08.ts'
import { bilibiliIntlAuthor, bilibiliIntlDetail, bilibiliIntlSearch } from './d08-bili.ts'
import { blueskyCustomFeed } from './d08-bluesky.ts'
import { linkedinTopContent } from './d08-linkedin-top.ts'
import { okAuthor, okDetail, okSearch } from './d08-ok.ts'
import { facebookPageVideos, facebookPopularVideos, facebookWatchDetail, lemonDetail, plexDetail, plexSearch, plexShowUpdates, plurkAuthor, plurkDetail, plurkSearch, threadsAuthor, threadsDetail, threadsSearch, tiktokLiveAuthor, tiktokLiveDetail, tiktokLiveSearch } from './d08-public.ts'
import { snapchatPublicInputs, snapchatSpotlightDetail, snapchatSpotlightSearch } from './d08-snap.ts'
import { nextdoorPublicDetail, nextdoorPublicInputs } from './d08-nextdoor-public.ts'

const GETTR_API = 'https://api.gettr.com'
const ODYSEE_CLAIMS = 'https://api.na-backend.odysee.com/api/v1/proxy?m=claim_search'
const CLAIM_ID = /^[0-9a-f]{40}$/
const PEERTUBE_SEARCH = 'https://framatube.org/api/v1/search/videos'
const GETTR_USER = /^[A-Za-z0-9_]{2,32}$/
const GETTR_POST = /^p[a-z0-9]{1,31}$/
const PEERTUBE_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const BLUESKY_POST = /^at:\/\/(did:[a-z][a-z0-9]{0,15}:[A-Za-z0-9._:%-]{1,256})\/app\.bsky\.feed\.post\/([A-Za-z0-9._~:-]{1,128})$/
const NICO_VIDEO = /^[a-z]{2}\d{1,12}$/
const VIMEO_VIDEO = /^\d{1,12}$/
const DAILYMOTION = 'https://www.dailymotion.com'
const DAILYMOTION_API = 'https://api.dailymotion.com'
const DAILYMOTION_VIDEO = /^x[a-z0-9]{1,20}$/
const FACEBOOK_WATCH = 'https://www.facebook.com/watch/'

/** First-party fixed video feeds for wave 4 group d08. */
export const wave4D08Routes: readonly FeedRoute[] = [
  {
    sourceName: 'Facebook Watch', flow: 'F4', url: FACEBOOK_WATCH,
    read: {
      origins: ['https://www.facebook.com'], maxRequests: 1,
      async collect(fetcher) {
        const response = await fetcher(FACEBOOK_WATCH, { headers: { accept: 'text/html' } })
        if (!response.ok) throw new Error(`Facebook Watch returned HTTP ${response.status}`)
        return facebookPopularVideos(await response.text())
      },
    },
  },
]

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function gettrDate(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1e12 || value >= 1e13) return undefined
  return new Date(value).toISOString()
}

function gettrAuthorPosts(body: string, user: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const result = record(payload?.result)
  const timeline = record(result?.data)
  const posts = record(record(result?.aux)?.post)
  if (payload?.rc !== 'OK' || timeline?._id !== `ufd_${user}` || !Array.isArray(timeline.list)) {
    throw new Error('Invalid GETTR author timeline')
  }
  if (timeline.list.length > 0 && !posts) throw new Error('Missing GETTR timeline posts')
  const seen = new Set<string>()
  return timeline.list.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const activity = record(row?.activity)
    const id = text(activity?.pstid)
    if (!id || !GETTR_POST.test(id) || seen.has(id) || row?.receiver_id !== user || activity?.src_id !== user
      || activity.tgt_type !== 'post' || activity.tgt_id !== id || row.action !== activity.action
      || (row.action !== 'pub_pst' && row.action !== 'shares_pst')) return []
    const post = record(posts?.[id])
    const author = text(post?.uid)
    if (!post || post._id !== id || !author || !GETTR_USER.test(author) || author !== activity.uid
      || (row.action === 'pub_pst' && author !== user)) return []
    const body = text(post.txt)
    const title = body?.split(/\r?\n/, 1)[0] ?? `@${author}`
    const publishedAt = gettrDate(row.cdate)
    seen.add(id)
    return [{
      id, title, url: `https://gettr.com/post/${id}`, ...(publishedAt && { publishedAt }),
      ...(body && { content: { text: body, format: 'text' } }),
    }]
  })
}

function peerTubeVideos(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (!Array.isArray(payload?.data) || typeof payload.total !== 'number') throw new Error('Invalid PeerTube search results')
  return payload.data.flatMap((value): ParsedFeedItem[] => {
    const video = record(value)
    const id = text(video?.uuid)
    const title = text(video?.name)
    const page = text(video?.url)
    const url = page && URL.parse(page)
    if (!id || !PEERTUBE_UUID.test(id) || !title || !url || url.protocol !== 'https:' || url.port || url.username || url.password
      || url.pathname !== `/videos/watch/${id}`) return []
    const summary = text(video?.description)
    const publishedAt = text(video?.publishedAt)
    return [{ id, title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function nicoDescriptions(body: string, parse: (body: string) => readonly ParsedFeedItem[]): readonly ParsedFeedItem[] {
  const items = parse(body)
  const data = record(JSON.parse(body))?.data
  if (!Array.isArray(data)) throw new Error('Invalid Niconico search results')
  const descriptions = new Map<string, string>()
  for (const value of data) {
    const row = record(value)
    const description = text(row?.description)
    if (typeof row?.contentId === 'string' && description) descriptions.set(row.contentId, description)
  }
  return items.map((item) => {
    const description = descriptions.get(item.id)
    return description ? { ...item, content: { text: description, format: 'html' } } : item
  })
}

function vimeoId(item: { id: string; url?: string }): string | undefined {
  if (!item.url) return VIMEO_VIDEO.test(item.id) ? item.id : undefined
  const url = URL.parse(item.url)
  if (!url || (url.origin !== 'https://vimeo.com' && url.origin !== 'https://www.vimeo.com')) return undefined
  const id = /^\/(?:channels\/[\w-]+\/|groups\/[\w-]+\/videos\/|album\/\d+\/video\/)?(\d{1,12})\/?$/.exec(url.pathname)?.[1]
  return id && (!VIMEO_VIDEO.test(item.id) || item.id === id) ? id : undefined
}

const nico = nicoInputs.get('Niconico')
if (!nico?.parse) throw new Error('Missing existing Niconico search route')
const nicoSearch = nico.parse
const dailymotionSearch = wave1VideoInputs.get('Dailymotion')?.parse
if (!dailymotionSearch) throw new Error('Missing existing Dailymotion video parser')

/** Resource-selected feeds and native search reads. */
export const wave4D08Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Bluesky', blueskyCustomFeed],
  ['LinkedIn', linkedinTopContent],
  ['Nostr', nostrFollowing],
  ['Snapchat', snapchatPublicInputs],
  ['Threads', threadsAuthor],
  ['TikTok Live', tiktokLiveAuthor],
  ['Odnoklassniki', okAuthor],
  ['Plurk', plurkAuthor],
  ['Facebook Watch', facebookPageVideos],
  ['Plex Discover', plexShowUpdates],
  ['Bilibili海外站', bilibiliIntlAuthor],
  ['GETTR', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: GETTR_API,
    resolve(input, flow) {
      const user = input.toLowerCase()
      if (flow !== 'F5' || !GETTR_USER.test(user)) return undefined
      return new URL(`/u/user/${user}/posts?offset=0&max=20&dir=fwd&incl=posts&fp=f_uo`, GETTR_API)
    },
    async readFixed(url, fetcher) {
      const response = await fetcher(url)
      if (!response.ok) throw new Error('GETTR resource unavailable')
      const author = /^\/u\/user\/([a-z0-9_]{2,32})\/posts$/.exec(url.pathname)?.[1]
      if (!author) throw new Error('Invalid GETTR author resource')
      return gettrAuthorPosts(await response.text(), author)
    },
  }],
  ['PeerTube', {
    input: 'query', flows: ['F3'], format: 'json', fixedOrigin: 'https://framatube.org',
    nativeSearch: ['F3'],
    resolve(input, flow) {
      if (flow !== 'F3' || !input.trim() || input.length > 200) return undefined
      const url = new URL(PEERTUBE_SEARCH)
      url.searchParams.set('search', input)
      url.searchParams.set('count', '20')
      return url
    },
    parse: peerTubeVideos,
  }],
  ['Niconico', {
    ...nico,
    nativeSearch: ['F3'],
    resolve(input, flow) {
      const url = nico.resolve(input, flow)
      url?.searchParams.set('fields', 'contentId,title,startTime,description')
      return url
    },
    parse: body => nicoDescriptions(body, nicoSearch),
  }],
])

/** Public query routes for social posts and user-uploaded videos. */
export const wave4D08Search: readonly NativeFeedSearchRoute[] = [bitchuteNativeSearch, plexSearch, plurkSearch,
  threadsSearch, okSearch, snapchatSpotlightSearch, tiktokLiveSearch, {
    sourceName: 'GETTR',
    flow: 'F5',
    resolve: () => new URL('/u/search/v2/post', GETTR_API),
    postJson: query => JSON.stringify({ content: { q: query, offset: 0, max: 20, incl: 'posts' } }),
    parse(body, query) {
      const phrase = query?.trim().normalize('NFKC').toLowerCase()
      if (!phrase) throw new Error('Missing GETTR search query')
      const payload = record(JSON.parse(body))
      const result = record(payload?.result)
      const timeline = record(result?.data)
      const posts = record(record(result?.aux)?.post)
      if (payload?.rc !== 'OK' || timeline?._t !== 'pstfd' || !Array.isArray(timeline.list) || (!posts && timeline.list.length)) {
        throw new Error('Invalid GETTR post search')
      }
      const items = new Map<string, ParsedFeedItem>()
      for (const value of timeline.list) {
        const row = record(value)
        const activity = record(row?.activity)
        const id = text(activity?.pstid)
        if (!id || !GETTR_POST.test(id) || activity?.tgt_type !== 'post' || activity.tgt_id !== id || items.has(id)) continue
        const post = record(posts?.[id])
        const author = text(post?.uid)
        if (!post || post._id !== id || !author || !GETTR_USER.test(author) || author !== activity.uid || post.private === true) continue
        const content = text(post.txt)
        // GETTR also returns approximate matches; this route keeps explicit text matches.
        if (!content?.normalize('NFKC').toLowerCase().includes(phrase)) continue
        const publishedAt = gettrDate(post.cdate)
        items.set(id, { id, title: content.split(/\r?\n/, 1).join('').slice(0, 512), url: `https://gettr.com/post/${id}`,
          content: { text: content, format: 'text' }, ...(publishedAt && { publishedAt }) })
        if (items.size === 20) break
      }
      return [...items.values()]
    },
  }, {
    sourceName: 'Odysee',
    flow: 'F5',
    resolve(query) {
      const url = new URL('https://lighthouse.odysee.tv/search')
      url.searchParams.set('s', query)
      url.searchParams.set('size', '20')
      return url
    },
    parse(body) {
      const matches: unknown = JSON.parse(body)
      if (!Array.isArray(matches)) throw new Error('Invalid Odysee search results')
      const seen = new Set<string>()
      return matches.flatMap((value) => {
        const match = record(value)
        const id = text(match?.claimId)
        const name = text(match?.name)
        if (!id || !CLAIM_ID.test(id) || !name || name.length > 200 || /[#%/:?\\\s]/.test(name) || seen.has(id)) return []
        seen.add(id)
        const slug = name.startsWith('@') ? '@' + encodeURIComponent(name.slice(1)) : encodeURIComponent(name)
        return [{ id, title: name, url: `https://odysee.com/${slug}:${id}` }]
      }).slice(0, 20)
    },
  }, {
    sourceName: 'Bluesky',
    flow: 'F5',
    resolve(query) {
      const url = new URL('https://api.bsky.app/xrpc/app.bsky.feed.searchPosts')
      url.searchParams.set('q', query)
      url.searchParams.set('limit', '20')
      return url
    },
    parse(body) {
      const posts = record(JSON.parse(body))?.posts
      if (!Array.isArray(posts)) throw new Error('Invalid Bluesky search results')
      const seen = new Set<string>()
      return posts.flatMap((value): ParsedFeedItem[] => {
        const post = record(value)
        const id = text(post?.uri)
        const match = id && BLUESKY_POST.exec(id)
        const postRecord = record(post?.record)
        const content = text(postRecord?.text)
        if (!id || !match?.[2] || !content || postRecord?.$type !== 'app.bsky.feed.post' || seen.has(id)) return []
        seen.add(id)
        const publishedAt = text(postRecord.createdAt)
        return [{
          id, title: content.split(/\r?\n/, 1).join(''),
          url: `https://bsky.app/profile/${match[1]}/post/${encodeURIComponent(match[2])}`,
          content: { text: content, format: 'text' }, ...(publishedAt && { publishedAt }),
        }]
      }).slice(0, 20)
    },
  }, {
    sourceName: 'Dailymotion',
    flow: 'F5',
    resolve(query) {
      const url = new URL('/videos', DAILYMOTION_API)
      url.search = new URLSearchParams({ search: query, limit: '20', fields: 'id,title,description,url,created_time' }).toString()
      return url
    },
    parse: dailymotionSearch,
  }, bilibiliIntlSearch]

/** Public details from fixed provider origins, keyed by the retained item's identity. */
export const wave4D08Details: readonly NativeFeedDetailRoute[] = [
  bitchuteNativeDetail,
  plexDetail,
  plurkDetail,
  lemonDetail,
  threadsDetail,
  okDetail,
  nextdoorPublicDetail,
  bilibiliIntlDetail,
  snapchatSpotlightDetail,
  tiktokLiveDetail,
  facebookWatchDetail,
  {
    sourceName: 'Dailymotion',
    resolve(item) {
      if (!DAILYMOTION_VIDEO.test(item.id)) return undefined
      const url = new URL(`/video/${item.id}`, DAILYMOTION_API)
      url.searchParams.set('fields', 'id,description,url')
      return url
    },
    parse(body, item) {
      const video = record(JSON.parse(body))
      const description = text(video?.description)
      return video?.id === item.id && video.url === `${DAILYMOTION}/video/${item.id}` && description
        ? { text: description, format: 'text' }
        : undefined
    },
  },
  {
    sourceName: 'GETTR',
    resolve: item => GETTR_POST.test(item.id) ? new URL(`/u/post/${item.id}`, GETTR_API) : undefined,
    parse(body, item) {
      const payload = record(JSON.parse(body))
      const post = record(record(payload?.result)?.data)
      const content = text(post?.txt)
      if (payload?.rc !== 'OK' || post?._id !== item.id || post.private === true || !content) return undefined
      return { text: content, format: 'text' }
    },
  },
  {
    sourceName: 'Bluesky',
    resolve(item) {
      if (!BLUESKY_POST.test(item.id)) return undefined
      const url = new URL('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts')
      url.searchParams.set('uris', item.id)
      return url
    },
    parse(body, item) {
      const posts = record(JSON.parse(body))?.posts
      if (!Array.isArray(posts)) return undefined
      const post = posts.map(record).find(candidate => candidate?.uri === item.id)
      const postRecord = record(post?.record)
      const content = postRecord?.$type === 'app.bsky.feed.post' && text(postRecord.text)
      return content ? { text: content, format: 'text' } : undefined
    },
  },
  {
    sourceName: 'Niconico',
    resolve(item) {
      if (!NICO_VIDEO.test(item.id)) return undefined
      const url = new URL('https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search')
      url.search = new URLSearchParams({
        q: '', targets: 'title', fields: 'contentId,description', 'filters[contentId][0]': item.id,
        _sort: '-startTime', _limit: '1', _context: 'cantilune',
      }).toString()
      return url
    },
    parse(body, item) {
      const payload = record(JSON.parse(body))
      if (record(payload?.meta)?.status !== 200 || !Array.isArray(payload?.data)) return undefined
      const video = payload.data.map(record).find(candidate => candidate?.contentId === item.id)
      const content = text(video?.description)
      return content ? { text: content, format: 'html' } : undefined
    },
  },
  {
    sourceName: 'Vimeo',
    resolve(item) {
      const id = vimeoId(item)
      if (!id) return undefined
      const url = new URL('https://vimeo.com/api/oembed.json')
      url.searchParams.set('url', `https://vimeo.com/${id}`)
      return url
    },
    parse(body, item) {
      const payload = record(JSON.parse(body))
      const id = vimeoId(item)
      const content = text(payload?.description)
      return id && payload?.type === 'video' && payload.video_id === Number(id) && content
        ? { text: content, format: 'text' }
        : undefined
    },
  },
  {
    sourceName: 'Odysee',
    resolve: item => CLAIM_ID.test(item.id) ? new URL(ODYSEE_CLAIMS) : undefined,
    postJson: item => JSON.stringify({
      jsonrpc: '2.0', method: 'claim_search', id: 1,
      params: { claim_ids: [item.id], page_size: 1, no_totals: true },
    }),
    parse(body, item) {
      const result = record(record(JSON.parse(body))?.result)
      if (!Array.isArray(result?.items)) return undefined
      const claim = result.items.map(record).find(candidate => candidate?.claim_id === item.id)
      const content = text(record(claim?.value)?.description)
      return content ? { text: content, format: 'text' } : undefined
    },
  },
  {
    sourceName: 'PeerTube',
    resolve: item => PEERTUBE_UUID.test(item.id) ? new URL(`https://framatube.org/api/v1/videos/${item.id}`) : undefined,
    parse(body, item) {
      const video = record(JSON.parse(body))
      const content = text(video?.description)
      return video?.uuid === item.id && content ? { text: content, format: 'text' } : undefined
    },
  },
]

/** Nextdoor’s exact public neighborhood, city ranking, and agency selections. */
export const wave4D08NextdoorInputs = [['Nextdoor', nextdoorPublicInputs]] as const
