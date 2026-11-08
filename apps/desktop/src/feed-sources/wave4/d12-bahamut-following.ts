/** Recent Bahamut subscription notices delivered to a signed-in account. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'
import { json, record, text } from './d01-transport.ts'

const HOME = 'https://home.gamer.com.tw'
const API = 'https://api.gamer.com.tw'
const NAVIGATION = `${API}/common/v1/navigation.php`
const SUBSCRIPTIONS = `${API}/common/v1/navigation_notification.php?type=1`
const USER = /^[a-z][a-z0-9]{1,11}$/iu

async function sessionAccount(page: IPage): Promise<string> {
  const cookies = (await page.getCookies({ url: SUBSCRIPTIONS })).filter(value => value.name === 'BAHARUNE')
  const payload = cookies.length === 1 && /^[\w-]+\.([\w-]{1,2048})\.[\w-]+$/u.exec(cookies[0]?.value ?? '')?.[1]
  if (!payload) throw new FeedAuthRequiredError()
  let claims: unknown
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch (error) {
    if (error instanceof SyntaxError) throw new FeedAuthRequiredError()
    throw error
  }
  const { userid, exp } = record(claims)
  if (typeof userid !== 'string' || !USER.test(userid) || typeof exp !== 'number'
    || !Number.isSafeInteger(exp) || exp * 1000 <= Date.now()) throw new FeedAuthRequiredError()
  return userid.toLowerCase()
}

function nativeItemUrl(value: unknown): string | undefined {
  const url = URL.parse(text(value))
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return undefined
  const id = /^[1-9]\d{0,14}$/u
  const sn = url.searchParams.get('sn')
  if ((url.origin === HOME && url.pathname === '/artwork.php'
    || url.origin === 'https://gnn.gamer.com.tw' && url.pathname === '/detail.php'
    || url.origin === 'https://wall.gamer.com.tw' && url.pathname === '/post.php') && sn && id.test(sn)) {
    return `${url.origin}${url.pathname}?sn=${sn}`
  }
  const guild = url.searchParams.get('gsn')
  if (url.origin === 'https://guild.gamer.com.tw' && url.pathname === '/post_detail.php'
    && guild && sn && id.test(guild) && id.test(sn)) return `${url.origin}/post_detail.php?gsn=${guild}&sn=${sn}`
  const board = url.searchParams.get('bsn')
  const thread = url.searchParams.get('snA')
  if (url.origin === 'https://forum.gamer.com.tw' && /^\/C\.php$/iu.test(url.pathname)
    && board && thread && id.test(board) && id.test(thread)) return `${url.origin}/C.php?bsn=${board}&snA=${thread}`
}

const readSubscriptions: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const actor = await sessionAccount(page)
  const response = await json(sessionFetch, SUBSCRIPTIONS, 'Bahamut subscription notices', {
    headers: { accept: 'application/json', 'cache-control': 'no-cache' },
  })
  const error = record(response.error)
  if (error.code === 401 && error.status === 'NO_LOGIN') throw new FeedAuthRequiredError()
  const list = record(response.data).list
  if (response.error || !Array.isArray(list)) throw new Error('Invalid Bahamut subscription notices')
  const rows = new Map<string, { id: string; url: string; message: string; publishedAt?: string }>()
  for (const entry of list) {
    const row = record(entry)
    const url = nativeItemUrl(row.url)
    if (!url || rows.has(url)) continue
    const message = text(row.message)
    if (!message) throw new Error('Invalid Bahamut subscription notice')
    const date = text(row.date)
    const publishedAt = /(?:Z|[+-]\d{2}:?\d{2})$/u.test(date) && Number.isFinite(Date.parse(date)) ? date : undefined
    rows.set(url, { id: url, url, message, ...(publishedAt && { publishedAt }) })
    if (rows.size === 25) break
  }
  // Bahamut verifies the cookie when serving the private endpoint. The same signed account must remain active.
  if (await sessionAccount(page) !== actor) throw new FeedAuthRequiredError()
  return page.evaluate(items => items.map(({ message, ...item }) => {
    const template = document.createElement('template')
    template.innerHTML = message
    template.content.querySelectorAll('script, style').forEach((node) => { node.remove() })
    const title = template.content.textContent.replace(/\s+/gu, ' ').trim()
    if (!title) throw new Error('Invalid Bahamut subscription notice title')
    return { ...item, title }
  }), [...rows.values()])
}

/** Recent linked Subscription notices for news, creations, forum threads, wall posts and guild posts. */
export const bahamutFollowingFeed = defineFeedSource('Bahamut巴哈姆特', HOME, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: NAVIGATION, args: {},
    networkOrigins: [API], authCookies: { url: SUBSCRIPTIONS, names: ['BAHARUNE'] }, read: readSubscriptions,
  },
}, { loginUrl: 'https://user.gamer.com.tw/login.php' })
