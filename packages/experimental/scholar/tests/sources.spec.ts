/** Recorded-response tests: every source's request URL, headers, and normalized records. */

import { afterEach, describe, expect, it } from 'vitest'
import { SCHOLAR_SOURCES, type ScholarSearchResult } from '../src/index.ts'
import { BASE_CONFIG, CONTACT, bootScholar, recorded, rejectedWith, reply, scripted, type BootedScholar } from './support/harness.ts'

let booted: BootedScholar | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

async function boot(route: (url: URL) => ReturnType<typeof recorded>): Promise<{ scholar: BootedScholar['scholar']; seen: ReturnType<typeof scripted>['seen'] }> {
  const script = scripted((_request, url) => route(url))
  booted = await bootScholar({ transport: script.transport })
  return { scholar: booted.scholar, seen: script.seen }
}

describe('OpenAlex', () => {
  it('searches with the polite-pool mailto and rebuilds abstracts from the inverted index', async () => {
    const { scholar, seen } = await boot(() => recorded('openalex-search.json'))
    const result = await scholar.search({ source: 'openalex', query: 'attention transformer', limit: 2 })

    expect(seen).toHaveLength(1)
    const { url, request } = seen[0]!
    expect(url.origin + url.pathname).toBe('https://api.openalex.org/works')
    expect(Object.fromEntries(url.searchParams)).toEqual({ search: 'attention transformer', 'per-page': '2', mailto: CONTACT })
    expect(request.headers['user-agent']).toBe(`cantilune-scholar/1 (mailto:${CONTACT})`)
    expect(request.allowedHosts).toEqual(['api.openalex.org'])
    expect(result.papers[0]).toEqual({
      source: 'openalex',
      id: 'W2963403868',
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer', 'Illia Polosukhin'],
      publishedAt: '2017-06-12',
      venue: 'arXiv (Cornell University)',
      doi: '10.48550/arxiv.1706.03762',
      arxivId: '1706.03762',
      pmid: undefined,
      abstract: 'The dominant sequence transduction models are based on complex recurrent networks. Attention models',
      url: 'https://openalex.org/W2963403868',
      openAccessUrl: 'https://arxiv.org/pdf/1706.03762',
      citationCount: 105000,
    })
    expect(result.papers[1]).toMatchObject({ id: 'W3000000001', title: 'An undated working paper', authors: [], pmid: '12345678', publishedAt: undefined, abstract: undefined })
  })

  it('looks up a work id or a DOI and refuses other identifiers', async () => {
    const { scholar, seen } = await boot(() => recorded('openalex-work.json'))

    await scholar.lookup({ source: 'openalex', id: 'W2963403868' })
    await scholar.lookup({ source: 'openalex', id: 'https://doi.org/10.48550/arXiv.1706.03762' })

    expect(seen.map(entry => entry.url.pathname)).toEqual(['/works/W2963403868', '/works/doi:10.48550/arxiv.1706.03762'])
    await rejectedWith(scholar.lookup({ source: 'openalex', id: 'not-an-id' }), 'SCHOLAR_INPUT_INVALID')
  })
})

describe('Semantic Scholar', () => {
  it('searches the Graph API and normalizes external ids', async () => {
    const { scholar, seen } = await boot(() => recorded('semantic-scholar-search.json'))
    const result = await scholar.search({ source: 'semantic-scholar', query: 'attention', limit: 2 })

    const { url } = seen[0]!
    expect(url.pathname).toBe('/graph/v1/paper/search')
    expect(url.searchParams.get('query')).toBe('attention')
    expect(url.searchParams.get('limit')).toBe('2')
    expect(url.searchParams.get('fields')).toContain('externalIds')
    expect(url.searchParams.has('mailto')).toBe(false)
    expect(result.papers[0]).toEqual({
      source: 'semantic-scholar',
      id: '204e3073870fae3d05bcbc2f6a8e263d9b72e776',
      title: 'Attention is All you Need',
      authors: ['Ashish Vaswani', 'Noam M. Shazeer'],
      publishedAt: '2017-06-12',
      venue: 'Neural Information Processing Systems',
      doi: '10.48550/arxiv.1706.03762',
      arxivId: '1706.03762',
      pmid: undefined,
      abstract: 'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks.',
      url: 'https://www.semanticscholar.org/paper/204e3073870fae3d05bcbc2f6a8e263d9b72e776',
      openAccessUrl: 'https://arxiv.org/pdf/1706.03762',
      citationCount: 98000,
    })
    expect(result.papers[1]).toMatchObject({ publishedAt: '2019', venue: undefined, abstract: undefined, doi: '10.18653/v1/n19-1423' })
  })

  it('looks up prefixed ids and refuses an unprefixed short id', async () => {
    const { scholar, seen } = await boot(() => recorded('semantic-scholar-paper.json'))

    const result = await scholar.lookup({ source: 'semantic-scholar', id: 'ARXIV:1706.03762' })

    expect(seen[0]!.url.pathname).toBe('/graph/v1/paper/ARXIV:1706.03762')
    expect(result.paper.arxivId).toBe('1706.03762')
    await rejectedWith(scholar.lookup({ source: 'semantic-scholar', id: '1706.03762' }), 'SCHOLAR_INPUT_INVALID')
  })

  it('reports an empty result list when the response has no data field', async () => {
    const { scholar } = await boot(() => reply(200, '{"total":0,"offset":0}'))
    expect((await scholar.search({ source: 'semantic-scholar', query: 'zzz' })).papers).toEqual([])
  })
})

