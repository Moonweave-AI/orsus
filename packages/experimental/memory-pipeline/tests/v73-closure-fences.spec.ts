import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEmbeddedMemoryStorage, EmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished } from 'vitest'
import { InMemoryStorageAdapter } from '../src/adapters/in-memory-storage.ts'
import type { AtomicConsolidationCommitInput, CompleteMemoryStoragePort, MemoryStoragePort } from '../src/ports.ts'
import type { ProposedKnowledgeAction, SourceRef } from '../src/types.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const tenant = 'closure-test'
const namespace = 'project:closure-test'
const session = 'case'
const start = '2026-01-01T00:00:00.000Z'
const end = '2026-02-01T00:00:00.000Z'
const transaction = '2026-03-01T00:00:00.000Z'
const after = '2026-04-01T00:00:00.000Z'

const claim = {
  subject_id: 'store',
  predicate: 'opens_on',
  value: 'Monday',
  qualifiers: {},
  polarity: 'positive',
  modality: 'fact',
  category: 'schedule',
  cardinality: 'single',
  epistemic_kind: 'reported_fact',
  statement: 'The store opens Monday.',
} as const

async function seedClosure(store: CompleteMemoryStoragePort) {
  const { pipeline } = createTestPipeline({ storage: store, now: () => new Date(start) })
  const principal = makePrincipal(tenant, [namespace])
  const parent = await pipeline.ingest(principal, {
    idempotency_key: 'witness-input',
    namespace,
    session_id: session,
    source_id: 'chat',
    source_event_id: 'witness-input',
    speaker_id: 'Pat',
    speaker_role: 'user',
    content: 'Original schedule update.',
  })
  const [assertion, witness, successor] = await Promise.all(
    ([
      ['assertion', 'The store opens Monday.'],
      ['witness', 'The Monday schedule ended February 1.'],
      ['successor', 'The store opens Wednesday.'],
    ] as const).map(async ([key, text]) => {
      const receipt = await pipeline.ingest(principal, {
        idempotency_key: key,
        namespace,
        session_id: session,
        source_id: 'chat',
        source_event_id: key,
        speaker_id: 'Pat',
        speaker_role: 'user',
        content: text,
        ...(key === 'witness' ? { parent_observation_id: parent.observation_id } : {}),
      })
      return {
        observation_id: receipt.observation_id,
        source_content_hash: receipt.content_sha256,
        start: 0,
        end: Array.from(text).length,
      }
    }),
  )
  if (assertion === undefined || witness === undefined || successor === undefined) throw new Error('Missing fixture')
  const [source] = await store.getObservationsByIds(tenant, [witness.observation_id], [namespace])
  if (source === undefined || source.content === null) throw new Error('Missing witness')
  const passageId = 'closure-witness-passage'
  await store.commitRawPassages({
    tenant_id: tenant,
    namespace,
    observation_id: source.observation_id,
    passages: [{
      passage_id: passageId,
      tenant_id: tenant,
      namespace,
      session_id: session,
      observation_id: source.observation_id,
      sequence: source.sequence,
      passage_ordinal: 0,
      start_code_point: 0,
      end_code_point: witness.end,
      char_start: 0,
      char_end: source.content.length,
      speaker_id: source.speaker_id,
      speaker_role: 'user',
      source_kind: source.source_kind,
      epistemic_role: 'user_stated',
      event_time: source.event_time,
      recorded_at: source.received_at,
      resolved_time_anchors: [],
      text: source.content,
      indexed_text: source.content,
      content_hash: source.content_sha256,
      retention_status: 'active',
      embedding_space_id: 'test-space',
      created_at: source.received_at,
    }],
  })

  const commit = (now: string, slot: string, action: ProposedKnowledgeAction, closureRefs?: readonly SourceRef[]) =>
    store.commitConsolidation({
      tenant_id: tenant,
      namespace,
      episode_id: null,
      pipeline_version: 'v7.3',
      expected_scope_epoch: 0,
      source_observation_ids: action.source_refs.map(ref => ref.observation_id),
      actions: [{
        action,
        slot_key: slot,
        proposition_key: String(action.proposition.value),
        independent_families: [],
        model_run_id: null,
        ...(closureRefs === undefined ? {} : { closure_source_refs: closureRefs }),
      }],
      now_iso: now,
    } satisfies AtomicConsolidationCommitInput)
  const initial: ProposedKnowledgeAction = {
    kind: 'new',
    target_fact_id: null,
    relation_to_prior: 'independent',
    valid_from: start,
    valid_to: null,
    time_precision: 'day',
    time_basis: 'event_timestamp',
    reason_code: 'new_evidence',
    brief_justification: 'Schedule published.',
    uncertainty: 'low',
    proposition: claim,
    source_refs: [assertion],
  }
  const [prior] = await commit(start, 'opens', initial)
  if (prior === undefined) throw new Error('Expected original fact')
  const closure = {
    ...initial,
    kind: 'invalidate',
    target_fact_id: prior.fact_id,
    expected_target_revision: prior.revision,
    valid_from: end,
    reason_code: 'state_change',
    source_refs: [],
  } as const
  return {
    prior, assertion, successor, parentId: parent.observation_id,
    witness: { ...witness, passage_id: passageId }, commit, closure, initial,
  }
}

