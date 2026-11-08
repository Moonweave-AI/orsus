/** Read-only OpenCLI feeds for Chinese social and community sites. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

/** Chinese social and community feed commands. */
export const chinaSocialFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('即刻', 'https://web.okjike.com', {
    F2: { site: 'jike', name: 'feed', args: {}, fields: { id: 'id', title: 'content', url: 'url', publishedAt: 'time' } },
  }),
  defineFeedSource('百度贴吧', 'https://tieba.baidu.com', {
    F4: { site: 'tieba', name: 'hot', authentication: 'anonymous', args: {}, fields: { title: 'title', url: 'url' } },
  }),
  defineFeedSource('豆瓣', 'https://movie.douban.com', {
    F4: { site: 'douban', name: 'movie-hot', authentication: 'anonymous', args: {}, fields: { id: 'id', title: 'title', url: 'url' } },
  }),
  defineFeedSource('今日头条', 'https://www.toutiao.com', {
    F1: { site: 'toutiao', name: 'recommend', authentication: 'anonymous', args: {}, fields: { id: 'group_id', title: 'title', url: 'url', publishedAt: 'published_at' } },
    F4: { site: 'toutiao', name: 'hot', authentication: 'anonymous', args: {}, fields: { id: 'group_id', title: 'title', url: 'url' } },
  }),
]
