/** Public feeds for wave 1 group a01. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function parseIthomeRank(body: string): readonly ParsedFeedItem[] {
  const rank = record(JSON.parse(body))?.channel48rank
  if (!Array.isArray(rank)) throw new Error('Invalid IT Home rank')
  return rank.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const url = item?.url
    if (typeof item?.newsid !== 'number' || !Number.isInteger(item.newsid) || item.newsid <= 0 || typeof item.title !== 'string' || !item.title.trim() || typeof url !== 'string' || !/^\/\d+(?:\/\d+)+\.htm$/.test(url)) return []
    const publishedAt = typeof item.postdate === 'string' && item.postdate ? item.postdate : undefined
    return [{ id: String(item.newsid), title: item.title.trim(), url: `https://www.ithome.com${url}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseJiqizhixin(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (!payload || payload.success !== true || !Array.isArray(payload.articles)) throw new Error('Invalid Jiqizhixin articles')
  return payload.articles.flatMap((value): ParsedFeedItem[] => {
    const article = record(value)
    if (!article || typeof article.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(article.id) || typeof article.title !== 'string' || !article.title.trim() || typeof article.slug !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(article.slug)) return []
    const publishedAt = typeof article.publishedAt === 'string' && article.publishedAt ? article.publishedAt : undefined
    return [{ id: article.id, title: article.title.trim(), url: `https://www.jiqizhixin.com/articles/${article.slug}`, ...(publishedAt && { publishedAt }) }]
  })
}

/** Read metadata from the official Chinese publication index.
 * @param body - JSON returned by the Chinese blog API.
 * @returns Items linked to their published article.
 */
export function parseChineseBlog(body: string): readonly ParsedFeedItem[] {
  const blogs = record(JSON.parse(body))?.allBlogs
  if (!Array.isArray(blogs)) throw new Error('Invalid Hugging Face Chinese blog')
  return blogs.flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    if (!post || typeof post.slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(post.slug) || typeof post.title !== 'string' || !post.title.trim()) return []
    const publishedAt = typeof post.publishedAt === 'string' && post.publishedAt ? post.publishedAt : undefined
    return [{ id: post.slug, title: post.title.trim(), url: `https://huggingface.co/blog/zh/${post.slug}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseYoutubeChart(body: string): readonly ParsedFeedItem[] {
  const sections = record(record(record(JSON.parse(body))?.contents)?.sectionListRenderer)?.contents
  const videos = record(record(record(Array.isArray(sections) ? sections[0] : undefined)?.musicAnalyticsSectionRenderer)?.content)?.videos
  const views = record(Array.isArray(videos) ? videos[0] : undefined)?.videoViews
  if (!Array.isArray(views)) throw new Error('Invalid YouTube chart')
  return views.flatMap((value): ParsedFeedItem[] => {
    const video = record(value)
    if (!video || typeof video.id !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(video.id) || typeof video.title !== 'string' || !video.title.trim()) return []
    return [{ id: video.id, title: video.title.trim(), url: `https://www.youtube.com/watch?v=${video.id}` }]
  })
}

function parseAlgoliaStories(body: string): readonly ParsedFeedItem[] {
  const hits = record(JSON.parse(body))?.hits
  if (!Array.isArray(hits)) throw new Error('Invalid Hacker News stories')
  return hits.flatMap((value): ParsedFeedItem[] => {
    const hit = record(value)
    if (!hit || typeof hit.objectID !== 'string' || !/^\d+$/.test(hit.objectID) || typeof hit.title !== 'string' || !hit.title.trim()) return []
    const publishedAt = typeof hit.created_at === 'string' && hit.created_at ? hit.created_at : undefined
    return [{ id: hit.objectID, title: hit.title.trim(), url: `https://news.ycombinator.com/item?id=${hit.objectID}`, ...(publishedAt && { publishedAt }) }]
  })
}

function huggingFaceActivity(body: string): readonly ParsedFeedItem[] {
  const entries: unknown = JSON.parse(body)
  if (!Array.isArray(entries)) throw new Error('Invalid Hugging Face activity')
  return entries.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const repo = record(entry?.repo)
    if (repo) {
      const name = repo.name
      const kind = repo.type
      if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,96}(?:\/[A-Za-z0-9._-]{1,96})?$/.test(name) || name.includes('..') || typeof kind !== 'string' || !['model', 'dataset', 'space', 'paper', 'collection'].includes(kind)) return []
      const prefix = kind === 'model' ? '' : `/${kind}s`
      const publishedAt = typeof entry?.createdAt === 'string' && entry.createdAt ? entry.createdAt : undefined
      return [{ id: `${kind}:${name}`, title: name, url: `https://huggingface.co${prefix}/${name}`, ...(publishedAt && { publishedAt }) }]
    }
    const user = entry?.user
    if (typeof user !== 'string' || !/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,41})?$/.test(user)) return []
    const fullname = typeof entry?.fullname === 'string' && entry.fullname.trim() ? entry.fullname.trim() : user
    return [{ id: user, title: fullname, url: `https://huggingface.co/${user}` }]
  })
}

