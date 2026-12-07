/** Literature funnel service: watches, polling, ranked digests, notification, indexing, and failure paths. */

import { afterEach, describe, expect, it } from 'vitest'
import { MemoryStorageMedia } from '@moonweaveai/cantilune-agent-loop-testkit'
import { LiteratureError } from '../src/literature/errors.ts'
import { paperKey } from '../src/literature/ids.ts'
import type { PollReport } from '../src/literature/types.ts'
import {
  ADA, SPARSE_CAMPAIGN, bootFunnel, feedItems, feedReader, fixtureText, pdfExtractor, rsaArchive, scholarFailure, scholarPapers, watchOf,
  type BootFunnelOptions, type BootedFunnel,
} from './support/literature-harness.ts'

let booted: BootedFunnel | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

async function boot(options: BootFunnelOptions = {}): Promise<BootedFunnel> {
  booted = await bootFunnel(options)
  const papers = scholarPapers()
  booted.scholar.search$ = { arxiv: papers['arxiv'] ?? [] }
  booted.scholar.daily$ = papers['huggingface'] ?? []
  booted.scholar.venue$ = papers['openreview'] ?? []
  booted.scholar.archive$ = rsaArchive()
  return booted
}

async function codeOf(run: Promise<unknown>): Promise<LiteratureError> {
  const error = await run.then(() => undefined, (caught: unknown) => caught)
  if (!(error instanceof LiteratureError)) throw new Error(`expected a LiteratureError, got ${String(error)}`)
  return error
}

const ARXIV = { kind: 'arxiv', categories: ['cs.LG'] } as const
const DAILY = { kind: 'daily-papers' } as const

describe('watches', () => {
  it('stores equal content once, lists in creation order, and removes by id', async () => {
    const t = await boot({ config: { maxWatchesPerResident: 2 } })
    const first = await t.service.addWatch(watchOf(ARXIV))
    expect(await t.service.addWatch(watchOf({ kind: 'arxiv', categories: [' cs.LG '] }))).toEqual(first)
    await t.clock.advance(1000)
    const second = await t.service.addWatch(watchOf(DAILY, 'campaign-sparse'))
    expect(t.service.watches(ADA).map(watch => watch.id)).toEqual([first.id, second.id])
    expect(second.campaign).toBe('campaign-sparse')
    expect((await codeOf(t.service.addWatch(watchOf({ kind: 'openreview', venueId: 'V' })))).code).toBe('LITERATURE_INPUT_INVALID')
    await t.service.removeWatch(ADA, first.id)
    expect(t.service.watches(ADA)).toHaveLength(1)
    expect((await codeOf(t.service.removeWatch(ADA, first.id))).code).toBe('LITERATURE_WATCH_NOT_FOUND')
  })

  it('refuses a malformed spec with a typed error', async () => {
    const t = await boot()
    const error = await codeOf(t.service.addWatch(watchOf({ kind: 'arxiv', categories: [] })))
    expect(error.code).toBe('LITERATURE_INPUT_INVALID')
  })
})

