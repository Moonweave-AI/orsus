/** SSRN author updates and publisher-deposited Crossref metadata. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { XMLParser } from 'fast-xml-parser'
import { parseFragment } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { IndexedFeedDetailRoute, IndexedFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { crossrefAbstract } from './d10-public-detail.ts'
import { text } from './d11-html.ts'

const API = 'https://api.ssrn.com'
const PAPERS = 'https://papers.ssrn.com'
const SHORT = 'https://ssrn.com'
const ID = /^[1-9]\d{0,9}$/
const AUTHOR_FEED = /^\/content\/v1\/authors\/([1-9]\d{0,9})\/papers\/rss$/
const LONG_PROFILE = '/sol3/cf_dev/AbsByAuth.cfm'
const PAPER = '/sol3/papers.cfm'

function selectedAuthor(input: string): string | undefined {
  if (ID.test(input)) return input
  const url = URL.parse(input)
  if (!url || url.username || url.password || url.hash) return undefined
  if (url.origin === PAPERS && url.pathname === LONG_PROFILE && url.searchParams.size === 1) {
    const id = url.searchParams.get('per_id')
    return id && ID.test(id) ? id : undefined
  }
  if (url.search) return undefined
  if (url.origin === SHORT) return /^\/author=([1-9]\d{0,9})\/?$/.exec(url.pathname)?.[1]
  return [API, PAPERS].includes(url.origin) ? AUTHOR_FEED.exec(url.pathname)?.[1] : undefined
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function paperId(link: string | undefined): string | undefined {
  const url = link ? URL.parse(link) : null
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password) return undefined
  if (url.hostname === 'papers.ssrn.com' && url.pathname.toLowerCase() === PAPER) {
    const id = url.searchParams.get('abstract_id')
    return id && ID.test(id) ? id : undefined
  }
  if (url.hostname === 'ssrn.com' || url.hostname === 'www.ssrn.com') {
    return /^\/abstract=([1-9]\d{0,9})\/?$/.exec(url.pathname)?.[1]
  }
}

/**
 * Normalize the exact author channel supplied by SSRN.
 * @param body - Native RSS document.
 * @param url - Canonical SSRN feed URL for the selected author.
 * @returns Papers with their publisher identifiers in feed order.
 */
export function parseSsrnAuthorRss(body: string, url: URL): readonly ParsedFeedItem[] {
  const author = AUTHOR_FEED.exec(url.pathname)?.[1]
  if (!author || url.origin !== API || url.username || url.password || url.search || url.hash) throw new Error('Invalid SSRN author scope')
  const items = parseFeed(body, url.href)
  const parser = new XMLParser({ processEntities: false, parseTagValue: false })
  const data = object(parser.parse(body))
  const channel = object(object(data?.rss)?.channel)
  const title = typeof channel?.title === 'string' ? channel.title.trim().toLowerCase() : undefined
  if (title !== `ssrn rss for author with id ${author}`) throw new Error('Invalid SSRN author feed')
  const papers = new Map<string, ParsedFeedItem>()
  for (const item of items) {
    const id = paperId(item.url)
    if (!id) throw new Error('Invalid SSRN author paper')
    if (!papers.has(id)) papers.set(id, { ...item, id, url: `${PAPERS}${PAPER}?abstract_id=${id}` })
  }
  return [...papers.values()]
}

/**
 * Resolve a selected SSRN author to the provider’s canonical RSS endpoint.
 * @param input - Numeric SSRN author identifier, profile URL, or native RSS URL.
 * @returns Canonical RSS URL, or undefined for an unsupported selection.
 */
export function resolveSsrnAuthorRss(input: string): URL | undefined {
  const author = selectedAuthor(input)
  return author ? new URL(`/content/v1/authors/${author}/papers/rss`, API) : undefined
}

/** The selected author's exact SSRN RSS channel. */
export const ssrnAuthorUpdates: FeedInputAdapter = {
  input: 'account', flows: ['F5'], fixedOrigin: API, format: 'xml',
  resolve(input, flow) {
    return flow === 'F5' ? resolveSsrnAuthorRss(input) : undefined
  },
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'application/rss+xml, application/xml', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`SSRN author RSS returned HTTP ${response.status}`)
    return parseSsrnAuthorRss(await response.text(), url)
  },
}

const CROSSREF_PREFIX = 'https://api.crossref.org/prefixes/10.2139/works'
const SSRN_DOI = /^10\.2139\/ssrn\.([1-9]\d{0,9})$/i

function depositedSsrnId(value: Record<string, unknown> | undefined): string | undefined {
  const doi = typeof value?.DOI === 'string' ? SSRN_DOI.exec(value.DOI)?.[1] : undefined
  const resource = object(object(value?.resource)?.primary)?.URL
  return value?.type === 'posted-content' && doi && typeof resource === 'string' && paperId(resource) === doi ? doi : undefined
}

function ssrnPaperDoi(item: Pick<ParsedFeedItem, 'id' | 'url'>): string | undefined {
  const id = paperId(item.url)
  if (id && (item.id === id || paperId(item.id) === id)) return '10.2139/ssrn.' + id
}

function searchText(value: string): string {
  return value.normalize('NFKC').toLowerCase()
}

/** Find matching SSRN preprint titles in the publisher's Crossref deposits. */
export const ssrnCrossrefSearch: IndexedFeedSearchRoute = {
  sourceName: 'SSRN', flow: 'F5', indexProvider: 'crossref', accept: 'application/json',
  resolve(query) {
    const url = new URL(CROSSREF_PREFIX)
    url.search = new URLSearchParams({ 'query.bibliographic': query, filter: 'type:posted-content', rows: '20', select: 'DOI,title,resource,type' }).toString()
    return url
  },
  parse(body, query) {
    const items = object(object(JSON.parse(body))?.message)?.items
    if (!Array.isArray(items)) throw new Error('Invalid SSRN Crossref search')
    const terms = query ? searchText(query).match(/[\p{L}\p{N}]+/gu) : null
    if (!terms?.length) return []
    return items.flatMap((value): ParsedFeedItem[] => {
      const row = object(value)
      const id = depositedSsrnId(row)
      const title = Array.isArray(row?.title) && typeof row.title[0] === 'string' ? text(parseFragment(row.title[0])) : ''
      const candidate = searchText(title)
      return id && terms.every(term => candidate.includes(term))
        ? [{ id, title: title.slice(0, 512), url: `${PAPERS}${PAPER}?abstract_id=${id}` }] : []
    })
  },
}

/** Read the abstract deposited by SSRN for the retained paper's exact DOI. */
export const ssrnCrossrefDetail: IndexedFeedDetailRoute = {
  sourceName: 'SSRN', indexProvider: 'crossref', accept: 'application/json', coverage: 'summary',
  resolve(item, flow) {
    const doi = ssrnPaperDoi(item)
    return doi ? crossrefAbstract.resolve({ ...item, id: doi }, flow) : undefined
  },
  parse(body, item) {
    const doi = ssrnPaperDoi(item)
    const row = object(object(JSON.parse(body))?.message)
    const id = depositedSsrnId(row)
    if (doi && id && doi === '10.2139/ssrn.' + id) return crossrefAbstract.parse(body, { ...item, id: doi })
  },
}
