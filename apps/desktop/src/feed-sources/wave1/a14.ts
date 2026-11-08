/** Desktop session feeds for wave 1 group a14. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

const ieeeSearch = {
  queryText: '',
  highlight: false,
  returnFacets: ['ALL'],
  returnType: 'SEARCH',
  matchPubs: true,
  rowsPerPage: 20,
  pageNumber: 1,
}

const pubmedSearch = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=all%5Bsb%5D&reldate=7&datetype=edat&retmax=20&sort=pub_date&retmode=json&tool=cantilune'

/** Session-backed flows that have no fixed public document. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Gitee国际与中国', 'https://gitee.com', {
    F3: {
      site: 'gitee', name: 'search', args: { limit: 20 },
      input: { kind: 'query', argument: 'keyword', pattern: '[A-Za-z0-9\\u4e00-\\u9fff][A-Za-z0-9\\u4e00-\\u9fff ._+#-]{0,40}' },
      fields: { id: 'url', title: 'name', url: 'url' },
    },
    F4: { site: 'gitee', name: 'trending', args: { limit: 20 }, fields: { id: 'url', title: 'name', url: 'url' } },
  }),
  defineFeedSource('IEEE Xplore', 'https://ieeexplore.ieee.org', {
    F4: {
      driver: 'local', browser: false, args: { sort: 'popular' }, networkOrigins: ['https://ieeexplore.ieee.org'], maxRequests: 1,
      fields: { id: 'articleNumber', title: 'articleTitle', url: 'url', publishedAt: 'publicationYear' },
      read: readIeee,
    },
    F5: {
      driver: 'local', browser: false, args: { sort: 'newest' }, networkOrigins: ['https://ieeexplore.ieee.org'], maxRequests: 1,
      fields: { id: 'articleNumber', title: 'articleTitle', url: 'url', publishedAt: 'publicationYear' },
      read: readIeee,
    },
  }),
  defineFeedSource('PubMed', 'https://pubmed.ncbi.nlm.nih.gov', {
    F2: {
      site: 'pubmed', name: 'author', authentication: 'anonymous', args: { limit: 20, sort: 'date' },
      networkOrigins: ['https://eutils.ncbi.nlm.nih.gov'], maxRequests: 2,
      input: { kind: 'account', argument: 'name', pattern: '[A-Za-z\\u00C0-\\u024F\\u4e00-\\u9fff][A-Za-z0-9\\u00C0-\\u024F\\u4e00-\\u9fff .,\'-]{0,80}' },
      fields: { id: 'pmid', title: 'title', url: 'url', publishedAt: 'year' },
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://eutils.ncbi.nlm.nih.gov'], maxRequests: 2,
      fields: { id: 'pmid', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: readPubmedRecent,
    },
  }),
]

async function readIeee({ args, fetch }: { args: Readonly<Record<string, unknown>>; fetch: typeof globalThis.fetch }): Promise<unknown> {
  if (args.sort !== 'newest' && args.sort !== 'popular') throw new Error('Invalid IEEE Xplore sort')
  const response = await fetch('https://ieeexplore.ieee.org/rest/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', referer: 'https://ieeexplore.ieee.org/' },
    body: JSON.stringify({ ...ieeeSearch, sortType: args.sort }),
  })
  if (!response.ok) throw new Error(`IEEE Xplore returned HTTP ${response.status}`)
  const records = record(await response.json()).records
  if (!Array.isArray(records)) throw new Error('Invalid IEEE Xplore search')
  return records.flatMap((value) => {
    const article = record(value)
    const articleNumber = typeof article.articleNumber === 'number' && Number.isSafeInteger(article.articleNumber)
      ? String(article.articleNumber)
      : typeof article.articleNumber === 'string' ? article.articleNumber : ''
    const title = typeof article.articleTitle === 'string' ? article.articleTitle.trim() : ''
    if (!/^[0-9]{1,12}$/.test(articleNumber) || !title) return []
    const publicationYear = typeof article.publicationYear === 'string' || typeof article.publicationYear === 'number'
      ? String(article.publicationYear) : undefined
    return [{ articleNumber, articleTitle: title, url: `https://ieeexplore.ieee.org/document/${articleNumber}/`, ...(publicationYear && { publicationYear }) }]
  })
}

function pmid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]+$/.test(value)
}

async function readPubmedRecent({ fetch }: { fetch: typeof globalThis.fetch }): Promise<unknown> {
  const searchResponse = await fetch(pubmedSearch)
  if (!searchResponse.ok) throw new Error(`PubMed returned HTTP ${searchResponse.status}`)
  const search = record(await searchResponse.json())
  const result = record(search.esearchresult)
  if (search.error || result.ERROR || !Array.isArray(result.idlist)) throw new Error('Invalid PubMed search result')
  const ids = result.idlist.filter(pmid)
  if (ids.length !== result.idlist.length || ids.length > 20) throw new Error('Invalid PubMed identifiers')
  if (!ids.length) return []
  const summary = new URL('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi')
  summary.search = new URLSearchParams({ db: 'pubmed', id: ids.join(','), retmode: 'json', tool: 'cantilune' }).toString()
  const summaryResponse = await fetch(summary)
  if (!summaryResponse.ok) throw new Error(`PubMed returned HTTP ${summaryResponse.status}`)
  const response = record(await summaryResponse.json())
  const entries = record(response.result)
  if (response.error || !Array.isArray(entries.uids)) throw new Error('Invalid PubMed summary')
  return ids.flatMap((id) => {
    const entry = record(entries[id])
    if (entry.error || typeof entry.title !== 'string' || !entry.title.trim()) return []
    const publishedAt = typeof entry.pubdate === 'string' ? entry.pubdate : undefined
    return [{ pmid: id, title: entry.title.trim(), url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`, ...(publishedAt && { publishedAt }) }]
  })
}
