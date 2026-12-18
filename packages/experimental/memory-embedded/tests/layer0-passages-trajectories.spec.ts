/**
 * Real-file `node:sqlite` tests for Orsus Memory v2 Layer 0 raw passages, strictly scoped
 * neighbor windows, space-isolated passage embeddings, structured trajectories, forward-only
 * schema v1 -> v2 migration, deletion closure (`D_closure`), and backup/restore non-resurrection.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createEmbeddedMemoryStorage,
  EMBEDDED_SCHEMA_VERSION,
  EmbeddedMemoryStorage,
  resolveEmbeddedMemoryConfig,
  sha256Hex,
  type ObservationRecord,
  type QualifiedNamespace,
  type RawPassageRecord,
  type TrajectoryRecord,
  type ValidTimeFilter,
  type WorkingState,
} from '../src/index.ts'
import { passageScopeToken } from '../src/lexical.ts'
import { setHistoricalFixtureSchema } from './historical-schema.ts'

const tempDirs: string[] = []
const VALID_ANY: ValidTimeFilter = { relation: 'any' }
const FUTURE_CUTOFF = '2026-12-31T23:59:59.000Z'

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orsus-mem-l0-'))
  tempDirs.push(dir)
  return dir
}

function makeObservation(overrides: Partial<ObservationRecord> = {}): ObservationRecord {
  const content = overrides.content ?? 'Default observation content.'
  const sourceId = overrides.source_id ?? 'src_chat'
  const sourceEventId = overrides.source_event_id ?? 'evt_1'
  const tenantId = overrides.tenant_id ?? 'tenant_v2'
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
    event_time: overrides.event_time ?? '2026-08-01T10:00:00.000Z',
    received_at: overrides.received_at ?? '2026-08-01T10:00:00.000Z',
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
    active_goal: 'Verify Layer 0 passages and trajectories',
    constraints: [],
    pending_actions: [],
    unresolved_questions: [],
    recent_observations: [obs],
    updated_at: obs.received_at,
    version,
  }
}

function makePassage(
  obs: ObservationRecord,
  ordinal: number,
  text: string,
  overrides: Partial<RawPassageRecord> = {},
): RawPassageRecord {
  const codePoints = Array.from(text).length
  return {
    passage_id: overrides.passage_id ?? `psg_${obs.observation_id}_${String(ordinal)}`,
    tenant_id: obs.tenant_id,
    namespace: obs.namespace,
    observation_id: obs.observation_id,
    session_id: obs.session_id,
    sequence: obs.sequence,
    passage_ordinal: ordinal,
    start_code_point: overrides.start_code_point ?? 0,
    end_code_point: overrides.end_code_point ?? codePoints,
    char_start: overrides.char_start ?? 0,
    char_end: overrides.char_end ?? text.length,
    speaker_id: obs.speaker_id,
    speaker_role: obs.speaker_role,
    source_kind: obs.source_kind,
    epistemic_role: overrides.epistemic_role ?? 'user_stated',
    event_time: overrides.event_time !== undefined ? overrides.event_time : obs.event_time,
    recorded_at: overrides.recorded_at ?? obs.received_at,
    resolved_time_anchors: overrides.resolved_time_anchors ?? [],
    text,
    indexed_text: overrides.indexed_text ?? text,
    content_hash: overrides.content_hash ?? sha256Hex(text),
    retention_status: overrides.retention_status ?? 'active',
    embedding_space_id: overrides.embedding_space_id ?? 'space_dense_v2',
    embedding_model_fingerprint: overrides.embedding_model_fingerprint ?? 'qwen3-embed-v2',
    created_at: overrides.created_at ?? obs.received_at,
  }
}

function makeBasisVector(dims: number, hotIndex: number): number[] {
  const vec = new Array<number>(dims).fill(0)
  vec[hotIndex] = 1
  return vec
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Embedded node:sqlite Layer 0 passages, trajectories & v1->v2 migration', () => {
  it('validates resolveEmbeddedMemoryConfig bounds and rejects invalid tunables', () => {
    const resolved = resolveEmbeddedMemoryConfig({
      dbPath: ':memory:',
      ftsTokenizer: { cjkNgramSize: 3, maxTotalQueryClauses: 64 },
      runtimePolicy: { defaultFeedbackLearningRate: 0.2 },
    })
    expect(resolved.ftsTokenizer.cjkNgramSize).toBe(3)
    expect(resolved.ftsTokenizer.maxTotalQueryClauses).toBe(64)
    expect(resolved.runtimePolicy.defaultFeedbackLearningRate).toBe(0.2)

    expect(() => resolveEmbeddedMemoryConfig({ dbPath: ':memory:', ftsTokenizer: { cjkNgramSize: 0 } })).toThrow()
    expect(() =>
      resolveEmbeddedMemoryConfig({ dbPath: ':memory:', ftsTokenizer: { maxTotalQueryClauses: 32 } }),
    ).toThrow()
    expect(() => resolveEmbeddedMemoryConfig({ dbPath: ':memory:', vectorGuard: { minL2Norm: 0 } })).toThrow()
    expect(() =>
      resolveEmbeddedMemoryConfig({ dbPath: ':memory:', runtimePolicy: { defaultFeedbackLearningRate: 1.5 } }),
    ).toThrow()
  })

  it('applies forward-only v1 -> v2 migration without losing pre-existing v1 rows', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'v1-upgrade.sqlite')

    // 1. Seed a genuine v1 SQLite database with an observation & scope_state row.
    const v1Seed = createEmbeddedMemoryStorage({ dbPath })
    const obs = makeObservation({
      source_event_id: 'v1_evt_1',
      content: 'Existing v1 observation preserved across forward migration.',
    })
    await v1Seed.commitObservation({
      observation: obs,
      working_state: makeWorkingState(obs),
      enqueue_segmentation_job: false,
    })
    v1Seed.close()

    // Simulate a legacy v1 file on disk by dropping v2 tables and rolling meta/migrations back to v1.
    const raw = new DatabaseSync(dbPath)
    setHistoricalFixtureSchema(raw, 1)
    raw.close()

    // 2. Reopen with v2 storage; verify forward migration upgrades to v2 and preserves v1 data.
    const upgraded = createEmbeddedMemoryStorage({ dbPath })
    try {
      const inspectDb = new DatabaseSync(dbPath, { readOnly: true })
      const metaRow = inspectDb.prepare('SELECT schema_version FROM meta WHERE singleton = 1').get()
      inspectDb.close()
      expect(metaRow).toEqual({ schema_version: EMBEDDED_SCHEMA_VERSION })

      const preserved = await upgraded.getObservationsByIds(obs.tenant_id, [obs.observation_id])
      expect(preserved[0]?.content).toBe('Existing v1 observation preserved across forward migration.')

      // Verify v2 Layer 0 write works immediately on the upgraded database.
      const passage = makePassage(obs, 0, 'Migrated database supports Layer 0 passages cleanly.')
      const commitRes = await upgraded.commitRawPassages({
        tenant_id: obs.tenant_id,
        namespace: obs.namespace,
        observation_id: obs.observation_id,
        passages: [passage],
      })
      expect(commitRes.inserted_count).toBe(1)
      expect(commitRes.dedup_count).toBe(0)
    } finally {
      upgraded.close()
    }
  })

  it('intersects canonical source postings by exact tenant and namespace on a v15 upgrade and on new intake', async () => {
    const dbPath = join(makeTempDir(), 'v15-source-postings.sqlite')
    const source = makeObservation({
      source_event_id: 'source-allowed',
      namespace: 'project:authorized',
      content: '基準 point loadDocument cache',
    })
    const predecessor = createEmbeddedMemoryStorage({ dbPath })
    for (const observation of [
      source,
      makeObservation({ ...source, tenant_id: 'tenant_other', dedup_key: 'other', source_event_id: 'other' }),
      makeObservation({
        ...source, namespace: 'project:unauthorized', source_event_id: 'outside', observation_id: 'outside', dedup_key: 'outside',
      }),
    ]) {
      await predecessor.commitObservation({
        observation, working_state: makeWorkingState(observation), enqueue_segmentation_job: false,
      })
    }
    predecessor.close()

    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      ALTER TABLE passages_fts RENAME TO successor_passages_fts;
      CREATE VIRTUAL TABLE passages_fts USING fts5 (
        passage_id UNINDEXED, tenant_id UNINDEXED, namespace UNINDEXED,
        observation_id UNINDEXED, session_id UNINDEXED, sequence UNINDEXED, cjk_text, code_text,
        tokenize = 'unicode61 tokenchars ''_.-:/'''
      );
      INSERT INTO passages_fts
      SELECT passage_id, tenant_id, namespace, observation_id, session_id, sequence, cjk_text, code_text
      FROM successor_passages_fts;
      DROP TABLE successor_passages_fts;
      DROP INDEX fact_evidence_original_source_idx;
      DELETE FROM schema_migrations WHERE version >= 16;
      UPDATE meta SET schema_version = 15;
    `)
    legacy.close()

    const storage = createEmbeddedMemoryStorage({ dbPath })
    try {
      const newSource = makeObservation({
        ...source, source_event_id: 'new-allowed', observation_id: 'new-allowed', dedup_key: 'new-allowed', sequence: 1,
      })
      await storage.commitObservation({
        observation: newSource, working_state: makeWorkingState(newSource), enqueue_segmentation_job: false,
      })
      const sql = new DatabaseSync(dbPath, { readOnly: true })
      try {
        const text = 'cjk_text:"基準"'
        const match = sql.prepare('SELECT observation_id FROM passages_fts WHERE passages_fts MATCH ? ORDER BY observation_id')
        expect(match.all(text)).toHaveLength(4)
        const scoped = `${text} AND source_scope:${passageScopeToken(source.tenant_id, source.namespace)}`
        expect(match.all(scoped)).toEqual([{ observation_id: 'new-allowed' }, { observation_id: source.observation_id }]
          .sort((a, b) => (a.observation_id < b.observation_id ? -1 : 1)))
        expect(sql.prepare('SELECT schema_version FROM meta').get()).toEqual({ schema_version: EMBEDDED_SCHEMA_VERSION })
        expect(sql.prepare("SELECT name FROM sqlite_schema WHERE name = 'fact_evidence_original_source_idx'").get())
          .toEqual({ name: 'fact_evidence_original_source_idx' })
      } finally {
        sql.close()
      }
      const hits = await storage.searchPassagesBm25({
        tenant_id: source.tenant_id, namespaces: [source.namespace], query: '基準 loadDocument',
        valid_time: VALID_ANY, recorded_time_cutoff: FUTURE_CUTOFF, limit: 5, source_atoms_only: true,
      })
      expect(hits.map(hit => hit.observation_id).sort()).toEqual(['new-allowed', source.observation_id].sort())
      expect(hits.every(hit => hit.raw_score > 0)).toBe(true)
    } finally {
      storage.close()
    }
  })

  it('commits multilingual (zh/en/ja/mixed/code) passages idempotently, rejects hash conflict, and serves FTS5 BM25 + space-isolated dense search', async () => {
    const dir = makeTempDir()
    const storage = createEmbeddedMemoryStorage({ dbPath: join(dir, 'multilingual.sqlite') })
    try {
      const tenant = 'tenant_ml'
      const ns: QualifiedNamespace = 'project:polyglot'

      const samples: readonly { id: string; seq: number; text: string; query: string }[] = [
        {
          id: 'zh',
          seq: 0,
          text: '我们在上海浦东部署了分布式向量检索集群，延迟低于三十毫秒。',
          query: '分布式向量检索',
        },
        {
          id: 'en',
          seq: 1,
          text: 'The telemetry pipeline rotates encryption keys every ninety days automatically.',
          query: 'rotates encryption keys',
        },
        {
          id: 'ja',
          seq: 2,
          text: '東京リージョンのバックアップ手順書と障害復旧プロセスを更新しました。',
          query: '障害復旧プロセス',
        },
        {
          id: 'code',
          seq: 3,
          text: 'Call fetchPassageNeighborWindow with ERR_SLOT_CONFLICT_409 handler in memory_pg.',
          query: 'ERR_SLOT_CONFLICT_409',
        },
      ]

      const committedPassages: RawPassageRecord[] = []
      for (const sample of samples) {
        const obs = makeObservation({
          tenant_id: tenant,
          namespace: ns,
          session_id: 'sess_ml',
          sequence: sample.seq,
          source_event_id: `ml_${sample.id}`,
          content: sample.text,
          received_at: `2026-08-01T10:0${String(sample.seq)}:00.000Z`,
          event_time: `2026-08-01T10:0${String(sample.seq)}:00.000Z`,
        })
        await storage.commitObservation({
          observation: obs,
          working_state: makeWorkingState(obs, sample.seq + 1),
          enqueue_segmentation_job: false,
        })
        const passage = makePassage(obs, 0, sample.text, {
          embedding_space_id: 'space_alpha_8d',
          resolved_time_anchors: [
            {
              original_expression: '2026-08-01',
              resolved_utc_iso: `2026-08-01T10:0${String(sample.seq)}:00.000Z`,
              time_precision: 'instant',
              time_basis: 'event_timestamp',
              resolution_method: 'iso_literal',
            },
          ],
        })
        const res = await storage.commitRawPassages({
          tenant_id: tenant,
          namespace: ns,
          observation_id: obs.observation_id,
          passages: [passage],
        })
        expect(res.inserted_count).toBe(1)
        expect(res.dedup_count).toBe(0)
        committedPassages.push(passage)
      }

      // Idempotent replay of exact same passage returns dedup_count = 1.
      const firstPassage = committedPassages[0]
      expect(firstPassage).toBeDefined()
      if (!firstPassage) {
        throw new Error('Expected first passage')
      }
      const dupRes = await storage.commitRawPassages({
        tenant_id: tenant,
        namespace: ns,
        observation_id: firstPassage.observation_id,
        passages: [firstPassage],
      })
      expect(dupRes.inserted_count).toBe(0)
      expect(dupRes.dedup_count).toBe(1)

      // Conflicting content_hash for the same (observation_id, passage_ordinal) MUST fail with 409.
      await expect(
        storage.commitRawPassages({
          tenant_id: tenant,
          namespace: ns,
          observation_id: firstPassage.observation_id,
          passages: [
            {
              ...firstPassage,
              text: 'Conflicting mutated text',
              indexed_text: 'Conflicting mutated text',
              content_hash: sha256Hex('Conflicting mutated text'),
            },
          ],
        }),
      ).rejects.toMatchObject({ httpStatus: 409 })

      // Verify FTS5 BM25 hits every language (zh, en, ja, code).
      for (const [idx, sample] of samples.entries()) {
        const hits = await storage.searchPassagesBm25({
          tenant_id: tenant,
          namespaces: [ns],
          query: sample.query,
          valid_time: VALID_ANY,
          recorded_time_cutoff: FUTURE_CUTOFF,
          limit: 5,
        })
        const expectedPassage = committedPassages[idx]
        expect(hits.length).toBeGreaterThanOrEqual(1)
        expect(hits[0]?.passage.passage_id).toBe(expectedPassage?.passage_id)
        expect(hits[0]?.raw_score).toBeGreaterThan(0)
      }

      // Verify strict embedding_space_id isolation across two SAME-dimension (8-dim) spaces.
      const p0 = committedPassages[0]
      const p1 = committedPassages[1]
      if (!p0 || !p1) {
        throw new Error('Expected passages')
      }
      await storage.upsertPassageEmbeddings({
        tenant_id: tenant,
        namespace: ns,
        embedding_space_id: 'space_alpha_8d',
        model_fingerprint: 'model-alpha-fp',
        embeddings: [{ passage_id: p0.passage_id, vector: makeBasisVector(8, 2) }],
      })
      await storage.upsertPassageEmbeddings({
        tenant_id: tenant,
        namespace: ns,
        embedding_space_id: 'space_beta_8d',
        model_fingerprint: 'model-beta-fp',
        embeddings: [{ passage_id: p1.passage_id, vector: makeBasisVector(8, 2) }],
      })

      const alphaHits = await storage.searchPassagesDense({
        tenant_id: tenant,
        namespaces: [ns],
        embedding_space_id: 'space_alpha_8d',
        query_vector: makeBasisVector(8, 2),
        valid_time: VALID_ANY,
        recorded_time_cutoff: FUTURE_CUTOFF,
        limit: 5,
      })
      expect(alphaHits.map(h => h.passage.passage_id)).toEqual([p0.passage_id])

      const betaHits = await storage.searchPassagesDense({
        tenant_id: tenant,
        namespaces: [ns],
        embedding_space_id: 'space_beta_8d',
        query_vector: makeBasisVector(8, 2),
        valid_time: VALID_ANY,
        recorded_time_cutoff: FUTURE_CUTOFF,
        limit: 5,
      })
      expect(betaHits.map(h => h.passage.passage_id)).toEqual([p1.passage_id])
    } finally {
      storage.close()
    }
  })

  it('enforces strict (tenant, namespace, session_id) isolation, ordering, recorded_time_cutoff, and tombstone exclusion on neighbor windows', async () => {
    const dir = makeTempDir()
    const storage = createEmbeddedMemoryStorage({ dbPath: join(dir, 'neighbor-window.sqlite') })
    try {
      const tenantA = 'tenant_a'
      const tenantB = 'tenant_b'
      const nsAllowed: QualifiedNamespace = 'project:allowed'
      const nsSecret: QualifiedNamespace = 'project:secret'
      const sharedSession = 'sess_shared'

      const obsList: ObservationRecord[] = []
      for (let seq = 0; seq <= 4; seq += 1) {
        const obs = makeObservation({
          tenant_id: tenantA,
          namespace: nsAllowed,
          session_id: sharedSession,
          sequence: seq,
          source_event_id: `allowed_${String(seq)}`,
          content: `Allowed turn ${String(seq)}`,
          received_at: `2026-08-01T12:0${String(seq)}:00.000Z`,
        })
        const committed = await storage.commitObservation({
          observation: obs,
          working_state: makeWorkingState(obs, seq + 1),
          enqueue_segmentation_job: false,
        })
        const published = seq === 4 ? { ...committed.observation, received_at: '2026-08-01T12:05:00.000Z' }
          : committed.observation
        await storage.commitRawPassages({
          tenant_id: tenantA,
          namespace: nsAllowed,
          observation_id: obs.observation_id,
          passages: [
            makePassage(published, 0, `Allowed turn ${String(seq)} chunk A`),
            makePassage(published, 1, `Allowed turn ${String(seq)} chunk B`),
          ],
        })
        obsList.push(committed.observation)
      }

      // Decoy in SAME session_id & sequence 2, DIFFERENT namespace (project:secret).
      const secretObs = makeObservation({
        tenant_id: tenantA,
        namespace: nsSecret,
        session_id: sharedSession,
        sequence: 2,
        source_event_id: 'secret_ns_2',
        content: 'TOP SECRET CROSS-NAMESPACE DATA',
        received_at: '2026-08-01T12:02:00.000Z',
      })
      await storage.commitObservation({
        observation: secretObs,
        working_state: makeWorkingState(secretObs, 1),
        enqueue_segmentation_job: false,
      })
      await storage.commitRawPassages({
        tenant_id: tenantA,
        namespace: nsSecret,
        observation_id: secretObs.observation_id,
        passages: [makePassage(secretObs, 0, 'TOP SECRET CROSS-NAMESPACE PASSAGE')],
      })

      // Decoy in SAME namespace & session_id & sequence 2, DIFFERENT tenant (tenantB).
      const otherTenantObs = makeObservation({
        tenant_id: tenantB,
        namespace: nsAllowed,
        session_id: sharedSession,
        sequence: 2,
        source_event_id: 'tenant_b_2',
        content: 'TOP SECRET CROSS-TENANT DATA',
        received_at: '2026-08-01T12:02:00.000Z',
      })
      await storage.commitObservation({
        observation: otherTenantObs,
        working_state: makeWorkingState(otherTenantObs, 1),
        enqueue_segmentation_job: false,
      })
      await storage.commitRawPassages({
        tenant_id: tenantB,
        namespace: nsAllowed,
        observation_id: otherTenantObs.observation_id,
        passages: [makePassage(otherTenantObs, 0, 'TOP SECRET CROSS-TENANT PASSAGE')],
      })

      // Window around center=2, radius=1 -> sequences [1, 2, 3], 6 passages, zero cross-ns/cross-tenant leaks.
      const windowPassages = await storage.fetchPassageNeighborWindow({
        tenant_id: tenantA,
        namespace: nsAllowed,
        session_id: sharedSession,
        center_sequence: 2,
        window_radius: 1,
        recorded_time_cutoff: FUTURE_CUTOFF,
        max_passages: 20,
      })
      expect(windowPassages).toHaveLength(6)
      expect(windowPassages.map(p => `${String(p.sequence)}:${String(p.passage_ordinal)}`)).toEqual([
        '1:0',
        '1:1',
        '2:0',
        '2:1',
        '3:0',
        '3:1',
      ])
      for (const p of windowPassages) {
        expect(p.tenant_id).toBe(tenantA)
        expect(p.namespace).toBe(nsAllowed)
      }

      const originals = await storage.fetchPassageNeighborWindow({
        tenant_id: tenantA, namespace: nsAllowed, session_id: sharedSession, center_sequence: 2, window_radius: 1,
        recorded_time_cutoff: FUTURE_CUTOFF, max_passages: 20, source_atoms_only: true,
      })
      expect(originals.map(p => p.text)).toEqual(['Allowed turn 0', 'Allowed turn 1', 'Allowed turn 2'])
      expect(originals.every(p => p.tenant_id === tenantA && p.namespace === nsAllowed)).toBe(true)

      // recorded_time_cutoff excludes sequence 3 (recorded at 12:02).
      const asOfWindow = await storage.fetchPassageNeighborWindow({
        tenant_id: tenantA,
        namespace: nsAllowed,
        session_id: sharedSession,
        center_sequence: 2,
        window_radius: 1,
        recorded_time_cutoff: '2026-08-01T12:01:30.000Z',
        max_passages: 20,
      })
      expect(asOfWindow.map(p => p.sequence)).toEqual([1, 1, 2, 2])

      const beforePublication = await storage.fetchPassageNeighborWindow({
        tenant_id: tenantA, namespace: nsAllowed, session_id: sharedSession, center_sequence: 5, window_radius: 0,
        recorded_time_cutoff: '2026-08-01T12:04:30.000Z', max_passages: 1,
      })
      expect(beforePublication.map(p => p.text)).toEqual(['Allowed turn 4'])

      // Delete observation at sequence 2 -> neighbor window MUST exclude deleted sequence 2 passages.
      const obsSeq2 = obsList[1]
      expect(obsSeq2).toBeDefined()
      if (!obsSeq2) {
        throw new Error('Expected obs at seq 2')
      }
      await storage.executeDeletionClosure({
        tenant_id: tenantA,
        namespace: nsAllowed,
        request_id: 'req_del_seq2',
        observation_ids: [obsSeq2.observation_id],
        episode_ids: [],
        fact_ids: [],
        delete_entire_namespace: false,
        now_iso: '2026-08-01T12:10:00.000Z',
      })
      const postDeleteWindow = await storage.fetchPassageNeighborWindow({
        tenant_id: tenantA,
        namespace: nsAllowed,
        session_id: sharedSession,
        center_sequence: 2,
        window_radius: 1,
        recorded_time_cutoff: FUTURE_CUTOFF,
        max_passages: 20,
      })
      expect(postDeleteWindow.map(p => p.sequence)).toEqual([1, 1, 3, 3])
    } finally {
      storage.close()
    }
  })

  it('stores/searches trajectories, enforces L0:/T: linearization, purges via D_closure, and blocks backup-restore resurrection', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'primary.sqlite')
    const backupPath = join(dir, 'pre-delete-backup.sqlite')
    const restoredPath = join(dir, 'restored.sqlite')

    const storage = createEmbeddedMemoryStorage({ dbPath })
    try {
      const tenant = 'tenant_traj'
      const ns: QualifiedNamespace = 'project:ops'

      const obs1 = makeObservation({
        tenant_id: tenant,
        namespace: ns,
        session_id: 'sess_ops',
        sequence: 0,
        source_event_id: 'ops_1',
        content: 'Investigating Kubernetes CrashLoopBackOff secret_token_omega99',
      })
      const obs2 = makeObservation({
        tenant_id: tenant,
        namespace: ns,
        session_id: 'sess_ops',
        sequence: 1,
        source_event_id: 'ops_2',
        content: 'Surviving diagnostic note stable_anchor_delta42',
      })
      await storage.commitObservation({ observation: obs1, working_state: makeWorkingState(obs1, 1), enqueue_segmentation_job: false })
      await storage.commitObservation({ observation: obs2, working_state: makeWorkingState(obs2, 2), enqueue_segmentation_job: false })

      const p1: RawPassageRecord = {
        ...makePassage(obs1, 0, 'Kubernetes CrashLoopBackOff secret_token_omega99'),
        resolved_time_anchors: [{
          original_expression: 'secret_token_omega99 at noon',
          resolved_utc_iso: '2026-08-01T12:00:00Z',
          time_precision: 'hour',
          time_basis: 'relative_expression',
          resolution_method: 'llm_structured',
        }],
      }
      const p2 = makePassage(obs2, 0, 'Surviving diagnostic note stable_anchor_delta42')
      await storage.commitRawPassages({
        tenant_id: tenant,
        namespace: ns,
        observation_id: obs1.observation_id,
        passages: [p1],
      })
      await storage.commitRawPassages({
        tenant_id: tenant,
        namespace: ns,
        observation_id: obs2.observation_id,
        passages: [p2],
      })
      const originals = await storage.getSourcePassages({
        tenant_id: tenant, namespaces: [ns], recorded_time_cutoff: FUTURE_CUTOFF,
        source_time: { kind: 'event', valid_time: VALID_ANY }, limit: 4,
        sources: [{ namespace: ns, observation_id: obs1.observation_id }, { namespace: ns, observation_id: obs2.observation_id }],
      })
      const [original1, original2] = originals
      if (original1 === undefined || original2 === undefined) throw new Error('Expected two original source passages')
      expect(originals.map(p => p.text)).toEqual([obs1.content, obs2.content])
      await storage.upsertPassageEmbeddings({
        tenant_id: tenant,
        namespace: ns,
        embedding_space_id: 'space_ops_4d',
        model_fingerprint: 'ops-fp',
        embeddings: [
          { passage_id: p1.passage_id, vector: [1, 0, 0, 0] },
          { passage_id: original1.passage_id, vector: [1, 0, 0, 0] },
          { passage_id: p2.passage_id, vector: [0, 1, 0, 0] },
        ],
      })
      storage.runInTransaction((db) => {
        db.prepare(
          "INSERT INTO model_runs (tenant_id, run_id, task_type, input_source_ids_json, record_json, created_at) VALUES (?, ?, 'recall', ?, '{}', ?)",
        ).run(tenant, 'deleted_passage_run', JSON.stringify([`L0:${p1.passage_id}:v1`]), obs1.received_at)
      })

      const inspectPassage = (path: string, deleted: boolean) => {
        const db = new DatabaseSync(path, { readOnly: true })
        try {
          const row = db.prepare(
            'SELECT text, indexed_text, resolved_time_anchors_json, record_json FROM raw_passages WHERE tenant_id = ? AND passage_id = ?',
          ).get(tenant, p1.passage_id)
          expect(row?.text).toBe(deleted ? '' : p1.text)
          expect(row?.indexed_text).toBe(deleted ? '' : p1.indexed_text)
          if (deleted) expect(row?.record_json).not.toContain('secret_token_omega99')
          expect(row?.resolved_time_anchors_json).toBe(JSON.stringify(deleted ? [] : p1.resolved_time_anchors))
          const original = db.prepare('SELECT text, indexed_text, record_json FROM raw_passages WHERE tenant_id = ? AND passage_id = ?')
            .get(tenant, original1.passage_id)
          expect(original?.text).toBe(deleted ? '' : original1.text)
          expect(original?.indexed_text).toBe(deleted ? '' : original1.indexed_text)
          if (deleted) expect(original?.record_json).not.toContain('secret_token_omega99')
          const publishedIds = deleted ? [p2.passage_id] : [p1.passage_id, p2.passage_id]
          const encodingIds = deleted ? publishedIds : [...publishedIds, original1.passage_id]
          const originalIds = deleted ? [original2.passage_id] : [original1.passage_id, original2.passage_id]
          for (const [table, ids] of [['passages_fts', [...publishedIds, ...originalIds]], ['passage_embeddings', encodingIds]] as const) {
            expect(db.prepare(`SELECT passage_id FROM ${table} WHERE tenant_id = ? ORDER BY passage_id`).all(tenant))
              .toEqual(ids.toSorted().map(passage_id => ({ passage_id })))
          }
          expect(db.prepare("SELECT run_id FROM model_runs WHERE tenant_id = ? AND run_id = 'deleted_passage_run'").all(tenant))
            .toHaveLength(deleted ? 0 : 1)
        } finally {
          db.close()
        }
      }
      inspectPassage(dbPath, false)

      const traj1: TrajectoryRecord = {
        trajectory_id: 'traj_k8s_1',
        tenant_id: tenant,
        namespace: ns,
        observation_id: obs1.observation_id,
        episode_id: null,
        session_id: 'sess_ops',
        sequence: 0,
        environment_id: 'k8s-prod-eu',
        domain: 'infra',
        goal: 'Resolve CrashLoopBackOff on ingress controller',
        state_before: 'Pod OOMKilled with secret_token_omega99',
        action_taken: 'Raised memory limit to 512Mi and verified probes',
        state_after: 'Pod Running 1/1 Ready',
        outcome: 'succeeded',
        pitfall_or_constraint: 'Do not lower readiness timeout below 5s',
        preconditions: ['helm_v3', 'kubectl_admin', ' ΟΣ '],
        source_refs: [
          {
            observation_id: obs1.observation_id,
            start: 0,
            end: (obs1.content ?? '').length,
            source_content_hash: obs1.content_sha256,
          },
        ],
        content_hash: sha256Hex('traj_k8s_1_payload'),
        retention_status: 'active',
        event_time: obs1.event_time,
        recorded_at: obs1.received_at,
      }
      const saved1 = await storage.saveTrajectory(traj1)
      expect(saved1.trajectory_id).toBe('traj_k8s_1')
      // Idempotent duplicate save by content_hash returns existing trajectory.
      const savedDup = await storage.saveTrajectory({ ...traj1, trajectory_id: 'traj_k8s_dup' })
      expect(savedDup.trajectory_id).toBe('traj_k8s_1')

      // Search trajectories with environment/outcome/preconditions filters.
      const trajHits = await storage.searchTrajectories({
        tenant_id: tenant,
        namespaces: [ns],
        query: 'CrashLoopBackOff memory limit',
        environment_id: 'k8s-prod-eu',
        domain: 'infra',
        outcome: 'succeeded',
        preconditions: ['helm_v3'],
        recorded_time_cutoff: FUTURE_CUTOFF,
        limit: 5,
      })
      expect(trajHits).toHaveLength(1)
      expect(trajHits[0]?.trajectory_id).toBe('traj_k8s_1')
      const list = {
        tenant_id: tenant, namespaces: [ns], recorded_time_cutoff: FUTURE_CUTOFF, limit: 1,
      }
      expect((await storage.searchTrajectories({ ...list, query: '' })).map(row => row.trajectory_id)).toEqual([traj1.trajectory_id])
      const exact = { ...list, query: 'irrelevantxyz' }
      expect((await storage.searchTrajectories({ ...exact, preconditions: ['ος'] })).map(row => row.trajectory_id))
        .toEqual([traj1.trajectory_id])
      expect(await storage.searchTrajectories({ ...exact, preconditions: ['οσ'] })).toEqual([])
      expect(await storage.searchTrajectories({ ...exact, namespaces: ['project:elsewhere'], preconditions: ['ος'] })).toEqual([])
      const indexReader = new DatabaseSync(dbPath, { readOnly: true })
      try {
        const postingPlan = indexReader.prepare(`EXPLAIN QUERY PLAN SELECT trajectory_id FROM trajectory_preconditions
          WHERE tenant_id = ? AND namespace = ? AND precondition = ? LIMIT 1`).all(tenant, ns, 'ος')
        expect(JSON.stringify(postingPlan)).toContain('sqlite_autoindex_trajectory_preconditions_1')
      } finally {
        indexReader.close()
      }
      const v11Path = join(makeTempDir(), 'trajectory-v11.sqlite')
      await storage.backupToFile(v11Path)
      const v11 = new DatabaseSync(v11Path)
      try {
        v11.exec(`
          DROP TRIGGER purge_trajectory_preconditions;
          DROP TRIGGER IF EXISTS index_trajectory_preconditions;
          DROP TABLE trajectory_preconditions;
          DROP INDEX trajectories_recent_idx;
          DROP INDEX fact_versions_literal_page_idx;
          DROP INDEX fact_versions_validity_page_idx;
          DROP INDEX fact_versions_predecessor;
          DROP INDEX fact_versions_normalized_subject_idx;
          DROP INDEX memcells_temporal_effective_start_idx;
          DROP TRIGGER IF EXISTS orsus_angular_v1_passage_source_classification;
          DROP TRIGGER IF EXISTS orsus_angular_v1_passage_embeddings_insert;
          DROP TRIGGER IF EXISTS orsus_angular_v1_passage_embeddings_update;
          DROP TRIGGER IF EXISTS orsus_angular_v1_passage_embeddings_delete;
          DROP INDEX IF EXISTS angular_vector_index_v1_source_passage;
          ALTER TABLE angular_vector_index_v1 DROP COLUMN source_atom;
          DELETE FROM schema_migrations WHERE version > 11;
          UPDATE meta SET schema_version = 11 WHERE singleton = 1;
        `)
        const migrated = createEmbeddedMemoryStorage({ dbPath: v11Path })
        try {
          expect((await migrated.searchTrajectories({ ...exact, preconditions: ['ος'] })).map(row => row.trajectory_id))
            .toEqual([traj1.trajectory_id])
          expect(await migrated.searchTrajectories({ ...exact, preconditions: ['οσ'] })).toEqual([])
          const oldInsert = () => v11.prepare(`
            INSERT INTO trajectories (
              tenant_id, trajectory_id, namespace, observation_id, episode_id, session_id, sequence, environment_id,
              domain, goal, outcome, content_hash, retention_status, event_time, recorded_at, record_json
            )
            SELECT tenant_id, 'traj_stale', namespace, observation_id, episode_id, session_id, sequence, environment_id,
              domain, goal, outcome, 'stale-hash', retention_status, event_time, recorded_at,
              json_set(record_json, '$.trajectory_id', 'traj_stale', '$.content_hash', 'stale-hash')
            FROM trajectories WHERE trajectory_id = ? AND tenant_id = ?
          `).run(traj1.trajectory_id, tenant)
          expect(oldInsert).toThrow(/no such function: orsus_trajectory_preconditions_v1/u)
          expect(v11.prepare("SELECT 1 FROM trajectories WHERE trajectory_id = 'traj_stale'").get()).toBeUndefined()
        } finally {
          migrated.close()
        }
      } finally {
        v11.close()
      }

      // Verify L0: and T: liveness BEFORE deletion.
      const l0VersionId = `L0:${p1.passage_id}:v1`
      const tVersionId = `T:${traj1.trajectory_id}:v1`
      const liveSet = await storage.verifyLiveCandidates(tenant, [ns], [l0VersionId, tVersionId], VALID_ANY, FUTURE_CUTOFF)
      expect(liveSet.has(l0VersionId)).toBe(true)
      expect(liveSet.has(tVersionId)).toBe(true)

      // Take a pre-deletion SQLite backup!
      await storage.backupToFile(backupPath)

      // Execute D_closure deletion on obs1 -> must purge p1, p1 FTS, p1 embedding, and traj1!
      const delRes = await storage.executeDeletionClosure({
        tenant_id: tenant,
        namespace: ns,
        request_id: 'req_erase_ops1',
        observation_ids: [obs1.observation_id],
        episode_ids: [],
        fact_ids: [],
        delete_entire_namespace: false,
        now_iso: '2026-08-01T16:00:00.000Z',
      })
      expect(delRes.closure.observation_ids).toContain(obs1.observation_id)
      expect(delRes.closure.passage_ids).toEqual(expect.arrayContaining([p1.passage_id, original1.passage_id]))
      expect(delRes.closure.trajectory_ids).toContain(traj1.trajectory_id)
      inspectPassage(dbPath, true)

      // Post-deletion: BM25, dense, trajectories, getPassagesByIds, and linearization gate MUST exclude p1 & traj1.
      expect(
        await storage.searchPassagesBm25({
          tenant_id: tenant,
          namespaces: [ns],
          query: 'secret_token_omega99',
          valid_time: VALID_ANY,
          recorded_time_cutoff: FUTURE_CUTOFF,
          limit: 5,
        }),
      ).toHaveLength(0)
      const postDeleteDense = await storage.searchPassagesDense({
        tenant_id: tenant,
        namespaces: [ns],
        embedding_space_id: 'space_ops_4d',
        query_vector: [1, 0, 0, 0],
        valid_time: VALID_ANY,
        recorded_time_cutoff: FUTURE_CUTOFF,
        limit: 5,
      })
      expect(postDeleteDense.map(h => h.passage.passage_id)).toEqual([p2.passage_id])
      expect(
        await storage.searchTrajectories({
          tenant_id: tenant,
          namespaces: [ns],
          query: 'secret_token_omega99',
          recorded_time_cutoff: FUTURE_CUTOFF,
          limit: 5,
        }),
      ).toHaveLength(0)
      expect(await storage.searchTrajectories({ ...exact, preconditions: ['ος'] })).toEqual([])
      expect(await storage.getPassagesByIds(tenant, [ns], [p1.passage_id, p2.passage_id])).toHaveLength(1)

      const lin = await storage.finalizeReadLinearization({
        tenant_id: tenant,
        namespaces: [ns],
        query_id: 'q_l0_lin',
        context_pack_id: 'cp_l0_lin',
        reader: { principal_id: 'fixture-reader', actor_type: 'user', namespace: ns },
        retrieved_ids: [l0VersionId, tVersionId, `L0:${p2.passage_id}:v1`],
        presented_ids: [l0VersionId, tVersionId, `L0:${p2.passage_id}:v1`],
        now_iso: '2026-08-01T16:05:00.000Z',
      })
      expect(lin.presented_ids).toEqual([`L0:${p2.passage_id}:v1`])
      expect(lin.removed_at_gate_ids).toEqual([l0VersionId, tVersionId])

      // Export durable tombstones (includes observation + passage + trajectory tombstones) and restore pre-deletion backup!
      const tombstones = await storage.exportTombstones()
      expect(tombstones.some(t => t.target_type === 'passage' && t.target_id === p1.passage_id)).toBe(true)
      expect(tombstones.some(t => t.target_type === 'trajectory' && t.target_id === traj1.trajectory_id)).toBe(true)

      const restoreReport = await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
        backupPath,
        targetPath: restoredPath,
        tombstones,
        nowIso: '2026-08-01T16:10:00.000Z',
      })
      expect(restoreReport.passagesPurged).toBe(2)
      expect(restoreReport.trajectoriesPurged).toBeGreaterThanOrEqual(1)
      inspectPassage(restoredPath, true)

      const passageOnlyPath = join(dir, 'restored-passage-only.sqlite')
      await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
        backupPath,
        targetPath: passageOnlyPath,
        tombstones: tombstones.filter(t => t.target_type === 'passage'),
      })
      inspectPassage(passageOnlyPath, true)

      const restored = createEmbeddedMemoryStorage({ dbPath: restoredPath })
      try {
        // Deleted passage & trajectory MUST NOT resurrect after restore!
        expect(
          await restored.searchPassagesBm25({
            tenant_id: tenant,
            namespaces: [ns],
            query: 'secret_token_omega99',
            valid_time: VALID_ANY,
            recorded_time_cutoff: FUTURE_CUTOFF,
            limit: 5,
          }),
        ).toHaveLength(0)
        const restoredDense = await restored.searchPassagesDense({
          tenant_id: tenant,
          namespaces: [ns],
          embedding_space_id: 'space_ops_4d',
          query_vector: [1, 0, 0, 0],
          valid_time: VALID_ANY,
          recorded_time_cutoff: FUTURE_CUTOFF,
          limit: 5,
        })
        expect(restoredDense.map(h => h.passage.passage_id)).toEqual([p2.passage_id])
        expect(
          await restored.searchTrajectories({
            tenant_id: tenant,
            namespaces: [ns],
            query: 'CrashLoopBackOff',
            recorded_time_cutoff: FUTURE_CUTOFF,
            limit: 5,
          }),
        ).toHaveLength(0)

        // Surviving passage p2 MUST still be retrievable!
        const survivingHits = await restored.searchPassagesBm25({
          tenant_id: tenant,
          namespaces: [ns],
          query: 'stable_anchor_delta42',
          valid_time: VALID_ANY,
          recorded_time_cutoff: FUTURE_CUTOFF,
          limit: 5,
        })
        expect(survivingHits.map(h => h.passage.passage_id)).toEqual([p2.passage_id])
      } finally {
        restored.close()
      }
    } finally {
      storage.close()
    }
  })
})