it('preserves pre-closure history through SQLite backup and restore after witness deletion', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orsus-v73-closure-'))
  const store = createEmbeddedMemoryStorage({ dbPath: join(dir, 'data.sqlite') })
  onTestFinished(async () => {
    store.close()
    await rm(dir, { recursive: true })
  })
  const { prior, assertion, witness, commit, closure } = await seedClosure(store)
  const backup = join(dir, 'before-closure.sqlite')
  await store.backupToFile(backup)

  await expect(commit(start, 'opens', closure, [witness])).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  await expect(commit(transaction, 'opens', closure, [{ ...witness, end: witness.end + 1 }]))
    .rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
  const [closed] = await commit(transaction, 'opens', closure, [witness])
  expect(closed).toMatchObject({
    revision: 2, valid_to: end, source_refs: [assertion], closure_source_refs: [witness],
  })
  const receipt = await store.executeDeletionClosure({
    tenant_id: tenant,
    namespace,
    request_id: 'revoke-witness',
    observation_ids: [witness.observation_id],
    episode_ids: [],
    fact_ids: [],
    delete_entire_namespace: false,
    now_iso: after,
  })
  expect(receipt.closure.fact_ids_to_purge).toEqual([])
  await store.setRetentionStatus(tenant, prior.fact_id, 'active')

  const visible = (storage: MemoryStoragePort, cutoff: string) => storage.listFacts({
    tenant_id: tenant,
    namespaces: [namespace],
    fact_id: prior.fact_id,
    recorded_time_cutoff: cutoff,
  })
  expect(await visible(store, after)).toEqual([])
  const historical = await visible(store, end)
  expect(historical).toMatchObject([{ revision: 1, recorded_to: transaction, source_refs: [assertion] }])
  expect(historical[0]).not.toHaveProperty('closure_source_refs')
  expect((await store.getMemoryHistory(tenant, [namespace], prior.fact_id))?.versions).toHaveLength(1)

  const tombstones = (await store.exportTombstones(tenant)).filter(t => t.target_type === 'passage')
  expect(tombstones).toMatchObject([{
    target_id: witness.passage_id,
    closure_fences: [{ fact_id: prior.fact_id, prior_revision: 1, revised_revision: 2, recorded_cutoff: transaction }],
  }])
  const restoredPath = join(dir, 'restored.sqlite')
  await EmbeddedMemoryStorage.restoreWithTombstoneReplay({ backupPath: backup, targetPath: restoredPath, tombstones, nowIso: after })
  const restored = createEmbeddedMemoryStorage({ dbPath: restoredPath })
  try {
    expect(await visible(restored, after)).toEqual([])
    expect(await visible(restored, end)).toMatchObject([{ revision: 1, recorded_to: transaction }])
    expect(await restored.exportTombstones(tenant)).toContainEqual(tombstones[0])
  } finally {
    restored.close()
  }
})