const HF_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,41})?$/
const HN_NAME = /^[A-Za-z0-9_-]{1,15}$/
const SE_USER = new RegExp(
  String.raw`^((?:[a-z0-9-]+\.){0,2}(?:stackexchange\.com|stackoverflow\.com|superuser\.com|serverfault`
    + String.raw`\.com|askubuntu\.com|stackapps\.com|mathoverflow\.net))\/([1-9][0-9]{0,9})$`,
  '',
)

function discourseSite(input: string): URL | undefined {
  try {
    const site = new URL(input)
    if (site.protocol !== 'https:' || site.username || site.password || site.port || site.search || site.hash) return undefined
    return site
  } catch {
    return undefined
  }
}

const JIQIZHIXIN_ARTICLES = 'https://www.jiqizhixin.com/api/article_library/articles.json?sort=time&page=1&per=12'
const CHINESE_BLOG = 'https://huggingface.co/api/blog/zh'

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'IT之家', flow: 'F4', url: 'https://api.ithome.com/json/newslist/rank', parse: parseIthomeRank },
  { sourceName: '机器之心', flow: 'F4', url: JIQIZHIXIN_ARTICLES, parse: parseJiqizhixin },
  { sourceName: '机器之心', flow: 'F5', url: JIQIZHIXIN_ARTICLES, parse: parseJiqizhixin },
  { sourceName: 'HuggingFace中文社区', flow: 'F5', url: CHINESE_BLOG, parse: parseChineseBlog },
  {
    sourceName: 'YouTube', flow: 'F4', url: 'https://charts.youtube.com/youtubei/v1/browse?alt=json', parse: parseYoutubeChart,
    postJson: JSON.stringify({
      browseId: 'FEmusic_analytics_charts_home',
      context: { client: { clientName: 'WEB_MUSIC_ANALYTICS', clientVersion: '0.2', hl: 'en', gl: 'US' } },
      query: 'chart_params_type=WEEK&perspective=CHART&flags=viral_video_chart&selected_chart=TRACKS&chart_params_id=weekly:0:0',
    }),
  },
  { sourceName: 'Hacker News', flow: 'F3', url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=20', parse: parseAlgoliaStories },
  { sourceName: 'Stack Exchange Network', flow: 'F4', url: 'https://stackexchange.com/feeds' },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['HuggingFace中文社区', {
    input: 'account', flows: ['F2', 'F6'], format: 'json', fixedOrigin: 'https://huggingface.co', parse: huggingFaceActivity,
    resolve(input, flow) {
      if ((flow !== 'F2' && flow !== 'F6') || !HF_NAME.test(input)) return undefined
      return new URL(`https://huggingface.co/api/users/${input}/${flow === 'F2' ? 'following' : 'likes'}`)
    },
  }],
  ['Discourse论坛通用', {
    input: 'site', flows: ['F3', 'F4', 'F5'], format: 'xml',
    resolve(input, flow) {
      const site = discourseSite(input)
      if (!site || (flow !== 'F3' && flow !== 'F4' && flow !== 'F5')) return undefined
      const path = site.pathname.replace(/\/+$/, '') || '/'
      const user = /^\/u\/([A-Za-z0-9_.-]{1,60})$/.exec(path)
      if (path === '/') {
        site.pathname = flow === 'F3' ? '/latest.rss' : flow === 'F4' ? '/top.rss' : '/posts.rss'
        return site
      }
      if (flow === 'F5' && user?.[1] && user[1] !== '.' && user[1] !== '..') {
        site.pathname = `/u/${user[1]}/activity.rss`
        return site
      }
      return undefined
    },
  }],
  ['Hacker News', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://hn.algolia.com', parse: parseAlgoliaStories,
    resolve(input, flow) {
      if (flow !== 'F5' || !HN_NAME.test(input)) return undefined
      return new URL(`https://hn.algolia.com/api/v1/search_by_date?tags=story,author_${input}&hitsPerPage=20`)
    },
  }],
  ['Stack Exchange Network', {
    input: 'account', flows: ['F5'], format: 'xml',
    resolve(input, flow) {
      const match = flow === 'F5' ? SE_USER.exec(input) : undefined
      const host = match?.[1]
      const id = match?.[2]
      return host && id ? new URL(`https://${host}/feeds/user/${id}`) : undefined
    },
  }],
])
