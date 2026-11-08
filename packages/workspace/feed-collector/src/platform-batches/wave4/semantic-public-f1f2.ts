/** Published recommendation sections and updates from selected public audio sources. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const BRUNCH = 'https://brunch.co.kr'
const BAHAMUT = 'https://home.gamer.com.tw'
const MIXCLOUD = 'https://www.mixcloud.com'
const MIXCLOUD_API = 'https://api.mixcloud.com'
const ITUNES = 'https://itunes.apple.com'
const APPLE_PODCASTS = 'https://podcasts.apple.com'
const MIX_CREATOR = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const MIX_PATH = /^\/([a-z0-9][a-z0-9_-]{0,63})\/[a-z0-9][a-z0-9_-]{0,255}\/$/i
const NUMERIC_ID = /^[1-9]\d{0,15}$/
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function localUrl(value: unknown, origin: string): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value, origin) : null
  return url?.origin === origin && !url.username && !url.password && !url.hash ? url : undefined
}

function distinct(items: readonly ParsedFeedItem[]): readonly ParsedFeedItem[] {
  return [...new Map(items.map(item => [item.id, item])).values()]
}

function brunch(doc: Document): readonly ParsedFeedItem[] {
  const section = doc.querySelector('section[data-section="recommend"]')
  const cards = section?.querySelectorAll('a.recommended-card[data-tiara-layer="recommend"]')
  if (section?.querySelector('h2')?.textContent.trim() !== 'RECOMMENDED ARTICLES' || !cards?.length) {
    throw new Error('Missing Brunchstory Recommended Articles')
  }
  return distinct([...cards].map((card, index) => {
    const url = localUrl(card.getAttribute('href'), BRUNCH)
    const title = text(card.querySelector('.recommended-card-title')?.textContent)
    if (!url || url.search || !/^\/@{1,2}[a-z0-9_-]{2,32}\/[1-9]\d{0,12}$/i.test(url.pathname)
      || !title || card.getAttribute('data-tiara-ordnum') !== String(index)) throw new Error('Invalid Brunchstory recommendation')
    const summary = text(card.querySelector('.recommended-card-desc')?.textContent)
    return { id: url.pathname, url: url.href, title, ...(summary && { summary }) }
  }))
}

function bahamut(doc: Document): readonly ParsedFeedItem[] {
  const tab = doc.querySelector('a.BH-master_tag1now')
  const cards = doc.querySelectorAll('.detailed-mode-box .platform-info-box.hall')
  if (tab?.textContent.trim() !== '精選閣樓' || !cards.length) throw new Error('Missing Bahamut Featured Creations')
  return distinct([...cards].map((card) => {
    const anchor = card.querySelector('h1 a')
    const url = localUrl(anchor?.getAttribute('href'), BAHAMUT)
    const id = url?.searchParams.get('sn')
    const title = text(anchor?.textContent)
    if (!url || url.pathname !== '/artwork.php' || !id || !NUMERIC_ID.test(id) || !title
      || !card.querySelector('a.btn-icon[title="精選閣樓"]')) throw new Error('Invalid Bahamut featured creation')
    const summary = text(card.querySelector('.caption-text.height-limit')?.textContent)
    return { id, url: `${BAHAMUT}/artwork.php?sn=${id}`, title, ...(summary && { summary }) }
  }))
}

function mixUrl(value: unknown): URL | undefined {
  const url = localUrl(value, MIXCLOUD)
  return url && !url.search && MIX_PATH.test(url.pathname) ? url : undefined
}

function mixcloudFeatured(doc: Document): readonly ParsedFeedItem[] {
  const shelves = [...doc.querySelectorAll('[data-sentry-component="Shelf"]')]
    .filter(section => section.querySelector('h2')?.textContent.trim() === 'Featured')
  const cards = shelves[0]?.querySelectorAll('[data-sentry-component="AudioCardSquare"]')
  if (shelves.length !== 1 || !cards?.length) throw new Error('Missing Mixcloud Featured shelf')
  return distinct([...cards].map((card) => {
    for (const anchor of card.querySelectorAll('a[href]')) {
      const url = mixUrl(anchor.getAttribute('href'))
      const title = text(anchor.textContent)
      if (url && title) return { id: url.pathname, url: url.href, title }
    }
    throw new Error('Invalid Mixcloud Featured mix')
  }))
}

function recommendations(sourceName: string, url: string, project: (document: Document) => readonly ParsedFeedItem[],
  userAgent: string): FeedRoute {
  return {
    sourceName, flow: 'F1', url,
    read: {
      origins: [new URL(url).origin], maxRequests: 1,
      async collect(fetcher) {
        const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': userAgent } })
        if (!response.ok) throw new Error(`${sourceName} returned HTTP ${response.status}`)
        const { JSDOM } = await import('jsdom')
        const { window } = new JSDOM(await response.text(), { url })
        try { return project(window.document) } finally { window.close() }
      },
    },
  }
}

/** Anonymous recommendations in the publisher's own rendered order. */
export const semanticPublicF1Routes: readonly FeedRoute[] = [
  recommendations('Kakao Brunchstory', `${BRUNCH}/`, brunch, DEFAULT_USER_AGENT),
  recommendations('Bahamut巴哈姆特', `${BAHAMUT}/index.php?k1=0&k2=0&vt=5`, bahamut, BROWSER),
  recommendations('Mixcloud', `${MIXCLOUD}/genres/`, mixcloudFeatured, BROWSER),
]

