/** Public repository searches and exact record-description lookups. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../input-routes.ts'
import { parseZenodo } from '../platform-batches/wave1/a15.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../public-api.ts'
import type { ParsedFeedItem } from '../types.ts'

const idPattern = /^[1-9]\d{0,14}$/
const zenodo = 'https://zenodo.org'
const figshare = 'https://figshare.com'
const figshareApi = 'https://api.figshare.com'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function visibleText(node: DefaultTreeAdapterTypes.Node): string {
  if ('value' in node) return node.value
  if (node.nodeName === 'script' || node.nodeName === 'style' || node.nodeName === 'template') return ''
  if ('attrs' in node && node.attrs.some(attr => attr.name === 'hidden' || (attr.name === 'aria-hidden' && attr.value === 'true'))) return ''
  return 'childNodes' in node ? node.childNodes.map(visibleText).join(' ') : ''
}

function description(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 128_000) return undefined
  return visibleText(parseFragment(value)).replace(/\s+/gu, ' ').trim() || undefined
}

function figshareRecord(value: unknown, includeInstitutions = false): { id: string; title: string; url: string } | undefined {
  const row = record(value)
  const id = String(row.id)
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  const url = typeof row.url_public_html === 'string' ? URL.parse(row.url_public_html) : undefined
  if (!idPattern.test(id) || !title || !url || url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash
    || (url.origin !== figshare && (!includeInstitutions || (!/^[a-z0-9-]{1,63}\.figshare\.com$/.test(url.hostname)
      && row.url_public_api !== `${figshareApi}/v2/articles/${id}`)))
    || !url.pathname.startsWith('/articles/') || !url.pathname.endsWith('/' + id)) return undefined
  return { id, title, url: url.href }
}

/** Current public records in one Figshare collection, newest publications first. */
export const figshareCollection: FeedInputAdapter = {
  input: 'repository', flows: ['F2'], format: 'json', fixedOrigin: figshareApi,
  resolve(input, flow) {
    if (flow !== 'F2' || !idPattern.test(input)) return undefined
    return new URL(`/v2/collections/${input}/articles?page=1&page_size=20&order=published_date&order_direction=desc`, figshareApi)
  },
  parse(body) {
    const rows: unknown = JSON.parse(body)
    if (!Array.isArray(rows) || rows.length > 20) throw new Error('Invalid Figshare collection records')
    return rows.map((value) => {
      const item = figshareRecord(value, true)
      const { published_date: publishedAt } = record(value)
      if (!item || typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt))) {
        throw new Error('Invalid Figshare collection record')
      }
      return { ...item, publishedAt }
    }).sort((left, right) => Date.parse(right.publishedAt) - Date.parse(left.publishedAt))
  },
}

/** Public articles across Figshare repositories in the API's descending views order. */
export const figsharePublicRanking: FeedInputAdapter = {
  input: 'channel', flows: ['F4'], format: 'json', fixedOrigin: figshareApi, accept: 'application/json',
  resolve(input, flow) {
    if (flow === 'F4' && input === 'all-public') {
      return new URL('/v2/articles?page=1&page_size=20&order=views&order_direction=desc', figshareApi)
    }
  },
  parse(body) {
    const rows: unknown = JSON.parse(body)
    const invalid = 'Invalid Figshare public article views ranking'
    if (!Array.isArray(rows) || !rows.length || rows.length > 20) throw new Error(invalid)
    const seen = new Set<string>()
    return rows.map((row, index) => {
      const item = figshareRecord(row, true)
      if (!item || seen.has(item.id)) throw new Error(invalid)
      seen.add(item.id)
      const date = record(row).published_date
      return {
        ...item, ...(typeof date === 'string' && { publishedAt: date }),
        summary: `#${index + 1} · Figshare public articles · ranked by views`,
      }
    })
  },
}

/** Server-side searches over Figshare public articles and Zenodo published records. */
export const repositoryNativeSearch: readonly NativeFeedSearchRoute[] = [
  {
    sourceName: 'Figshare', flow: 'F5', accept: 'application/json',
    resolve: () => new URL('/v2/articles/search', figshareApi),
    postJson: query => JSON.stringify({ search_for: query, limit: 20 }),
    parse(body) {
      const rows: unknown = JSON.parse(body)
      if (!Array.isArray(rows)) throw new Error('Invalid Figshare search')
      return rows.flatMap((value): ParsedFeedItem[] => {
        const item = figshareRecord(value)
        const row = record(value)
        return item ? [{ ...item, ...(typeof row.published_date === 'string' && { publishedAt: row.published_date }) }] : []
      })
    },
  },
  {
    sourceName: 'Zenodo', flow: 'F5', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
    resolve(query) {
      const url = new URL('/api/records', zenodo)
      url.search = new URLSearchParams({ q: query, size: '20' }).toString()
      return url
    },
    parse: parseZenodo,
  },
]

/** Public record descriptions bound to the identity retained by the collector. */
export const repositoryNativeDetail: readonly NativeFeedDetailRoute[] = [
  {
    sourceName: 'Figshare', coverage: 'summary', accept: 'application/json',
    resolve: item => idPattern.test(item.id) ? new URL('/v2/articles/' + item.id, figshareApi) : undefined,
    parse(body, item) {
      const row = record(JSON.parse(body))
      const article = figshareRecord(row, true)
      if (article?.id !== item.id || row.is_public !== true || row.status !== 'public') return undefined
      const legacy = `${figshare}/articles/article/${item.id}`
      if (item.url && item.url !== article.url && item.url !== legacy) return undefined
      const text = description(row.description)
      return text ? { text, format: 'text' } : undefined
    },
  },
  {
    sourceName: 'Zenodo', coverage: 'summary', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
    resolve: item => idPattern.test(item.id) ? new URL('/api/records/' + item.id, zenodo) : undefined,
    parse(body, item) {
      const row = record(JSON.parse(body))
      if (String(row.id) !== item.id || row.status !== 'published'
        || record(row.links).self !== new URL('/api/records/' + item.id, zenodo).href) return undefined
      const text = description(record(row.metadata).description)
      return text ? { text, format: 'text' } : undefined
    },
  },
]
