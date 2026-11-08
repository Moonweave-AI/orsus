/** Desktop session feeds for wave 2 group b09. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { socialSession } from '../global-social-session.ts'

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('即刻', 'https://web.okjike.com', {
    F3: {
      site: 'jike', name: 'topic', args: { limit: 20 },
      input: { kind: 'community', argument: 'id', pattern: '[0-9a-fA-F]{24}' },
      fields: { title: 'content', url: 'url', publishedAt: 'time' },
    },
    F5: {
      site: 'jike', name: 'user', args: { limit: 20 },
      input: { kind: 'account', argument: 'username', pattern: '[A-Za-z0-9_-]{1,32}' },
      fields: { id: 'id', title: 'content', url: 'url', publishedAt: 'time' },
    },
  }),
  defineFeedSource('知乎', 'https://www.zhihu.com', {
    F2: {
      site: 'zhihu', name: 'following', args: { limit: 20 },
      input: { kind: 'account', argument: 'user', pattern: '[A-Za-z0-9_-]{1,50}' },
      fields: { id: 'url_token', title: 'name', url: 'url' },
    },
    F6: {
      site: 'zhihu', name: 'collections', args: { limit: 20 },
      fields: { id: 'collection_id', title: 'title' },
    },
  }),
  defineFeedSource('雪球', 'https://xueqiu.com', {
    F1: { site: 'xueqiu', name: 'hot', args: { limit: 20 }, fields: { title: 'text', url: 'url' } },
  }),
  defineFeedSource('LinkedIn', 'https://www.linkedin.com', {
    F2: {
      site: 'linkedin', name: 'connections', args: { limit: 20 },
      fields: { id: 'public_id', title: 'name', url: 'url', publishedAt: 'connected_at' },
    },
    F5: {
      site: 'linkedin', name: 'posts', args: {}, ...socialSession.linkedin,
      input: { kind: 'account', argument: 'profile-url', pattern: 'https://www[.]linkedin[.]com/in/[A-Za-z0-9_-]{2,100}/?' },
      fields: { title: 'body', url: 'url', publishedAt: 'posted_at' },
    },
  }),
  defineFeedSource('TikTok', 'https://www.tiktok.com', {
    F2: {
      site: 'tiktok', name: 'following', args: { limit: 20 },
      fields: { id: 'username', title: 'name', url: 'url' },
    },
    F5: {
      site: 'tiktok', name: 'user', args: { limit: 20 }, ...socialSession.tiktok,
      input: { kind: 'account', argument: 'username', pattern: '[A-Za-z0-9._-]{2,24}' },
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'createTime' },
    },
  }),
]
