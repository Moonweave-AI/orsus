/** Letterboxd's public rankings and the current member's own collections. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://letterboxd.com'
const POPULAR = `${ORIGIN}/lists/popular/`
const MEMBER = /^[a-z0-9][a-z0-9-]{0,29}$/
const SLUG = '[a-z0-9][a-z0-9-]{0,149}'
const ITEM_PATH = new RegExp(`^/(?:film/${SLUG}|[a-z0-9][a-z0-9-]{0,29}/(?:film|list)/${SLUG}(?:/[1-9]\\d{0,5})?|showdown/${SLUG}|[a-z0-9][a-z0-9-]{0,29})/$`)
const DETAIL_URL = 'https://letterboxd\\.com' + ITEM_PATH.source.slice(1, -1)

const actor: FeedPageActor = {
  url: POPULAR,
  verifyActor: async (page) => {
    const viewer = await page.evaluate((expected) => {
      if (location.origin !== expected) return undefined
      const { person } = window as Window & { person?: { loggedIn?: boolean; username?: string } }
      if (person?.loggedIn === false) return null
      if (person?.loggedIn === true) return person.username
      return undefined
    }, ORIGIN)
    if (viewer === null) return null
    if (typeof viewer !== 'string' || !MEMBER.test(viewer)) throw new Error('Letterboxd account identity unavailable')
    return viewer
  },
}

type OwnSection = 'following' | 'watchlist' | 'diary' | 'reviews' | 'lists' | 'likes'
type Section = OwnSection | 'popular' | 'showdown' | 'search'
const QUERY = /^[^\u0000-\u001f]{1,120}$/
type Item = { id: string; title: string; url: string; summary?: string; publishedAt?: string }

async function readSection(page: IPage, path: string, section: Section, owner?: string): Promise<Item[]> {
  const target = new URL(path, ORIGIN)
  await page.goto(target.href)
  const readRows = () => page.evaluate(({ origin, path, section, owner }) => {
    if (location.origin !== origin || location.pathname !== path) return null
    const content = document.querySelector('#content')
    if (!content) return null
    if (owner) {
      const { person } = window as Window & { person?: { loggedIn?: boolean; username?: string } }
      const headingOwner = content.querySelector('.js-page-watchlist[data-owner]')?.getAttribute('data-owner')
      if (person?.loggedIn !== true || person.username !== owner
        || (document.body.dataset.owner ?? headingOwner) !== owner) return null
    }
    const configs = {
      following: ['.member-table .table-person a.name', '.member-table'],
      watchlist: ['.js-watchlist-main-content [data-item-link][data-item-name]', '.js-watchlist-main-content'],
      likes: ['.poster-list [data-item-link][data-item-name]', '.poster-list'],
      diary: ['#diary-table [data-viewing-id]', '#diary-table'],
      reviews: ['.viewing-list article[data-object-id]', '.viewing-list'],
      lists: ['.list-summary-list article[data-film-list-id]', '.list-summary-list'],
      popular: ['.list-summary-list article[data-film-list-id]', '.list-summary-list'],
      showdown: ['a[href^="/showdown/"]', '#content'],
      search: ['#search-table-body a[href^="/film/"], #search-table-body a[href*="/list/"]', '#search-table-body'],
    } as const
    const [selector, container] = configs[section]
    const rows = Array.from(content.querySelectorAll(selector)).slice(0, 30)
    const empty = !!content.querySelector('.empty-state, .empty-message, .no-results, .no-content')
    if (!rows.length && !empty && (!content.querySelector(container) || section === 'search' || section === 'showdown')) return null
    if (!rows.length && !empty && section === 'watchlist') return null
    return rows.map((row) => {
      const itemName = row.getAttribute('data-item-name')
      const viewing = section === 'diary' ? row.querySelector('[data-viewingable-link]') : null
      const link = row.matches('a') ? row : row.querySelector(
        section === 'diary' ? '.col-production a[href*="/film/"]' : 'h2.name a, h2.primaryname a',
      )
      const date = row.querySelector('time[datetime]')?.getAttribute('datetime')
        ?? /\/for\/(\d{4})\/(\d{2})\/(\d{2})\//.exec(row.querySelector('a.daydate')?.getAttribute('href') ?? '')?.slice(1).join('-')
      return {
        href: row.getAttribute('data-item-link') ?? link?.getAttribute('href') ?? viewing?.getAttribute('data-viewingable-link'),
        title: itemName ?? viewing?.getAttribute('data-viewingable-name') ?? link?.textContent.trim(),
        id: row.getAttribute('data-film-list-id') ?? row.getAttribute('data-object-id'),
        summary: row.querySelector('.js-review-body')?.textContent.trim().slice(0, 1000),
        date,
      }
    })
  }, { origin: ORIGIN, path, section, owner })
  let raw = await readRows()
  for (let attempt = 0; !raw && section === 'search' && attempt < 10; attempt++) {
    await page.sleep(0.25)
    raw = await readRows()
  }
  if (!raw) throw new Error(`Letterboxd ${section} unavailable`)
  const items = new Map<string, Item>()
  for (const row of raw) {
    const url = row.href && URL.parse(row.href, ORIGIN)
    if (!url || url.origin !== ORIGIN || url.username || url.password || !ITEM_PATH.test(url.pathname) || !row.title) continue
    if (section === 'following' && !MEMBER.test(url.pathname.slice(1, -1))) continue
    if (section === 'showdown' && !url.pathname.startsWith('/showdown/')) continue
    const id = `${section}:${row.id ?? url.pathname}`
    const publishedAt = row.date && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && Number.isFinite(Date.parse(row.date))
      ? new Date(row.date).toISOString() : undefined
    if (!items.has(id)) items.set(id, {
      id, title: row.title.slice(0, 512), url: ORIGIN + url.pathname,
      ...(row.summary && { summary: row.summary }), ...(publishedAt && { publishedAt }),
    })
  }
  if (raw.length && !items.size) throw new Error(`Invalid Letterboxd ${section} items`)
  return [...items.values()]
}

const account = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: POPULAR,
  authPage: actor, networkOrigins: [ORIGIN], maxRequests: 1,
} as const

function own(section: OwnSection): LocalFeedReader {
  return async ({ page }) => {
    if (!page) throw new FeedAuthRequiredError()
    const owner = await actor.verifyActor(page)
    if (!owner) throw new FeedAuthRequiredError()
    return readSection(page, `/${owner}/${section === 'likes' ? 'likes/films' : section}/`, section, owner)
  }
}

const library: FeedCommand = {
  ...account,
  input: { kind: 'channel', argument: 'collection', pattern: '(?:watchlist|diary|reviews|lists|likes)' },
  parameters: [{ name: 'collection', required: true }],
  async read(context: Parameters<LocalFeedReader>[0]) {
    const section = context.args.collection
    if (section !== 'watchlist' && section !== 'diary' && section !== 'reviews' && section !== 'lists' && section !== 'likes') {
      throw new Error('Select a Letterboxd watchlist, diary, reviews, lists, or liked films collection')
    }
    return own(section)(context)
  },
}

const search: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: [ORIGIN], maxRequests: 1,
  input: { kind: 'query', argument: 'query', pattern: QUERY.source },
  parameters: [{ name: 'query', required: true }],
  async read({ page, args }) {
    if (!page || typeof args.query !== 'string' || !args.query.trim() || !QUERY.test(args.query)) throw new Error('Invalid Letterboxd search')
    const query = args.query.trim()
    if (query === '.' || query === '..') throw new Error('Invalid Letterboxd search')
    return readSection(page, `/search/${encodeURIComponent(query)}/`, 'search')
  },
}

const popularLists: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: [ORIGIN], maxRequests: 1,
  async read({ page }) {
    if (!page) throw new Error('Letterboxd requires a browser page')
    return readSection(page, '/lists/popular/', 'popular')
  },
}

const showdowns: FeedCommand = {
  ...account,
  async read({ page }: Parameters<LocalFeedReader>[0]) {
    if (!page) throw new FeedAuthRequiredError()
    const owner = await actor.verifyActor(page)
    if (!owner) throw new FeedAuthRequiredError()
    const items = await readSection(page, '/showdown/', 'showdown')
    if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
    return items
  },
}

const detail: FeedCommand = {
  ...account,
  input: { kind: 'url', argument: 'url', pattern: DETAIL_URL },
  parameters: [{ name: 'url', required: true }],
  async read({ page, args }: Parameters<LocalFeedReader>[0]) {
    if (!page || typeof args.url !== 'string') throw new Error('Invalid Letterboxd item')
    const target = URL.parse(args.url)
    if (target?.origin !== ORIGIN || target.username || target.password || target.search || target.hash
      || !ITEM_PATH.test(target.pathname)) {
      throw new Error('Invalid Letterboxd item')
    }
    await page.goto(target.href)
    const item = await page.evaluate(({ origin, path }) => {
      if (location.origin !== origin || location.pathname !== path || !document.querySelector('#content')) return null
      const canonical = document.querySelector('meta[property="og:url"]')?.getAttribute('content')
      const title = document.querySelector('meta[property="og:title"]')?.getAttribute('content')
      const summary = document.querySelector('meta[property="og:description"]')?.getAttribute('content')
      const selector = path.startsWith('/film/') ? '#content .production-synopsis p'
        : path.includes('/list/') ? '#content #list-notes'
          : path.includes('/film/') ? '#content article[data-object-name="review"] .js-review-body' : undefined
      const content = selector && document.querySelector(selector)?.textContent.trim().slice(0, 12000)
      return canonical === location.href && title ? { title: title.slice(0, 512), summary: summary?.slice(0, 2000), content } : null
    }, { origin: ORIGIN, path: target.pathname })
    if (!item) throw new Error('Letterboxd item unavailable')
    return [{ id: target.pathname, url: target.href, ...item }]
  },
}

/** Following, Showdown topics, popular lists, and selected native account collections. */
export const letterboxdCultureFeed = defineFeedSource('Letterboxd', ORIGIN, {
  F2: { ...account, read: own('following') },
  F3: showdowns,
  F4: popularLists,
  F6: library,
}, { loginUrl: POPULAR, search: { flow: 'F4', command: search }, detail: { input: 'url', command: detail } })