describe('Crossref', () => {
  it('searches with mailto and strips JATS markup from abstracts', async () => {
    const { scholar, seen } = await boot(() => recorded('crossref-search.json'))
    const result = await scholar.search({ source: 'crossref', query: 'deep learning', limit: 2 })

    const { url } = seen[0]!
    expect(url.origin + url.pathname).toBe('https://api.crossref.org/works')
    expect(Object.fromEntries(url.searchParams)).toEqual({ query: 'deep learning', rows: '2', mailto: CONTACT })
    expect(result.papers[0]).toEqual({
      source: 'crossref',
      id: '10.1038/nature14539',
      title: 'Deep learning',
      authors: ['Yann LeCun', 'Yoshua Bengio', 'Geoffrey Hinton Lab', 'Curie', 'Madonna'],
      publishedAt: '2015-05-28',
      venue: 'Nature',
      doi: '10.1038/nature14539',
      arxivId: undefined,
      abstract: 'Deep learning allows computational models composed of multiple layers to learn representations.',
      url: 'https://doi.org/10.1038/nature14539',
      citationCount: 61000,
    })
    expect(result.papers[1]).toMatchObject({ title: '', authors: [], publishedAt: '2017', arxivId: '1706.03762' })
  })

  it('looks up a DOI in any written form and refuses text that holds no DOI', async () => {
    const { scholar, seen } = await boot(() => recorded('crossref-work.json'))

    const result = await scholar.lookup({ source: 'crossref', id: 'doi:10.1038/NATURE14539' })

    expect(seen[0]!.url.pathname).toBe('/works/10.1038/nature14539')
    expect(result.paper.publishedAt).toBe('2015-05')
    await rejectedWith(scholar.lookup({ source: 'crossref', id: 'W123' }), 'SCHOLAR_INPUT_INVALID')
  })
})

describe('arXiv', () => {
  it('searches the Atom API on export.arxiv.org with AND-joined terms', async () => {
    const { scholar, seen } = await boot(() => recorded('arxiv-search.xml'))
    const result = await scholar.search({ source: 'arxiv', query: 'attention  "transformer" (x)', limit: 2 })

    const { url, request } = seen[0]!
    expect(url.origin + url.pathname).toBe('https://export.arxiv.org/api/query')
    expect(url.searchParams.get('search_query')).toBe('all:attention AND all:transformer AND all:x')
    expect(url.searchParams.get('max_results')).toBe('2')
    expect(request.allowedHosts).toEqual(['export.arxiv.org', 'arxiv.org'])
    expect(result.papers[0]).toEqual({
      source: 'arxiv',
      id: '1706.03762',
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer'],
      publishedAt: '2017-06-12',
      venue: 'Advances in Neural Information Processing Systems 30 (2017)',
      doi: '10.48550/arxiv.1706.03762',
      arxivId: '1706.03762',
      abstract: 'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks.',
      url: 'https://arxiv.org/abs/1706.03762',
      openAccessUrl: 'http://arxiv.org/pdf/1706.03762v7',
    })
    expect(result.papers[1]).toMatchObject({ id: 'hep-th/9901001', openAccessUrl: 'https://arxiv.org/pdf/hep-th/9901001', doi: undefined })
  })

  it('looks up one id, reports an empty feed as not found, and surfaces API errors', async () => {
    let body = 'arxiv-entry.xml'
    const { scholar, seen } = await boot(() => recorded(body))

    expect((await scholar.lookup({ source: 'arxiv', id: '1706.03762v7' })).paper.title).toBe('Attention Is All You Need')
    expect(seen[0]!.url.searchParams.get('id_list')).toBe('1706.03762v7')

    body = 'arxiv-empty.xml'
    await rejectedWith(scholar.lookup({ source: 'arxiv', id: '1706.99999' }), 'SCHOLAR_NOT_FOUND')

    body = 'arxiv-error.xml'
    await rejectedWith(scholar.lookup({ source: 'arxiv', id: '1706.00001' }), 'SCHOLAR_RESPONSE_INVALID')
    await rejectedWith(scholar.lookup({ source: 'arxiv', id: 'attention' }), 'SCHOLAR_INPUT_INVALID')
    expect((await scholar.lookup({ source: 'arxiv', id: 'hep-th/9901001' }).catch(() => undefined))).toBeUndefined()
  })

  it('rejects a response that is not XML', async () => {
    const { scholar } = await boot(() => reply(200, '<feed><entry></feed>'))
    await rejectedWith(scholar.search({ source: 'arxiv', query: 'x' }), 'SCHOLAR_RESPONSE_INVALID')
  })

  it('rejects XML whose fields do not match the Atom feed', async () => {
    const { scholar } = await boot(() => reply(200, '<html><body>maintenance</body></html>'))
    await rejectedWith(scholar.search({ source: 'arxiv', query: 'x' }), 'SCHOLAR_RESPONSE_INVALID')
  })
})

