/** Public Apple Podcasts charts and selected podcast episodes. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

function rows(value: unknown, key: string): Record<string, unknown>[] {
  if (!value || typeof value !== 'object' || !(key in value)) throw new Error('Invalid podcast response')
  const entries: unknown = Reflect.get(value, key)
  if (!Array.isArray(entries)) throw new Error('Invalid podcast response')
  return entries.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object' && !Array.isArray(entry))
}

/** Podcast discovery and updates. */
export const batch12Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Apple Podcasts中文内容', 'https://podcasts.apple.com', {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://rss.marketingtools.apple.com'],
      fields: { id: 'id', title: 'name', url: 'url' },
      read: async ({ fetch }) => {
        const response = await fetch('https://rss.marketingtools.apple.com/api/v2/cn/podcasts/top/10/podcasts.json')
        const data: unknown = await response.json()
        if (!data || typeof data !== 'object' || !('feed' in data)) throw new Error('Invalid podcast chart')
        return rows(Reflect.get(data, 'feed'), 'results')
      },
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://itunes.apple.com'],
      parameters: [{ name: 'id', required: true }],
      input: { kind: 'channel', argument: 'id', pattern: '[0-9]{1,20}' },
      fields: { id: 'trackId', title: 'trackName', url: 'trackViewUrl', publishedAt: 'releaseDate' },
      read: async ({ args, fetch }) => {
        const id = String(args.id)
        if (!/^[0-9]{1,20}$/.test(id)) throw new Error('Invalid podcast ID')
        const response = await fetch(`https://itunes.apple.com/lookup?id=${id}&entity=podcastEpisode&limit=50`)
        const data: unknown = await response.json()
        return rows(data, 'results').filter(row => row.kind === 'podcast-episode')
      },
    },
  }),
]
