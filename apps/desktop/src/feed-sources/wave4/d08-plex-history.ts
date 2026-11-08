/** The signed-in Plex owner's Discover Watch History. */
import { FeedAuthRequiredError } from '../../feed-descriptor.ts'

const ACCOUNT = 'https://plex.tv'
const COMMUNITY = 'https://community.plex.tv'
const WATCH = 'https://watch.plex.tv'
const MEDIA_PATH = /^\/(?:movie\/[a-z0-9-]+|show\/[a-z0-9-]+(?:\/season\/[1-9]\d{0,2}\/episode\/[1-9]\d{0,3})?)$/
const WATCH_HISTORY = `query GetWatchHistoryHub($uuid: ID!, $first: PaginationInt!) {
  user(id: $uuid) {
    watchHistory(first: $first) {
      nodes { id date metadataItem { title publicPagesURL } }
    }
  }
}`

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

async function plexJson(response: Response, unavailable: string): Promise<Record<string, unknown>> {
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(unavailable)
  const payload = record(await response.json())
  if (!payload) throw new Error(unavailable)
  return payload
}

/** Read the exact Plex account's native Watch History events using its retained token.
 * @param fetcher - Guarded fetch for the Plex account and community origins.
 * @param headers - Existing Plex token and client identifier headers.
 * @param limit - Maximum events in the native Watch History snapshot.
 * @returns Distinct provider events in the order shown by Plex.
 */
export async function readPlexWatchHistory(fetcher: typeof fetch, headers: Record<string, string>, limit: number) {
  const actor = await plexJson(await fetcher(`${ACCOUNT}/api/v2/user`, { headers }), 'Plex account identity unavailable')
  const uuid = actor.uuid
  if (typeof uuid !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(uuid) || actor.anonymous === true || actor.guest === true) {
    throw new FeedAuthRequiredError()
  }
  const payload = await plexJson(await fetcher(`${COMMUNITY}/api`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ query: WATCH_HISTORY, operationName: 'GetWatchHistoryHub', variables: { uuid, first: limit } }),
  }), 'Plex Watch History unavailable')
  const history = record(record(record(payload.data)?.user)?.watchHistory)
  if (payload.errors || !Array.isArray(history?.nodes)) throw new Error('Plex Watch History unavailable')
  const seen = new Set<string>()
  return history.nodes.slice(0, limit).flatMap((value) => {
    const row = record(value)
    const media = record(row?.metadataItem)
    const id = typeof row?.id === 'string' && /^[A-Za-z0-9_:\/+=.-]{1,160}$/.test(row.id) ? row.id : undefined
    const title = typeof media?.title === 'string' ? media.title.trim().slice(0, 512) : ''
    const date = typeof row?.date === 'string' ? Date.parse(row.date) : NaN
    if (!id || !title || !Number.isFinite(date) || seen.has(id)) return []
    seen.add(id)
    const url = typeof media?.publicPagesURL === 'string' ? URL.parse(media.publicPagesURL) : null
    return [{
      id: `plex-history:${id}`, title, publishedAt: new Date(date).toISOString(),
      ...(url?.origin === WATCH && !url.username && !url.password && MEDIA_PATH.test(url.pathname) && { url: `${WATCH}${url.pathname}` }),
    }]
  })
}
