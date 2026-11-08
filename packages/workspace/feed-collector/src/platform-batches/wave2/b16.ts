/** Public feeds for wave 2 group b16. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const GITLINK_UPDATED = 'https://www.gitlink.org.cn/api/projects.json?sort_by=updated_on&sort_direction=desc&page=1&limit=20'
const GITLINK_PRAISES = 'https://www.gitlink.org.cn/api/projects.json?sort_by=praises_count&sort_direction=desc&page=1&limit=20'
const GITLINK_AI = 'https://www.gitlink.org.cn/api/projects.json?category_id=4&sort_by=updated_on&sort_direction=desc&page=1&limit=20'
const DEEPSHARE_MENTORS = 'https://deepshare.net/api/v1/mentors?page_size=20&page=1&is_featured=1'
const DEEPSHARE_TOPICS = 'https://deepshare.net/api/v1/topics?page_size=20&page=1'
const TENCENT_HOT = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/HotStock/getHotStock'
const TENCENT_RANK = 'https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList?_appver=11.17.0&board_code=aStock&sort_type=priceRatio&direct=down&offset=0&count=20'
const TENCENT_NEWS = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/news/info/search?symbol=sh000001&page=1&n=20&type=2'
const DZH_NEWS = 'https://www.dzh.com.cn/index/news'
const DZH_STOCK_BAR_RANK = 'https://stockbarhotstk.dzh.com.cn/stockBarHotStk/APIHotStksAllGuBa?size=20&page=1'

const GITLINK_SLUG = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/
const GITLINK_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/
const TENCENT_CODE = /^(?:sh|sz|bj)\d{6}$|^hk\d{5}$/
const TENCENT_NEWS_ID = /^[A-Za-z][A-Za-z0-9]{8,80}$/
const TENCENT_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
const DEEPSHARE_ID = /^[1-9]\d{0,11}$/
const MENTOR_SLUG = /^mentor-[0-9a-f]{12}$/
const TOPIC_SLUG = /^topic-[0-9a-f]{12}$/
const DZH_PATH = /^\/wap\/data\/news\/[a-z]{2,12}\/\d{4}\/\d{2}\/(\d{5,8})\.json$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function json(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function trimmed(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function gitlinkProject(value: unknown): ParsedFeedItem[] {
  const project = record(value)
  const author = record(project?.author)
  const login = author?.login
  const identifier = project?.identifier
  const name = trimmed(project?.name)
  if (!project || project.is_public !== true || typeof project.id !== 'number' || !Number.isSafeInteger(project.id) || project.id <= 0 || !name || typeof login !== 'string' || !GITLINK_SLUG.test(login) || typeof identifier !== 'string' || !GITLINK_SLUG.test(identifier)) return []
  const publishedAt = typeof project.full_last_update_time === 'string' && GITLINK_TIME.test(project.full_last_update_time) ? project.full_last_update_time : undefined
  const summary = trimmed(project.description)
  return [{
    id: String(project.id),
    title: name,
    url: `https://www.gitlink.org.cn/${login}/${identifier}`,
    ...(publishedAt && { publishedAt }),
    ...(summary && { summary }),
  }]
}

function parseGitLink(body: string): readonly ParsedFeedItem[] {
  const payload = record(json(body, 'Invalid GitLink projects'))
  if (!payload || !Array.isArray(payload.projects)) throw new Error('Invalid GitLink projects')
  return payload.projects.flatMap(gitlinkProject)
}

function tencentQuote(code: unknown, name: unknown): ParsedFeedItem[] {
  const title = trimmed(name)
  if (typeof code !== 'string' || !TENCENT_CODE.test(code) || !title) return []
  return [{ id: code, title, url: `https://gu.qq.com/${code}` }]
}

function parseTencentHot(body: string): readonly ParsedFeedItem[] {
  const payload = record(json(body, 'Invalid Tencent hot stocks'))
  if (!payload || payload.code !== 0 || !Array.isArray(payload.data)) throw new Error('Invalid Tencent hot stocks')
  return payload.data.flatMap(value => Array.isArray(value) ? tencentQuote(value[0], value[1]) : [])
}

function parseTencentRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(json(body, 'Invalid Tencent rank'))
  const data = record(payload?.data)
  if (!payload || payload.code !== 0 || !data || !Array.isArray(data.rank_list)) throw new Error('Invalid Tencent rank')
  return data.rank_list.flatMap((value) => {
    const row = record(value)
    return row ? tencentQuote(row.code, row.name) : []
  })
}

function parseTencentNews(body: string): readonly ParsedFeedItem[] {
  const payload = record(json(body, 'Invalid Tencent stock news'))
  const data = record(payload?.data)
  if (!payload || payload.code !== 0 || !data || !Array.isArray(data.data)) throw new Error('Invalid Tencent stock news')
  return data.data.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const id = row?.id
    const title = trimmed(row?.title)
    const url = typeof row?.url === 'string' && URL.canParse(row.url) ? new URL(row.url) : undefined
    if (typeof id !== 'string' || !TENCENT_NEWS_ID.test(id) || !title || !url || url.protocol !== 'https:' || url.username || url.password || url.hostname !== 'gu.qq.com' || !url.href.includes(id)) return []
    const publishedAt = typeof row?.time === 'string' && TENCENT_TIME.test(row.time) ? row.time : undefined
    return [{ id, title, url: url.href, ...(publishedAt && { publishedAt }) }]
  })
}

function deepshareItems(body: string, message: string): unknown[] {
  const payload = record(json(body, message))
  const data = record(payload?.data)
  if (!payload || payload.code !== 'ok' || !data || !Array.isArray(data.items)) throw new Error(message)
  return data.items
}

function deepshareEntry(value: unknown, slugPattern: RegExp, prefix: string, titleKey: 'name' | 'title'): ParsedFeedItem[] {
  const item = record(value)
  const slug = item?.slug
  const title = trimmed(item?.[titleKey])
  if (!item || typeof item.id !== 'string' || !DEEPSHARE_ID.test(item.id) || typeof slug !== 'string' || !slugPattern.test(slug) || item.detail_url !== `${prefix}${slug}` || !title) return []
  return [{ id: item.id, title, url: `https://deepshare.net${prefix}${slug}` }]
}

function parseDeepshareMentors(body: string): readonly ParsedFeedItem[] {
  return deepshareItems(body, 'Invalid Deepshare mentors').flatMap((value) => {
    const item = record(value)
    if (item?.is_featured !== true) return []
    return deepshareEntry(value, MENTOR_SLUG, '/mentor/', 'name')
  })
}

function parseDeepshareTopics(body: string): readonly ParsedFeedItem[] {
  return deepshareItems(body, 'Invalid Deepshare topics').flatMap(value => deepshareEntry(value, TOPIC_SLUG, '/research/small-group/', 'title'))
}

function dzhRows(body: string): unknown[] {
  const payload = record(json(body, 'Invalid Dazhihui news'))
  const data = record(payload?.data)
  if (!payload || payload.err !== 0 || !data || !Array.isArray(data.list)) throw new Error('Invalid Dazhihui news')
  return data.list
}

function dzhItem(value: unknown): ParsedFeedItem | undefined {
  const row = record(value)
  const title = trimmed(row?.title)
  const path = row?.url
  const id = typeof path === 'string' ? DZH_PATH.exec(path)?.[1] : undefined
  if (!title || !id || typeof path !== 'string') return undefined
  const summary = trimmed(row?.summary)
  return { id, title, url: `https://mnews.dzh.com.cn${path}`, ...(summary && { summary }) }
}

function parseDzhNews(body: string): readonly ParsedFeedItem[] {
  return dzhRows(body).flatMap((value) => {
    const item = dzhItem(value)
    return item ? [item] : []
  })
}

function parseDzhPins(body: string): readonly ParsedFeedItem[] {
  return dzhRows(body).flatMap((value) => {
    if (record(value)?.resType !== '置顶') return []
    const item = dzhItem(value)
    return item ? [item] : []
  })
}

function parseDzhStockBarRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(json(body, 'Invalid Dazhihui stock bar rank'))
  if (payload?.ErrCode !== 0 || !Array.isArray(payload.Data) || payload.Data.length > 20) {
    throw new Error('Invalid Dazhihui stock bar rank')
  }
  const seen = new Set<string>()
  let previous = Infinity
  return payload.Data.map((value, index) => {
    const row = record(value)
    const id = row?.symbol
    const title = trimmed(row?.name)
    const hotness = row?.hotness
    if (typeof id !== 'string' || !/^(?:SH|SZ)\d{6}$/.test(id) || seen.has(id) || !title
      || typeof hotness !== 'number' || !Number.isFinite(hotness) || hotness < 0 || hotness > previous) {
      throw new Error('Invalid Dazhihui stock bar rank row')
    }
    previous = hotness
    seen.add(id)
    const summary = `股吧热榜第 ${index + 1} 名 · ${id} · 社区讨论热度 ${hotness.toFixed(5)}`
    return { id, title, summary }
  })
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'GitLink', flow: 'F3', url: GITLINK_AI, userAgent: DEFAULT_USER_AGENT, parse: parseGitLink },
  { sourceName: 'GitLink', flow: 'F4', url: GITLINK_PRAISES, userAgent: DEFAULT_USER_AGENT, parse: parseGitLink },
  { sourceName: 'GitLink', flow: 'F5', url: GITLINK_UPDATED, userAgent: DEFAULT_USER_AGENT, parse: parseGitLink },
  { sourceName: '深度之眼', flow: 'F4', url: DEEPSHARE_MENTORS, userAgent: DEFAULT_USER_AGENT, parse: parseDeepshareMentors },
  { sourceName: '深度之眼', flow: 'F5', url: DEEPSHARE_TOPICS, userAgent: DEFAULT_USER_AGENT, parse: parseDeepshareTopics },
  { sourceName: '腾讯自选股', flow: 'F1', url: TENCENT_HOT, userAgent: DEFAULT_USER_AGENT, parse: parseTencentHot },
  { sourceName: '腾讯自选股', flow: 'F4', url: TENCENT_RANK, userAgent: DEFAULT_USER_AGENT, parse: parseTencentRank },
  { sourceName: '腾讯自选股', flow: 'F5', url: TENCENT_NEWS, userAgent: DEFAULT_USER_AGENT, parse: parseTencentNews },
  { sourceName: '大智慧', flow: 'F1', url: DZH_NEWS, userAgent: DEFAULT_USER_AGENT, parse: parseDzhPins },
  { sourceName: '大智慧', flow: 'F4', url: DZH_STOCK_BAR_RANK, userAgent: DEFAULT_USER_AGENT, parse: parseDzhStockBarRank },
  { sourceName: '大智慧', flow: 'F5', url: DZH_NEWS, userAgent: DEFAULT_USER_AGENT, parse: parseDzhNews },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
