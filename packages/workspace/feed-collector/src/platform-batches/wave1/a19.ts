/** Public feeds for wave 1 group a19. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const PUBLISHER_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/
const EXTENSION_NAME = /^[A-Za-z0-9-]{1,128}$/
const ARTIST_ID = /^[0-9]{1,18}$/
const MIXCLOUD_USER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const APPLE_CATALOG_ID = /^[A-Za-z0-9._-]{1,80}$/

const GALLERY_URL = 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?api-version=7.2-preview.1'
const GALLERY_MESSAGE = 'Invalid VS Code Marketplace feed'
const GALLERY_ACCEPT = 'application/json;api-version=7.2-preview.1'
const EXTENSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function jsonObject(body: string, message: string): Record<string, unknown> {
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
  const object = record(payload)
  if (!object) throw new Error(message)
  return object
}

function galleryItem(value: unknown): ParsedFeedItem | undefined {
  const extension = record(value)
  const publisher = record(extension?.publisher)?.publisherName
  const extensionId = extension?.extensionId
  const extensionName = extension?.extensionName
  const lastUpdated = extension?.lastUpdated
  if (typeof extensionId !== 'string' || !extensionId || typeof publisher !== 'string' || !PUBLISHER_ID.test(publisher)) return undefined
  if (typeof extensionName !== 'string' || !EXTENSION_NAME.test(extensionName) || typeof lastUpdated !== 'string' || !lastUpdated) return undefined
  const summary = text(extension.shortDescription)
  return {
    id: `${extensionId}:${lastUpdated}`,
    title: text(extension.displayName) ?? extensionName,
    url: `https://marketplace.visualstudio.com/items?itemName=${publisher}.${extensionName}`,
    publishedAt: lastUpdated,
    ...(summary && { summary }),
  }
}

function parseGallery(body: string): readonly ParsedFeedItem[] {
  const results = jsonObject(body, GALLERY_MESSAGE).results
  if (!Array.isArray(results)) throw new Error(GALLERY_MESSAGE)
  const items: ParsedFeedItem[] = []
  for (const result of results) {
    const extensions = record(result)?.extensions
    if (!Array.isArray(extensions)) throw new Error(GALLERY_MESSAGE)
    for (const value of extensions) {
      const item = galleryItem(value)
      if (item) items.push(item)
    }
  }
  return items
}

function extensionIdentity(item: Pick<ParsedFeedItem, 'id' | 'url'>): { publisher: string; extension: string } | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== 'https://marketplace.visualstudio.com' || url.pathname !== '/items'
    || url.username || url.password || url.hash || url.searchParams.size !== 1) return undefined
  const name = url.searchParams.get('itemName')
  const [publisher, extension, trailing] = name?.split('.') ?? []
  const separator = item.id.indexOf(':')
  const id = item.id.slice(0, separator)
  if (separator < 0 || !Number.isFinite(Date.parse(item.id.slice(separator + 1)))) return undefined
  return publisher && extension && trailing === undefined && PUBLISHER_ID.test(publisher) && publisher.length <= 63
    && EXTENSION_NAME.test(extension) && EXTENSION_ID.test(id) ? { publisher, extension } : undefined
}

/** Search the same anonymous VS Code extension catalog used by the editor. */
export const marketplaceSearch: NativeFeedSearchRoute = {
  sourceName: 'VS Code Marketplace', flow: 'F5', accept: GALLERY_ACCEPT,
  resolve: () => new URL(GALLERY_URL),
  postJson: query => JSON.stringify({ filters: [{
    criteria: [{ filterType: 8, value: 'Microsoft.VisualStudio.Code' }, { filterType: 10, value: query }],
    pageNumber: 1, pageSize: 20,
  }], flags: 0x20 }),
  parse: parseGallery,
}

/** Read the current extension README from the Marketplace publisher's asset endpoint. */
export const marketplaceDetail: NativeFeedDetailRoute = {
  sourceName: 'VS Code Marketplace', accept: 'text/markdown, text/plain',
  resolve(item) {
    const identity = extensionIdentity(item)
    if (!identity) return undefined
    const { publisher, extension } = identity
    return new URL(`/_apis/public/gallery/publisher/${publisher}/extension/${extension}/latest/assetbyname/Microsoft.VisualStudio.Services.Content.Details`,
      `https://${publisher}.gallery.vsassets.io`)
  },
  parse(body, item) {
    const readme = body.trim()
    return extensionIdentity(item) && readme && !/^<(?:!doctype\s+html|html\b)/i.test(readme) ? { text: readme, format: 'text' } : undefined
  },
}