describe('polling a recorded arXiv and daily-papers replay', () => {
  async function run(extra: BootFunnelOptions = {}) {
    const t = await boot(extra)
    await t.service.addWatch(watchOf(ARXIV))
    await t.service.addWatch(watchOf(DAILY))
    return { t, report: await t.service.poll(ADA) }
  }

  it('scores every unseen paper once, notifies above the threshold, and ignores the unrelated', async () => {
    const { t, report } = await run()
    expect(report).toMatchObject({ polled: 2, fresh: 4, notified: 2, digest: 0, indexed: 2, failures: [], paperFailures: [] })
    expect(t.scholar.calls).toEqual(['search:arxiv::cs.LG', 'daily', 'archive:2412.00001', 'archive:2412.00003'])
    const stored = t.service.papers(ADA)
    expect(stored.map(paper => [paper.key, paper.triage, paper.score])).toEqual(expect.arrayContaining([
      ['arxiv:2412.00001', 'notified', 1], ['arxiv:2412.00003', 'notified', 0.8],
      ['arxiv:2412.00002', 'ignored', 0], ['arxiv:2412.00004', 'ignored', 0],
    ]))
    expect(t.intervention.requests).toHaveLength(2)
    const first = t.intervention.requests[0]!
    expect(first).toMatchObject({ resident: ADA, human: 'owner-1', audience: 'owner', agendaClass: 'learn', value: 1, urgency: 0.4, confidence: 0.7, evidence: ['https://arxiv.org/abs/2412.00001'] })
    expect(first.title).toBe('Routed Sparse Attention for Long Context')
    expect(first.body).toContain('Why it matters: it matches campaign:Sparse attention')
    expect(first.body).not.toContain('\n')
  })

  it('writes one database row per paper and records located claims in the ledger', async () => {
    const { t } = await run()
    expect([...t.database.rows.keys()].sort()).toEqual(['arxiv:2412.00001', 'arxiv:2412.00003'])
    const indexed = t.service.papers(ADA).filter(paper => paper.index?.state === 'indexed')
    expect(indexed).toHaveLength(2)
    const claims = t.evidence.listClaims({})
    expect(claims.length).toBeGreaterThan(2)
    const located = claims.flatMap(claim => t.evidence.linksOf(claim.id).map(link => t.evidence.getSource(link.sourceId)!))
    expect(located.map(source => source.section ?? source.figure)).toEqual(expect.arrayContaining(['Abstract', 'Experiments', 'Table 1', 'Figure 1']))
    expect(located.every(source => source.kind === 'arxiv' && source.excerpt !== undefined)).toBe(true)
    expect(claims.every(claim => claim.session === 'literature-session-1' && claim.createdBy.kind === 'resident' && claim.status === 'unverified')).toBe(true)
    const first = indexed.find(paper => paper.key === 'arxiv:2412.00001')!
    expect(first.index).toMatchObject({ state: 'indexed', route: 'arxiv-source', rowId: 'row-1' })
  })

  it('does not poll a watch again before its interval and reports nothing new afterwards', async () => {
    const { t } = await run()
    expect(await t.service.poll(ADA)).toMatchObject({ polled: 0, fresh: 0 })
    await t.clock.advance(61 * 60_000)
    expect(await t.service.poll(ADA)).toMatchObject({ polled: 2, fresh: 0, notified: 0 })
    expect(t.intervention.requests).toHaveLength(2)
  })

  it('shares one poll between concurrent callers', async () => {
    const t = await boot()
    await t.service.addWatch(watchOf(ARXIV))
    const [a, b] = await Promise.all([t.service.poll(ADA), t.service.poll(ADA)])
    expect(a).toBe(b)
    expect(t.scholar.calls.filter(call => call.startsWith('search'))).toHaveLength(1)
  })

  it('keeps papers across a restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await boot({ media })
    await first.service.addWatch(watchOf(ARXIV))
    await first.service.poll(ADA)
    await first.dispose()
    booted = undefined
    const second = await boot({ media })
    expect(second.service.papers(ADA).length).toBe(3)
    expect(second.service.watches(ADA)).toHaveLength(1)
  })

  it('ranks by score and stops at the paper bound', async () => {
    const t = await boot({ config: { maxPapersPerPoll: 2 } })
    await t.service.addWatch(watchOf(ARXIV))
    const report = await t.service.poll(ADA)
    expect(report.fresh).toBe(2)
    expect(t.service.papers(ADA).map(paper => paper.key).sort()).toEqual(['arxiv:2412.00001', 'arxiv:2412.00003'])
  })
})

describe('ranked digest', () => {
  async function digestBoot(config = {}) {
    const t = await boot({ config: { notifyThreshold: 0.95, indexNotified: false, ...config }, preferences: { 'interest.genomics': 'gene panel screening', 'style.dark': 'dark mode' } })
    t.scholar.venue$ = scholarPapers()['openreview'] ?? []
    t.scholar.service.dailyPapers = () => Promise.resolve({ source: 'huggingface', papers: [], excluded: 0, cached: false, retrievedAt: '' })
    await t.service.addWatch(watchOf(ARXIV))
    await t.service.addWatch(watchOf({ kind: 'openreview', venueId: 'ICLR.cc/2027/Conference' }))
    return t
  }

  it('keeps the scored papers for the digest, best first, and hands them out once', async () => {
    const t = await digestBoot()
    const report = await t.service.poll(ADA)
    expect(report).toMatchObject({ notified: 1, digest: 2, indexed: 0 })
    expect(t.service.digest(ADA).map(paper => [paper.key, paper.score])).toEqual([['arxiv:2412.00003', 0.8], ['openreview:note-77', 0.6]])
    expect(await t.service.takeDigest(ADA)).toEqual([])
    t.service.registerCampaigns({ name: 'late', active: () => [] })
    const taken = await boot({ config: { notifyThreshold: 0.95, indexNotified: false, digestMinPapers: 2 } })
    await taken.service.addWatch(watchOf(ARXIV))
    taken.scholar.search$ = { arxiv: scholarPapers()['arxiv']!.slice(2) }
    await taken.service.poll(ADA)
    expect(await taken.service.takeDigest(ADA)).toEqual([])
  })

  it('hands out the digest when enough papers wait and not again before the interval', async () => {
    const t = await digestBoot({ digestMinPapers: 1, digestMaxPapers: 1 })
    await t.service.poll(ADA)
    const taken = await t.service.takeDigest(ADA)
    expect(taken.map(paper => [paper.key, paper.triage, paper.digestedAt])).toEqual([['arxiv:2412.00003', 'digested', t.clock.now().getTime()]])
    expect(await t.service.takeDigest(ADA)).toEqual([])
    expect(t.service.papers(ADA, { triage: 'digest', limit: 1 })).toHaveLength(1)
    await t.clock.advance(25 * 3_600_000)
    expect((await t.service.takeDigest(ADA)).map(paper => paper.key)).toEqual(['openreview:note-77'])
    expect(t.service.papers(ADA, { triage: 'digested' })).toHaveLength(2)
  })

  it('sends notifications up to the bound and keeps the rest for the digest', async () => {
    const t = await boot({ config: { maxNotifiesPerPoll: 1, indexNotified: false } })
    await t.service.addWatch(watchOf(ARXIV))
    const report = await t.service.poll(ADA)
    expect(report).toMatchObject({ notified: 1, digest: 1 })
  })

  it('stores a paper for the digest and reports the stage when the intervention service refuses', async () => {
    const t = await boot({ config: { indexNotified: false } })
    await t.service.addWatch(watchOf(ARXIV))
    t.intervention.failNext(new Error('policy down'))
    const report = await t.service.poll(ADA)
    expect(report.paperFailures).toEqual([{ paper: 'arxiv:2412.00001', stage: 'notify', code: 'LITERATURE_NOTIFY_FAILED' }])
    expect(t.service.papers(ADA, { triage: 'digest' }).map(paper => paper.key)).toEqual(['arxiv:2412.00001'])
  })
})

