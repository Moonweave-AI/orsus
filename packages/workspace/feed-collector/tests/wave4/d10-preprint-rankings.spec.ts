/** Provider citation order and exact paper identity for public preprint rankings. */
import { expect, it } from 'vitest'
import { preprintCitationRankings, rxivIndexedSearch } from '../../src/platform-batches/wave4/d10-preprint-rankings.ts'
import { academicNativeDetail } from '../../src/platform-batches/wave4/d10-academic.ts'

function arxiv(id: string, cited_by_count: number, landing_page_url = `http://arxiv.org/abs/${id}`) {
  return {
    title: 'Paper ' + id, cited_by_count,
    primary_location: { id: 'pmh:oai:arXiv.org:' + id, landing_page_url, source: { id: 'https://openalex.org/S4306400194' } },
  }
}

it('retains OpenAlex citation order and validates each exact arXiv primary location', () => {
  const route = preprintCitationRankings.find(row => row.sourceName === 'arXiv')!
  expect(new URL(route.url).searchParams.get('sort')).toBe('cited_by_count:desc')
  expect(route.parse!(JSON.stringify({ results: [arxiv('1706.03762', 12000), arxiv('1409.1556', 900)] }))).toEqual([
    { id: '1706.03762', url: 'https://arxiv.org/abs/1706.03762', title: 'Paper 1706.03762', summary: '#1 · OpenAlex · 12,000 indexed citations' },
    { id: '1409.1556', url: 'https://arxiv.org/abs/1409.1556', title: 'Paper 1409.1556', summary: '#2 · OpenAlex · 900 indexed citations' },
  ])
  for (const results of [
    [arxiv('1706.03762', 5, 'https://example.org/abs/1706.03762')],
    [arxiv('1706.03762', 5, 'https://arxiv.org/abs/1409.1556')],
    [arxiv('1706.03762', 2), arxiv('1409.1556', 6)],
    [arxiv('1706.03762', 8), arxiv('1706.03762', 6)],
  ]) expect(() => route.parse!(JSON.stringify({ results }))).toThrow('Invalid OpenAlex preprint citation ranking')
})

function rxiv(publisher: string, doi: string, citedByCount: number) {
  return { source: 'PPR', title: 'Preprint ' + doi, doi, citedByCount, bookOrReportDetails: { publisher } }
}

function epmc(queryString: string, result: ReturnType<typeof rxiv>[]) {
  return JSON.stringify({ request: { queryString }, resultList: { result } })
}

it.each(['bioRxiv', 'medRxiv'])('binds ranked %s preprints to their own server and native detail', (source) => {
  const route = preprintCitationRankings.find(row => row.sourceName === source)!
  const native = academicNativeDetail.find(row => row.sourceName === source)!
  const query = new URL(route.url).searchParams.get('query')!
  expect(query).toBe(`SRC:PPR AND PUBLISHER:"${source}" sort_cited:y`)
  const doi = '10.1101/2026.01.03.621421'
  const row = rxiv(source, doi, 5)
  const [first] = route.parse!(epmc(query, [row]))
  expect(first?.summary).toBe('#1 · Europe PMC · 5 indexed citations')
  expect(native.resolve(first!, 'F4')?.href).toBe(`https://api.biorxiv.org/details/${source.toLowerCase()}/${doi}`)
  expect(() => route.parse!(epmc(query.replace('sort_cited:y', 'sort_date:y'), [row]))).toThrow('Invalid Europe PMC preprint response')
  expect(() => route.parse!(epmc(query, [rxiv('Other', doi, 5)]))).toThrow('Invalid Europe PMC preprint citation ranking')
})

it('keeps free text within a publisher-scoped Europe PMC title search', () => {
  const search = rxivIndexedSearch.find(row => row.sourceName === 'medRxiv')!
  const query = 'Models" OR PUBLISHER:"other'
  const scoped = search.resolve(query).searchParams.get('query')!
  expect(scoped).toBe('SRC:PPR AND PUBLISHER:"medRxiv" AND TITLE:"Models OR PUBLISHER: other"')
  expect(search.parse(epmc(scoped, [rxiv('bioRxiv', '10.1101/123456', 1)]), query)).toEqual([])
})
