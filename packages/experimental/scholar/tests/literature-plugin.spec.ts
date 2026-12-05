/** Real composition: the plugin mounted through a Cordis context with the real evidence ledger and storage domain. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import type { AgendaProvider } from '@moonweaveai/dsh-experimental-duty'
import { Config as EvidenceConfig, createEvidencePlugin } from '@moonweaveai/dsh-experimental-evidence'
import { SessionId } from '@moonweaveai/dsh-session'
import * as defaultPlugin from '../src/literature.ts'
import { createLiteraturePlugin, name } from '../src/literature.ts'
import { ADA, BASE_CONFIG, ScholarFake, WebFake, interventionFake, rsaArchive, scholarPapers, userModelFake } from './support/literature-harness.ts'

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
})
