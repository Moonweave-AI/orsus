/** Public developer and product discovery feeds. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'
import { readProductHuntDailyRank } from './product-hunt-rank.ts'

/** Public rankings, discussions, and product launches. */
export const developerFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Product Hunt', 'https://www.producthunt.com', {
    F4: {
      driver: 'local', browser: true, authentication: 'anonymous', args: { limit: 20 },
      parameters: [{ name: 'limit' }], read: readProductHuntDailyRank,
    },
    F5: { site: 'producthunt', name: 'posts', authentication: 'anonymous', args: {}, networkOrigins: ['https://www.producthunt.com'], maxRequests: 1, fields: { id: 'url', title: 'name', url: 'url', publishedAt: 'date' } },
  }),
  defineFeedSource('Hugging Face', 'https://huggingface.co', {
    F4: { site: 'hf', name: 'models', authentication: 'anonymous', args: { sort: 'trending' }, networkOrigins: ['https://huggingface.co'], maxRequests: 1, fields: { id: 'id', title: 'id', url: 'url' } },
    F5: { site: 'hf', name: 'models', authentication: 'anonymous', args: { sort: 'created_at' }, networkOrigins: ['https://huggingface.co'], maxRequests: 1, fields: { id: 'id', title: 'id', url: 'url' } },
  }),
  defineFeedSource('Hugging Face Daily Papers', 'https://huggingface.co', {
    F4: { site: 'hf', name: 'top', authentication: 'anonymous', args: { period: 'daily', all: false }, networkOrigins: ['https://huggingface.co'], maxRequests: 1, fields: { id: 'id', title: 'title' } },
  }),
  defineFeedSource('Homebrew', 'https://formulae.brew.sh', {
    F4: { site: 'homebrew', name: 'popular', authentication: 'anonymous', args: { type: 'formula', window: '30d' }, networkOrigins: ['https://formulae.brew.sh'], maxRequests: 1, fields: { id: 'token', title: 'token', url: 'url' } },
  }),
  defineFeedSource('GitHub Trending', 'https://github.com', {
    F4: { site: 'github-trending', name: 'repos', authentication: 'anonymous', args: { since: 'daily', limit: 25 }, networkOrigins: ['https://github.com'], maxRequests: 1, fields: { id: 'repo', title: 'repo', url: 'url' } },
  }),
  defineFeedSource('Lobsters', 'https://lobste.rs', {
    F3: { site: 'lobsters', name: 'active', authentication: 'anonymous', args: {}, networkOrigins: ['https://lobste.rs'], maxRequests: 1, fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'created_at' } },
    F4: { site: 'lobsters', name: 'hot', authentication: 'anonymous', args: {}, networkOrigins: ['https://lobste.rs'], maxRequests: 1, fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'created_at' } },
  }),
]
