/** Live Host acceptance for resource-selected subscriptions and scholarly native reads. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { describe, expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

function collector(ctx: Context) {
  return new FeedController(ctx, {
    timeoutMs: 20_000, maxBytes: 2_097_152, maxItems: 30, maxItemBodyBytes: 65_536,
    refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
    mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
  })
}

describe.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('selected scholarly streams', { retry: 0 }, () => {
  it.each([
    ['GitHub Releases', 'expressjs/express', /^https:\/\/github\.com\/expressjs\/express\/releases\//],
    ['arXiv', 'cs.AI', /^https:\/\/arxiv\.org\/abs\//],
    ['Crossref', '0028-0836', /^https:\/\/doi\.org\//],
    ['ScienceDirect', '0167-739X', /^https:\/\/(?:www\.)?sciencedirect\.com\/science\/article\//],
    ['ACL Anthology', 'person:graham-neubig', /^https:\/\/aclanthology\.org\/2026\./],
    ['ACL Anthology', '2026.acl-demo', /^https:\/\/aclanthology\.org\/2026\.acl-demo\./],
    ['CVF Open Access', 'CVPR2025/MAI', /^https:\/\/openaccess\.thecvf\.com\/content\/CVPR2025W\/MAI\/html\//],
    ['PMLR', 'v258', /^https:\/\/proceedings\.mlr\.press\/v258\/[^/]+\.html$/],
    ['NeurIPS Proceedings', '2025', /^https:\/\/proceedings\.neurips\.cc\/paper_files\/paper\/2025\//],
  ] as const)('reads %s selected scope %s', async (source, resource, urlPattern) => {
    const ctx = new Context()
    try {
      const feeds = collector(ctx)
      const entry = feeds.catalog().find(row => row.name === source)
      expect(entry?.inputFlows).toContain('F2')
      const result = await feeds.readInput(entry!.id, 'F2', resource)
      const expectedUrl: unknown = expect.stringMatching(urlPattern)
      const expectedSummary: unknown = expect.stringMatching(/^Cantilune subscription · /)
      const expectedItem: unknown = expect.objectContaining({ url: expectedUrl, summary: expectedSummary })
      const expectedItems: unknown = expect.arrayContaining([expectedItem])
      expect(result).toMatchObject({ status: 'ok', items: expectedItems })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  async function withOwner(run: (feeds: FeedController) => Promise<void>): Promise<void> {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
        service: 'feedController', signal: new AbortController().signal,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      await run(collector(ctx.extend({ invocation })))
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  }

  it('uses native NeurIPS proceedings search and reads the matched abstract as a summary', () => withOwner(async (feeds) => {
    const neurips = feeds.catalog().find(row => row.name === 'NeurIPS Proceedings')!
    const search = await feeds.search({
      source: neurips.id, flow: 'F5', mode: 'native', query: 'From Causal to Concept-Based Representation Learning', limit: 5,
    })
    if (search.status !== 'ok') throw new Error(`NeurIPS native search: ${search.status}`)
    const paper = search.items.find(hit => hit.item.id === 'b76a9959151d377ddd2c77a275a97475')
    expect(paper?.ref).toBeDefined()
    const expectedText: unknown = expect.stringMatching(/representation learning/i)
    expect(await feeds.readItem(paper!.ref)).toMatchObject({
      status: 'ok', content: { kind: 'summary', origin: 'native', format: 'text', text: expectedText },
    })
  }))

  it.each([
    ['OSF', 'F4', 'psychology', /^https:\/\/osf\.io\/(?:preprints\/|[a-z0-9]{5}(?:_v[1-9]\d*)?\/?$)/],
    ['OSF', 'F5', 'psychology', /^https:\/\/osf\.io\/[a-z0-9]{5}\/?$/],
    ['OpenML', 'F5', 'iris', /^https:\/\/www\.openml\.org\/d\/\d+$/],
  ] as const)('searches %s %s and opens the retained public description', (name, flow, query, url) => withOwner(async (feeds) => {
    const source = feeds.catalog().find(row => row.name === name)!
    const result = await feeds.search({ source: source.id, mode: 'native', flow, query, limit: 3 })
    if (result.status !== 'ok') throw new Error(`${name} native search: ${result.status}`)
    const first = result.items[0]
    expect(first?.item.url).toMatch(url)
    const detail = await feeds.readItem(first!.ref)
    if (detail.status !== 'ok' || detail.content.kind === 'unavailable') throw new Error(`${name} native detail unavailable`)
    expect(detail.content).toMatchObject({ kind: 'summary', origin: 'native' })
    expect(detail.content.text).toMatch(/\S/)
  }))

  it('reads the public OpenML dataset run-count ranking and opens the first dataset', () => withOwner(async (feeds) => {
    const source = feeds.catalog().find(row => row.name === 'OpenML')!
    const result = await feeds.read(source.id, 'F4')
    if (result.status !== 'ok') throw new Error(`OpenML dataset ranking: ${result.status}`)
    const counts = result.items.map((item, index) => {
      const rank = new RegExp(`^OpenML · #${index + 1} · ([0-9,]+) runs$`).exec(item.summary ?? '')?.[1]
      if (!rank) throw new Error('OpenML ranking is missing the provider run count')
      return Number(rank.replaceAll(',', ''))
    })
    expect(counts[0]).toBeGreaterThan(0)
    expect(counts).toEqual(counts.toSorted((left, right) => right - left))
    const detail = await feeds.readItem(result.items[0]!.ref!)
    if (detail.status !== 'ok' || detail.content.kind === 'unavailable') throw new Error('OpenML ranked dataset description unavailable')
    expect(detail.content).toMatchObject({ kind: 'summary', origin: 'native' })
    expect(detail.content.text).toMatch(/\S/)
  }))

  it('reads the selected OpenML dataset versions and opens a retained version', () => withOwner(async (feeds) => {
    const source = feeds.catalog().find(row => row.name === 'OpenML')!
    expect(await feeds.read(source.id, 'F5')).toEqual({ status: 'unavailable' })
    const result = await feeds.readInput(source.id, 'F5', 'https://www.openml.org/d/61')
    if (result.status !== 'ok') throw new Error(`OpenML version history: ${result.status}`)
    const versions = result.items.map((item) => {
      expect(item.title).toBe('iris')
      return Number(item.id.split(':')[1])
    })
    expect(versions.length).toBeGreaterThan(1)
    expect(versions).toEqual(versions.toSorted((left, right) => right - left))
    const detail = await feeds.readItem(result.items[0]!.ref!)
    if (detail.status !== 'ok' || detail.content.kind === 'unavailable') throw new Error('OpenML version description unavailable')
    expect(detail.content).toMatchObject({ kind: 'summary', origin: 'native' })
    expect(detail.content.text).toMatch(/\S/)
  }))

  it.each(['bioRxiv', 'medRxiv'] as const)('opens the exact preprint abstract from %s', name => withOwner(async (feeds) => {
    const source = feeds.catalog().find(row => row.name === name)!
    const result = await feeds.read(source.id, 'F5')
    if (result.status !== 'ok') throw new Error(`${name} preprints: ${result.status}`)
    const first = result.items[0]
    expect(first?.ref).toBeDefined()
    const detail = await feeds.readItem(first!.ref!)
    if (detail.status !== 'ok' || detail.content.kind === 'unavailable') throw new Error(`${name} native detail unavailable`)
    expect(detail.content).toMatchObject({ kind: 'summary', origin: 'native' })
    expect(detail.content.text).toMatch(/\S/)
  }))

  it('reads the PMLR paper abstract from a selected proceedings volume', () => withOwner(async (feeds) => {
    const source = feeds.catalog().find(row => row.name === 'PMLR')!
    const volume = await feeds.readInput(source.id, 'F2', 'v258')
    if (volume.status !== 'ok') throw new Error(`PMLR volume: ${volume.status}`)
    const paper = volume.items.find(item => item.id === 'v258/schulte25a')
    expect(paper?.ref).toBeDefined()
    const expectedText: unknown = expect.stringMatching(/additive models/i)
    expect(await feeds.readItem(paper!.ref!)).toMatchObject({
      status: 'ok', content: { kind: 'summary', origin: 'native', text: expectedText },
    })
  }))

  it.each([
    { name: 'ACL Anthology', resource: '2025.acl-demo', id: '2025.acl-demo.1', abstract: /mapping and navigation services/i },
    { name: 'CVF Open Access', resource: 'CVPR2025/MAI', id: 'Phan-Nguyen_Cycle_Training_with_Semi-Supervised_Domain_Adaptation_Bridging_Accuracy_and_Efficiency_CVPRW_2025_paper', abstract: /domain adaptation/i },
  ] as const)('reads the $name abstract from its selected proceedings', ({ name, resource, id, abstract }) => withOwner(async (feeds) => {
    const source = feeds.catalog().find(row => row.name === name)!
    const volume = await feeds.readInput(source.id, 'F2', resource)
    if (volume.status !== 'ok') throw new Error(`${name} proceedings: ${volume.status}`)
    const paper = volume.items.find(item => item.id === id)
    expect(paper?.ref).toBeDefined()
    const expectedText: unknown = expect.stringMatching(abstract)
    expect(await feeds.readItem(paper!.ref!)).toMatchObject({
      status: 'ok', content: { kind: 'summary', origin: 'native', text: expectedText },
    })
  }))

  it('reads a retained converted arXiv paper through the Host', () => withOwner(async (feeds) => {
    const arxiv = feeds.catalog().find(row => row.name === 'arXiv')!
    const papers = await feeds.search({ source: arxiv.id, flow: 'F5', mode: 'native', query: 'id:2502.18864v1', limit: 10 })
    if (papers.status !== 'ok') throw new Error(`arXiv native search: ${papers.status}`)
    const paper = papers.items.find(result => result.item.url?.includes('2502.18864'))
    expect(paper?.ref).toBeDefined()
    const expectedText: unknown = expect.stringMatching(/Introduction/i)
    expect(await feeds.readItem(paper!.ref)).toMatchObject({
      status: 'ok', content: { kind: 'full', origin: 'native', text: expectedText },
    })
  }))

  it('finds an SSRN deposit through Crossref and reads the abstract for that exact paper', () => withOwner(async (feeds) => {
    const ssrn = feeds.catalog().find(row => row.name === 'SSRN')!
    const search = await feeds.search({
      source: ssrn.id, mode: 'index', query: 'From Law and Economics to Law Economics and Behavior', limit: 5,
    })
    if (search.status !== 'ok') throw new Error(`SSRN Crossref search: ${search.status}`)
    const paper = search.items.find(result => result.item.id === '5440097')
    expect(paper).toMatchObject({ origin: 'crossref', item: { url: 'https://papers.ssrn.com/sol3/papers.cfm?abstract_id=5440097' } })
    const expectedText: unknown = expect.stringMatching(/classical opposition between essentialism/i)
    expect(await feeds.readItem(paper!.ref)).toMatchObject({
      status: 'ok', content: { kind: 'summary', origin: 'crossref', text: expectedText },
    })
    expect(await feeds.search({ source: ssrn.id, mode: 'index', query: 'zz-cantilune-no-match-8f304ea9948b2' })).toMatchObject({
      status: 'ok', mode: 'index', items: [],
    })
  }), 60_000)
})
