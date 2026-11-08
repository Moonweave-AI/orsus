/** Public game, music, art, and protocol feeds for wave 1 group a16. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const IDENTIFIER = DEFAULT_USER_AGENT

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const plain = value.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return plain || undefined
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  const url = URL.parse(value)
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined
  return url.href
}

function pageSlug(offer: Record<string, unknown>): string | undefined {
  const pages: unknown[] = []
  if (Array.isArray(offer.catalogNs)) {
    for (const page of offer.catalogNs) pages.push(page)
  }
  const catalog = record(offer.catalogNs)
  if (catalog && Array.isArray(catalog.mappings)) {
    for (const page of catalog.mappings) pages.push(page)
  }
  for (const page of pages) {
    const mapping = record(page)
    if (mapping && typeof mapping.pageSlug === 'string' && /^[a-z0-9-]{1,80}$/.test(mapping.pageSlug)) return mapping.pageSlug
  }
  if (typeof offer.productSlug !== 'string') return undefined
  const slug = offer.productSlug.split('/')[0]
  return slug && /^[a-z0-9-]{1,80}$/.test(slug) ? slug : undefined
}

function epicProduct(value: unknown): ParsedFeedItem[] {
  const offer = record(value)
  if (!offer || typeof offer.id !== 'string' || !/^[a-f0-9]{32}$/.test(offer.id) || typeof offer.title !== 'string' || !offer.title.trim()) return []
  const title = offer.title.trim()
  const slug = pageSlug(offer)
  const summary = text(offer.description)
  const publishedAt = typeof offer.effectiveDate === 'string' && offer.effectiveDate ? offer.effectiveDate : undefined
  return [{
    id: offer.id,
    title,
    ...(slug && { url: `https://store.epicgames.com/en-US/p/${slug}` }),
    ...(publishedAt && { publishedAt }),
    ...(summary && summary !== title && { summary }),
  }]
}

function parseEpicFreeGames(body: string): readonly ParsedFeedItem[] {
  const store = record(record(record(record(JSON.parse(body))?.data)?.Catalog)?.searchStore)
  if (!store || !Array.isArray(store.elements)) throw new Error('Invalid Epic Games Store catalog')
  return store.elements.flatMap(epicProduct)
}

function parseEpicPopular(body: string): readonly ParsedFeedItem[] {
  const page = record(record(record(record(JSON.parse(body))?.data)?.Storefront)?.storefrontModulesPaginated)
  if (!page || !Array.isArray(page.modules)) throw new Error('Invalid Epic Games Store layout')
  const popular = page.modules.map(record).find(module => module?.id === 'most-popular')
  if (!popular || !Array.isArray(popular.offers)) throw new Error('Invalid Epic Games Store layout')
  return popular.offers.flatMap((value) => {
    const entry = record(value)
    return entry ? epicProduct(entry.offer) : []
  })
}

const MODRINTH_API = 'https://api.modrinth.com/v2/'
const MODRINTH_ID = /^[A-Za-z0-9]{8}$/
const MODRINTH_TYPES = new Set(['mod', 'modpack', 'resourcepack', 'shader', 'plugin'])

function parseModrinthSearch(body: string): readonly ParsedFeedItem[] {
  const root = record(JSON.parse(body))
  if (!root || !Array.isArray(root.hits)) throw new Error('Invalid Modrinth search')
  return root.hits.flatMap((value): ParsedFeedItem[] => {
    const hit = record(value)
    if (!hit || typeof hit.project_id !== 'string' || !MODRINTH_ID.test(hit.project_id)) return []
    if (typeof hit.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(hit.slug)) return []
    if (typeof hit.project_type !== 'string' || !MODRINTH_TYPES.has(hit.project_type)) return []
    if (typeof hit.title !== 'string' || !hit.title.trim()) return []
    const title = hit.title.trim()
    const summary = text(hit.description)
    const publishedAt = typeof hit.date_modified === 'string' && hit.date_modified ? hit.date_modified : undefined
    return [{
      id: hit.project_id,
      title,
      url: `https://modrinth.com/${hit.project_type}/${hit.slug}`,
      ...(publishedAt && { publishedAt }),
      ...(summary && summary !== title && { summary }),
    }]
  })
}

/** Query projects by keyword through Modrinth's relevance-ranked catalog. */
export const modrinthNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'Modrinth', flow: 'F4', userAgent: IDENTIFIER, accept: 'application/json',
  resolve(query) {
    const url = new URL('search', MODRINTH_API)
    url.search = new URLSearchParams({ query, limit: '20', index: 'relevance' }).toString()
    return url
  },
  parse: parseModrinthSearch,
}

