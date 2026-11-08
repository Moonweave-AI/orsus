/** Public feeds for wave 2 group b14. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const SINGER_MID = /^[0-9A-Za-z]{14}$/
const SONG_MID = /^[0-9A-Za-z]{14}$/
const RADIO_ID = /^[1-9][0-9]{0,8}$/
const BINANCE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.]{1,31}$/
const CONFERENCE_PATH = /^[a-z0-9]{2,20}\/[0-9]{4}$/
const POST_ID = /^[1-9][0-9]{0,19}$/
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/

const QQ_HOT = 'https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?topid=26&format=json&inCharset=utf-8&outCharset=utf-8&platform=h5&needNewCode=1&tpl=3&page=detail&type=top&song_begin=0&song_num=20'
const QQ_NEW = 'https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?topid=27&format=json&inCharset=utf-8&outCharset=utf-8&platform=h5&needNewCode=1&tpl=3&page=detail&type=top&song_begin=0&song_num=20'
const QQ_RADIO = 'https://c.y.qq.com/v8/fcg-bin/fcg_v8_radiolist.fcg?format=json&channel=radio&page=0&pagesize=2'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  const raw = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return raw || undefined
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function digits(value: unknown, max: number): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 1) return undefined
    const raw = String(value)
    return raw.length <= max ? raw : undefined
  }
  return typeof value === 'string' && POST_ID.test(value) && value.length <= max ? value : undefined
}

function day(value: unknown): string | undefined {
  const raw = text(value)
  if (!raw) return undefined
  if (DAY.test(raw)) return raw
  const parts = /^([0-9]{2})-([0-9]{2})-([0-9]{4})$/.exec(raw)
  return parts ? `${parts[3]}-${parts[2]}-${parts[1]}` : undefined
}

function millis(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1_000_000_000_000) return undefined
  return new Date(value).toISOString()
}

function decodeTitle(value: string): string {
  return value
    .replaceAll('&#034;', '"')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function kuroUrl(gameId: unknown, postId: string): string | undefined {
  const slug = gameId === 2 ? 'pns' : gameId === 3 ? 'mc' : undefined
  return slug ? `https://www.kurobbs.com/${slug}/post/${postId}` : undefined
}

function parseQqToplist(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid QQ Music chart'))
  const songs = payload?.songlist
  if (payload?.code !== 0 || !Array.isArray(songs)) throw new Error('Invalid QQ Music chart')
  return songs.flatMap((value): ParsedFeedItem[] => {
    const song = record(record(value)?.data)
    const id = text(song?.songmid)
    const title = text(song?.songname)
    if (!id || !SONG_MID.test(id) || !title) return []
    return [{ id, title, url: `https://y.qq.com/n/ryqq/songDetail/${id}` }]
  })
}

function parseQqRadio(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid QQ Music radio'))
  const groups = record(record(payload?.data)?.data)?.groupList
  if (payload?.code !== 0 || !Array.isArray(groups)) throw new Error('Invalid QQ Music radio')
  const hot = groups.flatMap((value): unknown[] => {
    const group = record(value)
    const rows: unknown[] = group?.name === '热门' && Array.isArray(group.radioList) ? group.radioList : []
    return rows
  })
  return hot.flatMap((value): ParsedFeedItem[] => {
    const radio = record(value)
    const id = text(radio?.radioId)
    const title = text(radio?.radioName)
    if (!id || !RADIO_ID.test(id) || !title) return []
    return [{ id, title, url: `https://y.qq.com/n/ryqq/radio/${id}` }]
  }).slice(0, 20)
}

function parseQqSinger(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid QQ Music singer'))
  const result = record(payload?.req_1)
  const songs = record(result?.data)?.songList
  if (payload?.code !== 0 || result?.code !== 0 || !Array.isArray(songs)) throw new Error('Invalid QQ Music singer')
  return songs.flatMap((value): ParsedFeedItem[] => {
    const song = record(record(value)?.songInfo)
    const id = text(song?.mid)
    const title = text(song?.name)
    if (!id || !SONG_MID.test(id) || !title) return []
    const publishedAt = day(song?.time_public)
    return [{ id, title, url: `https://y.qq.com/n/ryqq/songDetail/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseSklandGames(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid Skland games'))
  const list = record(payload?.data)?.list
  if (payload?.code !== 0 || !Array.isArray(list)) throw new Error('Invalid Skland games')
  return list.flatMap((value): ParsedFeedItem[] => {
    const game = record(record(value)?.game)
    const id = digits(game?.gameId, 6)
    const title = text(game?.name)
    if (!id || !title) return []
    const summary = text(game?.description)
    return [{ id, title, url: `https://www.skland.com/?gameId=${id}`, ...(summary && summary !== title && { summary }) }]
  })
}

function parseNeurips(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('title="paper title"')) throw new Error('Invalid NeurIPS proceedings')
  const paper = new RegExp(
    String.raw`<a title="paper title" href="(\/paper_files\/paper\/[0-9]{4}\/hash\/([0-9a-f]{32})-Abstrac`
    + String.raw`t-[A-Za-z0-9_-]+\.html)">([^<]*)<\/a>`,
    'g',
  )
  return [...body.matchAll(paper)].flatMap((match): ParsedFeedItem[] => {
    const path = match[1]
    const id = match[2]
    const title = decodeTitle(match[3] ?? '')
    if (!path || !id || !title) return []
    return [{ id, title, url: `https://proceedings.neurips.cc${path}` }]
  })
}

function parseScholarConferences(body: string): readonly ParsedFeedItem[] {
  const conferences = record(readJson(body, 'Invalid Scholar Inbox conferences'))?.conferences
  if (!Array.isArray(conferences)) throw new Error('Invalid Scholar Inbox conferences')
  return conferences.flatMap((value): ParsedFeedItem[] => {
    const conference = record(value)
    const id = digits(conference?.conference_id, 8)
    const title = text(conference?.full_title)
    const path = text(conference?.conference_url)
    if (!id || !title || !path || !CONFERENCE_PATH.test(path)) return []
    const [name, year] = path.split('/')
    const publishedAt = day(conference?.start_date)
    return [{
      id, title, url: `https://www.scholar-inbox.com/conference/${name}/${year}`,
      ...(publishedAt && { publishedAt }),
    }]
  }).toSorted((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

function parseBinancePosts(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid Binance Square posts'))
  const contents = record(payload?.data)?.contents
  if (payload?.code !== '000000' || !Array.isArray(contents)) throw new Error('Invalid Binance Square posts')
  return contents.flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    const id = digits(post?.id, 20)
    const title = text(post?.title) ?? text(post?.bodyTextOnly)
    if (!id || !title) return []
    const publishedAt = millis(post?.createTime)
    return [{ id, title, url: `https://www.binance.com/en/square/post/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseKuroEvents(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid Kuro events'))
  const list = record(payload?.data)?.list
  if (payload?.code !== 200 || !Array.isArray(list)) throw new Error('Invalid Kuro events')
  return list.flatMap((value): ParsedFeedItem[] => {
    const event = record(value)
    const id = digits(event?.postId, 20)
    const title = text(event?.postTitle)
    const url = id ? kuroUrl(event?.gameId, id) : undefined
    if (!id || !title || !url) return []
    const publishedAt = millis(event?.publishTime)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

async function readKuroEvents(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const gameId = url.searchParams.get('gameId')
  if (gameId !== '2' && gameId !== '3') throw new Error('Invalid Kuro game')
  const response = await fetcher('https://api.kurobbs.com/forum/companyEvent/findEventList', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
    body: `pageIndex=1&pageSize=20&gameId=${gameId}`,
  })
  if (!response.ok) throw new Error(`Kuro returned HTTP ${response.status}`)
  return parseKuroEvents(await response.text())
}

async function readQqSinger(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const singerMid = url.searchParams.get('singermid')
  if (!singerMid || !SINGER_MID.test(singerMid)) throw new Error('Invalid QQ Music singer')
  const response = await fetcher('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
    body: JSON.stringify({
      comm: { cv: 4747474, ct: 24, format: 'json', platform: 'yqq.json' },
      req_1: { module: 'musichall.song_list_server', method: 'GetSingerSongList', param: { singerMid, order: 0, begin: 0, num: 20 } },
    }),
  })
  if (!response.ok) throw new Error(`QQ Music returned HTTP ${response.status}`)
  return parseQqSinger(await response.text())
}

function selected(pattern: RegExp, input: string, flow: FeedFlow, flows: readonly FeedFlow[]): boolean {
  return flows.includes(flow) && pattern.test(input)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'QQ音乐', flow: 'F1', url: QQ_RADIO, userAgent: DEFAULT_USER_AGENT, parse: parseQqRadio },
  { sourceName: 'QQ音乐', flow: 'F4', url: QQ_HOT, userAgent: DEFAULT_USER_AGENT, parse: parseQqToplist },
  { sourceName: 'QQ音乐', flow: 'F5', url: QQ_NEW, userAgent: DEFAULT_USER_AGENT, parse: parseQqToplist },
  { sourceName: '森空岛', flow: 'F3', url: 'https://zonai.skland.com/web/v1/game', userAgent: DEFAULT_USER_AGENT, parse: parseSklandGames },
  { sourceName: 'NeurIPS Proceedings', flow: 'F5', url: 'https://proceedings.neurips.cc/paper_files/paper/2025', userAgent: DEFAULT_USER_AGENT, parse: parseNeurips },
  { sourceName: 'Scholar Inbox', flow: 'F5', url: 'https://api.scholar-inbox.com/api/conference/list', userAgent: DEFAULT_USER_AGENT, parse: parseScholarConferences },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['QQ音乐', {
    input: 'account', flows: ['F2'], format: 'json', fixedOrigin: 'https://u.y.qq.com', maxRequests: 1,
    resolve: (input, flow) => selected(SINGER_MID, input, flow, ['F2'])
      ? new URL(`https://u.y.qq.com/cgi-bin/musicu.fcg?singermid=${input}`) : undefined,
    readFixed: readQqSinger,
  }],
  ['库街区', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: 'https://api.kurobbs.com', maxRequests: 1,
    resolve(input, flow) {
      if (!selected(/^[23]$/, input, flow, ['F3'])) return undefined
      const url = new URL('https://api.kurobbs.com/forum/companyEvent/findEventList')
      url.searchParams.set('gameId', input)
      return url
    },
    readFixed: readKuroEvents,
  }],
  ['Binance Square', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://www.binance.com',
    parse: parseBinancePosts,
    resolve(input, flow) {
      if (!selected(BINANCE_NAME, input, flow, ['F5'])) return undefined
      const url = new URL('https://www.binance.com/bapi/composite/v2/friendly/pgc/content/queryUserProfilePageContentsWithFilter')
      url.searchParams.set('username', input)
      url.searchParams.set('timeOffset', '-1')
      url.searchParams.set('pageSize', '20')
      return url
    },
  }],
])
