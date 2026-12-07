/** Real composition: the plugin mounted through a Cordis context with the real evidence ledger and storage domain. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { AgendaProvider } from '@moonweaveai/cantilune-experimental-duty'
import { Config as EvidenceConfig, createEvidencePlugin } from '@moonweaveai/cantilune-experimental-evidence'
import { SessionId } from '@moonweaveai/cantilune-session'
import * as defaultPlugin from '../src/literature.ts'
import { createLiteraturePlugin, name } from '../src/literature.ts'
import { paperKey } from '../src/literature/ids.ts'
import { zoteroItemKey } from '../src/zotero/ids.ts'
import { ADA, BASE_CONFIG, ScholarFake, WebFake, interventionFake, pdfExtractor, rsaArchive, scholarPapers, userModelFake } from './support/literature-harness.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

interface Rig {
  readonly ctx: Context
  readonly scholar: ScholarFake
  readonly providers: Map<string, AgendaProvider>
  readonly disposed: string[]
  readonly intervention: ReturnType<typeof interventionFake>
}

async function boot(threads: readonly { state: 'open' | 'closed'; lastActivityAt: number; sessionId: SessionId }[] = []): Promise<Rig> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const clock = createFakeClock(new Date('2026-12-05T08:00:00Z'))
  await ctx.plugin(createEvidencePlugin({ clock }), EvidenceConfig({}))
  const scholar = new ScholarFake()
  scholar.search$ = { arxiv: scholarPapers()['arxiv'] ?? [] }
  const intervention = interventionFake()
  const providers = new Map<string, AgendaProvider>()
  const disposed: string[] = []
  ctx.provide('scholar', scholar.service as never)
  ctx.provide('intervention', intervention as never)
  ctx.provide('userModel', userModelFake({ 'interest.attention': 'sparse attention routing long context' }) as never)
  ctx.provide('workspaceDomain', {
    act: () => Promise.resolve({ ok: true, value: { id: 'doc-1' }, id: 'activity-1', patches: [] }),
    get: () => undefined,
  } as never)
  ctx.provide('web', new WebFake().service as never)
  ctx.provide('residents', { threads: () => threads } as never)
  ctx.provide('heartbeat', {
    registerAgenda: (agendaClass: string, provider: AgendaProvider) => {
      providers.set(agendaClass, provider)
      return () => { disposed.push(agendaClass); providers.delete(agendaClass) }
    },
  } as never)
  return { ctx, scholar, providers, disposed, intervention }
}

const CONFIG = {
  ...BASE_CONFIG, indexNotified: false,
  watches: [{ resident: ADA, kind: 'arxiv', categories: ['cs.LG'] }],
}

describe('literature plugin composition', () => {
  it('mounts ctx.literature with the seeded watch and registers the check and learn providers', async () => {
    const rig = await boot()
    await rig.ctx.plugin(createLiteraturePlugin({}), createLiteraturePlugin({}).Config(CONFIG))
    expect(rig.ctx.literature.watches(ADA).map(watch => watch.spec)).toEqual([{ kind: 'arxiv', categories: ['cs.LG'] }])
    expect([...rig.providers.keys()].sort()).toEqual(['check', 'learn'])
    expect(rig.providers.get('check')?.name).toBe('literature-check')
  })

  it('learn tick polls, notifies the paper above threshold, and hands out the digest', async () => {
    const rig = await boot()
    await rig.ctx.plugin(createLiteraturePlugin({}), createLiteraturePlugin({}).Config({ ...CONFIG, digestMinPapers: 1 }))
    const items = await rig.providers.get('learn')?.collect(ADA, new Date())
    expect(rig.scholar.calls[0]).toBe('search:arxiv::cs.LG')
    expect(rig.intervention.requests.length).toBeGreaterThan(0)
    expect(items?.every(item => item.kind === 'literature-digest')).toBe(true)
  })

  it('releases the domain and fails when a seeded watch is refused', async () => {
    const rig = await boot()
    const watches = [{ resident: ADA, kind: 'arxiv', categories: ['cs.LG'] }, { resident: ADA, kind: 'arxiv', categories: ['cs.CL'] }]
    const plugin = createLiteraturePlugin({})
    await expect(rig.ctx.plugin(plugin, plugin.Config({ ...CONFIG, maxWatchesPerResident: 1, watches }))).rejects.toThrow(/watch/iu)
    expect(rig.providers.size).toBe(0)
  })

  it('removes ctx.literature and both providers on disposal', async () => {
    const rig = await boot()
    const fiber = await rig.ctx.plugin(createLiteraturePlugin({}), createLiteraturePlugin({}).Config(CONFIG))
    await fiber.dispose()
    expect(rig.disposed.sort()).toEqual(['check', 'learn'])
    expect(rig.ctx.get('literature')).toBeUndefined()
  })

  it('cites the most recently active open thread of the resident', async () => {
    const rig = await boot([
      { state: 'closed', lastActivityAt: 9, sessionId: SessionId('closed') },
      { state: 'open', lastActivityAt: 1, sessionId: SessionId('old') },
      { state: 'open', lastActivityAt: 5, sessionId: SessionId('recent') },
    ])
    rig.scholar.archive$ = rsaArchive()
    await rig.ctx.plugin(createLiteraturePlugin({}), createLiteraturePlugin({}).Config({ ...CONFIG, indexNotified: true }))
    await rig.providers.get('learn')?.collect(ADA, new Date())
    const sessions = new Set(rig.ctx.evidence.listClaims({}).map(claim => claim.session))
    expect([...sessions]).toEqual([SessionId('recent')])
  })

  it('reports an index failure when the resident has no open thread', async () => {
    const rig = await boot()
    rig.scholar.archive$ = rsaArchive()
    await rig.ctx.plugin(createLiteraturePlugin({}), createLiteraturePlugin({}).Config({ ...CONFIG, indexNotified: true }))
    const items = await rig.providers.get('learn')?.collect(ADA, new Date())
    expect(items?.some(item => item.kind === 'literature-paper-failed' && item.summary.includes('LITERATURE_CLAIM_ORIGIN_UNAVAILABLE'))).toBe(true)
  })

  it('mounts through the module-level apply with production defaults', async () => {
    const rig = await boot()
    expect(defaultPlugin.name).toBe(name)
    const plugin = { name: defaultPlugin.name, inject: defaultPlugin.inject, apply: defaultPlugin.apply }
    await rig.ctx.plugin(plugin, defaultPlugin.Config(CONFIG))
    expect(rig.ctx.literature).toBeDefined()
  })

  it('fails loud at load for an unusable configuration and registers nothing', async () => {
    const rig = await boot()
    const error = vi.spyOn(rig.ctx.logger, 'warn').mockImplementation(() => {})
    await expect(rig.ctx.plugin(createLiteraturePlugin({}), createLiteraturePlugin({}).Config({ ...CONFIG, watches: [{ resident: ADA, kind: 'arxiv' }] }))).rejects.toThrow(/categories|arxiv/iu)
    expect(rig.providers.size).toBe(0)
    expect(error).toBeDefined()
  })

  it('resolves optional ctx.zotero dynamically across late mount, disposal, and reload', async () => {
    const rig = await boot([{ state: 'open', lastActivityAt: 10, sessionId: SessionId('zotero-session') }])
    rig.scholar.search$ = {
      arxiv: [
        { source: 'arxiv', id: '2601.00001', arxivId: '2601.00001', doi: '10.1234/z1', title: 'Sparse attention zotero one', authors: [] },
        { source: 'arxiv', id: '2601.00002', arxivId: '2601.00002', doi: '10.1234/z2', title: 'Sparse attention zotero two', authors: [] },
        { source: 'arxiv', id: '2601.00003', arxivId: '2601.00003', doi: '10.1234/z3', title: 'Sparse attention zotero three', authors: [] },
      ],
    }
    const pdf = pdfExtractor({
      format: 'pdf', abstract: 'From Zotero.', contentHash: 'e'.repeat(64),
      sections: [{ title: 'Results', page: 1, text: 'Accuracy improves by 3% on the benchmark.' }], equations: [], floats: [],
    })
    const plugin = createLiteraturePlugin({ pdf })
    await rig.ctx.plugin(plugin, plugin.Config({ ...CONFIG, extractionOrder: ['zotero'], indexNotified: false }))
    await rig.ctx.literature.poll(ADA)

    // Before zotero mounts, the route is skipped as not applicable.
    await expect(rig.ctx.literature.index(ADA, paperKey('arxiv:2601.00001'))).rejects.toThrow(/no extraction route applies/u)

    const makeZotero = (doi: string, url: string) => {
      let disposed = false
      const parentKey = zoteroItemKey('PARENT22')
      return {
        markDisposed: () => { disposed = true },
        service: {
          items: () => {
            if (disposed) return Promise.reject(new Error('ZOTERO_CLOSED'))
            return Promise.resolve({
              items: [{ key: parentKey, version: 1, itemType: 'journalArticle', doi, creators: [], tags: [], collections: [] }],
              total: 1, version: 1, truncated: false,
            })
          },
          children: () => Promise.resolve({
            items: [{
              key: zoteroItemKey('ATTACH22'), version: 1, itemType: 'attachment', parentItem: parentKey, creators: [], tags: [], collections: [],
              attachment: { linkMode: 'linked_url', contentType: 'application/pdf', url },
            }],
            total: 1, version: 1, truncated: false,
          }),
        },
      }
    }

    // Late mount: zotero becomes available after scholar-literature already started.
    const first = makeZotero('10.1234/z1', 'https://library.example.invalid/z1.pdf')
    const disposeFirst = rig.ctx.provide('zotero', first.service as never)
    expect(await rig.ctx.literature.index(ADA, paperKey('arxiv:2601.00001'))).toMatchObject({ state: 'indexed', route: 'zotero' })

    // Disposal: scholar-literature does not retain the stale instance.
    first.markDisposed()
    disposeFirst()
    await expect(rig.ctx.literature.index(ADA, paperKey('arxiv:2601.00002'))).rejects.toThrow(/no extraction route applies/u)

    // Reload: a new zotero instance is picked up dynamically.
    const second = makeZotero('10.1234/z3', 'https://library.example.invalid/z3.pdf')
    const disposeSecond = rig.ctx.provide('zotero', second.service as never)
    expect(await rig.ctx.literature.index(ADA, paperKey('arxiv:2601.00003'))).toMatchObject({ state: 'indexed', route: 'zotero' })
    expect(pdf.urls).toEqual(['zotero:https://library.example.invalid/z1.pdf', 'zotero:https://library.example.invalid/z3.pdf'])
    disposeSecond()
  })
})
