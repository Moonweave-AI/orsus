/** A search over a database file whose rows were damaged or tombstoned outside a deletion run. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { retireDecidedPassagesInTx } from '../src/decided-passages.ts'
import { createEmbeddedMemoryStorage, sha256Hex, type QualifiedNamespace } from '../src/index.ts'

const tenant = 'tenant'
const namespace: QualifiedNamespace = 'project:damaged'
const space = 'space'
const at = '2026-02-01T00:00:00.000Z'

async function fixture() {
  const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
  onTestFinished(() => { storage.close() })
  await storage.registerEmbeddingSpace({
    tenant_id: tenant, embedding_space_id: space, model_id: 'fixture', model_revision: '1', tokenizer_revision: '1',
    dimensions: 4, pooling: 'last_valid_token', normalize: true, query_template_version: 'memory-query-v1',
    document_template_version: 'none', status: 'active', created_at: at,
  })
  const content = 'The folder is blue.'
  const { observation } = await storage.commitObservation({
    observation: {
      observation_id: 'note', tenant_id: tenant, namespace, owner_id: 'owner', session_id: 'talk', sequence: 0,
      source_id: 'chat', source_event_id: 'note', idempotency_key: 'note', dedup_key: `${tenant}:chat:note`,
      event_time: at, received_at: at, time_precision: 'instant', time_basis: 'event_timestamp',
      time_quality: 'verified_clock', speaker_id: 'owner', speaker_role: 'user', source_kind: 'direct_statement',
      modality: 'text', content, object_uri: null, content_sha256: sha256Hex(content), parent_observation_id: null,
      tool_execution_id: null, acl_version: 1, retention_policy_id: 'default', schema_version: 'observation.v2',
      original_source_id: 'note', evidence_family_id: 'note', metadata: {},
    },
    source_span_max_codepoints: 200, enqueue_segmentation_job: false, retain_projection: true,
  })
  const [passage] = await storage.getSourcePassages({
    tenant_id: tenant, namespaces: [namespace], sources: [{ namespace, observation_id: observation.observation_id }],
    source_time: { kind: 'event', valid_time: { relation: 'any' } }, recorded_time_cutoff: '2999-01-01T00:00:00.000Z', limit: 1,
  })
  if (passage === undefined) throw new Error('Missing retained passage')
  await storage.upsertPassageEmbeddings({
    tenant_id: tenant, namespace, embedding_space_id: space, model_fingerprint: 'fixture',
    embeddings: [{ passage_id: passage.passage_id, vector: [1, 0, 0, 0] }],
  })
  await storage.commitV9ExtractionAndReconciliation({
    tenant_id: tenant, namespace, expected_scope_epoch: 0, source_observation_ids: [], now_iso: at,
    episodes: [{
      episode_id: 'episode_blue', session_id: 'talk', seq_start: 1, seq_end: 1, valid_from: at, valid_to: null,
      narrative_text: 'They said the folder is blue.', support_groups: [], embedding_vector: [1, 0, 0, 0],
    }],
    embedding_space_id: space, model_fingerprint: 'fixture',
    actions: [{
      kind: 'ADD', fact_id: 'fact_blue', statement: 'The folder is blue.', valid_from: at, valid_to: null,
      relations: [], source_refs: [], embedding_vector: [1, 0, 0, 0],
    }],
  })
  await storage.upsertV9Synthesis({
    tenant_id: tenant, namespace, synthesis_id: 'synthesis_blue', community_key: 'folder', valid_from: at, valid_to: null,
    covered_log_position: 1, summary_text: 'The folder is known to be blue.', support_groups: [], embedding_space_id: space,
    embedding_vector: [1, 0, 0, 0], expected_scope_epoch: 0, now_iso: at,
  })
  const search = async () => (await storage.searchUnifiedDense({
    tenant_id: tenant, namespaces: [namespace], query_vector: [1, 0, 0, 0], embedding_space_id: space,
    temporal_window: { start_utc: '2026-03-01T00:00:00.000Z', end_utc: null },
    recorded_time_cutoff: '2999-01-01T00:00:00.000Z', limit: 5,
  })).map(hit => hit.granularity).toSorted()
  return { storage, search, passageId: passage.passage_id }
}

describe('damaged V9 rows', () => {
  const all = ['assertion', 'episode', 'source_unit', 'synthesis']

  it.each([
    ['the wrong number of bytes', new Uint8Array(4)],
    ['a component that is not a number', new Uint8Array(new Float32Array([Number.NaN, 0, 0, 0]).buffer)],
  ])('leaves a record whose stored vector holds %s out of the dense search', async (_damage, blob) => {
    const { storage, search } = await fixture()
    expect(await search()).toEqual(all)
    storage.runInTransaction((db) => {
      // The index triggers would refuse the write; a damaged file has no such guard.
      for (const table of ['embedding_records', 'passage_embeddings', 'v9_episode_embeddings', 'v9_synthesis_embeddings']) {
        const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?").all(table)
        for (const trigger of triggers) db.exec(`DROP TRIGGER ${String(trigger['name'])}`)
        db.prepare(`UPDATE ${table} SET vector_blob = ?`).run(blob)
      }
    })
    expect(await search()).toEqual([])
  })

  it('hides a record that has a tombstone although its row is still active', async () => {
    const { storage, search } = await fixture()
    storage.runInTransaction((db) => {
      const insert = db.prepare(
        `INSERT INTO tombstones (tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, deleted_at,
           authorized_request_id) VALUES (?, ?, ?, ?, ?, 1, ?, 'restore')`,
      )
      insert.run(tenant, 'replayed_fact', namespace, 'fact', 'fact_blue', at)
      insert.run(tenant, 'replayed_note', namespace, 'observation', 'note', at)
    })
    expect(await search()).toEqual(['episode', 'synthesis'])
  })

  it('refuses a vector of another size than its space was registered with', async () => {
    const { storage, passageId } = await fixture()
    await expect(storage.upsertPassageEmbeddings({
      tenant_id: tenant, namespace, embedding_space_id: space, model_fingerprint: 'fixture',
      embeddings: [{ passage_id: passageId, vector: [1, 0, 0] }],
    })).rejects.toMatchObject({ code: 'EMBEDDING_SPACE_ERROR' })
  })

  it('retires no passage for a fact that cites none', async () => {
    const { storage, search } = await fixture()
    storage.runInTransaction((db) => { retireDecidedPassagesInTx(db, tenant, namespace, [], 'fact_blue', at) })
    expect(await search()).toEqual(all)
  })

  it('keeps an episode that records no support when one fact is deleted', async () => {
    const { storage, search } = await fixture()
    await storage.executeDeletionClosure({
      tenant_id: tenant, namespace, request_id: 'forget', observation_ids: [], episode_ids: [], fact_ids: ['fact_blue'],
      delete_entire_namespace: false, now_iso: at,
    })
    expect(await search()).toEqual(['episode', 'source_unit', 'synthesis'])
  })
})

describe('authored facts', () => {
  it('keeps the kind of relationship a new fact was written with', async () => {
    const { storage } = await fixture()
    const [fact] = await storage.commitConsolidation({
      tenant_id: tenant, namespace, episode_id: null, pipeline_version: 'pipeline.v9', expected_scope_epoch: 0,
      source_observation_ids: [], now_iso: at,
      actions: [{
        slot_key: 'folder', proposition_key: 'folder', independent_families: [], model_run_id: null, relation_kind: 'updates',
        action: {
          kind: 'new', target_fact_id: null, relation_to_prior: 'independent',
          proposition: {
            subject_id: 'Project', predicate: 'folder', value: 'blue', statement: 'The folder is blue.', qualifiers: {},
            polarity: 'positive', modality: 'asserted', category: 'space', cardinality: 'single', epistemic_kind: 'reported_fact',
          },
          valid_from: at, valid_to: null, time_precision: 'instant', time_basis: 'event_timestamp', source_refs: [],
          reason_code: 'new_evidence', brief_justification: 'fixture', uncertainty: 'low',
        },
      }],
    })
    const [stored] = await storage.listFacts({ tenant_id: tenant, namespaces: [namespace], predicate: 'folder' })
    expect([fact?.fact_id, stored?.relation_kind]).toEqual([stored?.fact_id, 'updates'])
  })
})
