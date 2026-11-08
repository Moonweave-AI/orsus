/** Authenticated Chinese finance reads through the publisher's own desktop session. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { lixingerFeed } from './d05-lixinger.ts'
import { futuCommunityFeed } from './d05-futu.ts'
import { panzhongbaoFeed } from './d05-cls.ts'
import { tencentWatchlistFeed } from './d05-tencent.ts'
import { gelongFollowingFeed } from './d05-gelong.ts'
import { xueqiuStockFeeds } from './d05-xueqiu.ts'
import { tradingViewIndicatorFavorites } from './d05-tradingview.ts'
import { duneCreatorFeeds } from './d05-dune.ts'
import { stocktwitsForYouFeed } from './d05-stocktwits.ts'
import { tonghuashunArticleFavorites } from './d05-tonghuashun.ts'
import { investingChinaWatchlists, investingEnglishAuthorNotifications } from './d05-investing.ts'
import { yahooFinancePortfolioNews } from './d05-yahoo.ts'
import { coinDeskMostReadFeed } from './d05-coindesk.ts'
import { economistMostReadFeed, marketWatchNewsOperations } from './d05-news-rank.ts'
import { glassnodeStudioGainers } from './d05-glassnode.ts'

const JISILU_ORIGIN = 'https://www.jisilu.cn'
const JISILU_FAVORITES = `${JISILU_ORIGIN}/favorite/`
const EASTMONEY_ORIGIN = 'https://quote.eastmoney.com'
const EASTMONEY_WATCHLIST = `${EASTMONEY_ORIGIN}/zixuan/`
const EASTMONEY_ACCOUNT = 'https://i.eastmoney.com'
const EASTMONEY_SESSION_COOKIES = ['ct', 'ut', 'uidal'] as const
const GUBA_ORIGIN = 'https://guba.eastmoney.com'
const EASTMONEY_LOGIN = `https://passport2.eastmoney.com/pub/login?backurl=${encodeURIComponent(`${EASTMONEY_ACCOUNT}/`)}`
const JIUYAN_ORIGIN = 'https://www.jiuyangongshe.com'
const TIGER_ORIGIN = 'https://www.laohu8.com'
const TIGER_FOLLOWING = `${TIGER_ORIGIN}/community/following`
const XUEQIU_ORIGIN = 'https://xueqiu.com'
const XUEQIU_WWW = 'https://www.xueqiu.com'
const XUEQIU_UID = '[1-9][0-9]{0,15}'
const JISILU_PAGE_LIMIT = 3

const readJisiluFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Jisilu requires a browser session')
  const userState = await page.evaluate(() => {
    if (location.origin !== 'https://www.jisilu.cn') return 'invalid'
    if (/^\/(?:account\/)?login(?:\/|$)/.test(location.pathname)) return 'logged-out'
    if (location.pathname !== '/home/mine/') return 'invalid'
    const id: unknown = Reflect.get(globalThis, 'G_USER_ID')
    return id === 0 || id === '0' ? 'logged-out' : /^[1-9]\d*$/.test(String(id)) ? 'logged-in' : 'invalid'
  })
  if (userState === 'logged-out') throw new FeedAuthRequiredError()
  if (userState !== 'logged-in') throw new Error('Unrecognized Jisilu account page')

  const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string; summary?: string }>()
  for (let index = 0; index < JISILU_PAGE_LIMIT && items.size < 30; index++) {
    const endpoint = `${JISILU_ORIGIN}/home/ajax/index_actions/page-${index}__filter-focus`
    const response = await sessionFetch(endpoint, { headers: { 'x-requested-with': 'XMLHttpRequest' } })
    if (!response.ok) throw new Error(`Jisilu following returned HTTP ${response.status}`)
    const markup = (await response.text()).trim()
    if (!markup) break
    if (/\bG_USER_ID\s*=\s*0\s*;/.test(markup)) throw new FeedAuthRequiredError()
    const rows = await page.evaluate((html) => {
      const template = document.createElement('template')
      template.innerHTML = html
      return [...template.content.querySelectorAll('div.aw-item')].slice(0, 30).flatMap((row) => {
        const question = row.querySelector('h4 a[href*="/question/"]')
        const href = question?.getAttribute('href') ?? ''
        const questionId = /^(?:https:\/\/www\.jisilu\.cn)?\/question\/([1-9]\d*)/.exec(href)?.[1]
        const title = question?.textContent.trim()
        if (!questionId || !title) return []
        const answerId = /(?:[#&]|__|\?)answer_(?:id[-=])?([1-9]\d*)/.exec(href)?.[1]
        const eventId = row.getAttribute('data-id')
        const body = row.querySelector('.markitup-box')?.textContent.trim()
        const date = /\b(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\b/.exec(row.querySelector('.aw-mod-head p.aw-text-color-999')?.textContent ?? '')
        const time = date ? Date.parse(`${date[1]}T${date[2]}:${date[3] ?? '00'}+08:00`) : NaN
        return [{
          id: eventId && /^[a-z0-9_-]{1,64}$/i.test(eventId) ? `activity:${eventId}` : answerId ? `answer:${answerId}` : `question:${questionId}`,
          title: title.slice(0, 512), url: `https://www.jisilu.cn/question/${questionId}${answerId ? `#answer_${answerId}` : ''}`,
          ...(Number.isFinite(time) && { publishedAt: new Date(time).toISOString() }),
          ...(body && { summary: body.slice(0, 512) }),
        }]
      })
    }, markup)
    if (rows.length === 0) throw new Error('Unrecognized Jisilu following response')
    for (const row of rows) if (!items.has(row.id)) items.set(row.id, row)
  }
  return [...items.values()].slice(0, 30)
}

const readJisiluFavorites: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Jisilu requires a browser session')
  const items = new Map<string, { id: string; title: string; url: string }>()
  const visited = new Set<string>([JISILU_FAVORITES])
  let markup: string | undefined
  let account: string | undefined
  for (let index = 0; index < JISILU_PAGE_LIMIT; index++) {
    const snapshot = await page.evaluate((html: string | undefined) => {
      const origin = 'https://www.jisilu.cn'
      if (location.origin !== origin) return { state: 'invalid' } as const
      const loaded = html === undefined
      const view = loaded ? document : new DOMParser().parseFromString(html, 'text/html')
      const accountId = loaded ? String(Reflect.get(globalThis, 'G_USER_ID'))
        : [...view.scripts].map(script => /\bG_USER_ID\s*=\s*(\d+)\s*;/.exec(script.textContent)?.[1]).find(Boolean)
      if (accountId === '0' || (loaded && /^\/(?:account\/)?login(?:\/|$)/.test(location.pathname))) return { state: 'logged-out' } as const
      if (!accountId || !/^[1-9]\d{0,15}$/.test(accountId) || location.pathname !== '/favorite/') return { state: 'invalid' } as const
      const favorites = view.querySelector('.mod-favorite')
      const heading = favorites?.querySelector('h2')
      const count = heading?.querySelector('.badge')?.textContent.trim()
      if (!favorites || !heading?.textContent.trim().startsWith('我的收藏') || !count || !/^\d+$/.test(count)) return { state: 'invalid' } as const
      const rows = [...favorites.querySelectorAll('.aw-feed-list .aw-item h4 a[href]')].slice(0, 30).flatMap((anchor) => {
        const href = anchor.getAttribute('href')
        const title = anchor.textContent.trim()
        if (!href || !title || !URL.canParse(href, origin)) return []
        const target = new URL(href, origin)
        if (target.origin !== origin || target.username || target.password) return []
        const question = /^\/question\/([1-9]\d{0,15})$/.exec(target.pathname)?.[1]
        if (!question) return []
        const answer = /(?:^|__|&)answer_id[-=]([1-9]\d{0,15})(?:$|__|&)/.exec(target.search.slice(1))?.[1]
          ?? /^#answer_([1-9]\d{0,15})$/.exec(target.hash)?.[1]
        return [{
          id: answer ? `answer:${answer}` : `question:${question}`, title: title.slice(0, 512),
          url: `${origin}/question/${question}${answer ? `#answer_${answer}` : ''}`,
        }]
      })
      const next = favorites.querySelector('.pagination li.active + li a[href]')?.getAttribute('href')
      return { state: 'ready', accountId, count: Number(count), rows, next } as const
    }, markup)
    if (snapshot.state === 'logged-out') throw new FeedAuthRequiredError()
    if (snapshot.state !== 'ready' || (snapshot.count > 0 && snapshot.rows.length === 0)) throw new Error('Jisilu favorites unavailable')
    if (account && account !== snapshot.accountId) throw new FeedAuthRequiredError()
    account = snapshot.accountId
    for (const row of snapshot.rows) if (!items.has(row.id)) items.set(row.id, row)
    if (!snapshot.next || items.size >= 30 || index + 1 >= JISILU_PAGE_LIMIT) break
    const next = new URL(snapshot.next, JISILU_FAVORITES)
    if (next.origin !== JISILU_ORIGIN || next.username || next.password || next.search || next.hash
      || !/^\/favorite\/(?:tag-__)?page-[2-9]\d*\/?$/.test(next.pathname) || visited.has(next.href)) break
    visited.add(next.href)
    const response = await sessionFetch(next)
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`Jisilu favorites returned HTTP ${response.status}`)
    markup = await response.text()
  }
  return [...items.values()].slice(0, 30)
}

const readJisiluSearch: LocalFeedReader = async ({ page, args, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Jisilu requires a browser session')
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!/^[^\u0000-\u001f\u007f]{2,128}$/.test(query)) throw new Error('Invalid Jisilu search query')
  const state = await page.evaluate(() => {
    if (location.origin !== 'https://www.jisilu.cn') return 'invalid'
    const id = String(Reflect.get(globalThis, 'G_USER_ID'))
    if (id === '0' || /^\/(?:account\/)?login(?:\/|$)/.test(location.pathname)) return 'logged-out'
    return /^[1-9]\d{0,15}$/.test(id) && location.pathname === '/home/mine/' ? 'ready' : 'invalid'
  })
  if (state === 'logged-out') throw new FeedAuthRequiredError()
  if (state !== 'ready') throw new Error('Unrecognized Jisilu account page')
  const endpoint = new URL('/search/ajax/search/', JISILU_ORIGIN)
  endpoint.search = new URLSearchParams({ type: 'question', q: query, limit: '10' }).toString()
  const response = await sessionFetch(endpoint, { headers: { accept: 'application/json', 'x-requested-with': 'XMLHttpRequest' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Jisilu search returned HTTP ${response.status}`)
  const raw = await response.text()
  if (/\bG_USER_ID\s*=\s*0\s*;/.test(raw)) throw new FeedAuthRequiredError()
  const rows: unknown = JSON.parse(raw)
  if (!Array.isArray(rows)) throw new Error('Invalid Jisilu search results')
  const items = new Map<string, { id: string; title: string; url: string }>()
  for (const value of rows) {
    const row = record(value)
    if (String(row?.type) !== '1' || typeof row?.url !== 'string' || typeof row.name !== 'string') continue
    const id = /^\/?question\/([1-9]\d{0,15})\/?$/.exec(row.url)?.[1]
    const title = row.name.replace(/<[^>]*>/g, '').trim().slice(0, 512)
    if (id && title && !items.has(id)) items.set(id, { id, title, url: `${JISILU_ORIGIN}/question/${id}` })
  }
  if (rows.length > 0 && items.size === 0) throw new Error('Invalid Jisilu question search results')
  return [...items.values()].slice(0, 10)
}

const readEastmoneyWatchlist: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Eastmoney requires a browser session')
  const snapshot = await page.evaluate(async () => {
    if (location.hostname === 'passport2.eastmoney.com') return { state: 'logged-out' } as const
    if (location.origin !== 'https://quote.eastmoney.com' || location.pathname !== '/zixuan/') return { state: 'invalid' } as const
    for (let attempt = 0; attempt < 32; attempt++) {
      const group = document.querySelector('#zxggrouplist li.on a')?.textContent.trim()
      if (document.querySelector('#loginnick') && group) {
        const rows = [...document.querySelectorAll('#allstock #table_m tr[data-quotecode]')].slice(0, 100)
        if (rows.length > 0) return { state: 'ready', group, codes: rows.map(row => row.getAttribute('data-quotecode')) } as const
      }
      await new Promise(resolve => setTimeout(resolve, 125))
    }
    if (!document.querySelector('#loginnick') && document.querySelector('#logind #loginlink')) return { state: 'logged-out' } as const
    return { state: 'invalid' } as const
  })
  if (snapshot.state === 'logged-out') throw new FeedAuthRequiredError()
  if (snapshot.state !== 'ready') throw new Error('Eastmoney watchlist unavailable')
  const items = new Map<string, { id: string; title: string; url: string }>()
  for (const code of snapshot.codes) {
    if (!code || !/^\d{1,4}\.[a-zA-Z0-9_-]{1,32}$/.test(code)) throw new Error('Unrecognized Eastmoney security')
    if (!items.has(code)) items.set(code, {
      id: code, title: `${snapshot.group.slice(0, 80)} · ${code}`, url: `https://quote.eastmoney.com/unify/r/${code}`,
    })
  }
  return [...items.values()]
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function numericId(value: unknown): string | undefined {
  const candidate = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof candidate === 'string' && /^[1-9]\d{0,23}$/.test(candidate) ? candidate : undefined
}

async function eastmoneyJson(sessionFetch: typeof fetch, endpoint: URL): Promise<Record<string, unknown>> {
  const response = await sessionFetch(endpoint, { headers: { 'x-requested-with': 'XMLHttpRequest' } })
  if (!response.ok) throw new Error(`Eastmoney account returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (!payload || payload.re !== true) throw new Error('Invalid Eastmoney account response')
  return payload
}

async function eastmoneyUser(sessionFetch: typeof fetch): Promise<string> {
  const account = record((await eastmoneyJson(sessionFetch, new URL('/api/guba/userinfo', EASTMONEY_ACCOUNT))).result)
  if (account?.user_id === null) throw new FeedAuthRequiredError()
  const uid = numericId(account?.user_id)
  if (!uid) throw new Error('Invalid Eastmoney account identity')
  return uid
}

async function readGubaAuthorUpdates(author: string, fetcher: typeof fetch) {
  const endpoint = new URL('/api/guba/userdynamiclistv2', EASTMONEY_ACCOUNT)
  endpoint.search = new URLSearchParams({ uid: author, pagenum: '1', pagesize: '10', type: '0' }).toString()
  const payload = await eastmoneyJson(fetcher, endpoint)
  if (!Array.isArray(payload.result)) throw new Error('Invalid Guba author updates')
  return payload.result.slice(0, 10).flatMap((value) => {
    const row = record(value)
    if (!row || record(row.post_user)?.user_id !== author || row.post_type !== 0
      || row.post_state !== 0 || row.post_status !== 0 || row.post_checkState !== 0) return []
    const id = numericId(row.post_id)
    const board = record(row.post_guba)?.stockbar_code
    const title = typeof row.post_title === 'string' ? row.post_title.trim().slice(0, 512) : ''
    if (!id || typeof board !== 'string' || !/^[A-Za-z0-9_-]{1,24}$/.test(board) || !title) return []
    const stamp = typeof row.post_publish_time === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(row.post_publish_time)
      ? Date.parse(`${row.post_publish_time.replace(' ', 'T')}+08:00`) : NaN
    return [{ id, title, url: `${GUBA_ORIGIN}/news,${board},${id}.html`, ...(Number.isFinite(stamp) && { publishedAt: new Date(stamp).toISOString() }) }]
  })
}

function readEastmoneyPersonal(kind: 'following' | 'saved'): LocalFeedReader {
  return async ({ page, sessionFetch, fetch }) => {
    if (!page || !sessionFetch) throw new Error('Eastmoney requires a browser session')
    const origin = await page.evaluate(() => location.origin)
    if (origin === 'https://passport2.eastmoney.com') throw new FeedAuthRequiredError()
    if (origin !== EASTMONEY_ACCOUNT) throw new Error('Unrecognized Eastmoney account page')
    const uid = await eastmoneyUser(sessionFetch)
    const following = kind === 'following'
    const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string }>()
    for (let index = 1; index <= 3; index++) {
      const endpoint = new URL(following ? '/api/guba/myfollowperson' : '/api/guba/collectList', EASTMONEY_ACCOUNT)
      endpoint.search = new URLSearchParams(following ? { pageindex: String(index) }
        : { pagenum: String(index), pagesize: '10', uid }).toString()
      const payload = await eastmoneyJson(sessionFetch, endpoint)
      const list = following ? record(payload.result)?.list : payload.result
      if (!Array.isArray(list)) throw new Error('Invalid Eastmoney account list')
      for (const value of list) {
        const row = record(value)
        if (!following && row?.post_type !== 20 && row?.post_type !== '20') continue
        if (!following && (row?.post_state === 1 || row?.post_state === '1')) continue
        const id = numericId(following ? row?.user_id : record(row?.extend)?.ArtCode)
        const name = following ? row?.user_nickname : row?.post_title
        if (!id || typeof name !== 'string' || !name.trim()) throw new Error('Invalid Eastmoney account item')
        const url = following ? `${EASTMONEY_ACCOUNT}/${id}` : `https://caifuhao.eastmoney.com/news/${id}`
        if (!items.has(id)) items.set(id, { id, title: name.trim().slice(0, 512), url })
      }
      if (list.length < 10) break
    }
    if (following) {
      for (const author of [...items.keys()].slice(0, 3)) {
        for (const post of await readGubaAuthorUpdates(author, fetch)) {
          if (!items.has(post.id)) items.set(post.id, post)
        }
      }
    }
    if (await eastmoneyUser(sessionFetch) !== uid) throw new FeedAuthRequiredError()
    return [...items.values()]
  }
}

const readJiuyanFollowing: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Jiuyan requires a browser session')
  const snapshot = await page.evaluate(async () => {
    if (location.origin !== 'https://www.jiuyangongshe.com' || location.pathname !== '/focus') return { state: 'invalid' } as const
    const field = (value: unknown, key: string): unknown => value && typeof value === 'object' ? Reflect.get(value, key) : undefined
    for (let attempt = 0; attempt < 32; attempt++) {
      const nuxt: unknown = Reflect.get(globalThis, '$nuxt')
      const component: unknown = Reflect.get(document.querySelector('.jc-home-main > .jc-main') ?? {}, '__vue__')
      if (field(field(field(nuxt, '$store'), 'state'), 'admin') && component && typeof component === 'object'
        && 'activeName' in component && component.activeName === 'follow'
        && 'systemList' in component && field(component.systemList, 'value') === 0
        && 'loading' in component && 'totalCount' in component && 'articles' in component
        && component.loading === false && typeof component.totalCount === 'number'
        && Number.isSafeInteger(component.totalCount) && Array.isArray(component.articles)) {
        const articles: readonly unknown[] = component.articles
        return { state: 'ready', rows: articles.slice(0, 30).flatMap((article) => {
          if (!article || typeof article !== 'object' || !('article_id' in article) || !('title' in article)) return []
          const id = article.article_id
          const title = article.title
          const time = 'create_time' in article ? article.create_time : undefined
          if (typeof id !== 'string' || !/^[a-z0-9]{6,24}$/.test(id) || typeof title !== 'string') return []
          const publishedAt = typeof time === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time) ? time : undefined
          return [{ id, title: title.replace(/<[^>]*>/g, '').trim().slice(0, 512), ...(publishedAt && { publishedAt }) }]
        }), count: component.totalCount } as const
      }
      await new Promise(resolve => setTimeout(resolve, 125))
    }
    return document.querySelector('.name.lf')?.textContent.trim() === '登录注册'
      ? { state: 'logged-out' } as const : { state: 'invalid' } as const
  })
  if (snapshot.state === 'logged-out') throw new FeedAuthRequiredError()
  if (snapshot.state !== 'ready' || (snapshot.count > 0 && snapshot.rows.length === 0)) throw new Error('Jiuyan following unavailable')
  return [...new Map(snapshot.rows.map(row => [row.id, { ...row, url: `${JIUYAN_ORIGIN}/a/${row.id}` }])).values()]
}

const readXueqiuAuthor: LocalFeedReader = async ({ page, args, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Xueqiu requires a browser session')
  const user = args.user
  if (typeof user !== 'string' || !new RegExp(`^${XUEQIU_UID}$`).test(user)) throw new Error('Invalid Xueqiu author')
  const origin = await page.evaluate(() => location.origin)
  if (origin !== XUEQIU_ORIGIN && origin !== XUEQIU_WWW) throw new Error('Unrecognized Xueqiu page')
  const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string; summary?: string }>()
  for (let index = 1; index <= 2; index++) {
    const endpoint = new URL('/v4/statuses/user_timeline.json', origin)
    endpoint.search = new URLSearchParams({ user_id: user, type: '0', count: '20', page: String(index) }).toString()
    const response = await sessionFetch(endpoint, { headers: { accept: 'application/json' } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    const raw = await response.text()
    if (raw.trimStart().startsWith('<') && /aliyun_waf|id="renderData"/.test(raw)) throw new FeedAuthRequiredError()
    const payload = record(JSON.parse(raw))
    if (String(payload?.error_code) === '400016') throw new FeedAuthRequiredError()
    if (!response.ok || !Array.isArray(payload?.statuses)) throw new Error('Invalid Xueqiu timeline')
    const previousCount = items.size
    for (const value of payload.statuses) {
      const row = record(value)
      const id = numericId(row?.id)
      if (!row || String(row.user_id) !== user || !id || items.has(id)) continue
      const retweet = record(row.retweeted_status)
      const label = [row.title, row.description, retweet?.title, retweet?.description]
        .find(value => typeof value === 'string' && value.trim())
      const title = typeof label === 'string' ? label.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 512) : ''
      if (!title) continue
      const time = row.created_at
      const publishedAt = typeof time === 'number' && Number.isSafeInteger(time)
        && time >= 1_000_000_000_000 && time < 10_000_000_000_000 ? new Date(time).toISOString() : undefined
      const retweetId = numericId(row.retweet_status_id)
      items.set(id, {
        id, title, url: `${XUEQIU_ORIGIN}/${user}/${id}`,
        ...(publishedAt && { publishedAt }), ...(retweetId && { summary: `转发 ${retweetId}` }),
      })
    }
    if (index === 1 && payload.statuses.length > 0 && previousCount === items.size) throw new Error('Invalid Xueqiu author timeline')
    if (payload.statuses.length < 20 || items.size >= 30) break
  }
  return [...items.values()].slice(0, 30)
}

const readTigerFollowing: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Tiger requires a browser session')
  const snapshot = await page.evaluate(() => {
    if (location.origin !== 'https://www.laohu8.com') return { state: 'invalid' } as const
    if (location.pathname.startsWith('/auth/login') || document.querySelector('.site-navbar-side .btn-login')) {
      return { state: 'logged-out' } as const
    }
    if (!/^\/community\/following\/?$/.test(location.pathname)) return { state: 'invalid' } as const
    const serialized = document.querySelector<HTMLTextAreaElement>('textarea#__APP_DATA__')?.value
    if (!serialized || serialized.length > 3_000_000) return { state: 'invalid' } as const
    const payload: unknown = JSON.parse(serialized)
    if (!payload || typeof payload !== 'object' || !('defaultTab' in payload) || payload.defaultTab !== 'following'
      || !('followedTweetData' in payload)) return { state: 'invalid' } as const
    const feed = payload.followedTweetData
    if (!feed || typeof feed !== 'object' || !('list' in feed) || !Array.isArray(feed.list)) return { state: 'invalid' } as const
    const rows: readonly unknown[] = feed.list
    return { state: 'ready', rows: rows.slice(0, 30).flatMap((row) => {
      if (!row || typeof row !== 'object' || !('cardType' in row) || row.cardType !== 'TWEET' || !('cardData' in row)
        || !Array.isArray(row.cardData)) return []
      const data: unknown = row.cardData[0]
      if (!data || typeof data !== 'object' || !('tweetId' in data) || !('title' in data)) return []
      if ('subscribersOnly' in data && data.subscribersOnly && (!('subscribersOnlyAccessible' in data) || data.subscribersOnlyAccessible !== true)) return []
      const id = data.tweetId
      const title = data.title
      if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id) || typeof title !== 'string' || !title.trim()) return []
      const timestamp = 'gmtCreate' in data ? data.gmtCreate : undefined
      const publishedAt = typeof timestamp === 'number' && Number.isSafeInteger(timestamp)
        && timestamp >= 1_000_000_000_000 && timestamp < 10_000_000_000_000 ? new Date(timestamp).toISOString() : undefined
      return [{ id, title: title.trim().slice(0, 512), url: `https://www.laohu8.com/post/${id}`, ...(publishedAt && { publishedAt }) }]
    }), count: rows.length } as const
  })
  if (snapshot.state === 'logged-out') throw new FeedAuthRequiredError()
  if (snapshot.state !== 'ready' || (snapshot.count > 0 && snapshot.rows.length === 0)) throw new Error('Tiger following unavailable')
  return [...new Map(snapshot.rows.map(row => [row.id, row])).values()]
}

/** Account reads for the wave 4 Chinese finance group. */
export const wave4D05Feeds: readonly OpenCliFeedDescriptor[] = [
  xueqiuStockFeeds,
  tradingViewIndicatorFavorites,
  duneCreatorFeeds,
  stocktwitsForYouFeed,
  tonghuashunArticleFavorites,
  investingChinaWatchlists,
  investingEnglishAuthorNotifications,
  yahooFinancePortfolioNews,
  coinDeskMostReadFeed,
  marketWatchNewsOperations,
  economistMostReadFeed,
  glassnodeStudioGainers,
  lixingerFeed,
  futuCommunityFeed,
  panzhongbaoFeed,
  tencentWatchlistFeed,
  gelongFollowingFeed,
  defineFeedSource('集思录', JISILU_ORIGIN, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: `${JISILU_ORIGIN}/home/mine/`,
      args: {}, maxRequests: JISILU_PAGE_LIMIT,
      authCookies: { url: `${JISILU_ORIGIN}/home/mine/`, names: ['kbzw__user_login'] },
      fields: { publishedAt: 'publishedAt', summary: 'summary' }, read: readJisiluFollowing,
    },
    F6: {
      driver: 'local', browser: true, authentication: 'required', origin: JISILU_FAVORITES,
      args: {}, maxRequests: JISILU_PAGE_LIMIT - 1,
      authCookies: { url: JISILU_FAVORITES, names: ['kbzw__user_login'] }, read: readJisiluFavorites,
    },
  }, {
    loginUrl: `${JISILU_ORIGIN}/login/`,
    search: {
      flow: 'F3',
      command: {
        driver: 'local', browser: true, authentication: 'required', origin: `${JISILU_ORIGIN}/home/mine/`,
        args: {}, maxRequests: 1,
        authCookies: { url: `${JISILU_ORIGIN}/home/mine/`, names: ['kbzw__user_login'] },
        input: { kind: 'query', argument: 'query', pattern: '[^\\u0000-\\u001f\\u007f]{2,128}' },
        parameters: [{ name: 'query', required: true }], read: readJisiluSearch,
      },
    },
  }),
  defineFeedSource('东方财富', 'https://www.eastmoney.com', {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: EASTMONEY_WATCHLIST, args: {},
      authCookies: { url: EASTMONEY_WATCHLIST, names: EASTMONEY_SESSION_COOKIES }, read: readEastmoneyWatchlist,
    },
    F6: {
      driver: 'local', browser: true, authentication: 'required', origin: `${EASTMONEY_ACCOUNT}/`, args: {},
      networkOrigins: [EASTMONEY_ACCOUNT], maxRequests: 5,
      authCookies: { url: `${EASTMONEY_ACCOUNT}/`, names: EASTMONEY_SESSION_COOKIES }, read: readEastmoneyPersonal('saved'),
    },
  }, { loginUrl: EASTMONEY_WATCHLIST }),
  defineFeedSource('东方财富股吧', GUBA_ORIGIN, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: `${EASTMONEY_ACCOUNT}/`, args: {},
      networkOrigins: [EASTMONEY_ACCOUNT], maxRequests: 8, fields: { publishedAt: 'publishedAt' },
      authCookies: { url: `${EASTMONEY_ACCOUNT}/`, names: EASTMONEY_SESSION_COOKIES }, read: readEastmoneyPersonal('following'),
    },
  }, { loginUrl: EASTMONEY_LOGIN }),
  defineFeedSource('韭研公社', JIUYAN_ORIGIN, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: `${JIUYAN_ORIGIN}/focus`, args: {},
      authCookies: { url: `${JIUYAN_ORIGIN}/focus`, names: ['SESSION', 'admin'] },
      fields: { publishedAt: 'publishedAt' }, read: readJiuyanFollowing,
    },
  }, { loginUrl: `${JIUYAN_ORIGIN}/focus` }),
  defineFeedSource('老虎社区', TIGER_ORIGIN, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: TIGER_FOLLOWING, args: {},
      authStorage: { origin: TIGER_ORIGIN, names: ['lscache-TIGER.SSO.TOKEN'] },
      fields: { publishedAt: 'publishedAt' }, read: readTigerFollowing,
    },
  }, { loginUrl: `${TIGER_ORIGIN}/auth/login?next=${encodeURIComponent(TIGER_FOLLOWING)}` }),
  defineFeedSource('雪球', XUEQIU_WWW, {
    F5: {
      driver: 'local', browser: true, authentication: 'required', origin: `${XUEQIU_WWW}/`, args: {},
      input: { kind: 'account', argument: 'user', pattern: XUEQIU_UID }, parameters: [{ name: 'user', required: true }],
      networkOrigins: [XUEQIU_ORIGIN, XUEQIU_WWW], maxRequests: 2,
      authCookies: { url: `${XUEQIU_WWW}/v4/statuses/user_timeline.json`, names: ['xq_a_token', 'u'] },
      fields: { publishedAt: 'publishedAt', summary: 'summary' }, read: readXueqiuAuthor,
    },
  }),
]
