/**
 * Comprehensive real-file `node:sqlite` integration tests for `@moonweaveai/orsus-experimental-memory-embedded`.
 * Covers WAL persistence, IN-01 dedup & HTTP 409 conflict, bitemporal history & 3-step update,
 * single-value slot conflict & disputed candidates, SQLite FTS5 CJK+code BM25, strict
 * `embedding_space_id` isolation & Ch. 9.10 dual-index switch/rollback, lease/fence & same-worker
 * split-brain rejection, contiguous projection watermark gap, read barrier & linearization gate,
 * deletion_epoch unrelated-delete abort, recursive D_closure with survivor revalidation,
 * locked feedback revision replay, trusted-verifier procedure guard, and backup/restore non-resurrection.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createEmbeddedMemoryStorage,
  EmbeddedMemoryStorage,
  isQualifiedNamespace,
  sha256Hex,
  type EpisodeRecord,
  type FeedbackEvent,
  type ObservationRecord,
  type ProceduralMemoryRecord,
  type QualifiedNamespace,
  type WorkingState,
} from '../src/index.ts'

it('preserves opaque session identifiers that contain colons', () => {
  expect(isQualifiedNamespace('session:来源:a:b')).toBe(true)
  expect(isQualifiedNamespace('session:')).toBe(false)
  expect(isQualifiedNamespace('workspace:a:b')).toBe(false)
  expect(isQualifiedNamespace('toString:a:b')).toBe(false)
})

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orsus-mem-emb-'))
  tempDirs.push(dir)
  return dir
}

function makeObservation(overrides: Partial<ObservationRecord> = {}): ObservationRecord {
  const content = overrides.content ?? 'Project uses PostgreSQL 17 and ParadeDB BM25.'
  const sourceId = overrides.source_id ?? 'src_chat'
  const sourceEventId = overrides.source_event_id ?? 'evt_1'
  const tenantId = overrides.tenant_id ?? 'tenant_a'
  const namespace: QualifiedNamespace = overrides.namespace ?? 'project:orsus'
  return {
    schema_version: 'observation.v1',
    observation_id: overrides.observation_id ?? `obs_${sourceEventId}`,
    tenant_id: tenantId,
    owner_id: overrides.owner_id ?? 'owner_1',
    namespace,
    session_id: overrides.session_id ?? 'sess_1',
    sequence: overrides.sequence ?? 0,
    source_id: sourceId,
    source_event_id: sourceEventId,
    dedup_key: overrides.dedup_key ?? `${tenantId}:${sourceId}:${sourceEventId}`,
    event_time: overrides.event_time ?? '2026-06-01T10:00:00.000Z',
    received_at: overrides.received_at ?? '2026-06-01T10:00:00.000Z',
    time_precision: 'instant',
    time_basis: 'event_timestamp',
    time_quality: 'verified_clock',
    speaker_id: 'user_1',
    speaker_role: 'user',
    source_kind: 'direct_statement',
    modality: 'text',
    content,
    object_uri: null,
    content_sha256: overrides.content_sha256 ?? sha256Hex(content),
    parent_observation_id: null,
    original_source_id: overrides.original_source_id ?? sourceId,
    evidence_family_id: overrides.evidence_family_id ?? `fam_${sourceEventId}`,
    tool_execution_id: null,
    acl_version: 1,
    retention_policy_id: 'default',
    idempotency_key: `${sourceId}:${sourceEventId}`,
    metadata: {},
  }
}

function makeWorkingState(obs: ObservationRecord, version = 1): WorkingState {
  return {
    tenant_id: obs.tenant_id,
    namespace: obs.namespace,
    session_id: obs.session_id,
    active_goal: 'Ship Orsus embedded memory',
    constraints: [
      {
        constraint_id: `con_${obs.observation_id}`,
        text: 'Never require Docker for single-user desktop mode',
        priority: 'project_constraint',
        observation_id: obs.observation_id,
        expires_with_task: false,
      },
    ],
    pending_actions: [],
    unresolved_questions: [],
    recent_observations: [obs],
    updated_at: obs.received_at,
    version,
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('EmbeddedMemoryStorage (real node:sqlite file + WAL)', () => {
  it('enforces IN-01 source-identity dedup, HTTP 409 conflict, WAL persistence across reopen, and per-round segmentation job keys', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'orsus-memory.sqlite')
    const store = createEmbeddedMemoryStorage({ dbPath })

    const obs1 = makeObservation({ observation_id: 'obs_1', source_event_id: 'e1', content: 'Deploy target is macOS arm64.' })
    const res1 = await store.commitObservation({
      observation: obs1,
      working_state: makeWorkingState(obs1, 1),
      enqueue_segmentation_job: true,
    })
    expect(res1.dedup_hit).toBe(false)
    expect(res1.observation.sequence).toBe(1)
    expect(res1.segmentation_job_id).not.toBeNull()

    // Exact duplicate returns existing observation with dedup_hit=true and zero duplicate rows.
    const dup = await store.commitObservation({
      observation: { ...obs1, observation_id: 'obs_1_retry' },
      working_state: makeWorkingState(obs1, 2),
      enqueue_segmentation_job: true,
    })
    expect(dup.dedup_hit).toBe(true)
    expect(dup.observation.observation_id).toBe('obs_1')
    expect(dup.observation.sequence).toBe(1)

    // Same source_id + source_event_id with modified content MUST fail with 409 IDEMPOTENCY_CONTENT_CONFLICT.
    const conflicting = makeObservation({
      observation_id: 'obs_1_tampered',
      source_event_id: 'e1',
      content: 'Tampered content!',
    })
    await expect(
      store.commitObservation({
        observation: conflicting,
        working_state: makeWorkingState(conflicting, 2),
        enqueue_segmentation_job: false,
      }),
    ).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONTENT_CONFLICT',
      httpStatus: 409,
    })

    // Succeeding on round 1 segmentation MUST NOT block round 2 segmentation job.
    const claimed1 = await store.claimNextJob({
      tenant_id: 'tenant_a',
      worker_id: 'w1',
      job_types: ['segment'],
      lease_duration_ms: 30_000,
      now_iso: '2026-06-01T10:01:00.000Z',
    })
    expect(claimed1).not.toBeNull()
    if (claimed1 !== null) {
      await store.completeJob('tenant_a', {
        job_id: claimed1.job_id,
        worker_id: 'w1',
        fence: claimed1.fence,
        now_iso: '2026-06-01T10:01:05.000Z',
      })
    }

    const obs2 = makeObservation({
      observation_id: 'obs_2',
      source_event_id: 'e2',
      content: 'Second turn in same session.',
      received_at: '2026-06-01T10:02:00.000Z',
    })
    const res2 = await store.commitObservation({
      observation: obs2,
      working_state: makeWorkingState(obs2, 2),
      enqueue_segmentation_job: true,
    })
    expect(res2.observation.sequence).toBe(2)
    expect(res2.segmentation_job_id).not.toBeNull()
    expect(res2.segmentation_job_id).not.toBe(res1.segmentation_job_id)

    // Reopen database from disk to verify real SQLite WAL durability.
    store.close()
    const reopened = createEmbeddedMemoryStorage({ dbPath })
    try {
      const listed = await reopened.listSessionObservations('tenant_a', 'project:orsus', 'sess_1', 1, 10)
      expect(listed.map(o => o.observation_id)).toEqual(['obs_1', 'obs_2'])
      const health = await reopened.checkHealth()
      expect(health.ready).toBe(true)
      expect(health.index_ready).toBe(true)
    } finally {
      reopened.close()
    }
  })

  it('enforces bitemporal 3-step update (DATA-01), single-value slot conflict, and disputed candidate coexistence', async () => {
    const dir = makeTempDir()
    const store = createEmbeddedMemoryStorage({ dbPath: join(dir, 'facts.sqlite') })
    try {
      const obs1 = makeObservation({ observation_id: 'obs_a', source_event_id: 'ea', content: 'Primary DB is SQLite.' })
      const obs2 = makeObservation({ observation_id: 'obs_b', source_event_id: 'eb', content: 'Primary DB moved to PostgreSQL 17.' })
      const obs3 = makeObservation({ observation_id: 'obs_c', source_event_id: 'ec', content: 'Unverified report says DuckDB.' })
      await store.commitObservation({ observation: obs1, working_state: makeWorkingState(obs1), enqueue_segmentation_job: false })
      await store.commitObservation({ observation: obs2, working_state: makeWorkingState(obs2), enqueue_segmentation_job: false })
      await store.commitObservation({ observation: obs3, working_state: makeWorkingState(obs3), enqueue_segmentation_job: false })

      const scope = await store.getScopeState('tenant_a', 'project:orsus')
      const [f1] = await store.commitConsolidation({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        episode_id: null,
        pipeline_version: '1.0',
        expected_scope_epoch: scope.deletion_epoch,
        source_observation_ids: ['obs_a'],
        now_iso: '2026-06-01T10:00:00.000Z',
        actions: [
          {
            slot_key: 'slot_primary_db',
            proposition_key: 'prop_sqlite',
            independent_families: ['fam_ea'],
            model_run_id: null,
            action: {
              kind: 'new',
              target_fact_id: null,
              relation_to_prior: 'independent',
              valid_from: '2026-06-01T00:00:00.000Z',
              valid_to: null,
              time_precision: 'day',
              time_basis: 'event_timestamp',
              source_refs: [{ observation_id: 'obs_a', start: 0, end: 21, source_content_hash: obs1.content_sha256 }],
              reason_code: 'new_evidence',
              brief_justification: 'Initial DB choice',
              uncertainty: 'low',
              proposition: {
                subject_id: 'orsus',
                predicate: 'primary_db',
                value: 'sqlite',
                statement: 'Orsus primary database is SQLite.',
                polarity: 'positive',
                modality: 'fact',
                qualifiers: {},
                category: 'architecture',
                cardinality: 'single',
                epistemic_kind: 'observed_fact',
              },
            },
          },
        ],
      })
      expect(f1).toBeDefined()
      if (f1 === undefined) return

      // Conflicting concurrent NEW on single-value slot rejects with 409 SLOT_CONFLICT by default.
      await expect(
        store.commitConsolidation({
          tenant_id: 'tenant_a',
          namespace: 'project:orsus',
          episode_id: null,
          pipeline_version: '1.0',
          expected_scope_epoch: scope.deletion_epoch,
          source_observation_ids: ['obs_c'],
          now_iso: '2026-06-02T10:00:00.000Z',
          actions: [
            {
              slot_key: 'slot_primary_db',
              proposition_key: 'prop_duckdb',
              independent_families: ['fam_ec'],
              model_run_id: null,
              action: {
                kind: 'new',
                target_fact_id: null,
                relation_to_prior: 'contradicts',
                valid_from: '2026-06-02T00:00:00.000Z',
                valid_to: null,
                time_precision: 'day',
                time_basis: 'event_timestamp',
                source_refs: [{ observation_id: 'obs_c', start: 0, end: 29, source_content_hash: obs3.content_sha256 }],
                reason_code: 'new_evidence',
                brief_justification: 'Conflicting rumor',
                uncertainty: 'high',
                proposition: {
                  subject_id: 'orsus',
                  predicate: 'primary_db',
                  value: 'duckdb',
                  statement: 'Orsus primary database is DuckDB.',
                  polarity: 'positive',
                  modality: 'fact',
                  qualifiers: {},
                  category: 'architecture',
                  cardinality: 'single',
                  epistemic_kind: 'reported_fact',
                },
              },
            },
          ],
        }),
      ).rejects.toMatchObject({ code: 'SLOT_CONFLICT', httpStatus: 409 })

      // With on_conflict: 'record_disputed', conflicting candidate coexists as disputed without overwriting active fact.
      const [disputed] = await store.commitConsolidation({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        episode_id: null,
        pipeline_version: '1.0',
        expected_scope_epoch: scope.deletion_epoch,
        source_observation_ids: ['obs_c'],
        now_iso: '2026-06-02T10:00:00.000Z',
        actions: [
          {
            slot_key: 'slot_primary_db',
            proposition_key: 'prop_duckdb',
            independent_families: ['fam_ec'],
            model_run_id: null,
            action: {
              kind: 'new',
              target_fact_id: null,
              on_conflict: 'record_disputed',
              relation_to_prior: 'contradicts',
              valid_from: '2026-06-02T00:00:00.000Z',
              valid_to: null,
              time_precision: 'day',
              time_basis: 'event_timestamp',
              source_refs: [{ observation_id: 'obs_c', start: 0, end: 29, source_content_hash: obs3.content_sha256 }],
              reason_code: 'new_evidence',
              brief_justification: 'Record competing claim as disputed',
              uncertainty: 'high',
              proposition: {
                subject_id: 'orsus',
                predicate: 'primary_db',
                value: 'duckdb',
                statement: 'Orsus primary database is DuckDB.',
                polarity: 'positive',
                modality: 'fact',
                qualifiers: {},
                category: 'architecture',
                cardinality: 'single',
                epistemic_kind: 'reported_fact',
              },
            },
          },
        ],
      })
      expect(disputed?.epistemic_status).toBe('disputed')

      const priorEmbeddings = [
        ['sqlite-history-primary', [1, 0]],
        ['sqlite-history-shadow', [0, 1]],
      ] as const
      for (const [embeddingSpaceId, vector] of priorEmbeddings) {
        await store.upsertEmbeddingRecord({
          tenant_id: 'tenant_a', namespace: 'project:orsus', object_kind: 'fact', object_id: f1.fact_id,
          revision: f1.revision, embedding_space_id: embeddingSpaceId, vector,
        })
      }

      // Exact 3-step Ch. 14.5/24.3 bitemporal update on 2026-06-10.
      const [f2] = await store.commitConsolidation({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        episode_id: null,
        pipeline_version: '1.0',
        expected_scope_epoch: scope.deletion_epoch,
        source_observation_ids: ['obs_b'],
        now_iso: '2026-06-10T12:00:00.000Z',
        actions: [
          {
            slot_key: 'slot_primary_db',
            proposition_key: 'prop_pg17',
            independent_families: ['fam_eb'],
            model_run_id: null,
            action: {
              kind: 'update',
              target_fact_id: f1.fact_id,
              expected_target_revision: 1,
              relation_to_prior: 'temporally_supersedes',
              valid_from: '2026-06-10T00:00:00.000Z',
              valid_to: null,
              time_precision: 'day',
              time_basis: 'event_timestamp',
              source_refs: [{ observation_id: 'obs_b', start: 0, end: 34, source_content_hash: obs2.content_sha256 }],
              reason_code: 'state_change',
              brief_justification: 'Migrated to PG17',
              uncertainty: 'low',
              proposition: {
                subject_id: 'orsus',
                predicate: 'primary_db',
                value: 'postgres17',
                statement: 'Orsus primary database is PostgreSQL 17.',
                polarity: 'positive',
                modality: 'fact',
                qualifiers: {},
                category: 'architecture',
                cardinality: 'single',
                epistemic_kind: 'observed_fact',
              },
            },
          },
        ],
      })
      expect(f2?.supersedes_fact_id).toBe(f1.fact_id)

      // Bitemporal time travel:
      // 1) As known on 2026-06-05 about 2026-06-05 -> SQLite (open-ended belief before 2026-06-10 update!).
      const asKnownJune5 = await store.listFacts({
        tenant_id: 'tenant_a',
        namespaces: ['project:orsus'],
        include_superseded: true,
        valid_time: { relation: 'at', at_utc: '2026-06-05T00:00:00.000Z' },
        recorded_time_cutoff: '2026-06-05T12:00:00.000Z',
      })
      expect(asKnownJune5.some(r => r.fact_id === f1.fact_id && r.revision === 1)).toBe(true)
      expect(asKnownJune5.some(r => r.fact_id === f2?.fact_id)).toBe(false)

      // The later update preserves the prior claim during its earlier validity interval.
      const histJune5 = await store.listFacts({
        tenant_id: 'tenant_a',
        namespaces: ['project:orsus'],
        include_superseded: true,
        valid_time: { relation: 'at', at_utc: '2026-06-05T00:00:00.000Z' },
        recorded_time_cutoff: '2026-06-15T00:00:00.000Z',
      })
      expect(histJune5.find(r => r.fact_id === f1.fact_id)).toMatchObject({
        epistemic_status: 'supported',
        valid_to: '2026-06-10T00:00:00.000Z',
        is_latest: false,
      })

      for (const [embeddingSpaceId, vector] of priorEmbeddings) {
        const historicDenseQuery = {
          tenant_id: 'tenant_a', namespaces: ['project:orsus'], query_vector: vector, embedding_space_id: embeddingSpaceId,
          valid_time: { relation: 'at', at_utc: '2026-06-05T00:00:00.000Z' }, limit: 4,
        } as const
        const beforeClosure = await store.searchDense({
          ...historicDenseQuery, recorded_time_cutoff: '2026-06-05T12:00:00.000Z',
        })
        const revisedAlias = await store.searchDense({
          ...historicDenseQuery, recorded_time_cutoff: '2026-06-15T00:00:00.000Z',
        })
        const explicitAlias = await store.searchDense({
          ...historicDenseQuery, recorded_time_cutoff: '2026-06-15T00:00:00.000Z',
          fact_ids: [f1.fact_id], factCandidates: 'current_revision',
        })
        expect(beforeClosure.map(hit => [hit.object_id, hit.revision, hit.raw_score])).toEqual([[f1.fact_id, 1, 1]])
        expect(revisedAlias.map(hit => [hit.object_id, hit.revision, hit.raw_score])).toEqual([[f1.fact_id, 2, 1]])
        expect(explicitAlias).toEqual(revisedAlias)
        const expiredAlias = await store.searchDense({
          ...historicDenseQuery, valid_time: { relation: 'at', at_utc: '2026-06-10T00:00:00.000Z' },
          recorded_time_cutoff: '2026-06-15T00:00:00.000Z', fact_ids: [f1.fact_id],
        })
        expect(expiredAlias).toEqual([])
      }

      // 3) As known on 2026-06-15 about 2026-06-12 -> PostgreSQL 17.
      const curJune12 = await store.listFacts({
        tenant_id: 'tenant_a',
        namespaces: ['project:orsus'],
        include_superseded: true,
        valid_time: { relation: 'at', at_utc: '2026-06-12T00:00:00.000Z' },
        recorded_time_cutoff: '2026-06-15T00:00:00.000Z',
      })
      expect(curJune12.some(r => r.fact_id === f2?.fact_id && r.epistemic_status === 'supported')).toBe(true)
      expect(curJune12.some(r => r.fact_id === f1.fact_id)).toBe(false)
      if (f2 === undefined) throw new Error('Expected replacement claim')
      const end = '2026-06-13T00:00:00.000Z'
      const write = {
        tenant_id: 'tenant_a', namespace: 'project:orsus' as const, episode_id: null, pipeline_version: '1.0',
        expected_scope_epoch: scope.deletion_epoch, source_observation_ids: ['obs_b'],
      }
      const datedEnd = {
        slot_key: f2.slot_key, proposition_key: f2.proposition_key, independent_families: [], model_run_id: null,
        action: {
          kind: 'invalidate' as const, target_fact_id: f2.fact_id, expected_target_revision: f2.revision,
          proposition: f2, relation_to_prior: 'contradicts' as const, valid_from: end, valid_to: end,
          time_precision: 'day' as const, time_basis: 'event_timestamp' as const, source_refs: f2.source_refs,
          reason_code: 'correction' as const, brief_justification: 'Dated ending', uncertainty: 'low' as const,
        },
      }
      const [ended] = await store.commitConsolidation({
        ...write, now_iso: '2026-06-16T00:00:00.000Z', actions: [datedEnd], retain_action_key: 'dated-end',
      })
      expect(ended).toMatchObject({ valid_to: end, epistemic_status: 'supported', is_latest: false })
      const [retried] = await store.commitConsolidation({
        ...write, now_iso: '2026-06-16T00:00:00.000Z', actions: [datedEnd], retain_action_key: 'dated-end',
      })
      expect(retried).toEqual(ended)
      const atEnd = await store.listFacts({
        tenant_id: write.tenant_id,
        namespaces: [write.namespace],
        valid_time: { relation: 'at', at_utc: end },
        recorded_time_cutoff: '2026-06-16T00:00:00.000Z',
      })
      expect(atEnd.map(row => row.fact_id)).not.toContain(f2.fact_id)
      const [retracted] = await store.commitConsolidation({
        ...write,
        now_iso: '2026-06-17T00:00:00.000Z',
        actions: [{
          ...datedEnd,
          action: { ...datedEnd.action, expected_target_revision: 2, valid_from: null, valid_to: null },
        }],
      })
      expect(retracted).toMatchObject({ valid_to: end, epistemic_status: 'invalidated', is_latest: false })
    } finally {
      store.close()
    }
  })

  it('executes real SQLite FTS5 BM25 (CJK + code identifiers) and strictly isolates same-dim different-model embedding spaces + Ch. 9.10 dual-index switch', async () => {
    const dir = makeTempDir()
    const store = createEmbeddedMemoryStorage({ dbPath: join(dir, 'search.sqlite') })
    try {
      await store.registerEmbeddingSpace({
        tenant_id: 'tenant_a',
        embedding_space_id: 'qwen3_0_6b_d4_v1',
        model_id: 'Qwen/Qwen3-Embedding-0.6B',
        model_revision: 'rev-qwen3-pinned-001',
        tokenizer_revision: 'tok-qwen3-001',
        dimensions: 4,
        pooling: 'last_token',
        normalize: true,
        query_template_version: 'q.v1',
        document_template_version: 'd.v1',
        status: 'active',
        created_at: '2026-06-01T00:00:00.000Z',
      })
      // Same dimension (4), completely different embedding space!
      await store.registerEmbeddingSpace({
        tenant_id: 'tenant_a',
        embedding_space_id: 'bge_m3_d4_v2',
        model_id: 'BAAI/bge-m3',
        model_revision: 'rev-bgem3-pinned-002',
        tokenizer_revision: 'tok-bgem3-002',
        dimensions: 4,
        pooling: 'cls',
        normalize: true,
        query_template_version: 'q.v1',
        document_template_version: 'd.v1',
        status: 'shadow',
        created_at: '2026-06-02T00:00:00.000Z',
      })

      const scope = await store.getScopeState('tenant_a', 'project:orsus')
      const [fCjk, fCode] = await store.commitConsolidation({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        episode_id: null,
        pipeline_version: '1.0',
        expected_scope_epoch: scope.deletion_epoch,
        source_observation_ids: [],
        now_iso: '2026-06-01T10:00:00.000Z',
        actions: [
          {
            slot_key: 'slot_cjk',
            proposition_key: 'prop_cjk',
            independent_families: ['f1'],
            embedding_space_id: 'qwen3_0_6b_d4_v1',
            embedding_vector: [1, 0, 0, 0],
            model_run_id: null,
            action: {
              kind: 'new',
              target_fact_id: null,
              relation_to_prior: 'independent',
              valid_from: '2026-06-01T00:00:00.000Z',
              valid_to: null,
              time_precision: 'instant',
              time_basis: 'event_timestamp',
              source_refs: [],
              reason_code: 'new_evidence',
              brief_justification: 'CJK fact',
              uncertainty: 'low',
              proposition: {
                subject_id: '记忆系统',
                predicate: '删除协议',
                value: '墓碑闭环',
                statement: '记忆系统必须通过分布式墓碑闭环防止备份恢复后数据复活。',
                polarity: 'positive',
                modality: 'must',
                qualifiers: {},
                category: 'spec',
                cardinality: 'multiple',
                epistemic_kind: 'declared_policy',
              },
            },
          },
          {
            slot_key: 'slot_code',
            proposition_key: 'prop_code',
            independent_families: ['f2'],
            embedding_space_id: 'bge_m3_d4_v2',
            embedding_vector: [1, 0, 0, 0],
            model_run_id: null,
            action: {
              kind: 'new',
              target_fact_id: null,
              relation_to_prior: 'independent',
              valid_from: '2026-06-01T00:00:00.000Z',
              valid_to: null,
              time_precision: 'instant',
              time_basis: 'event_timestamp',
              source_refs: [],
              reason_code: 'new_evidence',
              brief_justification: 'Code identifier fact',
              uncertainty: 'low',
              proposition: {
                subject_id: 'pg_advisory_xact_lock',
                predicate: 'ordering',
                value: 'lock_order',
                statement: 'Acquire scope_state_row before pg_advisory_xact_lock and ERR_STALE_FENCE_409.',
                polarity: 'positive',
                modality: 'must',
                qualifiers: {},
                category: 'code',
                cardinality: 'multiple',
                epistemic_kind: 'observed_fact',
              },
            },
          },
        ],
      })
      expect(fCjk).toBeDefined()
      expect(fCode).toBeDefined()
      if (fCjk === undefined || fCode === undefined) return

      // CJK FTS5 BM25 finds Chinese phrase cleanly.
      const cjkHits = await store.searchBm25({
        tenant_id: 'tenant_a',
        namespaces: ['project:orsus'],
        query: '墓碑闭环 备份恢复',
        valid_time: { relation: 'at', at_utc: '2026-06-05T00:00:00.000Z' },
        recorded_time_cutoff: '2026-06-05T00:00:00.000Z',
        limit: 5,
      })
      expect(cjkHits[0]?.object_id).toBe(fCjk.fact_id)
      expect(cjkHits[0]?.raw_score).toBeGreaterThan(0)

      // Exact code identifier BM25 finds snake_case / UPPER_CASE error tokens.
      const codeHits = await store.searchBm25({
        tenant_id: 'tenant_a',
        namespaces: ['project:orsus'],
        query: 'ERR_STALE_FENCE_409 pg_advisory_xact_lock',
        valid_time: { relation: 'at', at_utc: '2026-06-05T00:00:00.000Z' },
        recorded_time_cutoff: '2026-06-05T00:00:00.000Z',
        limit: 5,
      })
      expect(codeHits[0]?.object_id).toBe(fCode.fact_id)

      // Strict space isolation: querying qwen3_0_6b_d4_v1 NEVER returns vectors from bge_m3_d4_v2 despite identical dimensions!
      const space1Hits = await store.searchDense({
        tenant_id: 'tenant_a',
        namespaces: ['project:orsus'],
        query_vector: [1, 0, 0, 0],
        embedding_space_id: 'qwen3_0_6b_d4_v1',
        valid_time: { relation: 'at', at_utc: '2026-06-05T00:00:00.000Z' },
        recorded_time_cutoff: '2026-06-05T00:00:00.000Z',
        limit: 10,
      })
      expect(space1Hits.map(h => h.object_id)).toEqual([fCjk.fact_id])

      // Zero/NaN vectors are strictly rejected.
      await expect(
        store.searchDense({
          tenant_id: 'tenant_a',
          namespaces: ['project:orsus'],
          query_vector: [0, 0, 0, 0],
          embedding_space_id: 'qwen3_0_6b_d4_v1',
          valid_time: { relation: 'any' },
          recorded_time_cutoff: '2026-06-05T00:00:00.000Z',
          limit: 5,
        }),
      ).rejects.toMatchObject({ code: 'EMBEDDING_SPACE_ERROR', httpStatus: 422 })

      // Backfill fCjk into shadow space, run shadowReadCompare, switch active space, then rollback cleanly.
      await store.upsertEmbeddingRecord({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        object_kind: 'fact',
        object_id: fCjk.fact_id,
        revision: fCjk.revision,
        embedding_space_id: 'bge_m3_d4_v2',
        vector: [0, 1, 0, 0],
      })
      const shadow = await store.shadowReadCompare({
        tenant_id: 'tenant_a',
        namespaces: ['project:orsus'],
        active_space_id: 'qwen3_0_6b_d4_v1',
        active_query_vector: [1, 0, 0, 0],
        shadow_space_id: 'bge_m3_d4_v2',
        shadow_query_vector: [0, 1, 0, 0],
        valid_time: { relation: 'at', at_utc: '2026-06-05T00:00:00.000Z' },
        recorded_time_cutoff: '2026-06-05T00:00:00.000Z',
        limit: 1,
      })
      expect(shadow.top_k_overlap).toBe(1)

      const switched = await store.switchActiveEmbeddingSpace('tenant_a', 'bge_m3_d4_v2')
      expect(switched).toEqual({ previousActiveSpaceId: 'qwen3_0_6b_d4_v1', activeSpaceId: 'bge_m3_d4_v2' })
      const rolledBack = await store.switchActiveEmbeddingSpace('tenant_a', 'qwen3_0_6b_d4_v1')
      expect(rolledBack).toEqual({ previousActiveSpaceId: 'bge_m3_d4_v2', activeSpaceId: 'qwen3_0_6b_d4_v1' })
    } finally {
      store.close()
    }
  })

  it('enforces lease+fence (including same-worker split-brain), contiguous projection watermark gap (40/41/42), read barrier, and trusted-verifier procedure guard', async () => {
    const dir = makeTempDir()
    const store = createEmbeddedMemoryStorage({ dbPath: join(dir, 'concurrency.sqlite') })
    try {
      const job = await store.enqueueJob({
        tenant_id: 'tenant_a',
        job_type: 'consolidate',
        idempotency_key: 'cons:ep1',
        payload: { namespace: 'project:orsus' },
        status: 'pending',
        available_at: '2026-06-01T10:00:00.000Z',
      })
      const lease1 = await store.claimNextJob({
        tenant_id: 'tenant_a',
        worker_id: 'worker_A',
        lease_duration_ms: 5_000,
        now_iso: '2026-06-01T10:00:00.000Z',
      })
      expect(lease1?.job_id).toBe(job.job_id)
      expect(lease1?.fence).toBe(1)

      // Lease expires -> reaper moves to retry -> SAME worker_A re-claims with fence=2.
      const reaped = await store.reapExpiredLeases('tenant_a', '2026-06-01T10:00:10.000Z')
      expect(reaped).toEqual([job.job_id])
      const lease2 = await store.claimNextJob({
        tenant_id: 'tenant_a',
        worker_id: 'worker_A',
        lease_duration_ms: 30_000,
        now_iso: '2026-06-01T10:00:11.000Z',
      })
      expect(lease2?.fence).toBe(2)

      // Stale RPC from same worker_A holding fence=1 MUST be rejected by commitConsolidation!
      const scope = await store.getScopeState('tenant_a', 'project:orsus')
      await expect(
        store.commitConsolidation(
          {
            tenant_id: 'tenant_a',
            namespace: 'project:orsus',
            episode_id: null,
            pipeline_version: '1.0',
            expected_scope_epoch: scope.deletion_epoch,
            source_observation_ids: [],
            now_iso: '2026-06-01T10:00:12.000Z',
            actions: [],
          },
          { job_id: job.job_id, worker_id: 'worker_A', fence: 1, now_iso: '2026-06-01T10:00:12.000Z' },
        ),
      ).rejects.toMatchObject({ code: 'STALE_LEASE', httpStatus: 409 })

      // Contiguous projection watermark: 1..40 applied, 41 failed, 42 applied -> watermark MUST stay at 40!
      for (let p = 1; p <= 40; p += 1) {
        await store.recordProjectionOutcome({
          tenant_id: 'tenant_a',
          index_name: 'index',
          namespace: 'project:orsus',
          position: p,
          outcome: 'applied',
        })
      }
      await store.recordProjectionOutcome({
        tenant_id: 'tenant_a',
        index_name: 'index',
        namespace: 'project:orsus',
        position: 41,
        outcome: 'failed',
        error_message: 'simulated transient error',
      })
      const after42 = await store.recordProjectionOutcome({
        tenant_id: 'tenant_a',
        index_name: 'index',
        namespace: 'project:orsus',
        position: 42,
        outcome: 'applied',
      })
      expect(after42.contiguous_position).toBe(40)
      expect(after42.failed_positions).toEqual([41])
      expect(after42.completed_positions).toEqual([42])

      // Recovering position 41 jumps contiguous watermark straight to 42!
      const afterRetry41 = await store.recordProjectionOutcome({
        tenant_id: 'tenant_a',
        index_name: 'index',
        namespace: 'project:orsus',
        position: 41,
        outcome: 'applied',
      })
      expect(afterRetry41.contiguous_position).toBe(42)
      expect(afterRetry41.failed_positions).toEqual([])
      expect(afterRetry41.completed_positions).toEqual([])

      // Read barrier blocks final linearization gate with 503 READ_BARRIER_ACTIVE.
      await store.setReadBarrier('tenant_a', 'project:orsus', '2026-06-01T11:00:00.000Z')
      await expect(
        store.finalizeReadLinearization({
          tenant_id: 'tenant_a',
          namespaces: ['project:orsus'],
          query_id: 'q_barrier',
          context_pack_id: 'cp_1',
          reader: { principal_id: 'fixture-reader', actor_type: 'user', namespace: 'project:orsus' },
          retrieved_ids: ['F:f1:v1'],
          presented_ids: ['F:f1:v1'],
          now_iso: '2026-06-01T10:30:00.000Z',
        }),
      ).rejects.toMatchObject({ code: 'READ_BARRIER_ACTIVE', httpStatus: 503 })
      await store.setReadBarrier('tenant_a', 'project:orsus', null)

      // Trusted-verifier guard rejects self-promoted procedure without principal ID.
      const unverifiedProc: ProceduralMemoryRecord = {
        procedure_id: 'proc_1',
        revision: 1,
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        goal_type: 'deploy',
        preconditions: ['tests green'],
        environment_fingerprint: 'darwin-arm64',
        tool_contract: {},
        steps: ['pnpm build'],
        postconditions: ['bundle created'],
        failure_signals: [],
        recovery: [],
        support_runs: [],
        counterexamples: [],
        validation_status: 'sandbox_validated',
        validated_by_principal_id: null,
        cost_estimate: { estimated_tokens: 100, estimated_ms: 500, source: 'test' },
        policy_requirements: [],
        retention_status: 'active',
        created_at: '2026-06-01T10:00:00.000Z',
        updated_at: '2026-06-01T10:00:00.000Z',
      }
      await expect(store.saveProcedure(unverifiedProc)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        httpStatus: 403,
      })
      await store.saveProcedure({ ...unverifiedProc, validated_by_principal_id: 'verifier_principal_1' })
      const procs = await store.listProcedures({ tenant_id: 'tenant_a', namespaces: ['project:orsus'] })
      expect(procs).toHaveLength(1)
    } finally {
      store.close()
    }
  })

  it('enforces unrelated-delete deletion_epoch abort, D_closure with survivor revalidation, feedback revision replay, and backup-restore non-resurrection', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'deletion.sqlite')
    const backupPath = join(dir, 'before-delete.bak.sqlite')
    const restoredPath = join(dir, 'restored.sqlite')
    const store = createEmbeddedMemoryStorage({ dbPath })
    try {
      const obsSecret = makeObservation({ observation_id: 'obs_secret', source_event_id: 'es', content: 'TOP_SECRET_TOKEN_XYZ999' })
      const obsClean = makeObservation({ observation_id: 'obs_clean', source_event_id: 'ec', content: 'Independent public observation.' })
      const obsUnrelated = makeObservation({ observation_id: 'obs_unrel', source_event_id: 'eu', content: 'Unrelated draft note.' })
      await store.commitObservation({
        observation: obsSecret,
        working_state: makeWorkingState(obsSecret, 1),
        enqueue_segmentation_job: false,
      })
      await store.commitObservation({
        observation: obsClean,
        working_state: makeWorkingState(obsClean, 2),
        enqueue_segmentation_job: false,
      })
      await store.commitObservation({
        observation: obsUnrelated,
        working_state: makeWorkingState(obsUnrelated, 3),
        enqueue_segmentation_job: false,
      })

      const ep: EpisodeRecord = {
        episode_id: 'ep_secret',
        revision: 1,
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        session_id: 'sess_1',
        span_id: 'span_1',
        start_seq: 1,
        end_seq: 1,
        observation_ids: ['obs_secret'],
        title: 'Secret episode',
        prediction_cue_title: 'Secret episode',
        summary: 'Contains TOP_SECRET_TOKEN_XYZ999',
        summary_claims: [],
        entities: [],
        key_identifiers: ['TOP_SECRET_TOKEN_XYZ999'],
        time_anchors: [],
        unresolved: [],
        search_text: 'Contains TOP_SECRET_TOKEN_XYZ999',
        content_hash: sha256Hex('Contains TOP_SECRET_TOKEN_XYZ999'),
        processing_status: 'encoded',
        retention_status: 'active',
        embedding_space_id: 'space_v1',
        embedding_vector: [1, 0, 0, 0],
        chunks: [],
        multimodal_refs: [],
        fsrs_state: null,
        model_run_ids: [],
        event_start_time: '2026-06-01T10:00:00.000Z',
        event_end_time: '2026-06-01T10:00:00.000Z',
        created_at: '2026-06-01T10:00:00.000Z',
      }
      await store.commitEpisode(ep, [])

      const scopeBefore = await store.getScopeState('tenant_a', 'project:orsus')
      const [soleFact, multiFact] = await store.commitConsolidation({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        episode_id: 'ep_secret',
        pipeline_version: '1.0',
        expected_scope_epoch: scopeBefore.deletion_epoch,
        source_observation_ids: ['obs_secret', 'obs_clean'],
        now_iso: '2026-06-01T10:05:00.000Z',
        actions: [
          {
            slot_key: 'slot_secret',
            proposition_key: 'prop_secret',
            independent_families: ['fam_es'],
            embedding_space_id: 'space_v1',
            embedding_vector: [1, 0, 0, 0],
            model_run_id: null,
            action: {
              kind: 'new',
              target_fact_id: null,
              relation_to_prior: 'independent',
              valid_from: '2026-06-01T10:00:00.000Z',
              valid_to: null,
              time_precision: 'instant',
              time_basis: 'event_timestamp',
              source_refs: [{ observation_id: 'obs_secret', start: 0, end: 23, source_content_hash: obsSecret.content_sha256, evidence_family_id: 'fam_es' }],
              reason_code: 'new_evidence',
              brief_justification: 'Sole secret fact',
              uncertainty: 'low',
              proposition: {
                subject_id: 'vault',
                predicate: 'token',
                value: 'TOP_SECRET_TOKEN_XYZ999',
                statement: 'Vault token is TOP_SECRET_TOKEN_XYZ999.',
                polarity: 'positive',
                modality: 'fact',
                qualifiers: {},
                category: 'secret',
                cardinality: 'single',
                epistemic_kind: 'observed_fact',
              },
            },
          },
          {
            slot_key: 'slot_multi',
            proposition_key: 'prop_multi',
            independent_families: ['fam_es', 'fam_ec'],
            model_run_id: null,
            action: {
              kind: 'new',
              target_fact_id: null,
              relation_to_prior: 'independent',
              valid_from: '2026-06-01T10:00:00.000Z',
              valid_to: null,
              time_precision: 'instant',
              time_basis: 'event_timestamp',
              source_refs: [
                { observation_id: 'obs_secret', start: 0, end: 10, source_content_hash: obsSecret.content_sha256, evidence_family_id: 'fam_es' },
                { observation_id: 'obs_clean', start: 0, end: 10, source_content_hash: obsClean.content_sha256, evidence_family_id: 'fam_ec' },
              ],
              reason_code: 'new_evidence',
              brief_justification: 'Multi-source fact',
              uncertainty: 'low',
              proposition: {
                subject_id: 'orsus',
                predicate: 'status',
                value: 'ready',
                statement: 'Orsus release is verified by independent sources.',
                polarity: 'positive',
                modality: 'fact',
                qualifiers: {},
                category: 'status',
                cardinality: 'single',
                epistemic_kind: 'observed_fact',
              },
            },
          },
        ],
      })
      expect(soleFact).toBeDefined()
      expect(multiFact).toBeDefined()
      if (soleFact === undefined || multiFact === undefined) return

      // Take backup BEFORE deletion!
      await store.backupToFile(backupPath)
      expect(existsSync(backupPath)).toBe(true)

      // Test feedback revision replay without double-reinforcing (unobserved starts null).
      expect(await store.getMemoryUtility('tenant_a', `F:${multiFact.fact_id}:v1`, 'coding', 'v1')).toBeNull()
      const fbRev1: FeedbackEvent = {
        feedback_event_id: 'fb_1',
        revision: 1,
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        task_run_id: 'run_1',
        task_family: 'coding',
        environment_version: 'v1',
        query_id: 'q1',
        context_pack_id: 'cp1',
        model_version: 'm1',
        task_outcome: 'success',
        feedback_source: 'user_explicit',
        observed_at: '2026-06-01T10:10:00.000Z',
        items: [
          {
            memory_version_id: `F:${multiFact.fact_id}:v1`,
            relevance: 1,
            presented: true,
            utilized: true,
            factual_validity: 'supported',
            attributed_reward: 1.0,
            attribution_method: 'explicit_user',
            evidence_refs: [],
          },
        ],
      }
      const firstFb = await store.applyFeedbackAtomic({ event: fbRev1 })
      expect(firstFb.applied).toBe(true)
      await expect(store.applyFeedbackAtomic({ event: fbRev1 })).resolves.toMatchObject({ duplicate: true })
      // Revision 2 corrects reward from +1.0 to -0.5; replay replaces rev1 instead of double-counting (feedback_count === 1!).
      const rev2Fb = await store.applyFeedbackAtomic({
        event: {
          ...fbRev1,
          revision: 2,
          task_outcome: 'failure',
          observed_at: '2026-06-01T10:12:00.000Z',
          items: [{ ...fbRev1.items[0]!, attributed_reward: -0.5 }],
        },
      })
      expect(rev2Fb.applied).toBe(true)
      const util = await store.getMemoryUtility('tenant_a', `F:${multiFact.fact_id}:v1`, 'coding', 'v1')
      expect(util?.feedback_count).toBe(1)
      expect(util?.utility_estimate).toBe(-0.5)

      // Delete unrelated observation -> bumps deletion_epoch -> stale consolidation citing ONLY clean obs MUST abort!
      const staleEpoch = (await store.getScopeState('tenant_a', 'project:orsus')).deletion_epoch
      await store.executeDeletionClosure({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        request_id: 'del_unrelated',
        observation_ids: ['obs_unrel'],
        episode_ids: [],
        fact_ids: [],
        delete_entire_namespace: false,
        now_iso: '2026-06-01T10:20:00.000Z',
      })
      await expect(
        store.commitConsolidation({
          tenant_id: 'tenant_a',
          namespace: 'project:orsus',
          episode_id: null,
          pipeline_version: '1.0',
          expected_scope_epoch: staleEpoch,
          source_observation_ids: ['obs_clean'],
          now_iso: '2026-06-01T10:21:00.000Z',
          actions: [],
        }),
      ).rejects.toMatchObject({ code: 'SOURCE_REVOKED', httpStatus: 409 })

      // Delete obs_secret -> D_closure purges ep_secret + soleFact + FTS5 + vectors, while revalidating multiFact!
      const delRes = await store.executeDeletionClosure({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        request_id: 'del_secret',
        observation_ids: ['obs_secret'],
        episode_ids: [],
        fact_ids: [],
        delete_entire_namespace: false,
        now_iso: '2026-06-01T10:30:00.000Z',
      })
      expect(delRes.closure.episode_ids).toContain('ep_secret')
      expect(delRes.closure.fact_ids_to_purge).toContain(soleFact.fact_id)
      expect(delRes.revalidated_fact_ids).toEqual([multiFact.fact_id])

      const receipts = await store.listDeletionReceipts('tenant_a', ['project:orsus'], 10)
      expect(receipts[0]).toMatchObject({
        completed_at: '2026-06-01T10:30:00.000Z',
        fact_ids: delRes.closure.fact_ids_to_purge,
        revalidated_count: 1,
      })
      expect(receipts).toHaveLength(2)
      expect(await store.listDeletionReceipts('tenant_a', ['project:orsus'], 1)).toHaveLength(1)
      expect(await store.listDeletionReceipts('tenant_a', ['project:other'], 10)).toEqual([])
      expect(await store.listDeletionReceipts('tenant_a', [], 10)).toEqual([])
      // A stored closure that names no ids reads as an empty receipt.
      const raw = new DatabaseSync(dbPath)
      const stored = raw.prepare('SELECT receipt_id, closure_json FROM deletion_receipts').all()
      raw.exec('UPDATE deletion_receipts SET closure_json = \'{}\'')
      expect((await store.listDeletionReceipts('tenant_a', ['project:orsus'], 10))[0])
        .toMatchObject({ fact_ids: [], episodes_count: 0, revalidated_count: 0 })
      for (const row of stored) {
        raw.prepare('UPDATE deletion_receipts SET closure_json = ? WHERE receipt_id = ?')
          .run(String(row['closure_json']), String(row['receipt_id']))
      }
      raw.close()

      const survivingFacts = await store.listFacts({ tenant_id: 'tenant_a', namespaces: ['project:orsus'] })
      expect(survivingFacts.map(f => f.fact_id)).toEqual([multiFact.fact_id])
      expect(survivingFacts[0]?.source_refs.map(r => r.observation_id)).toEqual(['obs_clean'])

      // Export external tombstones and restore the pre-deletion backup -> TOP_SECRET_TOKEN_XYZ999 MUST NOT resurrect!
      const exportedTombstones = await store.exportTombstones('tenant_a')
      expect(exportedTombstones.length).toBeGreaterThan(0)
      store.close()

      const restoreReport = await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
        backupPath,
        targetPath: restoredPath,
        tombstones: exportedTombstones,
        nowIso: '2026-06-01T11:00:00.000Z',
      })
      expect(restoreReport.readBarrierLifted).toBe(true)
      expect(restoreReport.factsPurged).toBeGreaterThanOrEqual(1)

      const restoredStore = createEmbeddedMemoryStorage({ dbPath: restoredPath })
      try {
        const bm25AfterRestore = await restoredStore.searchBm25({
          tenant_id: 'tenant_a',
          namespaces: ['project:orsus'],
          query: 'TOP_SECRET_TOKEN_XYZ999',
          valid_time: { relation: 'any' },
          recorded_time_cutoff: '2026-06-02T00:00:00.000Z',
          limit: 10,
        })
        expect(bm25AfterRestore).toHaveLength(0)

        const denseAfterRestore = await restoredStore.searchDense({
          tenant_id: 'tenant_a',
          namespaces: ['project:orsus'],
          query_vector: [1, 0, 0, 0],
          embedding_space_id: 'space_v1',
          valid_time: { relation: 'any' },
          recorded_time_cutoff: '2026-06-02T00:00:00.000Z',
          limit: 10,
        })
        expect(denseAfterRestore).toHaveLength(0)

        const restoredFacts = await restoredStore.listFacts({ tenant_id: 'tenant_a', namespaces: ['project:orsus'] })
        expect(restoredFacts.map(f => f.fact_id)).toEqual([multiFact.fact_id])
      } finally {
        restoredStore.close()
      }
    } finally {
      store.close()
    }
  })

  it('covers segmentation non-overlap, history, window expansion, FSRS CAS replay, retention archiving, and linearization gate stripping', async () => {
    const dir = makeTempDir()
    const store = createEmbeddedMemoryStorage({ dbPath: join(dir, 'full-port.sqlite') })
    try {
      const o1 = makeObservation({ observation_id: 'o1', source_event_id: 's1', content: 'Turn 1: configure Orsus.' })
      const o2 = makeObservation({ observation_id: 'o2', source_event_id: 's2', content: 'Turn 2: enable FTS5.' })
      const o3 = makeObservation({ observation_id: 'o3', source_event_id: 's3', content: 'Turn 3: run verification.' })
      for (const [idx, o] of [o1, o2, o3].entries()) {
        await store.commitObservation({
          observation: o,
          working_state: makeWorkingState(o, idx + 1),
          enqueue_segmentation_job: false,
        })
      }

      const window = await store.expandObservationWindow('tenant_a', 'project:orsus', 'o2', 1)
      expect(window.map(o => o.observation_id)).toEqual(['o1', 'o2', 'o3'])

      // Non-overlapping finalized spans succeed; overlapping fresh finalized span rejects with 409 VERSION_CONFLICT.
      const seg1 = await store.commitSegmentation({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        session_id: 'sess_1',
        finalized_spans: [
          {
            span_id: 'span_1',
            tenant_id: 'tenant_a',
            namespace: 'project:orsus',
            session_id: 'sess_1',
            revision: 1,
            start_id: 'o1',
            end_id: 'o2',
            start_seq: 1,
            end_seq: 2,
            observation_ids: ['o1', 'o2'],
            state: 'finalized',
            goal_label: 'Setup',
            information_class: 'informative',
            boundary_evidence_ids: ['o2'],
            decision_cutoff_seq: 2,
            created_at: '2026-06-01T10:05:00.000Z',
          },
        ],
        provisional_span: null,
        next_segment_start_seq: 3,
        late_revisions: [],
      })
      expect(seg1.encode_job_ids).toHaveLength(1)

      await expect(
        store.commitSegmentation({
          tenant_id: 'tenant_a',
          namespace: 'project:orsus',
          session_id: 'sess_1',
          finalized_spans: [
            {
              span_id: 'span_overlap',
              tenant_id: 'tenant_a',
              namespace: 'project:orsus',
              session_id: 'sess_1',
              revision: 1,
              start_id: 'o2',
              end_id: 'o3',
              start_seq: 2,
              end_seq: 3,
              observation_ids: ['o2', 'o3'],
              state: 'finalized',
              goal_label: 'Overlap',
              information_class: 'informative',
              boundary_evidence_ids: ['o3'],
              decision_cutoff_seq: 3,
              created_at: '2026-06-01T10:06:00.000Z',
            },
          ],
          provisional_span: null,
          next_segment_start_seq: 4,
          late_revisions: [],
        }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', httpStatus: 409 })

      // FSRS CAS version check + superseded review history.
      const s0 = {
        algorithm: 'FSRS-6' as const,
        stability_days: 2.0,
        difficulty: 5.0,
        last_reviewed_at: null,
        state_version: 0,
        parameter_hash: 'p1',
      }
      const s1 = { ...s0, stability_days: 4.5, last_reviewed_at: '2026-06-01T12:00:00.000Z', state_version: 1 }
      await store.commitFsrsReview({
        tenant_id: 'tenant_a',
        memory_id: 'mem_fsrs_1',
        expected_state_version: 0,
        new_state: s1,
        entry: {
          review_id: 'rev_1',
          revision: 1,
          superseded: false,
          tenant_id: 'tenant_a',
          memory_id: 'mem_fsrs_1',
          rating: 3,
          state_version_before: 0,
          state_version_after: 1,
          reviewed_at: '2026-06-01T12:00:00.000Z',
          feedback_ref: 'fb_1',
          algorithm_fingerprint: 'fsrs6',
          state_before: s0,
          state_after: s1,
        },
      })
      await expect(
        store.commitFsrsReview({
          tenant_id: 'tenant_a',
          memory_id: 'mem_fsrs_1',
          expected_state_version: 0,
          new_state: s1,
          entry: {
            review_id: 'rev_stale',
            revision: 1,
            superseded: false,
            tenant_id: 'tenant_a',
            memory_id: 'mem_fsrs_1',
            rating: 2,
            state_version_before: 0,
            state_version_after: 1,
            reviewed_at: '2026-06-01T12:01:00.000Z',
            feedback_ref: 'fb_2',
            algorithm_fingerprint: 'fsrs6',
            state_before: s0,
            state_after: s1,
          },
        }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', httpStatus: 409 })

      // ModelRun cache invalidation + linearization gate strips tombstoned candidates.
      await store.recordModelRun({
        run_id: 'run_del_test',
        tenant_id: 'tenant_a',
        task_type: 'consolidate',
        model_id: 'gemini-3.5-flash',
        model_revision: 'rev1',
        served_name: 'writer_llm',
        prompt_version: 'p1',
        schema_version: 's1',
        input_source_ids: ['o1'],
        input_hash: 'h1',
        temperature: 0,
        max_output_tokens: 512,
        attempt: 1,
        status: 'succeeded',
        validation_status: 'validated',
        usage: { input_tokens: 10, output_tokens: 20 },
        latency_ms: 42,
        cache_hit: false,
        created_at: '2026-06-01T10:10:00.000Z',
      })

      const scope = await store.getScopeState('tenant_a', 'project:orsus')
      const [liveFact] = await store.commitConsolidation({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        episode_id: null,
        pipeline_version: '1.0',
        expected_scope_epoch: scope.deletion_epoch,
        source_observation_ids: ['o2'],
        now_iso: '2026-06-01T10:15:00.000Z',
        actions: [
          {
            slot_key: 'slot_fts',
            proposition_key: 'prop_fts',
            independent_families: ['fam_s2'],
            model_run_id: null,
            action: {
              kind: 'new',
              target_fact_id: null,
              relation_to_prior: 'independent',
              valid_from: '2026-06-01T10:00:00.000Z',
              valid_to: null,
              time_precision: 'instant',
              time_basis: 'event_timestamp',
              source_refs: [{ observation_id: 'o2', start: 0, end: 10, source_content_hash: o2.content_sha256 }],
              reason_code: 'new_evidence',
              brief_justification: 'FTS enabled',
              uncertainty: 'low',
              proposition: {
                subject_id: 'orsus',
                predicate: 'fts5',
                value: 'enabled',
                statement: 'Orsus enables SQLite FTS5 lexical search by default.',
                polarity: 'positive',
                modality: 'fact',
                qualifiers: {},
                category: 'config',
                cardinality: 'single',
                epistemic_kind: 'observed_fact',
              },
            },
          },
        ],
      })
      expect(liveFact).toBeDefined()
      if (liveFact === undefined) return

      const hist = await store.getMemoryHistory('tenant_a', ['project:orsus'], liveFact.fact_id)
      expect(hist?.object_kind).toBe('fact')
      expect(hist?.source_observations.map(o => o.observation_id)).toEqual(['o2'])

      const liveMap = await store.verifyLiveCandidates(
        'tenant_a',
        ['project:orsus'],
        [`F:${liveFact.fact_id}:v1`],
        { relation: 'at', at_utc: '2026-06-02T00:00:00.000Z' },
        '2026-06-02T00:00:00.000Z',
      )
      expect(liveMap.size).toBe(1)

      // Archiving hides fact from BM25; restoring makes it searchable again.
      await store.setRetentionStatus('tenant_a', liveFact.fact_id, 'archived')
      const archivedBm25 = await store.searchBm25({
        tenant_id: 'tenant_a',
        namespaces: ['project:orsus'],
        query: 'FTS5 lexical search',
        valid_time: { relation: 'any' },
        recorded_time_cutoff: '2026-06-02T00:00:00.000Z',
        limit: 5,
      })
      expect(archivedBm25).toHaveLength(0)
      await store.setRetentionStatus('tenant_a', liveFact.fact_id, 'active')

      // Delete o1 (purges run_del_test cache!) and verify linearization gate strips tombstoned IDs cleanly.
      const del1 = await store.executeDeletionClosure({
        tenant_id: 'tenant_a',
        namespace: 'project:orsus',
        request_id: 'del_o1',
        observation_ids: ['o1'],
        episode_ids: [],
        fact_ids: [],
        delete_entire_namespace: false,
        now_iso: '2026-06-01T10:30:00.000Z',
      })
      expect(del1.closure.cache_keys_invalidated).toBe(1)

      const receipt = await store.finalizeReadLinearization({
        tenant_id: 'tenant_a',
        namespaces: ['project:orsus'],
        query_id: 'q_gate',
        context_pack_id: 'cp_gate',
        reader: { principal_id: 'fixture-reader', actor_type: 'user', namespace: 'project:orsus' },
        retrieved_ids: [`F:${liveFact.fact_id}:v1`, 'o1'],
        presented_ids: [`F:${liveFact.fact_id}:v1`, 'o1'],
        now_iso: '2026-06-01T10:31:00.000Z',
      })
      expect(receipt.presented_ids).toEqual([`F:${liveFact.fact_id}:v1`])
      expect(receipt.removed_at_gate_ids).toEqual(['o1'])
      const persistedReceipt = await store.getExposureReceipt({
        tenant_id: 'tenant_a',
        query_id: 'q_gate',
        context_pack_id: 'cp_gate',
        namespaces: ['project:orsus'],
        reader: { principal_id: 'fixture-reader', actor_type: 'user', namespace: 'project:orsus' },
      })
      expect(persistedReceipt?.exposure_receipt_id).toBe(receipt.exposure_receipt_id)
    } finally {
      store.close()
    }
  })

  async function folderClaims() {
    const store = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const observation = makeObservation({ observation_id: 'obs_folder', source_event_id: 'folder', content: 'Folder.' })
    await store.commitObservation({ observation, working_state: makeWorkingState(observation), enqueue_segmentation_job: false })
    const scope = await store.getScopeState('tenant_a', 'project:orsus')
    const commit = async (value: string, trust: string, hypothesis = false) => (await store.commitConsolidation({
      tenant_id: 'tenant_a', namespace: 'project:orsus', episode_id: null, pipeline_version: '1.0',
      expected_scope_epoch: scope.deletion_epoch, source_observation_ids: ['obs_folder'], now_iso: '2026-06-01T10:00:00.000Z',
      actions: [{
        slot_key: 'slot_folder', proposition_key: `prop_${value}`, independent_families: ['fam_folder'], model_run_id: null,
        ...(hypothesis ? { new_epistemic_status: 'hypothesis' as const } : {}),
        action: {
          kind: 'new', target_fact_id: null, relation_to_prior: 'independent', valid_from: '2026-01-01T00:00:00.000Z',
          valid_to: null, time_precision: 'instant', time_basis: 'event_timestamp',
          source_refs: [{ observation_id: 'obs_folder', start: 0, end: 7, source_content_hash: observation.content_sha256 }],
          reason_code: 'new_evidence', brief_justification: 'fixture', uncertainty: 'low',
          proposition: {
            subject_id: 'project', predicate: 'folder', value, statement: value, polarity: 'positive', modality: 'fact',
            qualifiers: { trust }, category: 'space', cardinality: 'single', epistemic_kind: 'reported_fact',
          },
        },
      }],
    }))[0]
    return { store, commit }
  }

  it.each([
    ['untrusted', 'verified', 'verified'], ['internal', 'internal', 'internal'], ['verified', 'internal', 'verified'],
  ] as const)('raises a %s hypothesis restated with %s trust, which then records %s', async (held, restated, kept) => {
    const { store, commit } = await folderClaims()
    try {
      const guess = await commit('Green', held, true)
      const raised = await commit('Green', restated)
      expect(raised).toMatchObject({
        fact_id: guess?.fact_id, revision: 2, epistemic_status: 'supported', qualifiers: { trust: kept },
      })
    } finally {
      store.close()
    }
  })

  it('refuses a supported restatement of a hypothesis while another value is current', async () => {
    const { store, commit } = await folderClaims()
    try {
      await commit('Green', 'internal')
      await commit('Blue', 'untrusted', true)
      await expect(commit('Blue', 'internal')).rejects.toMatchObject({ code: 'SLOT_CONFLICT' })
    } finally {
      store.close()
    }
  })

  it('surfaces active v9_episodes rows in listEpisodes ordered by created_at descending', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'v9-episodes-list.sqlite')
    const store = createEmbeddedMemoryStorage({ dbPath })
    store.close()

    const rawDb = new DatabaseSync(dbPath)
    try {
      const insertV9 = rawDb.prepare(`
        INSERT INTO v9_episodes (
          episode_id, tenant_id, namespace, session_id, seq_start, seq_end,
          valid_from, valid_to, recorded_from, recorded_to, narrative_text,
          support_groups_json, community_key, retention_status, content_sha256
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      insertV9.run(
        'v9_ep_older',
        'tenant_a',
        'project:orsus',
        'sess_v9_1',
        1,
        4,
        '2026-06-01T08:00:00.000Z',
        '2026-06-01T08:10:00.000Z',
        '2026-06-01T08:15:00.000Z',
        null,
        'Older V9 Episode Title\nDetailed summary of older session.',
        '[]',
        null,
        'active',
        sha256Hex('Older V9 Episode Title'),
      )
      insertV9.run(
        'v9_ep_newer',
        'tenant_a',
        'project:orsus',
        'sess_v9_2',
        5,
        9,
        '2026-06-02T09:00:00.000Z',
        null,
        '2026-06-02T09:30:00.000Z',
        null,
        'Newer V9 Episode Title\nDetailed summary of newer session.',
        '[]',
        null,
        'active',
        sha256Hex('Newer V9 Episode Title'),
      )
      insertV9.run(
        'v9_ep_closed',
        'tenant_a',
        'project:orsus',
        'sess_v9_3',
        10,
        12,
        '2026-06-03T09:00:00.000Z',
        null,
        '2026-06-03T09:30:00.000Z',
        '2026-06-03T10:00:00.000Z',
        'Closed V9 Episode',
        '[]',
        null,
        'active',
        sha256Hex('Closed V9 Episode'),
      )
      insertV9.run(
        'v9_ep_tombstoned',
        'tenant_a',
        'project:orsus',
        'sess_v9_4',
        13,
        15,
        '2026-06-04T09:00:00.000Z',
        null,
        '2026-06-04T09:30:00.000Z',
        null,
        'Tombstoned V9 Episode',
        '[]',
        null,
        'active',
        sha256Hex('Tombstoned V9 Episode'),
      )
      rawDb.prepare(`
        INSERT INTO v9_tombstones (
          tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run('tenant_a', 'tomb_1', 'project:orsus', 'v9_episode', 'v9_ep_tombstoned', 1, '2026-06-04T10:00:00.000Z')
    } finally {
      rawDb.close()
    }

    const reopened = createEmbeddedMemoryStorage({ dbPath })
    try {
      const episodes = await reopened.listEpisodes('tenant_a', ['project:orsus'], 10)
      expect(episodes.map(ep => ep.episode_id)).toEqual(['v9_ep_newer', 'v9_ep_older'])
      expect(episodes[0]).toMatchObject({
        episode_id: 'v9_ep_newer',
        namespace: 'project:orsus',
        session_id: 'sess_v9_2',
        start_seq: 5,
        end_seq: 9,
        title: 'Newer V9 Episode Title',
        summary: 'Newer V9 Episode Title\nDetailed summary of newer session.',
        created_at: '2026-06-02T09:30:00.000Z',
        retention_status: 'active',
      })
    } finally {
      reopened.close()
    }
  })
})