function modrinthProjectPage(value: string | undefined): string | undefined {
  const url = value ? URL.parse(value) : undefined
  if (url?.origin !== 'https://modrinth.com' || url.username || url.password || url.search || url.hash) return undefined
  const [, type, slug, extra] = url.pathname.split('/')
  if (type && MODRINTH_TYPES.has(type) && slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && extra === undefined) return url.href
}

/** Read the exact public project's published Markdown description. */
export const modrinthNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'Modrinth', userAgent: IDENTIFIER, accept: 'application/json',
  resolve(item) {
    if (MODRINTH_ID.test(item.id) && modrinthProjectPage(item.url)) return new URL('project/' + item.id, MODRINTH_API)
  },
  parse(body, item) {
    const project = record(JSON.parse(body))
    if (project?.id !== item.id || typeof project.project_type !== 'string' || typeof project.slug !== 'string'
      || (project.status !== 'approved' && project.status !== 'archived')
      || modrinthProjectPage(`https://modrinth.com/${project.project_type}/${project.slug}`) !== item.url
      || typeof project.body !== 'string' || !project.body.trim()) return undefined
    return { text: project.body, format: 'text' }
  },
}

function parseModrinthVersions(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid Modrinth versions')
  return payload.flatMap((value): ParsedFeedItem[] => {
    const version = record(value)
    if (!version || typeof version.id !== 'string' || !/^[A-Za-z0-9]{8}$/.test(version.id)) return []
    if (typeof version.project_id !== 'string' || !/^[A-Za-z0-9]{8}$/.test(version.project_id)) return []
    const named = typeof version.name === 'string' ? version.name.trim() : ''
    const numbered = typeof version.version_number === 'string' ? version.version_number.trim() : ''
    const title = named || numbered
    if (!title) return []
    const publishedAt = typeof version.date_published === 'string' && version.date_published ? version.date_published : undefined
    return [{
      id: version.id,
      title,
      url: `https://modrinth.com/project/${version.project_id}/version/${version.id}`,
      ...(publishedAt && { publishedAt }),
    }]
  })
}

