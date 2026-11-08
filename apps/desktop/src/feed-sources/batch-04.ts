/** Reading activity available through the user's persistent browser session. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

/** Desktop feed commands for batch 04. */
export const batch04Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('微信读书', 'https://weread.qq.com', {
    F6: { site: 'weread', name: 'notebooks', args: {}, fields: { id: 'bookId', title: 'title' } },
  }),
]
