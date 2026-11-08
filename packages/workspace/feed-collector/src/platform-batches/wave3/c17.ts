/** Public feeds for wave 3 group c17. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const ITEM_LIMIT = 30
const userAgent = DEFAULT_USER_AGENT
const htmlHeaders = { 'user-agent': userAgent, accept: 'text/html' }
const KEYLOL_ORIGIN = 'https://keylol.com'
const YICHE_ORIGIN = 'https://i.yiche.com'
const XUEQIU_ORIGIN = 'https://www.xueqiu.com'
const FORUM_ID = /^[1-9]\d{0,5}$/
const YICHE_USER = /^[1-9]\d{0,11}$/
const XUEQIU_USER = /^[1-9]\d{0,15}$/
const XUEQIU_TOKEN = /^xq_a_token=([A-Za-z0-9]{16,128})$/
const PATREON_VANITY = /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

function patreonPopularUrl(): string {
  const url = new URL('https://www.patreon.com/api/explore/sections')
  url.searchParams.set('include', 'items.campaign')
  url.searchParams.set('json-api-version', '1.0')
  url.searchParams.set('fields[explore-campaign]', 'name,vanity,url,creation_name')
  return url.href
}

const PATREON_POPULAR = patreonPopularUrl()

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed || undefined
}

function digits(value: unknown, max = 16): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    const raw = String(value)
    return raw.length <= max ? raw : undefined
  }
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) && value.length <= max ? value : undefined
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function decodeHtml(value: string): string {
  return value
    .replaceAll('&#39;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
}

function plain(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
}

function calendarDay(value: string | undefined): string | undefined {
  const match = value && /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value)
  if (!match?.[1] || !match[2] || !match[3]) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`
}

function millis(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined
  if (value < 1_000_000_000_000 || value > 10_000_000_000_000) return undefined
  return new Date(value).toISOString()
}

async function readHtml(
  url: URL, fetcher: typeof fetch, parse: (body: string) => readonly ParsedFeedItem[], source: string,
): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(url, { headers: htmlHeaders })
  if (!response.ok) throw new Error(`${source} returned HTTP ${response.status}`)
  return parse(await response.text())
}

function parseKeylolForum(body: string): readonly ParsedFeedItem[] {
  if (body.includes('您需要先登录才能继续本操作') || body.includes('排行榜内容请登录后查看')) {
    throw new Error('Keylol login is required')
  }
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const row of body.split('id="normalthread_').slice(1)) {
    if (items.length >= ITEM_LIMIT) break
    const id = /^(\d{1,12})"/.exec(row)?.[1]
    const title = plain(/class="s xst"[^>]*>([\s\S]*?)<\/a>/.exec(row)?.[1] ?? '')
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    const publishedAt = calendarDay(/<span title="(\d{4}-\d{1,2}-\d{1,2})">[\s\S]{0,80}?发表/.exec(row)?.[1])
    items.push({
      id, title: title.slice(0, 512), url: `${KEYLOL_ORIGIN}/t${id}-1-1`,
      ...(publishedAt && { publishedAt }),
    })
  }
  if (items.length === 0) throw new Error('Invalid Keylol forum')
  return items
}

function keylolForum(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3' || !FORUM_ID.test(input)) return undefined
  const url = new URL('/forum.php', KEYLOL_ORIGIN)
  url.searchParams.set('mod', 'forumdisplay')
  url.searchParams.set('fid', input)
  return url
}

function yicheWork(kind: string, chunk: string): ParsedFeedItem | undefined {
  const matched = /<h2 class="title">[\s\S]*?href="([^"]+)"[\s\S]*?>([\s\S]*?)<\/a>/.exec(chunk)
  const href = matched?.[1]
  const title = plain(matched?.[2] ?? '')
  if (!href || !title) return undefined
  const video = kind === 'video-item' ? /^(?:https?:)?\/\/vc\.yiche\.com\/vplay\/(\d{1,12})\.html$/.exec(href)?.[1] : undefined
  const article = kind === 'article-item'
    ? (/^https:\/\/hao\.yiche\.com\/wenzhang\/(\d{1,12})\/$/.exec(href)?.[1]
      ?? /^https:\/\/news\.yiche\.com\/hao\/wenzhang\/(\d{1,12})\/$/.exec(href)?.[1])
    : undefined
  const id = video ? `video-${video}` : article ? `article-${article}` : undefined
  const url = video
    ? `https://vc.yiche.com/vplay/${video}.html`
    : article && href.startsWith('https://news.yiche.com/')
      ? `https://news.yiche.com/hao/wenzhang/${article}/`
      : article
        ? `https://hao.yiche.com/wenzhang/${article}/`
        : undefined
  if (!id || !url) return undefined
  const publishedAt = calendarDay(/<span>(20\d{2}-\d{2}-\d{2})<\/span>/.exec(chunk)?.[1])
  return {
    id, title: title.slice(0, 512), url, summary: video ? '视频' : '文章',
    ...(publishedAt && { publishedAt }),
  }
}

function parseYicheAuthor(body: string): readonly ParsedFeedItem[] {
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  const parts = body.split(/class="(video-item|article-item)/)
  for (let index = 1; index < parts.length; index += 2) {
    if (items.length >= ITEM_LIMIT) break
    const kind = parts[index]
    const chunk = parts[index + 1]
    if ((kind !== 'video-item' && kind !== 'article-item') || !chunk) continue
    const item = yicheWork(kind, chunk)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
  }
  if (items.length === 0) throw new Error('Invalid Yiche author')
  return items
}

function yicheAuthor(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !YICHE_USER.test(input)) return undefined
  return new URL(`/u${input}/!all/`, YICHE_ORIGIN)
}

function parsePatreonPopular(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Patreon popular creators'
  const payload = record(readJson(body, message))
  const data = payload?.data
  const included = payload?.included
  if (!Array.isArray(data) || !Array.isArray(included)) throw new Error(message)
  const section = data.map(record).find((row) => {
    const id = text(row?.id)
    return !!id && id.includes('trending-campaigns') && id.includes('Popular this week')
  })
  const refs = record(record(section?.relationships)?.items)?.data
  if (!Array.isArray(refs)) throw new Error(message)
  const campaigns = new Map<string, Record<string, unknown>>()
  for (const value of included) {
    const row = record(value)
    const id = row?.type === 'explore-campaign' ? digits(row.id) : undefined
    if (row && id) campaigns.set(id, row)
  }
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of refs) {
    if (items.length >= ITEM_LIMIT) break
    const item = record(value)
    const linked = digits(record(record(record(item?.relationships)?.campaign)?.data)?.id)
    const campaignId = linked ?? /^section-item-campaign-(\d{1,12})$/.exec(text(item?.id) ?? '')?.[1]
    const attributes = record(campaigns.get(campaignId ?? '')?.attributes)
    const title = text(attributes?.name)?.slice(0, 512)
    const page = text(attributes?.url)
    const parsed = page ? URL.parse(page) : null
    if (!campaignId || !title || !parsed || parsed.origin !== 'https://www.patreon.com' || !PATREON_VANITY.test(parsed.pathname) || seen.has(campaignId)) continue
    seen.add(campaignId)
    items.push({ id: campaignId, title, url: `https://www.patreon.com${parsed.pathname}` })
  }
  if (items.length === 0) throw new Error(message)
  return items
}

function xueqiuToken(headers: Headers): string | undefined {
  for (const line of headers.getSetCookie()) {
    const pair = line.split(';', 1)[0]?.trim() ?? ''
    if (XUEQIU_TOKEN.test(pair)) return pair
  }
  return undefined
}

function statusText(row: Record<string, unknown>): string | undefined {
  const own = plain(text(row.title) ?? text(row.description) ?? '')
  if (own) return own
  const retweet = record(row.retweeted_status)
  return retweet ? plain(text(retweet.title) ?? text(retweet.description) ?? '') || undefined : undefined
}

function parseXueqiuTimeline(body: string, userId: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Xueqiu timeline'
  if (body.trimStart().startsWith('<')) throw new Error('Xueqiu session is required')
  const payload = record(readJson(body, message))
  const code = payload?.error_code
  if (typeof code === 'number' || typeof code === 'string') throw new Error(`Xueqiu returned ${code}`)
  const statuses = payload?.statuses
  if (!Array.isArray(statuses)) throw new Error(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of statuses) {
    if (items.length >= ITEM_LIMIT) break
    const row = record(value)
    const id = digits(row?.id)
    const title = row ? statusText(row)?.slice(0, 512) : undefined
    if (!row || digits(row.user_id) !== userId || !id || !title || seen.has(id)) continue
    seen.add(id)
    const publishedAt = millis(row.created_at)
    const retweetId = digits(row.retweet_status_id)
    items.push({
      id, title, url: `${XUEQIU_ORIGIN}/${userId}/${id}`,
      ...(publishedAt && { publishedAt }),
      ...(retweetId && { summary: `转发 ${retweetId}` }),
    })
  }
  if (items.length === 0) throw new Error(message)
  return items
}

async function readXueqiu(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const userId = url.searchParams.get('user_id')
  if (!userId || !XUEQIU_USER.test(userId) || url.origin !== XUEQIU_ORIGIN) throw new Error('Invalid Xueqiu user')
  const home = await fetcher(`${XUEQIU_ORIGIN}/`, { headers: htmlHeaders })
  if (!home.ok) throw new Error(`Xueqiu returned HTTP ${home.status}`)
  const homeBody = await home.text()
  const token = xueqiuToken(home.headers)
  if (homeBody.includes('aliyun_waf') || !token) throw new Error('Xueqiu session is required')
  const timeline = await fetcher(url, {
    headers: { 'user-agent': userAgent, accept: 'application/json', cookie: token, referer: `${XUEQIU_ORIGIN}/` },
  })
  if (!timeline.ok) throw new Error(`Xueqiu returned HTTP ${timeline.status}`)
  return parseXueqiuTimeline(await timeline.text(), userId)
}

function xueqiuUser(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !XUEQIU_USER.test(input)) return undefined
  const url = new URL('/v4/statuses/user_timeline.json', XUEQIU_ORIGIN)
  url.searchParams.set('user_id', input)
  url.searchParams.set('type', '0')
  url.searchParams.set('count', '20')
  url.searchParams.set('page', '1')
  return url
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Patreon', flow: 'F4', url: PATREON_POPULAR, userAgent, parse: parsePatreonPopular },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map<string, FeedInputAdapter>([
  ['SteamCN社区', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: KEYLOL_ORIGIN, maxRequests: 1,
    parse: parseKeylolForum,
    resolve: keylolForum,
    readFixed: (url, fetcher) => readHtml(url, fetcher, parseKeylolForum, 'Keylol'),
  }],
  ['易车', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: YICHE_ORIGIN, maxRequests: 1,
    parse: parseYicheAuthor,
    resolve: yicheAuthor,
    readFixed: (url, fetcher) => readHtml(url, fetcher, parseYicheAuthor, 'Yiche'),
  }],
  ['雪球', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: XUEQIU_ORIGIN, maxRequests: 2,
    resolve: xueqiuUser,
    readFixed: readXueqiu,
  }],
])
