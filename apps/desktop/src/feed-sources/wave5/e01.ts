/** Signed-in Tencent information feeds for the current account. */
import { createHash } from 'node:crypto'
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/orsus-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { tencentWatchlistCommand } from '../wave4/d05-tencent.ts'
import { date, list, record, text } from '../wave4/d01-transport.ts'

const SOURCE = 'https://gu.qq.com'
const LOGIN = `${SOURCE}/i/`
const INFORMATION = 'https://wzq.tenpay.com/mp/v2/index.html#/information/index'
const NEWS = 'https://snp.tenpay.com'
const APP_ID = 'wx9cf8c670ebd68ce4'
const DETAIL = 'https://wzq.tenpay.com/mp/v2/index.html#/information/detail'
const NEWS_ID = /^[A-Za-z0-9_-]{8,64}$/u
const OPENID = /^[A-Za-z0-9@._-]{4,128}$/u
const SECRET = /^[^\s&=]{4,512}$/u

const tencentActor: FeedPageActor = {
  url: INFORMATION,
  async verifyActor(page) {
    return accountFromCookie(await pageCookie(page))?.openid ?? null
  },
}

function md5(value: string): string {
  return createHash('md5').update(value).digest('hex')
}

function decodeCookie(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch (error) {
    if (error instanceof URIError) return value
    throw error
  }
}

function cookieValue(cookie: string, names: readonly string[]): string {
  const pairs = cookie.split(';').map(part => part.trim())
  for (const name of names) {
    const pair = pairs.find(item => item.startsWith(`${name}=`))
    const value = pair ? decodeCookie(pair.slice(name.length + 1)) : ''
    if (value) return value
  }
  return ''
}

function accountFromCookie(cookie: unknown): { openid: string; fskey: string } | null {
  if (typeof cookie !== 'string' || !cookie) return null
  const openid = cookieValue(cookie, ['wzq_qluin', 'qluin'])
  const fskey = cookieValue(cookie, ['wzq_qlskey', 'qlskey'])
  return OPENID.test(openid) && SECRET.test(fskey) ? { openid, fskey } : null
}

async function pageCookie(page: Pick<IPage, 'evaluate'>): Promise<unknown> {
  return page.evaluate(() => {
    if (location.origin !== 'https://wzq.tenpay.com' || location.pathname === '/cgi-bin/login.fcgi') return null
    return document.cookie
  })
}

async function requireSession(page: IPage, actor: string): Promise<{ openid: string; fskey: string }> {
  const account = accountFromCookie(await pageCookie(page))
  if (!account || account.openid !== actor) throw new FeedAuthRequiredError()
  return account
}

function queryString(fields: Readonly<Record<string, string | number>>): string {
  return Object.entries(fields).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`).join('&')
}

/** Query string used by snp.tenpay.com news reads, including the page's `x-sa-sign`. */
function signedNewsQuery(fields: Readonly<Record<string, string | number>>): string {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signed = Object.keys(fields).filter(key => fields[key] !== '').sort()
    .map(key => `${key}=${fields[key]}`).join('&')
  const methodHash = md5('wzqGET').toUpperCase()
  const sign = md5(`${timestamp}${signed}${methodHash}`)
  return queryString({ ...fields, 'x-appid': 'wzq', 'x-sa-v': '4', 'x-timestamp': timestamp, 'x-sa-sign': sign })
}

function sessionFields(
  session: { openid: string; fskey: string },
  request: Readonly<Record<string,
  string | number>>,
): Record<string, string | number> {
  return {
    openid: session.openid, fskey: session.fskey, appid: APP_ID, check: 11, device_id: session.openid, app: 'wzq', ...request,
  }
}

function allowedApi(url: URL): boolean {
  return !url.username && !url.password && !url.port && url.origin === NEWS
}

async function readJson(fetcher: typeof fetch, url: URL): Promise<unknown> {
  if (!allowedApi(url)) throw new Error('Unexpected Tencent API address')
  const response = await fetcher(url, { credentials: 'include', redirect: 'manual', headers: { accept: 'application/json' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  const location = response.headers.get('location') ?? ''
  if (response.status >= 300 && response.status < 400) {
    if (location.includes('login.fcgi')) throw new FeedAuthRequiredError()
    throw new Error(`Tencent returned HTTP ${response.status}`)
  }
  if (!response.ok) throw new Error(`Tencent returned HTTP ${response.status}`)
  const type = response.headers.get('content-type') ?? ''
  if (type.includes('text/html') || location.includes('login.fcgi')) throw new FeedAuthRequiredError()
  return response.json()
}

function detailUrl(id: string, zxtype: '1' | '4'): string {
  const query = new URLSearchParams({ id, zxtype, columnfrom: 'yaowen' })
  return `${DETAIL}?${query.toString()}`
}

function kindOf(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Number(text(value))
  return Number.isFinite(parsed) ? parsed : Number.NaN
}

function article(value: unknown): ParsedFeedItem | undefined {
  const item = record(value)
  const id = text(item.id || item.news_id)
  const title = text(item.title)
  const kind = kindOf(item.type ?? item.news_type)
  if (!NEWS_ID.test(id) || !title || [3, 4, 7, 8, 10, 14, 19, 21].includes(kind)) return undefined
  const publishedAt = date(item.publish_time, 1000)
  return { id, title, url: detailUrl(id, kind === 5 ? '4' : '1'), ...(publishedAt && { publishedAt }) }
}

function articles(body: unknown): readonly ParsedFeedItem[] {
  const payload = record(body)
  if (payload.code !== 0) throw new Error('Tencent rejected the news request')
  const rows = list(payload.news_list, 'Tencent news').slice(0, 20)
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const item = article(value)
    if (item && !items.has(item.id)) items.set(item.id, item)
  }
  if (items.size === 0) throw new Error('Tencent news did not include a readable article')
  return [...items.values()]
}

const readRecommendations: LocalFeedReader = async ({ page, actor, sessionFetch }) => {
  if (!page || !actor || !sessionFetch) throw new FeedAuthRequiredError()
  const session = await requireSession(page, actor)
  const setting: unknown = await page.evaluate((origin) => {
    if (location.origin !== origin) return null
    try { return localStorage.getItem('FEED_RECOM_SETTING_VAL') } catch (_storageError) {
      // Sandboxed storage falls back to the default recommendation setting.
      return null
    }
  }, new URL(INFORMATION).origin)
  if (setting !== null && setting !== 'cancel' && setting !== 'confirm') throw new Error('Invalid Tencent recommendation setting')
  const url = new URL(`${NEWS}/zxg/news/news_feed/query_column_yaowen_news_list`)
  url.search = signedNewsQuery(sessionFields(session, { limit: 20, refresh: 1, feed_recom: setting === 'cancel' ? 0 : 1, total_news_num: 0, top_num: 0 }))
  const items = articles(await readJson(sessionFetch, url))
  await requireSession(page, actor)
  return items
}

const signedIn = {
  driver: 'local', browser: true, authentication: 'required', origin: INFORMATION, authPage: tencentActor, args: {},
  networkOrigins: ['https://wzq.tenpay.com', NEWS],
} as const

/** Personalized 要闻 and the account's saved securities with native quotes. */
export const wave5E01Feeds = [
  defineFeedSource('腾讯自选股', SOURCE, {
    F1: { ...signedIn, maxRequests: 1, read: readRecommendations },
    F6: tencentWatchlistCommand,
  }, { loginUrl: LOGIN }),
]
