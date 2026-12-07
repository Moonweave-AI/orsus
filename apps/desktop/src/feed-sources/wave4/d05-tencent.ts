/** Read-only Tencent Web watchlist quotes from the account’s selected group. */
import { parseTencentSecurityQuote, tencentQuoteUrl, tencentSecuritySymbol } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type FeedPageActor, type FeedCommand } from '../../feed-descriptor.ts'

const origin = 'https://gu.qq.com'
const watchlist = origin + '/i/'
const newsDetailPattern = 'https://gu\\.qq\\.com/resources/shy/news/detail-v2/index\\.html#/index\\?id=(ne[skujnw](SN[0-9]{14}[a-fA-F0-9]{8}))(?:&s=b)?'
const newsDetailUrl = new RegExp(`^${newsDetailPattern}$`)
const publicDetailPattern = `(?:${newsDetailPattern}|https://gu\\.qq\\.com/(?:[a-z]{2}[A-Za-z0-9][A-Za-z0-9._-]{0,31}))`

const watchlistActor: FeedPageActor = {
  url: watchlist,
  async verifyActor(page) {
    const actor: unknown = await page.evaluate(() => {
      if (location.origin !== 'https://gu.qq.com' || !/^\/i\/(?:index\.html)?$/.test(location.pathname)) return null
      const info: unknown = Reflect.get(globalThis, 'loginData')
      if (!info || typeof info !== 'object') return null
      const account = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : null
      if ('loginType' in info && info.loginType === 'qq' && 'qq_fskey' in info && info.qq_fskey && 'qq_openid' in info && info.qq_openid) {
        return account('QQuin' in info && info.QQuin || info.qq_openid)
      }
      if ('loginType' in info && info.loginType === 'wx' && 'w_openid' in info && info.w_openid && 'w_token' in info && info.w_token) {
        return account('QQuin' in info && info.QQuin || info.w_openid)
      }
      return null
    })
    if (actor === null) return null
    if (typeof actor !== 'string' || !/^[A-Za-z0-9@._-]{1,128}$/.test(actor)) throw new Error('Invalid Tencent account')
    return actor
  },
}

const readWatchlist: LocalFeedReader = async ({ page, actor, args }) => {
  if (!page || !actor) throw new FeedAuthRequiredError()
  const selected = args.group
  if (selected !== undefined && (typeof selected !== 'string' || !/^[1-9]\d{0,11}$/.test(selected))) {
    throw new Error('Invalid Tencent watchlist group')
  }
  await page.wait({ selector: '.zxg-stocklist, #ptlogin-node' })
  const snapshot = await page.evaluate(async (expectedActor, selectedGroup) => {
    if (location.origin !== 'https://gu.qq.com' || !/^\/i\/(?:index\.html)?$/.test(location.pathname)) return { state: 'invalid' } as const
    const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
    const field = (value: unknown, key: string): unknown => object(value) ? value[key] : undefined
    const scalar = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : ''
    const login = () => {
      const raw: unknown = Reflect.get(globalThis, 'loginData')
      const info = object(raw) ? raw : undefined
      if (info?.loginType === 'qq' && info.qq_fskey && info.qq_openid) return scalar(info.QQuin || info.qq_openid)
      if (info?.loginType === 'wx' && info.w_openid && info.w_token) return scalar(info.QQuin || info.w_openid)
      return null
    }
    if (login() !== expectedActor) return { state: 'logged-out' } as const
    const app: unknown = Reflect.get(globalThis, 'app')
    const model = field(field(field(field(field(app, 'page'), 'views'), 'stock'), 'models'), 'group')
    if (!object(model)) return { state: 'invalid' } as const
    const getter = model.get
    const subscribe = model.on
    const unsubscribe = model.off
    if (typeof getter !== 'function' || typeof subscribe !== 'function' || typeof unsubscribe !== 'function') return { state: 'invalid' } as const
    const get = (name: string): unknown => Reflect.apply(getter, model, [name])
    const on = (name: string, listener: () => void) => { Reflect.apply(subscribe, model, [name, listener]) }
    const off = (name: string, listener: () => void) => { Reflect.apply(unsubscribe, model, [name, listener]) }
    const active = scalar(get('groupid'))
    const group = selectedGroup === undefined ? active : selectedGroup
    const tab = [...document.querySelectorAll<HTMLElement>('.zxg-group li.g_li[data-gid]')]
      .find(element => element.getAttribute('data-gid') === group)
    const groupName = tab?.querySelector('.g_name')?.textContent.trim()
    if (!tab || !groupName || !/^[1-9]\d{0,11}$/.test(group)) return { state: 'invalid' } as const
    if (active !== group) {
      const ready = await new Promise<boolean>((resolve) => {
        const finish = (value: boolean) => {
          clearTimeout(timer)
          off('render', update)
          resolve(value)
        }
        const update = () => { if (scalar(get('groupid')) === group) finish(true) }
        const timer = setTimeout(() => { finish(false) }, 2500)
        on('render', update)
        tab.click()
      })
      if (!ready) return { state: 'invalid' } as const
    }
    if (login() !== expectedActor) return { state: 'logged-out' } as const
    if (scalar(get('groupid')) !== group
      || document.querySelector('.zxg-group .active[data-gid]')?.getAttribute('data-gid') !== group) return { state: 'invalid' } as const
    const rows = get('StockList')
    if (!object(rows)) return { state: 'invalid' } as const
    const items = []
    for (const row of Object.values(rows)) {
      if (!object(row)) return { state: 'invalid' } as const
      const getter = row.get
      if (typeof getter !== 'function') return { state: 'invalid' } as const
      const getQuote = (name: string): unknown => Reflect.apply(getter, row, [name])
      const symbol = getQuote('ftsymbol')
      const name = getQuote('name')
      const price = getQuote('latestPrice')
      const change = getQuote('updownLimit')
      const ratio = getQuote('updownExtent')
      if (typeof symbol !== 'string' || !/^[a-z]{2}[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(symbol)
        || typeof name !== 'string' || !name.trim()
        || !(typeof price === 'number' && Number.isFinite(price) || typeof price === 'string' && price.trim() && price.length <= 80)
        || typeof change !== 'number' || !Number.isFinite(change) || typeof ratio !== 'number' || !Number.isFinite(ratio)) return { state: 'invalid' } as const
      const lines = [`分组：${groupName}`, `证券：${name.trim()} (${symbol})`, `${typeof price === 'number' ? '最新价' : '行情状态'}：${price}`, `涨跌额：${change}`, `涨跌幅：${(ratio * 100).toFixed(2)}%`]
      for (const [key, label] of [['yesterdatPrice', '昨收'], ['todayPrice', '今开'], ['highPrice', '最高'], ['lowPrice', '最低'], ['volume', '成交量'], ['turnover', '成交额']] as const) {
        const value = getQuote(key)
        if (typeof value === 'number' && Number.isFinite(value)) lines.push(`${label}：${value}`)
      }
      items.push({ id: `stock:${group}:${symbol}`, title: `${groupName} · ${name.trim()}`, url: `https://gu.qq.com/${symbol}`,
        summary: lines.slice(2, 5).join(' · '), content: lines.join('\n') })
    }
    if (login() !== expectedActor) return { state: 'logged-out' } as const
    return { state: 'ready', items } as const
  }, actor, selected)
  if (snapshot.state === 'logged-out') throw new FeedAuthRequiredError()
  if (snapshot.state !== 'ready') throw new Error('Tencent Watchlist quotes unavailable')
  return snapshot.items
}

/** Current native group when omitted, or all quoted securities in the explicitly selected group. */
export const tencentWatchlistCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: watchlist, args: {}, authPage: watchlistActor,
  input: { kind: 'channel', argument: 'group', pattern: '[1-9][0-9]{0,11}', optional: true },
  parameters: [{ name: 'group', required: false }], fields: { content: 'content', contentFormat: 'text' }, read: readWatchlist,
} as const satisfies FeedCommand

