/**
 * Real-file `node:sqlite` tests for Orsus Memory v3 MemCells, consolidated Mental Models,
 * Graphiti active-only vs historical As-Of filtering, forward-only schema v2 -> v3 migration,
 * `MC:`/`MM:` linearization gate, `D_closure`, and backup/restore non-resurrection.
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
  sha256Hex,
  type GraphRelationEdge,
  type MemCellRecord,
  type MentalModelRecord,
  type ObservationRecord,
  type QualifiedNamespace,
  type ValidTimeFilter,
  type WorkingState,
} from '../src/index.ts'
import { setHistoricalFixtureSchema } from './historical-schema.ts'

const tempDirs: string[] = []
const VALID_ANY: ValidTimeFilter = { relation: 'any' }
const FUTURE_CUTOFF = '2026-12-31T23:59:59.000Z'

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orsus-mem-v3-'))
  tempDirs.push(dir)
  return dir
}

function makeObs(overrides: Partial<ObservationRecord> = {}): ObservationRecord {
  const content = overrides.content ?? 'Default turn content.'
  const sourceId = overrides.source_id ?? 'src_chat'
  const sourceEventId = overrides.source_event_id ?? 'evt_1'
  const tenantId = overrides.tenant_id ?? 'tenant_v3'
  const namespace: QualifiedNamespace = overrides.namespace ?? 'project:v3'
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

function makeWs(obs: ObservationRecord, version = 1): WorkingState {
  return {
    tenant_id: obs.tenant_id,
    namespace: obs.namespace,
    session_id: obs.session_id,
    active_goal: 'Verify v3 MemCells and Mental Models',
    constraints: [],
    pending_actions: [],
    unresolved_questions: [],
    recent_observations: [obs],
    updated_at: obs.received_at,
    version,
  }
}

function makeBasis(dims: number, idx: number): number[] {
  const vec = new Array<number>(dims).fill(0)
  vec[idx] = 1
  return vec
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Embedded node:sqlite v3 MemCells, Mental Models & Graphiti Edge Invalidation', () => {
  it('applies forward-only v2 -> v3 migration cleanly without losing v2 rows', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'v2-upgrade.sqlite')

    const seed = createEmbeddedMemoryStorage({ dbPath })
    const obs = makeObs({ source_event_id: 'v2_obs_1', content: 'Preserved v2 observation.' })
    await seed.commitObservation({ observation: obs, working_state: makeWs(obs), enqueue_segmentation_job: false })
    seed.close()

    // Roll DB back to v2 shape to test real v2 -> v3 forward migration.
    const raw = new DatabaseSync(dbPath)
    setHistoricalFixtureSchema(raw, 2)
    raw.close()

    const upgraded = createEmbeddedMemoryStorage({ dbPath })
    try {
      const inspectDb = new DatabaseSync(dbPath, { readOnly: true })
      const metaRow = inspectDb.prepare('SELECT schema_version FROM meta WHERE singleton = 1').get()
      inspectDb.close()
      expect(metaRow).toEqual({ schema_version: EMBEDDED_SCHEMA_VERSION })

      const preserved = await upgraded.getObservationsByIds(obs.tenant_id, [obs.observation_id])
      expect(preserved[0]?.content).toBe('Preserved v2 observation.')

      const mc: MemCellRecord = {
        memcell_id: 'mc_migrated_1',
        tenant_id: obs.tenant_id,
        namespace: obs.namespace,
        session_id: obs.session_id,
        seq_start: 0,
        seq_end: 0,
        observation_ids: [obs.observation_id],
        source_event_ids: [obs.source_event_id],
        time_start: obs.event_time,
        time_end: obs.event_time,
        text: '[2026-08-01 10:00] User: Preserved v2 observation.',
        content_hash: sha256Hex('mc_migrated_1'),
        retention_status: 'active',
        embedding_space_id: 'space_v3_8d',
        created_at: obs.received_at,
      }
      const res = await upgraded.commitMemCell(mc)
      expect(res.dedup_hit).toBe(false)
      expect(res.memcell.memcell_id).toBe('mc_migrated_1')
    } finally {
      upgraded.close()
    }
  })

  it('commits multilingual (zh/en/ja/code) MemCells & Mental Models with idempotency, BM25, space-isolated dense search, and dirty tracking', async () => {
    const dir = makeTempDir()
    const storage = createEmbeddedMemoryStorage({ dbPath: join(dir, 'v3-ml.sqlite') })
    try {
      const tenant = 'tenant_v3_ml'
      const ns: QualifiedNamespace = 'project:polyglot'

      const samples = [
        { id: 'zh', text: '[2026-08-01 10:00] User: 我们把主数据库迁移到了新加坡量子集群。', query: '新加坡量子集群' },
        { id: 'en', text: '[2026-08-01 10:01] User: Billing retries use exponential jitter backoff.', query: 'exponential jitter backoff' },
        { id: 'ja', text: '[2026-08-01 10:02] User: 京都データセンターの監視アラートを刷新した。', query: '監視アラート' },
        { id: 'code', text: '[2026-08-01 10:03] User: Call invalidateGraphEdges on ERR_EDGE_SUPERSEDED_V3.', query: 'ERR_EDGE_SUPERSEDED_V3' },
      ]

      const cells: MemCellRecord[] = []
      for (const [idx, s] of samples.entries()) {
        const obs = makeObs({
          tenant_id: tenant,
          namespace: ns,
          session_id: 'sess_ml',
          sequence: idx,
          source_event_id: `ev_${s.id}`,
          content: s.text,
          received_at: `2026-08-01T10:0${String(idx)}:00.000Z`,
          event_time: `2026-08-01T10:0${String(idx)}:00.000Z`,
        })
        await storage.commitObservation({ observation: obs, working_state: makeWs(obs, idx + 1), enqueue_segmentation_job: false })
        const mc: MemCellRecord = {
          memcell_id: `mc_${s.id}`,
          tenant_id: tenant,
          namespace: ns,
          session_id: 'sess_ml',
          seq_start: idx,
          seq_end: idx,
          observation_ids: [obs.observation_id],
          source_event_ids: [obs.source_event_id],
          time_start: obs.event_time,
          time_end: obs.event_time,
          text: s.text,
          content_hash: sha256Hex(s.text),
          retention_status: 'active',
          embedding_space_id: 'space_alpha_8d',
          created_at: obs.received_at,
        }
        const committed = await storage.commitMemCell(mc)
        expect(committed.dedup_hit).toBe(false)
        cells.push(committed.memcell)
      }

      // Idempotent duplicate MemCell by content_hash returns existing memcell.
      const mc0 = cells[0]
      const mc1 = cells[1]
      if (!mc0 || !mc1) throw new Error('Expected cells')
      const dup = await storage.commitMemCell({ ...mc0, memcell_id: 'mc_dup_ignored' })
      expect(dup.dedup_hit).toBe(true)
      expect(dup.memcell.memcell_id).toBe(mc0.memcell_id)

      // Multilingual BM25 hits every language AND historical dialogues remain visible under `relation: 'at'` AFTER `time_end`.
      for (const [idx, s] of samples.entries()) {
        const hits = await storage.searchMemCellsBm25({
          tenant_id: tenant,
          namespaces: [ns],
          query: s.query,
          valid_time: { relation: 'at', at_utc: '2026-08-05T00:00:00.000Z' },
          recorded_time_cutoff: FUTURE_CUTOFF,
          limit: 5,
        })
        expect(hits[0]?.memcell_id).toBe(cells[idx]?.memcell_id)
        expect(hits[0]?.memory_version_id).toBe(`MC:${cells[idx]?.memcell_id ?? ''}:v1`)
      }

      // Space-isolated dense embeddings across two SAME-dimension (8d) spaces (also visible under `relation: 'at'` after `time_end`).
      await storage.upsertMemCellEmbeddings({
        tenant_id: tenant,
        namespace: ns,
        embedding_space_id: 'space_alpha_8d',
        model_fingerprint: 'alpha-fp',
        embeddings: [{ memcell_id: mc0.memcell_id, vector: makeBasis(8, 3) }],
      })
      await storage.upsertMemCellEmbeddings({
        tenant_id: tenant,
        namespace: ns,
        embedding_space_id: 'space_beta_8d',
        model_fingerprint: 'beta-fp',
        embeddings: [{ memcell_id: mc1.memcell_id, vector: makeBasis(8, 3) }],
      })
      const alphaMc = await storage.searchMemCellsDense({
        tenant_id: tenant,
        namespaces: [ns],
        embedding_space_id: 'space_alpha_8d',
        query_vector: makeBasis(8, 3),
        valid_time: { relation: 'at', at_utc: '2026-08-05T00:00:00.000Z' },
        recorded_time_cutoff: FUTURE_CUTOFF,
        limit: 5,
      })
      expect(alphaMc.map(h => h.memcell_id)).toEqual([mc0.memcell_id])

      // MentalModel upsert + monotonic version increment + BM25 + dense + dirty marking.
      const mmV1: MentalModelRecord = {
        model_id: 'mm_profile_1',
        tenant_id: tenant,
        namespace: ns,
        model_key: 'scope_profile',
        model_kind: 'profile',
        title: 'Workspace Profile',
        content: 'Primary database lives in Singapore quantum cluster; retries use exponential jitter.',
        source_fact_ids: ['fact_db_1'],
        source_memcell_ids: [mc0.memcell_id],
        source_observation_ids: mc0.observation_ids,
        version: 1,
        dirty: false,
        content_hash: sha256Hex('mm_v1'),
        embedding_space_id: 'space_alpha_8d',
        embedding_vector: makeBasis(8, 5),
        updated_at: '2026-08-01T11:00:00.000Z',
      }
      const savedV1 = await storage.upsertMentalModel(mmV1)
      expect(savedV1.version).toBe(1)

      const savedV2 = await storage.upsertMentalModel({
        ...mmV1,
        model_id: 'mm_ignored_on_same_key',
        content: 'Updated profile: Singapore quantum cluster active with Kyoto alerts.',
        content_hash: sha256Hex('mm_v2'),
        updated_at: '2026-08-01T12:00:00.000Z',
      })
      expect(savedV2.model_id).toBe('mm_profile_1')
      expect(savedV2.version).toBe(2)

      const mmBm25 = await storage.searchMentalModelsBm25({
        tenant_id: tenant,
        namespaces: [ns],
        query: 'Singapore quantum cluster',
        recorded_time_cutoff: FUTURE_CUTOFF,
        limit: 5,
      })
      expect(mmBm25.map(h => h.memory_version_id)).toEqual(['MM:mm_profile_1:v1'])

      const mmDense = await storage.searchMentalModelsDense({
        tenant_id: tenant,
        namespaces: [ns],
        embedding_space_id: 'space_alpha_8d',
        query_vector: makeBasis(8, 5),
        recorded_time_cutoff: FUTURE_CUTOFF,
        limit: 5,
      })
      expect(mmDense.map(h => h.model_id)).toEqual(['mm_profile_1'])

      // Mark dirty on source fact mutation.
      const dirtyCount = await storage.markMentalModelsDirtyForSources({
        tenant_id: tenant,
        namespace: ns,
        fact_ids: ['fact_db_1'],
      })
      expect(dirtyCount).toBe(1)
      const dirtyModels = await storage.listMentalModels({
        tenant_id: tenant,
        namespaces: [ns],
        dirty_only: true,
      })
      expect(dirtyModels.map(m => m.model_id)).toEqual(['mm_profile_1'])

      // model_key_prefix matches literally: `%` and `_` carry no wildcard meaning.
      for (const key of ['obs%log_:a', 'obsXlogY:b']) {
        await storage.upsertMentalModel({ ...mmV1, model_id: `mm_${key}`, model_key: key, model_kind: 'timeline' })
      }
      const prefixed = await storage.listMentalModels({ tenant_id: tenant, namespaces: [ns], model_key_prefix: 'obs%log_:' })
      expect(prefixed.map(m => m.model_key)).toEqual(['obs%log_:a'])
    } finally {
      storage.close()
    }
  })

  it('enforces activeOnly vs historical As-Of on facts/edges and Graphiti invalidateGraphEdges', async () => {
    const dir = makeTempDir()
    const storage = createEmbeddedMemoryStorage({ dbPath: join(dir, 'v3-active-only.sqlite') })
    try {
      const tenant = 'tenant_active'
      const ns: QualifiedNamespace = 'project:graphiti'

      const obs1 = makeObs({
        tenant_id: tenant,
        namespace: ns,
        sequence: 0,
        source_event_id: 'e1',
        content: 'Alice lives in Boston.',
        event_time: '2026-01-10T00:00:00.000Z',
        received_at: '2026-01-10T00:00:00.000Z',
      })
      const obs2 = makeObs({
        tenant_id: tenant,
        namespace: ns,
        sequence: 1,
        source_event_id: 'e2',
        content: 'Alice moved to Seattle.',
        event_time: '2026-06-10T00:00:00.000Z',
        received_at: '2026-06-10T00:00:00.000Z',
      })
      await storage.commitObservation({ observation: obs1, working_state: makeWs(obs1, 1), enqueue_segmentation_job: false })
      await storage.commitObservation({ observation: obs2, working_state: makeWs(obs2, 2), enqueue_segmentation_job: false })

      const scope1 = await storage.getScopeState(tenant, ns)
      const committed1 = await storage.commitConsolidation({
        tenant_id: tenant,
        namespace: ns,
        episode_id: null,
        pipeline_version: 'v3',
        expected_scope_epoch: scope1.deletion_epoch,
        source_observation_ids: [obs1.observation_id],
        actions: [
          {
            action: {
              kind: 'new',
              target_fact_id: null,
              proposition: {
                subject_id: 'Alice',
                predicate: 'lives_in',
                value: 'Boston',
                statement: 'Alice lives in Boston.',
                polarity: 'positive',
                modality: 'certain',
                qualifiers: {},
                category: 'location',
                cardinality: 'single',
                epistemic_kind: 'reported_fact',
              },
              relation_to_prior: 'independent',
              valid_from: '2026-01-10T00:00:00.000Z',
              valid_to: null,
              time_precision: 'day',
              time_basis: 'event_timestamp',
              source_refs: [{ observation_id: obs1.observation_id, start: 0, end: 22, source_content_hash: obs1.content_sha256 }],
              reason_code: 'new_evidence',
              brief_justification: 'Initial residence',
              uncertainty: 'low',
            },
            slot_key: 'alice:lives_in',
            proposition_key: 'alice:lives_in:boston',
            independent_families: ['fam_e1'],
            model_run_id: null,
          },
        ],
        now_iso: '2026-01-10T00:00:00.000Z',
      })
      const factOld = committed1[0]
      if (!factOld) throw new Error('Expected initial fact')

      // Supersede with Seattle on 2026-06-10.
      await storage.commitConsolidation({
        tenant_id: tenant,
        namespace: ns,
        episode_id: null,
        pipeline_version: 'v3',
        expected_scope_epoch: scope1.deletion_epoch,
        source_observation_ids: [obs2.observation_id],
        actions: [
          {
            action: {
              kind: 'update',
              target_fact_id: factOld.fact_id,
              expected_target_revision: factOld.revision,
              proposition: {
                subject_id: 'Alice',
                predicate: 'lives_in',
                value: 'Seattle',
                statement: 'Alice lives in Seattle.',
                polarity: 'positive',
                modality: 'certain',
                qualifiers: {},
                category: 'location',
                cardinality: 'single',
                epistemic_kind: 'reported_fact',
              },
              relation_to_prior: 'temporally_supersedes',
              valid_from: '2026-06-10T00:00:00.000Z',
              valid_to: null,
              time_precision: 'day',
              time_basis: 'event_timestamp',
              source_refs: [{ observation_id: obs2.observation_id, start: 0, end: 23, source_content_hash: obs2.content_sha256 }],
              reason_code: 'state_change',
              change_type: 'supersedes',
              brief_justification: 'Relocated to Seattle',
              uncertainty: 'low',
            },
            slot_key: 'alice:lives_in',
            proposition_key: 'alice:lives_in:seattle',
            independent_families: ['fam_e2'],
            model_run_id: null,
          },
        ],
        now_iso: '2026-06-10T00:00:00.000Z',
      })

      // activeOnly: true MUST return ONLY Seattle (never Boston!).
      const activeFacts = await storage.listFacts({
        tenant_id: tenant,
        namespaces: [ns],
        activeOnly: true,
        recorded_time_cutoff: FUTURE_CUTOFF,
      })
      expect(activeFacts.map(f => f.value)).toEqual(['Seattle'])

      const activeBm25 = await storage.searchBm25({
        tenant_id: tenant,
        namespaces: [ns],
        query: 'Boston',
        valid_time: VALID_ANY,
        recorded_time_cutoff: FUTURE_CUTOFF,
        limit: 5,
        activeOnly: true,
      })
      expect(activeBm25).toHaveLength(0)

      // Historical As-Of query (2026-03-01) STILL retrieves Boston!
      const histFacts = await storage.listFacts({
        tenant_id: tenant,
        namespaces: [ns],
        valid_time: { relation: 'at', at_utc: '2026-03-01T00:00:00.000Z' },
        recorded_time_cutoff: FUTURE_CUTOFF,
      })
      expect(histFacts.map(f => f.value)).toEqual(['Boston'])

      // Graphiti Edge Invalidation: close old edge, insert new edge, verify activeOnly returns only new edge.
      const edgeOld: GraphRelationEdge = {
        edge_id: 'edge_boston',
        tenant_id: tenant,
        namespace: ns,
        source_id: 'entity:alice',
        target_id: 'entity:boston',
        relation: 'related_to',
        valid_from: '2026-01-10T00:00:00.000Z',
        valid_to: null,
        recorded_from: '2026-01-10T00:00:00.000Z',
        recorded_to: null,
        epistemic_status: 'supported',
        retention_status: 'active',
        source_refs: [],
        weight: 1,
      }
      await storage.saveGraphEdge(edgeOld)
      const invalidated = await storage.invalidateGraphEdges({
        tenant_id: tenant,
        namespace: ns,
        source_id: 'entity:alice',
        relation: 'related_to',
        valid_to: '2026-06-10T00:00:00.000Z',
        now_iso: '2026-06-10T00:00:00.000Z',
      })
      expect(invalidated).toBe(1)

      await storage.saveGraphEdge({
        ...edgeOld,
        edge_id: 'edge_seattle',
        target_id: 'entity:seattle',
        relation: 'updates',
        valid_from: '2026-06-10T00:00:00.000Z',
        recorded_from: '2026-06-10T00:00:00.000Z',
      })
      await storage.saveGraphEdge(edgeOld)
      expect(await storage.invalidateGraphEdges({
        tenant_id: tenant,
        namespace: ns,
        source_id: 'entity:alice',
        replacement_edge_id: 'edge_seattle',
        valid_to: '2026-06-10T00:00:00.000Z',
        now_iso: '2026-06-10T00:00:00.000Z',
      })).toBe(0)
      const activeEdges = await storage.listAuthorizedGraphEdges({
        tenant_id: tenant,
        namespaces: [ns],
        valid_time: VALID_ANY,
        recorded_time_cutoff: FUTURE_CUTOFF,
        activeOnly: true,
      })
      expect(activeEdges.map(e => e.edge_id)).toEqual(['edge_seattle'])

      // Same-timestamp invalidation clamps valid_to = valid_from + 1ms for strict PG17/Embedded parity.
      const sameTsInv = await storage.invalidateGraphEdges({
        tenant_id: tenant,
        namespace: ns,
        source_id: 'entity:alice',
        relation: 'updates',
        valid_to: '2026-06-10T00:00:00.000Z',
        now_iso: '2026-06-10T00:00:00.000Z',
      })
      expect(sameTsInv).toBe(1)
      expect(
        await storage.listAuthorizedGraphEdges({
          tenant_id: tenant,
          namespaces: [ns],
          valid_time: VALID_ANY,
          recorded_time_cutoff: FUTURE_CUTOFF,
          activeOnly: true,
        }),
      ).toHaveLength(0)
    } finally {
      storage.close()
    }
  })

  it('enforces MC:/MM: linearization, purges MemCells & Mental Models via D_closure, and blocks backup-restore resurrection', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'v3-del.sqlite')
    const backupPath = join(dir, 'v3-pre-delete.sqlite')
    const restoredPath = join(dir, 'v3-restored.sqlite')

    const storage = createEmbeddedMemoryStorage({ dbPath })
    try {
      const tenant = 'tenant_v3_del'
      const ns: QualifiedNamespace = 'project:erase'

      const obsSecret = makeObs({
        tenant_id: tenant,
        namespace: ns,
        sequence: 0,
        source_event_id: 'del_secret',
        content: 'Confidential codename zxqorchidbeta must be erasable.',
      })
      const obsKeep = makeObs({
        tenant_id: tenant,
        namespace: ns,
        sequence: 1,
        source_event_id: 'del_keep',
        content: 'Surviving project note mvkalpineomega remains valid.',
      })
      await storage.commitObservation({ observation: obsSecret, working_state: makeWs(obsSecret, 1), enqueue_segmentation_job: false })
      await storage.commitObservation({ observation: obsKeep, working_state: makeWs(obsKeep, 2), enqueue_segmentation_job: false })

      const mcSecret: MemCellRecord = {
        memcell_id: 'mc_secret',
        tenant_id: tenant,
        namespace: ns,
        session_id: obsSecret.session_id,
        seq_start: 0,
        seq_end: 0,
        observation_ids: [obsSecret.observation_id],
        source_event_ids: [obsSecret.source_event_id],
        time_start: obsSecret.event_time,
        time_end: obsSecret.event_time,
        text: '[2026-08-01 10:00] User: Confidential codename zxqorchidbeta.',
        content_hash: sha256Hex('mc_secret'),
        retention_status: 'active',
        embedding_space_id: 'space_del_4d',
        embedding_vector: [1, 0, 0, 0],
        created_at: obsSecret.received_at,
      }
      const mcKeep: MemCellRecord = {
        memcell_id: 'mc_keep',
        tenant_id: tenant,
        namespace: ns,
        session_id: obsKeep.session_id,
        seq_start: 1,
        seq_end: 1,
        observation_ids: [obsKeep.observation_id],
        source_event_ids: [obsKeep.source_event_id],
        time_start: obsKeep.event_time,
        time_end: obsKeep.event_time,
        text: '[2026-08-01 10:01] User: Surviving project note mvkalpineomega.',
        content_hash: sha256Hex('mc_keep'),
        retention_status: 'active',
        embedding_space_id: 'space_del_4d',
        embedding_vector: [0, 1, 0, 0],
        created_at: obsKeep.received_at,
      }
      await storage.commitMemCell(mcSecret)
      await storage.commitMemCell(mcKeep)

      const mmSecret: MentalModelRecord = {
        model_id: 'mm_secret',
        tenant_id: tenant,
        namespace: ns,
        model_key: 'entity:zxqorchidbeta',
        model_kind: 'entity',
        title: 'Entity zxqorchidbeta',
        content: 'Derived summary mentioning zxqorchidbeta.',
        source_fact_ids: [],
        source_memcell_ids: [mcSecret.memcell_id],
        source_observation_ids: [obsSecret.observation_id],
        version: 1,
        dirty: false,
        content_hash: sha256Hex('mm_secret'),
        embedding_space_id: 'space_del_4d',
        embedding_vector: [1, 0, 0, 0],
        updated_at: '2026-08-01T10:05:00.000Z',
      }
      const sourceEpoch = (await storage.getScopeState(tenant, ns)).deletion_epoch
      await storage.upsertMentalModel(mmSecret, sourceEpoch)

      const edge = {
        edge_id: 'named-association-secret',
        tenant_id: tenant,
        namespace: ns,
        source_id: 'shared-entity',
        target_id: 'secret-entity',
        relation: 'related_to',
        valid_from: obsSecret.event_time,
        valid_to: null,
        recorded_from: obsSecret.received_at,
        recorded_to: null,
        epistemic_status: 'supported',
        retention_status: 'active',
        source_refs: [{
          observation_id: obsSecret.observation_id,
          start: 0,
          end: 12,
          source_content_hash: obsSecret.content_sha256,
        }],
        weight: 1,
      } satisfies GraphRelationEdge
      const otherEdge = {
        ...edge,
        edge_id: 'named-association-keep',
        target_id: 'public-entity',
        source_refs: [{
          observation_id: obsKeep.observation_id,
          start: 0,
          end: 10,
          source_content_hash: obsKeep.content_sha256,
        }],
      }
      const graphQuery = {
        tenant_id: tenant,
        namespaces: [ns],
        valid_time: VALID_ANY,
        recorded_time_cutoff: FUTURE_CUTOFF,
        activeOnly: true,
      }
      await storage.saveGraphEdge(edge)
      await storage.saveGraphEdge(otherEdge)
      expect(await storage.listAuthorizedGraphEdges(graphQuery)).toEqual(expect.arrayContaining([edge, otherEdge]))

      const mcVid = 'MC:mc_secret:v1'
      const mmVid = 'MM:mm_secret:v1'
      const keepVid = 'MC:mc_keep:v1'
      const preLive = await storage.verifyLiveCandidates(tenant, [ns], [mcVid, mmVid, keepVid], VALID_ANY, FUTURE_CUTOFF)
      expect(preLive.has(mcVid)).toBe(true)
      expect(preLive.has(mmVid)).toBe(true)

      // Pre-deletion backup.
      await storage.backupToFile(backupPath)

      // Delete obsSecret -> MUST purge mcSecret AND mmSecret + FTS + embeddings + write v3_tombstones!
      const del = await storage.executeDeletionClosure({
        tenant_id: tenant,
        namespace: ns,
        request_id: 'req_v3_erase',
        observation_ids: [obsSecret.observation_id],
        episode_ids: [],
        fact_ids: [],
        delete_entire_namespace: false,
        now_iso: '2026-08-01T11:00:00.000Z',
      })
      expect(del.closure.memcell_ids).toContain('mc_secret')
      expect((await storage.listRecentMemCells(tenant, [ns], 1, FUTURE_CUTOFF)).map(cell => cell.memcell_id)).toEqual(['mc_keep'])
      expect(del.closure.mental_model_ids).toContain('mm_secret')
      await expect(storage.upsertMentalModel(mmSecret, sourceEpoch)).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
      const currentEpoch = (await storage.getScopeState(tenant, ns)).deletion_epoch
      await expect(storage.upsertMentalModel({
        ...mmSecret, model_id: 'mm_new_identity_with_revoked_source',
      }, currentEpoch)).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
      expect(del.closure.relation_edge_ids).toEqual([edge.edge_id])
      expect(await storage.listAuthorizedGraphEdges(graphQuery)).toEqual([otherEdge])
      await expect(storage.saveGraphEdge(edge)).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })

      expect(
        await storage.searchMemCellsBm25({
          tenant_id: tenant,
          namespaces: [ns],
          query: 'zxqorchidbeta',
          valid_time: VALID_ANY,
          recorded_time_cutoff: FUTURE_CUTOFF,
          limit: 5,
        }),
      ).toHaveLength(0)
      expect(
        await storage.searchMentalModelsBm25({
          tenant_id: tenant,
          namespaces: [ns],
          query: 'zxqorchidbeta',
          recorded_time_cutoff: FUTURE_CUTOFF,
          limit: 5,
        }),
      ).toHaveLength(0)
      expect(
        await storage.listMentalModels({
          tenant_id: tenant,
          namespaces: [ns],
        }),
      ).toHaveLength(0)

      const rebuilt = await storage.upsertMentalModel({
        ...mmSecret,
        model_id: 'mm_rebuilt',
        title: 'Surviving notes',
        content: 'Summarizes the surviving notes.',
        source_memcell_ids: [mcKeep.memcell_id],
        source_observation_ids: [obsKeep.observation_id],
        content_hash: sha256Hex('mm_rebuilt'),
      }, currentEpoch)
      expect(rebuilt.model_id).toBe('mm_rebuilt')
      expect(await storage.listMentalModels({ tenant_id: tenant, namespaces: [ns] })).toEqual([rebuilt])

      const lin = await storage.finalizeReadLinearization({
        tenant_id: tenant,
        namespaces: [ns],
        query_id: 'q_v3_lin',
        context_pack_id: 'cp_v3_lin',
        reader: { principal_id: 'fixture-reader', actor_type: 'user', namespace: ns },
        retrieved_ids: [mcVid, mmVid, keepVid],
        presented_ids: [mcVid, mmVid, keepVid],
        now_iso: '2026-08-01T11:05:00.000Z',
      })
      expect(lin.presented_ids).toEqual([keepVid])
      expect(lin.removed_at_gate_ids).toEqual([mcVid, mmVid])

      // Export tombstones & restore pre-deletion backup -> deleted MemCell & MentalModel MUST NOT resurrect!
      const tombstones = await storage.exportTombstones()
      expect(tombstones.some(t => t.target_type === 'memcell' && t.target_id === 'mc_secret')).toBe(true)
      expect(tombstones.some(t => t.target_type === 'mental_model' && t.target_id === 'mm_secret')).toBe(true)

      const report = await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
        backupPath,
        targetPath: restoredPath,
        tombstones,
        nowIso: '2026-08-01T11:10:00.000Z',
      })
      expect(report.memcellsPurged).toBeGreaterThanOrEqual(1)
      expect(report.mentalModelsPurged).toBeGreaterThanOrEqual(1)

      const restored = createEmbeddedMemoryStorage({ dbPath: restoredPath })
      try {
        expect(await restored.listAuthorizedGraphEdges(graphQuery)).toEqual([otherEdge])
        const storedEdges = restored.runInTransaction(db =>
          db.prepare('SELECT edge_id FROM relation_edges WHERE tenant_id = ?').all(tenant))
        expect(storedEdges).toEqual([{ edge_id: otherEdge.edge_id }])
        expect(
          await restored.searchMemCellsBm25({
            tenant_id: tenant,
            namespaces: [ns],
            query: 'zxqorchidbeta',
            valid_time: VALID_ANY,
            recorded_time_cutoff: FUTURE_CUTOFF,
            limit: 5,
          }),
        ).toHaveLength(0)
        expect(
          await restored.searchMentalModelsBm25({
            tenant_id: tenant,
            namespaces: [ns],
            query: 'zxqorchidbeta',
            recorded_time_cutoff: FUTURE_CUTOFF,
            limit: 5,
          }),
        ).toHaveLength(0)
        expect(
          await restored.searchMentalModelsDense({
            tenant_id: tenant,
            namespaces: [ns],
            embedding_space_id: 'space_del_4d',
            query_vector: [1, 0, 0, 0],
            recorded_time_cutoff: FUTURE_CUTOFF,
            limit: 5,
          }),
        ).toHaveLength(0)

        // Surviving MemCell MUST remain retrievable!
        const keepHits = await restored.searchMemCellsBm25({
          tenant_id: tenant,
          namespaces: [ns],
          query: 'mvkalpineomega',
          valid_time: VALID_ANY,
          recorded_time_cutoff: FUTURE_CUTOFF,
          limit: 5,
        })
        expect(keepHits.map(h => h.memcell_id)).toEqual(['mc_keep'])
      } finally {
        restored.close()
      }
    } finally {
      storage.close()
    }
  })

  it('fetches fact #1 of >100 facts cleanly by ID via getFactsByIds with tenant/namespace isolation, activeOnly, and tombstone filtering', async () => {
    const dir = makeTempDir()
    const storage = createEmbeddedMemoryStorage({ dbPath: join(dir, 'v3-facts-by-ids.sqlite') })
    try {
      const tenant = 'tenant_by_ids'
      const otherTenant = 'tenant_other_by_ids'
      const ns: QualifiedNamespace = 'project:by_ids'
      const otherNs: QualifiedNamespace = 'project:unauthorized'

      const obs = makeObs({
        tenant_id: tenant,
        namespace: ns,
        sequence: 0,
        source_event_id: 'by_ids_e0',
        content: 'Seed observation for 120 facts.',
        event_time: '2026-01-01T00:00:00.000Z',
        received_at: '2026-01-01T00:00:00.000Z',
      })
      await storage.commitObservation({ observation: obs, working_state: makeWs(obs, 1), enqueue_segmentation_job: false })

      const scope = await storage.getScopeState(tenant, ns)
      const actions = Array.from({ length: 120 }, (_, i) => ({
        action: {
          kind: 'new' as const,
          target_fact_id: null,
          proposition: {
            subject_id: `entity_${String(i + 1).padStart(3, '0')}`,
            predicate: 'attribute',
            value: `val_${String(i + 1).padStart(3, '0')}`,
            statement: `Entity ${String(i + 1)} has value ${String(i + 1)}.`,
            polarity: 'positive' as const,
            modality: 'certain' as const,
            qualifiers: {},
            category: 'fact',
            cardinality: 'single' as const,
            epistemic_kind: 'reported_fact' as const,
          },
          relation_to_prior: 'independent' as const,
          valid_from: '2026-01-01T00:00:00.000Z',
          valid_to: null,
          time_precision: 'day' as const,
          time_basis: 'event_timestamp' as const,
          source_refs: [{ observation_id: obs.observation_id, start: 0, end: 10, source_content_hash: obs.content_sha256 }],
          reason_code: 'new_evidence' as const,
          brief_justification: 'Bulk fact seed',
          uncertainty: 'low' as const,
        },
        slot_key: `slot_${String(i + 1).padStart(3, '0')}`,
        proposition_key: `prop_${String(i + 1).padStart(3, '0')}`,
        independent_families: [`fam_${String(i + 1)}`],
        model_run_id: null,
      }))

      const committed = await storage.commitConsolidation({
        tenant_id: tenant,
        namespace: ns,
        episode_id: null,
        pipeline_version: 'v3',
        expected_scope_epoch: scope.deletion_epoch,
        source_observation_ids: [obs.observation_id],
        actions,
        now_iso: '2026-01-01T00:00:00.000Z',
      })
      expect(committed).toHaveLength(120)
      const firstFact = committed[0]
      const secondFact = committed[1]
      const midFact = committed[59]
      const lastFact = committed[119]
      if (!firstFact || !secondFact || !midFact || !lastFact) throw new Error('Expected 120 committed facts')

      // Fact #1 MUST be fetched cleanly despite 119 newer facts (zero 60-fact recency cap), preserving requested order.
      const fetched = await storage.getFactsByIds(
        tenant,
        [ns],
        [firstFact.fact_id, midFact.fact_id, lastFact.fact_id],
        { activeOnly: true },
      )
      expect(fetched.map(f => f.fact_id)).toEqual([firstFact.fact_id, midFact.fact_id, lastFact.fact_id])

      // Cross-namespace and cross-tenant requests MUST return empty.
      expect(await storage.getFactsByIds(tenant, [otherNs], [firstFact.fact_id], { activeOnly: true })).toHaveLength(0)
      expect(await storage.getFactsByIds(otherTenant, [ns], [firstFact.fact_id], { activeOnly: true })).toHaveLength(0)

      // Supersede fact #1 and delete fact #2.
      await storage.commitConsolidation({
        tenant_id: tenant,
        namespace: ns,
        episode_id: null,
        pipeline_version: 'v3',
        expected_scope_epoch: scope.deletion_epoch,
        source_observation_ids: [obs.observation_id],
        actions: [
          {
            action: {
              kind: 'update',
              target_fact_id: firstFact.fact_id,
              expected_target_revision: firstFact.revision,
              proposition: {
                subject_id: firstFact.subject_id,
                predicate: firstFact.predicate,
                value: 'val_001_updated',
                statement: 'Entity 1 now has updated value.',
                polarity: 'positive',
                modality: 'certain',
                qualifiers: {},
                category: 'fact',
                cardinality: 'single',
                epistemic_kind: 'reported_fact',
              },
              relation_to_prior: 'temporally_supersedes',
              change_type: 'supersedes',
              valid_from: '2026-06-01T00:00:00.000Z',
              valid_to: null,
              time_precision: 'day',
              time_basis: 'event_timestamp',
              source_refs: [{ observation_id: obs.observation_id, start: 0, end: 10, source_content_hash: obs.content_sha256 }],
              reason_code: 'state_change',
              brief_justification: 'Updated fact #1',
              uncertainty: 'low',
            },
            slot_key: firstFact.slot_key,
            proposition_key: 'prop_001_updated',
            independent_families: ['fam_001_upd'],
            model_run_id: null,
          },
        ],
        now_iso: '2026-06-01T00:00:00.000Z',
      })
      await storage.executeDeletionClosure({
        tenant_id: tenant,
        namespace: ns,
        request_id: 'req_del_fact2',
        observation_ids: [],
        episode_ids: [],
        fact_ids: [secondFact.fact_id],
        delete_entire_namespace: false,
        now_iso: '2026-06-02T00:00:00.000Z',
      })

      // activeOnly: true excludes superseded fact #1 AND tombstoned fact #2.
      const activeOnlyHits = await storage.getFactsByIds(
        tenant,
        [ns],
        [firstFact.fact_id, secondFact.fact_id, midFact.fact_id],
        { activeOnly: true },
      )
      expect(activeOnlyHits.map(f => f.fact_id)).toEqual([midFact.fact_id])

      // activeOnly: false returns latest non-tombstoned revision of fact #1 + midFact, still excluding tombstoned fact #2.
      const allLiveHits = await storage.getFactsByIds(
        tenant,
        [ns],
        [firstFact.fact_id, secondFact.fact_id, midFact.fact_id],
        { activeOnly: false },
      )
      expect(allLiveHits.map(f => f.fact_id)).toEqual([firstFact.fact_id, midFact.fact_id])
      expect(allLiveHits[0]?.valid_to).toBe('2026-06-01T00:00:00.000Z')
    } finally {
      storage.close()
    }
  })
})
