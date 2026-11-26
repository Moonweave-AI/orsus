import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { DomainError } from '@moonweaveai/dsh-storage-domain'
import type { DutyService } from '@moonweaveai/dsh-experimental-duty'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import {
  Config, SignalsEngine, SignalsInvalid, apply, createSignalsPlugin, inject, name,
} from '../src/index.ts'
import { signalDomainSpec, storyDomainSpec } from '../src/schema.ts'
import { START, contexts } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

function ports(ctx: Context): void {
  const duties: DutyService = {
    registerSource: () => () => undefined,
    deliver: () => Promise.reject(new Error('unused')),
    ledger: () => Promise.resolve([]),
    pause: () => Promise.resolve(),
    resume: () => Promise.resolve(),
    isPaused: () => false,
    setTriageHandler: () => undefined,
    registerLifecycleAdmission: () => () => undefined,
    beforeDelivery: () => () => undefined,
  }
  const residents: ResidentService = {
    provision: () => Promise.reject(new Error('unused')),
    get: () => undefined,
    list: () => [],
    amendCharter: () => Promise.reject(new Error('unused')),
    openThread: () => Promise.reject(new Error('unused')),
    threads: () => [],
    archive: () => Promise.reject(new Error('unused')),
    reactivate: () => Promise.reject(new Error('unused')),
    activateProbation: () => Promise.reject(new Error('unused')),
    validateCharter: () => Promise.resolve(),
    registerCharterResolver: () => () => undefined,
    registerIdentityMessage: () => () => undefined,
    onChange: () => () => undefined,
    registerAdmissionPrecondition: () => () => undefined,
    registerThreadAdmissionPrecondition: () => () => undefined,
    roleTitles: () => undefined,
    registerRoleTitles: () => () => undefined,
    rename: () => Promise.reject(new Error('Unexpected rename')),
  }
  ctx.provide('duties', duties)
  ctx.provide('residents', residents)
}

async function context(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  return ctx
}

describe('plugin wiring', () => {
  it('publishes the name, the injected services, and package-owned defaults', () => {
    expect(name).toBe('signals')
    expect(inject).toEqual(['storageDomain', 'duties', 'residents'])
    expect(Config({})).toEqual({
      storyWindowHours: 72,
      noveltyWindowDays: 30,
      relevanceThreshold: 0.25,
      entityOverlapMin: 1,
      embeddingSimilarityMin: 0.55,
      embeddingDimensions: 64,
      maxBodyChars: 4_000,
      maxTitleChars: 200,
      maxSignalChars: 100_000,
      maxUrlChars: 2_000,
      maxDedupeChars: 512,
      maxEntities: 32,
      maxSignalsPerStory: 10_000,
      maxSignalsPerSource: 20,
      maxStories: 1_000,
      maxSignals: 10_000,
      maxSourceChars: 200,
      defaultCredibility: 0.4,
      sourceCredibility: [],
    })
    expect(() => Config({ storyWindowHours: 0 })).toThrow()
    expect(() => Config({ embeddingDimensions: 7 })).toThrow()
  })

  it('rejects an unknown key and a repeated credibility source before opening a domain', async () => {
    const ctx = await context()
    const unknown = { ...Config({}), extra: true }
    await expect(apply(ctx, unknown)).rejects.toThrow(SignalsInvalid)
    await expect(apply(ctx, unknown)).rejects.toThrow(/unknown config key/)
    expect(ctx.storageDomain.get('signal')).toBeUndefined()
    const duplicated = Config({
      sourceCredibility: [
        { source: 'feed:alpha', weight: 0.2 },
        { source: 'feed:alpha', weight: 0.4 },
      ],
    })
    await expect(apply(ctx, duplicated)).rejects.toThrow(/listed twice/)
    expect(ctx.storageDomain.get('signal')).toBeUndefined()
    ports(ctx)
    await apply(ctx, Config({}))
    expect(ctx.signals.stories()).toEqual([])
  })

  it('closes the signal domain when the story domain is already open', async () => {
    const ctx = await context()
    const story = await ctx.storageDomain.open(storyDomainSpec)
    await expect(apply(ctx, Config({}))).rejects.toBeInstanceOf(DomainError)
    const signal = await ctx.storageDomain.open(signalDomainSpec)
    await signal.close()
    await story.close()
  })

  it('closes both domains when startup fails after they open', async () => {
    const ctx = await context()
    ports(ctx)
    const spy = vi.spyOn(SignalsEngine.prototype, 'recover').mockRejectedValueOnce(new Error('recover failed'))
    try {
      await expect(ctx.plugin(
        createSignalsPlugin({ clock: createFakeClock(START) }),
        Config({}),
      )).rejects.toThrow(/recover failed/)
    } finally {
      spy.mockRestore()
    }
    const signal = await ctx.storageDomain.open(signalDomainSpec)
    const story = await ctx.storageDomain.open(storyDomainSpec)
    await signal.close()
    await story.close()
  })
})
