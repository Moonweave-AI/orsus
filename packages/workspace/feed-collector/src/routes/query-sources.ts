/** Topic-selected scholarly updates from public catalog APIs. */
import type { FeedInputAdapter } from '../input-routes.ts'
import type { ParsedFeedItem } from '../types.ts'

const ORIGIN = 'https://eutils.ncbi.nlm.nih.gov'

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

const pubmed: FeedInputAdapter = {
  input: 'query', flows: ['F5'], nativeSearch: ['F5'], format: 'json',
  maxRequests: 2,
  // The public E-utilities policy allows at most three requests per second without a key.
  requestIntervalMs: 350,
  resolve(input, flow) {
    if (flow !== 'F5' || !input) return undefined
    const url = new URL('/entrez/eutils/esearch.fcgi', ORIGIN)
    url.search = new URLSearchParams({ db: 'pubmed', term: input, sort: 'pub_date', retmode: 'json', retmax: '20', tool: 'cantilune' }).toString()
    return url
  },
  async read(url, get) {
    const search = fields(JSON.parse(await get(url)))
    const result = fields(search.esearchresult)
    if (search.error || result.ERROR || !Array.isArray(result.idlist)) throw new Error('Invalid PubMed search result')
    const ids = result.idlist
    if (ids.length > 20 || ids.some(id => typeof id !== 'string' || !/^\d+$/.test(id))) throw new Error('Invalid PubMed identifiers')
    if (!ids.length) return []
    const summary = new URL('/entrez/eutils/esummary.fcgi', ORIGIN)
    summary.search = new URLSearchParams({ db: 'pubmed', id: ids.join(','), retmode: 'json', tool: 'cantilune' }).toString()
    const response = fields(JSON.parse(await get(summary)))
    const entries = fields(response.result)
    if (response.error || !Array.isArray(entries.uids)) throw new Error('Invalid PubMed summary')
    return ids.flatMap((id: string): ParsedFeedItem[] => {
      const entry = fields(entries[id])
      if (entry.error || typeof entry.title !== 'string' || !entry.title.trim()) return []
      const title = entry.title.trim()
      const publishedAt = typeof entry.pubdate === 'string' ? entry.pubdate : undefined
      return [{ id, title, url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`, ...(publishedAt && { publishedAt }) }]
    })
  },
}

/** Public queries whose results contain the latest publications matching the selected topic. */
export const queryInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([['PubMed', pubmed]])
