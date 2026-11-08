/** Publisher order and exact retained identity for scholarly rankings. */
import { expect, it, vi } from 'vitest'
import { academicPublisherDetails, academicPublisherRankings } from '../../src/platform-batches/wave4/d10-academic-rankings.ts'
import { ccfCfpRanking } from '../../src/platform-batches/wave4/d10-cfp-rankings.ts'
import { routes } from '../../src/routes.ts'
import { figsharePublicRanking, repositoryNativeDetail } from '../../src/routes/repository-native.ts'

function pubMedList(firstId = '26') {
  const row = (id: string, label: string) => `<li class="full-docsum"><a href="/${id}/" data-ga-action="trending" data-ga-label="${label}">
  Paper ${id}</a><span class="docsum-pmid">${id}</span></li>`
  return `<div class="trending-list"><h2 class="title">Trending Articles</h2>
    <div class="description">PubMed records with recent increases in activity</div>
    <ul class="items-list">${row('26', firstId)}${row('17', '17')}</ul></div>`
}

it('collects PubMed Trending Articles in provider order and rejects a mismatched PMID or date-sorted list', () => {
  const route = academicPublisherRankings.find(value => value.sourceName === 'PubMed')!
  expect(route.parse!(pubMedList())).toEqual([
    { id: '26', title: 'Paper 26', url: 'https://pubmed.ncbi.nlm.nih.gov/26/', summary: '#1 · PubMed Trending Articles · recent increase in activity' },
    { id: '17', title: 'Paper 17', url: 'https://pubmed.ncbi.nlm.nih.gov/17/', summary: '#2 · PubMed Trending Articles · recent increase in activity' },
  ])
  expect(() => route.parse!(pubMedList('25'))).toThrow('Invalid PubMed Trending Articles list')
  expect(() => route.parse!(pubMedList().replace('Trending Articles', 'Latest Literature'))).toThrow('Invalid PubMed Trending Articles list')
})

function natureList(path = '/articles/d41586-026-03205-w') {
  return `<div><div><h2>Most viewed institution profiles</h2></div>
    <ol><li><a href="/nature-index/institution-outputs/test">Test Institution</a></li></ol></div>
    <div><div><h2>Most viewed news articles</h2></div>
    <p>The following Nature Index news articles have been the most viewed in the past 28 days.</p>
    <ol><li><a href="${path}">Medical Engineering | Nature</a></li>
    <li><a href="/nature-index/news/an-update">An Update</a></li></ol></div>`
}

it('preserves Nature Index news order and rejects links outside its publisher article paths', () => {
  const route = academicPublisherRankings.find(value => value.sourceName === 'Nature News')!
  expect(route.parse!(natureList()).map(row => [row.title, row.summary])).toEqual([
    ['Medical Engineering', '#1 · Nature Index · most viewed news in the past 28 days'],
    ['An Update', '#2 · Nature Index · most viewed news in the past 28 days'],
  ])
  expect(() => route.parse!(natureList('https://example.org/articles/d41586-026-03205-w')))
    .toThrow('Invalid Nature Index Most viewed news articles list')
  expect(() => route.parse!(natureList().replace('past 28 days', 'past year'))).toThrow('Invalid Nature Index Most viewed news articles list')
})

it('opens the exact retained PubMed abstract and retains the Desktop full-text preference', () => {
  const route = academicPublisherDetails.find(value => value.sourceName === 'PubMed')!
  const item = { id: '26', title: 'Paper', url: 'https://pubmed.ncbi.nlm.nih.gov/26/' }
  const doc = { id: item.id, passages: [{ infons: { type: 'title' }, text: 'Paper' }, { infons: { type: 'abstract' }, text: 'Abstract' }] }
  expect(route.desktopPreferred).toBe('anonymous')
  expect(route.resolve(item, 'F4')?.pathname).toBe('/research/bionlp/RESTful/pubmed.cgi/BioC_json/26/unicode')
  expect(route.resolve({ ...item, url: 'https://example.org/26/' }, 'F4')).toBeUndefined()
  expect(route.parse(JSON.stringify([{ documents: [doc] }]), item)).toEqual({ text: 'Abstract', format: 'text' })
  expect(route.parse(JSON.stringify([{ documents: [{ ...doc, id: '27' }] }]), item)).toBeUndefined()
})

it('uses only the Nature article summary attached to the exact canonical URL', () => {
  const route = academicPublisherDetails.find(value => value.sourceName === 'Nature News')!
  const id = '/nature-index/news/an-update'
  const item = { id, title: 'An Update', url: 'https://www.nature.com' + id }
  const summary = (url: string) => `<meta property="og:url" content="${url}"><meta property="og:description" content="Summary">`
  expect(route.resolve(item, 'F4')?.href).toBe(item.url)
  expect(route.parse(summary(item.url), item)).toEqual({ text: 'Summary', format: 'text' })
  expect(route.parse(summary(item.url + '-other'), item)).toBeUndefined()
  expect(route.resolve({ ...item, url: 'https://example.org' + id }, 'F4')).toBeUndefined()
})

