/**
 * PROV-O JSON-LD, RO-Crate 1.2, BibTeX, and CSL JSON exports against golden fixtures, a JSON-LD processor,
 * the RO-Crate 1.2 document rules, the pinned published 1.2 context, and a BibTeX parser.
 */

import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { Cite } from '@citation-js/core'
import '@citation-js/plugin-bibtex'
import jsonld from 'jsonld'
import type { JsonLdDocument } from 'jsonld'
import type { JsonLdObj, RemoteDocument } from 'jsonld/jsonld-spec'
import {
  MAX_EPOCH_MS,
  RO_CRATE_CONTEXT,
  SourceId,
  hashContent,
  type JsonLdNode,
  type RoCrateDocument,
  type RoCrateOptions,
  type SourceInput,
  type SourceRecord,
} from '../src/index.ts'
import { formatBibTeX, formatCslJson } from '../src/bibliography.ts'
import { isoTime } from '../src/snapshot.ts'
import { ACTOR, bootEvidence, urlSource, claimInput, type BootedEvidence } from './support/harness.ts'
import { seedLedger, type SeededLedger } from './support/ledger-fixture.ts'
import { checkRoCrate12 } from './support/ro-crate-profile.ts'

const CRATE_OPTIONS: RoCrateOptions = {
  name: 'Benchmark evidence',
  description: 'Claims and sources recorded while reproducing the benchmark.',
  license: { id: 'https://creativecommons.org/licenses/by/4.0/', name: 'CC BY 4.0' },
}

/**
 * `safe` is a jsonld.js option the bundled type declarations omit; a named constant with a declared
 * option keeps the object literal out of excess-property checking.
 */
const SAFE = { safe: true, base: undefined }
const SAFE_RDF = { safe: true, format: 'application/n-quads' as const }

/** Deep copy into the mutable JSON-LD input type the jsonld library declares. */
function asJsonLd(document: JsonLdNode): JsonLdDocument {
  return structuredClone(document)
}

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
}

function jsonFixture(name: string): unknown {
  return JSON.parse(fixture(name))
}

let booted: BootedEvidence | undefined

function idOf(node: JsonLdNode): string {
  const id = node['@id']
  return typeof id === 'string' ? id : ''
}

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

async function seeded(): Promise<{ readonly booted: BootedEvidence; readonly ids: SeededLedger }> {
  booted = await bootEvidence()
  return { booted, ids: await seedLedger(booted) }
}

/** The published RO-Crate 1.2 context, pinned in `fixtures/ro-crate-1.2-context.json` (source and fetch date in its `.source.json`). */
function publishedContext(): JsonLdObj {
  const parsed: unknown = jsonFixture('ro-crate-1.2-context.json')
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('RO-Crate context fixture is not an object')
  return { ...parsed }
}

/** Document loader serving only the pinned RO-Crate 1.2 context; any other URL fails instead of reaching the network. */
function crateDocumentLoader(url: string): Promise<RemoteDocument> {
  if (url !== RO_CRATE_CONTEXT) return Promise.reject(new Error(`unexpected remote document ${url}`))
  return Promise.resolve({ document: publishedContext(), documentUrl: url })
}

