/** Posts from a selected public Bluesky custom feed. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseBluesky } from '../../routes/bluesky-public.ts'

const APPVIEW = 'https://public.api.bsky.app'
const WEB = 'https://bsky.app'
const DID = /^did:(?:plc:[a-z2-7]{24}|web:[A-Za-z0-9._:%-]{1,256})$/
const HANDLE = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/
const KEY = /^[A-Za-z0-9._~:-]{1,128}$/
const COLLECTION = 'app.bsky.feed.generator'
const FEED = '/xrpc/app.bsky.feed.getFeed'
const RESOLVE_HANDLE = '/xrpc/com.atproto.identity.resolveHandle'

function customFeed(did: string, key: string): URL | undefined {
  if (!DID.test(did) || !KEY.test(key) || key === '.' || key === '..') return undefined
  const url = new URL(FEED, APPVIEW)
  url.search = new URLSearchParams({ feed: `at://${did}/${COLLECTION}/${key}`, limit: '20' }).toString()
  return url
}

/** Resolve a custom feed permalink or generator AT URI and return the selected feed's posts in provider order. */
export const blueskyCustomFeed: FeedInputAdapter = {
  input: 'url', flows: ['F3'], format: 'json', fixedOrigin: APPVIEW, maxRequests: 2,
  resolve(input, flow) {
    if (flow !== 'F3') return undefined
    const at = /^at:\/\/([^/]+)\/app\.bsky\.feed\.generator\/([^/]+)$/.exec(input)
    if (at?.[1] && at[2]) return customFeed(at[1], at[2])
    const web = URL.parse(input)
    if (web?.origin !== WEB || web.username || web.password || web.search || web.hash) return undefined
    const path = /^\/profile\/([^/]+)\/feed\/([^/]+)\/?$/.exec(web.pathname)
    if (!path?.[1] || !path[2]) return undefined
    const actor = path[1]
    const key = path[2]
    if (DID.test(actor)) return customFeed(actor, key)
    const handle = actor.toLowerCase()
    if (handle.length > 253 || !HANDLE.test(handle) || !KEY.test(key) || key === '.' || key === '..') return undefined
    const lookup = new URL(RESOLVE_HANDLE, APPVIEW)
    lookup.search = new URLSearchParams({ handle, key }).toString()
    return lookup
  },
  async readFixed(url, fetcher) {
    const get = async (target: URL) => {
      const response = await fetcher(target, { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`Bluesky custom feed returned HTTP ${response.status}`)
      return response.text()
    }
    let target = url
    if (url.pathname === RESOLVE_HANDLE) {
      const lookup = new URL(url)
      const key = lookup.searchParams.get('key')
      if (!key) throw new Error('Missing Bluesky feed record key')
      lookup.searchParams.delete('key')
      const identity: unknown = JSON.parse(await get(lookup))
      const selected = identity && typeof identity === 'object' && 'did' in identity && typeof identity.did === 'string'
        ? customFeed(identity.did, key) : undefined
      if (!selected) throw new Error('Bluesky feed owner unavailable')
      target = selected
    }
    if (target.pathname !== FEED) throw new Error('Invalid Bluesky custom feed')
    const posts = new Map(parseBluesky(await get(target)).map(post => [post.id, post]))
    return [...posts.values()].slice(0, 20)
  },
}