function parseAppleChart(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Apple Music chart'
  const results = record(jsonObject(body, message).feed)?.results
  if (!Array.isArray(results)) throw new Error(message)
  return results.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const id = entry?.id
    const title = text(entry?.name)
    const url = entry?.url
    if (typeof id !== 'string' || !APPLE_CATALOG_ID.test(id) || !title || typeof url !== 'string' || !url.startsWith('https://music.apple.com/')) return []
    const publishedAt = text(entry?.releaseDate)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseAppleLookup(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Apple Music lookup'
  const results = jsonObject(body, message).results
  if (!Array.isArray(results)) throw new Error(message)
  return results.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    if (!entry || entry.wrapperType === 'artist') return []
    const songId = typeof entry.trackId === 'number' ? String(entry.trackId) : undefined
    const albumId = typeof entry.collectionId === 'number' ? String(entry.collectionId) : undefined
    const id = songId ?? albumId
    const title = text(entry.trackName) ?? text(entry.collectionName)
    const url = typeof entry.trackViewUrl === 'string' ? entry.trackViewUrl : typeof entry.collectionViewUrl === 'string' ? entry.collectionViewUrl : undefined
    if (!id || !ARTIST_ID.test(id) || !title || !url?.startsWith('https://music.apple.com/')) return []
    const publishedAt = text(entry.releaseDate)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseMixcloud(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Mixcloud feed'
  const data = jsonObject(body, message).data
  if (!Array.isArray(data)) throw new Error(message)
  return data.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const key = entry?.key
    const title = text(entry?.name)
    const url = entry?.url
    if (typeof key !== 'string' || !key.startsWith('/') || key.includes('..') || /[\s?#]/.test(key) || !title) return []
    if (typeof url !== 'string' || !url.startsWith('https://www.mixcloud.com/')) return []
    const publishedAt = text(entry?.created_time)
    return [{ id: key, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function appleLookup(input: string, flow: FeedFlow): URL | undefined {
  if (!ARTIST_ID.test(input) || (flow !== 'F2' && flow !== 'F5')) return undefined
  const url = new URL('https://itunes.apple.com/lookup')
  url.searchParams.set('id', input)
  url.searchParams.set('entity', flow === 'F2' ? 'album' : 'song')
  url.searchParams.set('limit', '25')
  return url
}

function mixcloudUser(input: string, flow: FeedFlow): URL | undefined {
  if (!MIXCLOUD_USER.test(input) || (flow !== 'F2' && flow !== 'F5')) return undefined
  const list = flow === 'F2' ? 'following' : 'cloudcasts'
  return new URL(`https://api.mixcloud.com/${input}/${list}/?limit=20`)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  {
    sourceName: 'VS Code Marketplace', flow: 'F4', parse: parseGallery,
    url: GALLERY_URL,
    postJson: JSON.stringify({ filters: [{ criteria: [{ filterType: 8, value: 'Microsoft.VisualStudio.Code' }], pageNumber: 1, pageSize: 10, sortBy: 4, sortOrder: 2 }], flags: 0 }),
  },
  { sourceName: 'Glassnode', flow: 'F4', url: 'https://research.glassnode.com/tag/market-pulse/rss/' },
  { sourceName: 'Glassnode', flow: 'F5', url: 'https://research.glassnode.com/rss/' },
  { sourceName: 'Airbnb', flow: 'F5', url: 'https://medium.com/feed/airbnb-engineering' },
  { sourceName: 'Tripadvisor', flow: 'F5', url: 'https://tripadvisor.mediaroom.com/press-releases?pagetemplate=rss' },
  { sourceName: 'Yelp', flow: 'F1', url: 'https://blog.yelp.com/category/community/feed/' },
  { sourceName: 'Yelp', flow: 'F3', url: 'https://engineeringblog.yelp.com/feed.xml' },
  { sourceName: 'Yelp', flow: 'F4', url: 'https://blog.yelp.com/category/news/feed/' },
  { sourceName: 'Yelp', flow: 'F5', url: 'https://blog.yelp.com/feed/' },
  { sourceName: 'Apple Music', flow: 'F1', url: 'https://rss.marketingtools.apple.com/api/v2/us/music/most-played/25/playlists.json', parse: parseAppleChart },
  { sourceName: 'Apple Music', flow: 'F4', url: 'https://rss.marketingtools.apple.com/api/v2/us/music/most-played/25/songs.json', parse: parseAppleChart },
  { sourceName: 'Mixcloud', flow: 'F1', url: 'https://api.mixcloud.com/discover/all/latest/?limit=20', parse: parseMixcloud },
  { sourceName: 'Mixcloud', flow: 'F4', url: 'https://api.mixcloud.com/discover/all/popular/?limit=20', parse: parseMixcloud },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map<string, FeedInputAdapter>([
  ['VS Code Marketplace', {
    input: 'account', flows: ['F2'], format: 'json', fixedOrigin: 'https://marketplace.visualstudio.com', maxRequests: 1,
    resolve(input, flow) {
      if (flow !== 'F2' || !PUBLISHER_ID.test(input)) return undefined
      const url = new URL(GALLERY_URL)
      url.searchParams.set('publisher', input)
      return url
    },
    async readFixed(url, fetcher) {
      const publisher = url.searchParams.get('publisher')
      if (!publisher || !PUBLISHER_ID.test(publisher)) throw new Error('Invalid Marketplace publisher')
      const endpoint = new URL(url.href)
      endpoint.searchParams.delete('publisher')
      const response = await fetcher(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json;api-version=7.2-preview.1' },
        body: JSON.stringify({ filters: [{ criteria: [{ filterType: 8, value: 'Microsoft.VisualStudio.Code' }, { filterType: 10, value: publisher }], pageNumber: 1, pageSize: 10, sortBy: 1, sortOrder: 2 }], flags: 0 }),
      })
      if (!response.ok) throw new Error(`VS Code Marketplace returned HTTP ${response.status}`)
      return parseGallery(await response.text()).filter(item => item.url?.includes(`itemName=${publisher}.`))
    },
  }],
  ['Apple Music', {
    input: 'account', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://itunes.apple.com',
    resolve: appleLookup,
    parse: parseAppleLookup,
  }],
  ['Mixcloud', {
    input: 'account', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://api.mixcloud.com',
    resolve: mixcloudUser,
    parse: parseMixcloud,
  }],
])