function cloudcast(value: unknown, creator: string): ParsedFeedItem {
  const row = record(value)
  const url = mixUrl(row?.url)
  const username = text(record(row?.user)?.username)
  const owner = url && MIX_PATH.exec(url.pathname)?.[1]
  const title = text(row?.name)
  if (!url || row?.key !== url.pathname || username?.toLowerCase() !== creator.toLowerCase()
    || owner?.toLowerCase() !== creator.toLowerCase() || !title) throw new Error('Invalid Mixcloud creator mix')
  const summary = text(row.description)
  const publishedAt = text(row.created_time)
  return { id: url.pathname, url: url.href, title, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
}

const mixcloudCreator: FeedInputAdapter = {
  input: 'account', flows: ['F2'], format: 'json', fixedOrigin: MIXCLOUD_API,
  resolve(input, flow) {
    return flow === 'F2' && MIX_CREATOR.test(input) ? new URL(`/${input}/cloudcasts/?limit=20`, MIXCLOUD_API) : undefined
  },
  async readFixed(url, fetcher) {
    const creator = /^\/([^/]+)\/cloudcasts\/$/.exec(url.pathname)?.[1]
    if (!creator || !MIX_CREATOR.test(creator)) throw new Error('Invalid Mixcloud creator')
    const response = await fetcher(url, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`Mixcloud returned HTTP ${response.status}`)
    const rows = record(JSON.parse(await response.text()))?.data
    if (!Array.isArray(rows)) throw new Error('Invalid Mixcloud creator feed')
    return distinct(rows.map(row => cloudcast(row, creator)))
  },
}

const appleEpisodes: FeedInputAdapter = {
  input: 'channel', flows: ['F2'], format: 'json', fixedOrigin: ITUNES,
  resolve(input, flow) {
    return flow === 'F2' && NUMERIC_ID.test(input) ? new URL(`/lookup?id=${input}&entity=podcastEpisode&limit=20`, ITUNES) : undefined
  },
  async readFixed(url, fetcher) {
    const show = url.searchParams.get('id')
    const response = await fetcher(url, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`Apple Podcasts returned HTTP ${response.status}`)
    const rows = record(JSON.parse(await response.text()))?.results
    const showRow = Array.isArray(rows) ? record(rows[0]) : undefined
    if (!Array.isArray(rows) || showRow?.kind !== 'podcast' || String(showRow.trackId) !== show) {
      throw new Error('Apple Podcasts returned a different show')
    }
    return distinct(rows.slice(1).map((value) => {
      const row = record(value)
      const id = String(row?.trackId)
      const link = localUrl(row?.trackViewUrl, APPLE_PODCASTS)
      const title = text(row?.trackName)
      if (!link || link.searchParams.get('i') !== id || link.pathname.split('/').at(-1) !== `id${show}`
        || !NUMERIC_ID.test(id) || row?.kind !== 'podcast-episode' || String(row.collectionId) !== show || !title) {
        throw new Error('Invalid Apple Podcasts episode identity')
      }
      const summary = text(row.description) ?? text(row.shortDescription)
      const publishedAt = text(row.releaseDate)
      return { id, url: link.href, title, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
    }))
  },
}

/** Subscribe to a chosen creator's mixes or a chosen podcast's episodes. */
export const semanticPublicF2Inputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['Mixcloud', mixcloudCreator],
  ['Apple Podcasts', appleEpisodes],
]

/** Load a retained mix's public provider description using its exact creator and slug. */
export const semanticPublicDetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: 'Mixcloud', coverage: 'summary', accept: 'application/json',
  resolve(item, flow) {
    const url = mixUrl(item.url)
    return (flow === 'F1' || flow === 'F2') && url && url.pathname === item.id ? new URL(url.pathname, MIXCLOUD_API) : undefined
  },
  parse(body, item) {
    const creator = MIX_PATH.exec(item.id)?.[1]
    if (!creator) return undefined
    const mix = cloudcast(JSON.parse(body), creator)
    return mix.id === item.id && mix.summary ? { text: mix.summary, format: 'text' } : undefined
  },
}]