describe('PROV-O JSON-LD', () => {
  it('matches the golden fixture', async () => {
    const { booted: { evidence } } = await seeded()
    expect(evidence.exportProvJsonLd()).toEqual(jsonFixture('prov.jsonld'))
  })

  it('expands in safe mode without dropping a term and yields PROV relations', async () => {
    const { booted: { evidence }, ids } = await seeded()
    const document = evidence.exportProvJsonLd()
    const expanded = await jsonld.expand(asJsonLd(document), SAFE)
    const nquads = await jsonld.toRDF(asJsonLd(document), SAFE_RDF)
    const text = typeof nquads === 'string' ? nquads : JSON.stringify(nquads)
    const claim = `<urn:cantilune:evidence:claim:${encodeURIComponent(ids.claims.citation)}>`
    const doi = `<urn:cantilune:evidence:source:${encodeURIComponent(ids.sources.doi)}>`
    const web = `<urn:cantilune:evidence:source:${encodeURIComponent(ids.sources.web)}>`

    expect(expanded).toHaveLength(document['@graph'].length)
    expect(text).toContain(`${claim} <http://www.w3.org/ns/prov#wasDerivedFrom> ${doi} .`)
    expect(text).toContain(`<urn:cantilune:evidence:claim:${encodeURIComponent(ids.claims.contradicted)}> <urn:cantilune:evidence#contradictedBy> ${web} .`)
    expect(text).toContain('<http://www.w3.org/ns/prov#Activity>')
    expect(text).toContain('<http://www.w3.org/ns/prov#wasGeneratedBy>')
    expect(text).toContain('"2023-11-14T22:15:20.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime>')
    expect(text).toContain('<http://www.w3.org/ns/prov#wasAttributedTo> <urn:cantilune:evidence:agent:human%3Aowner>')
  })

  it('exports a source that both supports and contradicts one claim', async () => {
    booted = await bootEvidence()
    const source = await booted.evidence.addSource(urlSource('both'))
    const claim = await booted.evidence.addClaim(claimInput('Mixed evidence.'))
    await booted.evidence.linkSource({ claimId: claim.id, sourceId: source.id, relation: 'contradicts', actor: ACTOR })
    await booted.evidence.linkSource({ claimId: claim.id, sourceId: source.id, actor: ACTOR })
    const node = booted.evidence.exportProvJsonLd()['@graph'].find(item => item['@id'] === `urn:cantilune:evidence:claim:${claim.id}`)

    expect(node).toMatchObject({
      wasDerivedFrom: [`urn:cantilune:evidence:source:${source.id}`],
      contradictedBy: [`urn:cantilune:evidence:source:${source.id}`],
    })
  })

  it('exports only the scoped claims with their sources and runs', async () => {
    const { booted: { evidence }, ids } = await seeded()
    const document = evidence.exportProvJsonLd({ claimIds: [ids.claims.result, ids.claims.result] })
    const identifiers = document['@graph'].map(idOf)

    expect(identifiers.filter(id => id.includes(':claim:'))).toHaveLength(1)
    expect(identifiers.filter(id => id.includes(':run:'))).toHaveLength(1)
    expect(identifiers.filter(id => id.includes(':source:'))).toHaveLength(2)
    expect(identifiers.filter(id => id.includes(':agent:'))).toHaveLength(1)
  })

  it('exports a run that holds only some tuple fields', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const run = await evidence.recordRun({ command: 'make eval' })
    const bare = await evidence.recordRun({})
    const sources = await Promise.all([run, bare].map(item => evidence.addSource({ kind: 'experiment-run', locator: item.id, contentHash: hashContent(item.id) })))
    const claim = await evidence.addClaim(claimInput('Partial runs back a hypothesis.', {
      kind: 'hypothesis',
      sources: sources.map(source => ({ sourceId: source.id })),
    }))
    const document = evidence.exportProvJsonLd({ claimIds: [claim.id] })
    const activities = document['@graph'].filter(node => node['@type'] === 'Activity')

    expect(activities).toHaveLength(2)
    expect(activities.find(node => node['@id'] === `urn:cantilune:evidence:run:${run.id}`)).toEqual({
      '@id': `urn:cantilune:evidence:run:${run.id}`,
      '@type': 'Activity',
      command: 'make eval',
    })
    await jsonld.expand(asJsonLd(document), SAFE)
    const crate = evidence.exportRoCrate({ ...CRATE_OPTIONS, claimIds: [claim.id] })
    expect(checkRoCrate12(crate)).toEqual([])
    expect(crate['@graph'].find(node => node.name === 'make eval')).toMatchObject({ '@type': 'CreateAction' })
    expect(crate['@graph'].find(node => node.name === `Run ${bare.id}`)).toMatchObject({ '@type': 'CreateAction', additionalProperty: [] })
  })

  it('exports an empty ledger as an empty graph', async () => {
    booted = await bootEvidence()
    expect(booted.evidence.exportProvJsonLd()['@graph']).toEqual([])
  })

  it('refuses a scope naming an unknown claim', async () => {
    const { booted: { evidence }, ids } = await seeded()
    const unknown = ids.claims.result.replace(/.$/, 'x')
    expect(() => evidence.exportProvJsonLd({ claimIds: [unknown as typeof ids.claims.result] })).toThrow(expect.objectContaining({ code: 'EVIDENCE_CLAIM_NOT_FOUND' }))
  })
})

