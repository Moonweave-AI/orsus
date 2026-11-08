/** Ifanr's public site search with publisher-issued search-only configuration. */
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'

const IFANR = 'https://www.ifanr.com'
const SEARCH = 'https://search.ifanrusercontent.com'

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

const readSearch: LocalFeedReader = async ({ fetch, args }) => {
  const query = typeof args.query === 'string' ? args.query.normalize('NFKC').replace(/\s+/gu, ' ').trim() : ''
  if (!query || query.length > 200) throw new Error('Invalid Ifanr search query')
  const home = await fetch(IFANR)
  if (!home.ok) throw new Error(`Ifanr homepage returned HTTP ${home.status}`)
  const settings = /<script type="application\/json" id="ifanr-search-config"[^>]*>([^<]+)<\/script>/.exec(await home.text())?.[1]
  if (!settings) throw new Error('Ifanr public search configuration unavailable')
  const config = record(JSON.parse(settings))
  if (config?.endpoint !== SEARCH || typeof config.collection !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(config.collection)
    || typeof config.key !== 'string' || !/^[a-zA-Z0-9_+/=-]{1,256}$/.test(config.key)) {
    throw new Error('Invalid Ifanr public search configuration')
  }
  const url = new URL(`/collections/${config.collection}/documents/search`, SEARCH)
  url.search = new URLSearchParams({
    q: query, query_by: 'title,author,excerpt,content', query_by_weights: '8,4,3,1', num_typos: '0',
    prefix: 'false', drop_tokens_threshold: '0', sort_by: '_text_match:desc,pubTimestamp:desc',
    filter_by: 'category:!=[weizhizao,video,buzz,digest]', include_fields: 'ID,title,link,excerpt',
    highlight_fields: 'none', page: '1', per_page: '20',
  }).toString()
  const response = await fetch(url, { headers: { 'X-TYPESENSE-API-KEY': config.key } })
  if (!response.ok) throw new Error(`Ifanr search returned HTTP ${response.status}`)
  const data = record(await response.json())
  if (typeof data?.found !== 'number' || !Number.isSafeInteger(data.found) || data.found < 0
    || !Array.isArray(data.hits) || data.hits.length > 20 || data.hits.length > data.found) {
    throw new Error('Invalid Ifanr search results')
  }
  const items = new Map<string, { id: string; title: string; url: string }>()
  for (const hit of data.hits) {
    const doc = record(record(hit)?.document)
    const url = typeof doc?.link === 'string' ? URL.parse(doc.link) : undefined
    const title = typeof doc?.title === 'string' ? doc.title.trim() : ''
    const id = url && /^\/([1-9]\d{5,12})$/.exec(url.pathname)?.[1]
    if (!url || url.origin !== IFANR || url.username || url.password || !id || id !== String(doc?.ID) || !title) {
      throw new Error('Invalid Ifanr search item')
    }
    if (!items.has(id)) items.set(id, { id, title, url: `${IFANR}/${id}` })
  }
  return [...items.values()]
}

/** Reads the same public site search as the publisher's desktop search form. */
export const ifanrSearchFeed = defineFeedSource('爱范儿', IFANR, {}, {
  search: {
    flow: 'F5',
    command: {
      driver: 'local', browser: false, args: {}, networkOrigins: [IFANR, SEARCH], maxRequests: 2,
      parameters: [{ name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: '.{1,200}' }, read: readSearch,
    },
  },
})
