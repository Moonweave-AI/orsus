/** Public feeds for wave 2 group b17. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'
import { kugouTop500Route } from '../wave6/source07-kugou.ts'

const BRAND_ID = /^[1-9]\d{0,6}$/
const SINGER_ID = /^[1-9]\d{0,8}$/
const USER_ID = /^[1-9]\d{0,8}$/
const DONGCHEDI_SERIES = 'https://www.dongchedi.com/motor/pc/car/brand/select_series_v2?aid=1839&app_name=auto_web_pc'
const KUGOU_SONG = /^https:\/\/m\.kugou\.com\/mixsong\/[a-z0-9]+\.html$/
const CLOCK = /^20\d{2}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function digits(value: unknown, max: number): string | undefined {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : text(value)
  if (!raw || raw.length > max || !/^[1-9]\d*$/.test(raw)) return undefined
  return raw
}

function clock(value: unknown): string | undefined {
  const time = text(value)
  return time && CLOCK.test(time) ? time : undefined
}

function unixTime(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1_000_000_000) return undefined
  const date = new Date(value * 1000)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function parseDongchediSeries(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const series = record(payload?.data)?.series
  if (payload?.status !== 0 || !Array.isArray(series)) throw new Error('Invalid Dongchedi series')
  return series.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.id, 9)
    const title = text(item?.outter_name)
    if (!id || !title) return []
    return [{ id, title, url: `https://www.dongchedi.com/auto/series/${id}` }]
  })
}

function parseDongchediRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const list = record(payload?.data)?.list
  if (payload?.status !== 0 || !Array.isArray(list)) throw new Error('Invalid Dongchedi rank')
  return list.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.series_id, 9)
    const title = text(item?.series_name)
    if (!id || !title) return []
    return [{ id, title, url: `https://www.dongchedi.com/auto/series/${id}` }]
  })
}

function kugouSong(value: unknown): ParsedFeedItem[] {
  const item = record(value)
  const title = text(item?.songname) ?? text(item?.filename)
  const url = text(item?.song_url)
  const id = digits(item?.album_audio_id, 12)
  if (!item || !title || !id || !url || !KUGOU_SONG.test(url)) return []
  const publishedAt = clock(item.addtime)
  return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
}

function parseKugouNew(body: string): readonly ParsedFeedItem[] {
  const songs = record(JSON.parse(body))?.data
  if (!Array.isArray(songs)) throw new Error('Invalid Kugou new songs')
  return songs.flatMap(kugouSong)
}

function parseKugouSinger(body: string): readonly ParsedFeedItem[] {
  const info = record(record(JSON.parse(body))?.data)?.info
  if (!Array.isArray(info)) throw new Error('Invalid Kugou singer songs')
  return info.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.album_audio_id, 12)
    const title = text(item?.filename)
    if (!id || !title) return []
    const publishedAt = clock(item?.publish_date)
    return [{ id, title, url: `https://www.kugou.com/mixsong/${id}.html`, ...(publishedAt && { publishedAt }) }]
  })
}

function mfunsPost(value: unknown): ParsedFeedItem[] {
  const item = record(value)
  const id = digits(item?.id, 12)
  const title = text(item?.title)
  if (!item || !id || !title || (item.type !== 0 && item.type !== 1)) return []
  const publishedAt = unixTime(item.published_at)
  return [{ id, title, url: `https://www.mfuns.net/${item.type === 1 ? 'video' : 'article'}/${id}`, ...(publishedAt && { publishedAt }) }]
}

function parseMfunsSection(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const list = record(payload?.data)?.list
  if (payload?.code !== 1 || !Array.isArray(list)) throw new Error('Invalid Mfuns section')
  return list.flatMap(mfunsPost)
}

function parseMfunsHots(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const hots = record(payload?.data)?.hots
  if (payload?.code !== 1 || !Array.isArray(hots)) throw new Error('Invalid Mfuns hot posts')
  return hots.flatMap(mfunsPost)
}

function parseMfunsArticles(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.code !== 1 || !Array.isArray(payload.data)) throw new Error('Invalid Mfuns articles')
  return payload.data.flatMap(mfunsPost)
}

function parseHykbRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.code !== 100 || typeof payload.html !== 'string') throw new Error('Invalid 3839 rank')
  return payload.html.split('class="game-item').slice(1).flatMap((chunk): ParsedFeedItem[] => {
    const id = /\/a\/(\d+)\.htm/.exec(chunk)?.[1]
    const title = /<span class="sp-name">([^<]+)<\/span>/.exec(chunk)?.[1]?.trim()
    if (!id || !/^[1-9]\d{0,8}$/.test(id) || !title) return []
    return [{ id, title, url: `https://www.3839.com/a/${id}.htm` }]
  })
}

async function readDongchediBrand(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const brand = url.searchParams.get('brand')
  if (!brand || !BRAND_ID.test(brand)) throw new Error('Invalid Dongchedi brand')
  const response = await fetcher(url, {
    method: 'POST',
    headers: {
      accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', referer: 'https://www.dongchedi.com/',
      'user-agent': DEFAULT_USER_AGENT,
    },
    body: `brand=${brand}&page=1&limit=20`,
  })
  if (!response.ok) throw new Error(`Dongchedi series returned HTTP ${response.status}`)
  return parseDongchediSeries(await response.text())
}

function dongchediBrand(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3' || !BRAND_ID.test(input)) return undefined
  const url = new URL(DONGCHEDI_SERIES)
  url.searchParams.set('brand', input)
  return url
}

function kugouSinger(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !SINGER_ID.test(input)) return undefined
  return new URL(`https://mobiles.kugou.com/api/v3/singer/song?singerid=${input}&page=1&pagesize=20&plat=0`)
}

function mfunsUser(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !USER_ID.test(input)) return undefined
  return new URL(`https://api.mfuns.net/v1/article/user_list?user_id=${input}&aid=0&size=20`)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '懂车帝', flow: 'F1', url: DONGCHEDI_SERIES, userAgent: DEFAULT_USER_AGENT, postJson: JSON.stringify({ page: 1, limit: 20 }), parse: parseDongchediSeries },
  { sourceName: '懂车帝', flow: 'F4', url: 'https://www.dongchedi.com/motor/pc/car/rank_data?aid=1839&app_name=auto_web_pc&count=20&offset=0&rank_data_type=11', userAgent: DEFAULT_USER_AGENT, parse: parseDongchediRank },
  { sourceName: '酷狗音乐', flow: 'F1', url: 'https://m.kugou.com/?json=true', userAgent: DEFAULT_USER_AGENT, parse: parseKugouNew },
  kugouTop500Route,
  { sourceName: 'ACG喵站', flow: 'F3', url: 'https://api.mfuns.net/v1/recommend/get?size=20&category=1&type=0', userAgent: DEFAULT_USER_AGENT, parse: parseMfunsSection },
  { sourceName: 'ACG喵站', flow: 'F4', url: 'https://api.mfuns.net/v1/home', userAgent: DEFAULT_USER_AGENT, parse: parseMfunsHots },
  { sourceName: '好游快爆', flow: 'F4', url: 'https://www.3839.com/app/hykb_web/index.php?m=top&ac=rank_list&type=hot2&page=1&offset=0', userAgent: DEFAULT_USER_AGENT, parse: parseHykbRank },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['懂车帝', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: 'https://www.dongchedi.com', maxRequests: 1,
    resolve: dongchediBrand, readFixed: readDongchediBrand,
  }],
  ['酷狗音乐', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://mobiles.kugou.com',
    resolve: kugouSinger, parse: parseKugouSinger,
  }],
  ['ACG喵站', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://api.mfuns.net',
    resolve: mfunsUser, parse: parseMfunsArticles,
  }],
])
