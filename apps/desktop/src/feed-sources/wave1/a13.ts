/** Desktop session feeds for wave 1 group a13. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

/** Public client id embedded in the Twitch website. */
const TWITCH_WEB_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'
const TWITCH_ORIGIN = 'https://gql.twitch.tv'
const TWITCH_GQL = `${TWITCH_ORIGIN}/gql`
const TRENDING_CLIPS = 'query { game(name: "Just Chatting") { clips(first: 10, criteria: { period: LAST_WEEK, sort: TRENDING }) { edges { node { id title url createdAt } } } } }'
const RANKED_CLIPS = 'query { game(name: "Just Chatting") { clips(first: 10, criteria: { period: LAST_WEEK, sort: VIEWS_DESC }) { edges { node { id title url createdAt } } } } }'
const CHANNEL_CLIPS = 'query($login: String!) { user(login: $login) { clips(first: 10, criteria: { period: LAST_WEEK, sort: VIEWS_DESC }) { edges { node { id title url createdAt } } } } }'
const clipUrl = /^https:\/\/www\.twitch\.tv\/[A-Za-z0-9_]+\/clip\/[A-Za-z0-9_-]+$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed
}

function clipItem(node: Record<string, unknown>): { id: string; title: string; url: string; createdAt: string } | undefined {
  const id = text(node.id)
  const title = text(node.title)
  const url = text(node.url)
  const createdAt = text(node.createdAt)
  if (!id || !/^[0-9]{1,20}$/.test(id)) return undefined
  if (!title) return undefined
  if (!url || !clipUrl.test(url)) return undefined
  if (!createdAt || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(createdAt)) return undefined
  return { id, title, url, createdAt }
}

async function readClips(
  fetch: typeof globalThis.fetch, query: string, parent: 'game' | 'user', variables?: Readonly<Record<string, string>>,
): Promise<{ id: string; title: string; url: string; createdAt: string }[]> {
  const response = await fetch(TWITCH_GQL, {
    method: 'POST',
    headers: { 'client-id': TWITCH_WEB_CLIENT_ID, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(variables ? { query, variables } : { query }),
  })
  if (!response.ok) throw new Error(`Twitch returned HTTP ${response.status}`)
  const parentNode = record(record(record(await response.json())?.data)?.[parent])
  const edges = record(parentNode?.clips)?.edges
  if (!Array.isArray(edges)) throw new Error('Invalid Twitch clips')
  return edges.flatMap((value) => {
    const node = record(record(value)?.node)
    if (!node) return []
    const item = clipItem(node)
    return item ? [item] : []
  })
}

/** Login-free Twitch clip lists. Following clips need a Twitch session and have no bundled read command. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Twitch Clips', 'https://www.twitch.tv', {
    F1: {
      driver: 'local', browser: false, args: {}, networkOrigins: [TWITCH_ORIGIN], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'createdAt' },
      read: ({ fetch }) => readClips(fetch, TRENDING_CLIPS, 'game'),
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: [TWITCH_ORIGIN], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'createdAt' },
      read: ({ fetch }) => readClips(fetch, RANKED_CLIPS, 'game'),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: [TWITCH_ORIGIN], maxRequests: 1,
      parameters: [{ name: 'login', required: true }],
      input: { kind: 'account', argument: 'login', pattern: '[A-Za-z0-9_]{4,25}' },
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'createdAt' },
      read: async ({ args, fetch }) => {
        const login = typeof args.login === 'string' ? args.login : ''
        if (!/^[A-Za-z0-9_]{4,25}$/.test(login)) throw new Error('Invalid Twitch login')
        return readClips(fetch, CHANNEL_CLIPS, 'user', { login })
      },
    },
  }),
]
