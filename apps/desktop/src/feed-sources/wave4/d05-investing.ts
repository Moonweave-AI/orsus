/** Owner watchlists and followed-author notifications supplied by Investing.com. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://cn.investing.com'
const home = `${origin}/`
const portfolio = `${origin}/portfolio/`
const englishOrigin = 'https://www.investing.com'
const englishHome = `${englishOrigin}/`

interface WatchlistInstrument {
  id: string
  name: string
  symbol: string
  url: string
  summary?: string
  publishedAt?: string
}

function accountPage(expected: string, readWatchlists: boolean) {
  const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
  const identifier = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  if (location.origin !== expected || location.pathname !== '/') throw new Error('Unexpected Investing.com home')
  const script = document.getElementById('__NEXT_DATA__')?.textContent
  if (!script) throw new Error('Investing.com account page unavailable')
  const parsed: unknown = JSON.parse(script)
  const data = record(parsed)
  const state = record(record(record(data.props).pageProps).state)
  const auth = record(state.authStore)
  if (auth.isLoggedIn === false) return null
  const userId = identifier(record(auth.user).userId)
  if (data.page !== '/' || auth.isLoggedIn !== true || !/^[1-9]\d{0,19}$/.test(userId)) throw new Error('Invalid Investing.com account')
  const watchlists: { id: string; title: string; members: string[] }[] = []
  if (readWatchlists) {
    const lists = record(state.portfolioStore).watchlists
    if (!Array.isArray(lists)) throw new Error('Investing.com watchlists unavailable')
    const watchlistRows: readonly unknown[] = lists
    for (const value of watchlistRows.slice(0, 10)) {
      const row = record(value)
      const id = identifier(row.id)
      const title = typeof row.name === 'string' ? row.name.trim().slice(0, 200) : ''
      if (row.portfolio_type !== 'watchlist' || !/^[1-9]\d{0,19}$/.test(id) || !title || !Array.isArray(row.pair_ids)) {
        throw new Error('Invalid Investing.com watchlist')
      }
      const members = new Set<string>()
      const pairIds: readonly unknown[] = row.pair_ids
      for (const pair of pairIds.slice(0, 20)) {
        const key = identifier(pair)
        if (!/^[1-9]\d{0,19}$/.test(key)) throw new Error('Invalid Investing.com watchlist instrument')
        members.add(key)
      }
      watchlists.push({ id, title, members: [...members] })
    }
  }
  return { userId, watchlists }
}

async function watchlistInstruments(ids: readonly string[]): Promise<WatchlistInstrument[]> {
  const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
  const identifier = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  if (location.origin !== 'https://cn.investing.com' || location.pathname !== '/') throw new Error('Unexpected Investing.com home')
  const batches = [ids.slice(0, 100), ids.slice(100)].filter(batch => batch.length > 0)
  const groups = await Promise.all(batches.map(async (batch) => {
    const url = new URL('https://endpoints.investing.com/pd-instruments/v1/instruments')
    for (const id of batch) url.searchParams.append('instrument_ids', id)
    url.searchParams.set('domain_id', '6')
    url.searchParams.set('strict', 'false')
    let response: Response
    try {
      response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5_000) })
    } catch (error) {
      // The watchlist remains readable if the separate public instrument service is unavailable.
      if (error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError') return []
      throw error
    }
    if (!response.ok) return []
    if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Invalid Investing.com instrument response')
    const body = await response.text()
    if (body.length > 1024 * 1024) throw new Error('Investing.com instrument response exceeded its limit')
    const rows: unknown = JSON.parse(body)
    if (!Array.isArray(rows) || rows.length > batch.length) throw new Error('Invalid Investing.com instruments')
    const requested = new Set(batch)
    return rows.flatMap((value: unknown): WatchlistInstrument[] => {
      const row = record(value)
      const price = record(row.price)
      const id = identifier(row.id)
      const name = typeof row.short_name === 'string' ? row.short_name.trim().slice(0, 200) : ''
      const symbol = typeof row.display_symbol === 'string' ? row.display_symbol.trim().slice(0, 40) : ''
      const path = typeof row.link === 'string' ? row.link : ''
      if (!requested.has(id) || !name || !symbol || !/^\/[a-z-]+\/[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/.test(path)) return []
      const stamp = typeof price.last_price_timestamp === 'string' ? Date.parse(price.last_price_timestamp) : NaN
      const change = typeof price.change_percent === 'number' && Number.isFinite(price.change_percent) ? ` · ${price.change_percent}%` : ''
      const quote = typeof price.last === 'number' && Number.isFinite(price.last) && Number.isFinite(stamp)
        && typeof row.currency_code === 'string' && /^[A-Z]{3}$/.test(row.currency_code)
        ? { summary: `${price.last} ${row.currency_code}${change}`, publishedAt: new Date(stamp).toISOString() } : {}
      return [{ id, name, symbol, url: location.origin + path, ...quote }]
    })
  }))
  return groups.flat()
}

const actor: FeedPageActor = {
  url: home,
  verifyActor: async page => (await page.evaluate(accountPage, origin, false))?.userId ?? null,
}

const read: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const account = await page.evaluate(accountPage, origin, true)
  if (!account) throw new FeedAuthRequiredError()
  const ids = [...new Set(account.watchlists.flatMap(list => list.members))]
  const instruments = new Map((await page.evaluate(watchlistInstruments, ids)).map(instrument => [instrument.id, instrument]))
  const items = new Map<string, { id: string; title: string; url?: string; summary?: string; publishedAt?: string }>()
  for (const list of account.watchlists) {
    const id = `watchlist:${list.id}`
    if (items.has(id)) continue
    items.set(id, { id, title: list.title, url: portfolio })
    for (const member of list.members) {
      const pair = `${id}:${member}`
      const instrument = instruments.get(member)
      items.set(pair, instrument ? {
        id: pair, title: `${list.title} · ${instrument.name} (${instrument.symbol})`, url: instrument.url,
        ...(instrument.summary && { summary: instrument.summary }),
        ...(instrument.publishedAt && { publishedAt: instrument.publishedAt }),
      } : { id: pair, title: `${list.title} · 标的编号 ${member}` })
    }
  }
  return [...items.values()]
}

/** The owner's Chinese Investing.com watchlists and available native instrument quotes. */
export const investingChinaWatchlists = defineFeedSource('英为财情Investing.com', origin, {
  F2: { driver: 'local', browser: true, authentication: 'required', origin: home, authPage: actor, args: {}, read },
}, { loginUrl: portfolio })

