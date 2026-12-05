/** Literature-funnel operations: arXiv filters, OpenReview venues, Semantic Scholar authors and citations, and retrieval times. */

import { afterEach, describe, expect, it } from 'vitest'
import { AutoClock, bootScholar, recorded, rejectedWith, scripted, type BootedScholar } from './support/harness.ts'

let booted: BootedScholar | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

async function boot(route: (url: URL) => ReturnType<typeof recorded>, clock = new AutoClock()) {
  const script = scripted((_request, url) => route(url))
  booted = await bootScholar({ transport: script.transport, clock })
  return { scholar: booted.scholar, seen: script.seen, clock }
}

describe('arXiv filters', () => {
  it('builds a category, date window, and newest-first query', async () => {
    const { scholar, seen } = await boot(() => recorded('arxiv-search.xml'))

    await scholar.search({
      source: 'arxiv',
      query: 'attention',
      categories: ['cs.LG', ' hep-th ', 'cs.LG'],
      submittedAfter: '2024-03-01',
      submittedBefore: '2024-03-31',
      sort: 'submitted',
    })

    const params = Object.fromEntries(seen[0]!.url.searchParams)
    expect(params['search_query']).toBe('all:attention AND (cat:cs.LG OR cat:hep-th) AND submittedDate:[202403010000 TO 202403312359]')
    expect(params['sortBy']).toBe('submittedDate')
    expect(params['sortOrder']).toBe('descending')
  })

  it('lists a category without a query and leaves one end of a date window open', async () => {
    const { scholar, seen } = await boot(() => recorded('arxiv-search.xml'))

    await scholar.search({ source: 'arxiv', query: '', categories: ['cs.CL'] })
    await scholar.search({ source: 'arxiv', query: '', submittedAfter: '2025-01-01' })
    await scholar.search({ source: 'arxiv', query: '', submittedBefore: '2025-01-31', sort: 'relevance' })

    expect(seen.map(entry => entry.url.searchParams.get('search_query'))).toEqual([
      '(cat:cs.CL)',
      'submittedDate:[202501010000 TO 999912312359]',
      'submittedDate:[199101010000 TO 202501312359]',
    ])
    expect(seen[0]!.url.searchParams.has('sortBy')).toBe(false)
  })

  it('refuses filters on another source, bad categories, bad days, and an empty query without a filter', async () => {
    const { scholar, seen } = await boot(() => recorded('arxiv-search.xml'))

    await rejectedWith(scholar.search({ source: 'openalex', query: 'x', categories: ['cs.LG'] }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.search({ source: 'openalex', query: 'x', sort: 'submitted' }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.search({ source: 'arxiv', query: 'x', categories: ['cs LG'] }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.search({ source: 'arxiv', query: 'x', categories: [] }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.search({ source: 'arxiv', query: 'x', categories: [' '] }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.search({ source: 'arxiv', query: 'x', categories: Array.from({ length: 21 }, (_unused, index) => `cs.A${String.fromCharCode(65 + index)}`) }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.search({ source: 'arxiv', query: 'x', submittedAfter: '2024-02-31' }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.search({ source: 'arxiv', query: 'x', submittedAfter: '2024-03-02', submittedBefore: '2024-03-01' }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.search({ source: 'arxiv', query: ' ' }), 'SCHOLAR_INPUT_INVALID')
    expect(seen).toHaveLength(0)
  })

  it('caches each filter combination apart', async () => {
    const { scholar, seen } = await boot(() => recorded('arxiv-search.xml'))

    await scholar.search({ source: 'arxiv', query: 'x', categories: ['cs.LG'] })
    const again = await scholar.search({ source: 'arxiv', query: 'x', categories: ['cs.LG'] })
    await scholar.search({ source: 'arxiv', query: 'x', categories: ['cs.CL'] })
    await scholar.search({ source: 'arxiv', query: 'x', categories: ['cs.LG'], sort: 'submitted' })
    await scholar.search({ source: 'arxiv', query: 'x' })

    expect(again.cached).toBe(true)
    expect(seen).toHaveLength(4)
  })
})

describe('OpenReview venues', () => {
  it('lists the newest notes of a venue and skips notes without a title', async () => {
    const { scholar, seen } = await boot(() => recorded('openreview-search.json'))

    const result = await scholar.venuePapers({ venueId: ' ICLR.cc/2025/Conference ', limit: 3 })

    expect(Object.fromEntries(seen[0]!.url.searchParams)).toEqual({ 'content.venueid': 'ICLR.cc/2025/Conference', limit: '3', sort: 'pdate:desc' })
    expect(seen[0]!.url.pathname).toBe('/notes')
    expect(result).toMatchObject({ source: 'openreview', cached: false, excluded: 0 })
    expect(result.papers.map(paper => paper.id)).toEqual(['8e5XbH2rUw', 'Qq9NoPdf001', 'Dd4Undated01'])
  })

  it('applies the publication cutoff to the cached listing and refuses malformed venue ids', async () => {
    const { scholar, seen } = await boot(() => recorded('openreview-search.json'))

    const before = await scholar.venuePapers({ venueId: 'ICLR.cc/2025/Conference', publishedBefore: '2023-12-31' })
    const all = await scholar.venuePapers({ venueId: 'ICLR.cc/2025/Conference' })

    expect(before.papers.map(paper => paper.id)).toEqual(['Qq9NoPdf001'])
    expect(before.excluded).toBe(2)
    expect(all.cached).toBe(true)
    expect(seen).toHaveLength(1)
    await rejectedWith(scholar.venuePapers({ venueId: ' ' }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.venuePapers({ venueId: 'ICLR cc/2025' }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.venuePapers({ venueId: '../../x?y=1' }), 'SCHOLAR_INPUT_INVALID')
  })
})

describe('Semantic Scholar authors and citations', () => {
  it('lists the papers of an author', async () => {
    const { scholar, seen } = await boot(() => recorded('semantic-scholar-search.json'))

    const result = await scholar.authorPapers({ authorId: ' 1741101 ', limit: 2 })

    const { url } = seen[0]!
    expect(url.pathname).toBe('/graph/v1/author/1741101/papers')
    expect(url.searchParams.get('limit')).toBe('2')
    expect(url.searchParams.get('fields')).toContain('externalIds')
    expect(result.papers).toHaveLength(2)
    expect(result.papers[0]).toMatchObject({ source: 'semantic-scholar', title: 'Attention is All you Need' })
    await rejectedWith(scholar.authorPapers({ authorId: '' }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.authorPapers({ authorId: '12/../3' }), 'SCHOLAR_INPUT_INVALID')
  })

  it('lists the papers that cite a paper and skips edges without a resolved paper', async () => {
    const { scholar, seen } = await boot(() => recorded('semantic-scholar-citations.json'))

    const result = await scholar.citations({ paperId: 'ARXIV:1706.03762', limit: 5 })

    expect(seen[0]!.url.pathname).toBe('/graph/v1/paper/ARXIV:1706.03762/citations')
    expect(result.papers.map(paper => paper.title)).toEqual(['BERT: Pre-training of Deep Bidirectional Transformers', 'Sparse Transformers at Scale'])
    expect(result.papers[1]).toMatchObject({ publishedAt: '2025-01-22', arxivId: '2501.01234', citationCount: 3 })
  })

  it('lists the references of a paper and filters them by publication day', async () => {
    const { scholar, seen } = await boot(() => recorded('semantic-scholar-references.json'))

    const result = await scholar.citations({ paperId: 'ARXIV:1706.03762', direction: 'references', publishedBefore: '2019-12-31' })

    expect(seen[0]!.url.pathname).toBe('/graph/v1/paper/ARXIV:1706.03762/references')
    expect(result.papers.map(paper => paper.publishedAt)).toEqual(['2019-06-02'])
    const none = await scholar.citations({ paperId: 'ARXIV:1706.03762', direction: 'references', publishedBefore: '2018-12-31' })
    expect(none).toMatchObject({ papers: [], excluded: 1, cached: true })
  })

  it('keeps the directions of one paper apart in the cache and refuses malformed ids', async () => {
    const { scholar, seen } = await boot(() => recorded('semantic-scholar-references.json'))

    await scholar.citations({ paperId: 'ARXIV:1706.03762' })
    await scholar.citations({ paperId: 'ARXIV:1706.03762', direction: 'references' })

    expect(seen).toHaveLength(2)
    await rejectedWith(scholar.citations({ paperId: ' ' }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.citations({ paperId: '1706.03762' }), 'SCHOLAR_INPUT_INVALID')
  })

  it('refuses the listings of a source that is not enabled', async () => {
    const script = scripted(() => recorded('semantic-scholar-search.json'))
    booted = await bootScholar({ transport: script.transport, config: { contact: 'x@example.invalid', enabledSources: ['openalex'] } })

    await rejectedWith(booted.scholar.authorPapers({ authorId: '1' }), 'SCHOLAR_SOURCE_DISABLED')
    await rejectedWith(booted.scholar.citations({ paperId: 'ARXIV:1706.03762' }), 'SCHOLAR_SOURCE_DISABLED')
    await rejectedWith(booted.scholar.venuePapers({ venueId: 'ICLR.cc/2025/Conference' }), 'SCHOLAR_SOURCE_DISABLED')
  })
})

describe('retrieval time', () => {
  it('reports the time of the call for a fresh result and the storage time for a cache hit', async () => {
    const { scholar, clock } = await boot(() => recorded('openalex-search.json'))
    const stored = clock.now().toISOString()

    const fresh = await scholar.search({ source: 'openalex', query: 'x' })
    clock.advance(3_600_000)
    const hit = await scholar.search({ source: 'openalex', query: 'x' })

    expect(fresh).toMatchObject({ cached: false, retrievedAt: stored })
    expect(hit).toMatchObject({ cached: true, retrievedAt: stored })
  })

  it('carries the time on lookups, open-access results, and daily lists, fresh and cached', async () => {
    const { scholar, clock } = await boot((url) => {
      if (url.hostname === 'api.unpaywall.org') return recorded('unpaywall.json')
      return url.hostname === 'huggingface.co' ? recorded('huggingface-daily.json') : recorded('openalex-work.json')
    })
    const stored = clock.now().toISOString()

    const lookup = await scholar.lookup({ source: 'openalex', id: 'W2741809807' })
    const openAccess = await scholar.openAccess({ doi: '10.1000/example' })
    const daily = await scholar.dailyPapers({ date: '2025-01-02' })
    clock.advance(60_000)
    const later = await scholar.lookup({ source: 'openalex', id: 'W2741809807' })
    const laterAccess = await scholar.openAccess({ doi: '10.1000/example' })
    const laterDaily = await scholar.dailyPapers({ date: '2025-01-02' })

    expect([lookup.retrievedAt, openAccess.retrievedAt, daily.retrievedAt]).toEqual([stored, stored, stored])
    expect([later.cached, laterAccess.cached, laterDaily.cached]).toEqual([true, true, true])
    expect([later.retrievedAt, laterAccess.retrievedAt, laterDaily.retrievedAt]).toEqual([stored, stored, stored])
  })
})
