/** Public podcast catalog and selected-show episodes through the official Pocket Casts MCP endpoint. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import { PUBLIC_MCP_ACCEPT, publicMcpRequest, publicMcpStructured } from '../../routes/public-mcp.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ENDPOINT = 'https://mcp.pocketcasts.com/'
const ORIGIN = 'https://pocketcasts.com'
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const SEARCH_LIMIT = 10
const EPISODE_LIMIT = 20

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function pocketCastsUrl(value: unknown): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : null
  return url?.origin === ORIGIN && !url.username && !url.password && !url.search && !url.hash ? url : undefined
}

function podcastId(url: URL): string | undefined {
  const id = /^\/podcast\/[^/]+\/([^/]+)\/?$/.exec(url.pathname)?.[1]
  return id && UUID.test(id) ? id : undefined
}

function podcast(value: unknown): ParsedFeedItem {
  const row = record(value)
  const { uuid, title } = row
  const link = record(row.pocketcasts_url).web
  const url = pocketCastsUrl(link)
  if (typeof uuid !== 'string' || typeof title !== 'string' || !title.trim()
    || !url || podcastId(url) !== uuid) throw new Error('Invalid Pocket Casts podcast')
  return { id: uuid, title, url: url.href }
}

function episodes(body: string, selected: string): readonly ParsedFeedItem[] {
  const data = publicMcpStructured(body)
  if (podcast(data.podcast).id !== selected || data.offset !== 0
    || !Array.isArray(data.episodes) || data.episodes.length > EPISODE_LIMIT) throw new Error('Invalid Pocket Casts episode page')
  return data.episodes.map((entry: unknown) => {
    const row = record(entry)
    const { uuid, title, published } = row
    const link = pocketCastsUrl(record(record(row.pocketcasts_url).episode).share)
    if (typeof uuid !== 'string' || !UUID.test(uuid) || typeof title !== 'string' || !title.trim()
      || !link || link.pathname !== `/podcasts/${selected}/${uuid}`) throw new Error('Invalid Pocket Casts episode')
    const publishedAt = typeof published === 'string' && Number.isFinite(Date.parse(published)) ? published : undefined
    return { id: uuid, title, url: link.href, ...(publishedAt && { publishedAt }) }
  })
}

/** Recent episodes for one public podcast selected by its canonical Pocket Casts URL. */
export const pocketCastsEpisodes: FeedInputAdapter = {
  input: 'url', flows: ['F5'], format: 'json', fixedOrigin: new URL(ENDPOINT).origin,
  resolve(input, flow) {
    const url = pocketCastsUrl(input)
    const id = url && podcastId(url)
    return flow === 'F5' && id ? new URL(`?podcast=${id}`, ENDPOINT) : undefined
  },
  async readFixed(url, fetcher) {
    const id = url.searchParams.get('podcast')
    if (!id || !UUID.test(id)) throw new Error('Invalid Pocket Casts podcast selection')
    const response = await fetcher(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: PUBLIC_MCP_ACCEPT },
      body: publicMcpRequest('get_podcast_episodes', { uuid: id, limit: EPISODE_LIMIT, offset: 0 }),
    })
    return episodes(await response.text(), id)
  },
}

/** Search public podcasts by title, creator, or keyword. */
export const pocketCastsSearch: NativeFeedSearchRoute = {
  sourceName: 'Pocket Casts', flow: 'F4', accept: PUBLIC_MCP_ACCEPT,
  resolve: () => new URL(ENDPOINT),
  postJson: query => publicMcpRequest('search_podcasts', { query, limit: SEARCH_LIMIT }),
  parse(body) {
    const rows = publicMcpStructured(body).podcasts
    if (!Array.isArray(rows) || rows.length > SEARCH_LIMIT) throw new Error('Invalid Pocket Casts search')
    return rows.map(podcast)
  },
}

/** Read the provider’s published description of one retained public podcast. */
export const pocketCastsDetail: NativeFeedDetailRoute = {
  sourceName: 'Pocket Casts', accept: PUBLIC_MCP_ACCEPT,
  resolve(item, flow) {
    return (flow === 'F1' || flow === 'F4') && UUID.test(item.id) ? new URL(ENDPOINT) : undefined
  },
  postJson: item => publicMcpRequest('get_podcast', { uuid: item.id }),
  parse(body, item) {
    const row = record(publicMcpStructured(body).podcast)
    if (row.uuid !== item.id || row.is_private !== false || typeof row.description !== 'string' || !row.description.trim()) {
      return undefined
    }
    return { text: row.description, format: 'text' }
  },
}
