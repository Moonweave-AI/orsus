/** Literature funnel extraction routes: the arXiv source archive comes before every PDF route, and each failure is typed. */

import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { Config, resolveLiteratureSpec, type ConfigInput } from '../src/literature/config.ts'
import { LiteratureError } from '../src/literature/errors.ts'
import { extractPaper, type ExtractionPorts } from '../src/literature/extract.ts'
import { candidateFromScholar } from '../src/literature/poll.ts'
import type { ExtractedPaper } from '../src/literature/types.ts'
import { europePmc } from '../src/sources/europe-pmc.ts'
import { zoteroItemKey } from '../src/zotero/ids.ts'
import type { ZoteroItem, ZoteroItemsResult } from '../src/zotero/types.ts'
import { BASE_CONFIG, ScholarFake, WebFake, fixtureText, pdfExtractor, rsaArchive, rsaCandidate, scholarFailure } from './support/literature-harness.ts'

const PDF_PAPER: ExtractedPaper = {
  format: 'pdf', abstract: 'Parsed from a PDF.', contentHash: 'c'.repeat(64),
  sections: [{ title: 'Results', page: 3, text: 'Accuracy rises 5% on the benchmark.' }], equations: [], floats: [{ label: 'Table 2', caption: 'Accuracy 5%.', page: 4 }],
}

function spec(extra: ConfigInput = {}) {
  return resolveLiteratureSpec(Config({ ...BASE_CONFIG, ...extra }))
}

function setup(config: ConfigInput = {}) {
  const scholar = new ScholarFake()
  const web = new WebFake()
  const signal = new AbortController().signal
  const ports = (extra: Partial<ExtractionPorts> = {}): ExtractionPorts => ({ scholar: scholar.service, web: web.service, ...extra })
  return { scholar, web, signal, ports, spec: spec(config) }
}

async function codeOf(run: Promise<unknown>): Promise<LiteratureError> {
  const error = await run.then(() => undefined, (caught: unknown) => caught)
  if (!(error instanceof LiteratureError)) throw new Error(`expected a LiteratureError, got ${String(error)}`)
  return error
}

function zoteroItem(extra: Partial<ZoteroItem>): ZoteroItem {
  return { key: zoteroItemKey('KAAA2222'), version: 1, itemType: 'journalArticle', creators: [], tags: [], collections: [], ...extra }
}

function zoteroResult(items: ZoteroItem[]): ZoteroItemsResult {
  return { items, total: items.length, version: 1, truncated: false }
}

describe('unpaywall locations', () => {
  it('falls back to another location when the best one has no PDF', async () => {
    const t = setup({ extractionOrder: ['unpaywall'] })
    t.scholar.service.openAccess = () => Promise.resolve({
      openAccess: {
        doi: '10.1234/rsa', isOpenAccess: true, best: { url: 'https://repo.example.invalid/landing' },
        locations: [{ url: 'https://repo.example.invalid/a' }, { url: 'https://repo.example.invalid/b', pdfUrl: 'https://repo.example.invalid/b.pdf' }],
      },
      cached: false, retrievedAt: '2026-12-05T00:00:00.000Z',
    })
    const pdf = pdfExtractor(PDF_PAPER)
    await extractPaper(t.ports({ pdf }), t.spec, rsaCandidate({ doi: '10.1234/rsa' }), t.signal)
    expect(pdf.urls).toEqual(['unpaywall:https://repo.example.invalid/b.pdf'])
  })
})