function parseMastodonTrends(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid Mastodon trends')
  return payload.flatMap((value): ParsedFeedItem[] => {
    const status = record(value)
    if (!status || typeof status.id !== 'string' || !/^[0-9]{1,24}$/.test(status.id)) return []
    const account = record(status.account)
    const spoiler = text(status.spoiler_text)
    const content = status.sensitive === true ? undefined : text(status.content)
    const name = account && typeof account.display_name === 'string' && account.display_name.trim()
      ? account.display_name.trim()
      : account && typeof account.acct === 'string' && account.acct.trim() ? account.acct.trim() : undefined
    const title = spoiler || content || name
    if (!title) return []
    const url = httpsUrl(status.url) ?? httpsUrl(status.uri)
    const publishedAt = typeof status.created_at === 'string' && status.created_at ? status.created_at : undefined
    const summary = content && content !== title ? content : undefined
    return [{ id: status.id, title, ...(url && { url }), ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function parseSpotifyCharts(body: string): readonly ParsedFeedItem[] {
  const root = record(JSON.parse(body))
  if (!root || !Array.isArray(root.chartEntryViewResponses)) throw new Error('Invalid Spotify charts')
  const chart = root.chartEntryViewResponses.map(record).find((view) => {
    const meta = record(record(view?.displayChart)?.chartMetadata)
    return meta?.alias === 'REGIONAL_GLOBAL_WEEKLY' && meta.entityType === 'TRACK'
  })
  if (!chart || !Array.isArray(chart.entries)) throw new Error('Invalid Spotify charts')
  return chart.entries.flatMap((value): ParsedFeedItem[] => {
    const meta = record(record(value)?.trackMetadata)
    const id = meta && typeof meta.trackUri === 'string' ? /^spotify:track:([A-Za-z0-9]{10,30})$/.exec(meta.trackUri)?.[1] : undefined
    const title = meta && typeof meta.trackName === 'string' ? meta.trackName.trim() : ''
    if (!id || !title) return []
    const artists = Array.isArray(meta?.artists) ? meta.artists.flatMap((artist) => {
      const name = text(record(artist)?.name)
      return name ? [name] : []
    }).join(', ') : ''
    return [{ id, title, url: `https://open.spotify.com/track/${id}`, ...(artists && { summary: artists }) }]
  })
}

function nexusNodes(body: string, field: 'mods' | 'news'): unknown[] {
  const page = record(record(record(JSON.parse(body))?.data)?.[field])
  if (!page || !Array.isArray(page.nodes)) throw new Error(`Invalid Nexus Mods ${field}`)
  return page.nodes
}

function parseNexusMods(body: string): readonly ParsedFeedItem[] {
  return nexusNodes(body, 'mods').flatMap((value): ParsedFeedItem[] => {
    const mod = record(value)
    const game = record(mod?.game)
    const domain = game && typeof game.domainName === 'string' && /^[a-z0-9]+$/.test(game.domainName) ? game.domainName : undefined
    const modId = mod && typeof mod.modId === 'number' && Number.isInteger(mod.modId) && mod.modId > 0 ? mod.modId : undefined
    if (!mod || mod.adultContent === true || mod.status !== 'published' || !domain || !modId) return []
    const title = text(mod.name)
    if (!title) return []
    const id = typeof mod.uid === 'string' && mod.uid ? mod.uid : `${domain}:${modId}`
    const summary = text(mod.summary)
    const publishedAt = typeof mod.updatedAt === 'string' && mod.updatedAt ? mod.updatedAt : undefined
    return [{
      id,
      title,
      url: `https://www.nexusmods.com/${domain}/mods/${modId}`,
      ...(publishedAt && { publishedAt }),
      ...(summary && summary !== title && { summary }),
    }]
  })
}

function parseNexusNews(body: string): readonly ParsedFeedItem[] {
  return nexusNodes(body, 'news').flatMap((value): ParsedFeedItem[] => {
    const article = record(value)
    if (!article || typeof article.id !== 'string' || !/^[0-9]+$/.test(article.id)) return []
    const title = text(article.title)
    if (!title) return []
    const summary = text(article.summary)
    const publishedAt = typeof article.date === 'string' && article.date ? article.date : undefined
    const url = httpsUrl(article.sourceUrl)
    return [{ id: article.id, title, ...(url && { url }), ...(publishedAt && { publishedAt }), ...(summary
      && summary !== title && { summary }) }]
  })
}

function nexusModsQuery(sort: 'downloads' | 'updatedAt'): string {
  return `{ mods(count: 20, filter: { adultContent: [{ op: EQUALS, value: false }], status: [{ op: EQUALS, value: "published" }] }, sort: [{ ${sort}: { direction: DESC } }]) { nodes { uid modId name summary updatedAt adultContent status game { domainName } } } }`
}

const NEXUS = 'https://api.nexusmods.com/v2/graphql'

function selected(pattern: RegExp, input: string, flow: FeedFlow, accepted: readonly FeedFlow[]): boolean {
  return accepted.some(candidate => candidate === flow) && pattern.test(input)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Behance', flow: 'F1', userAgent: IDENTIFIER, url: 'https://www.behance.net/feeds/projects' },
  { sourceName: 'DeviantArt', flow: 'F4', userAgent: IDENTIFIER, url: 'https://backend.deviantart.com/rss.xml?type=deviation&q=boost%3Apopular' },
  { sourceName: 'Epic Games Store', flow: 'F1', userAgent: IDENTIFIER, url: 'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=US&allowCountries=US', parse: parseEpicFreeGames },
  { sourceName: 'Epic Games Store', flow: 'F4', userAgent: IDENTIFIER, url: 'https://store-site-backend-static.ak.epicgames.com/storefrontLayout?locale=en-US&country=US', parse: parseEpicPopular },
  { sourceName: 'Modrinth', flow: 'F3', userAgent: IDENTIFIER, url: 'https://api.modrinth.com/v2/search?limit=20&index=downloads&facets=%5B%5B%22project_type%3Amodpack%22%5D%5D', parse: parseModrinthSearch },
  { sourceName: 'Modrinth', flow: 'F4', userAgent: IDENTIFIER, url: 'https://api.modrinth.com/v2/search?limit=20&index=downloads', parse: parseModrinthSearch },
  { sourceName: 'Modrinth', flow: 'F5', userAgent: IDENTIFIER, url: 'https://api.modrinth.com/v2/search?limit=20&index=updated', parse: parseModrinthSearch },
  { sourceName: 'MyAnimeList', flow: 'F3', userAgent: IDENTIFIER, url: 'https://myanimelist.net/rss.php?type=forum' },
  { sourceName: 'MyAnimeList', flow: 'F5', userAgent: IDENTIFIER, url: 'https://myanimelist.net/rss/news.xml' },
  { sourceName: 'Nexus Mods', flow: 'F3', userAgent: IDENTIFIER, url: NEXUS, postJson: JSON.stringify({ query: '{ news(count: 20) { nodes { id title date summary sourceUrl } } }' }), parse: parseNexusNews },
  { sourceName: 'Nexus Mods', flow: 'F4', userAgent: IDENTIFIER, url: NEXUS, postJson: JSON.stringify({ query: nexusModsQuery('downloads') }), parse: parseNexusMods },
  { sourceName: 'Nexus Mods', flow: 'F5', userAgent: IDENTIFIER, url: NEXUS, postJson: JSON.stringify({ query: nexusModsQuery('updatedAt') }), parse: parseNexusMods },
  { sourceName: 'Spotify', flow: 'F4', userAgent: IDENTIFIER, url: 'https://charts-spotify-com-service.spotify.com/public/v0/charts', parse: parseSpotifyCharts },
  { sourceName: 'Spotify', flow: 'F5', userAgent: IDENTIFIER, url: 'https://newsroom.spotify.com/feed/' },
  { sourceName: 'ActivityPub实例', flow: 'F3', userAgent: IDENTIFIER, url: 'https://mastodon.social/tags/fediverse.rss' },
  { sourceName: 'ActivityPub实例', flow: 'F4', userAgent: IDENTIFIER, url: 'https://mastodon.social/api/v1/trends/statuses?limit=20', parse: parseMastodonTrends },
]

/** Resource-selected endpoints for this group. ActivityPub F5 stays on the existing actor adapter. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Behance', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://www.behance.net',
    resolve: (input, flow) => selected(/^[A-Za-z0-9_-]{1,50}$/, input, flow, ['F5'])
      ? new URL(`https://www.behance.net/feeds/user?username=${encodeURIComponent(input)}`) : undefined,
  }],
  ['DeviantArt', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://backend.deviantart.com',
    resolve(input, flow) {
      if (!selected(/^[A-Za-z0-9_-]{1,20}$/, input, flow, ['F5'])) return undefined
      const url = new URL('https://backend.deviantart.com/rss.xml')
      url.searchParams.set('type', 'deviation')
      url.searchParams.set('q', `by:${input}`)
      return url
    },
  }],
  ['Modrinth', {
    input: 'community', flows: ['F2'], format: 'json', fixedOrigin: 'https://api.modrinth.com',
    resolve: (input, flow) => selected(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, input, flow, ['F2'])
      ? new URL(`https://api.modrinth.com/v2/project/${encodeURIComponent(input)}/version`) : undefined,
    async readFixed(url, fetcher) {
      const response = await fetcher(url, { headers: { 'user-agent': IDENTIFIER, accept: 'application/json' } })
      if (!response.ok) throw new Error(`Modrinth returned HTTP ${response.status}`)
      return parseModrinthVersions(await response.text())
    },
  }],
  ['MyAnimeList', {
    input: 'account', flows: ['F2', 'F6'], format: 'xml', fixedOrigin: 'https://myanimelist.net',
    resolve(input, flow) {
      if (!selected(/^[A-Za-z0-9_-]{2,16}$/, input, flow, ['F2', 'F6'])) return undefined
      const url = new URL('https://myanimelist.net/rss.php')
      url.searchParams.set('type', flow === 'F2' ? 'rw' : 'rwe')
      url.searchParams.set('u', input)
      return url
    },
  }],
  ['SoundCloud', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://feeds.soundcloud.com',
    resolve: (input, flow) => selected(/^[1-9][0-9]{0,11}$/, input, flow, ['F5'])
      ? new URL(`https://feeds.soundcloud.com/users/soundcloud:users:${input}/sounds.rss`) : undefined,
  }],
])
