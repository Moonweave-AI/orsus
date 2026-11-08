/** Read SoundCloud metadata from its own browser pages and retained sign-in. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://soundcloud.com'
const HOME = ORIGIN + '/discover'
const FEED = ORIGIN + '/feed'
const TAG = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _-]{0,79}$/u
const TAG_INPUT = '[^\\u0000-\\u001f\\u007f/?#]{1,80}'
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const TRACK = 'https://soundcloud\\.com/[a-zA-Z0-9_-]{1,80}/[a-zA-Z0-9_-]{1,200}/?'

interface SoundCloudItem { id: string; title: string; url: string; publishedAt?: string }

const actor: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    return page.evaluate((expected) => {
      if (location.origin !== expected) throw new Error('Unexpected SoundCloud document')
      const script = Array.from(document.scripts).find(node => /^\s*window\.__sc_hydration\s*=/.test(node.textContent))
      const match = script?.textContent && /^\s*window\.__sc_hydration\s*=\s*(\[[\s\S]*\])\s*;?\s*$/.exec(script.textContent)
      if (!match?.[1] || match[1].length > 1_000_000) throw new Error('Missing SoundCloud account state')
      const records: unknown = JSON.parse(match[1])
      if (!Array.isArray(records)) throw new Error('Invalid SoundCloud account state')
      const values: readonly unknown[] = records
      const record = values.find(value => value && typeof value === 'object' && 'hydratable' in value && value.hydratable === 'meUser')
      const user = record && typeof record === 'object' && 'data' in record ? record.data : undefined
      if (!user) return null
      const urn = typeof user === 'object' && 'urn' in user ? user.urn : undefined
      if (typeof urn !== 'string' || !/^soundcloud:users:[1-9]\d{0,18}$/.test(urn)) throw new Error('Invalid SoundCloud account')
      return urn
    }, ORIGIN)
  },
}

async function trackGrid(origin: string, kind: 'related' | 'feed' | 'tag' | 'search', selector: string): Promise<SoundCloudItem[] | null> {
  if (location.origin !== origin) throw new Error('Unexpected SoundCloud document')
  const rows = new Map<string, SoundCloudItem>()
  const { track, add } = {
    track(this: void, raw: string | null, name: string | null, time?: string | null): SoundCloudItem | undefined {
      const link = raw && URL.parse(raw, origin)
      if (!link || link.origin !== origin || link.username || link.password
        || !/^\/[a-zA-Z0-9_-]{1,80}\/[a-zA-Z0-9_-]{1,200}\/?$/.test(link.pathname)
        || /^\/(?:tags|search|discover|you|terms|pages|stories)\//.test(link.pathname) || !name?.trim()) return undefined
      const stamp = time ? Date.parse(time) : NaN
      const url = link.origin + link.pathname.replace(/\/$/, '')
      return {
        id: url, title: name.trim().slice(0, 512), url,
        ...(Number.isFinite(stamp) && { publishedAt: new Date(stamp).toISOString() }),
      }
    },
    add(this: void, entry: SoundCloudItem | undefined) {
      if (entry && !rows.has(entry.id) && rows.size < 20) rows.set(entry.id, entry)
    },
  }
  if (kind === 'tag' || kind === 'related') {
    const seed = kind === 'related' ? new URL(selector).pathname.replace(/\/$/, '') : undefined
    const path = seed ? seed + '/recommended' : '/tags/' + selector
    if (decodeURIComponent(location.pathname) !== path) throw new Error('SoundCloud returned a different selection')
    for (const node of document.querySelectorAll('noscript')) {
      const markup = node.firstElementChild ? node.innerHTML : node.textContent
      const page = new DOMParser().parseFromString(markup, 'text/html')
      const group = seed
        ? Array.from(page.querySelectorAll('body > article > section')).find(section =>
          section.querySelector(':scope > h2')?.textContent.trim() === 'Recommended tracks')
        : page.querySelector('h1')?.textContent.trim().toLowerCase() === ('New tracks tagged #' + selector).toLowerCase()
          ? page.querySelector('section.sounds') : null
      if (!group) continue
      if (seed) {
        const original = page.querySelector('body > article > header h1 a[itemprop="url"]')?.getAttribute('href')
        const address = original && URL.parse(original, origin)
        if (!address || address.origin !== origin || address.pathname !== seed) throw new Error('SoundCloud returned a different seed track')
      }
      for (const article of group.querySelectorAll('article')) {
        const link = article.querySelector('a[itemprop="url"]')
        const item = track(link?.getAttribute('href') ?? null, link?.textContent ?? null, article.querySelector('time')?.textContent)
        if (!item) throw new Error('Invalid SoundCloud track')
        add(item)
      }
      return [...rows.values()]
    }
    throw new Error('SoundCloud did not return the selected track list')
  }
  if (kind === 'feed' && location.pathname !== '/feed') return null
  if (kind === 'search' && (location.pathname.replace(/\/$/, '') !== '/search/sounds'
    || new URL(location.href).searchParams.get('q') !== selector)) throw new Error('SoundCloud returned a different search')
  const list = kind === 'feed' ? '.stream__list' : '.searchList .lazyLoadingList__list, .searchList__list'
  const cards = kind === 'feed' ? '.soundList__item a.soundTitle__title' : 'a.soundTitle__title'
  const end = Date.now() + 5000
  do {
    const root = document.querySelector(list)
    if (root) {
      const links = root.querySelectorAll(cards)
      for (const link of links) {
        add(track(link.getAttribute('href'), link.textContent, link.closest('li')?.querySelector('time')?.getAttribute('datetime')))
      }
      if (rows.size) return [...rows.values()]
      if (kind === 'feed' && (root.querySelector('.streamSounds__empty') || links.length > 0 && Array.from(links)
        .every(link => /^\/[a-zA-Z0-9_-]+\/sets\/[a-zA-Z0-9_-]+$/.test(URL.parse(link.getAttribute('href') ?? '', origin)?.pathname ?? '')))) return []
      if (kind === 'search' && root.parentElement?.querySelector('.emptyMessage')) return []
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  } while (Date.now() < end)
  throw new Error('SoundCloud track list is unavailable')
}

function read(kind: 'related' | 'feed' | 'tag' | 'search'): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new Error('SoundCloud requires its browser document')
    const input = typeof args.input === 'string' ? args.input.trim() : ''
    if (kind === 'tag' && !TAG.test(input) || kind === 'search' && (!input || input.length > 120)) throw new Error('Invalid SoundCloud selector')
    if (kind === 'related' && !new RegExp('^' + TRACK + '$').test(input)) throw new Error('Invalid SoundCloud seed track')
    const target = kind === 'feed' ? FEED : kind === 'tag' ? ORIGIN + '/tags/' + encodeURIComponent(input)
      : kind === 'related' ? input.replace(/\/$/, '') + '/recommended' : ORIGIN + '/search/sounds?q=' + encodeURIComponent(input)
    await page.goto(target)
    const result = await page.evaluate(trackGrid, ORIGIN, kind, input)
    if (result === null) throw new FeedAuthRequiredError()
    return result
  }
}

const detail: LocalFeedReader = async ({ page, args }) => {
  if (!page || typeof args.input !== 'string' || !new RegExp('^' + TRACK + '$').test(args.input)) throw new Error('Invalid SoundCloud track')
  await page.goto(args.input)
  const item = await page.evaluate((origin, expected) => {
    const actual = new URL(location.href)
    if (actual.origin !== origin || actual.pathname.replace(/\/$/, '') !== new URL(expected).pathname.replace(/\/$/, '')) {
      throw new Error('SoundCloud returned a different track')
    }
    const track = document.querySelector('meta[property="og:type"]')?.getAttribute('content')
    const title = document.querySelector('meta[property="og:title"]')?.getAttribute('content')
    const summary = document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.trim()
    if (!title || track !== 'music.song') throw new Error('SoundCloud track metadata is unavailable')
    const url = actual.origin + actual.pathname.replace(/\/$/, '')
    return { id: url, title, url, ...(summary && { summary: summary.slice(0, 1024) }) }
  }, ORIGIN, args.input)
  return [item]
}

const browser = { driver: 'local', browser: true, args: {}, fields: { publishedAt: 'publishedAt', summary: 'summary' } } as const
const anonymous = { ...browser, authentication: 'anonymous' } as const

/** SoundCloud's seed-track recommendations, Following page, tag tracks, search and metadata. */
export const soundCloudNativeFeed = defineFeedSource('SoundCloud', ORIGIN, {
  F1: {
    ...anonymous, parameters: [{ name: 'input', required: true }],
    input: { kind: 'url', argument: 'input', pattern: TRACK }, read: read('related'),
  },
  F2: { ...browser, authentication: 'required', authPage: actor, origin: HOME, read: read('feed') },
  F3: {
    ...anonymous, parameters: [{ name: 'input', required: true }],
    input: { kind: 'query', argument: 'input', pattern: TAG_INPUT }, read: read('tag'),
  },
}, {
  loginUrl: FEED,
  search: {
    flow: 'F2',
    command: {
      ...anonymous, parameters: [{ name: 'input', required: true }],
      input: { kind: 'query', argument: 'input', pattern: QUERY }, read: read('search'),
    },
  },
  detail: {
    input: 'url',
    command: {
      ...anonymous, parameters: [{ name: 'input', required: true }],
      input: { kind: 'url', argument: 'input', pattern: TRACK }, read: detail,
    },
  },
})
