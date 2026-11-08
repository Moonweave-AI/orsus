/** Additional read-only Chinese community feeds. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'
import { d02LinuxAuth, d02TiebaAuth } from './wave4/d02.ts'
import { d02DoubanMovieAuth } from './wave4/d02-douban.ts'

/** Community streams using the bundled OpenCLI adapters. */
export const batch02Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('知识星球', 'https://wx.zsxq.com', {
    F2: { site: 'zsxq', name: 'dynamics', args: {}, fields: { title: 'title', url: 'url', publishedAt: 'time' } },
    F3: { site: 'zsxq', name: 'topics', args: {}, input: { kind: 'community', argument: 'group_id', pattern: '[0-9]+' }, fields: { id: 'topic_id', title: 'title', url: 'url', publishedAt: 'time' } },
  }),
  defineFeedSource('豆瓣', 'https://movie.douban.com', {
    F6: { site: 'douban', name: 'marks', authentication: 'required', authCookies: d02DoubanMovieAuth, args: {}, fields: { title: 'title', url: 'url', publishedAt: 'myDate' } },
  }, { loginUrl: 'https://accounts.douban.com/passport/login?source=movie' }),
  defineFeedSource('百度贴吧', 'https://tieba.baidu.com', {
    F3: { site: 'tieba', name: 'posts', authentication: 'required', authCookies: d02TiebaAuth, args: {}, input: { kind: 'community', argument: 'forum', pattern: '[^/]{1,50}' }, fields: { id: 'id', title: 'title', url: 'url' } },
  }),
  defineFeedSource('Linux.do', 'https://linux.do', {
    F5: { site: 'linux-do', name: 'user-topics', authentication: 'required', authCookies: d02LinuxAuth, args: {}, input: { kind: 'account', argument: 'username', pattern: '[A-Za-z0-9_.-]+' }, fields: { title: 'title', url: 'url', publishedAt: 'created_at' } },
  }),
]