describe('route order', () => {
  it('prefers the arXiv source archive over a PDF when both exist', async () => {
    const t = setup()
    t.scholar.archive$ = rsaArchive()
    t.scholar.openAccess$ = { pdfUrl: 'https://repo.example.invalid/paper.pdf' }
    const pdf = pdfExtractor(PDF_PAPER)
    const found = await extractPaper(t.ports({ pdf }), t.spec, rsaCandidate({ doi: '10.1234/rsa' }), t.signal)
    expect(found.route).toBe('arxiv-source')
    expect(found.paper.format).toBe('tex')
    expect(t.scholar.calls).toEqual(['archive:2412.00001'])
    expect(pdf.urls).toEqual([])
  })

  it('falls back to the open-access PDF when the submission has no TeX source', async () => {
    const t = setup()
    t.scholar.archive$ = gzipSync('%PDF-1.7 not TeX')
    t.scholar.openAccess$ = { pdfUrl: 'https://repo.example.invalid/paper.pdf' }
    const pdf = pdfExtractor(PDF_PAPER)
    const found = await extractPaper(t.ports({ pdf }), t.spec, rsaCandidate({ doi: '10.1234/rsa' }), t.signal)
    expect(found).toEqual({ route: 'unpaywall', paper: PDF_PAPER })
    expect(pdf.urls).toEqual(['unpaywall:https://repo.example.invalid/paper.pdf'])
  })

  it('follows a configured order', async () => {
    const t = setup({ extractionOrder: ['europe-pmc', 'arxiv-source'] })
    t.scholar.search$['europe-pmc'] = [{ source: 'europe-pmc', id: 'PMC123', title: 't', authors: [] }]
    t.scholar.archive$ = rsaArchive()
    t.web.text('https://www.ebi.ac.uk/europepmc/webservices/rest/PMC123/fullTextXML', fixtureText('europe-pmc-fulltext.xml'))
    const found = await extractPaper(t.ports(), t.spec, rsaCandidate({ doi: '10.1234/rsa' }), t.signal)
    expect(found.route).toBe('europe-pmc')
    expect(found.paper.format).toBe('jats')
    expect(t.scholar.calls).toEqual(['search:europe-pmc:DOI:"10.1234/rsa":'])
  })
})

describe('failures', () => {
  it('lists each failed route when no route yields text', async () => {
    const t = setup()
    t.scholar.archive$ = scholarFailure('SCHOLAR_NOT_FOUND')
    t.scholar.openAccess$ = { pdfUrl: 'https://repo.example.invalid/paper.pdf' }
    const error = await codeOf(extractPaper(t.ports(), t.spec, rsaCandidate({ doi: '10.1234/rsa' }), t.signal))
    expect(error.code).toBe('LITERATURE_NO_FULL_TEXT')
    expect(error.message).toBe('every extraction route failed (arxiv-source:SCHOLAR_NOT_FOUND, unpaywall:LITERATURE_EXTRACTOR_UNAVAILABLE)')
  })

  it('records a missing PDF location, a refused extractor, and a missing archive', async () => {
    const t = setup()
    t.scholar.archive$ = new Error('plain failure')
    const error = await codeOf(extractPaper(t.ports({ pdf: pdfExtractor(new LiteratureError('x', 'LITERATURE_FETCH_FAILED')) }), t.spec, rsaCandidate({ doi: '10.1/x' }), t.signal))
    expect(error.message).toBe('every extraction route failed (arxiv-source:UNKNOWN, unpaywall:LITERATURE_NO_FULL_TEXT)')
  })

  it('says so when no route applies to the paper', async () => {
    const t = setup()
    const error = await codeOf(extractPaper(t.ports(), t.spec, rsaCandidate({ arxivId: undefined, doi: undefined }), t.signal))
    expect(error.message).toBe('no extraction route applies to the paper')
  })

  it('rethrows an abort instead of trying the next route', async () => {
    const t = setup()
    const controller = new AbortController()
    t.scholar.archive$ = rsaArchive()
    t.scholar.service.arxivSource = () => {
      controller.abort(new Error('stop'))
      return Promise.reject(new Error('aborted'))
    }
    await expect(extractPaper(t.ports(), t.spec, rsaCandidate({ doi: '10.1/x' }), controller.signal)).rejects.toThrow('aborted')
    expect(t.scholar.calls).toEqual([])
  })
})

