/** Citation rankings of source-matched preprints from public external indexes. */
import type { NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ARXIV = 'https://arxiv.org'
const OPENALEX_ARXIV = 'S4306400194'
const EUROPE_PMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search'
const PREPRINT_DOI = /^10\.(?:1101|64898)\/(?:\d{4}\.\d{2}\.\d{2}\.)?\d{5,10}$/
type Rxiv = 'bioRxiv' | 'medRxiv'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function string(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function ranked(
  rows: readonly unknown[], index: string,
  entry: (value: Record<string, unknown>) => { item: ParsedFeedItem; citations: unknown } | undefined,
): readonly ParsedFeedItem[] {
  const invalid = `Invalid ${index} preprint citation ranking`
  if (!rows.length || rows.length > 20) throw new Error(invalid)
  const ids = new Set<string>()
  let previous = Number.POSITIVE_INFINITY
  return rows.map((row, position) => {
    const parsed = entry(record(row))
    const count = parsed?.citations
    if (!parsed || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0
      || count > previous || ids.has(parsed.item.id)) throw new Error(invalid)
    ids.add(parsed.item.id)
    previous = count
    return {
      ...parsed.item,
      summary: `#${position + 1} · ${index} · ${count.toLocaleString('en-US')} indexed citations`,
    }
  })
}

function arxivRanking(body: string): readonly ParsedFeedItem[] {
  const rows = record(JSON.parse(body)).results
  if (!Array.isArray(rows)) throw new Error('Invalid OpenAlex preprint citation ranking')
  return ranked(rows, 'OpenAlex', (row) => {
    const location = record(row.primary_location)
    const url = URL.parse(string(location.landing_page_url))
    const id = url && /^\/abs\/(\d{4}\.\d{4,5})$/.exec(url.pathname)?.[1]
    const title = string(row.title)
    if (!url || !id || !['http:', 'https:'].includes(url.protocol) || url.host !== 'arxiv.org'
      || url.username || url.password || url.hash || url.search || !title
      || location.id !== `pmh:oai:arXiv.org:${id}`
      || record(location.source).id !== `https://openalex.org/${OPENALEX_ARXIV}`) return undefined
    return { item: { id, title: title.slice(0, 512), url: `${ARXIV}/abs/${id}` }, citations: row.cited_by_count }
  })
}

function epmcUrl(query: string): URL {
  const url = new URL(EUROPE_PMC)
  url.search = new URLSearchParams({ query, format: 'json', pageSize: '20' }).toString()
  return url
}

function epmcScope(source: Rxiv): string {
  return `SRC:PPR AND PUBLISHER:"${source}"`
}

function epmcRows(body: string, query: string): readonly unknown[] {
  const payload = record(JSON.parse(body))
  const rows = record(payload.resultList).result
  if (!Array.isArray(rows) || record(payload.request).queryString !== query) throw new Error('Invalid Europe PMC preprint response')
  return rows
}

function epmcItem(row: Record<string, unknown>, source: Rxiv): ParsedFeedItem | undefined {
  const id = string(row.doi)
  const title = string(row.title)
  if (row.source !== 'PPR' || record(row.bookOrReportDetails).publisher !== source
    || !PREPRINT_DOI.test(id) || !title) return undefined
  return { id, title: title.slice(0, 512), url: `https://www.${source.toLowerCase()}.org/content/${id}` }
}

function epmcRanking(sourceName: Rxiv): FeedRoute {
  const query = epmcScope(sourceName) + ' sort_cited:y'
  return {
    sourceName, flow: 'F4', url: epmcUrl(query).href,
    parse(body) {
      const rows = epmcRows(body, query)
      // Europe PMC's search order can lag the citation counts returned with the same result page.
      const ordered = sourceName === 'bioRxiv' ? [...rows].sort((left, right) => {
        const a = record(left).citedByCount
        const b = record(right).citedByCount
        return typeof a === 'number' && typeof b === 'number' ? b - a : 0
      }) : rows
      return ranked(ordered, 'Europe PMC', (row) => {
        const item = epmcItem(row, sourceName)
        return item && { item, citations: row.citedByCount }
      })
    },
  }
}

function epmcTitleQuery(source: Rxiv, title: string): string {
  return epmcScope(source) + ` AND TITLE:"${title.replace(/[\\"]/g, ' ').replace(/\s+/g, ' ').trim()}"`
}

function epmcSearch(sourceName: Rxiv): NativeFeedSearchRoute {
  return {
    sourceName, flow: 'F4', accept: 'application/json',
    resolve(query) { return epmcUrl(epmcTitleQuery(sourceName, query)) },
    parse(body, query) {
      if (!query) throw new Error('Missing Europe PMC preprint title query')
      return epmcRows(body, epmcTitleQuery(sourceName, query)).flatMap(value => epmcItem(record(value), sourceName) ?? [])
    },
  }
}

/** Cumulative citations from OpenAlex for arXiv and Europe PMC for bioRxiv and medRxiv. */
export const preprintCitationRankings: readonly FeedRoute[] = [
  {
    sourceName: 'arXiv', flow: 'F4',
    url: 'https://api.openalex.org/works?' + new URLSearchParams({
      filter: `primary_location.source.id:${OPENALEX_ARXIV},type:preprint`,
      sort: 'cited_by_count:desc', 'per-page': '20', select: 'title,cited_by_count,primary_location',
    }).toString(),
    parse: arxivRanking,
  },
  epmcRanking('bioRxiv'),
  epmcRanking('medRxiv'),
]

/** Phrase searches in Europe PMC restricted to the originating preprint server. */
export const rxivIndexedSearch: readonly NativeFeedSearchRoute[] = [epmcSearch('bioRxiv'), epmcSearch('medRxiv')]
