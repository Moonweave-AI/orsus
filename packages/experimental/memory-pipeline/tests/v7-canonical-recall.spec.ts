/** Ranked source evidence through the canonical Recall entry point. */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { InMemoryStorageAdapter } from '../src/adapters/in-memory-storage.ts'
import type { QualifiedNamespace } from '../src/types.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const NAMESPACE: QualifiedNamespace = 'user:visible'
const OTHER: QualifiedNamespace = 'user:private'
const TENANT = 'canonical_recall'
const SPACE = 'canonical_recall_space'
const VALID_AT = '2026-02-03T00:00:00.000Z'
const RECORDED_AT = '2026-02-10T00:00:00.000Z'
const QUERY = 'gearbox inventory threshold'

describe('canonical source retrieval', () => {
  it('ranks indexed verbatim passages using independent temporal axes and scoped visibility', async () => {
    const storage = new InMemoryStorageAdapter()
    onTestFinished(() => { storage.close() })
    let now = new Date('2026-03-01T00:00:00Z')
    const { pipeline, models } = createTestPipeline({
      storage,
      config: { recall: { candidate_per_branch: 1 }, runtime: { embedding_space_id: SPACE } },
      now: () => now,
    })
    models.currentEmbeddingSpace = () => ({
      id: SPACE, dimensions: 1024, modelId: 'Qwen/Qwen3-Embedding-0.6B', modelRevision: 'pinned-test-rev-001',
      maxInputTokens: 1024, pooling: 'mean_token', queryTemplateVersion: '1', documentTemplateVersion: '1',
    })
    const writer = makePrincipal(TENANT, [NAMESPACE, OTHER])
    const reader = makePrincipal(TENANT, [NAMESPACE])
    const encoder = makePrincipal(TENANT, [NAMESPACE, OTHER], { actorType: 'service', deletableNamespaces: [] })
    async function addPassage(
      namespace: QualifiedNamespace, id: string, text: string, recorded: string, event = '2026-02-02T12:00:00.000Z',
    ) {
      const session = `session_${id}`
      now = new Date(recorded)
      const receipt = await pipeline.ingest(writer, {
        namespace,
        session_id: session,
        source_id: 'source',
        source_event_id: id,
        idempotency_key: id,
        speaker_id: 'operator',
        speaker_role: 'user',
        content: text,
        event_time: event,
      })
      expect(receipt).toMatchObject({ source_materialization: 'searchable_text', accepted_at: recorded })
      const [source] = await storage.getSourcePassages({
        tenant_id: TENANT, namespaces: [namespace],
        sources: [{ namespace, observation_id: receipt.observation_id }],
        source_time: { kind: 'event', valid_time: { relation: 'any' } },
        recorded_time_cutoff: recorded, limit: 1,
      })
      if (source === undefined) throw new Error('Expected an automatically indexed source atom')
      return source
    }

    const visible = await addPassage(NAMESPACE, 'passage_visible', 'The gearbox inventory threshold is twelve racks.', '2026-02-08T12:00:00.000Z')
    await addPassage(NAMESPACE, 'passage_late', QUERY, '2026-02-12T12:00:00.000Z')
    await addPassage(NAMESPACE, 'passage_future', QUERY, '2026-02-05T12:00:00.000Z', '2026-02-05T12:00:00.000Z')
    await addPassage(OTHER, 'passage_private', `${QUERY} private`, '2026-02-05T12:00:00.000Z')

    now = new Date('2026-03-01T00:00:00Z')
    await pipeline.drainSourceEncoding(encoder, NAMESPACE)
    await pipeline.drainSourceEncoding(encoder, OTHER)
    const result = await pipeline.search(reader, {
      namespace: NAMESPACE,
      query: QUERY,
      valid_time: { relation: 'at', at_utc: '2026-02-02T19:00:00-05:00' },
      recorded_time_cutoff: RECORDED_AT,
      graph_expansion: false,
      disable_reranker: true,
    })

    expect(result.plan.valid_time).toEqual({ relation: 'at', at_utc: VALID_AT })
    expect(result.plan.recorded_time_cutoff).toBe(RECORDED_AT)
    expect(result.candidates).toMatchObject([{
      object_id: visible.passage_id,
      object_kind: 'raw_passage',
      text: 'The gearbox inventory threshold is twelve racks.',
      channel_ranks: { bm25: 1, dense: 1, temporal: 1 },
    }])
    expect(result.candidates[0]?.rrf_score).toBeCloseTo(3 / (60 + 1))
    const pack = await pipeline.buildContext(reader, { namespace: NAMESPACE, retrieval: result, budget: { memory_tokens: 2_000 } })
    expect(pack.raw_evidence.map(item => item.text)).toEqual([visible.text])
    expect(pack.presented_source_spans).toMatchObject([
      { observation_id: visible.observation_id, start: 0, end: visible.end_code_point },
    ])
  })

  it('does not run a range query for date-like text in an ordinary query', async () => {
    const storage = new InMemoryStorageAdapter()
    onTestFinished(() => { storage.close() })
    const rangeSearch = vi.spyOn(storage, 'searchByTimeRange')
    const { pipeline } = createTestPipeline({ storage })
    const reader = makePrincipal(TENANT, [NAMESPACE])
    const query = 'Was the revision tagged 2026-03-31 released?'

    await pipeline.search(reader, {
      namespace: NAMESPACE,
      query,
      retrieval_mode: 'bm25_only',
    })

    expect(rangeSearch).not.toHaveBeenCalled()
  })
})
