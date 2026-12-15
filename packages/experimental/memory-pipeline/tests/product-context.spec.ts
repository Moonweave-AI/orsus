import { Context } from '@moonweaveai/cordis'
import { ResidentId, formatCompiledMemoryPrompt } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { describe, expect, it, vi } from 'vitest'
import { createOrsusCtxLlmAdapter } from '../src/adapters/orsus-ctx-llm.ts'
import { applyMemoryPipelineBridge, OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import { sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

describe('Orsus product memory context', () => {
  it('presents the same literal source evidence in layered recall and Studio within the caller budget', async () => {
    const ctx = new Context()
    const tenantId = 'product_context'
    const resident = ResidentId('planner')
    const namespace = 'agent_private:planner' as const
    const principal = makePrincipal(tenantId, [namespace], { principalId: resident })
    const { pipeline } = createTestPipeline({ config: { recall: { max_context_tokens: 768 } } })
    const fiber = ctx.plugin({ apply: applyMemoryPipelineBridge }, { pipeline, tenantId })
    try {
      await fiber
      const byObservation = new Map<string, { text: string; eventTime: string; hash: string }>()
      for (const [session_id, event_time, content] of [
        ['late', '2026-01-25T09:00:00.000Z', 'I filed the orchard receipt.'],
        ['early', '2026-01-12T12:00:00.000Z', 'I sent the orchard invoice 📎.'],
      ] as const) {
        const receipt = await pipeline.ingest(principal, {
          idempotency_key: session_id,
          namespace,
          session_id,
          source_id: 'chat',
          source_event_id: session_id,
          event_time,
          speaker_id: 'Mara',
          speaker_role: 'user',
          content,
        })
        byObservation.set(receipt.observation_id, { text: content, eventTime: event_time, hash: receipt.content_sha256 })
        await pipeline.flushSession(principal, { namespace, session_id })
      }

      const query = 'orchard invoice receipt'
      const layered = await ctx.memory.compileLayered({ residentId: resident, query })
      const text = formatCompiledMemoryPrompt(layered)
      expect(layered.facts).toEqual([])
      expect(layered.trustFloor).toBe('untrusted')
      expect(layered.readerReceipt?.renderedHash).toBe(sha256Hex(text))
      expect(layered.sourceEvidence?.map(item => item.text)).toEqual([...byObservation.values()].reverse().map(item => item.text))
      for (const item of layered.sourceEvidence ?? []) {
        const original = byObservation.get(item.observationId)
        if (original === undefined) throw new Error('Presented source does not match an admitted observation')
        expect(item).toMatchObject({
          scope: { layer: 'agent', id: resident },
          start: 0,
          end: Array.from(original.text).length,
          sourceContentHash: original.hash,
          offsetUnit: 'unicode_code_point',
          eventTime: original.eventTime,
          speakerId: 'Mara',
        })
        expect(layered.readerReceipt?.presentedIds).toContain(item.memoryVersionId)
        expect(text).toContain(item.text)
        expect(text).toContain(item.ref)
        expect(Array.from(text).slice(item.renderedStart, item.renderedEnd).join('')).toBe(item.text)
      }

      const restricted = await ctx.memory.compileLayered({ residentId: resident, minTrust: 'verified', query })
      expect(restricted.sourceEvidence).toEqual([])
      expect(formatCompiledMemoryPrompt(restricted)).not.toContain('orchard receipt')

      const tiny = await ctx.memory.compileLayered({ residentId: resident, query, tokenBudget: 4 })
      expect(tiny.tokens).toBeLessThanOrEqual(4)
      expect(formatCompiledMemoryPrompt(tiny)).toBe('')
      expect(tiny.sourceEvidence).toEqual([])
      expect(tiny.readerReceipt?.presentedIds).toEqual([])

      const engine = ctx.memoryEngine
      if (engine === undefined) throw new Error('Memory Studio service was not registered')
      const evidence = await engine.searchWithEvidenceGaps(resident, { query })
      expect(evidence.tokenBudgetMax).toBe(768)
      expect(evidence.sourceEvidence).toEqual(layered.sourceEvidence)
      expect(evidence.candidates.flatMap(candidate => candidate.sourceCitations).map(citation => citation.ref))
        .toEqual(evidence.sourceEvidence?.map(item => item.ref))
      const tinyEvidence = await engine.searchWithEvidenceGaps(resident, { query, tokenBudget: 4 })
      expect(tinyEvidence.candidates).toEqual([])
      expect(tinyEvidence.counterEvidence).toEqual([])
      expect(tinyEvidence.tokenBudgetUsed).toBeLessThanOrEqual(4)
    } finally {
      await fiber.dispose()
    }
  })

  it('projects ranked fact IDs and forwards only intentionally requested time slices', async () => {
    const ctx = new Context()
    const { pipeline, storage } = createTestPipeline()
    vi.spyOn(storage, 'searchDense').mockResolvedValue([])
    vi.spyOn(storage, 'searchUnifiedDense').mockResolvedValue([])
    const search = vi.spyOn(pipeline, 'search')
    const fiber = ctx.plugin({ apply: applyMemoryPipelineBridge }, { pipeline })
    try {
      await fiber
      const resident = ResidentId('ranked')
      const shared = { resident, validFrom: new Date(Date.now() - 60_000), trust: 'untrusted' } as const
      const fact = await ctx.memory.remember({
        ...shared,
        statement: 'Tungsten crates',
        entities: ['Tungsten'],
        source: { session: SessionId('fact-source'), seq: 1 },
      })
      await ctx.memory.remember({
        ...shared,
        statement: 'Summer holiday',
        entities: ['Summer'],
        source: { session: SessionId('fact-source'), seq: 2 },
      })
      const query = { resident, text: 'Tungsten crates', limit: 5 }
      const recalled = await ctx.memory.recall(query)
      expect(recalled.map(item => item.id)).toEqual([fact])
      expect(recalled[0]?.untrustedMarker).toBe(true)
      expect(search.mock.calls.at(-1)?.[2]?.evidenceMode).toBe('fact')
      expect(search.mock.calls.at(-1)?.[1]).not.toHaveProperty('valid_time')
      expect(search.mock.calls.at(-1)?.[1]).not.toHaveProperty('recorded_time_cutoff')

      await ctx.memory.setFactPinned(resident, fact, true)
      const layered = await ctx.memory.compileLayered({
        residentId: resident,
        query: query.text,
        kinds: ['fact'],
        tokenBudget: 1_000,
      })
      expect(layered.facts[0]).toMatchObject({ id: fact, pinned: true })
      expect(search.mock.calls.at(-1)?.[1]).not.toHaveProperty('recorded_time_cutoff')

      const asOf = new Date()
      await ctx.memory.compile(query, { asOf, tokenBudget: 1_000 })
      expect(search.mock.calls.at(-1)?.[1]).toMatchObject({
        valid_time: { relation: 'at', at_utc: asOf.toISOString() },
        recorded_time_cutoff: asOf.toISOString(),
      })
      const replacementAt = new Date(Date.now() + 60_000)
      const replacement = await ctx.memory.remember({
        ...shared,
        validFrom: replacementAt,
        statement: 'Tungsten crates moved to aisle seven',
        entities: ['Tungsten'],
        source: { session: SessionId('fact-source'), seq: 3 },
        supersedes: fact,
      })
      expect((await ctx.memory.recall(query)).map(item => item.id)).toEqual([fact])
      expect((await ctx.memory.recall({ ...query, asOf: replacementAt, recordedBy: new Date() })).map(item => item.id))
        .toEqual([replacement])
      await ctx.memory.pauseFact(resident, fact, true)
      await expect(ctx.memory.recall(query)).resolves.toEqual([])
    } finally {
      await fiber.dispose()
    }
  })

  it('rejects source recall if the product LLM route is missing', async () => {
    const ctx = new Context()
    const { pipeline: base } = createTestPipeline()
    const pipeline = new MemoryPipeline({
      storage: base.storage,
      models: createOrsusCtxLlmAdapter({ ctx }),
      math: base.math,
      config: base.config,
    })
    const fiber = ctx.plugin({ apply: applyMemoryPipelineBridge }, { pipeline })
    try {
      await fiber
      await expect(ctx.memory.compile({
        resident: ResidentId('r'),
        text: 'latest plan',
        limit: 5,
      }, { tokenBudget: 512 })).rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED' })
    } finally {
      await fiber.dispose()
    }
  })

  it('validates operational limits when Cordis mounts the configured plugin', async () => {
    const ctx = new Context()
    const fiber = ctx.plugin(OrsusMemoryEnginePlugin, {
      path: ':memory:',
      pipeline: { recall: { source_neighbor_radius: -1 } },
    })
    try {
      await expect(Promise.resolve(fiber)).rejects.toThrow(/source_neighbor_radius/u)
    } finally {
      await fiber.dispose()
    }
  })
})