describe('campaigns and interests', () => {
  it('scores a campaign watch against its campaign only, plus the stated interests', async () => {
    const t = await boot({ campaigns: [SPARSE_CAMPAIGN, { id: SPARSE_CAMPAIGN.id.replace('sparse', 'other') as typeof SPARSE_CAMPAIGN.id, title: 'Protein folding', keywords: ['kernels'] }] })
    await t.service.addWatch(watchOf(ARXIV, 'campaign-sparse'))
    await t.service.poll(ADA)
    expect(t.service.papers(ADA).find(paper => paper.key === 'arxiv:2412.00002')?.score).toBe(0)
  })

  it('records a failure for a watch whose campaign is not active and retries after the interval', async () => {
    const t = await boot({ campaigns: [] })
    const watch = await t.service.addWatch(watchOf(ARXIV, 'campaign-sparse'))
    const report = await t.service.poll(ADA)
    expect(report.failures).toEqual([{ watch: watch.id, code: 'LITERATURE_CAMPAIGN_INACTIVE' }])
    expect(t.service.watches(ADA)[0]?.lastFailure?.code).toBe('LITERATURE_CAMPAIGN_INACTIVE')
    expect((await t.service.poll(ADA)).polled).toBe(0)
    await t.clock.advance(61 * 60_000)
    expect((await t.service.poll(ADA)).polled).toBe(1)
  })

  it('removes a campaign source with its disposer', async () => {
    const t = await boot({ campaigns: [] })
    const remove = t.service.registerCampaigns({ name: 'x', active: () => [SPARSE_CAMPAIGN] })
    await t.service.addWatch(watchOf(ARXIV))
    remove()
    await t.service.poll(ADA)
    expect(t.service.papers(ADA).every(paper => paper.score === 0)).toBe(true)
  })

  it('scores interests only from preferences with the configured prefix', async () => {
    const t = await boot({ campaigns: [], preferences: { 'interest.kernels': 'sparse attention', 'tone.short': 'sparse attention' } })
    await t.service.addWatch(watchOf(ARXIV))
    await t.service.poll(ADA)
    expect(t.service.papers(ADA).find(paper => paper.key === 'arxiv:2412.00003')?.matches).toEqual(['interest:interest.kernels (attention, sparse)'])
  })
})

