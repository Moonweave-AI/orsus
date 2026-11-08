/** Topic-selected scholarly publication feeds. */
import type { FeedInputAdapter } from '../input-routes.ts'
import { crossrefDoiPattern, scholarApiRoutes } from './scholar-api.ts'

const crossrefParser = scholarApiRoutes.find(route => route.sourceName === 'Crossref')?.parse
if (!crossrefParser) throw new Error('Crossref feed parser is not registered')

const arxiv: FeedInputAdapter = {
  input: 'query', flows: ['F5'], nativeSearch: ['F5'], format: 'xml', fixedOrigin: 'https://export.arxiv.org', requestIntervalMs: 3_000,
  resolve(input, flow) {
    if (flow !== 'F5' || !input.trim()) return undefined
    const url = new URL('/api/query', 'https://export.arxiv.org')
    const exact = /^(?:id:)?(\d{4}\.\d{4,5}(?:v[1-9]\d{0,3})?)$/.exec(input.trim())?.[1]
    url.search = new URLSearchParams(exact ? { id_list: exact, max_results: '1' }
      : { search_query: `all:${input}`, sortBy: 'submittedDate', sortOrder: 'descending', max_results: '20' }).toString()
    return url
  },
}

const crossref: FeedInputAdapter = {
  input: 'query', flows: ['F5'], nativeSearch: ['F5'], format: 'json', fixedOrigin: 'https://api.crossref.org',
  parse: crossrefParser,
  resolve(input, flow) {
    if (flow !== 'F5' || !input.trim()) return undefined
    const doi = input.trim()
    if (crossrefDoiPattern.test(doi)) return new URL(`/works/${encodeURIComponent(doi)}`, 'https://api.crossref.org')
    const url = new URL('/works', 'https://api.crossref.org')
    url.search = new URLSearchParams({ query: input, sort: 'published', order: 'desc', rows: '10' }).toString()
    return url
  },
}

/** Public publication searches for a user-selected topic. */
export const researchInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([['arXiv', arxiv], ['Crossref', crossref]])
