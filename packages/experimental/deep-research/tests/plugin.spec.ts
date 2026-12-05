import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import * as evidencePlugin from '@moonweaveai/dsh-experimental-evidence'
import * as verifyPlugin from '@moonweaveai/dsh-experimental-verify'
import { afterEach, describe, expect, it } from 'vitest'
import * as deepResearchPlugin from '../src/index.ts'
import {
  CITATION_VERIFIER_KIND,
  Config,
  resolveSettings,
  type ConfigInput,
} from '../src/index.ts'
import {
  FakeWebSearch,
  bootDeepResearch,
  rejectedDeepResearchCode,
  researchRequest,
  type BootedDeepResearch,
} from './support/harness.ts'

let ctx: Context | undefined
let booted: BootedDeepResearch | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
  await ctx?.fiber.dispose()
  ctx = undefined
})

async function bootModule(config: ConfigInput = {}, withVerify = true): Promise<Context> {
  ctx = new Context()
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(evidencePlugin, evidencePlugin.Config({}))
  if (withVerify) {
    await ctx.plugin(verifyPlugin, verifyPlugin.Config({}))
  }
  await ctx.plugin(deepResearchPlugin, Config(config))
  return ctx
}

describe('deep-research plugin & configuration', () => {
  it('mounts ctx.deepResearch and registers the citation verifier with ctx.verifiers', async () => {
    const context = await bootModule()
    expect(deepResearchPlugin.name).toBe('deep-research')
    expect(deepResearchPlugin.inject).toEqual(['evidence'])
    expect(context.deepResearch.settings.minIndependentSources).toBe(2)
    expect(context.verifiers.kinds()).toContain(CITATION_VERIFIER_KIND)
  })

  it('registers the citation verifier automatically when ctx.verifiers mounts after deep-research', async () => {
    const context = await bootModule({}, false)
    expect(context.get('verifiers')).toBeUndefined()
    await context.plugin(verifyPlugin, verifyPlugin.Config({}))
    expect(context.verifiers.kinds()).toContain(CITATION_VERIFIER_KIND)
  })

  it('unregisters the citation verifier and withdraws ctx.deepResearch on plugin disposal', async () => {
    ctx = new Context()
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(evidencePlugin, evidencePlugin.Config({}))
    await ctx.plugin(verifyPlugin, verifyPlugin.Config({}))
    const fiber = ctx.plugin(deepResearchPlugin, Config({}))
    await fiber.await()
    expect(ctx.verifiers.kinds()).toContain(CITATION_VERIFIER_KIND)
    const service = ctx.deepResearch

    await fiber.dispose()
    expect(ctx.verifiers.kinds()).not.toContain(CITATION_VERIFIER_KIND)
    expect(ctx.get('deepResearch')).toBeUndefined()
    expect(await rejectedDeepResearchCode(service.run(researchRequest()))).toBe('DEEP_RESEARCH_CLOSED')
  })

  it('applies documented defaults through Config({})', () => {
    expect(Config({})).toMatchObject({
      maxSubQuestions: 6,
      maxDepth: 2,
      maxBreadth: 4,
      maxSourcesPerRun: 24,
      minIndependentSources: 2,
      maxClaimsPerSource: 8,
      maxExcerptChars: 1000,
      maxDocumentChars: 200_000,
      timeoutMs: 300_000,
      scholarSources: ['openalex', 'semantic-scholar', 'arxiv'],
      citationSupportThreshold: 0.45,
      citationMinKeywordLength: 3,
      rubricPassScore: 0.75,
      workflowMaxTotalAgents: 12,
      subagentProvider: 'spawn',
    })
  })

  it('fails loud on unknown configuration keys before anything registers', async () => {
    ctx = new Context()
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(evidencePlugin, evidencePlugin.Config({}))
    await expect(
      ctx.plugin(deepResearchPlugin, Object.assign(Config({}), { unknownLimit: 99 })),
    ).rejects.toThrow(/unknown config key "unknownLimit"/)
    expect(ctx.get('deepResearch')).toBeUndefined()
  })

  it('fails loud on invalid limits, duplicate scholar sources, and impossible source thresholds', () => {
    expect(() => Config({ maxSubQuestions: 0 })).toThrow()
    expect(() => Config({ maxExcerptChars: 10 })).toThrow()
    expect(() => Config({ citationSupportThreshold: 0 })).toThrow()
    expect(() => Config({ rubricPassScore: 1.5 })).toThrow()
    expect(() => resolveSettings({ ...Config({}), minIndependentSources: 5, maxSourcesPerRun: 3 }))
      .toThrow(/minIndependentSources must not exceed maxSourcesPerRun/)
    expect(() => resolveSettings({ ...Config({}), scholarSources: ['arxiv', 'arxiv'] }))
      .toThrow(/duplicate scholarSources entry "arxiv"/)
    expect(() => resolveSettings({ ...Config({}), subagentProvider: '   ' }))
      .toThrow(/subagentProvider must be non-empty/)
  })

  it('aborts in-flight research runs on service disposal', async () => {
    let started!: () => void
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    const stallingSearch = new FakeWebSearch((_query, _max) => new Promise((_resolve, reject) => {
      started()
      // Never resolves unless aborted by disposal; rejection handled via signal below.
      void reject
    }))
    // Custom port that listens to AbortSignal cleanly.
    booted = await bootDeepResearch({
      ports: {
        webSearch: {
          search: (_req, signal) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () =>{  reject(new Error('aborted')) })
            started()
          }),
        },
      },
    })
    void stallingSearch
    const pending = rejectedDeepResearchCode(booted.deepResearch.run(researchRequest()))
    await running
    await booted.dispose()
    booted = undefined
    expect(await pending).toBe('DEEP_RESEARCH_CLOSED')
  })
})