const readPublicNews: LocalFeedReader = async ({ page, args, fetch }) => {
  const url = typeof args.article === 'string' ? args.article : ''
  const symbol = tencentSecuritySymbol(url)
  if (symbol) {
    const response = await fetch(tencentQuoteUrl(symbol), { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`Tencent quotes returned HTTP ${response.status}`)
    const item = parseTencentSecurityQuote(await response.text(), symbol)
    return [{ ...item, content: item.content?.text }]
  }
  if (!page) throw new Error('Tencent news requires a browser')
  const match = newsDetailUrl.exec(url)
  const id = match?.[1]
  const nativeId = match?.[2]
  if (!id || !nativeId) throw new Error('Invalid Tencent news link')
  await page.goto(url)
  await page.wait({ selector: '#news-text p.speech-readable, .vip-box' })
  const article = await page.evaluate((expectedUrl, expectedId) => {
    if (location.href !== expectedUrl) return null
    const root = document.querySelector('#news-body')
    if (!root || root.querySelector('.vip-box')) return null
    const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
    const raw: unknown = Reflect.get(root, '__vue__')
    const view = object(raw) ? raw : undefined
    const item = view?.rssItem
    const scalar = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : ''
    if (!view || !object(item) || view.showError !== false || view.isRestricted || item.id !== expectedId || scalar(item.publish_status) !== '1'
      || scalar(item.is_deleted) === '1' || (item.charge_type !== undefined && scalar(item.charge_type) !== '0')) return null
    const title = root.querySelector('#news_title')?.textContent.trim()
    const content = [...root.querySelectorAll('#news-text p.speech-readable')]
      .map(paragraph => paragraph.textContent.trim()).filter(Boolean).join('\n\n')
    return title && content ? { title, content } : null
  }, url, nativeId)
  if (!article) throw new Error('Tencent public news body unavailable')
  return [{ id, url, ...article }]
}

/** Native Tencent watchlist quote updates and publicly readable stock news. */
export const tencentWatchlistFeed = defineFeedSource('腾讯自选股', origin, {
  F2: tencentWatchlistCommand,
}, {
  loginUrl: watchlist,
  detail: {
    input: 'url',
    command: {
      driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: ['https://qt.gtimg.cn'], maxRequests: 1,
      input: { kind: 'url', argument: 'article', pattern: publicDetailPattern },
      parameters: [{ name: 'article', required: true }],
      fields: { content: 'content', contentFormat: 'text' },
      read: readPublicNews,
    },
  },
})
