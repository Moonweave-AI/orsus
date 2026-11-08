/** TradingView chart indicator favorites in the current owner's account. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.tradingview.com'
const chart = `${origin}/chart/`
const pine = 'https://pine-facade.tradingview.com'
const maxScripts = 30
const metadataConcurrency = 4
const followingPath = '/api/v2/user/onsite_notifications/'
const followingPageLimit = 2
const scriptIdPattern = '(?:PUB|USER|STD);[A-Za-z0-9._%+ -]{1,128}'
const scriptIdMatcher = new RegExp(`^${scriptIdPattern}$`)

const actor: FeedPageActor = {
  url: chart,
  verifyActor: page => page.evaluate(() => {
    if (location.origin !== 'https://www.tradingview.com' || location.pathname !== '/chart/') throw new Error('Unexpected TradingView chart')
    const signedIn: unknown = Reflect.get(globalThis, 'is_authenticated')
    if (signedIn === false) return null
    const user: unknown = Reflect.get(globalThis, 'user')
    const id = user && typeof user === 'object' && 'id' in user ? user.id : undefined
    if (signedIn !== true || !/^[1-9]\d{0,15}$/.test(String(id))) throw new Error('Invalid TradingView chart account')
    return String(id)
  }),
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

const readFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('TradingView Following requires a browser')
  const account = await actor.verifyActor(page)
  if (!account) throw new FeedAuthRequiredError()
  const items = new Map<string, { id: string; title: string; url: string; summary?: string; publishedAt?: string }>()
  const seen = new Set<string>()
  let target: URL | null = new URL(followingPath + '?type=following', origin)
  for (let index = 0; index < followingPageLimit; index++) {
    if (target.origin !== origin || target.pathname !== followingPath || target.username || target.password || target.hash
      || target.searchParams.getAll('type').join(',') !== 'following' || seen.has(target.href)) {
      throw new Error('Invalid TradingView Following page')
    }
    seen.add(target.href)
    const response = await sessionFetch(target, { headers: { accept: 'application/json' } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('TradingView Following unavailable')
    const body = record(await response.json())
    if (response.status === 403 && body?.code === 'login_required') throw new FeedAuthRequiredError()
    if (!response.ok || !Array.isArray(body?.results) || (body.next !== null && typeof body.next !== 'string')) {
      throw new Error('Invalid TradingView Following response')
    }
    for (const entry of body.results) {
      const notification = record(entry)
      const publication = record(notification?.payload)
      if (publication?.is_public !== true || publication.is_visible !== true
        || typeof publication.is_script !== 'boolean' || typeof publication.chart_url !== 'string') continue
      const title = typeof publication.name === 'string' ? publication.name.trim().slice(0, 512) : ''
      const summary = typeof publication.description === 'string' ? publication.description.trim().slice(0, 4096) : ''
      const id = publication.image_url
      const url = URL.parse(publication.chart_url, origin)
      if (typeof id !== 'string' || !/^[A-Za-z0-9]{8}$/.test(id) || !url || url.origin !== origin || url.username || url.password || !title || items.has(id)) continue
      const segments = url.pathname.split('/')
      const slug = publication.is_script ? segments[2] : segments[3]
      if (segments[1] !== (publication.is_script ? 'script' : 'chart') || !slug?.startsWith(id + '-')) continue
      const date = typeof notification?.time === 'string' ? Date.parse(notification.time) : NaN
      const stamp = publication.date_timestamp
      const publishedAt = Number.isFinite(date) ? new Date(date).toISOString()
        : typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp > 1_000_000_000 && stamp < 10_000_000_000
          ? new Date(stamp * 1000).toISOString() : undefined
      items.set(id, { id, title, url: origin + url.pathname, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
      if (items.size === 30) break
    }
    if (items.size === 30 || body.next === null) break
    target = URL.parse(body.next, origin)
    if (!target) throw new Error('Invalid TradingView Following page')
  }
  if (await actor.verifyActor(page) !== account) throw new FeedAuthRequiredError()
  return [...items.values()]
}

async function favoriteIds(page: IPage) {
  return page.evaluate((pattern) => {
    if (location.origin !== 'https://www.tradingview.com' || location.pathname !== '/chart/') throw new Error('Unexpected TradingView chart')
    const signedIn: unknown = Reflect.get(globalThis, 'is_authenticated')
    if (signedIn === false) return null
    if (signedIn !== true) throw new Error('TradingView account state unavailable')
    const settings: unknown = Reflect.get(globalThis, 'TVSettings')
    if (!settings || typeof settings !== 'object' || !('getValue' in settings) || !('keys' in settings)
      || typeof settings.getValue !== 'function' || typeof settings.keys !== 'function') throw new Error('TradingView chart settings unavailable')
    const raw: unknown = Reflect.apply(settings.getValue, settings, ['studyMarket.favorites'])
    if (raw === undefined) {
      const keys: unknown = Reflect.apply(settings.keys, settings, [])
      if (!Array.isArray(keys)) throw new Error('TradingView chart settings unavailable')
      if (keys.length > 0) return []
    }
    if (typeof raw !== 'string' || raw.length > 64 * 1024) throw new Error('TradingView indicator favorites unavailable')
    const saved: unknown = JSON.parse(raw)
    if (!Array.isArray(saved) || saved.some(id => typeof id !== 'string')) throw new Error('Invalid TradingView indicator favorites')
    const matcher = new RegExp(`^${pattern}$`)
    const scriptIds = new Set<string>()
    for (const id of saved) {
      if (typeof id === 'string' && matcher.test(id)) scriptIds.add(id)
    }
    return [...scriptIds]
  }, scriptIdPattern)
}

const read: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  if (!page || !sessionFetch) throw new Error('TradingView favorites require the chart browser')
  const ids = await favoriteIds(page)
  if (ids === null) throw new FeedAuthRequiredError()
  const limit = typeof args.limit === 'number' && Number.isSafeInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, maxScripts) : maxScripts
  const selected = ids.slice(0, limit)
  const readMetadata = async (id: string) => {
    // Pine facade uses %25 for legacy indicator IDs containing a space or percent sign.
    const encodedId = id.replace(/ |%/g, '%25')
    const response = await sessionFetch(`${pine}/pine-facade/translate/${encodedId}/last`)
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error('TradingView favorite indicator unavailable')
    const payload = record(await response.json())
    const meta = record(record(payload?.result)?.metaInfo)
    const title = typeof meta?.description === 'string' ? meta.description.trim().slice(0, 512) : ''
    if (payload?.success !== true || (meta?.scriptIdPart !== id && meta?.scriptIdPart !== encodedId) || !title) {
      throw new Error('Invalid TradingView favorite indicator metadata')
    }
    return { id, title }
  }
  const rows: Awaited<ReturnType<typeof readMetadata>>[] = []
  for (let offset = 0; offset < selected.length; offset += metadataConcurrency) {
    rows.push(...await Promise.all(selected.slice(offset, offset + metadataConcurrency).map(readMetadata)))
  }
  return rows
}

const readSource: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  if (!page || !sessionFetch) throw new Error('TradingView source requires the chart browser')
  const id = args.script
  if (typeof id !== 'string' || !scriptIdMatcher.test(id)) throw new Error('Invalid TradingView script ID')
  const ids = await favoriteIds(page)
  if (!ids) throw new FeedAuthRequiredError()
  if (!ids.includes(id)) return []
  const encoded = encodeURIComponent(id)
  const access = await sessionFetch(`${pine}/pine-facade/is_auth_to_get/${encoded}/last`)
  if (access.status === 401) throw new FeedAuthRequiredError()
  if (access.status === 403) return []
  if (!access.ok) throw new Error('TradingView script access check unavailable')
  const allowed: unknown = await access.json()
  if (allowed === false) return []
  if (allowed !== true) throw new Error('Invalid TradingView script access')
  const source = await sessionFetch(`${pine}/pine-facade/get/${encoded}/last?no_4xx=false`)
  if (source.status === 401) throw new FeedAuthRequiredError()
  if (source.status === 403 || source.status === 404) return []
  if (!source.ok) throw new Error('TradingView script source unavailable')
  const script = record(await source.json())
  if (script?.scriptAccess !== 'open_no_auth') return []
  const title = typeof script.scriptName === 'string' ? script.scriptName.trim().slice(0, 512) : ''
  const content = typeof script.source === 'string' ? script.source.trim() : ''
  if (!title || !content) throw new Error('Invalid TradingView script source')
  return [{ id, title, content }]
}

/** Saved Pine indicators in provider order and open source for any of the owner's favorite Pine scripts. */
export const tradingViewIndicatorFavorites = defineFeedSource('TradingView', origin, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: chart, authPage: actor,
    args: {}, maxRequests: followingPageLimit, read: readFollowing,
  },
  F6: {
    driver: 'local', browser: true, authentication: 'required', origin: chart, authPage: actor,
    args: {}, parameters: [{ name: 'limit' }], networkOrigins: [pine], maxRequests: maxScripts, read,
  },
}, {
  loginUrl: `${origin}/accounts/signin/`,
  detail: { input: 'id', command: {
    driver: 'local', browser: true, authentication: 'required', origin: chart, authPage: actor,
    args: {}, networkOrigins: [pine], maxRequests: 2, read: readSource,
    input: { kind: 'query', argument: 'script', pattern: scriptIdPattern }, parameters: [{ name: 'script', required: true }],
  } },
})