describe('Europe PMC route', () => {
  const candidate = rsaCandidate({ arxivId: undefined, doi: '10.1234/panel.2026.9', origin: 'europe-pmc', id: 'PMC42' })
  const url = 'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC42/fullTextXML'
  const only = { extractionOrder: ['europe-pmc'] } satisfies ConfigInput

  it('reads the full text of a PMCID the record already names', async () => {
    const t = setup(only)
    t.web.text(url, fixtureText('europe-pmc-fulltext.xml'))
    const found = await extractPaper(t.ports(), t.spec, candidate, t.signal)
    expect(found.paper.sections.map(section => section.title)).toContain('Results')
    expect(t.scholar.calls).toEqual([])
  })

  it.each([
    ['a non-success status', () => (t: ReturnType<typeof setup>) => { t.web.text(url, '', 404) }, 'europe-pmc:LITERATURE_FETCH_FAILED'],
    ['a truncated body', () => (t: ReturnType<typeof setup>) => { t.web.text(url, '<article/>', 200, true) }, 'europe-pmc:LITERATURE_FETCH_FAILED'],
    ['an oversized body', () => (t: ReturnType<typeof setup>) => { t.web.text(url, 'x'.repeat(30)) }, 'europe-pmc:LITERATURE_FETCH_FAILED'],
    ['a failing fetch service', () => (t: ReturnType<typeof setup>) => t.web.answers.set(url, new Error('refused')), 'europe-pmc:LITERATURE_FETCH_FAILED'],
    ['markup without a body', () => (t: ReturnType<typeof setup>) => { t.web.text(url, '<article/>') }, 'europe-pmc:LITERATURE_FETCH_FAILED'],
  ])('fails loudly on %s', async (_name, arrange, message) => {
    const t = setup({ ...only, maxFullTextChars: 20 })
    arrange()(t)
    const error = await codeOf(extractPaper(t.ports(), t.spec, candidate, t.signal))
    expect(error.message).toContain(message)
  })

  it('skips the route when the DOI maps to no PMCID or the paper has no DOI', async () => {
    const t = setup(only)
    const noPmc = rsaCandidate({ arxivId: undefined, doi: '10.1/none' })
    expect((await codeOf(extractPaper(t.ports(), t.spec, noPmc, t.signal))).message).toBe('no extraction route applies to the paper')
    t.scholar.search$['europe-pmc'] = [{ source: 'europe-pmc', id: 'MED:999', title: 't', authors: [] }]
    expect((await codeOf(extractPaper(t.ports(), t.spec, noPmc, t.signal))).message).toBe('no extraction route applies to the paper')
    expect((await codeOf(extractPaper(t.ports(), t.spec, rsaCandidate({ arxivId: undefined }), t.signal))).message).toBe('no extraction route applies to the paper')
  })

  it('resolves bare PMCIDs from real europePmc adapter outputs for PMC and MED records', async () => {
    const t = setup(only)
    const adapterPapers = await europePmc.search!(
      {
        contact: 'research@example.invalid',
        getText: () => Promise.resolve(JSON.stringify({
          resultList: {
            result: [
              { id: 'PMC5523008', source: 'PMC', title: 'PMC direct hit' },
              { id: '28410191', source: 'MED', pmid: '28410191', pmcid: 'PMC5523009', doi: '10.1016/j.cell.2017.03.023', title: 'MED with PMCID' },
              {
                id: '28410192', source: 'MED', pmid: '28410192', doi: '10.1016/j.cell.2017.03.024', title: 'MED with OA URL only',
                fullTextUrlList: { fullTextUrl: [{ availability: 'Open access', url: 'https://europepmc.org/articles/PMC5000001?pdf=render' }] },
              },
            ],
          },
        })),
      },
      'test',
      3,
      {},
    )
    const [pmcPaper, medPaper, urlOnlyPaper] = adapterPapers
    expect(pmcPaper!.id).toBe('PMC:PMC5523008')
    expect(medPaper!.id).toBe('MED:28410191')
    expect(urlOnlyPaper!.id).toBe('MED:28410192')

    const xml = fixtureText('europe-pmc-fulltext.xml')
    t.web.text('https://www.ebi.ac.uk/europepmc/webservices/rest/PMC5523008/fullTextXML', xml)
    t.web.text('https://www.ebi.ac.uk/europepmc/webservices/rest/PMC5523009/fullTextXML', xml)
    t.web.text('https://www.ebi.ac.uk/europepmc/webservices/rest/PMC5000001/fullTextXML', xml)

    // Direct PMC candidate without pmcid field (strips `PMC:` prefix instead of encoding `PMC%3A...`).
    const pmcCandidate = candidateFromScholar({ ...pmcPaper!, pmcid: undefined })
    expect((await extractPaper(t.ports(), t.spec, pmcCandidate, t.signal)).route).toBe('europe-pmc')

    // DOI lookup returning a real MED record carrying `pmcid`.
    t.scholar.search$['europe-pmc'] = [medPaper!]
    expect((await extractPaper(t.ports(), t.spec, rsaCandidate({ arxivId: undefined, doi: '10.1016/j.cell.2017.03.023' }), t.signal)).route).toBe('europe-pmc')

    // DOI lookup returning a real MED record whose PMCID appears only in its Europe PMC openAccessUrl.
    t.scholar.search$['europe-pmc'] = [urlOnlyPaper!]
    expect((await extractPaper(t.ports(), t.spec, rsaCandidate({ arxivId: undefined, doi: '10.1016/j.cell.2017.03.024' }), t.signal)).route).toBe('europe-pmc')

    // Candidate carrying `pmcid` directly from a non-europe-pmc origin uses it without a search.
    const directPmc = rsaCandidate({ arxivId: undefined, doi: undefined, pmcid: 'PMC5523008' })
    expect((await extractPaper(t.ports(), t.spec, directPmc, t.signal)).route).toBe('europe-pmc')

    expect(t.web.urls).toEqual([
      'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC5523008/fullTextXML',
      'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC5523009/fullTextXML',
      'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC5000001/fullTextXML',
      'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC5523008/fullTextXML',
    ])
  })
})

