/** Updates from resources the connected Baidu AI Cloud developer account follows. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, type FeedCommand } from '../../feed-descriptor.ts'
import { followedArticles } from './d04-followed-articles.ts'

const baidu = 'https://developer.baidu.com'
const api = '/api/bce_developer'
const accountEndpoint = `${api}/user_center/userinfo`
const followPageSize = 10
const messagePageSize = 20
const userPage = `${baidu}/user.html?tab=follow`

/** Baidu AI Cloud sign-in with a return to the developer following tab. */
export const baiduDeveloperLogin = `https://login.bce.baidu.com/?redirect=${encodeURIComponent(userPage)}`

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function identity(value: unknown): string | undefined {
  const id = String(value)
  return /^[1-9]\d{0,11}$/.test(id) ? id : undefined
}

async function readJson(fetcher: typeof fetch, path: string, params?: Record<string, string>): Promise<Record<string, unknown>> {
  const url = new URL(path, baidu)
  if (params) url.search = new URLSearchParams(params).toString()
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Baidu AI Cloud returned HTTP ${response.status}`)
  const body = record(await response.json())
  if (body?.status === 302 || body?.status === 401 || body?.status === 403 || record(body?.error)?.code === 'Not Authorized') {
    throw new FeedAuthRequiredError()
  }
  if (body?.success !== true || body.status !== 200) throw new Error('Invalid Baidu AI Cloud developer response')
  return body
}

async function accountId(fetcher: typeof fetch): Promise<string> {
  const id = identity(record((await readJson(fetcher, accountEndpoint)).result)?.id)
  if (!id) throw new FeedAuthRequiredError()
  return id
}

function readPage(body: Record<string, unknown>, pageNo: number, pageSize: number, expectedTotal?: number) {
  const page = record(body.page)
  const total = page?.totalCount
  const list = page?.result
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0
    || (expectedTotal !== undefined && total !== expectedTotal) || page?.pageNo !== pageNo || page.pageSize !== pageSize
    || !Array.isArray(list) || list.length !== Math.max(0, Math.min(pageSize, total - (pageNo - 1) * pageSize))) {
    throw new Error('Incomplete Baidu AI Cloud following page')
  }
  return { list, total }
}

async function followedAuthors(fetcher: typeof fetch): Promise<readonly string[]> {
  const authors = new Set<string>()
  let total: number | undefined
  for (let pageNo = 1; ; pageNo++) {
    const body = await readJson(fetcher, `${api}/user_center/follow`, {
      type: 'FOLLOW', pageNo: String(pageNo), pageSize: String(followPageSize),
    })
    const page = readPage(body, pageNo, followPageSize, total)
    total = page.total
    for (const value of page.list) {
      const id = identity(record(value)?.userId)
      if (!id || authors.has(id)) throw new Error('Invalid Baidu AI Cloud followed author')
      authors.add(id)
    }
    if (authors.size === total) return [...authors]
  }
}

async function publishedArticles(fetcher: typeof fetch, author: string): Promise<readonly (ParsedFeedItem & { publishedAt: string })[]> {
  const body = await readJson(fetcher, `${api}/article/list`, { authorId: author, pageNo: '1', pageSize: '20' })
  const list = record(body.page)?.result
  if (!Array.isArray(list)) throw new Error('Invalid Baidu AI Cloud author articles')
  return list.flatMap((raw) => {
    const article = record(raw)
    if (!article || identity(article.authorId) !== author) throw new Error('Mismatched Baidu AI Cloud author article')
    if (article.status !== 'PUBLISHED') return []
    const id = identity(article.id)
    const title = typeof article.title === 'string' ? article.title.trim() : ''
    const summary = typeof article.introduction === 'string' ? article.introduction.trim() : ''
    const updatedAt = typeof article.updatedAt === 'string' ? Date.parse(article.updatedAt) : NaN
    if (!id || !title || !Number.isFinite(updatedAt)) throw new Error('Invalid Baidu AI Cloud author article')
    return [{ id, title, url: `${baidu}/article/detail.html?id=${id}`, publishedAt: new Date(updatedAt).toISOString(), ...(summary && { summary }) }]
  })
}

const activityTypes = new Map<string, 'article' | 'question' | 'answer'>([
  ['TAG_ARTICLE_PUBLISHED', 'article'],
  ['AUTHOR_ARTICLE_PUBLISHED', 'article'],
  ['AUTHOR_QUESTION_PUBLISHED', 'question'],
  ['AUTHOR_ANSWER_PUBLISHED', 'answer'],
  ['FOLLOWED_QUESTION_ANSWERED', 'answer'],
])

function followingEvent(event: Record<string, unknown>, notice: string): (ParsedFeedItem & { publishedAt: string }) | undefined {
  const kind = typeof event.type === 'string' ? activityTypes.get(event.type) : undefined
  if (!kind) return undefined
  const article = kind === 'article'
  const target = identity(article ? event.articleId : event.questionId)
  const titleValue = article ? event.articleTitle : event.questionTitle
  const title = typeof titleValue === 'string' ? titleValue.trim() : ''
  const date = typeof event.createdAt === 'string' ? Date.parse(event.createdAt)
    : typeof event.createdAt === 'number' ? new Date(event.createdAt).getTime() : NaN
  const id = article ? target : kind === 'question' ? target && `question:${target}` : `answer-notice:${notice}`
  if (!id || !target || !title || !Number.isFinite(date)) throw new Error('Invalid Baidu AI Cloud following event')
  const path = article ? `/article/detail.html?id=${target}`
    : `/question/detail.html?${kind === 'answer' ? 'p=answer&' : ''}id=${target}`
  return { id, title, url: baidu + path, publishedAt: new Date(date).toISOString() }
}

async function followingActivity(fetcher: typeof fetch): Promise<readonly (ParsedFeedItem & { publishedAt: string })[]> {
  const items = new Map<string, ParsedFeedItem & { publishedAt: string }>()
  const notices = new Set<string>()
  let total: number | undefined
  for (let pageNo = 1; ; pageNo++) {
    const body = await readJson(fetcher, `${api}/user_center/message`, {
      status: 'ALL', pageNo: String(pageNo), pageSize: String(messagePageSize),
    })
    const page = readPage(body, pageNo, messagePageSize, total)
    total = page.total
    for (const value of page.list) {
      const event = record(value)
      const notice = identity(event?.id)
      if (!event || !notice || notices.has(notice)) throw new Error('Invalid Baidu AI Cloud activity notice')
      notices.add(notice)
      const item = followingEvent(event, notice)
      if (item && !items.has(item.id)) items.set(item.id, item)
    }
    if (notices.size === total || items.size >= messagePageSize) return [...items.values()]
  }
}

/** Recent articles, questions and answer activity from followed authors, tags and questions. */
export const baiduFollowing: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${baidu}/`,
  authCookies: { url: `${baidu}${accountEndpoint}`, names: [['BDUSS', 'BAIDUID']], verifyActor: accountId },
  networkOrigins: [baidu], maxRequests: 256,
  read: followedArticles({ account: accountId, authors: followedAuthors, articles: publishedArticles, activity: followingActivity }),
}
