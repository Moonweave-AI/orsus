/** Saved Investing.com instruments, scoped to the signed-in regional account and portfolio membership. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { decimal, record, text } from '../wave4/d01-transport.ts'

const numeric = /^[1-9]\d{0,19}$/
const retainedId = /^portfolio:([1-9]\d{0,19}):([1-9]\d{0,19})$/
const portfolioApi = 'https://api.investing.com/api/portfolio/'
const instrumentsApi = 'https://endpoints.investing.com/pd-instruments/v1/instruments'

interface Instrument {
  title: string
  url: string
  content: string
  summary?: string
  publishedAt?: string
}

interface Membership {
  portfolio: string
  title: string
  type: 'watchlist' | 'position'
  instrument: string
}

function accountPage(expectedOrigin: string): { userId: string; sessionId: string } | null {
  if (location.origin !== expectedOrigin || location.pathname !== '/') throw new Error('Unexpected Investing.com account page')
  const script = document.getElementById('__NEXT_DATA__')?.textContent
  if (!script) throw new Error('Investing.com account page unavailable')
  function object(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  }
  const data = object(JSON.parse(script))
  const auth = object(object(object(object(data.props).pageProps).state).authStore)
  if (auth.isLoggedIn === false) return null
  const rawUserId = object(auth.user).userId
  const userId = typeof rawUserId === 'string' || typeof rawUserId === 'number' ? String(rawUserId) : ''
  if (data.page !== '/' || auth.isLoggedIn !== true || !/^[1-9]\d{0,19}$/.test(userId)) throw new Error('Invalid Investing.com account')
  return { userId, sessionId: typeof auth.sessionId === 'string' ? auth.sessionId : '' }
}

function account(value: unknown): { userId: string; sessionId: string } | null {
  if (value === null) return null
  const row = record(value)
  const userId = text(row.userId)
  if (!numeric.test(userId) || typeof row.sessionId !== 'string' || !row.sessionId
    || row.sessionId.length > 4096 || !/^[\x21-\x7e]+$/.test(row.sessionId)) throw new Error('Invalid Investing.com account session')
  return { userId, sessionId: row.sessionId }
}

function memberships(payload: unknown): Membership[] {
  const portfolios = record(payload).portfolios
  if (!Array.isArray(portfolios)) throw new Error('Invalid Investing.com saved portfolios')
  const rows: Membership[] = []
  const seen = new Set<string>()
  for (const value of portfolios) {
    const list = record(value)
    if (list.portfolio_type !== 'watchlist' && list.portfolio_type !== 'position') throw new Error('Invalid Investing.com portfolio type')
    const id = decimal(list.id)
    const title = text(list.name)
    if (!numeric.test(id) || !title || !Array.isArray(list.pair_ids) || seen.has(id)) throw new Error('Invalid Investing.com saved portfolio')
    seen.add(id)
    const members = new Set<string>()
    for (const raw of list.pair_ids) {
      const instrument = decimal(raw)
      if (!numeric.test(instrument)) throw new Error('Invalid Investing.com saved instrument')
      if (members.has(instrument)) continue
      members.add(instrument)
      rows.push({ portfolio: id, title, type: list.portfolio_type, instrument })
    }
  }
  if (rows.length > 1000) throw new Error('Investing.com saved instruments exceed the collection request budget')
  return rows
}

async function responseJson(transport: typeof fetch, url: URL | string, headers: Record<string, string>): Promise<unknown> {
  const response = await transport(url, { headers })
  if (url === portfolioApi && (response.status === 401 || response.status === 403)) throw new FeedAuthRequiredError()
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Invalid Investing.com saved instrument response')
  const payload: unknown = await response.json()
  const errors = record(payload)['@errors']
  if (Array.isArray(errors) && errors.includes('Core API respond with invalid status: 400')) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Investing.com saved instruments returned HTTP ${response.status}`)
  return payload
}

function instrumentRows(payload: unknown, requested: ReadonlySet<string>, origin: string): Map<string, Instrument> {
  if (!Array.isArray(payload) || payload.length !== requested.size) throw new Error('Incomplete Investing.com saved instruments')
  const rows = new Map<string, Instrument>()
  for (const raw of payload) {
    const row = record(raw)
    const id = decimal(row.id)
    const title = text(row.short_name)
    const symbol = text(row.display_symbol)
    const path = text(row.link)
    if (!requested.has(id) || rows.has(id) || !title || !symbol || !/^\/[a-z-]+\/[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/.test(path)) {
      throw new Error('Invalid Investing.com instrument identity')
    }
    const price = record(row.price)
    const stamp = Date.parse(text(price.last_price_timestamp))
    const currency = text(row.currency_code)
    const last = price.last
    const quoted = typeof last === 'number' && Number.isFinite(last) && /^[A-Z]{3}$/.test(currency) && Number.isFinite(stamp)
    const summary = quoted ? `${last} ${currency}${typeof price.change_percent === 'number' && Number.isFinite(price.change_percent) ? ` · ${price.change_percent}%` : ''}` : undefined
    const content = [`${title} (${symbol})`, `Instrument ID: ${id}`, ...(summary ? [summary] : [])].join('\n')
    rows.set(id, { title: `${title} (${symbol})`, url: origin + path, content,
      ...(summary && { summary }), ...(quoted && { publishedAt: new Date(stamp).toISOString() }) })
  }
  return rows
}

function savedReader(origin: string, domainId: string, detail: boolean): LocalFeedReader {
  return async ({ page, sessionFetch, args }) => {
    if (!page || !sessionFetch) throw new FeedAuthRequiredError()
    const actor = account(await page.evaluate(accountPage, origin))
    if (!actor) throw new FeedAuthRequiredError()
    const headers = { accept: 'application/json', 'domain-id': domainId, 'ses-id': actor.sessionId }
    const selected = detail && typeof args.id === 'string' ? retainedId.exec(args.id) : undefined
    if (detail && !selected) throw new Error('Invalid Investing.com saved item selection')
    let members = memberships(await responseJson(sessionFetch, portfolioApi, headers))
    if (selected) {
      members = members.filter(member => member.portfolio === selected[1] && member.instrument === selected[2])
      if (members.length !== 1) throw new Error('Investing.com item is no longer saved in the selected portfolio')
    }
    const ids = [...new Set(members.map(member => member.instrument))]
    const instruments = new Map<string, Instrument>()
    for (let offset = 0; offset < ids.length; offset += 100) {
      const batch = ids.slice(offset, offset + 100)
      const url = new URL(instrumentsApi)
      for (const id of batch) url.searchParams.append('instrument_ids', id)
      url.searchParams.set('domain_id', domainId)
      url.searchParams.set('strict', 'false')
      const payload = await responseJson(sessionFetch, url, { accept: 'application/json' })
      for (const [id, row] of instrumentRows(payload, new Set(batch), origin)) instruments.set(id, row)
    }
    if (account(await page.evaluate(accountPage, origin))?.userId !== actor.userId) throw new FeedAuthRequiredError()
    return members.map((member): ParsedFeedItem => {
      const instrument = instruments.get(member.instrument)
      if (!instrument) throw new Error('Missing Investing.com saved instrument')
      const id = `portfolio:${member.portfolio}:${member.instrument}`
      const membership = `${member.title} · ${member.type === 'position' ? 'Holdings' : 'Watchlist'}`
      return { id, title: `${member.title} · ${instrument.title}`, url: instrument.url,
        ...(instrument.summary && { summary: instrument.summary }), ...(instrument.publishedAt && { publishedAt: instrument.publishedAt }),
        ...(detail && { content: { text: `${membership}\n${instrument.content}`, format: 'text', truncated: true } }) }
    })
  }
}

function savedSource(sourceName: string, origin: string, domainId: string): OpenCliFeedDescriptor {
  const authPage: FeedPageActor = { url: `${origin}/`, verifyActor: async page => account(await page.evaluate(accountPage, origin))?.userId ?? null }
  const common = {
    driver: 'local', browser: true, authentication: 'required', origin: `${origin}/`, authPage,
    networkOrigins: ['https://api.investing.com', 'https://endpoints.investing.com'], maxRequests: 11, args: {},
  } as const
  const detailCommand: FeedCommand = {
    ...common, maxRequests: 2, input: { kind: 'account', argument: 'id', pattern: retainedId.source.slice(1, -1) },
    parameters: [{ name: 'id', required: true }], read: savedReader(origin, domainId, true),
  }
  return defineFeedSource(sourceName, origin, { F6: { ...common, read: savedReader(origin, domainId, false) } }, {
    loginUrl: `${origin}/portfolio/`, detail: { input: 'id', command: detailCommand },
  })
}

/** Actual saved instruments from all watchlist and holdings portfolios; private positions and transaction amounts are not returned. */
export const investingSavedInstrumentFeeds: readonly OpenCliFeedDescriptor[] = [
  savedSource('Investing.com', 'https://www.investing.com', '1'),
  savedSource('英为财情Investing.com', 'https://cn.investing.com', '6'),
]
