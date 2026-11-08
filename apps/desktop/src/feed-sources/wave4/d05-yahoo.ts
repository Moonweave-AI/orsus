/** Yahoo Finance ranked homepage news, watchlist updates, and saved watchlists. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://finance.yahoo.com'
const watchlists = `${origin}/watchlists`
const exportsOrigin = 'https://query1.finance.yahoo.com'
const watchlistLimit = 20

async function accountPage(readNews: boolean, view: 'watchlist' | 'home', homepage?: string) {
  const path = view === 'home' ? '' : '/watchlists'
  const currentPath = location.pathname.replace(/\/$/, '')
  const redirectedGuest = view === 'watchlist' && currentPath === '/research-hub/screener'
  if (location.origin !== 'https://finance.yahoo.com' || (currentPath !== path && !redirectedGuest)) {
    throw new Error('Unexpected Yahoo Finance account page')
  }
  const yahoo: unknown = Reflect.get(window, 'YAHOO')
  const context: unknown = yahoo && typeof yahoo === 'object' ? Reflect.get(yahoo, 'context') : undefined
  if (!context || typeof context !== 'object') throw new Error('Yahoo Finance account state unavailable')
  const authenticated: unknown = Reflect.get(context, 'authed')
  if (authenticated === '0') return null
  if (redirectedGuest) throw new Error('Unexpected Yahoo Finance account page')
  const user: unknown = Reflect.get(context, 'user')
  const actor: unknown = user && typeof user === 'object' ? Reflect.get(user, 'guid') : undefined
  if (authenticated !== '1' || typeof actor !== 'string' || !/^[a-z\d_-]{4,128}$/i.test(actor)) {
    throw new Error('Invalid Yahoo Finance account identity')
  }
  const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string }>()
  if (!readNews) return { actor, items: [] }

  if (view === 'home') {
    // The homepage loader routes this list through FinancePolarisHomeNewsStream and financePersonalizedStream ranking.
    const source = new DOMParser().parseFromString(homepage ?? '', 'text/html')
    const script = [...source.querySelectorAll('script[data-sveltekit-fetched]')]
      .find(node => node.getAttribute('data-url') === '/xhr/config?name=pages')
    const payload: unknown = JSON.parse(script?.textContent ?? 'null')
    if (!payload || typeof payload !== 'object' || !('status' in payload) || payload.status !== 200
      || !('body' in payload) || typeof payload.body !== 'string') throw new Error('Yahoo Finance homepage configuration unavailable')
    const configuration: unknown = JSON.parse(payload.body)
    const modules: unknown = configuration && typeof configuration === 'object' && 'moduleConfigs' in configuration ? configuration.moduleConfigs : undefined
    const stream: unknown = modules && typeof modules === 'object' && 'newsStream' in modules ? modules.newsStream : undefined
    if (!stream || typeof stream !== 'object' || !('listName' in stream) || stream.listName !== 'polaris-home-news-stream'
      || !('listId' in stream) || stream.listId !== '75ed4335-522c-47af-ac54-353b3c334e6c') {
      throw new Error('Yahoo Finance personalized homepage stream unavailable')
    }
    let section = document.querySelector('[data-testid="module-news-stream"]')
    for (let attempt = 0; !section?.querySelector('[data-testid="stream-card"] h3') && attempt < 24; attempt++) {
      section?.scrollIntoView({ block: 'center' })
      await new Promise(resolve => setTimeout(resolve, 250))
      section = document.querySelector('[data-testid="module-news-stream"]')
    }
    if (!section || section.querySelector('h2')?.textContent.trim() !== 'More News') {
      throw new Error('Yahoo Finance homepage news panel unavailable')
    }
    let position = 0
    for (const card of section.querySelectorAll('[data-testid="stream-card"]')) {
      const metadata: unknown = JSON.parse(card.getAttribute('data-yga') ?? 'null')
      if (!metadata || typeof metadata !== 'object' || !('yModuleName' in metadata) || metadata.yModuleName !== 'happening-now'
        || !('yContentType' in metadata) || metadata.yContentType !== 'story'
        || !('yModulePosition' in metadata) || typeof metadata.yModulePosition !== 'number'
        || metadata.yModulePosition <= position) throw new Error('Invalid Yahoo Finance homepage stream order')
      position = metadata.yModulePosition
      const heading = card.querySelector('h3')
      const link = heading?.closest<HTMLAnchorElement>('a[href]')
      const url: URL | null = link ? URL.parse(link.href, location.origin) : null
      const title = heading?.textContent.trim().slice(0, 512)
      if (!url || url.origin !== location.origin || url.username || url.password || !title
        || !/^\/(?:news\/|(?:[A-Za-z0-9-]+\/){1,3}(?:articles?|live)\/)[A-Za-z0-9_-]+-\d{6,20}\.html$/.test(url.pathname)
        || items.has(url.pathname)) throw new Error('Invalid Yahoo Finance homepage story')
      items.set(url.pathname, { id: url.pathname, title, url: url.origin + url.pathname })
      if (items.size === 20) break
    }
    if (!items.size) throw new Error('Yahoo Finance homepage recommendations unavailable')
    return { actor, items: [...items.values()] }
  }

  const panel = 'Watchlist News'
  let section = document.querySelector('[data-testid="port-news"]')
  for (let attempt = 0; !section?.querySelector('a[href]') && attempt < 24; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 250))
    section = document.querySelector('[data-testid="port-news"]')
  }
  if (!section || ![...section.querySelectorAll('h2,h3,h4')].some(heading => heading.textContent.trim() === panel)) {
    throw new Error(`Yahoo Finance ${panel} panel unavailable`)
  }
  for (const heading of section.querySelectorAll('h2, h3, h4')) {
    const link = heading.closest<HTMLAnchorElement>('a[href]') ?? heading.querySelector<HTMLAnchorElement>('a[href]')
    const url: URL | null = link ? URL.parse(link.href, location.origin) : null
    if (!url || url.origin !== location.origin || url.username || url.password
      || !/^\/(?:news\/|(?:[A-Za-z0-9-]+\/){1,3}articles?\/)[A-Za-z0-9_-]+-\d{6,20}\.html$/.test(url.pathname)) continue
    const title = heading.textContent.trim().slice(0, 512)
    if (!title || items.has(url.pathname)) continue
    const time = heading.closest('[data-testid="stream-card"]')?.querySelector('time[datetime]')?.getAttribute('datetime')
    const date = time ? Date.parse(time) : NaN
    items.set(url.pathname, {
      id: url.pathname, title, url: url.origin + url.pathname,
      ...(Number.isFinite(date) && { publishedAt: new Date(date).toISOString() }),
    })
    if (items.size === 20) break
  }
  if (!items.size) throw new Error(`Yahoo Finance ${panel} articles unavailable`)
  return { actor, items: [...items.values()] }
}

const homepageActor: FeedPageActor = {
  url: origin + '/',
  verifyActor: async page => (await page.evaluate(accountPage, false, 'home'))?.actor ?? null,
}

const readRecommendations: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const actor = await homepageActor.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const response = await sessionFetch(origin + '/')
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) throw new Error('Yahoo Finance homepage unavailable')
  const news = await page.evaluate(accountPage, true, 'home', await response.text())
  if (news?.actor !== actor || await homepageActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return news.items
}

const watchlistActor: FeedPageActor = {
  url: watchlists,
  verifyActor: async page => (await page.evaluate(accountPage, false, 'watchlist'))?.actor ?? null,
}

function newsReader(view: 'watchlist', actor: FeedPageActor): LocalFeedReader {
  return async ({ page }) => {
    if (!page) throw new FeedAuthRequiredError()
    const news = await page.evaluate(accountPage, true, view)
    if (!news || await actor.verifyActor(page) !== news.actor) throw new FeedAuthRequiredError()
    return news.items
  }
}

async function watchlistCards(limit: number) {
  let lists = document.querySelector('[data-testid="watchlist-cards"]')
  let empty = document.querySelector('[data-testid="watchlists-empty-state"]')
  for (let attempt = 0; !lists?.querySelector('[data-testid="watchlist-card"]') && !empty && attempt < 24; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 250))
    lists = document.querySelector('[data-testid="watchlist-cards"]')
    empty = document.querySelector('[data-testid="watchlists-empty-state"]')
  }
  if (!lists && !empty) throw new Error('Yahoo Finance watchlists unavailable')
  const result = new Map<string, { id: string; title: string; url: string }>()
  for (const card of lists?.querySelectorAll('[data-testid="watchlist-card"]') ?? []) {
    const links = [...card.querySelectorAll<HTMLAnchorElement>('a[href]')].flatMap((link) => {
      const url = URL.parse(link.href)
      const id = url?.origin === location.origin && !url.username && !url.password && !url.search && !url.hash
        ? /^\/watchlist\/([A-Za-z0-9_-]{1,128})\/view\/v1\/?$/.exec(url.pathname)?.[1] : undefined
      const title = link.querySelector('h2')?.textContent.trim().slice(0, 512)
      return id && title && url ? [{ id, title, url: url.href }] : []
    })
    const [list] = links
    if (!list || links.length !== 1 || result.has(list.id)) throw new Error('Invalid Yahoo Finance watchlist card')
    result.set(list.id, list)
    if (result.size === limit) break
  }
  if (!result.size && !empty) throw new Error('Yahoo Finance watchlist cards unavailable')
  return [...result.values()]
}

function watchlistSymbols(body: string): string[] {
  const csv = body.replace(/^\ufeff/, '')
  const row = /("(?:[^"]|"")*"|[^",\r\n]*)(?:,(?:"(?:[^"]|"")*"|[^",\r\n]*))*(?:\r\n?|\n|$)/gy
  let offset = 0
  const symbols = new Set<string>()
  while (offset < csv.length) {
    const match = row.exec(csv)
    if (!match || row.lastIndex <= offset) throw new Error('Invalid Yahoo Finance watchlist export')
    const first = match[1]?.replace(/^"|"$/g, '').trim() ?? ''
    if (offset === 0 && first !== 'Symbol') throw new Error('Invalid Yahoo Finance watchlist export header')
    if (offset > 0 && first) {
      if (!/^(?:[A-Za-z0-9^][A-Za-z0-9=^_.+\/-]{0,39}|\$\$[A-Za-z0-9_-]{1,38})$/.test(first)) {
        throw new Error('Invalid Yahoo Finance watchlist symbol')
      }
      symbols.add(first)
    }
    offset = row.lastIndex
  }
  if (offset === 0) throw new Error('Yahoo Finance watchlist export unavailable')
  return [...symbols]
}

const readWatchlists: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const actor = await watchlistActor.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const lists = await page.evaluate(watchlistCards, watchlistLimit)
  const items = []
  for (let index = 0; index < lists.length; index += 4) {
    items.push(...await Promise.all(lists.slice(index, index + 4).map(async (list) => {
      const url = new URL('/v6/finance/portfolio/download', exportsOrigin)
      url.searchParams.set('pfId', list.id)
      const response = await sessionFetch(url)
      if (response.status === 401) throw new FeedAuthRequiredError()
      if (!response.ok) throw new Error('Yahoo Finance watchlist export unavailable')
      const symbols = watchlistSymbols(await response.text())
      return { ...list, content: { text: [list.title, ...symbols].join('\n'), format: 'text' as const } }
    })))
  }
  if (await watchlistActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return items
}

/** Native ranked homepage stories, watchlist news, and the symbols in each saved watchlist. */
export const yahooFinancePortfolioNews = defineFeedSource('Yahoo Finance', origin, {
  F1: { driver: 'local', browser: true, authentication: 'required', origin: origin + '/', authPage: homepageActor,
    networkOrigins: [origin], maxRequests: 1, args: {}, read: readRecommendations },
  F2: { driver: 'local', browser: true, authentication: 'required', origin: watchlists, authPage: watchlistActor, args: {}, read: newsReader('watchlist', watchlistActor) },
  F6: { driver: 'local', browser: true, authentication: 'required', origin: watchlists, authPage: watchlistActor, args: {},
    networkOrigins: [exportsOrigin], maxRequests: watchlistLimit, read: readWatchlists },
}, { loginUrl: origin + '/' })
