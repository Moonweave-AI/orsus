/** Personal document and memo feeds. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

/** Read recent documents and memos from the signed-in account. */
export const batch05Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('幕布', 'https://mubu.com', {
    F6: { site: 'mubu', name: 'recent', args: {}, fields: { id: 'id', title: 'name' } },
  }),
  defineFeedSource('Flomo', 'https://v.flomoapp.com', {
    F6: { site: 'flomo', name: 'memos', args: {}, networkOrigins: ['https://flomoapp.com'], maxRequests: 1, fields: { id: 'id', title: 'content', url: 'url', publishedAt: 'created_at' } },
  }),
]
