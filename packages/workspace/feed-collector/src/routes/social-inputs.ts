/** Public social feeds selected by a handle or server origin. */
import type { FeedInputAdapter } from '../input-routes.ts'
import { parseBluesky } from './bluesky-public.ts'
import type { ParsedFeedItem } from '../types.ts'
import { parseMastodonAccountId, parseMastodonStatuses } from './mastodon-account.ts'

function parseTrendingLinks(body: string): readonly ParsedFeedItem[] {
  const links: unknown = JSON.parse(body)
  if (!Array.isArray(links)) throw new Error('Invalid Mastodon trending links')
  return links.flatMap((card: unknown): ParsedFeedItem[] => {
    if (!card || typeof card !== 'object' || !('url' in card) || typeof card.url !== 'string') return []
    const url = URL.parse(card.url)
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return []
    if (!('title' in card) || typeof card.title !== 'string' || !card.title.trim()) return []
    const summary = 'description' in card && typeof card.description === 'string' ? card.description.trim() : undefined
    return [{ id: url.href, url: url.href, title: card.title.trim(), ...(summary && { summary }) }]
  })
}

/** Input-dependent Bluesky author, Mastodon trending, and Mastodon author feeds. */
export const socialInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Bluesky', {
    input: 'account', flows: ['F5'], format: 'json', parse: parseBluesky,
    resolve(input) {
      const handle = input.replace(/^@/, '').toLowerCase()
      if (!/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/.test(handle)) return undefined
      const url = new URL('https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed')
      url.searchParams.set('actor', handle)
      return url
    },
  }],
  ['Mastodon', {
    input: 'site', flows: ['F4', 'F5'], format: 'json', maxRequests: 2, parse: parseTrendingLinks,
    resolve(input, flow) {
      const site = URL.parse(input)
      if (!site || site.protocol !== 'https:' || site.search || site.hash || site.port || site.username || site.password) return undefined
      if (flow === 'F4' && site.pathname === '/') return new URL('/api/v1/trends/links', site)
      const profile = /^\/@([A-Za-z0-9_]{1,30})(?:@([A-Za-z0-9.-]{1,253}))?\/?$/.exec(site.pathname)
      if (flow !== 'F5' || !profile?.[1]) return undefined
      const lookup = new URL('/api/v1/accounts/lookup', site.origin)
      lookup.searchParams.set('acct', profile[2] ? `${profile[1]}@${profile[2]}` : profile[1])
      return lookup
    },
    async read(url, get) {
      if (url.pathname === '/api/v1/trends/links') return parseTrendingLinks(await get(url))
      if (url.pathname !== '/api/v1/accounts/lookup') throw new Error('Invalid Mastodon resource')
      const id = parseMastodonAccountId(JSON.parse(await get(url)))
      if (!/^\d+$/.test(id)) throw new Error('Invalid Mastodon account')
      const statuses = new URL(`/api/v1/accounts/${id}/statuses`, url.origin)
      statuses.searchParams.set('limit', '20')
      return parseMastodonStatuses(JSON.parse(await get(statuses)), 'public')
    },
  }],
])
