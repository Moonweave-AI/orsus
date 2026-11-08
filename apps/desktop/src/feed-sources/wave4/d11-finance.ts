/** Account-scoped Binance Square recommendations and followed posts from native browser responses. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage } from './d06.ts'

const origin = 'https://www.binance.com'
const square = `${origin}/en/square`
const loginOrigin = 'https://accounts.binance.com'
const discoverPath = '/bapi/composite/v9/friendly/pgc/feed/feed-recommend/list'
const followingPath = '/bapi/composite/v4/friendly/pgc/feed/follow-feed-recommend/list'

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

const actor: FeedPageActor = {
  url: square,
  verifyActor: page => page.evaluate(async () => {
    if (location.origin !== 'https://www.binance.com' || location.pathname !== '/en/square') throw new Error('Invalid Binance Square identity page')
    const raw = document.querySelector('#__APP_DATA')?.textContent
    const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown> : undefined
    const ssr = raw ? object(object(object(object(JSON.parse(raw))?.pageData)?.redux)?.userCenter) : undefined
    if (ssr?.ssrLoginStatus === false && !document.documentElement.classList.contains('has-session')) return null
    if (!document.documentElement.classList.contains('has-session')) throw new Error('Binance Square session state unavailable')
    for (let attempt = 0; attempt < 20; attempt++) {
      const anchor = document.querySelector<HTMLAnchorElement>('a#feed-nav-profile[href]')
      const uid = anchor && anchor.origin === location.origin
        ? /^\/en\/square\/profile\/([A-Za-z0-9_-]{1,100})\/?$/.exec(anchor.pathname)?.[1] : undefined
      if (uid) return uid
      await new Promise(resolve => setTimeout(resolve, 125))
    }
    throw new Error('Binance Square signed-in profile unavailable')
  }),
}

function squareItems(payload: unknown, following: boolean) {
  const envelope = object(payload)
  const data = object(envelope?.data)
  const values = following ? data?.feedData : data?.vos
  if (envelope?.success !== true || envelope.code !== '000000' || !Array.isArray(values)) throw new Error('Invalid Binance Square account feed')
  const rows = values.slice(0, 20).flatMap((value) => {
    const row = object(value)
    if (!row || row.contentStatus !== 2 || (following && row.isFollowed !== true)
      || !['BUZZ_SHORT', 'BUZZ_LONG', 'BUZZ_VIDEO', 'POLL'].some(type => type === row.cardType)) return []
    const { id, date } = row
    const title = (typeof row.title === 'string' && row.title.trim())
      || (typeof row.content === 'string' && row.content.trim().split('\n', 1)[0]?.trim())
    if (typeof id !== 'string' || !/^[1-9]\d{0,23}$/.test(id) || !title || typeof date !== 'number' || !Number.isSafeInteger(date)
      || date < 1_000_000_000 || date >= 10_000_000_000) return []
    const url = `${square}/post/${id}`
    return row.webLink === url ? [{ id, title: title.slice(0, 256), url, time: new Date(date * 1000).toISOString() }] : []
  })
  if (values.length && !rows.length) throw new Error('No matching Binance Square account posts')
  return { rows, more: false }
}

function readSquare(following: boolean): LocalFeedReader {
  return async ({ page }) => {
    if (!page) throw new Error('Binance Square needs an authenticated browser')
    const account: { value: string | null } = { value: null }
    const items = await capturePage(page, {
      pageUrl: `${square}?tab=${following ? 'Following' : 'Recommended'}`,
      apiOrigin: origin, apiPath: following ? followingPath : discoverPath,
      label: following ? 'Binance Square Following' : 'Binance Square Recommended',
      auth: true, authOrigin: loginOrigin,
      async initialize(active) {
        account.value = await actor.verifyActor(active)
        if (!account.value) throw new FeedAuthRequiredError()
      },
      matches(_url, body) {
        const input = body ? object(JSON.parse(body)) : undefined
        return input?.scene === 'web-homepage' && (following ? input.feedDataPageIndex === 1 : input.pageIndex === 1)
      },
      parse: payload => squareItems(payload, following),
    }, 20)
    if (!account.value || await actor.verifyActor(page) !== account.value) throw new FeedAuthRequiredError()
    return items
  }
}

/** Binance Square account feeds using the publisher's native navigation and ordinary sign-in. */
export const binanceSquareFeeds = defineFeedSource('Binance Square', origin, {
  F1: { driver: 'local', browser: true, authentication: 'required', origin: square, authPage: actor, args: {}, fields: { publishedAt: 'time' }, read: readSquare(false) },
  F2: { driver: 'local', browser: true, authentication: 'required', origin: square, authPage: actor, args: {}, fields: { publishedAt: 'time' }, read: readSquare(true) },
}, { loginUrl: `${loginOrigin}/en/login?return_to=${encodeURIComponent(square)}` })
