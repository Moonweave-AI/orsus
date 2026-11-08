/** Desktop session feeds for wave 1 group a11. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const TWITCH_WEB_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'
const TWITCH_GQL = 'https://gql.twitch.tv/gql'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

async function twitch(fetch: typeof globalThis.fetch, query: string): Promise<unknown> {
  const response = await fetch(TWITCH_GQL, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Client-ID': TWITCH_WEB_CLIENT_ID, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  })
  if (!response.ok) throw new Error('Twitch feed request failed')
  return response.json()
}

function edges(payload: unknown, key: 'games' | 'streams'): unknown[] {
  const list = record(record(record(payload).data)[key]).edges
  if (!Array.isArray(list)) throw new Error(key === 'games' ? 'Invalid Twitch directory' : 'Invalid Twitch streams')
  return list
}

async function readGames({ fetch }: { fetch: typeof globalThis.fetch }): Promise<unknown> {
  const query = 'query { games(first: 20) { edges { node { id name slug } } } }'
  return edges(await twitch(fetch, query), 'games').flatMap((value) => {
    const node = record(record(value).node)
    const title = typeof node.name === 'string' ? node.name.trim() : ''
    if (typeof node.id !== 'string' || !/^[0-9]{1,12}$/.test(node.id) || !title) return []
    if (typeof node.slug !== 'string' || !/^[a-z0-9-]{1,100}$/.test(node.slug)) return []
    return [{ id: node.id, title, url: `https://www.twitch.tv/directory/category/${node.slug}` }]
  })
}

async function readStreams({ fetch }: { fetch: typeof globalThis.fetch }): Promise<unknown> {
  const query = 'query { streams(first: 20) { edges { node { id title broadcaster { login } } } } }'
  return edges(await twitch(fetch, query), 'streams').flatMap((value) => {
    const node = record(record(value).node)
    const title = typeof node.title === 'string' ? node.title.trim() : ''
    const login = record(node.broadcaster).login
    if (typeof node.id !== 'string' || !/^[0-9]{1,20}$/.test(node.id) || !title) return []
    if (typeof login !== 'string' || !/^[A-Za-z0-9_]{4,25}$/.test(login)) return []
    return [{ id: node.id, title, url: `https://www.twitch.tv/${login}` }]
  })
}

/** Session-backed flows that have no public header-free endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Twitch', 'https://www.twitch.tv', {
    F1: {
      driver: 'local', browser: false, args: {}, networkOrigins: [TWITCH_GQL], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' }, read: readGames,
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: [TWITCH_GQL], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' }, read: readStreams,
    },
  }),
]
