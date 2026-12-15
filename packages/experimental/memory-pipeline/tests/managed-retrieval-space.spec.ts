/** Managed space provenance across authorized source indexing, writes, and retrieval. */

import type { ManagedEmbeddingSpace } from '@moonweaveai/orsus-experimental-memory-models'
import { expect, it, onTestFinished, vi } from 'vitest'
import { InMemoryStorageAdapter } from '../src/adapters/in-memory-storage.ts'
import { createMemoryMathAdapter } from '../src/adapters/math-adapter.ts'
import type { EmbeddingSelection } from '../src/embedding-selection.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import { getSourceEmbeddingIdentity } from '../src/source-embeddings.ts'
import { createStubModelPort, makePrincipal, semanticTestVector } from './helpers.ts'

const eco: ManagedEmbeddingSpace = {
  id: 'eco-space', modelId: 'test/eco', modelRevision: 'eco-revision', dimensions: 16, maxInputTokens: 128,
  pooling: 'last_valid_token', queryTemplateVersion: 'test', documentTemplateVersion: 'none',
}
const balanced: ManagedEmbeddingSpace = {
  ...eco, id: 'balanced-space', modelId: 'test/balanced', modelRevision: 'balanced-revision', dimensions: 32,
}
const namespace = 'user:local'
const timestamp = '2026-06-01T12:00:00.000Z'

function sourceFingerprint(space: ManagedEmbeddingSpace): string | undefined {
  const selection: EmbeddingSelection = { id: space.id, dimensions: space.dimensions, managed: space, encoder: space }
  return getSourceEmbeddingIdentity(selection)?.model_fingerprint
}

function embedResult(space: ManagedEmbeddingSpace, texts: readonly string[]) {
  return {
    vectors: texts.map(text => semanticTestVector(text, space.dimensions)),
    embedding_space_id: space.id, model_id: space.modelId, model_revision: space.modelRevision,
    tokens_used: texts.length, latency_ms: 0, cache_hit: false,
  }
}

it('pins the source fingerprint and fact geometry across an in-flight pack rotation', async () => {
  let running: ManagedEmbeddingSpace | undefined
  const storage = new InMemoryStorageAdapter()
  onTestFinished(() => { storage.close() })
  const unified = vi.spyOn(storage, 'searchUnifiedDense')
  const pipeline = new MemoryPipeline({
    math: createMemoryMathAdapter(), storage,
    models: {
      ...createStubModelPort(),
      currentEmbeddingSpace: () => running,
      async resolveEmbeddingSpace() {
        running ??= eco
        return running
      },
      async embed(input) {
        const active = running
        if (active === undefined || input.embedding_space_id !== active.id) throw new Error('Wrong selected space')
        if (active.id === eco.id) running = balanced
        return embedResult(active, input.texts)
      },
    },
  })
  const principal = makePrincipal('managed-space', [namespace])
  const search = () => pipeline.search(principal, {
    namespace, query: 'find the source', retrieval_mode: 'dense_only', graph_expansion: false,
  })
  expect(pipeline.config.runtime.embedding_space_id).not.toBe(eco.id)
  await search()
  await search()
  running = eco
  await search()

  expect(unified.mock.calls.map(([input]) => [input.embedding_space_id, input.query_vector.length]))
    .toEqual([[eco.id, 16], [balanced.id, 32], [eco.id, 16]])
  expect(sourceFingerprint(eco)).not.toBe(sourceFingerprint(balanced))
})

it('uses the same managed geometry for a durable source job and subsequent dense Recall', async () => {
  const storage = new InMemoryStorageAdapter()
  onTestFinished(() => { storage.close() })
  const embed = vi.fn<MemoryModelPort['embed']>().mockImplementation(async (input) => {
    if (input.embedding_space_id !== balanced.id) throw new Error('Wrong selected space')
    return embedResult(balanced, input.texts)
  })
  const pipeline = new MemoryPipeline({
    math: createMemoryMathAdapter(), storage, now: () => new Date(timestamp),
    models: { ...createStubModelPort(), currentEmbeddingSpace: () => balanced, embed },
  })
  const principal = makePrincipal('managed-sources', [namespace])
  const service = { ...principal, principal_id: 'fixture-encoder', actor_type: 'service' } as const
  const text = 'The quartz instrument passed inspection.'
  const ingested = await pipeline.ingest(principal, {
    namespace, session_id: 'fixture', source_id: 'test', source_event_id: 'one', idempotency_key: 'one',
    speaker_id: 'test-operator', speaker_role: 'user', content: text, event_time: timestamp,
  })
  expect(embed).not.toHaveBeenCalled()
  await pipeline.drainSourceEncoding(service, namespace)
  const recall = await pipeline.search(principal, {
    namespace, query: 'quartz instrument', retrieval_mode: 'dense_only',
    navigate_sources: false, disable_reranker: true,
  })
  expect(embed.mock.calls.map(([input]) => [input.embedding_space_id, input.role])).toEqual([
    [balanced.id, 'document'], [balanced.id, 'query'],
  ])
  expect(recall.candidates).toMatchObject([{
    text, source_refs: [{ observation_id: ingested.observation_id }],
  }])
})

it('passes the selected geometry to a sourced fact write and refuses another encoder’s response', async () => {
  const storage = new InMemoryStorageAdapter()
  onTestFinished(() => { storage.close() })
  const embed = vi.fn<MemoryModelPort['embed']>()
    .mockImplementationOnce(async ({ texts }) => embedResult(balanced, texts))
    .mockImplementationOnce(async ({ texts }) => embedResult(eco, texts))
  const committed = vi.spyOn(storage, 'commitConsolidation')
  const pipeline = new MemoryPipeline({
    math: createMemoryMathAdapter(), storage, now: () => new Date(timestamp),
    models: { ...createStubModelPort(), currentEmbeddingSpace: () => balanced, embed },
  })
  const principal = makePrincipal('managed-facts', [namespace])
  const text = 'The quartz instrument passed inspection.'
  const source = await pipeline.ingest(principal, {
    namespace, session_id: 'fixture', source_id: 'test', source_event_id: 'one', idempotency_key: 'one',
    speaker_id: 'test-operator', speaker_role: 'user', content: text, event_time: timestamp,
  })
  const propose = (subject: string) => pipeline.proposeFacts(principal, {
    namespace,
    actions: [{
      kind: 'new', target_fact_id: null,
      proposition: {
        subject_id: subject, predicate: 'inspection', value: 'passed', statement: text,
        polarity: 'positive', modality: 'reported', qualifiers: {}, category: 'fact', cardinality: 'multiple',
        epistemic_kind: 'reported_fact',
      },
      relation_to_prior: 'independent', valid_from: null, valid_to: null, time_precision: 'unknown', time_basis: 'unknown',
      source_refs: [{ observation_id: source.observation_id, start: 0, end: text.length, source_content_hash: source.content_sha256 }],
      reason_code: 'new_evidence', brief_justification: '', uncertainty: 'low', mandatory_constraint: false,
    }],
  })
  await propose('instrument-one')
  await propose('instrument-two')
  expect(embed.mock.calls.map(([input]) => input.embedding_space_id)).toEqual([balanced.id, balanced.id])
  const first = committed.mock.calls[0]?.[0].actions[0]
  expect(first?.embedding_space_id).toBe(balanced.id)
  expect(first?.embedding_vector).toHaveLength(balanced.dimensions)
  const second = committed.mock.calls[1]?.[0].actions[0]
  expect(second).not.toHaveProperty('embedding_vector')
  expect(second).not.toHaveProperty('embedding_space_id')
})