describe('Europe PMC', () => {
  it('searches core results and picks the open-access full text', async () => {
    const { scholar, seen } = await boot(() => recorded('europe-pmc-search.json'))
    const result = await scholar.search({ source: 'europe-pmc', query: 'crispr', limit: 2 })

    const { url } = seen[0]!
    expect(url.origin + url.pathname).toBe('https://www.ebi.ac.uk/europepmc/webservices/rest/search')
    expect(Object.fromEntries(url.searchParams)).toEqual({ query: 'crispr', format: 'json', resultType: 'core', pageSize: '2', email: CONTACT })
    expect(result.papers[0]).toEqual({
      source: 'europe-pmc',
      id: 'MED:28410191',
      title: 'CRISPR-Cas9 genome editing in human cells',
      authors: ['Doe J', 'Roe R', 'Poe P'],
      publishedAt: '2017-04-13',
      venue: 'Cell',
      doi: '10.1016/j.cell.2017.03.023',
      pmid: '28410191',
      abstract: 'Background Genome editing with CRISPR is described.',
      url: 'https://europepmc.org/article/MED/28410191',
      openAccessUrl: 'https://europepmc.org/articles/PMC5000001?pdf=render',
      citationCount: 321,
    })
    expect(result.papers[1]).toMatchObject({ id: 'PPR:PPR100001', authors: [], publishedAt: undefined, openAccessUrl: undefined })
  })

  it('looks up SRC:ID or a bare PMID and reports a missing record', async () => {
    let body = 'europe-pmc-search.json'
    const { scholar, seen } = await boot(() => recorded(body))

    await scholar.lookup({ source: 'europe-pmc', id: 'PMC:PMC5000001' })
    await scholar.lookup({ source: 'europe-pmc', id: '28410191' })
    expect(seen.map(entry => entry.url.searchParams.get('query'))).toEqual(['EXT_ID:PMC5000001 AND SRC:PMC', 'EXT_ID:28410191 AND SRC:MED'])
    expect(seen.map(entry => entry.url.searchParams.get('pageSize'))).toEqual(['1', '1'])

    await rejectedWith(scholar.lookup({ source: 'europe-pmc', id: 'bad id!' }), 'SCHOLAR_INPUT_INVALID')
    body = 'empty-europe-pmc.json'
    const empty = scripted(() => reply(200, '{"resultList":{"result":[]}}'))
    booted = await bootScholar({ transport: empty.transport })
    await rejectedWith(booted.scholar.lookup({ source: 'europe-pmc', id: 'MED:1' }), 'SCHOLAR_NOT_FOUND')
  })

  it('exposes bare pmcid from pmcid fields and PMC-sourced records', async () => {
    const payload = JSON.stringify({
      resultList: {
        result: [
          { id: '28410191', source: 'MED', pmid: '28410191', pmcid: 'pmc5523008', doi: '10.1016/j.cell.2017.03.023', title: 'MED with PMCID' },
          { id: 'PMC5523009', source: 'PMC', title: 'PMC record without pmcid field' },
          { id: '12345', source: 'MED', pmcid: 'not-a-pmcid', title: 'MED with malformed pmcid' },
        ],
      },
    })
    const { scholar } = await boot(() => reply(200, payload))
    const { papers } = await scholar.search({ source: 'europe-pmc', query: 'pmcid-test', limit: 3 })
    expect(papers.map(paper => [paper.id, paper.pmcid])).toEqual([
      ['MED:28410191', 'PMC5523008'],
      ['PMC:PMC5523009', 'PMC5523009'],
      ['MED:12345', undefined],
    ])
  })
})

