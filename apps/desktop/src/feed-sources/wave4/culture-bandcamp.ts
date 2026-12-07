/** Bandcamp's signed-in Music Feed and public release operations. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { date, decimal, json, list, record, text } from './d01-transport.ts'

const ORIGIN = 'https://bandcamp.com'
const FANS = `${ORIGIN}/andrewjervis/following/artists_and_labels`
const QUERY = /^[^\u0000-\u001f]{1,120}$/
const RELEASE_ID = /^([1-9][0-9]{0,14}):([at]):([1-9][0-9]{0,14})$/
const MUSIC_FEED = `${ORIGIN}/fan_dash_feed_updates`
const MAX_RELEASES = 25
const MAX_STORY_PAGES = 8

async function fanIdentity(page: Pick<IPage, 'evaluate'>) {
  const viewer = await page.evaluate((origin) => {
    if (location.origin !== origin) return undefined
    const raw = document.getElementById('pagedata')?.getAttribute('data-blob')
    if (!raw) return undefined
    const data: unknown = JSON.parse(raw)
    const current = data && typeof data === 'object' && 'current_fan' in data ? data.current_fan : undefined
    return current && typeof current === 'object' && 'fan_id' in current ? current.fan_id : undefined
  }, ORIGIN)
  if (viewer === null) return null
  const id = decimal(viewer)
  if (!id) throw new Error('Bandcamp fan identity unavailable')
  return id
}

const actor: FeedPageActor = {
  url: FANS,
  verifyActor: fanIdentity,
}

function bandUrl(value: unknown): URL | undefined {
  const url = URL.parse(text(value))
  return url?.protocol === 'https:' && !url.username && !url.password && !url.port
    && /^[a-z0-9-]+\.bandcamp\.com$/.test(url.hostname) ? url : undefined
}

function releaseUrl(value: unknown, kind: string): URL | undefined {
  const url = bandUrl(value)
  const path = kind === 'a' ? /^\/album\/[a-z0-9%-]+$/i : /^\/track\/[a-z0-9%-]+$/i
  return url && !url.search && !url.hash && path.test(url.pathname) ? url : undefined
}

async function readRelease(fetch: typeof globalThis.fetch, bandId: string, kind: string, itemId: string) {
  const query = new URLSearchParams({ band_id: bandId, tralbum_type: kind, tralbum_id: itemId })
  const row = await json(fetch, `${ORIGIN}/api/mobile/24/tralbum_details?${query}`, 'Bandcamp release')
  const title = text(row.title)
  const url = releaseUrl(row.bandcamp_url, kind)
  const band = record(row.band)
  if (decimal(row.id) !== itemId || decimal(band.band_id) !== bandId || row.type !== kind || !title || !url) {
    throw new Error('Bandcamp returned a different or invalid release')
  }
  const summary = text(row.tralbum_artist) || text(band.name)
  const body = [text(row.about), text(row.credits)].filter(Boolean).join('\n\n')
  const content = body && { text: body.slice(0, 15000), format: 'text' as const,
    ...(body.length > 15000 && { truncated: true as const }) }
  const publishedAt = date(row.release_date, 1000)
  return {
    title: title.slice(0, 512), url: url.href,
    ...(summary && { summary: summary.slice(0, 512) }),
    ...(content && { content }), ...(publishedAt && { publishedAt }),
  }
}

const followedReleases: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const fan = await fanIdentity(page)
  if (!fan) throw new FeedAuthRequiredError()
  const items = new Map<string, ParsedFeedItem>()
  let olderThan = Math.floor(Date.now() / 1000)
  for (let index = 0; index < MAX_STORY_PAGES; index++) {
    const response = await json(sessionFetch, MUSIC_FEED, 'Bandcamp Music Feed', {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: new URLSearchParams({ fan_id: fan, older_than: String(olderThan) }),
    })
    const stories = record(response.stories)
    const rows = list(stories.entries, 'Bandcamp Music Feed stories')
    for (const value of rows) {
      const story = record(value)
      if (story.story_type !== 'nr') continue
      if (decimal(story.fan_id) !== fan) throw new FeedAuthRequiredError()
      if (story.item_type === 'p') continue
      const kind = story.tralbum_type ?? story.item_type
      if (kind !== 'a' && kind !== 't') throw new Error('Invalid Bandcamp Music Feed release type')
      const id = `${decimal(story.band_id)}:${kind}:${decimal(story.tralbum_id ?? story.item_id)}`
      const title = text(story.item_title)
      if (!RELEASE_ID.test(id) || !title) throw new Error('Invalid Bandcamp Music Feed release')
      const link = URL.parse(text(story.item_url))
      if (link) link.search = ''
      const url = releaseUrl(link?.href, kind)
      const time = Date.parse(text(story.story_date))
      const summary = text(story.band_name)
      if (!items.has(id)) items.set(id, { id, title: title.slice(0, 512),
        ...(url && { url: url.href }), ...(summary && { summary: summary.slice(0, 512) }),
        ...(Number.isFinite(time) && { publishedAt: new Date(time).toISOString() }),
      })
      if (items.size >= MAX_RELEASES) break
    }
    const next = stories.oldest_story_date
    if (items.size >= MAX_RELEASES || !rows.length || next == null || next === 0) break
    if (typeof next !== 'number' || !Number.isSafeInteger(next) || next < 1 || next >= olderThan) {
      throw new Error('Invalid Bandcamp Music Feed cursor')
    }
    if (index === MAX_STORY_PAGES - 1) throw new Error('Bandcamp Music Feed pagination is incomplete')
    olderThan = next
  }
  await page.goto(FANS)
  if (await fanIdentity(page) !== fan) throw new FeedAuthRequiredError()
  return [...items.values()]
}

const publicCommand = { driver: 'local', browser: false, authentication: 'anonymous', args: {},
  networkOrigins: [ORIGIN], maxRequests: 1 } as const

const search: FeedCommand = {
  ...publicCommand,
  input: { kind: 'query', argument: 'query', pattern: QUERY.source },
  parameters: [{ name: 'query', required: true }],
  async read({ args, fetch }: Parameters<LocalFeedReader>[0]) {
    if (typeof args.query !== 'string' || !args.query.trim() || !QUERY.test(args.query)) throw new Error('Invalid Bandcamp search')
    const payload = await json(fetch, `${ORIGIN}/api/bcsearch_public_api/1/autocomplete_elastic`, 'Bandcamp search', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ search_text: args.query.trim(), search_filter: '', full_page: false, fan_id: null }),
    })
    return list(record(payload.auto).results, 'Bandcamp search').flatMap((value) => {
      const row = record(value)
      const kind = row.type
      if (kind !== 'a' && kind !== 't') return []
      const id = `${decimal(row.band_id)}:${kind}:${decimal(row.id)}`
      const title = text(row.name)
      const url = releaseUrl(row.item_url_path, kind)
      const summary = text(row.band_name)
      return RELEASE_ID.test(id) && title && url
        ? [{ id, title: title.slice(0, 512), url: url.href, ...(summary && { summary: summary.slice(0, 512) }) }]
        : []
    })
  },
}

const detail: FeedCommand = {
  ...publicCommand,
  input: { kind: 'url', argument: 'id', pattern: RELEASE_ID.source },
  parameters: [{ name: 'id', required: true }],
  async read({ args, fetch }: Parameters<LocalFeedReader>[0]) {
    const match = typeof args.id === 'string' ? RELEASE_ID.exec(args.id) : null
    const bandId = match?.[1]
    const kind = match?.[2]
    const itemId = match?.[3]
    if (!bandId || !kind || !itemId) throw new Error('Invalid Bandcamp release identity')
    return [{ id: match[0], ...await readRelease(fetch, bandId, kind, itemId) }]
  },
}

/** Native release stories from the connected fan's followed artists and labels. */
export const bandcampCultureFeed = defineFeedSource('Bandcamp', ORIGIN, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: FANS,
    authPage: actor, networkOrigins: [ORIGIN], maxRequests: MAX_STORY_PAGES,
    read: followedReleases,
  },
}, { loginUrl: `${ORIGIN}/login`, search: { flow: 'F4', command: search }, detail: { input: 'id', command: detail } })
