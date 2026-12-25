import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { grobid } from '../src/apps/grobid.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const CITATION_TEI = `<biblStruct>
  <analytic>
    <title level="a" type="main">Attention Is All You Need</title>
    <author><persName><forename type="first">Ashish</forename><surname>Vaswani</surname></persName></author>
    <idno type="DOI">10.48550/arXiv.1706.03762</idno>
  </analytic>
  <monogr>
    <title level="m">NeurIPS</title>
    <imprint>
      <date type="published" when="2017">2017</date>
      <biblScope unit="volume">30</biblScope>
      <biblScope unit="page" from="5998" to="6008" />
    </imprint>
  </monogr>
</biblStruct>`

const CITATION_LIST_TEI = `<listBibl>
  ${CITATION_TEI}
  <biblStruct>
    <monogr>
      <title level="m">The Art of Computer Programming</title>
      <author><persName><forename type="first">Donald</forename><surname>Knuth</surname></persName></author>
      <imprint><date when="1968">1968</date></imprint>
    </monogr>
  </biblStruct>
</listBibl>`

const BIBTEX = '@inproceedings{vaswani2017attention,\n  title={Attention Is All You Need},\n  year={2017}\n}'

describe('GROBID', () => {
  it('passes definition metadata and JSON Schema checks', () => {
    expect(grobid.id).toBe('grobid')
    expect(grobid.examples.length).toBeGreaterThanOrEqual(2)
    for (const op of grobid.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('checks /api/isalive and /api/version, and rejects 401', async () => {
    const okServer = await appServer(({ path }) => {
      if (path === '/api/isalive') return { body: 'true' }
      if (path === '/api/version') return { body: '0.8.1' }
      return undefined
    })
    await expect(grobid.check(appContext(grobid, { baseUrl: okServer.url })))
      .resolves.toEqual({ account: 'GROBID 0.8.1', version: '0.8.1' })

    const refusedServer = await appServer(() => ({ status: 401, body: 'Unauthorized' }))
    await expect(grobid.check(appContext(grobid, { baseUrl: refusedServer.url })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('runs every text-parsing operation with exact form payloads and parses TEI and BibTeX', async () => {
    const server = await appServer(({ method, path, headers }) => {
      if (method !== 'POST') return undefined
      if (path === '/api/processCitation') {
        return headers['accept'] === 'application/x-bibtex' ? { body: BIBTEX } : { body: CITATION_TEI }
      }
      if (path === '/api/processCitationList') return { body: CITATION_LIST_TEI }
      if (path === '/api/processDate') return { body: '<date when="2001-09-16">September 16th, 2001</date>' }
      if (path === '/api/processAffiliations') {
        return {
          body: '<affiliation><orgName type="institution">ETH Zurich</orgName>'
            + '<address><postCode>02139</postCode><settlement>Zurich</settlement><country>Switzerland</country></address></affiliation>',
        }
      }
      if (path === '/api/processHeaderNames') {
        return { body: '<persName><forename type="first">Ada</forename><surname>Lovelace</surname></persName>' }
      }
      if (path === '/api/processCitationNames') {
        return { body: '<persName><forename type="first">Alan</forename><surname>Turing</surname></persName>' }
      }
      return undefined
    })
    const context = appContext(grobid, { baseUrl: server.url, maxItems: 1 })

    await expect(run(grobid, 'citations.parse', { citation: 'Vaswani et al., 2017', consolidate: 1 }, context)).resolves.toMatchObject({
      data: {
        format: 'tei',
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani'],
        venue: 'NeurIPS',
        date: '2017',
        doi: '10.48550/arXiv.1706.03762',
        volume: '30',
        pages: '5998-6008',
      },
    })
    await expect(run(grobid, 'citations.parse', { citation: 'Vaswani et al., 2017', format: 'bibtex' }, context)).resolves.toMatchObject({
      data: { format: 'bibtex', bibtex: BIBTEX },
    })
    await expect(run(grobid, 'citations.parse-list', { citations: ['Ref 1', 'Ref 2'] }, context)).resolves.toMatchObject({
      more: true,
      data: [{ title: 'Attention Is All You Need' }],
    })
    await expect(run(grobid, 'dates.parse', { text: 'September 16th, 2001' }, context)).resolves.toMatchObject({
      data: { input: 'September 16th, 2001', normalized: '2001-09-16' },
    })
    await expect(run(grobid, 'affiliations.parse', { text: 'ETH Zurich, Switzerland' }, context)).resolves.toMatchObject({
      data: { affiliations: [{ organizations: ['ETH Zurich'], postCode: '02139', city: 'Zurich', country: 'Switzerland' }] },
    })
    await expect(run(grobid, 'names.parse-header', { text: 'Ada Lovelace' }, context)).resolves.toMatchObject({
      data: { names: [{ forenames: ['Ada'], surname: 'Lovelace', full: 'Ada Lovelace' }] },
    })
    await expect(run(grobid, 'names.parse-citation', { text: 'A. Turing' }, context)).resolves.toMatchObject({
      data: { names: [{ forenames: ['Alan'], surname: 'Turing', full: 'Alan Turing' }] },
    })

    const listRequest = server.received.find(request => request.path === '/api/processCitationList')
    expect(new URLSearchParams(listRequest?.body.toString()).getAll('citations')).toEqual(['Ref 1', 'Ref 2'])
  })

  it('handles 404 and reports INTEGRATION_BAD_ANSWER on malformed responses', async () => {
    const missingServer = await appServer(() => undefined)
    await expect(run(grobid, 'dates.parse', { text: '2026' }, appContext(grobid, { baseUrl: missingServer.url })))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })

    const badServer = await appServer(() => ({ body: 'not xml at all' }))
    const context = appContext(grobid, { baseUrl: badServer.url })
    await expect(run(grobid, 'citations.parse', { citation: 'Ref 1' }, context))
      .rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    await expect(grobid.check(context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('matches presentation views and result fields against real GROBID answers', async () => {
    const server = await appServer(({ method, path, headers }) => {
      if (method === 'GET' && path === '/api/isalive') return { body: 'true' }
      if (method === 'GET' && path === '/api/version') return { body: '0.8.1' }
      if (method !== 'POST') return undefined
      if (path === '/api/processCitation') return headers['accept'] === 'application/x-bibtex' ? { body: BIBTEX } : { body: CITATION_TEI }
      if (path === '/api/processCitationList') return { body: CITATION_LIST_TEI }
      if (path === '/api/processDate') return { body: '<date when="2001-09-16">September 16th, 2001</date>' }
      if (path === '/api/processAffiliations') {
        return { body: '<affiliation><orgName type="institution">ETH Zurich</orgName></affiliation>' }
      }
      if (path === '/api/processHeaderNames' || path === '/api/processCitationNames') {
        return { body: '<persName><forename type="first">Ada</forename><surname>Lovelace</surname></persName>' }
      }
      return undefined
    })
    const context = appContext(grobid, { baseUrl: server.url })
    const presentation = grobid.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#2980b9')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items': return [view.title, ...(view.details ?? [])]
        case 'document': return [view.text, ...(view.title === undefined ? [] : [view.title])]
        case 'table': return (view.columns ?? []).map(col => col.field)
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(grobid, view.operation, view.input, context)
      expect(out.data).toBeDefined()
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'service.status': {},
      'citations.parse': { citation: 'Vaswani et al., 2017' },
      'citations.parse-list': { citations: ['Ref 1'] },
      'dates.parse': { text: 'September 16th, 2001' },
      'affiliations.parse': { text: 'ETH Zurich' },
      'names.parse-header': { text: 'Ada Lovelace' },
      'names.parse-citation': { text: 'Ada Lovelace' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(grobid, opId, sampleInputs[opId], context)
      const container = 'rows' in view && view.rows !== undefined
        ? (out.data as Record<string, unknown>)[view.rows]
        : out.data
      const row = (Array.isArray(container) ? container[0] : container) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }
  })
})