describe('PubMed', () => {
  it('runs esearch then esummary with tool and email parameters and skips records without a summary', async () => {
    const { scholar, seen } = await boot(url => recorded(url.pathname.endsWith('esearch.fcgi') ? 'pubmed-esearch.json' : 'pubmed-esummary.json'))
    const result = await scholar.search({ source: 'pubmed', query: 'crispr', limit: 2 })

    expect(seen.map(entry => entry.url.pathname)).toEqual(['/entrez/eutils/esearch.fcgi', '/entrez/eutils/esummary.fcgi'])
    expect(Object.fromEntries(seen[0]!.url.searchParams)).toEqual({ db: 'pubmed', term: 'crispr', retmax: '2', retmode: 'json', tool: 'cantilune-scholar', email: CONTACT })
    expect(seen[1]!.url.searchParams.get('id')).toBe('31452104,29301901')
    expect(result.papers).toHaveLength(2)
    expect(result.papers[0]).toEqual({
      source: 'pubmed',
      id: '31452104',
      title: 'Genome editing in plants',
      authors: ['Doe J', 'Roe R'],
      publishedAt: '2019-08-28',
      venue: 'Nature',
      doi: '10.1038/s41586-019-1000-0',
      pmid: '31452104',
      url: 'https://pubmed.ncbi.nlm.nih.gov/31452104/',
    })
    expect(result.papers[1]).toMatchObject({ publishedAt: '2018-01', venue: 'Sci Rep', doi: undefined })
  })

  it('makes no summary request when the search finds nothing', async () => {
    const { scholar, seen } = await boot(() => reply(200, '{"esearchresult":{"idlist":[]}}'))
    expect((await scholar.search({ source: 'pubmed', query: 'zzz' })).papers).toEqual([])
    expect(seen).toHaveLength(1)
  })

  it('looks up a PMID with esummary only, and refuses non-numeric ids and unknown records', async () => {
    let body = 'pubmed-esummary-single.json'
    const { scholar, seen } = await boot(() => recorded(body))

    expect((await scholar.lookup({ source: 'pubmed', id: '31452104' })).paper.publishedAt).toBe('2019')
    expect(seen).toHaveLength(1)
    await rejectedWith(scholar.lookup({ source: 'pubmed', id: 'PMC123' }), 'SCHOLAR_INPUT_INVALID')
    body = 'pubmed-esummary-empty.json'
    await rejectedWith(scholar.lookup({ source: 'pubmed', id: '1' }), 'SCHOLAR_NOT_FOUND')
  })
})

describe('OpenReview', () => {
  it('searches notes and skips notes without a title', async () => {
    const { scholar, seen } = await boot(() => recorded('openreview-search.json'))
    const result = await scholar.search({ source: 'openreview', query: 'mixture of experts', limit: 3 })

    const { url } = seen[0]!
    expect(url.origin + url.pathname).toBe('https://api2.openreview.net/notes/search')
    expect(Object.fromEntries(url.searchParams)).toEqual({ term: 'mixture of experts', content: 'all', source: 'all', limit: '3' })
    expect(result.papers).toHaveLength(3)
    expect(result.papers[0]).toEqual({
      source: 'openreview',
      id: '8e5XbH2rUw',
      title: 'Scaling Laws for Sparse Mixture of Experts',
      authors: ['Ada Lovelace', 'Alan Turing'],
      publishedAt: '2024-02-03',
      venue: 'ICLR 2024 poster',
      abstract: 'We study scaling of sparse models.',
      url: 'https://openreview.net/forum?id=8e5XbH2rUw',
      openAccessUrl: 'https://openreview.net/pdf?id=8e5XbH2rUw',
    })
    expect(result.papers[1]).toMatchObject({ id: 'Qq9NoPdf001', authors: [], publishedAt: '2023-11-14', openAccessUrl: undefined, url: 'https://openreview.net/forum?id=Qq9NoPdf001' })
    expect(result.papers[2]).toMatchObject({ id: 'Dd4Undated01', publishedAt: undefined })
  })

  it('looks up a note id, and refuses malformed ids and notes without a title', async () => {
    let body = 'openreview-note.json'
    const { scholar, seen } = await boot(() => reply(200, fixtureOf(body)))

    expect((await scholar.lookup({ source: 'openreview', id: '8e5XbH2rUw' })).paper.title).toBe('Scaling Laws for Sparse Mixture of Experts')
    expect(Object.fromEntries(seen[0]!.url.searchParams)).toEqual({ id: '8e5XbH2rUw' })
    await rejectedWith(scholar.lookup({ source: 'openreview', id: 'x' }), 'SCHOLAR_INPUT_INVALID')
    body = 'none'
    await rejectedWith(scholar.lookup({ source: 'openreview', id: 'Zk3Review01' }), 'SCHOLAR_NOT_FOUND')
    body = 'empty'
    await rejectedWith(scholar.lookup({ source: 'openreview', id: 'Zk3Review02' }), 'SCHOLAR_NOT_FOUND')
  })
})