it('applies destination single-value exclusion only to single-valued successors', async () => {
  const store = new InMemoryStorageAdapter()
  onTestFinished(() => { store.close() })
  const { prior, witness, successor, commit, initial, closure } = await seedClosure(store)
  await commit(start, 'destination', initial)
  const update: ProposedKnowledgeAction = {
    ...closure,
    kind: 'update',
    relation_to_prior: 'temporally_supersedes',
    change_type: 'supersedes',
    proposition: { ...claim, value: 'Wednesday', statement: 'The store opens Wednesday.' },
    source_refs: [successor],
  }
  await expect(commit(transaction, 'destination', update, [witness])).rejects.toMatchObject({ code: 'SLOT_CONFLICT' })
  expect((await store.getFactsByIds(tenant, [namespace], [prior.fact_id]))[0]?.revision).toBe(1)
  const [updated] = await commit(transaction, 'destination', {
    ...update, proposition: { ...update.proposition, cardinality: 'multiple' },
  }, [witness])
  expect(updated).toMatchObject({ cardinality: 'multiple', source_refs: [successor] })
  expect(updated).not.toHaveProperty('closure_source_refs')
})

it('retires a closure if the witness ancestor is deleted', async () => {
  const store = new InMemoryStorageAdapter()
  onTestFinished(() => { store.close() })
  const { prior, parentId, witness, commit, closure } = await seedClosure(store)
  await commit(transaction, 'opens', closure, [witness])
  const receipt = await store.executeDeletionClosure({
    tenant_id: tenant, namespace, request_id: 'ancestor-revoked',
    observation_ids: [parentId], episode_ids: [], fact_ids: [],
    delete_entire_namespace: false, now_iso: after,
  })
  expect(receipt.closure.fact_ids_to_purge).toEqual([])
  expect(await store.listFacts({
    tenant_id: tenant, namespaces: [namespace], fact_id: prior.fact_id, recorded_time_cutoff: after,
  })).toEqual([])
  expect(await store.exportTombstones(tenant)).toContainEqual(expect.objectContaining({
    target_id: parentId,
    closure_fences: [{ fact_id: prior.fact_id, prior_revision: 1, revised_revision: 2, recorded_cutoff: transaction }],
  }))
})

it('counts one completed interval once and resets counts on a deletion epoch', async () => {
  const store = new InMemoryStorageAdapter()
  onTestFinished(() => { store.close() })
  const fence = { expected_scope_epoch: 0, observation_ids: [] }
  const pending = {
    tenant_id: tenant,
    namespace,
    session_id: session,
    seq_start: 1,
    seq_end: 1,
    passage_target_tokens: 32,
    passage_max_tokens: 64,
    completed_memcell_ids: null,
  } as const
  await store.saveRetainCheckpoint(pending, fence)
  const completed = {
    ...pending, completed_memcell_ids: [], unresolved_transition_count: 2, window_unresolved_transition_count: 2,
  }
  await store.saveRetainCheckpoint(completed, fence)
  expect(await store.saveRetainCheckpoint({
    ...completed, unresolved_transition_count: 9, window_unresolved_transition_count: 9,
  }, fence)).toMatchObject({ unresolved_transition_count: 2, window_unresolved_transition_count: 2 })
  const next = await store.saveRetainCheckpoint({
    ...pending, seq_start: 2, seq_end: 2, unresolved_transition_count: 9, window_unresolved_transition_count: 9,
  }, fence)
  expect(next).toMatchObject({ unresolved_transition_count: 2, window_unresolved_transition_count: undefined })
  await store.executeDeletionClosure({
    tenant_id: tenant, namespace, request_id: 'reset-counts',
    observation_ids: [], episode_ids: [], fact_ids: [],
    delete_entire_namespace: false, now_iso: after,
  })
  const recovered = await store.getRetainCheckpoint(tenant, namespace, session)
  expect(recovered?.unresolved_transition_count).toBeUndefined()
  expect(recovered?.window_unresolved_transition_count).toBeUndefined()
})
