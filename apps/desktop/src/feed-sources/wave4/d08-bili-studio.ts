/** Bilibili International's account feeds and regional Creator Center ranking. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { capture, decimal, json, list, record, text } from './d01-transport.ts'

const STUDIO = 'https://studio.bilibili.tv'
const SITE = 'https://www.bilibili.tv'
const API = 'https://api.bilibili.tv'
const HOME = `${SITE}/index.html`
const FOLLOW_PAGE_SIZE = 20
const FOLLOW_REQUEST_LIMIT = 300
const ITEM_LIMIT = 20

const bilibiliActor: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    return page.evaluate(async (origin) => {
      if (location.origin !== origin) throw new Error('Bilibili International account page changed')
      for (let attempt = 0; attempt < 24; attempt++) {
        const root = document.getElementById('app')
        const read = (value: unknown, key: string): unknown =>
          value && typeof value === 'object' ? Reflect.get(value, key) : undefined
        const app = read(root, '__vue_app__')
        const state = read(read(read(read(app, 'config'), 'globalProperties'), '$pinia'), 'state')
        const value = read(read(read(state, 'value'), 'common'), 'userInfo')
        const info = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
        if (info?.is_login === false) return null
        if (info?.is_login === true && typeof info.mid === 'string' && /^[1-9][0-9]{0,18}$/.test(info.mid)) return info.mid
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      throw new Error('Bilibili International account identity unavailable')
    }, SITE)
  },
}

const readRecommendations: LocalFeedReader = async ({ page }) => {
  const result = await capture(page, {
    origin: API, method: 'GET', path: '/intl/gateway/web/v2/home/recommend',
    matches: url => url.searchParams.get('pn') === '1' && url.searchParams.get('platform') === 'web',
  }, async (browser) => {
    await browser.goto(HOME)
    await browser.evaluate((origin) => {
      if (location.origin !== origin) throw new Error('Bilibili International homepage changed')
      window.scrollTo(0, document.body.scrollHeight)
    }, SITE)
  })
  if (result.code !== 0) throw new Error('Bilibili International recommendations unavailable')
  const seen = new Set<string>()
  return list(record(result.data).cards, 'Bilibili International recommendations').flatMap((value) => {
    const card = record(value)
    const type = card.type
    const title = text(card.title).slice(0, 512)
    const video = type === 'ugc' ? decimal(card.aid) : ''
    const season = type === 'ogv' ? decimal(card.season_id) : ''
    const id = video || (season && `season:${season}`)
    if (!id || !title || card.unavailable === true || seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url: video ? `${SITE}/en/video/${video}` : `${SITE}/en/play/${season}` }]
  }).slice(0, ITEM_LIMIT)
}

async function bilibiliGet(fetcher: typeof fetch, resource: 'user' | 'user/following/list' | 'user/archives' | 'ugc/play/info', params: Record<string, string>) {
  const url = new URL(`/intl/gateway/web/v2/${resource}`, API)
  url.search = new URLSearchParams({ ...params, s_locale: 'en', platform: 'web' }).toString()
  const response = await json(fetcher, url, 'Bilibili International Following', { headers: { accept: 'application/json' } })
  if (response.code === -403 && resource === 'user/following/list') throw new FeedAuthRequiredError()
  if (response.code !== 0) throw new Error('Bilibili International Following request failed')
  return record(response.data)
}

async function datedUpload(fetcher: typeof fetch, creator: string, upload: { id: string; title: string }) {
  const info = await bilibiliGet(fetcher, 'ugc/play/info', { aid: upload.id })
  const archive = record(info.archive)
  const stamp = text(archive.formatted_pub_date)
  if (decimal(archive.aid) !== upload.id || decimal(record(archive.uploader).mid) !== creator
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(stamp) || !Number.isFinite(Date.parse(stamp))) {
    throw new Error('Bilibili International upload identity or publication date did not match')
  }
  const description = text(archive.desc)
  return { ...upload, url: `${SITE}/en/video/${upload.id}`, publishedAt: new Date(stamp).toISOString(),
    ...(description && { content: { text: description, format: 'text' as const } }) }
}

async function* creatorUploads(fetcher: typeof fetch, mid: string) {
  const seen = new Set<string>()
  let previous = ''
  for (let pn = 1; ; pn++) {
    const archive = await bilibiliGet(fetcher, 'user/archives', { mid, pn: String(pn), ps: String(ITEM_LIMIT) })
    if (archive.pn !== pn || typeof archive.has_next !== 'boolean') throw new Error('Invalid Bilibili International creator page')
    const cards = list(archive.cards, 'Bilibili International creator uploads')
    if (cards.length > ITEM_LIMIT || !cards.length && archive.has_next) throw new Error('Invalid Bilibili International creator uploads')
    for (const value of cards) {
      const card = record(value)
      const id = decimal(card.aid)
      const title = text(card.title).slice(0, 512)
      if (card.type !== 'ugc' || card.card_type !== 'ugc_space' || decimal(record(card.author).mid) !== mid
        || card.unavailable !== false || !id || !title) continue
      if (seen.has(id)) throw new Error('Bilibili International creator archive repeated an upload')
      seen.add(id)
      const upload = await datedUpload(fetcher, mid, { id, title })
      if (previous && upload.publishedAt > previous) throw new Error('Bilibili International creator archive order changed')
      previous = upload.publishedAt
      yield upload
    }
    if (!archive.has_next) return
  }
}

const readFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Bilibili International Following requires a platform page')
  const owner = await bilibiliActor.verifyActor(page)
  if (!owner) throw new FeedAuthRequiredError()
  const fetcher = sessionFetch
  async function verifyViewer() {
    const viewer = await bilibiliGet(fetcher, 'user', {})
    if (viewer.is_login !== true || decimal(viewer.mid) !== owner) throw new FeedAuthRequiredError()
  }
  await verifyViewer()
  const ids = new Set<string>()
  const cursors = new Set<string>()
  let cursor = '0'
  for (;;) {
    cursors.add(cursor)
    const membership = await bilibiliGet(sessionFetch, 'user/following/list', { mid: owner, ps: String(FOLLOW_PAGE_SIZE), cursor })
    const followees = list(membership.followings, 'Bilibili International followees')
    if (followees.length > FOLLOW_PAGE_SIZE || typeof membership.has_more !== 'boolean') {
      throw new Error('Invalid Bilibili International Following page')
    }
    const previousCount = ids.size
    for (const value of followees) {
      const mid = decimal(record(value).mid)
      if (!mid || mid === owner) throw new Error('Invalid Bilibili International followed account')
      ids.add(mid)
    }
    const minimumRequests = ids.size + cursors.size + 2
    if (minimumRequests > FOLLOW_REQUEST_LIMIT) throw new Error('Bilibili International Following exceeds the read budget')
    if (!membership.has_more) break
    const next = typeof membership.cursor === 'string' ? membership.cursor : decimal(membership.cursor)
    if (ids.size === previousCount || !next || next.length > 512 || cursors.has(next)) {
      throw new Error('Invalid Bilibili International Following cursor')
    }
    if (minimumRequests === FOLLOW_REQUEST_LIMIT) throw new Error('Bilibili International Following exceeds the read budget')
    cursor = next
  }
  const archives = new Map<string, { uploads: ReturnType<typeof creatorUploads>; head: Awaited<ReturnType<typeof datedUpload>> }>()
  for (const mid of ids) {
    const uploads = creatorUploads(sessionFetch, mid)
    const first = await uploads.next()
    if (!first.done) archives.set(mid, { uploads, head: first.value })
  }
  const items = new Map<string, Awaited<ReturnType<typeof datedUpload>>>()
  while (archives.size && items.size < ITEM_LIMIT) {
    const [mid, next] = [...archives].reduce((first, entry) => entry[1].head.publishedAt > first[1].head.publishedAt ? entry : first)
    if (items.has(next.head.id)) throw new Error('Bilibili International Following returned a duplicate upload')
    items.set(next.head.id, next.head)
    if (items.size === ITEM_LIMIT) break
    const candidate = await next.uploads.next()
    if (candidate.done) archives.delete(mid)
    else next.head = candidate.value
  }
  await verifyViewer()
  if (await bilibiliActor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
  return [...items.values()]
}

const readRanking: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Missing Bilibili International Creator Center page')
  for (let attempt = 0; attempt < 24; attempt++) {
    const result = await page.evaluate(({ studio, site }) => {
      if (location.origin !== studio || location.pathname !== '/') return { kind: 'unavailable' }
      const rank = document.querySelector('.top-list')
      if (!rank) return { kind: 'loading' }
      if (rank.querySelector('.top-list__content-failed')) return { kind: 'unavailable' }
      const region = rank.querySelector<HTMLInputElement>('.top-list__select input')?.value.trim()
      if (!region) return { kind: 'loading' }
      const cards = [...rank.querySelectorAll('.top-card__content-item .card-item-video__item[data-b-expose-data]')]
      if (!cards.length) return { kind: 'loading' }
      const items = new Map<number, { id: string; title: string; url: string }>()
      const identities = new Set<string>()
      for (const card of cards) {
        if (card.closest('[hidden], [aria-hidden="true"]')) continue
        const title = card.querySelector('.card-item-video-details-title')?.textContent.trim().slice(0, 512)
        const data: unknown = JSON.parse(card.getAttribute('data-b-expose-data') ?? 'null')
        if (!data || typeof data !== 'object' || !('aid' in data) || !('pos' in data) || !title) continue
        const id = typeof data.aid === 'string' || typeof data.aid === 'number' && Number.isSafeInteger(data.aid) ? String(data.aid) : ''
        const position = data.pos
        if (!/^[1-9][0-9]{0,18}$/.test(id) || typeof position !== 'number' || !Number.isSafeInteger(position)
          || position < 1 || position > 20 || items.has(position) || identities.has(id)) return { kind: 'unavailable' }
        identities.add(id)
        items.set(position, { id, title, url: `${site}/en/video/${id}` })
      }
      if (!items.size) return { kind: 'loading' }
      const ordered = [...items].sort(([left], [right]) => left - right)
      if (ordered.some(([position], index) => position !== index + 1)) return { kind: 'unavailable' }
      return { kind: 'ready', items: ordered.map(([, item]) => item) }
    }, { studio: STUDIO, site: SITE })
    if (result.kind === 'ready') return result.items
    if (result.kind === 'unavailable') break
    await page.sleep(0.25)
  }
  throw new Error('Bilibili International regional video ranking unavailable')
}

/** Read account recommendations, recent uploads by followed creators, and the public Creator Center ranking. */
export const bilibiliOperations: OpenCliFeedDescriptor = defineFeedSource('Bilibili海外站', SITE, {
  F1: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME, authPage: bilibiliActor,
    read: readRecommendations,
  },
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME, authPage: bilibiliActor,
    networkOrigins: [API], maxRequests: FOLLOW_REQUEST_LIMIT, read: readFollowing,
  },
  F4: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, origin: `${STUDIO}/`, read: readRanking,
  },
}, { loginUrl: HOME })