function fixtureOf(name: string): string {
  if (name === 'none') return '{"notes":[{"id":"Zk3Review01","content":{}}]}'
  return name === 'empty' ? '{"notes":[]}' : new TextDecoder().decode(recorded(name).body)
}

describe('DBLP', () => {
  it('searches publications with one or many authors and venues', async () => {
    const { scholar, seen } = await boot(() => recorded('dblp-search.json'))
    const result = await scholar.search({ source: 'dblp', query: 'attention', limit: 3 })

    const { url } = seen[0]!
    expect(url.origin + url.pathname).toBe('https://dblp.org/search/publ/api')
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: 'attention', format: 'json', h: '3' })
    expect(result.papers[0]).toEqual({
      source: 'dblp',
      id: 'conf/nips/VaswaniSPUJGKP17',
      title: 'Attention is All you Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer'],
      publishedAt: '2017',
      venue: 'NIPS',
      doi: undefined,
      url: 'https://dblp.org/rec/conf/nips/VaswaniSPUJGKP17',
      openAccessUrl: 'https://proceedings.neurips.cc/paper/2017/hash/3f5ee243547dee91fbd053c1c4a845aa-Abstract.html',
    })
    expect(result.papers[1]).toMatchObject({ authors: ['Solo Author'], venue: 'J. Mach. Learn. Res., Another venue', doi: '10.5555/example.20', openAccessUrl: 'https://jmlr.org/a' })
    expect(result.papers[2]).toMatchObject({ authors: [], venue: undefined, publishedAt: undefined })
  })

  it('returns no records when the hit list is absent and offers no lookup', async () => {
    const { scholar } = await boot(() => recorded('dblp-empty.json'))
    expect((await scholar.search({ source: 'dblp', query: 'zzzz' })).papers).toEqual([])
    await rejectedWith(scholar.lookup({ source: 'dblp', id: 'conf/nips/X' }), 'SCHOLAR_OPERATION_UNSUPPORTED')
  })
})

