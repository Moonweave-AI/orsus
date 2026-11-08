/** Stock-scoped community discussions backed by OpenCLI. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

/** Discussions for a stock selected by the user. */
export const batch09Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('雪球', 'https://xueqiu.com', {
    F3: { site: 'xueqiu', name: 'comments', args: {}, input: { kind: 'community', argument: 'symbol', pattern: '[A-Za-z0-9.-]{1,12}' }, fields: { title: 'text', publishedAt: 'created_at' } },
  }),
]
