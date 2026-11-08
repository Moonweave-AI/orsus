/** Desktop session feeds for wave 2 group b08. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { createSessionFetch } from '../../feed-session-fetch.ts'
import { capture, date, decimal, json, list, text } from '../wave4/d01-transport.ts'

const BITCHUTE = 'https://www.bitchute.com'
const BITCHUTE_API = 'https://api.bitchute.com'
const GOG = 'https://www.gog.com'
const GOG_DREAMLIST = `${GOG}/dreamlist/`
const KASKUS = 'https://www.kaskus.co.id'
const toutiao = 'https://www.toutiao.com'
const toutiaoToken = 'MS4wLjABAAAA[A-Za-z0-9_-]{8,116}'
const toutiaoCookies = { url: toutiao, names: [['sessionid', 'sessionid_ss']] }

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function bitchuteRows(body: string): readonly Record<string, string>[] {
  const videos = record(JSON.parse(body))?.videos
  if (!Array.isArray(videos)) throw new Error('Invalid Bitchute subscriptions')
  return videos.flatMap((value) => {
    const video = record(value)
    const id = video?.video_id
    const title = video?.video_name
    if (typeof id !== 'string' || !/^[A-Za-z0-9]{8,32}$/.test(id) || typeof title !== 'string' || !title.trim() || video?.video_url !== `/video/${id}/`) return []
    const publishedAt = typeof video.date_published === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(video.date_published) ? video.date_published : undefined
    return [{ id, title: title.trim(), url: `https://www.bitchute.com/video/${id}/`, ...(publishedAt && { publishedAt }) }]
  })
}

function rumbleRows(body: string): readonly Record<string, string>[] {
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error('Invalid Rumble subscriptions')
  }
  const items = record(payload)?.items
  if (!Array.isArray(items)) throw new Error('Invalid Rumble subscriptions')
  return items.flatMap((value) => {
    const item = record(value)
    const id = typeof item?.id === 'number' && Number.isSafeInteger(item.id) && item.id > 0 ? String(item.id) : ''
    const url = item?.url
    if (!id || typeof item?.title !== 'string' || !item.title.trim() || typeof url !== 'string' || !url.startsWith('https://rumble.com/')) return []
    const publishedAt = typeof item.upload_date === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(item.upload_date) ? item.upload_date : undefined
    return [{ id, title: item.title.trim(), url, ...(publishedAt && { publishedAt }) }]
  })
}

function toutiaoFollow(payload: unknown): readonly Record<string, string>[] {
  const data = record(payload)
  const rows = data?.data
  if (data?.message !== 'success' || !Array.isArray(rows)) throw new Error('Invalid Toutiao following')
  const result = rows.flatMap((value) => {
    const item = record(value)
    if (!item || item.is_feed_ad === true || typeof item.title !== 'string' || !item.title.trim()) return []
    const source = typeof item.source_url === 'string' ? /^\/(?:group|article)\/([A-Za-z0-9_-]+)\/?$/.exec(item.source_url)?.[1] : undefined
    if (!source) return []
    const publishedAt = typeof item.behot_time === 'number' && Number.isSafeInteger(item.behot_time) && item.behot_time > 0
      ? new Date(item.behot_time * 1000).toISOString() : undefined
    return [{ group_id: source, title: item.title.trim(), url: `https://www.toutiao.com/group/${source}/`, ...(publishedAt && { published_at: publishedAt }) }]
  })
  if (rows.length && !result.length) throw new Error('Toutiao following contained no identifiable posts')
  return result
}

function decodeXml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_mark, digits: string) => {
      const code = Number(digits)
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function kaskusHot(xml: string): readonly Record<string, string>[] {
  if (!xml.startsWith('<?xml') || !xml.includes('<rss')) throw new Error('Invalid Kaskus hot threads')
  return xml.split('<item>').slice(1).flatMap((chunk) => {
    const title = decodeXml((/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/.exec(chunk)?.[1] ?? '').trim())
    const link = (/<link>([\s\S]*?)<\/link>/.exec(chunk)?.[1] ?? '').trim()
    const id = /\/thread\/([0-9a-f]{8,32})(?:\/|$)/i.exec(link)?.[1]
    if (!id || !title || !link.startsWith('https://www.kaskus.co.id/thread/')) return []
    const publishedAt = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(chunk)?.[1]?.trim()
    return [{ id, title, url: link, ...(publishedAt && { publishedAt }) }]
  })
}

const rowFields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const

const readBitchuteSubscriptions: LocalFeedReader = async ({ page, fetch }) => {
  if (!page) throw new Error('Bitchute subscriptions require a signed-in page')
  const session = await page.evaluate((origin) => {
    if (location.origin !== origin) return null
    const token = localStorage.getItem('user_access_token')?.replace(/^__q_strn\|/, '')
    const service = localStorage.getItem('xServiceInfo')
    return { token, service }
  }, BITCHUTE)
  if (!session?.token || !/^[A-Za-z0-9_.~+\/-]{16,4096}={0,2}$/.test(session.token)) throw new FeedAuthRequiredError()
  const headers = {
    'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${session.token}`,
    ...(session.service && /^[a-z0-9]{28,128}$/.test(session.service) && { 'x-service-info': session.service }),
  }
  const profile = await fetch(`${BITCHUTE_API}/api/beta/profile`, { method: 'POST', headers, body: '{}' })
  if ([400, 401, 403].includes(profile.status)) throw new FeedAuthRequiredError()
  if (!profile.ok) throw new Error('Bitchute account identity unavailable')
  const owner = record(await profile.json())?.profile_id
  if (typeof owner !== 'string' || !/^[A-Za-z0-9_-]{4,128}$/.test(owner)) throw new Error('Invalid Bitchute account identity')
  const response = await fetch(`${BITCHUTE_API}/api/beta/videos`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ selection: 'subscribed', offset: 0, limit: 20, advertisable: true }),
  })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error('Invalid Bitchute subscriptions')
  return bitchuteRows(await response.text())
}

async function readRumbleSubscriptions({ page }: { page: IPage | null }): Promise<unknown> {
  if (!page) throw new Error('Rumble subscriptions require a signed-in page')
  await page.goto('https://rumble.com/account/subscriptions', { waitUntil: 'load' })
  const script: unknown = await page.evaluate<unknown>(`(() => {
    const node = document.querySelector('rum-videos-grid script[type="application/json"]')
    return node && node.textContent ? node.textContent : ''
  })()`)
  if (typeof script !== 'string' || !script.trim()) throw new Error('Rumble subscriptions require a signed-in page')
  return rumbleRows(script)
}

const gogActor = {
  url: GOG_DREAMLIST,
  async verifyActor(page: Pick<IPage, 'evaluate'>): Promise<string | null> {
    const timeout = 8000
    const fetcher = createSessionFetch(page, [GOG], 1, 2 * 1024 * 1024, timeout, AbortSignal.timeout(timeout), GOG)
    const actor = await json(fetcher, `${GOG}/userData.json`, 'GOG account', {
      headers: { accept: 'application/json', 'cache-control': 'no-cache' },
    })
    if (actor.isLoggedIn === false) return null
    const id = decimal(actor.userId)
    if (actor.isLoggedIn !== true || !id) throw new Error('Invalid GOG account identity')
    return id
  },
}

const readGogDreamlist: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const actor = await gogActor.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const rows: unknown = await page.evaluate(async ({ origin, actor }) => {
    if (location.origin !== origin || location.pathname !== '/dreamlist/') throw new Error('GOG Dreamlist document changed')
    const invoke = (receiver: unknown, name: string, ...args: unknown[]): unknown => {
      if (receiver === null || (typeof receiver !== 'object' && typeof receiver !== 'function')) {
        throw new Error('Invalid GOG Dreamlist SDK')
      }
      const method: unknown = Reflect.get(receiver, name)
      if (typeof method !== 'function') throw new Error('Invalid GOG Dreamlist SDK')
      const value: unknown = Reflect.apply(method, receiver, args)
      return value
    }
    const deadline = Date.now() + 5000
    let injector: unknown
    while (!injector && Date.now() < deadline) {
      const menu = document.querySelector('nav.menu-v3')
      const angular: unknown = Reflect.get(window, 'angular')
      injector = menu && angular ? invoke(invoke(angular, 'element', menu), 'injector') : undefined
      if (!injector) await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (!injector) throw new Error('GOG Dreamlist notifications are unavailable')
    const identity = invoke(injector, 'get', 'menuBasicUserData')
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        invoke(invoke(injector, 'get', 'menuNotificationListLoad'), 'getIsNotificationListFilledPromise'),
        new Promise((_, reject) => { timer = setTimeout(() => { reject(new Error('GOG Dreamlist notification load timed out')) }, Math.max(0, deadline - Date.now())) }),
      ])
    } finally { clearTimeout(timer) }
    if (!invoke(identity, 'isUserLoggedIn')) throw new Error('GOG Dreamlist account changed')
    const user = invoke(identity, 'getUserData')
    if (user === null || typeof user !== 'object' || !('id' in user) || user.id !== actor) {
      throw new Error('GOG Dreamlist account changed')
    }
    const notifications = invoke(invoke(injector, 'get', 'menuNotificationsRepository'), 'getNotifications')
    if (!Array.isArray(notifications)) throw new Error('Invalid GOG Dreamlist notifications')
    const notificationRows: readonly unknown[] = notifications
    const updates = notificationRows.flatMap((value) => {
      if (value === null || typeof value !== 'object') return []
      const row = value as Record<string, unknown>
      if (row.type !== 'dreamlist_testimonial_created' && row.type !== 'dreamlist_game_released') return []
      const { type, id, product_title: title, link, creationTimestamp } = row
      if (typeof id !== 'string' || id.length === 0 || id.length > 128
        || typeof title !== 'string' || !title.trim() || title.length > 300
        || typeof link !== 'string' || link.length > 2048
        || typeof creationTimestamp !== 'number' || !Number.isSafeInteger(creationTimestamp) || creationTimestamp <= 0) {
        throw new Error('Invalid GOG Dreamlist update')
      }
      return [{ type, id, title: title.trim(), link, creationTimestamp }]
    })
    return updates.sort((a, b) => b.creationTimestamp - a.creationTimestamp).slice(0, 25)
  }, { origin: GOG, actor })
  if (!Array.isArray(rows)) throw new Error('Invalid GOG Dreamlist updates')
  const updates = new Map<string, Record<string, string>>()
  for (const value of rows) {
    const row = record(value)
    if (!row || typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.link !== 'string') {
      throw new Error('Invalid GOG Dreamlist update')
    }
    const kind = row.type === 'dreamlist_testimonial_created' ? 'New Dreamlist story'
      : row.type === 'dreamlist_game_released' ? 'Released on GOG' : undefined
    const url = URL.canParse(row.link, GOG) ? new URL(row.link, GOG) : undefined
    const publishedAt = typeof row.creationTimestamp === 'number' ? date(row.creationTimestamp, 1000) : undefined
    if (!kind || !url || url.origin !== GOG || url.username || url.password || !publishedAt
      || !/^\/(?:dreamlist\/game\/|(?:[a-z]{2}\/)?game\/)[a-z0-9_-]+\/?$/iu.test(url.pathname)) {
      throw new Error('Invalid GOG Dreamlist update')
    }
    const id = `${String(row.type)}:${row.id}`
    const anchor = url.hash === '#game-card-testimonials' ? url.hash : ''
    updates.set(id, { id, title: `${row.title} — ${kind}`, url: `${GOG}${url.pathname}${anchor}`, publishedAt })
  }
  return [...updates.values()]
}

async function toutiaoActor(fetcher: typeof fetch): Promise<string> {
  const account = await json(fetcher, toutiao + '/passport/web/account/info/?aid=24', 'Toutiao account')
  const data = record(account.data)
  if (account.message === 'error' && (data?.error_code === 1 || data?.error_code === 13)) throw new FeedAuthRequiredError()
  const id = decimal(data?.user_id_str ?? data?.user_id)
  if (account.message !== 'success' || !id) throw new Error('Toutiao account identity is unavailable')
  return id
}

const readToutiaoFollow: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Toutiao following requires a platform window')
  const actor = await toutiaoActor(sessionFetch)
  const rows = toutiaoFollow(await json(sessionFetch, toutiao + '/api/pc/feed/?category=follow', 'Toutiao following'))
  if (await toutiaoActor(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const readToutiaoCreator: LocalFeedReader = async ({ page, args }) => {
  const token = text(args.token)
  if (!new RegExp(`^${toutiaoToken}$`).test(token)) throw new Error('Invalid Toutiao creator token')
  const path = '/c/user/token/' + token + '/'
  const payload = await capture(page, {
    origin: toutiao, path: '/api/pc/list/feed', method: 'GET', preserveIds: true,
    matches: url => url.searchParams.get('token') === token && url.searchParams.get('category') === 'profile_all'
      && url.searchParams.get('max_behot_time') === '0',
  }, async (active) => { await active.goto(toutiao + path) })
  if (payload.message !== 'success') throw new Error('Toutiao rejected the creator request')
  const items = list(payload.data, 'Toutiao creator posts').flatMap((value) => {
    const entry = record(value)
    const id = decimal(entry?.id)
    const type = entry?.cell_type
    const title = text(entry?.title) || (type === 32 ? text(entry?.content).split('\n', 1)[0] : '')
    if (!id || !title || typeof type !== 'number') return []
    const section = type === 0 || type === 49 ? 'video' : type === 32 ? 'w' : 'article'
    return [{ id, title, url: `${toutiao}/${section}/${id}/`, publishedAt: date(entry?.publish_time, 1000) }]
  })
  if (!items.length) throw new Error('Toutiao did not return identifiable creator posts')
  return items
}

async function readKaskusHot({ fetch }: { fetch: typeof globalThis.fetch }): Promise<unknown> {
  const response = await fetch('https://www.kaskus.co.id/rss')
  if (!response.ok) throw new Error('Invalid Kaskus hot threads')
  const xml = new TextDecoder('utf-8').decode(await response.arrayBuffer())
  return kaskusHot(xml)
}

const kaskusActor = {
  url: `${KASKUS}/home`,
  async verifyActor(page: Pick<IPage, 'evaluate'>): Promise<string | null> {
    const timeout = 7000
    const fetcher = createSessionFetch(page, [KASKUS], 1, 64 * 1024, timeout, AbortSignal.timeout(timeout), KASKUS)
    const response = await fetcher(`${KASKUS}/api/users/current`, {
      headers: { accept: 'application/json', 'cache-control': 'no-cache' },
    })
    if (response.status === 401) return null
    if (!response.ok) throw new Error('Kaskus account request failed')
    const identity = record(record(await response.json())?.data)?.id
    if (identity === '0') return null
    const id = decimal(identity)
    if (!id) throw new Error('Invalid Kaskus account identity')
    return id
  },
}

const readKaskusFollowedHot: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const items = new Map<string, Record<string, string>>()
  let cursor = ''
  for (let page = 0; page < 2; page++) {
    const target = new URL('/api/hot-threads/followed', KASKUS)
    target.search = new URLSearchParams({ limit: '5', cursor }).toString()
    const response = await json(sessionFetch, target, 'Kaskus Followed Hot Threads', { headers: { accept: 'application/json' } })
    const next = record(response.meta)?.cursor
    if (next !== null && (typeof next !== 'string' || next.length > 512)) throw new Error('Invalid Kaskus follow cursor')
    const threads = list(response.data, 'Kaskus Followed Hot Threads')
    if (threads.length > 5) throw new Error('Invalid Kaskus follow page')
    for (const value of threads) {
      const row = record(value)
      const id = text(row?.id)
      const slug = text(row?.slug)
      const title = text(row?.title)
      if (!/^[a-f0-9]{24}$/u.test(id) || !/^[a-z0-9-]+$/u.test(slug) || !title) throw new Error('Invalid Kaskus followed thread')
      const publishedAt = date(row?.dateline, 1000)
      if (!items.has(id)) items.set(id, { id, title, url: `${KASKUS}/thread/${id}/${slug}`, ...(publishedAt && { publishedAt }) })
    }
    if (!next) break
    if (next === cursor) throw new Error('Repeated Kaskus follow cursor')
    cursor = next
  }
  return [...items.values()]
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Bitchute', BITCHUTE, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: BITCHUTE,
      authStorage: { origin: BITCHUTE, names: ['user_access_token'] },
      networkOrigins: [BITCHUTE_API], maxRequests: 2, fields: rowFields,
      read: readBitchuteSubscriptions,
    },
  }),
  defineFeedSource('Rumble', 'https://rumble.com', {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: 'https://rumble.com/account/subscriptions',
      authCookies: { url: 'https://rumble.com/account/subscriptions', names: ['u_s'] },
      networkOrigins: ['https://rumble.com'], maxRequests: 1, fields: rowFields,
      read: readRumbleSubscriptions,
    },
  }, { loginUrl: 'https://rumble.com/login.php?next=%2Faccount%2Fsubscriptions' }),
  defineFeedSource('GOG', GOG, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: gogActor.url, authPage: gogActor,
      networkOrigins: [GOG], maxRequests: 1, fields: rowFields,
      read: readGogDreamlist,
    },
  }, { loginUrl: GOG_DREAMLIST }),
  defineFeedSource('Kaskus', KASKUS, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: kaskusActor.url, authPage: kaskusActor,
      networkOrigins: [KASKUS], maxRequests: 2, fields: rowFields, read: readKaskusFollowedHot,
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.kaskus.co.id'], maxRequests: 1, fields: rowFields,
      read: readKaskusHot,
    },
  }),
  defineFeedSource('今日头条', toutiao, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: toutiao,
      authCookies: { ...toutiaoCookies, verifyActor: toutiaoActor }, args: {}, networkOrigins: [toutiao], maxRequests: 3,
      fields: { id: 'group_id', title: 'title', url: 'url', publishedAt: 'published_at' },
      read: readToutiaoFollow,
    },
    F5: {
      driver: 'local', browser: true, authentication: 'required', authCookies: toutiaoCookies, args: {},
      input: { kind: 'account', argument: 'token', pattern: toutiaoToken },
      parameters: [{ name: 'token', required: true }], read: readToutiaoCreator,
    },
  }),
]
