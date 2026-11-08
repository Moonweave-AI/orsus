/** Additional financial news sources. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

/** Public publisher updates supplied by OpenCLI. */
export const batch10Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('新浪财经', 'https://finance.sina.com.cn', {
    F5: { site: 'sinafinance', name: 'news', authentication: 'anonymous', args: {}, networkOrigins: ['https://app.cj.sina.com.cn'], maxRequests: 1,
      fields: { id: 'id', title: 'content', publishedAt: 'time' } },
  }),
]
