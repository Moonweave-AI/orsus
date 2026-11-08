/** Public catalog reads from the Hugging Face Papers with Code successor. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const PWC = 'https://paperswithcode.co'
const CATALOG = `${PWC}/api/v1/papers/`
const PAPER_ID = /^[1-9]\d{0,14}$/
const ARXIV_ID = /^\d{4}\.\d{4,5}(?:v[1-9]\d{0,3})?$/
const AUTHOR = /^(?:[1-9]\d{0,14}|@[a-z0-9][a-z0-9-]{0,41}|[\p{L}][\p{L}\p{M} .’'-]{0,99})$/iu
const SOURCE = 'Papers with Code · Hugging Face successor'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function papers(body: string, trending: boolean): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  const rows = trending ? payload : record(payload).results
  if (!Array.isArray(rows)) throw new Error('Invalid Papers with Code list')
  return rows.flatMap((value, index): ParsedFeedItem[] => {
    const row = record(value)
    const id = trending ? row.paper_id : row.id
    const title = string(row.title)
    if (typeof id !== 'string' || !PAPER_ID.test(id) || !title) return []
    const arxiv = row.arxiv_id
    const path = typeof arxiv === 'string' && ARXIV_ID.test(arxiv) ? arxiv : id
    const published = trending ? row.date_published : row.published
    const publishedAt = typeof published === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(published) ? published : undefined
    const { trending_score: score, stars_gained_24h: stars } = record(row.trending)
    const abstract = string(row.abstract)
    let summary = abstract ? `${SOURCE}\n\n${abstract}` : SOURCE
    if (trending) {
      if (typeof score !== 'number' || !Number.isFinite(score) || typeof stars !== 'number' || !Number.isFinite(stars)) return []
      summary = `#${index + 1} · trending score ${score} · ${stars} GitHub stars gained in 24 hours · ${SOURCE}`
    }
    return [{ id, title, url: `${PWC}/paper/${path}`, ...(publishedAt && { publishedAt }), summary }]
  })
}

/** The successor's native paper trending order and score. */
export const papersWithCodeTrending: FeedRoute = {
  sourceName: 'Papers with Code', flow: 'F4', userAgent: DEFAULT_USER_AGENT, url: CATALOG + 'trending?limit=20',
  parse: body => papers(body, true),
}

/** Recent paper publications for an exact author, numeric catalog ID, or @HF username. */
export const papersWithCodeAuthor: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: PWC,
  resolve(input) {
    if (!AUTHOR.test(input)) return undefined
    const url = new URL(CATALOG)
    url.search = new URLSearchParams({ author: input, order_by: 'date_published', order_dir: 'desc', page_size: '20' }).toString()
    return url
  },
  parse: body => papers(body, false),
}

/** Public keyword search in the successor's live paper index. */
export const papersWithCodeSearch: NativeFeedSearchRoute = {
  sourceName: 'Papers with Code', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL(CATALOG + 'search')
    url.search = new URLSearchParams({ q: query, mode: 'keyword', page_size: '20' }).toString()
    return url
  },
  parse: body => papers(body, false),
}

/** Read Markdown from the successor's paper reader when conversion exists. */
export const papersWithCodeDetail: NativeFeedDetailRoute = {
  sourceName: 'Papers with Code', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    if (!item.url) return undefined
    const page = URL.parse(item.url)
    const path = /^\/paper\/([^/]+)$/.exec(page?.pathname ?? '')?.[1]
    if (!page || page.origin !== PWC || page.username || page.password || page.search || page.hash || !path) return undefined
    const arxiv = ARXIV_ID.test(path)
    const numeric = PAPER_ID.test(path)
    if (!arxiv && !numeric) return undefined
    const expectedKey = `${arxiv ? 'arxiv' : 'paper'}:${path}`
    if (item.id !== expectedKey && !(PAPER_ID.test(item.id) && (arxiv || path === item.id))) return undefined
    return new URL(`${PWC}/api/v1/research/papers/${path}/read`)
  },
  parse(body) {
    const match = /^Title: [^\r\n]+\r?\n\r?\nURL Source: https?:\/\/[^\r\n]+\r?\n\r?\nMarkdown Content:\r?\n([\s\S]+)$/.exec(body)
    return match?.[1]?.trim() ? { text: match[1].trim(), format: 'text' } : undefined
  },
}