describe('Hugging Face papers', () => {
  it('searches papers and keeps only the requested number', async () => {
    const { scholar, seen } = await boot(() => recorded('huggingface-search.json'))
    const result = await scholar.search({ source: 'huggingface', query: 'attention', limit: 1 })

    expect(seen[0]!.url.origin + seen[0]!.url.pathname).toBe('https://huggingface.co/api/papers/search')
    expect(seen[0]!.url.searchParams.get('q')).toBe('attention')
    expect(result.papers).toEqual([{
      source: 'huggingface',
      id: '1706.03762',
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer'],
      publishedAt: '2017-06-12',
      arxivId: '1706.03762',
      abstract: 'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks.',
      url: 'https://huggingface.co/papers/1706.03762',
      openAccessUrl: 'https://arxiv.org/pdf/1706.03762',
    }])
  })

  it('looks up an arXiv id and refuses other ids', async () => {
    const { scholar, seen } = await boot(() => recorded('huggingface-paper.json'))

    await scholar.lookup({ source: 'huggingface', id: '1706.03762' })

    expect(seen[0]!.url.pathname).toBe('/api/papers/1706.03762')
    await rejectedWith(scholar.lookup({ source: 'huggingface', id: 'attention' }), 'SCHOLAR_INPUT_INVALID')
  })

  it('lists the daily papers of a day and of today', async () => {
    const { scholar, seen } = await boot(() => recorded('huggingface-daily.json'))

    const named = await scholar.dailyPapers({ date: '2024-12-02', limit: 1 })
    const today = await scholar.dailyPapers({})

    expect(Object.fromEntries(seen[0]!.url.searchParams)).toEqual({ date: '2024-12-02', limit: '1' })
    expect(named.papers.map(paper => paper.id)).toEqual(['2412.00001'])
    expect(seen[1]!.url.searchParams.get('date')).toBe(new Date(booted!.clock.now()).toISOString().slice(0, 10))
    expect(today.papers).toHaveLength(2)
    await rejectedWith(scholar.dailyPapers({ date: '2024-13-45' }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.dailyPapers({ date: 'yesterday' }), 'SCHOLAR_INPUT_INVALID')
  })
})

describe('Unpaywall', () => {
  it('looks up a DOI with the contact email and lists usable locations', async () => {
    const { scholar, seen } = await boot(() => recorded('unpaywall.json'))
    const { openAccess } = await scholar.openAccess({ doi: 'https://doi.org/10.1038/NATURE14539' })

    const { url } = seen[0]!
    expect(url.origin + url.pathname).toBe('https://api.unpaywall.org/v2/10.1038/nature14539')
    expect(Object.fromEntries(url.searchParams)).toEqual({ email: CONTACT })
    expect(openAccess).toEqual({
      doi: '10.1038/nature14539',
      isOpenAccess: true,
      best: { url: 'https://hal.science/hal-01234567', pdfUrl: 'https://hal.science/hal-01234567/document', license: 'cc-by', version: 'acceptedVersion', hostType: 'repository' },
      locations: [
        { url: 'https://hal.science/hal-01234567', pdfUrl: 'https://hal.science/hal-01234567/document', license: 'cc-by', version: 'acceptedVersion', hostType: 'repository' },
        { url: 'https://example.org/direct.pdf', pdfUrl: 'https://example.org/direct.pdf', license: undefined, version: 'publishedVersion', hostType: 'publisher' },
      ],
    })
  })

  it('reports a closed DOI and refuses text that holds no DOI', async () => {
    const { scholar } = await boot(() => recorded('unpaywall-closed.json'))

    expect((await scholar.openAccess({ doi: '10.1000/closed' })).openAccess).toEqual({ doi: '10.1000/closed', isOpenAccess: false, best: undefined, locations: [] })
    await rejectedWith(scholar.openAccess({ doi: 'W123' }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(scholar.openAccess({ doi: ' ' }), 'SCHOLAR_INPUT_INVALID')
  })

  it('offers neither search nor lookup', async () => {
    const { scholar } = await boot(() => recorded('unpaywall.json'))
    await rejectedWith(scholar.search({ source: 'unpaywall', query: 'x' }), 'SCHOLAR_OPERATION_UNSUPPORTED')
    await rejectedWith(scholar.lookup({ source: 'unpaywall', id: '10.1/x' }), 'SCHOLAR_OPERATION_UNSUPPORTED')
  })
})

describe('response validation', () => {
  it('rejects non-JSON and mismatching JSON for every JSON source', async () => {
    const jsonSources = SCHOLAR_SOURCES.filter(source => source !== 'arxiv' && source !== 'unpaywall')
    for (const source of jsonSources) {
      const bad = scripted(() => reply(200, 'not json'))
      booted = await bootScholar({ transport: bad.transport })
      await rejectedWith(booted.scholar.search({ source, query: 'x' }), 'SCHOLAR_RESPONSE_INVALID')
      await booted.dispose()
      // Semantic Scholar omits `data` when nothing matches, so an object without it is an empty page.
      if (source === 'semantic-scholar') continue
      const wrong = scripted(() => reply(200, '{"unexpected":true}'))
      booted = await bootScholar({ transport: wrong.transport })
      await rejectedWith(booted.scholar.search({ source, query: 'x' }), 'SCHOLAR_RESPONSE_INVALID')
      await booted.dispose()
    }
    booted = undefined
  })

  it('exposes every source in canonical order through ctx.scholar.sources', async () => {
    booted = await bootScholar()
    expect(booted.scholar.sources).toEqual(SCHOLAR_SOURCES)
    expect(BASE_CONFIG.contact).toBe(CONTACT)
  })
})

export type { ScholarSearchResult }
