/** Anonymous published articles from the DEV platform. */
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'

function parseDevArticles(body: string): readonly ParsedFeedItem[] {
  const articles: unknown = JSON.parse(body)
  if (!Array.isArray(articles)) throw new Error('Invalid DEV articles')
  return articles.flatMap((value: unknown): ParsedFeedItem[] => {
    if (!value || typeof value !== 'object') return []
    const article: Record<string, unknown> = Object.fromEntries(Object.entries(value))
    if (typeof article.id !== 'number' || typeof article.title !== 'string' || !article.title.trim() || typeof article.url !== 'string') return []
    const publishedAt = typeof article.published_at === 'string' ? article.published_at : undefined
    return [{ id: String(article.id), title: article.title.trim(), url: article.url, ...(publishedAt && { publishedAt }) }]
  })
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)) : {}
}

function parseJuejinTrending(body: string): readonly ParsedFeedItem[] {
  const payload = fields(JSON.parse(body))
  if (payload.err_no !== 0 || !Array.isArray(payload.data)) throw new Error('Invalid Juejin trending feed')
  return payload.data.flatMap((value: unknown): ParsedFeedItem[] => {
    const item = fields(value)
    if (item.item_type !== 2) return []
    const article = fields(fields(item.item_info).article_info)
    const id = article.article_id
    const title = article.title
    if (typeof id !== 'string' || !/^\d+$/.test(id) || typeof title !== 'string' || !title.trim()) return []
    const summary = typeof article.brief_content === 'string' ? article.brief_content.trim() : undefined
    return [{ id, title: title.trim(), url: `https://juejin.cn/post/${id}`, ...(summary && { summary }) }]
  })
}

/** Public developer article feeds ordered by the provider. */
export const articleApiRoutes: readonly FeedRoute[] = [
  {
    sourceName: '稀土掘金', flow: 'F4',
    url: 'https://api.juejin.cn/recommend_api/v1/article/recommend_all_feed',
    postJson: JSON.stringify({ id_type: 2, client_type: 2608, sort_type: 200, cursor: '0', limit: 20 }),
    parse: parseJuejinTrending,
  },
  { sourceName: 'Dev.to', flow: 'F5', url: 'https://dev.to/api/articles/latest', parse: parseDevArticles },
]