describe('feed watches', () => {
  const feed = { kind: 'feed', source: 'lab-blog', flow: 'F1', resource: 'https://lab-blog.example.invalid/rss' } as const

  it('replays recorded feed items: one cited paper per arXiv id, DOI, or item', async () => {
    const reader = feedReader()
    const t = await boot({ feeds: reader, preferences: { 'interest.genomics': 'gene panel screening' }, config: { indexNotified: false } })
    await t.service.addWatch(watchOf(feed))
    await t.service.addWatch(watchOf(ARXIV))
    const report = await t.service.poll(ADA)
    expect(reader.reads).toEqual(['lab-blog/F1/https://lab-blog.example.invalid/rss'])
    expect(report.fresh).toBe(6)
    const keys = t.service.papers(ADA).map(paper => paper.key).sort()
    expect(keys).toEqual(['arxiv:2412.00001', 'arxiv:2412.00002', 'arxiv:2412.00003', 'doi:10.1234/panel.2026.9', 'feed:post-1', 'feed:post-4'])
    const blog = t.service.papers(ADA).find(paper => paper.key === 'feed:post-1')!
    expect(blog.candidate).toMatchObject({ origin: 'feed', venue: 'Lab Blog', publishedAt: '2026-11-30T00:53:20.000Z' })
    expect(blog.triage).toBe('notified')
    expect(t.service.papers(ADA).find(paper => paper.key === 'doi:10.1234/panel.2026.9')).toMatchObject({ triage: 'notified', score: 0.6 })
  })

  it('fails the watch loudly without a reader or a subscription, and cuts items to the paper bound', async () => {
    const none = await boot()
    const watch = await none.service.addWatch(watchOf(feed))
    expect((await none.service.poll(ADA)).failures).toEqual([{ watch: watch.id, code: 'LITERATURE_SOURCE_FAILED' }])
    await none.dispose()
    const unowned = await boot({ feeds: feedReader(feedItems(), false) })
    await unowned.service.addWatch(watchOf(feed))
    expect((await unowned.service.poll(ADA)).failures[0]?.code).toBe('LITERATURE_SOURCE_FAILED')
    await unowned.dispose()
    const capped = await boot({ feeds: feedReader(), config: { maxPapersPerPoll: 1 } })
    await capped.service.addWatch(watchOf(feed))
    expect((await capped.service.poll(ADA)).fresh).toBe(1)
  })
})

describe('source failures', () => {
  it('reports each failing watch with its code and polls the others', async () => {
    const t = await boot()
    const arxiv = await t.service.addWatch(watchOf(ARXIV))
    await t.service.addWatch(watchOf({ kind: 'openreview', venueId: 'ICLR.cc/2027/Conference' }))
    await t.service.addWatch(watchOf({ kind: 'author', authorId: '12' }))
    await t.service.addWatch(watchOf({ kind: 'citations', paperId: 'ARXIV:2412.00001' }))
    t.scholar.service.search = () => Promise.reject(scholarFailure('SCHOLAR_RATE_LIMITED'))
    const report = await t.service.poll(ADA)
    expect(report.failures).toEqual([{ watch: arxiv.id, code: 'LITERATURE_SOURCE_FAILED' }])
    expect(report.fresh).toBe(1)
    expect(t.scholar.calls).toEqual(['venue:ICLR.cc/2027/Conference', 'author:12', 'citations:ARXIV:2412.00001'])
    expect(t.service.watches(ADA).find(watch => watch.id === arxiv.id)?.lastFailure?.code).toBe('LITERATURE_SOURCE_FAILED')
  })

  it('clears the failure after a successful poll', async () => {
    const t = await boot()
    t.scholar.failWith = scholarFailure()
    await t.service.addWatch(watchOf(DAILY))
    expect((await t.service.poll(ADA)).failures).toHaveLength(1)
    expect(t.service.watches(ADA)[0]?.lastFailure?.code).toBe('LITERATURE_SOURCE_FAILED')
    t.scholar.failWith = undefined
    await t.clock.advance(61 * 60_000)
    await t.service.poll(ADA)
    expect(t.service.watches(ADA)[0]).toMatchObject({ lastPolledAt: t.clock.now().getTime() })
    expect(t.service.watches(ADA)[0]?.lastFailure).toBeUndefined()
  })

  it('surfaces an abort instead of recording a failure', async () => {
    const t = await boot()
    await t.service.addWatch(watchOf(ARXIV))
    const controller = new AbortController()
    t.scholar.service.search = () => {
      controller.abort(new Error('stop'))
      return Promise.reject(new Error('aborted'))
    }
    await expect(t.service.poll(ADA, controller.signal)).rejects.toThrow('aborted')
    expect(t.service.watches(ADA)[0]?.lastFailure).toBeUndefined()
  })
})