describe('RO-Crate 1.2', () => {
  it('matches the golden fixture', async () => {
    const { booted: { evidence } } = await seeded()
    expect(evidence.exportRoCrate(CRATE_OPTIONS)).toEqual(jsonFixture('ro-crate-metadata.json'))
  })

  it('meets the RO-Crate 1.2 metadata document rules', async () => {
    const { booted: { evidence } } = await seeded()
    expect(checkRoCrate12(evidence.exportRoCrate(CRATE_OPTIONS))).toEqual([])
    expect(checkRoCrate12(evidence.exportRoCrate({ ...CRATE_OPTIONS, claimIds: [] }))).toEqual([])
  })

  it('expands in safe mode over the published 1.2 context without dropping a term', async () => {
    const { booted: { evidence } } = await seeded()
    const document = evidence.exportRoCrate(CRATE_OPTIONS)
    const expanded = await jsonld.expand(asJsonLd(document), { ...SAFE, base: 'https://crate.example/', documentLoader: crateDocumentLoader })

    expect(expanded).toHaveLength(document['@graph'].length)
  })

  it('rejects documents that break each rule', async () => {
    const { booted: { evidence } } = await seeded()
    const valid = evidence.exportRoCrate(CRATE_OPTIONS)
    const mutate = (change: (graph: Record<string, unknown>[]) => void, context: unknown = valid['@context']): unknown => {
      const graph = structuredClone(valid['@graph']) as Record<string, unknown>[]
      change(graph)
      return { '@context': context, '@graph': graph }
    }
    const root = (graph: Record<string, unknown>[]): Record<string, unknown> => graph.find(entity => entity['@id'] === './') ?? {}

    expect(checkRoCrate12(mutate(() => undefined, 'https://w3id.org/ro/crate/1.1/context'))).toContain('@context must be the RO-Crate 1.2 context URL')
    expect(checkRoCrate12({ '@context': valid['@context'], '@graph': 'x' })).toContain('@graph must be an array')
    expect(checkRoCrate12(mutate((graph) => { graph.shift() }))).toContain('metadata descriptor ro-crate-metadata.json is missing')
    expect(checkRoCrate12(mutate((graph) => { delete root(graph).name }))).toContain('root data entity needs name')
    expect(checkRoCrate12(mutate((graph) => { delete root(graph).license }))).toContain('root data entity needs license')
    expect(checkRoCrate12(mutate((graph) => { root(graph).datePublished = 'yesterday' }))).toContain('root datePublished must be ISO 8601')
    expect(checkRoCrate12(mutate((graph) => { root(graph)['@type'] = 'Thing' }))).toContain('root data entity must be a Dataset')
    expect(checkRoCrate12(mutate((graph) => { delete graph[0]?.conformsTo }))).toContain('descriptor must conform to https://w3id.org/ro/crate/1.2')
    expect(checkRoCrate12(mutate((graph) => { delete graph[0]?.about }))).toContain('descriptor about must name exactly the root data entity')
    expect(checkRoCrate12(mutate((graph) => { graph[0]!['@type'] = 'Dataset' }))).toContain('descriptor must be a CreativeWork')
    expect(checkRoCrate12(mutate((graph) => { graph.push({ '@id': './' }) }))).toEqual(expect.arrayContaining(['duplicate @id ./', 'entity ./ needs @type']))
    expect(checkRoCrate12(mutate((graph) => { graph.push({ '@type': 'Thing' }) }))).toContain('every entity needs a string @id')
    expect(checkRoCrate12(mutate((graph) => { graph.push({ '@id': '#orphan', '@type': 'Thing' }) }))).toContain('entity #orphan is not reachable from the root data entity')
    expect(checkRoCrate12(mutate((graph) => { root(graph).mentions = [{ '@id': '#missing' }] }))).toContain('entity ./ references missing #missing')
    expect(checkRoCrate12(mutate((graph) => { graph[0]!.about = { '@id': '#nowhere' } }))).toContain('root data entity is missing')
  })

  it('numbers the contradicting sources of one claim', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const sources = await Promise.all(['one', 'two'].map(content => evidence.addSource(urlSource(content, { locator: `https://example.org/${content}` }))))
    const claim = await evidence.addClaim(claimInput('Two sources disagree.', {
      sources: sources.map(source => ({ sourceId: source.id, relation: 'contradicts' as const })),
    }))
    const crate = evidence.exportRoCrate({ ...CRATE_OPTIONS, claimIds: [claim.id] })
    const identifiers = crate['@graph'].map(idOf)

    expect(identifiers.filter(id => id.includes('-contradictedBy'))).toHaveLength(2)
    expect(identifiers.some(id => id.endsWith('-contradictedBy-1'))).toBe(true)
    expect(checkRoCrate12(crate)).toEqual([])
  })

  it('names, describes, and licenses the crate', async () => {
    const { booted: { evidence } } = await seeded()
    const blank = { ...CRATE_OPTIONS, name: ' ' }
    expect(() => evidence.exportRoCrate(blank)).toThrow(expect.objectContaining({ code: 'EVIDENCE_INPUT_INVALID' }))
    expect(() => evidence.exportRoCrate({ ...CRATE_OPTIONS, description: '' })).toThrow(expect.objectContaining({ code: 'EVIDENCE_INPUT_INVALID' }))
    expect(() => evidence.exportRoCrate({ ...CRATE_OPTIONS, license: { id: 'MIT', name: 'MIT' } })).toThrow(expect.objectContaining({ code: 'EVIDENCE_INPUT_INVALID' }))
    expect(() => evidence.exportRoCrate({ ...CRATE_OPTIONS, license: { id: 'https://opensource.org/license/mit', name: '' } })).toThrow(expect.objectContaining({ code: 'EVIDENCE_INPUT_INVALID' }))
  })

  it('types every source kind and records located fields', async () => {
    const { booted: { evidence }, ids } = await seeded()
    const document: RoCrateDocument = evidence.exportRoCrate(CRATE_OPTIONS)
    const typeOf = (id: string): unknown => document['@graph'].find(node => node['@id'] === `#${id}`)?.['@type']

    expect(Object.fromEntries(Object.entries(ids.sources).map(([kind, id]) => [kind, typeOf(id)]))).toEqual({
      doi: 'ScholarlyArticle',
      arxiv: 'ScholarlyArticle',
      web: 'WebPage',
      dataset: 'Dataset',
      file: 'CreativeWork',
      sessionEvent: 'CreativeWork',
      run: 'CreativeWork',
    })
    const located = document['@graph'].find(node => node.pagination === '7')
    expect(located).toMatchObject({ text: 'Adam reaches 91.2% top-1 accuracy.', url: 'https://doi.org/10.1000/example.2024.1' })
  })
})

