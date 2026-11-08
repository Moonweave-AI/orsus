/** Personal inbox feeds from browser-backed OpenCLI adapters. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

/** Read-only inbox listings. */
export const workFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Gmail', 'https://mail.google.com', {
    F2: { site: 'gmail', name: 'inbox', module: 'gmail/search.js', args: {}, fields: { id: 'threadId', title: 'subject', publishedAt: 'date' } },
  }),
]