describe('indexing', () => {
  async function noted() {
    const t = await boot({ config: { indexNotified: false } })
    await t.service.addWatch(watchOf(ARXIV))
    await t.service.poll(ADA)
    return t
  }

  it('indexes on request, once, and returns the stored result the second time', async () => {
    const t = await noted()
    const first = await t.service.index(ADA, paperKey('arxiv:2412.00001'))
    expect(first).toMatchObject({ state: 'indexed', route: 'arxiv-source' })
    expect(await t.service.index(ADA, paperKey('arxiv:2412.00001'))).toEqual(first)
    expect(t.scholar.calls.filter(call => call.startsWith('archive'))).toHaveLength(1)
  })

  it('shares one run between concurrent index calls', async () => {
    const t = await noted()
    const key = paperKey('arxiv:2412.00001')
    const [a, b] = await Promise.all([t.service.index(ADA, key), t.service.index(ADA, key)])
    expect(a).toBe(b)
  })

  it('refuses an unknown paper and a resident without a Session to cite', async () => {
    const t = await noted()
    expect((await codeOf(t.service.index(ADA, paperKey('arxiv:9999.99999')))).code).toBe('LITERATURE_PAPER_NOT_FOUND')
    await t.dispose()
    const lonely = await boot({ claimOrigin: false, config: { indexNotified: false } })
    await lonely.service.addWatch(watchOf(ARXIV))
    await lonely.service.poll(ADA)
    const error = await codeOf(lonely.service.index(ADA, paperKey('arxiv:2412.00001')))
    expect(error.code).toBe('LITERATURE_CLAIM_ORIGIN_UNAVAILABLE')
    expect(lonely.service.papers(ADA).find(paper => paper.key === 'arxiv:2412.00001')?.index).toBeUndefined()
  })

  it('stores a failed index with its code, fails loudly, and reports it from a poll', async () => {
    const t = await boot()
    t.scholar.archive$ = scholarFailure('SCHOLAR_NOT_FOUND')
    await t.service.addWatch(watchOf(ARXIV))
    const report = await t.service.poll(ADA)
    expect(report.paperFailures).toEqual([
      { paper: 'arxiv:2412.00001', stage: 'index', code: 'LITERATURE_NO_FULL_TEXT' },
      { paper: 'arxiv:2412.00003', stage: 'index', code: 'LITERATURE_NO_FULL_TEXT' },
    ])
    expect(t.service.papers(ADA).find(paper => paper.key === 'arxiv:2412.00001')?.index).toMatchObject({ state: 'failed', code: 'LITERATURE_NO_FULL_TEXT' })
    expect(t.database.rows.size).toBe(0)
    t.scholar.archive$ = rsaArchive()
    await expect(t.service.index(ADA, paperKey('arxiv:2412.00001'))).resolves.toMatchObject({ state: 'indexed' })
  })

  it('stores a failed index when the database refuses the row', async () => {
    const t = await noted()
    t.database.failWith = new LiteratureError('refused', 'LITERATURE_DATABASE_FAILED')
    expect((await codeOf(t.service.index(ADA, paperKey('arxiv:2412.00001')))).code).toBe('LITERATURE_DATABASE_FAILED')
    expect(t.service.papers(ADA).find(paper => paper.key === 'arxiv:2412.00001')?.index).toMatchObject({ state: 'failed', code: 'LITERATURE_DATABASE_FAILED' })
  })

  it('cites the open-access URL route and refuses a paper nothing can cite', async () => {
    const t = await boot({ config: { indexNotified: false, extractionOrder: ['unpaywall'] }, pdf: pdfExtractor({
      format: 'pdf', abstract: undefined, equations: [], contentHash: 'd'.repeat(64),
      floats: [], sections: [{ title: 'Results', page: 2, text: 'Accuracy reaches 70% on the benchmark.' }],
    }) })
    t.scholar.openAccess$ = { pdfUrl: 'https://repo.example.invalid/p.pdf' }
    t.scholar.daily$ = [{ source: 'huggingface', id: 'x1', title: 'Sparse attention routing for long context', authors: [], doi: '10.5555/abc' }]
    await t.service.addWatch(watchOf(DAILY))
    await t.service.poll(ADA)
    const key = paperKey('doi:10.5555/abc')
    expect(await t.service.index(ADA, key)).toMatchObject({ state: 'indexed', route: 'unpaywall' })
    const claim = t.evidence.listClaims({})[0]!
    const source = t.evidence.getSource(t.evidence.linksOf(claim.id)[0]!.sourceId)!
    expect(source).toMatchObject({ kind: 'doi', locator: '10.5555/abc', page: 2, section: 'Results' })
    t.scholar.daily$ = [{ source: 'huggingface', id: 'x2', title: 'Sparse attention routing long context', authors: [] }]
    await t.service.addWatch(watchOf({ kind: 'daily-papers' }, 'campaign-sparse'))
    await t.clock.advance(61 * 60_000)
    await t.service.poll(ADA)
    expect((await codeOf(t.service.index(ADA, paperKey('huggingface:x2')))).code).toBe('LITERATURE_INPUT_INVALID')
  })

  it('cites a URL when the paper has neither an arXiv id nor a DOI', async () => {
    const t = await boot({ config: { indexNotified: false, extractionOrder: ['europe-pmc'] } })
    t.scholar.search$['europe-pmc'] = []
    t.web.text('https://www.ebi.ac.uk/europepmc/webservices/rest/PMC7/fullTextXML', fixtureText('europe-pmc-fulltext.xml'))
    t.scholar.daily$ = [{ source: 'huggingface', id: 'PMC7', title: 'Sparse attention routing for long context', authors: [], url: 'https://huggingface.co/papers/x' }]
    t.options.scholar.search = () => Promise.reject(new Error('unused'))
    await t.service.addWatch(watchOf(DAILY))
    await t.service.poll(ADA)
    const error = await codeOf(t.service.index(ADA, paperKey('huggingface:PMC7')))
    expect(error.code).toBe('LITERATURE_NO_FULL_TEXT')
  })
})

