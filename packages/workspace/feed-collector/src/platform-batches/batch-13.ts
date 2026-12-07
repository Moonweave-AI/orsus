/** Game and animation platform feeds. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedInputAdapter } from '../input-routes.ts'
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'

/** Fixed public feeds in this batch. */
export const publicRoutes: readonly FeedRoute[] = []

/** Public collections for a selected Bangumi account. Private collections require authorization. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['米游社', {
    input: 'community', flows: ['F1'], format: 'json', fixedOrigin: 'https://bbs-api.miyoushe.com',
    resolve: (input, flow) => flow === 'F1' && /^[1-9][0-9]{0,3}$/.test(input)
      ? new URL(`/post/api/feeds/posts?fresh_action=1&gids=${input}&last_id=`, 'https://bbs-api.miyoushe.com') : undefined,
    parse: (body): readonly ParsedFeedItem[] => {
      const result: unknown = JSON.parse(body)
      if (!result || typeof result !== 'object' || !('retcode' in result) || result.retcode !== 0 || !('data' in result) || !result.data || typeof result.data !== 'object' || !('list' in result.data) || !Array.isArray(result.data.list)) throw new Error('Invalid Miyoushe feed response')
      return result.data.list.flatMap((item: unknown): ParsedFeedItem[] => {
        if (!item || typeof item !== 'object' || !('post' in item) || !item.post || typeof item.post !== 'object') return []
        const post = item.post
        if (!('post_id' in post) || typeof post.post_id !== 'string' || !/^[0-9]+$/.test(post.post_id) || !('subject' in post) || typeof post.subject !== 'string' || !post.subject) return []
        return [{ id: post.post_id, title: post.subject, url: `https://www.miyoushe.com/ys/article/${post.post_id}` }]
      })
    },
  }],
  ['Bangumi番组计划', {
    input: 'account', flows: ['F6'], format: 'json', fixedOrigin: 'https://api.bgm.tv',
    resolve: (input, flow) => flow === 'F6' && /^[A-Za-z0-9_-]{1,64}$/.test(input)
      ? new URL(`/v0/users/${encodeURIComponent(input)}/collections?limit=30`, 'https://api.bgm.tv') : undefined,
    readFixed: async (url, fetcher): Promise<readonly ParsedFeedItem[]> => {
      const response = await fetcher(url, { headers: { 'User-Agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Bangumi returned HTTP ${response.status}`)
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || !('data' in result) || !Array.isArray(result.data)) throw new Error('Invalid Bangumi collections response')
      return result.data.flatMap((entry: unknown): ParsedFeedItem[] => {
        if (!entry || typeof entry !== 'object' || !('subject_id' in entry) || typeof entry.subject_id !== 'number' || !('subject' in entry) || !entry.subject || typeof entry.subject !== 'object') return []
        const subject = entry.subject
        const title = 'name_cn' in subject && typeof subject.name_cn === 'string' && subject.name_cn ? subject.name_cn : 'name' in subject && typeof subject.name === 'string' ? subject.name : ''
        if (!title) return []
        const publishedAt = 'updated_at' in entry && typeof entry.updated_at === 'string' ? entry.updated_at : undefined
        return [{ id: String(entry.subject_id), title, url: `https://bangumi.tv/subject/${entry.subject_id}`, ...(publishedAt && { publishedAt }) }]
      })
    },
  }],
])
