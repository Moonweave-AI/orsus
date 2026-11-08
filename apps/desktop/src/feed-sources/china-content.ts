/** Read-only OpenCLI feeds for Chinese media and communities. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'
import { d02LinuxAuth } from './wave4/d02.ts'

/** Chinese content and community feed commands. */
export const chinaContentFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('36氪', 'https://www.36kr.com', {
    F4: { site: '36kr', name: 'hot', args: {}, fields: { title: 'title', url: 'url' } },
    F5: { site: '36kr', name: 'news', authentication: 'anonymous', args: {}, networkOrigins: ['https://www.36kr.com'], maxRequests: 1, fields: { title: 'title', url: 'url', publishedAt: 'date' } },
  }),
  defineFeedSource('稀土掘金', 'https://juejin.cn', {
    F1: { site: 'juejin', name: 'recommend', authentication: 'anonymous', args: {}, networkOrigins: ['https://api.juejin.cn'], maxRequests: 1, fields: { id: 'article_id', title: 'title', url: 'url' } },
    F4: { site: 'juejin', name: 'hot', authentication: 'anonymous', args: {}, networkOrigins: ['https://api.juejin.cn'], maxRequests: 1, fields: { id: 'article_id', title: 'title', url: 'url' } },
  }),
  defineFeedSource('V2EX', 'https://www.v2ex.com', {
    F3: { site: 'v2ex', name: 'latest', authentication: 'anonymous', args: {}, networkOrigins: ['https://www.v2ex.com'], maxRequests: 1, fields: { id: 'id', title: 'title', url: 'url' } },
    F4: { site: 'v2ex', name: 'hot', authentication: 'anonymous', args: {}, networkOrigins: ['https://www.v2ex.com'], maxRequests: 1, fields: { id: 'id', title: 'title', url: 'url' } },
  }),
  defineFeedSource('Linux.do', 'https://linux.do', {
    F3: { site: 'linux-do', name: 'feed', authentication: 'required', authCookies: d02LinuxAuth, args: { view: 'latest' }, fields: { title: 'title', url: 'url', publishedAt: 'created' } },
    F4: { site: 'linux-do', name: 'feed', authentication: 'required', authCookies: d02LinuxAuth, args: { view: 'hot' }, fields: { title: 'title', url: 'url', publishedAt: 'created' } },
  }),
]