describe('Zotero route', () => {
  const only = { extractionOrder: ['zotero'] } satisfies ConfigInput
  const parent = zoteroItem({ doi: '10.1/x', key: zoteroItemKey('PARENT22') })
  const attachment = zoteroItem({
    key: zoteroItemKey('ATTACH22'), itemType: 'attachment', parentItem: parent.key,
    attachment: { linkMode: 'linked_url', contentType: 'application/pdf', url: 'https://library.example.invalid/paper.pdf' },
  })

  it('reads the PDF a library attachment links to', async () => {
    const t = setup(only)
    const pdf = pdfExtractor(PDF_PAPER)
    const zotero = { items: () => Promise.resolve(zoteroResult([parent])), children: () => Promise.resolve(zoteroResult([attachment])) }
    const found = await extractPaper(t.ports({ pdf, zotero }), t.spec, rsaCandidate({ doi: '10.1/x' }), t.signal)
    expect(found.route).toBe('zotero')
    expect(pdf.urls).toEqual(['zotero:https://library.example.invalid/paper.pdf'])
  })

  it('fails when the item has no linked PDF and skips when the library lacks the item', async () => {
    const t = setup(only)
    const zotero = { items: () => Promise.resolve(zoteroResult([parent])), children: () => Promise.resolve(zoteroResult([zoteroItem({ itemType: 'note' })])) }
    const error = await codeOf(extractPaper(t.ports({ zotero, pdf: pdfExtractor(PDF_PAPER) }), t.spec, rsaCandidate({ doi: '10.1/x' }), t.signal))
    expect(error.message).toBe('every extraction route failed (zotero:LITERATURE_NO_FULL_TEXT)')
    const empty = { items: () => Promise.resolve(zoteroResult([])), children: () => Promise.resolve(zoteroResult([])) }
    expect((await codeOf(extractPaper(t.ports({ zotero: empty }), t.spec, rsaCandidate({ doi: '10.1/x' }), t.signal))).message).toBe('no extraction route applies to the paper')
    expect((await codeOf(extractPaper(t.ports(), t.spec, rsaCandidate({ doi: '10.1/x' }), t.signal))).message).toBe('no extraction route applies to the paper')
  })
})