describe('BibTeX and CSL JSON', () => {
  it('match the golden fixtures', async () => {
    const { booted: { evidence } } = await seeded()
    expect(evidence.exportBibTeX()).toBe(fixture('references.bib'))
    expect(evidence.exportCslJson()).toEqual(jsonFixture('references.csl.json'))
  })

  it('parse as BibTeX and agree with the CSL items', async () => {
    const { booted: { evidence } } = await seeded()
    const parsed = new Cite(evidence.exportBibTeX()).data
    const csl = evidence.exportCslJson()

    expect(parsed.map(item => item.id)).toEqual(csl.map(item => item.id))
    expect(parsed.map(item => item.URL)).toEqual(csl.map(item => item.URL))
    expect(parsed.map(item => item.DOI)).toEqual(csl.map(item => item.DOI))
    expect(parsed.map(item => item.title)).toEqual(csl.map(item => item.title))
  })

  it('give CSL JSON items a known type, a unique id, and an access date', async () => {
    const { booted: { evidence } } = await seeded()
    const items = new Cite(evidence.exportCslJson()).data
    expect(new Set(items.map(item => item.id)).size).toBe(items.length)
    expect(items.map(item => item.type).sort()).toEqual(['article', 'article-journal', 'dataset', 'webpage'])
    for (const item of items) expect(item.accessed?.['date-parts']?.[0]).toEqual([2023, 11, 14])
  })

  it('restrict bibliographies to claims in scope and to bibliographic kinds', async () => {
    const { booted: { evidence }, ids } = await seeded()
    expect(evidence.exportBibTeX({ claimIds: [ids.claims.result] })).toBe('')
    expect(evidence.exportCslJson({ claimIds: [ids.claims.result] })).toEqual([])
    expect(evidence.exportCslJson({ claimIds: [ids.claims.citation] }).map(item => item.type).sort()).toEqual(['article', 'article-journal'])
  })

  it('escape LaTeX-special characters in titles and keep verbatim fields intact', async () => {
    booted = await bootEvidence()
    const dataset: SourceInput = { kind: 'dataset', locator: 'hf://a_b/c&d#e%f$g~h^i{j}k\\l', contentHash: hashContent('d') }
    const doi: SourceInput = { kind: 'doi', locator: '10.1000/a{b}\\c', contentHash: hashContent('doi') }
    const claim = await booted.evidence.addClaim(claimInput('Escapes.', {
      sources: [{ sourceId: (await booted.evidence.addSource(dataset)).id }, { sourceId: (await booted.evidence.addSource(doi)).id }],
    }))
    const bibtex = booted.evidence.exportBibTeX({ claimIds: [claim.id] })

    expect(bibtex).toContain('title = {hf://a\\_b/c\\&d\\#e\\%f\\$g\\textasciitilde{}h\\textasciicircum{}i\\{j\\}k\\textbackslash{}l}')
    expect(bibtex).toContain('doi = {10.1000/a\\{b\\}\\\\c}')
    expect(new Cite(bibtex).data).toHaveLength(2)
  })

  it('stay stable after a claim is retracted', async () => {
    const { booted: { evidence }, ids } = await seeded()
    await evidence.setStatus(ids.claims.citation, 'retracted', { actor: ACTOR })
    expect(evidence.exportBibTeX()).toBe(fixture('references.bib'))
  })

  it('export boundary timestamps cleanly and reject out-of-range timestamps without RangeError or NaN (finding 9)', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const atMax = await evidence.addSource(urlSource('max-ts', { retrievedAt: MAX_EPOCH_MS }))
    const claim = await evidence.addClaim(claimInput('Extreme timestamp.', { sources: [{ sourceId: atMax.id }] }))

    const prov = evidence.exportProvJsonLd({ claimIds: [claim.id] })
    expect(JSON.stringify(prov)).toContain('+275760-09-13T00:00:00.000Z')
    const crate = evidence.exportRoCrate({ ...CRATE_OPTIONS, claimIds: [claim.id] })
    expect(JSON.stringify(crate)).toContain('+275760-09-13T00:00:00.000Z')
    const bib = evidence.exportBibTeX({ claimIds: [claim.id] })
    expect(bib).not.toContain('NaN')
    expect(bib).toContain('urldate = {275760-09-13}')
    const csl = evidence.exportCslJson({ claimIds: [claim.id] })
    expect(JSON.stringify(csl)).not.toContain('null')
    expect(csl[0]?.accessed).toEqual({ 'date-parts': [[275760, 9, 13]] })

    expect(() => isoTime(MAX_EPOCH_MS + 1)).toThrow(expect.objectContaining({ code: 'EVIDENCE_INPUT_INVALID' }))
    expect(() => isoTime(Number.NaN)).toThrow(expect.objectContaining({ code: 'EVIDENCE_INPUT_INVALID' }))

    const invalidSource: SourceRecord = {
      id: SourceId('source-invalid-ts'),
      kind: 'url',
      locator: 'https://example.org/bad',
      contentHash: hashContent('bad'),
      retrievedAt: MAX_EPOCH_MS + 1,
    }
    expect(() => formatBibTeX([invalidSource])).toThrow(expect.objectContaining({ code: 'EVIDENCE_INPUT_INVALID' }))
    expect(() => formatCslJson([invalidSource])).toThrow(expect.objectContaining({ code: 'EVIDENCE_INPUT_INVALID' }))
  })
})