it('orders upcoming CFPs by assigned CCF tier and leaves expired or unranked events out', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-06T07:00:00Z'))
  try {
    const venue = (id: string, ccf: string, timezone: string, deadline: string) => ({
      title: id.toUpperCase(), rank: { ccf }, confs: [{ id, year: 2027, link: 'https://example.org/' + id, timezone, timeline: [{ deadline }] }],
    })
    const upcoming = '2026-11-07 23:59:59'
    const input = [
      venue('b27', 'B', 'UTC', upcoming), venue('unranked27', 'N', 'UTC', upcoming),
      venue('past27', 'A', 'UTC', '2026-11-06 06:59:59'), venue('a27', 'A', 'UTC+0', upcoming),
      venue('pt27', 'A', 'PT', '2026-11-05 23:59:59'), venue('aoe27', 'A', 'AoE', '2026-11-05 23:59:59'),
      venue('tbd27', 'A', 'UTC', 'TBD'), venue('unknown27', 'A', 'Unknown', upcoming),
    ]
    expect(ccfCfpRanking.parse!(JSON.stringify(input)).map(row => row.id)).toEqual(['aoe27', 'pt27', 'a27', 'b27'])
    expect(() => ccfCfpRanking.parse!(JSON.stringify([input[3], input[3]]))).toThrow('Duplicate ranked CCFDDL conference edition')
  } finally {
    clock.mockRestore()
  }
})

it('validates the Semantic Scholar year, provider order, and document identity', async () => {
  const route = routes.find(value => value.sourceName === 'Semantic Scholar' && value.flow === 'F4')!
  const year = new Date().getUTCFullYear()
  const paper = (paperId: string, citationCount: number) => ({ paperId, title: 'Paper', citationCount, year })
  const rows = [paper('a'.repeat(40), 9), paper('b'.repeat(40), 4)]
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(requestUrl(input))
    expect(url.searchParams.get('query')).toBe('')
    expect(url.searchParams.get('year')).toBe(String(year))
    expect(url.searchParams.get('sort')).toBe('citationCount:desc')
    return Response.json({ total: 2, data: rows })
  })
  expect((await route.read!.collect(fetcher)).map(row => row.summary)).toEqual([
    `#1 · 9 cumulative citations · ${year} publication year`, `#2 · 4 cumulative citations · ${year} publication year`,
  ])
  for (const data of [[...rows].reverse(), [rows[0], rows[0]], [{ ...rows[0], year: year - 1 }]]) {
    const incorrect = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ total: 2, data }))
    await expect(route.read!.collect(incorrect)).rejects.toThrow('Invalid Semantic Scholar publication-year citation ranking')
  }
})

it('reports Zenodo views across all versions and rejects the same records in another order', () => {
  const route = routes.find(value => value.sourceName === 'Zenodo' && value.flow === 'F4')!
  const hit = (id: number, unique_views: number) => ({
    id, metadata: { title: 'Record' }, links: { self_html: `https://zenodo.org/records/${id}` },
    stats: { unique_views, version_unique_views: 0 },
  })
  const hits = [hit(4, 50), hit(2, 20)]
  const response = (rows: typeof hits) => JSON.stringify({ hits: { hits: rows } })
  expect(route.parse!(response(hits))[0]?.summary).toBe('#1 · 50 unique views across record versions · Zenodo Most viewed')
  expect(() => route.parse!(response([...hits].reverse()))).toThrow('Invalid Zenodo Most viewed records')
})

it('binds ranked Figshare institutional articles to a public API record and exact detail URL', () => {
  const url = 'https://repository.example.org/articles/dataset/example/56'
  const value = { id: 56, title: 'Public Dataset', url_public_html: url, url_public_api: 'https://api.figshare.com/v2/articles/56' }
  expect(figsharePublicRanking.resolve('all-public', 'F4')?.searchParams.get('order')).toBe('views')
  expect(figsharePublicRanking.resolve('https://example.org', 'F4')).toBeUndefined()
  const [item] = figsharePublicRanking.parse!(JSON.stringify([value]))
  expect(item).toMatchObject({ id: '56', url, summary: '#1 · Figshare public articles · ranked by views' })
  expect(() => figsharePublicRanking.parse!(JSON.stringify([{ ...value, url_public_api: 'https://api.figshare.com/v2/articles/55' }])))
    .toThrow('Invalid Figshare public article views ranking')
  const detail = repositoryNativeDetail.find(route => route.sourceName === 'Figshare')!
  const body = JSON.stringify({ ...value, is_public: true, status: 'public', description: '<p>Dataset description</p>' })
  expect(detail.parse(body, item!)).toEqual({ text: 'Dataset description', format: 'text' })
  expect(detail.parse(body, { ...item!, url: url.replace('/example/', '/another/') })).toBeUndefined()
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
