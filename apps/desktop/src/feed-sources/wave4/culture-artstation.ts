/** ArtStation projects in the native Following wall and a selected creator's community portfolio. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { decimal, json, list, record, text } from './d01-transport.ts'

const ORIGIN = 'https://www.artstation.com'
const HOME = ORIGIN + '/'
const HANDLE = /^[a-z0-9][a-z0-9_-]{0,39}$/
const ARTWORK = /^\/artwork\/([a-zA-Z0-9]{1,32})$/
const QUERY = /^[^\u0000-\u001f]{1,120}$/
const MAX_PROJECTS = 25
const MAX_PORTFOLIO_PAGES = 3

const actor: FeedPageActor = {
  url: HOME,
  verifyActor: async (page) => {
    const result = await page.evaluate((origin) => {
      if (location.origin !== origin) return undefined
      if (location.pathname === '/users/sign_in') return null
      const account = [...document.querySelectorAll('header a[href], nav a[href]')].find((link) => {
        const label = link.getAttribute('aria-label') ?? link.textContent.trim()
        return /^(?:my profile|view profile|view my profile)$/i.test(label)
      })
      if (account) return account.getAttribute('href')
      if (document.querySelector('a[href^="/users/sign_in"]')) return null
      return undefined
    }, ORIGIN)
    if (result === null) return null
    const url = typeof result === 'string' ? URL.parse(result, ORIGIN) : null
    const username = url?.pathname.replace(/^\/|\/$/g, '').toLowerCase()
    if (url?.origin !== ORIGIN || url.username || url.password || !username || !HANDLE.test(username)) {
      throw new Error('ArtStation account identity unavailable')
    }
    return username
  },
}

function projects(payload: Record<string, unknown>, username?: string) {
  const rows = list(payload.data, 'ArtStation projects')
  const items = new Map<string, { id: string; title: string; url: string; summary?: string; publishedAt?: string }>()
  for (const value of rows) {
    const row = record(value)
    const id = decimal(row.id)
    const title = text(row.title)
    const hash = text(row.hash_id)
    const canonical = ARTWORK.test(`/artwork/${hash}`) ? `${ORIGIN}/artwork/${hash}` : ''
    const url = URL.parse(text(row.url) || canonical)
    const owner = text(record(row.user).username).toLowerCase()
    if (!id || !title || url?.origin !== ORIGIN || url.username || url.password || !ARTWORK.test(url.pathname)) {
      if (username) throw new Error('Invalid ArtStation creator project')
      continue
    }
    if (username && owner !== username) throw new Error('ArtStation returned an unverified creator’s portfolio')
    const time = Date.parse(text(row.published_at ?? row.created_at))
    if (!items.has(id)) items.set(id, {
      id, title: title.slice(0, 512), url: ORIGIN + url.pathname, ...(HANDLE.test(owner) && { summary: owner }),
      ...(Number.isFinite(time) && { publishedAt: new Date(time).toISOString() }),
    })
    if (items.size === MAX_PROJECTS) break
  }
  if (rows.length && !items.size) throw new Error('Invalid ArtStation project records')
  return [...items.values()]
}

const publicCommand = { driver: 'local', browser: false, authentication: 'anonymous', args: {},
  networkOrigins: [ORIGIN], maxRequests: 1 } as const

const search: FeedCommand = {
  ...publicCommand,
  input: { kind: 'query', argument: 'query', pattern: QUERY.source }, parameters: [{ name: 'query', required: true }],
  async read({ args, fetch }: Parameters<LocalFeedReader>[0]) {
    if (typeof args.query !== 'string' || !args.query.trim() || !QUERY.test(args.query)) throw new Error('Invalid ArtStation search')
    const url = new URL('/api/v2/search/projects.json', ORIGIN)
    url.searchParams.set('page', '1')
    url.searchParams.set('per_page', '20')
    url.searchParams.set('query', args.query.trim())
    return projects(await json(fetch, url, 'ArtStation project search'))
  },
}

const detail: FeedCommand = {
  ...publicCommand,
  input: { kind: 'url', argument: 'url', pattern: 'https://www\\.artstation\\.com/artwork/[a-zA-Z0-9]{1,32}' },
  parameters: [{ name: 'url', required: true }],
  fields: { contentFormat: 'html' },
  async read({ args, fetch }: Parameters<LocalFeedReader>[0]) {
    const url = typeof args.url === 'string' ? URL.parse(args.url) : null
    const hash = url && ARTWORK.exec(url.pathname)?.[1]
    if (!hash || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash) throw new Error('Invalid ArtStation artwork')
    const row = await json(fetch, `${ORIGIN}/projects/${hash}.json`, 'ArtStation artwork')
    const id = decimal(row.id)
    const title = text(row.title)
    if (!id || !title || row.hash_id !== hash) throw new Error('ArtStation returned a different artwork')
    const content = text(row.description).slice(0, 15000)
    return [{ id, title: title.slice(0, 512), url: url.href, ...(content && { content }) }]
  },
}

/** Projects from the signed-in Following wall and explicitly selected public creator portfolios. */
export const artstationCultureFeed = defineFeedSource('ArtStation', ORIGIN, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME,
    authPage: actor, networkOrigins: [ORIGIN], maxRequests: 1,
    async read({ page, sessionFetch }: Parameters<LocalFeedReader>[0]) {
      if (!page || !sessionFetch) throw new FeedAuthRequiredError()
      const username = await actor.verifyActor(page)
      if (!username) throw new FeedAuthRequiredError()
      const rows = projects(await json(sessionFetch, ORIGIN + '/api/v2/community/explore/projects/following.json?page=1&per_page=20',
        'ArtStation Following'))
      if (await actor.verifyActor(page) !== username) throw new FeedAuthRequiredError()
      return rows
    },
  },
  F5: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME,
    authPage: actor, networkOrigins: [ORIGIN], maxRequests: MAX_PORTFOLIO_PAGES,
    input: { kind: 'account', argument: 'username', pattern: HANDLE.source }, parameters: [{ name: 'username', required: true }],
    async read({ args, page, sessionFetch }: Parameters<LocalFeedReader>[0]) {
      if (!page || !sessionFetch) throw new FeedAuthRequiredError()
      if (typeof args.username !== 'string' || !HANDLE.test(args.username)) throw new Error('Invalid ArtStation artist')
      const viewer = await actor.verifyActor(page)
      if (!viewer) throw new FeedAuthRequiredError()
      const items = new Map<string, ReturnType<typeof projects>[number]>()
      let total: number | undefined
      for (let index = 1; index <= MAX_PORTFOLIO_PAGES; index++) {
        const data = await json(sessionFetch, `${ORIGIN}/users/${args.username}/projects.json?album_id=all&page=${index}`,
          'ArtStation creator portfolio')
        const rows = list(data.data, 'ArtStation projects')
        const count = data.total_count
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < rows.length
          || (total !== undefined && count !== total) || (!rows.length && items.size < count)) {
          throw new Error('Invalid ArtStation creator portfolio page')
        }
        total = count
        const previousSize = items.size
        for (const item of projects(data, args.username)) {
          if (!items.has(item.id)) items.set(item.id, item)
        }
        if (rows.length && items.size === previousSize) throw new Error('ArtStation repeated a creator portfolio page')
        if (items.size >= count || items.size >= MAX_PROJECTS) break
      }
      if (total !== undefined && items.size < Math.min(total, MAX_PROJECTS)) throw new Error('ArtStation creator portfolio pagination is incomplete')
      if (await actor.verifyActor(page) !== viewer) throw new FeedAuthRequiredError()
      return [...items.values()].slice(0, MAX_PROJECTS)
    },
  },
}, { loginUrl: ORIGIN + '/users/sign_in', search: { flow: 'F3', command: search }, detail: { input: 'url', command: detail } })
