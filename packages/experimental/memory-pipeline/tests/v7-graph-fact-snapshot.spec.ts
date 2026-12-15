/** Verify that exact graph hydration and subject expansion share a bitemporal view. */

import { randomUUID } from 'node:crypto'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { InMemoryStorageAdapter } from '../src/adapters/in-memory-storage.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import type { CompleteMemoryStoragePort } from '../src/ports.ts'
import type { QualifiedNamespace, ValidTimeFilter } from '../src/types.ts'
import { sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const namespace: QualifiedNamespace = 'user:graph-snapshot'
const otherNamespace: QualifiedNamespace = 'user:graph-snapshot-other'
const hiddenNamespace: QualifiedNamespace = 'user:graph-snapshot-hidden'
const initial = '2026-01-01T00:00:00.000Z'
const early = '2026-01-03T00:00:00.000Z'
const transition = '2026-01-04T00:00:00.000Z'
const beforeRecording = '2026-01-05T00:00:00.000Z'
const correction = '2026-01-06T00:00:00.000Z'
const future = '2026-01-10T00:00:00.000Z'

async function verifySnapshots(storage: CompleteMemoryStoragePort): Promise<void> {
  if (storage.getFactsByIds === undefined || storage.listActiveFactsBySubject === undefined) {
    throw new Error('Expected snapshot storage support')
  }
  const getFacts = storage.getFactsByIds.bind(storage)
  const listFacts = storage.listActiveFactsBySubject.bind(storage)
  expect(storage.supportsFactReadSnapshots).toBe(true)
  const tenant = `snapshot_${randomUUID()}`
  let now = initial
  const { pipeline } = createTestPipeline({ storage, now: () => new Date(now) })
  const principal = makePrincipal(tenant, [namespace, otherNamespace, hiddenNamespace])
  const space = 'snapshot-fixture-space'
  const queryVector = [1, 0, 0, 0, 0, 0, 0, 0]
  const weakerVector = [0.6, 0.8, 0, 0, 0, 0, 0, 0]
  await storage.ensureManagedEmbeddingSpace?.(tenant, {
    id: space, modelId: 'snapshot-fixture', modelRevision: 'snapshot-v1', dimensions: queryVector.length,
    maxInputTokens: 100, pooling: 'mean_token', queryTemplateVersion: 'fixture', documentTemplateVersion: 'fixture',
  })

  const save = async (input: {
    readonly id: string
    readonly namespace: QualifiedNamespace
    readonly subject: string
    readonly valid: string
    readonly recorded: string
    readonly prior?: string | undefined
    readonly validTo?: string
    readonly text?: string
    readonly vector?: readonly number[]
  }) => {
    now = input.recorded
    const text = input.text ?? `${input.subject} supports ${input.id}.`
    const obs = await pipeline.ingest(principal, {
      namespace: input.namespace,
      source_id: 'snapshot_fixture',
      session_id: input.id,
      source_event_id: input.id,
      idempotency_key: input.id,
      speaker_id: 'Operator',
      speaker_role: 'user',
      event_time: input.valid,
      content: text,
    })
    const [fact] = await storage.commitConsolidation({
      tenant_id: tenant,
      namespace: input.namespace,
      pipeline_version: 'snapshot-test',
      expected_scope_epoch: 0,
      episode_id: null,
      source_observation_ids: [obs.observation_id],
      now_iso: now,
      actions: [{
        new_fact_id: input.id,
        slot_key: `${input.subject}:supports`,
        proposition_key: `${input.subject}:supports:${input.id}`,
        independent_families: [obs.observation_id],
        model_run_id: null,
        ...(input.vector === undefined ? {} : { embedding_space_id: space, embedding_vector: input.vector }),
        action: {
          kind: input.prior === undefined ? 'new' : 'update',
          target_fact_id: input.prior ?? null,
          relation_to_prior: input.prior === undefined ? 'independent' : 'temporally_supersedes',
          ...(input.prior === undefined ? {} : { change_type: 'supersedes' }),
          valid_from: input.valid,
          valid_to: input.validTo ?? null,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          source_refs: [{ observation_id: obs.observation_id, start: 0, end: text.length, source_content_hash: sha256Hex(text) }],
          reason_code: input.prior === undefined ? 'new_evidence' : 'state_change',
          brief_justification: 'Source statement.',
          uncertainty: 'low',
          proposition: {
            subject_id: input.subject,
            predicate: 'supports',
            value: input.id,
            statement: text,
            polarity: 'positive',
            modality: 'fact',
            qualifiers: {},
            category: 'state',
            cardinality: 'multiple',
            epistemic_kind: 'observed_fact',
          },
        },
      }],
    })
    if (fact === undefined) throw new Error('Expected a committed fact')
    return { id: fact.fact_id, observationId: obs.observation_id }
  }

  const subject = 'Transit Desk'
  const { id: old, observationId } = await save({ id: 'old-state', namespace, subject, valid: initial, recorded: initial })
  const { id: next } = await save({ id: 'new-state', namespace, subject, valid: transition, recorded: correction, prior: old })
  const { id: futureId } = await save({ id: 'scheduled', namespace, subject, valid: future, recorded: initial })
  await save({ id: 'wrong-case', namespace, subject: 'transit desk', valid: initial, recorded: initial })
  const { id: otherId } = await save({ id: 'cross-scope', namespace: otherNamespace, subject, valid: initial, recorded: initial })
  const ids = [old, next, futureId, otherId]
  const query = { tenant_id: tenant, namespaces: [namespace], subject_ids: [subject], match_exact: true, limit: 1 }
  const views = [
    { valid: beforeRecording, recorded: beforeRecording, id: old, revision: 1 },
    { valid: early, recorded: correction, id: old, revision: 2 },
    { valid: transition, recorded: correction, id: next, revision: 1 },
  ]
  for (const view of views) {
    const snapshot = { valid_at_utc: view.valid, recorded_at_utc: view.recorded }
    const bySubject = await listFacts({ ...query, snapshot })
    const byId = await getFacts(tenant, [namespace], ids, { snapshot })
    expect(bySubject.map(fact => [fact.fact_id, fact.revision])).toEqual([[view.id, view.revision]])
    expect(byId.map(fact => [fact.fact_id, fact.revision])).toEqual([[view.id, view.revision]])
  }

  const { id: rankedOutside } = await save({
    id: 'ranked-outside', subject: 'North instrument', namespace,
    valid: early, validTo: transition, recorded: initial,
    text: 'barometer barometer barometer barometer barometer', vector: queryVector,
  })
  const { id: rankedInside } = await save({
    id: 'ranked-inside', subject: 'South instrument', namespace: otherNamespace,
    valid: transition, validTo: beforeRecording, recorded: initial,
    text: 'A barometer is fitted to the south instrument panel.', vector: weakerVector,
  })
  const { id: rankedHidden } = await save({
    id: 'ranked-hidden', subject: 'Private instrument', namespace: hiddenNamespace,
    valid: transition, validTo: beforeRecording, recorded: initial,
    text: 'barometer barometer barometer barometer barometer barometer', vector: queryVector,
  })
  const rankQuery = { tenant_id: tenant, namespaces: [namespace, otherNamespace], limit: 1 }
  async function assertRanked(
    validTime: ValidTimeFilter,
    expectedId: string,
    recordedTime = correction,
    queryText = 'barometer',
    vector = queryVector,
    revision = 1,
  ) {
    const input = { ...rankQuery, valid_time: validTime, recorded_time_cutoff: recordedTime, factCandidates: 'current_revision' as const }
    const queries = [
      storage.searchBm25({ ...input, query: queryText }),
      storage.searchDense({ ...input, embedding_space_id: space, query_vector: vector }),
    ]
    for (const rows of await Promise.all(queries)) {
      expect(rows.map(row => [row.object_id, row.revision])).toEqual([[expectedId, revision]])
    }
  }
  await assertRanked({ relation: 'any' }, rankedOutside)
  await assertRanked({ relation: 'before', to_utc: transition }, rankedOutside)
  await assertRanked({ relation: 'after', from_utc: transition }, rankedInside)
  await assertRanked({ relation: 'between', from_utc: transition, to_utc: beforeRecording }, rankedInside)
  const range = await storage.searchByTimeRange({
    ...rankQuery, start_utc: transition, end_utc: transition, recorded_time_cutoff: correction, limit: 30,
  })
  const rangeIds = range.facts.map(fact => fact.fact_id)
  expect(rangeIds).toContain(rankedInside)
  expect(rangeIds).not.toContain(rankedOutside)
  expect(rangeIds).not.toContain(rankedHidden)

  const correctionVector = [0, 0, 1, 0, 0, 0, 0, 0]
  const predecessor = await save({
    id: 'old-revision', subject: 'Pressure station', namespace, valid: initial, recorded: initial,
    text: 'A manometer measures hydraulic pressure here.', vector: correctionVector,
  })
  await save({
    id: 'new-revision', subject: 'Pressure station', namespace, valid: transition, recorded: correction,
    prior: predecessor.id, text: 'The calibrated manometer measures pressure now.', vector: correctionVector,
  })
  await assertRanked({ relation: 'at', at_utc: early }, predecessor.id, beforeRecording, 'manometer', correctionVector)
  await assertRanked({ relation: 'at', at_utc: early }, predecessor.id, correction, 'manometer', correctionVector, 2)

  const beforeVector = [0, 0, 0, 1, 0, 0, 0, 0]
  const beforeMatch = await save({
    id: 'before-match', subject: 'Eastern instrument', namespace: otherNamespace,
    valid: early, validTo: transition, recorded: initial,
    text: 'A hygrometer is fitted to the eastern instrument panel.',
    vector: [0, 0, 0, 0.6, 0.8, 0, 0, 0],
  })
  const afterMatch = await save({
    id: 'after-match', subject: 'Western instrument', namespace,
    valid: transition, validTo: beforeRecording, recorded: initial,
    text: 'hygrometer hygrometer hygrometer hygrometer hygrometer', vector: beforeVector,
  })
  await assertRanked({ relation: 'any' }, afterMatch.id, correction, 'hygrometer', beforeVector)
  await assertRanked({ relation: 'before', to_utc: transition }, beforeMatch.id, correction, 'hygrometer', beforeVector)

  now = future
  await pipeline.forget(principal, {
    request_id: 'delete-old-graph-source',
    idempotency_key: 'delete-old-graph-source',
    namespace,
    target_observation_ids: [observationId],
    reason: 'Remove graph source',
  })
  const firstView = { valid_at_utc: initial, recorded_at_utc: beforeRecording }
  expect(await listFacts({ ...query, snapshot: firstView })).toEqual([])
  expect(await getFacts(tenant, [namespace], [old], { snapshot: firstView })).toEqual([])
}

describe('Graph fact snapshots', () => {
  it('uses both time axes in ephemeral SQLite', async () => {
    const storage = new InMemoryStorageAdapter()
    onTestFinished(() => { storage.close() })
    await verifySnapshots(storage)
  })
  it('uses both time axes in PostgreSQL', async () => {
    const engine = await createMigratedTestEngine()
    onTestFinished(() => engine.close())
    await verifySnapshots(new PgStorageAdapter(engine))
  })
})
