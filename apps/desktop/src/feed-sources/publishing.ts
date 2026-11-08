/** Read-only publication feeds supplied by OpenCLI. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

/** Publication headlines and discovery feeds. */
export const publishingFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('BBC', 'https://www.bbc.com', {
    F5: { site: 'bbc', name: 'news', authentication: 'anonymous', args: {}, networkOrigins: ['https://feeds.bbci.co.uk'], maxRequests: 1, fields: { id: 'url' } },
  }),
]
