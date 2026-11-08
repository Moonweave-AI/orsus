/** Developer community feeds backed by installed OpenCLI commands. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

/** Read-only Nowcoder listings. */
export const batch08Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('牛客', 'https://www.nowcoder.com', {
    F1: { site: 'nowcoder', name: 'recommend', authentication: 'anonymous', args: {}, networkOrigins: ['https://gw-c.nowcoder.com'], maxRequests: 1, fields: { id: 'id', title: 'title' } },
    F3: { site: 'nowcoder', name: 'topics', authentication: 'anonymous', args: {}, networkOrigins: ['https://gw-c.nowcoder.com'], maxRequests: 1, fields: { id: 'id', title: 'topic' } },
    F4: { site: 'nowcoder', name: 'trending', authentication: 'anonymous', args: {}, networkOrigins: ['https://gw-c.nowcoder.com'], maxRequests: 1, fields: { id: 'id', title: 'title' } },
  }),
]
