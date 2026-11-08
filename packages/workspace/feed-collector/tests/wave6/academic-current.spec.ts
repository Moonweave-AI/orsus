/** Citation-index count refreshes preserve preprint identity and metric validation. */
import { expect, it, vi } from 'vitest'
import { recoveredDeveloperFeeds } from '../../src/platform-batches/wave4/d10-recovery.ts'
import { preprintCitationRankings } from '../../src/platform-batches/wave4/d10-preprint-rankings.ts'

const route = preprintCitationRankings.find(route => route.sourceName === 'bioRxiv')!
const query = new URL(route.url).searchParams.get('query')!
function payload(rows: object[]) {
  return JSON.stringify({ request: { queryString: query }, resultList: { result: rows } })
}
function preprint(doi: string, citedByCount: unknown, publisher = 'bioRxiv') {
  return { source: 'PPR', title: `Preprint ${doi}`, doi, citedByCount, bookOrReportDetails: { publisher } }
}

it('orders the native bioRxiv search page by returned citation counts when the search index lags', () => {
  const lower = preprint('10.1101/2021.08.15.456425', 220)
  const higher = preprint('10.1101/2021.07.09.450648', 223)
  expect(route.parse!(payload([lower, higher]))).toEqual([
    { id: higher.doi, title: higher.title, url: `https://www.biorxiv.org/content/${higher.doi}`, summary: '#1 · Europe PMC · 223 indexed citations' },
    { id: lower.doi, title: lower.title, url: `https://www.biorxiv.org/content/${lower.doi}`, summary: '#2 · Europe PMC · 220 indexed citations' },
  ])
})

it('still rejects invalid metrics, duplicates, wrong servers, and empty or out-of-scope responses', () => {
  const valid = preprint('10.1101/2021.08.15.456425', 220)
  for (const rows of [[], [valid, valid], [valid, preprint('10.1101/2021.07.09.450648', '223')],
    [preprint('10.1101/2021.07.09.450648', -1)], [preprint('10.1101/2021.07.09.450648', 223, 'medRxiv')]]) {
    expect(() => route.parse!(payload(rows))).toThrow('Invalid Europe PMC preprint citation ranking')
  }
  expect(() => route.parse!(payload([valid]).replace('sort_cited:y', 'sort_date:y'))).toThrow('Invalid Europe PMC preprint response')
})

it('preserves Semantic Scholar upstream quota failure after one request without substituting a dataset', async () => {
  const semantic = recoveredDeveloperFeeds.find(route => route.sourceName === 'Semantic Scholar')!
  if (!semantic.read) throw new Error('Missing Semantic Scholar reader')
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"message":"Too Many Requests","code":"429"}', { status: 429, headers: { 'retry-after': '60' } }))
  await expect(semantic.read.collect(fetcher)).rejects.toMatchObject({ status: 429 })
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [input] = fetcher.mock.calls[0]!
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  expect(url.origin).toBe('https://api.semanticscholar.org')
})