describe('disposal', () => {
  it('refuses calls after disposal', async () => {
    const t = await boot()
    await t.service.dispose()
    const refused: Promise<unknown>[] = [
      t.service.addWatch(watchOf(ARXIV)), t.service.removeWatch(ADA, 'w-1' as never), t.service.takeDigest(ADA),
    ]
    for (const call of refused) expect((await codeOf(call)).code).toBe('LITERATURE_CLOSED')
    for (const call of [() => t.service.poll(ADA), () => t.service.index(ADA, paperKey('arxiv:1'))]) {
      expect(() => call()).toThrow(/disposed/u)
    }
  })

  it('aborts a poll in flight', async () => {
    const t = await boot()
    await t.service.addWatch(watchOf(ARXIV))
    const reasonOf = (signal: AbortSignal): Error => signal.reason instanceof Error ? signal.reason : new Error('aborted')
    t.scholar.service.search = (_request, signal?: AbortSignal) => new Promise((_resolve, reject) => {
      if (signal?.aborted === true) reject(reasonOf(signal))
      signal?.addEventListener('abort', () => { reject(reasonOf(signal)) }, { once: true })
    })
    const running = t.service.poll(ADA)
    await t.service.dispose()
    expect((await codeOf(running)).code).toBe('LITERATURE_CLOSED')
  })
})

export type { PollReport }

