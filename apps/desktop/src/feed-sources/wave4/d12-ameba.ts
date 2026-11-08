/** Desktop reader for the signed-in Ameba Home follow feed. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { date, json, record, text } from './d01-transport.ts'

const HOME = 'https://www.ameba.jp'
const BLOG = 'https://ameblo.jp'
const AMEBA_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/i
const ARTICLE = /^\/([a-z0-9][a-z0-9_-]{0,31})\/entry-([1-9]\d{0,19})\.html$/i
const FOLLOWED_PAGES = 2
const ACTOR_HTML_LIMIT = 2 * 1024 * 1024

const actor: FeedPageActor = {
  url: `${HOME}/home`,
  async verifyActor(page) {
    const identity = await page.evaluate(async ({ home, maxBytes }) => {
      // The app removes the server bootstrap from window after hydration.
      const response = await fetch(home, { cache: 'no-store', credentials: 'same-origin', mode: 'same-origin' })
      if (!response.ok || !response.body) throw new Error('Ameba account page unavailable')
      const url = new URL(response.url)
      const origin = new URL(home).origin
      if (url.origin !== origin || (url.pathname !== '/home' && url.pathname !== '/')) {
        throw new Error('Unexpected Ameba account page')
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let html = ''
      let bytes = 0
      try {
        for (;;) {
          const part = await reader.read()
          if (part.done) break
          bytes += part.value.length
          if (bytes > maxBytes) throw new Error('Ameba account page exceeds the read limit')
          html += decoder.decode(part.value, { stream: true })
        }
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
      const state = /<script>window\.__STATE__=(\{[^]*?\})<\/script>/u.exec(html + decoder.decode())?.[1]
      if (!state) throw new Error('Ameba account state unavailable')
      const data: unknown = JSON.parse(state)
      if (!data || typeof data !== 'object' || !('loginInfo' in data)) throw new Error('Invalid Ameba account state')
      const info = data.loginInfo
      if (!info || typeof info !== 'object' || !('isAuthenticated' in info)) throw new Error('Invalid Ameba account state')
      if (info.isAuthenticated === false) return null
      if (url.pathname !== '/home' || info.isAuthenticated !== true || !('user' in info)
        || !info.user || typeof info.user !== 'object' || !('amebaId' in info.user)) {
        throw new Error('Ameba account ID unavailable')
      }
      return info.user.amebaId
    }, { home: actor.url, maxBytes: ACTOR_HTML_LIMIT })
    if (identity === null) return null
    if (typeof identity !== 'string' || !AMEBA_ID.test(identity)) throw new Error('Invalid Ameba account ID')
    return identity
  },
}

function article(row: Record<string, unknown>) {
  const href = text(row.entryUrl)
  const title = text(row.entryTitle)
  if (!title || !URL.canParse(href)) throw new Error('Invalid Ameba followed article')
  const url = new URL(href)
  const path = ARTICLE.exec(url.pathname)
  const id = path?.[2]
  if (url.origin !== BLOG || url.username || url.password || !id || path[1] !== row.amebaId) {
    throw new Error('Invalid Ameba followed article identity')
  }
  const rawDate = row.entryPublishedDatetime
  const publishedAt = typeof rawDate === 'number' ? date(rawDate, 1)
    : typeof rawDate === 'string' && /(?:Z|[+-]\d{2}:?\d{2})$/u.test(rawDate)
      && Number.isFinite(Date.parse(rawDate)) ? new Date(rawDate).toISOString() : undefined
  return { id, title, url: `${BLOG}${url.pathname}`, ...(publishedAt && { publishedAt }) }
}

const readFollowing: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const items = new Map<string, ReturnType<typeof article>>()
  let cursor: string | undefined
  for (let page = 0; page < FOLLOWED_PAGES; page++) {
    const url = new URL('/_api/home_desktop/checklist', HOME)
    if (cursor !== undefined) url.searchParams.set('cursor', cursor)
    const payload = await json(sessionFetch, url, 'Ameba follow feed', {
      headers: { accept: 'application/json', 'cache-control': 'no-cache' },
    })
    const data = record(payload.data)
    if (payload.output || !Array.isArray(data.checklist)) throw new Error('Invalid Ameba follow feed')
    for (const value of data.checklist) {
      const row = record(value)
      if (row.ad) continue
      const item = article(row)
      if (!items.has(item.id)) items.set(item.id, item)
    }
    const next = data.nextCursor
    if (next === undefined || next === null || next === '') break
    if (typeof next !== 'string' || next.length > 1024 || /[\x00-\x1f\x7f]/u.test(next)
      || next === cursor) throw new Error('Invalid Ameba follow feed cursor')
    cursor = next
  }
  return [...items.values()]
}

/** Account-scoped article metadata from the current Ameba follow feed, excluding ads and recommendations. */
export const amebaFollowingFeed = defineFeedSource('Ameba Blog', BLOG, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: actor.url, authPage: actor,
    networkOrigins: [HOME], maxRequests: FOLLOWED_PAGES, read: readFollowing,
  },
}, { loginUrl: `${HOME}/auth/login` })
