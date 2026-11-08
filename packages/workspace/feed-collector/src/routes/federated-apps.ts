/** Public feeds for resources on user-selected federation servers. */
import type { FeedInputAdapter } from '../input-routes.ts'

function resource(input: string, pattern: RegExp): { site: URL; name: string } | undefined {
  const site = URL.parse(input)
  if (!site || site.protocol !== 'https:' || site.port || site.username || site.password || site.search || site.hash) return undefined
  const match = pattern.exec(site.pathname)
  if (!match?.[1]) return undefined
  return { site, name: match[1] }
}

/** Feeds for a PeerTube channel or Lemmy community. */
export const federatedAppInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['PeerTube', {
    input: 'channel', flows: ['F5'], format: 'xml',
    resolve(input) {
      const selected = resource(input, /^\/c\/([a-zA-Z0-9_.-]+)\/?$/)
      if (!selected) return undefined
      const url = new URL('/feeds/videos.xml', selected.site)
      url.searchParams.set('videoChannelName', selected.name)
      return url
    },
  }],
  ['Lemmy', {
    input: 'community', flows: ['F2', 'F5'], format: 'xml',
    resolve(input, flow) {
      const pattern = flow === 'F2' ? /^\/c\/([a-zA-Z0-9_]+)\/?$/ : flow === 'F5' ? /^\/u\/([a-zA-Z0-9_]+)\/?$/ : undefined
      const selected = pattern && resource(input, pattern)
      if (!selected) return undefined
      const path = flow === 'F2' ? `/feeds/c/${selected.name}.xml?sort=Hot` : `/feeds/u/${selected.name}.xml`
      return new URL(path, selected.site)
    },
  }],
])
