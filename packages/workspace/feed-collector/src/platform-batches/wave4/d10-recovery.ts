/** Alternate official transports for developer and scholarly public feeds. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { JSON_SCHEMA, load } from 'js-yaml'
import { FeedHttpError } from '../../bounded-fetch.ts'
import { parseFeed } from '../../parse.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { parseChineseBlog } from '../wave1/a01.ts'

const HF = 'https://huggingface.co'
const HF_REPOSITORY = 'https://github.com/huggingface/blog/blob/main/'
const GITHUB_API = 'https://api.github.com'
const HF_REPO = `${GITHUB_API}/repos/huggingface/blog/contents/`
const GITHUB_RAW = 'application/vnd.github.raw+json'
const HF_CHINESE = `${HF}/api/blog/zh`
const HF_RSS = `${HF}/blog/feed.xml`
const BLOG_LIMIT = 3
const SLUG = /^[a-z0-9][a-z0-9_-]{0,119}$/i

const DOCKER = 'https://hub.docker.com'
const DOCKER_API = 'https://registry.hub.docker.com'
const DOCKER_LIBRARY = `${DOCKER_API}/v2/namespaces/library/repositories?page_size=10`
const DOCKER_NAME = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/

const FIGSHARE_STATS = 'https://stats.figshare.com'
const FIGSHARE_API = 'https://api.figshare.com'
const FIGSHARE_TOP = `${FIGSHARE_STATS}/top/views/article?count=10`
const FIGSHARE_ID = /^[1-9]\d{0,14}$/

const S2_RANK = 'https://api.semanticscholar.org/graph/v1/paper/search/bulk'

function record(value: unknown, failure: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(failure)
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function date(value: unknown): string | undefined {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined
}

async function document(fetcher: typeof fetch, url: string, accept: string, signal?: AbortSignal): Promise<string> {
  const response = await fetcher(url, { ...(signal && { signal }), headers: { accept, 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new FeedHttpError(response.status, response.headers.get('retry-after'))
  return response.text()
}

async function gathered<T>(requests: readonly Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(requests)
  return results.map((result) => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
}

function blogFailure(error: unknown): boolean {
  if (error instanceof FeedHttpError) return [403, 404, 429].includes(error.status) || error.status >= 500
  return error instanceof TypeError
}

async function officialBlogIndex(fetcher: typeof fetch, chinese: boolean): Promise<readonly ParsedFeedItem[]> {
  const message = 'Invalid Hugging Face official blog index'
  const directory = chinese ? 'zh/' : ''
  const raw = await document(fetcher, `${HF_REPO}${directory}_blog.yml`, GITHUB_RAW)
  const values: unknown = load(raw, { schema: JSON_SCHEMA })
  if (!Array.isArray(values)) throw new Error(message)
  const records = new Map<string, string>()
  for (const value of values) {
    const row = record(value, message)
    const publishedAt = typeof row.date === 'string' ? date(`${row.date} UTC`) : undefined
    if (typeof row.local === 'string' && SLUG.test(row.local) && publishedAt) records.set(row.local, publishedAt)
  }
  const latest = [...records].filter(([, publishedAt]) => Date.parse(publishedAt) <= Date.now())
    .sort((left, right) => right[1].localeCompare(left[1])).slice(0, BLOG_LIMIT)
  if (latest.length === 0) throw new Error(message)
  return gathered(latest.map(async ([slug, publishedAt]): Promise<ParsedFeedItem> => {
    const path = `${directory}${slug}.md`
    const article = await document(fetcher, HF_REPO + path, GITHUB_RAW)
    const header = /^---\r?\n([\s\S]+?)\r?\n---(?:\r?\n|$)/.exec(article)?.[1]
    const value: unknown = header && load(header, { schema: JSON_SCHEMA })
    const title = text(record(value, message).title)
    if (!title) throw new Error(message)
    return {
      id: chinese ? slug : `${HF}/blog/${slug}`, title, url: HF_REPOSITORY + path, publishedAt,
      summary: 'Hugging Face official blog · GitHub source',
    }
  }))
}

function blogRoute(chinese: boolean): FeedRoute {
  const url = chinese ? HF_CHINESE : HF_RSS
  return {
    sourceName: chinese ? 'HuggingFace中文社区' : 'Hugging Face',
    flow: 'F5', url,
    read: {
      origins: [HF, GITHUB_API], maxRequests: 2 + BLOG_LIMIT, alternateAddressOnReset: true,
      async collect(fetcher) {
        let body: string
        try {
          body = await document(fetcher, url, chinese ? 'application/json' : 'application/rss+xml, application/xml')
        } catch (error) {
          if (!blogFailure(error)) throw error
          return officialBlogIndex(fetcher, chinese)
        }
        return chinese ? parseChineseBlog(body) : parseFeed(body, url)
      },
    },
  }
}

function dockerItems(body: string): { item: ParsedFeedItem; pulls: number }[] {
  const message = 'Invalid Docker Hub official image list'
  const values = record(JSON.parse(body), message).results
  if (!Array.isArray(values) || values.length === 0 || values.length > 10) throw new Error(message)
  return values.map((value) => {
    const row = record(value, message)
    const { name, pull_count: pulls } = row
    const publishedAt = date(row.last_updated) && text(row.last_updated)
    const summary = text(row.description)
    if (row.namespace !== 'library' || typeof name !== 'string' || !DOCKER_NAME.test(name)
      || !publishedAt || typeof pulls !== 'number' || !Number.isSafeInteger(pulls) || pulls < 0) throw new Error(message)
    return { item: { id: `library/${name}:${publishedAt}`, title: name, url: `${DOCKER}/_/${name}`, publishedAt,
      ...(summary && { summary }) }, pulls }
  })
}

function orderedBy<T>(rows: readonly T[], order: (row: T) => number): boolean {
  const values = rows.values()
  let previous = values.next()
  for (let current = values.next(); !current.done; current = values.next()) {
    if (previous.done || !(order(previous.value) >= order(current.value))) return false
    previous = current
  }
  return true
}

function dockerRoute(flow: 'F4' | 'F5'): FeedRoute {
  const field = flow === 'F4' ? 'pull_count' : 'last_updated'
  const url = `${DOCKER_LIBRARY}&ordering=${field}`
  return {
    sourceName: 'Docker Hub', flow, url,
    read: {
      origins: [DOCKER_API], maxRequests: 4, alternateAddressOnReset: true,
      async collect(fetcher) {
        const order = (row: ReturnType<typeof dockerItems>[number]) => flow === 'F4' ? row.pulls : Date.parse(row.item.publishedAt ?? '')
        let rows = dockerItems(await document(fetcher, url, 'application/json'))
        if (!orderedBy(rows, order)) {
          rows = dockerItems(await document(fetcher, `${DOCKER_LIBRARY}&ordering=-${field}`, 'application/json'))
          if (!orderedBy(rows, order)) throw new Error('Docker Hub returned an unordered official image list')
        }
        return rows.map(({ item, pulls }, index) => flow === 'F5' ? item : {
          ...item, summary: `#${index + 1} · ${pulls} pulls · Docker Official Images`,
        })
      },
    },
  }
}

function figshareRank(body: string): readonly { id: string; views: number }[] {
  const failure = 'Invalid Figshare most viewed ranking'
  const payload = record(JSON.parse(body), failure)
  const rows = Object.entries(record(payload.top, failure))
  if (rows.length === 0 || rows.length > 10) throw new Error(failure)
  return rows.map(([id, views]) => {
    if (!FIGSHARE_ID.test(id) || typeof views !== 'number' || !Number.isSafeInteger(views) || views < 0) throw new Error(failure)
    return { id, views }
  }).sort((left, right) => right.views - left.views || Number(left.id) - Number(right.id))
}

function figshareRankSummary(views: number, rank: number): string {
  return `#${rank} · ${views} total views · unaffiliated Figshare articles`
}

function figshareRankOnly(id: string, views: number, rank: number): ParsedFeedItem {
  return { id, title: `Figshare article ${id}`, summary: `${figshareRankSummary(views, rank)} · article metadata unavailable` }
}

type FigshareArticle = { kind: 'item'; item: ParsedFeedItem } | { kind: 'removed' } | { kind: 'blocked'; item: ParsedFeedItem }

async function figshareItem(fetcher: typeof fetch, id: string, views: number, rank: number): Promise<FigshareArticle> {
  const failure = 'Invalid Figshare ranked article metadata'
  const enrichment = AbortSignal.timeout(1_000)
  let body: string
  try {
    body = await document(fetcher, `${FIGSHARE_API}/v2/articles/${id}`, 'application/json', enrichment)
  } catch (error) {
    if (enrichment.aborted && error === enrichment.reason) return { kind: 'blocked', item: figshareRankOnly(id, views, rank) }
    if (!(error instanceof FeedHttpError)) throw error
    if (error.status === 404 || error.status === 410) return { kind: 'removed' }
    if (error.status === 403 || error.status === 429) return { kind: 'blocked', item: figshareRankOnly(id, views, rank) }
    throw error
  }
  const article = record(JSON.parse(body), failure)
  const title = text(article.title)
  const canonical = text(article.url_public_html)
  const url = canonical && URL.parse(canonical)
  const publishedAt = date(article.published_date)
  if (String(article.id) !== id || !title || !url || url.origin !== 'https://figshare.com' || url.username || url.password
    || !url.pathname.startsWith('/articles/') || !url.pathname.endsWith(`/${id}`)) throw new Error(failure)
  return { kind: 'item', item: {
    id, title, url: url.href, ...(publishedAt && { publishedAt }), summary: figshareRankSummary(views, rank),
  } }
}

const figshare: FeedRoute = {
  sourceName: 'Figshare', flow: 'F4', url: FIGSHARE_TOP,
  read: {
    origins: [FIGSHARE_STATS, FIGSHARE_API], maxRequests: 11,
    async collect(fetcher) {
      const rows = figshareRank(await document(fetcher, FIGSHARE_TOP, 'application/json'))
      const items: ParsedFeedItem[] = []
      for (let index = 0; index < rows.length; index += 3) {
        const batch = await gathered(rows.slice(index, index + 3).map(({ id, views }, position) =>
          figshareItem(fetcher, id, views, index + position + 1)))
        for (const article of batch) {
          if (article.kind !== 'removed') items.push(article.item)
        }
        if (batch.some(article => article.kind === 'blocked')) {
          items.push(...rows.slice(index + 3).map(({ id, views }, position) => figshareRankOnly(id, views, index + position + 4)))
          break
        }
      }
      if (!items.length) throw new Error('Figshare returned no accessible ranked articles')
      return items
    },
  },
}

function parseCitations(body: string, year: number): readonly ParsedFeedItem[] {
  const failure = 'Invalid Semantic Scholar publication-year citation ranking'
  const { data, total } = record(JSON.parse(body), failure)
  if (!Array.isArray(data) || (data.length === 0 && total !== 0)) throw new Error(failure)
  const ids = new Set<string>()
  const items = data.slice(0, 20).map((value, index) => {
    const { paperId, title, citationCount, year: indexedYear } = record(value, failure)
    if (typeof paperId !== 'string' || !/^[a-f0-9]{40}$/.test(paperId) || typeof title !== 'string' || !title.trim()
      || typeof citationCount !== 'number' || !Number.isSafeInteger(citationCount) || citationCount < 0
      || indexedYear !== year || ids.has(paperId)) throw new Error(failure)
    ids.add(paperId)
    return {
      id: paperId, title: title.trim(), url: `https://www.semanticscholar.org/paper/${paperId}`,
      summary: `#${index + 1} · ${citationCount} cumulative citations · ${year} publication year`, citationCount,
    }
  })
  if (!orderedBy(items, item => item.citationCount)) throw new Error(failure)
  return items.map(({ citationCount: _citations, ...item }) => item)
}

const semanticScholarRanking: FeedRoute = {
  sourceName: 'Semantic Scholar', flow: 'F4', url: S2_RANK,
  read: {
    origins: [new URL(S2_RANK).origin], maxRequests: 1,
    async collect(fetcher) {
      const year = new Date().getUTCFullYear()
      const url = new URL(S2_RANK)
      url.search = new URLSearchParams({ query: '', year: String(year), fields: 'title,year,citationCount', sort: 'citationCount:desc' }).toString()
      return parseCitations(await document(fetcher, url.href, 'application/json'), year)
    },
  },
}

/** Public ranking and update feeds served by official alternate endpoints. */
export const recoveredDeveloperFeeds: readonly FeedRoute[] = [
  blogRoute(false), blogRoute(true), dockerRoute('F4'), dockerRoute('F5'), figshare, semanticScholarRanking,
]
