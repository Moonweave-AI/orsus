/** Initial desktop feed sources. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'
import { socialSession } from './global-social-session.ts'

const weiboCookies = { url: 'https://weibo.com', names: ['SUB', 'SUBP'] }

/** Initial sources backed by installed OpenCLI adapters. */
export const baseFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('微博', 'https://weibo.com', {
    F1: { site: 'weibo', name: 'feed', args: { type: 'for-you' }, authentication: 'required', authCookies: weiboCookies, fields: { summary: 'text' } },
    F2: { site: 'weibo', name: 'feed', args: { type: 'following' }, authentication: 'required', authCookies: weiboCookies, fields: { summary: 'text' } },
  }),
  defineFeedSource('知乎', 'https://www.zhihu.com', {
    F1: { site: 'zhihu', name: 'recommend', args: {}, authCookies: { url: 'https://www.zhihu.com', names: ['z_c0'] } },
    F4: { site: 'zhihu', name: 'hot', args: {} },
  }),
  defineFeedSource('Bilibili', 'https://www.bilibili.com', {
    F2: { site: 'bilibili', name: 'feed', args: { type: 'all', pages: 1 }, authentication: 'required',
      authCookies: { url: 'https://www.bilibili.com', names: ['SESSDATA', 'DedeUserID'] }, fields: { summary: 'desc' } },
  }),
  defineFeedSource('小红书', 'https://www.xiaohongshu.com', {
    F1: { site: 'xiaohongshu', name: 'feed', args: {} },
  }),
  defineFeedSource('Reddit', 'https://www.reddit.com', {
    F1: { site: 'reddit', name: 'home', args: {}, ...socialSession.reddit },
    F3: { site: 'reddit', name: 'subreddit', args: {}, ...socialSession.reddit, input: { kind: 'community', argument: 'name', pattern: '[A-Za-z0-9_]{1,21}' } },
    F5: { site: 'reddit', name: 'user-posts', args: {}, ...socialSession.reddit, input: { kind: 'account', argument: 'username', pattern: '[A-Za-z0-9_-]{1,20}' } },
  }),
]
