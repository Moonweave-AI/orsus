/** OSChina account Following and first-party search and article reads. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { browserFetch, fixedUrl, numericId, publicOperation, record, responseJson, text, type D02Item } from './d02-remote.ts'

const OSC = 'https://www.oschina.net'
const BLOG = 'https://my.oschina.net'
const API = 'https://apiv1.oschina.net'
const SEARCH_PATH = '/MjAyMi8xLzE2/gtags/v1/action/search'
const TWEET_PAGES = 3
const TWEET_PAGE_SIZE = 10
const NEWS_PATH = /^\/news\/([1-9]\d{0,14})(?:\/[a-z\d_-]{1,180})?\/?$/i
const BLOG_PATH = /^\/(?:u\/([1-9]\d{0,14})|([a-z\d_-]{1,64}))\/blog\/([1-9]\d{0,14})\/?$/i
const TWEET_PATH = /^\/osc-tweet\/([1-9]\d{0,19})\/?$/

function itemDate(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(' ', 'T')}+08:00` : undefined
}

function apiUrl(path: string, params: Record<string, string> = {}): URL {
  const url = new URL(path, API)
  url.search = new URLSearchParams(params).toString()
  return url
}

async function oscData(fetcher: typeof fetch, url: URL): Promise<unknown> {
  const payload = record(await responseJson(fetcher, url))
  if (payload?.code === 40001) throw new FeedAuthRequiredError()
  if (payload?.code !== 200 || payload.success !== true || !Object.hasOwn(payload, 'result')) throw new Error('Invalid OSChina response')
  return payload.result
}

async function oscResult(fetcher: typeof fetch, url: URL): Promise<Record<string, unknown>> {
  const result = record(await oscData(fetcher, url))
  if (!result) throw new Error('Invalid OSChina response')
  return result
}

async function currentAccount(fetcher: typeof fetch): Promise<string> {
  const result = await oscResult(fetcher, apiUrl('/oschinapi/user/myDetails'))
  const key = numericId(result.id)
  if (!key) throw new Error('OSChina account identity unavailable')
  return key
}

function tweetItem(tweet: Record<string, unknown> | undefined): D02Item | undefined {
  const key = numericId(tweet?.id)
  if (!key || tweet?.objType !== 100) throw new Error('Invalid OSChina activity item')
  if (tweet.state !== 1) return undefined
  const content = text(tweet.content)
  const author = text(record(tweet.userVo)?.name)
  const title = content?.replace(/\s+/g, ' ').slice(0, 140) ?? text(tweet.topicName) ?? author
  if (!title) return undefined
  const publishedAt = itemDate(tweet.createTime)
  return {
    id: `tweet:${key}`, title, url: `${OSC}/osc-tweet/${key}`,
    ...(publishedAt && { publishedAt }), ...(content && { content }), ...(author && { summary: author }),
  }
}

function pageParams(page: number) {
  return { pageNum: String(page), pageSize: String(TWEET_PAGE_SIZE) }
}

async function followedTweets(fetcher: typeof fetch): Promise<D02Item[]> {
  const items = new Map<string, D02Item>()
  for (let page = 1; page <= TWEET_PAGES; page++) {
    const url = apiUrl('/oschinapi/tweet/content/follow/tweet', pageParams(page))
    const result = await oscResult(fetcher, url)
    if (!Array.isArray(result.records) || result.current !== page
      || typeof result.pages !== 'number' || !Number.isSafeInteger(result.pages) || result.pages < 0) {
      throw new Error('Invalid OSChina followed activity page')
    }
    for (const entry of result.records) {
      const item = tweetItem(record(entry))
      if (item && !items.has(item.id)) items.set(item.id, item)
    }
    if (page >= result.pages || result.records.length === 0) break
  }
  return [...items.values()]
}

async function followedAuthors(fetcher: typeof fetch, account: string): Promise<Set<string>> {
  const authors = new Set<string>()
  for (let page = 1; ; page++) {
    const value = await oscData(fetcher, apiUrl('/oschinapi/user/myFollow', { ...pageParams(page), userId: account }))
    const response = record(value)
    const rows = Array.isArray(value) ? value : response?.records ?? response?.list
    const current = response?.current ?? response?.page
    const pages = response?.pages
    if (!Array.isArray(rows) || rows.length > TWEET_PAGE_SIZE || (current !== undefined && current !== page)
      || (pages !== undefined && (typeof pages !== 'number' || !Number.isSafeInteger(pages) || pages < 0))
      || (typeof pages === 'number' && page < pages && rows.length !== TWEET_PAGE_SIZE)) {
      throw new Error('Incomplete OSChina followed author page')
    }
    for (const value of rows) {
      const author = numericId(record(value)?.id)
      if (!author || authors.has(author)) throw new Error('Invalid OSChina followed author')
      authors.add(author)
    }
    if (rows.length < TWEET_PAGE_SIZE || (typeof pages === 'number' && pages > 0 && page >= pages)) return authors
  }
}

async function authorPublications(fetcher: typeof fetch, author: string, kind: 'blog' | 'new'): Promise<D02Item[]> {
  const path = kind === 'blog' ? '/oschinapi/blog/otherUser/web' : '/oschinapi/new/other/web'
  const response = await oscResult(fetcher, apiUrl(path, { ...pageParams(1), userId: author }))
  if (response.current !== 1 || !Array.isArray(response.records)) throw new Error('Invalid OSChina author publications page')
  return response.records.flatMap((value) => {
    const item = record(value)
    const publisher = numericId(record(item?.userVo)?.id)
    if (!item || publisher !== author || item.objType !== (kind === 'blog' ? 3 : 4)) throw new Error('Mismatched OSChina author publication')
    if (kind === 'blog' ? item.state !== 1 || item.isPrivate !== 0 : item.status !== 1) return []
    const id = numericId(item.id)
    const title = text(item.title)
    const publishedAt = itemDate(item.createTime)
    if (!id || !title || !publishedAt) throw new Error('Invalid OSChina author publication')
    const url = kind === 'blog' ? `${BLOG}/u/${author}/blog/${id}` : `${OSC}/news/${id}`
    const summary = text(item.detail)
    return [{ id: `${kind}:${id}`, title, url, publishedAt, ...(summary && { summary }) }]
  })
}

async function followedCirclePosts(fetcher: typeof fetch): Promise<D02Item[]> {
  const roster = await oscData(fetcher, apiUrl('/oschinapi/circle/follow'))
  if (!Array.isArray(roster)) throw new Error('Invalid OSChina followed circle list')
  const circles = new Set<string>()
  for (const value of roster) {
    const circle = record(value)
    const ident = text(circle?.ident)
    if (!numericId(circle?.id) || !ident || !/^[a-z0-9_-]{1,100}$/i.test(ident) || circles.has(ident)) {
      throw new Error('Invalid OSChina followed circle')
    }
    circles.add(ident)
  }
  const items: D02Item[] = []
  for (const circleIdent of circles) {
    const response = await oscResult(fetcher, apiUrl('/oschinapi/circle/blogList', { ...pageParams(1), circleIdent }))
    if (response.current !== 1 || !Array.isArray(response.records)) throw new Error('Invalid OSChina circle publications page')
    for (const value of response.records) {
      const item = record(value)
      const id = numericId(item?.objId)
      const author = numericId(item?.userId)
      const title = text(item?.title)
      const publishedAt = itemDate(item?.createTime)
      const blog = fixedUrl(item?.linkUrl, BLOG)
      const target = blog && BLOG_PATH.exec(blog.pathname)
      if (!item || item.circleIdent !== circleIdent || item.objType !== 3 || !id || !author || !title || !publishedAt
        || target?.[1] !== author || target[3] !== id || numericId(record(item.userVo)?.id) !== author) {
        throw new Error('Mismatched OSChina circle publication')
      }
      const summary = text(item.content)
      items.push({ id: `blog:${id}`, title, url: `${BLOG}/u/${author}/blog/${id}`, publishedAt, ...(summary && { summary }) })
    }
  }
  return items
}

async function following(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const fetcher = browserFetch(context)
  const account = await currentAccount(fetcher)
  const [tweets, authors, circlePosts] = await Promise.all([
    followedTweets(fetcher), followedAuthors(fetcher, account), followedCirclePosts(fetcher),
  ])
  const items = new Map<string, D02Item>()
  for (const item of [...tweets, ...circlePosts]) items.set(item.id, item)
  for (const author of authors) {
    const [blogs, news] = await Promise.all([authorPublications(fetcher, author, 'blog'), authorPublications(fetcher, author, 'new')])
    for (const item of [...blogs, ...news]) items.set(item.id, item)
  }
  if (await currentAccount(fetcher) !== account) throw new FeedAuthRequiredError()
  return [...items.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

function target(value: unknown): { kind: 'new' | 'blog'; id: string; authorId?: string; alias?: string } | undefined {
  const news = fixedUrl(value, OSC)
  const key = news && NEWS_PATH.exec(news.pathname)?.[1]
  if (key) return { kind: 'new', id: key }
  const blog = fixedUrl(value, BLOG)
  const match = blog && BLOG_PATH.exec(blog.pathname)
  if (!match?.[3]) return undefined
  return { kind: 'blog', id: match[3], ...(match[1] && { authorId: match[1] }), ...(match[2] && { alias: match[2] }) }
}

async function search(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const query = text(context.args.resource)
  if (!query || query.length > 200) throw new Error('Invalid OSChina query')
  const items = new Map<string, D02Item>()
  for (const [section, type] of [['1108', 4], ['1107', 3]] as const) {
    const url = apiUrl(SEARCH_PATH, { q: query, from: '0', size: '15', query: section })
    const envelope = record(await responseJson(context.fetch, url))
    const hits = record(envelope?.hits)?.hits
    if (!Array.isArray(hits)) throw new Error('Invalid OSChina native search result')
    for (const hit of hits) {
      const row = record(record(hit)?._source)
      const key = numericId(row?.obj_id)
      const link = text(row?.url)
      const selection = target(link)
      const title = text(row?.title)
      if (row?.obj_type !== type || !link || !key || selection?.id !== key || !title
        || selection.kind !== (type === 4 ? 'new' : 'blog')) continue
      const id = `${selection.kind}:${key}`
      const summary = text(row.abstracts)
      const publishedAt = itemDate(row.create_time)
      if (!items.has(id)) items.set(id, { id, title, url: link, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
    }
  }
  return [...items.values()]
}

async function detail(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const tweetUrl = fixedUrl(context.args.resource, OSC)
  const tweetId = tweetUrl && TWEET_PATH.exec(tweetUrl.pathname)?.[1]
  if (tweetId) {
    const result = await oscResult(context.fetch, apiUrl('/oschinapi/tweet/content/get', { id: tweetId }))
    const item = tweetItem(result)
    if (item?.id !== `tweet:${tweetId}` || typeof item.content !== 'string') throw new Error('OSChina tweet is unavailable')
    return [{ ...item, content: { text: item.content, format: 'text' } }]
  }
  const selected = target(context.args.resource)
  if (!selected) throw new Error('Invalid OSChina article URL')
  const row = await oscResult(context.fetch, apiUrl(`/oschinapi/${selected.kind}/detail`, { id: selected.id }))
  const news = selected.kind === 'new'
  const title = text(row.title)
  const content = text(news ? row.detail : row.content)
  const user = record(row.userVo)
  const authorId = numericId(user?.id)
  if (numericId(row.id) !== selected.id || row.objType !== (news ? 4 : 3) || !title || !content
    || (news && row.status !== 1) || (!news && (!authorId
      || (selected.authorId && selected.authorId !== authorId)
      || (selected.alias && selected.alias !== user?.ident && selected.alias !== row.ident)))) {
    throw new Error('OSChina article is unavailable')
  }
  const url = news ? `${OSC}/news/${selected.id}` : `${BLOG}/u/${authorId}/blog/${selected.id}`
  const publishedAt = itemDate(news ? row.pubTime : row.createTime)
  const format = news || row.contentType === 0 ? 'html' : 'text'
  return [{ id: `${selected.kind}:${selected.id}`, title, url, content: { text: content, format }, ...(publishedAt && { publishedAt }) }]
}

/** OSChina community feeds from the current web application. */
export const d02OschinaFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('开源中国社区', OSC, {
    F2: {
      driver: 'local', browser: true, origin: API, args: {}, networkOrigins: [API], maxRequests: 256,
      authentication: 'required', authCookies: { url: API, names: ['oscid'], verifyActor: currentAccount }, read: following,
    },
  }, {
    loginUrl: `${OSC}/home/login`,
    search: { flow: 'F3', command: publicOperation(API, 'query', search, 2) },
    detail: { input: 'url', command: publicOperation(API, 'url', detail) },
  }),
]