async function authorNotifications() {
  const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
  const identifier = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  if (location.href !== 'https://www.investing.com/') throw new Error('Unexpected Investing.com home')
  const script = document.getElementById('__NEXT_DATA__')?.textContent
  if (!script) throw new Error('Investing.com account page unavailable')
  const parsed: unknown = JSON.parse(script)
  const data = record(parsed)
  const props = record(record(data.props).pageProps)
  const auth = record(record(props.state).authStore)
  if (auth.isLoggedIn === false) return null
  const token = props.accessToken
  const account = identifier(record(auth.user).userId)
  if (data.page !== '/' || auth.isLoggedIn !== true || !/^[1-9]\d{0,19}$/.test(account)) throw new Error('Invalid Investing.com account')
  if (typeof token !== 'string' || token.length > 16_384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null
  const payload = token.split('.')[1]
  if (!payload) return null
  let claims: Record<string, unknown>
  try {
    const parsedClaims: unknown = JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/')))
    claims = record(parsedClaims)
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof DOMException && error.name === 'InvalidCharacterError') return null
    throw error
  }
  if (identifier(claims.user_id) !== account || typeof claims.exp !== 'number'
    || !Number.isSafeInteger(claims.exp) || claims.exp <= Date.now() / 1000) return null

  const signal = AbortSignal.timeout(12_000)
  const options = {
    credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
    headers: { accept: 'application/json', authorization: 'Bearer ' + token },
  } as const
  const [authorsResponse, notificationsResponse] = await Promise.all([
    fetch('https://endpoints.investing.com/alerts/v1/personal-alerts/authors', options),
    fetch('https://endpoints.investing.com/alerts/v1/personal-alerts/feed?limit=100', options),
  ])
  if (authorsResponse.status === 401 || notificationsResponse.status === 401) return null
  const [authors, notifications] = await Promise.all([authorsResponse, notificationsResponse].map(async (response) => {
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('Investing.com author notifications unavailable')
    const text = await response.text()
    if (text.length > 512 * 1024) throw new Error('Investing.com notification response exceeded its limit')
    const parsed: unknown = JSON.parse(text)
    return parsed
  }))
  const items = record(notifications).items
  if (!Array.isArray(authors) || !Array.isArray(items) || items.length > 100) {
    throw new Error('Invalid Investing.com author notifications')
  }
  const active = new Set(authors.map((value: unknown) => record(value)).filter(row => row.is_active === true && row.domain_id === 1)
    .map(row => identifier(row.author_id)).filter(id => /^[1-9]\d{0,19}$/.test(id)))
  const links = new Map<string, { id: string; type: string; path: string }>()
  if (active.size > 0) {
    const notificationRows: readonly unknown[] = items
    for (const value of notificationRows) {
      const row = record(value)
      const href = typeof row.site_url === 'string' && URL.parse(row.site_url, location.origin)
      if (!href || href.origin !== location.origin || href.username || href.password) continue
      const match = /^\/(analysis|news)\/(?:[a-z0-9-]+\/)?[a-z0-9-]+-([1-9]\d{0,19})$/i.exec(href.pathname)
      if (!match?.[1] || !match[2]) continue
      links.set(`${match[1]}:${match[2]}`, { id: match[2], type: match[1], path: href.pathname })
      if (links.size === 8) break
    }
  }
  const entries = [...links.values()]
  const groups = []
  for (const chunk of [entries.slice(0, 4), entries.slice(4)]) {
    groups.push(await Promise.all(chunk.map(async ({ id, type, path }) => {
      const response = await fetch(
        `https://endpoints.investing.com/news-delivery/api/v2/articles/delivery/domains/1/${type}/${id}?body_format=link`, options,
      )
      if (response.status === 401) return null
      if (response.status === 404) return []
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('Investing.com article metadata unavailable')
      const text = await response.text()
      if (text.length > 512 * 1024) throw new Error('Investing.com article response exceeded its limit')
      const parsed: unknown = JSON.parse(text)
      const row = record(parsed)
      const title = typeof row.title === 'string' ? row.title.trim().slice(0, 512) : ''
      const stamp = typeof row.published_at === 'string' ? Date.parse(row.published_at) : NaN
      if (row.article_type !== type || row.domain_id !== 1 || identifier(row.id) !== id || row.link !== path
        || !active.has(identifier(row.created_by)) || !title || !Number.isFinite(stamp)) return []
      return [{ id: `${type}:${id}`, title, url: location.origin + path, publishedAt: new Date(stamp).toISOString() }]
    })))
  }
  const results = groups.flat()
  if (results.some(result => result === null)) return null
  return results.flatMap(result => result ?? [])
}

const readEnglishAuthorNotifications: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const items = await page.evaluate(authorNotifications)
  if (!items) throw new FeedAuthRequiredError()
  return items
}

/** Article alerts from active author follows on the English Investing.com account. */
export const investingEnglishAuthorNotifications = defineFeedSource('Investing.com', englishOrigin, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: englishHome, args: {},
    authPage: { url: englishHome, verifyActor: async page => (await page.evaluate(accountPage, englishOrigin, false))?.userId ?? null },
    read: readEnglishAuthorNotifications,
  },
}, { loginUrl: `${englishHome}portfolio/` })