describe('ranking ties and aborts', () => {
  const TWIN = {
    source: 'arxiv', title: 'Long context twin', authors: ['T. Author'],
    abstract: 'A note on long context windows.',
  } as const

  async function tied() {
    const t = await boot({ config: { notifyThreshold: 1, digestMinPapers: 1, digestMaxPapers: 10 } })
    t.scholar.search$ = {
      arxiv: [
        { ...TWIN, id: '2501.00003', arxivId: '2501.00003', url: 'https://arxiv.org/abs/2501.00003' },
        { ...TWIN, id: '2501.00002', arxivId: '2501.00002', url: 'https://arxiv.org/abs/2501.00002', publishedAt: '2026-12-01' },
        { ...TWIN, id: '2501.00001', arxivId: '2501.00001', url: 'https://arxiv.org/abs/2501.00001', publishedAt: '2026-12-04' },
        { ...TWIN, id: '2501.00000', arxivId: '2501.00000', url: 'https://arxiv.org/abs/2501.00000' },
      ],
    }
    await t.service.addWatch(watchOf(ARXIV))
    return t
  }

  it('orders equal scores dated-before-undated, newest first, then by key', async () => {
    const t = await tied()
    const report = await t.service.poll(ADA)
    expect(report).toMatchObject({ fresh: 4, notified: 0, digest: 4 })
    const order = ['arxiv:2501.00001', 'arxiv:2501.00002', 'arxiv:2501.00000', 'arxiv:2501.00003']
    expect(t.service.digest(ADA).map(paper => paper.key)).toEqual(order)
    expect((await t.service.takeDigest(ADA)).map(paper => paper.key)).toEqual(order)
  })

  it('keeps a strict weak ordering across dated, undated, and malformed-date ties regardless of input order', async () => {
    const a = { ...TWIN, id: 'a', arxivId: undefined, url: 'https://example.invalid/a', publishedAt: '2026-12-01' }
    const b = { ...TWIN, id: 'b', arxivId: undefined, url: 'https://example.invalid/b' }
    const c = { ...TWIN, id: 'c', arxivId: undefined, url: 'https://example.invalid/c', publishedAt: '2026-12-04' }
    const d = { ...TWIN, id: 'd', arxivId: undefined, url: 'https://example.invalid/d', publishedAt: 'not-a-date' }
    const expected = ['arxiv:c', 'arxiv:a', 'arxiv:b', 'arxiv:d']

    for (const input of [[a, b, c, d], [d, c, b, a], [b, a, d, c]]) {
      const t = await boot({ config: { notifyThreshold: 1, digestMinPapers: 1, digestMaxPapers: 10 } })
      t.scholar.search$ = { arxiv: input }
      await t.service.addWatch(watchOf(ARXIV))
      await t.service.poll(ADA)
      expect(t.service.digest(ADA).map(paper => paper.key)).toEqual(expected)
      await t.dispose()
      booted = undefined
    }

    // Also verify runPoll().slice(0, maxPapersPerPoll) keeps the two dated papers regardless of input order.
    for (const input of [[a, b, c, d], [b, d, a, c]]) {
      const t = await boot({ config: { notifyThreshold: 1, maxPapersPerPoll: 2 } })
      t.scholar.search$ = { arxiv: input }
      await t.service.addWatch(watchOf(ARXIV))
      await t.service.poll(ADA)
      expect(t.service.digest(ADA).map(paper => paper.key)).toEqual(['arxiv:c', 'arxiv:a'])
      await t.dispose()
      booted = undefined
    }
  })

  it('surfaces an abort raised while notifying', async () => {
    const t = await boot()
    await t.service.addWatch(watchOf(ARXIV))
    const controller = new AbortController()
    t.intervention.notify = () => {
      controller.abort(new Error('stop'))
      return Promise.reject(new Error('notify aborted'))
    }
    await expect(t.service.poll(ADA, controller.signal)).rejects.toThrow(/refused the notification/u)
  })

  it('propagates poll AbortSignal into indexing without trying fallbacks or storing a failure', async () => {
    const t = await boot()
    await t.service.addWatch(watchOf(ARXIV))
    const controller = new AbortController()
    const seenSignals: (AbortSignal | undefined)[] = []
    t.scholar.service.arxivSource = (_request, signal?: AbortSignal) => {
      seenSignals.push(signal)
      controller.abort(new Error('stop'))
      return Promise.reject(new Error('index aborted'))
    }
    await expect(t.service.poll(ADA, controller.signal)).rejects.toThrow('stop')
    expect(seenSignals).toHaveLength(1)
    expect(seenSignals[0]?.aborted).toBe(true)
    expect(t.scholar.calls.filter(call => call.startsWith('open-access'))).toEqual([])
    expect(t.service.papers(ADA).find(paper => paper.key === 'arxiv:2412.00001')?.index).toBeUndefined()
  })

  it('rejects index immediately for an already-aborted signal and supports non-Error abort reasons', async () => {
    const t = await boot({ config: { indexNotified: false } })
    await t.service.addWatch(watchOf(ARXIV))
    await t.service.poll(ADA)
    const key = paperKey('arxiv:2412.00001')

    const already = new AbortController()
    already.abort('string-reason')
    await expect(t.service.index(ADA, key, already.signal)).rejects.toThrow('string-reason')
    expect(t.scholar.calls.filter(call => call.startsWith('archive'))).toEqual([])
    expect(t.service.papers(ADA).find(paper => paper.key === key)?.index).toBeUndefined()
  })

  it('does not persist a failed index state when disposed mid-index', async () => {
    const media = new MemoryStorageMedia()
    const t = await boot({ media, config: { indexNotified: false } })
    await t.service.addWatch(watchOf(ARXIV))
    await t.service.poll(ADA)
    const key = paperKey('arxiv:2412.00001')
    const started = Promise.withResolvers<undefined>()
    t.scholar.service.arxivSource = (_request, signal?: AbortSignal) => new Promise((_resolve, reject) => {
      started.resolve(undefined)
      signal?.addEventListener('abort', () => {
        reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
      }, { once: true })
    })

    const running = t.service.index(ADA, key)
    await started.promise
    await t.service.dispose()
    expect((await codeOf(running)).code).toBe('LITERATURE_CLOSED')
    await t.dispose()
    booted = undefined

    const reopened = await boot({ media, config: { indexNotified: false } })
    expect(reopened.service.papers(ADA).find(paper => paper.key === key)?.index).toBeUndefined()
  })

  it('does not persist claims or failure when extractPaper resolves after abort', async () => {
    const t = await boot({ config: { indexNotified: false } })
    await t.service.addWatch(watchOf(ARXIV))
    await t.service.poll(ADA)
    const key = paperKey('arxiv:2412.00001')
    const controller = new AbortController()
    t.scholar.service.arxivSource = (request) => {
      controller.abort(new Error('late-abort'))
      return Promise.resolve({ id: request.id, bytes: rsaArchive(), sha256: 'a'.repeat(64), retrievedAt: '2026-12-05T00:00:00.000Z' })
    }
    await expect(t.service.index(ADA, key, controller.signal)).rejects.toThrow('late-abort')
    await Promise.resolve()
    expect(t.database.rows.size).toBe(0)
    expect(t.service.papers(ADA).find(paper => paper.key === key)?.index).toBeUndefined()
  })

  it('isolates caller aborts on coalesced index calls and aborts underlying work only when all callers cancel', async () => {
    const t = await boot({ config: { indexNotified: false } })
    await t.service.addWatch(watchOf(ARXIV))
    await t.service.poll(ADA)
    const key = paperKey('arxiv:2412.00001')

    const gate = Promise.withResolvers<Uint8Array>()
    const signals: (AbortSignal | undefined)[] = []
    t.scholar.service.arxivSource = (request, signal?: AbortSignal) => {
      signals.push(signal)
      return gate.promise.then(bytes => ({ id: request.id, bytes, sha256: 'a'.repeat(64), retrievedAt: '2026-12-05T00:00:00.000Z' }))
    }

    // Caller 1 aborts while caller 2 continues: underlying signal stays active and caller 2 succeeds.
    const c1 = new AbortController()
    const c2 = new AbortController()
    const first = t.service.index(ADA, key, c1.signal)
    const second = t.service.index(ADA, key, c2.signal)
    c1.abort(new Error('caller-1-cancelled'))
    await expect(first).rejects.toThrow('caller-1-cancelled')
    expect(signals[0]?.aborted).toBe(false)
    gate.resolve(rsaArchive())
    expect(await second).toMatchObject({ state: 'indexed', route: 'arxiv-source' })

    // When the sole caller aborts, underlying signal aborts, slot clears, and a retry succeeds.
    const key2 = paperKey('arxiv:2412.00003')
    const c3 = new AbortController()
    const abortedGate = Promise.withResolvers<undefined>()
    t.scholar.service.arxivSource = (_request, signal?: AbortSignal) => new Promise((_resolve, reject) => {
      signals.push(signal)
      signal?.addEventListener('abort', () => {
        abortedGate.resolve(undefined)
        reject(new Error('underlying-aborted'))
      }, { once: true })
    })
    const third = t.service.index(ADA, key2, c3.signal)
    c3.abort(new Error('only-caller-cancelled'))
    await expect(third).rejects.toThrow('only-caller-cancelled')
    await abortedGate.promise
    expect(signals[1]?.aborted).toBe(true)
    expect(t.service.papers(ADA).find(paper => paper.key === key2)?.index).toBeUndefined()

    // Retry after cancellation starts fresh and succeeds (and surfaces underlying failure to a signal-bearing caller).
    t.scholar.service.arxivSource = () => Promise.reject(scholarFailure('SCHOLAR_NOT_FOUND'))
    const c4 = new AbortController()
    await expect(t.service.index(ADA, key2, c4.signal)).rejects.toThrow(/every extraction route failed/u)
  })

  it('re-reads the latest paper row before saving index state so concurrent takeDigest updates are preserved', async () => {
    const t = await boot({
      campaigns: [],
      preferences: { 'interest.attention': 'sparse attention routing long context' },
      config: { notifyThreshold: 0.95, digestMinPapers: 1, digestMaxPapers: 10, indexNotified: false },
    })
    await t.service.addWatch(watchOf(ARXIV))
    await t.service.poll(ADA)
    const key = paperKey('arxiv:2412.00001')
    const keyFail = paperKey('arxiv:2412.00003')

    const gate = Promise.withResolvers<Uint8Array>()
    const started = Promise.withResolvers<undefined>()
    t.scholar.service.arxivSource = (request, signal?: AbortSignal) => {
      started.resolve(undefined)
      signal?.addEventListener('abort', () => { gate.reject(new Error('aborted')) }, { once: true })
      return gate.promise.then(bytes => ({ id: request.id, bytes, sha256: 'a'.repeat(64), retrievedAt: '2026-12-05T00:00:00.000Z' }))
    }

    const indexing = t.service.index(ADA, key)
    await started.promise
    const taken = await t.service.takeDigest(ADA)
    expect(taken.map(paper => paper.key)).toEqual([key, keyFail])
    const digestedAt = taken.find(paper => paper.key === key)?.digestedAt
    expect(digestedAt).toBeDefined()

    gate.resolve(rsaArchive())
    expect(await indexing).toMatchObject({ state: 'indexed', route: 'arxiv-source' })
    const saved = t.service.papers(ADA).find(paper => paper.key === key)
    expect(saved).toMatchObject({ triage: 'digested', digestedAt, index: { state: 'indexed', route: 'arxiv-source' } })

    // Also verify failure path preserves concurrent row fields.
    t.scholar.service.arxivSource = () => Promise.reject(scholarFailure('SCHOLAR_NOT_FOUND'))
    await expect(t.service.index(ADA, keyFail)).rejects.toThrow(/every extraction route failed/u)
    const failedSaved = t.service.papers(ADA).find(paper => paper.key === keyFail)
    expect(failedSaved).toMatchObject({ triage: 'digested', digestedAt, index: { state: 'failed', code: 'LITERATURE_NO_FULL_TEXT' } })
  })
})
