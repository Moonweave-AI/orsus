/** Read MyAnimeList's own anime suggestions from the retained browser account. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://myanimelist.net'
const HOME = ORIGIN + '/'
const SUGGESTIONS = ORIGIN + '/auto_recommendation/personalized_suggestions.json?placement=personalized_anime'
const ANIME = /^\/anime\/([1-9]\d{0,10})(?:\/([^/?#]+))?\/?$/
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const ITEM_URL = 'https://myanimelist\\.net/anime/[1-9][0-9]{0,10}(?:/[^/?#]{1,200})?/?'
type MalWindow = Window & { readonly MAL?: { readonly USER_NAME?: string } }

interface MalItem {
  readonly id: string
  readonly title: string
  readonly url: string
  readonly content?: string
}

const actor: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    return page.evaluate(async (expected) => {
      if (location.origin !== expected) throw new Error('Unexpected MyAnimeList account page')
      const user = (window as MalWindow).MAL?.USER_NAME
      if (user === '' || user === undefined && location.pathname === '/login.php') return null
      if (typeof user !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(user)) throw new Error('Invalid MyAnimeList account')
      const response = await fetch('/profile/' + encodeURIComponent(user) + '/cardinfo', {
        credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
        headers: { accept: 'application/json' },
      })
      if (!response.ok) throw new Error('MyAnimeList account is unavailable')
      const profile: unknown = await response.json()
      if (!profile || typeof profile !== 'object' || !('result' in profile) || profile.result !== true
        || !('name' in profile) || typeof profile.name !== 'string' || profile.name.toLowerCase() !== user.toLowerCase()
        || !('id' in profile) || typeof profile.id !== 'number' || !Number.isSafeInteger(profile.id) || profile.id <= 0 || (window as MalWindow).MAL?.USER_NAME !== user) {
        throw new Error('MyAnimeList returned a different account')
      }
      return String(profile.id)
    }, ORIGIN)
  },
}

function item(value: unknown): MalItem {
  if (!value || typeof value !== 'object' || !('path' in value) || typeof value.path !== 'string') {
    throw new Error('MyAnimeList returned an invalid suggestion')
  }
  const url = URL.parse(value.path, ORIGIN)
  const match = url?.origin === ORIGIN && !url.username && !url.password ? ANIME.exec(url.pathname) : null
  if (!url || !match?.[1]) throw new Error('MyAnimeList returned a non-anime suggestion')
  const named = 'title' in value ? value.title : 'name' in value ? value.name : undefined
  const title = typeof named === 'string' && named.trim() ? named.trim() : match[2] && decodeURIComponent(match[2]).replaceAll('_', ' ')
  if (!title) throw new Error('MyAnimeList suggestion has no title')
  return { id: match[1], title: title.slice(0, 512), url: url.origin + url.pathname }
}

const suggestions: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const response = await sessionFetch(SUGGESTIONS, { headers: { accept: 'application/json', 'x-requested-with': 'XMLHttpRequest' } })
  if (response.status === 401 || response.status === 403 || response.status >= 300 && response.status < 400) {
    throw new FeedAuthRequiredError()
  }
  if (!response.ok) throw new Error('MyAnimeList suggestions are unavailable')
  const rows: unknown = await response.json()
  if (!Array.isArray(rows)) throw new Error('MyAnimeList returned an invalid suggestion list')
  const result = new Map<string, MalItem>()
  for (const row of rows.slice(0, 24)) {
    const entry = item(row)
    if (!result.has(entry.id)) result.set(entry.id, entry)
  }
  return [...result.values()]
}

const search: LocalFeedReader = async ({ page, args }) => {
  if (!page || typeof args.input !== 'string' || !args.input.trim()) throw new Error('Invalid MyAnimeList search')
  const url = new URL('/anime.php', ORIGIN)
  url.search = new URLSearchParams({ q: args.input.trim(), cat: 'anime' }).toString()
  await page.goto(url.href)
  const rows = await page.evaluate((expected) => {
    if (location.href !== expected || !document.querySelector('#content .list, #content .js-categories-seasonal')) {
      throw new Error('MyAnimeList search document is unavailable')
    }
    const links = document.querySelectorAll('#content .list .title a.hoverinfo_trigger[data-l-content-type="anime"]')
    return Array.from(links).slice(0, 40).map(link => ({ path: link.getAttribute('href'), title: link.textContent.trim() }))
  }, url.href)
  return [...new Map(rows.map((row) => {
    const entry = item(row)
    return [entry.id, entry]
  })).values()].slice(0, 20)
}

const detail: LocalFeedReader = async ({ page, args }) => {
  if (!page || typeof args.input !== 'string' || !new RegExp('^' + ITEM_URL + '$').test(args.input)) {
    throw new Error('Invalid MyAnimeList item')
  }
  const url = new URL(args.input)
  const id = ANIME.exec(url.pathname)?.[1]
  await page.goto(url.href)
  const result = await page.evaluate((origin, id) => {
    const actual = new URL(location.href)
    if (actual.origin !== origin || actual.pathname.split('/')[2] !== id || actual.pathname.split('/')[1] !== 'anime') {
      throw new Error('MyAnimeList returned a different item')
    }
    const title = document.querySelector('meta[property="og:title"]')?.getAttribute('content')
    const content = document.querySelector('[itemprop="description"]')?.textContent.trim()
    return { id, title, url: actual.origin + actual.pathname, content }
  }, ORIGIN, id)
  if (!result.id || !result.title?.trim()) throw new Error('Invalid MyAnimeList anime document')
  return [{ id: result.id, title: result.title, url: result.url, ...(result.content && { content: result.content }) }]
}

const publicBrowser = { driver: 'local', browser: true, authentication: 'anonymous', args: {} } as const

/** Native MyAnimeList personal suggestions, public anime search, and synopsis detail. */
export const malNativeFeed = defineFeedSource('MyAnimeList', ORIGIN, {
  F1: {
    driver: 'local', browser: true, authentication: 'required', authPage: actor, origin: HOME,
    args: {}, networkOrigins: [ORIGIN], read: suggestions,
  },
}, {
  loginUrl: ORIGIN + '/login.php',
  search: {
    flow: 'F1',
    command: {
      ...publicBrowser, parameters: [{ name: 'input', required: true }],
      input: { kind: 'query', argument: 'input', pattern: QUERY }, read: search,
    },
  },
  detail: {
    input: 'url',
    command: {
      ...publicBrowser, parameters: [{ name: 'input', required: true }],
      input: { kind: 'url', argument: 'input', pattern: ITEM_URL },
      fields: { content: 'content', contentFormat: 'text' }, read: detail,
    },
  },
})
