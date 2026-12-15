/**
 * Embedded `node:sqlite` Schema v4 (`v4_temporal_memscenes_and_shield`) tests:
 * forward-only v3->v4 migration, first-class temporal-range search (`searchByTimeRange`),
 * adjacent MemCell expansion (`getAdjacentMemCells`), normalized subject active-fact lookup
 * (`listActiveFactsBySubject` >100 facts), Superseded-MemCell Pollution Shield
 * (`markMemCellsSupersededByFact` + `verifyLiveCandidates`), dual-polarity `'neutral'`,
 * `'tool_output'` observations, all 5 `MentalModelKind`s (`profile|entity|topic|timeline|environment`)
 * with centroid/cluster_count roundtrip, and `D_closure` / backup-restore non-resurrection.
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
  type MemCellRecord,
  type MentalModelKind,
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
  const dir = mkdtempSync(join(tmpdir(), 'orsus-mem-v4-'))
  tempDirs.push(dir)
  return dir
}

function makeObs(overrides: Partial<ObservationRecord> = {}): ObservationRecord {
  const content = overrides.content ?? 'Default v4 observation.'
  const sourceId = overrides.source_id ?? 'src_v4'
  const sourceEventId = overrides.source_event_id ?? 'evt_v4_1'
  const tenantId = overrides.tenant_id ?? 'tenant_v4'
  const namespace: QualifiedNamespace = overrides.namespace ?? 'project:v4'
  return {
    schema_version: 'observation.v1',
    observation_id: overrides.observation_id ?? `obs_${sourceEventId}`,
    tenant_id: tenantId,
    owner_id: overrides.owner_id ?? 'owner_v4',
    namespace,
    session_id: overrides.session_id ?? 'sess_v4',
    sequence: overrides.sequence ?? 0,
    source_id: sourceId,
    source_event_id: sourceEventId,
    dedup_key: overrides.dedup_key ?? `${tenantId}:${sourceId}:${sourceEventId}`,
    event_time: overrides.event_time ?? '2026-05-10T10:00:00.000Z',
    received_at: overrides.received_at ?? '2026-05-10T10:00:00.000Z',
    time_precision: 'instant',
    time_basis: 'event_timestamp',
    time_quality: 'verified_clock',
    speaker_id: 'user_v4',
    speaker_role: 'user',
    source_kind: overrides.source_kind ?? 'direct_statement',
    modality: overrides.modality ?? 'text',
    content,
    object_uri: null,
    content_sha256: sha256Hex(content),
    parent_observation_id: null,
    original_source_id: `${sourceId}:${sourceEventId}`,
    evidence_family_id: `fam:${sourceEventId}`,
    tool_execution_id: null,
    acl_version: 1,
    retention_policy_id: 'default',
    idempotency_key: sourceEventId,
    metadata: overrides.metadata ?? {},
  }
}

function makeWs(obs: ObservationRecord, version = 1): WorkingState {
  return {
    tenant_id: obs.tenant_id,
    namespace: obs.namespace,
    session_id: obs.session_id,
    active_goal: 'Verify v4 temporal index, adjacent MemCells, subject lookup, and shield',
    constraints: [],
    pending_actions: [],
    unresolved_questions: [],
    recent_observations: [obs],
    updated_at: obs.received_at,
    version,
  }
}

function makeMemCell(overrides: Partial<MemCellRecord> & { readonly memcell_id: string }): MemCellRecord {
  const text = overrides.text ?? `MemCell payload for ${overrides.memcell_id}`
  return {
    memcell_id: overrides.memcell_id,
    tenant_id: overrides.tenant_id ?? 'tenant_v4',
    namespace: overrides.namespace ?? 'project:v4',
    session_id: overrides.session_id ?? 'sess_v4',
    seq_start: overrides.seq_start ?? 0,
    seq_end: overrides.seq_end ?? 0,
    observation_ids: overrides.observation_ids ?? [],
    source_event_ids: overrides.source_event_ids ?? [],
    time_start: overrides.time_start ?? '2026-05-10T10:00:00.000Z',
    time_end: overrides.time_end ?? '2026-05-10T10:05:00.000Z',
    text,
    content_hash: overrides.content_hash ?? sha256Hex(`${overrides.memcell_id}:${text}`),
    retention_status: overrides.retention_status ?? 'active',
    embedding_space_id: overrides.embedding_space_id ?? 'space_v4_4d',
    ...(overrides.embedding_vector === undefined ? {} : { embedding_vector: overrides.embedding_vector }),
    created_at: overrides.created_at ?? '2026-05-10T10:05:00.000Z',
    ...(overrides.superseded_fact_ids === undefined ? {} : { superseded_fact_ids: overrides.superseded_fact_ids }),
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('Embedded node:sqlite Schema v4: Temporal Index, Adjacent MemCells, Subject Lookup & Shield', () => {
  it('applies forward-only v3 -> v4 migration without losing pre-existing v3 rows and exposes v4 indexes/columns', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'v3-to-v4.sqlite')

    const seed = createEmbeddedMemoryStorage({ dbPath })
    const obs = makeObs({ source_event_id: 'v3_preserve_1', content: 'Pre-existing v3 observation.' })
    await seed.commitObservation({ observation: obs, working_state: makeWs(obs, 1), enqueue_segmentation_job: false })
    await seed.commitMemCell(
      makeMemCell({
        memcell_id: 'mc_v3_preserved',
        observation_ids: [obs.observation_id],
        source_event_ids: [obs.source_event_id],
        text: 'Preserved v3 MemCell.',
      }),
    )
    await seed.upsertMentalModel({
      model_id: 'mm_v3_preserved',
      tenant_id: obs.tenant_id,
      namespace: obs.namespace,
      model_key: 'scope_profile',
      model_kind: 'profile',
      title: 'v3 Profile',
      content: 'Existing v3 profile summary.',
      source_fact_ids: [],
      source_memcell_ids: ['mc_v3_preserved'],
      source_observation_ids: [obs.observation_id],
      version: 1,
      dirty: false,
      content_hash: sha256Hex('v3-profile'),
      embedding_space_id: 'space_v4_4d',
      updated_at: '2026-05-10T10:06:00.000Z',
    })
    seed.close()

    // Simulate a legacy v3 database on disk by rolling meta/migrations back to v3 and dropping v4 indexes.
    const raw = new DatabaseSync(dbPath)
    setHistoricalFixtureSchema(raw, 3)
    raw.close()

    const upgraded = createEmbeddedMemoryStorage({ dbPath })
    try {
      const inspectDb = new DatabaseSync(dbPath, { readOnly: true })
      const metaRow = inspectDb.prepare('SELECT schema_version FROM meta WHERE singleton = 1').get()
      const idxRows = inspectDb.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all()
      inspectDb.close()

      expect(metaRow).toEqual({ schema_version: EMBEDDED_SCHEMA_VERSION })
      const idxNames = new Set(idxRows.map(r => String(r['name'])))
      expect(idxNames.has('memcells_temporal_idx')).toBe(true)
      expect(idxNames.has('fact_versions_temporal_idx')).toBe(true)
      expect(idxNames.has('fact_versions_subject_idx')).toBe(true)

      const preservedMc = await upgraded.getMemCellsByIds(obs.tenant_id, [obs.namespace], ['mc_v3_preserved'])
      expect(preservedMc.map(m => m.memcell_id)).toEqual(['mc_v3_preserved'])
      const preservedMm = await upgraded.listMentalModels({ tenant_id: obs.tenant_id, namespaces: [obs.namespace] })
      expect(preservedMm.map(m => m.model_id)).toEqual(['mm_v3_preserved'])
    } finally {
      upgraded.close()
    }
  })

  it('enforces searchByTimeRange & getAdjacentMemCells overlap, session/namespace/tenant isolation, and tombstone exclusion', async () => {
    const dir = makeTempDir()
    const storage = createEmbeddedMemoryStorage({ dbPath: join(dir, 'v4-temporal-adj.sqlite') })
    try {
      const tenant = 'tenant_temp'
      const otherTenant = 'tenant_temp_other'
      const ns: QualifiedNamespace = 'project:temporal'
      const otherNs: QualifiedNamespace = 'project:temporal_secret'

      const times = [
        { id: 'mc_0', seq: 0, start: '2026-05-10T08:00:00.000Z', end: '2026-05-10T08:10:00.000Z', text: 'Baked sourdough bread on May 10.' },
        { id: 'mc_1', seq: 1, start: '2026-05-15T09:00:00.000Z', end: '2026-05-15T09:10:00.000Z', text: 'Received $5 coupon via email on May 15.' },
        { id: 'mc_2', seq: 2, start: '2026-05-15T09:15:00.000Z', end: '2026-05-15T09:20:00.000Z', text: 'Redeemed the $5 coupon at Target.' },
        { id: 'mc_3', seq: 3, start: '2026-05-17T22:30:00.000Z', end: '2026-05-17T22:45:00.000Z', text: 'Went to sleep at 10:30 PM on May 17.' },
        { id: 'mc_4', seq: 4, start: '2026-05-18T11:00:00.000Z', end: '2026-05-18T11:30:00.000Z', text: 'Visited doctor on May 18.' },
      ]

      const obsIds: string[] = []
      for (const item of times) {
        const obs = makeObs({
          tenant_id: tenant,
          namespace: ns,
          session_id: 'sess_main',
          sequence: item.seq,
          source_event_id: `ev_${item.id}`,
          content: item.text,
          event_time: item.start,
          received_at: item.end,
        })
        obsIds.push(obs.observation_id)
        await storage.commitObservation({ observation: obs, working_state: makeWs(obs, item.seq + 1), enqueue_segmentation_job: false })
        await storage.commitMemCell(
          makeMemCell({
            memcell_id: item.id,
            tenant_id: tenant,
            namespace: ns,
            session_id: 'sess_main',
            seq_start: item.seq,
            seq_end: item.seq,
            observation_ids: [obs.observation_id],
            source_event_ids: [obs.source_event_id],
            time_start: item.start,
            time_end: item.end,
            text: item.text,
            created_at: item.end,
          }),
        )
      }

      // Cross-namespace, cross-tenant, and cross-session decoys inside the exact same time window & sequence range.
      const decoyNsObs = makeObs({
        tenant_id: tenant,
        namespace: otherNs,
        session_id: 'sess_main',
        sequence: 2,
        source_event_id: 'decoy_ns',
        content: 'Secret namespace decoy',
        event_time: '2026-05-17T22:35:00.000Z',
        received_at: '2026-05-17T22:35:00.000Z',
      })
      await storage.commitObservation({ observation: decoyNsObs, working_state: makeWs(decoyNsObs, 1), enqueue_segmentation_job: false })
      await storage.commitMemCell(
        makeMemCell({
          memcell_id: 'mc_decoy_ns',
          tenant_id: tenant,
          namespace: otherNs,
          session_id: 'sess_main',
          seq_start: 2,
          seq_end: 2,
          observation_ids: [decoyNsObs.observation_id],
          time_start: '2026-05-17T22:35:00.000Z',
          time_end: '2026-05-17T22:40:00.000Z',
          text: 'Secret namespace decoy',
        }),
      )

      const decoyTenantObs = makeObs({
        tenant_id: otherTenant,
        namespace: ns,
        session_id: 'sess_main',
        sequence: 2,
        source_event_id: 'decoy_tenant',
        content: 'Secret tenant decoy',
        event_time: '2026-05-17T22:35:00.000Z',
        received_at: '2026-05-17T22:35:00.000Z',
      })
      await storage.commitObservation({
        observation: decoyTenantObs,
        working_state: makeWs(decoyTenantObs, 1),
        enqueue_segmentation_job: false,
      })
      await storage.commitMemCell(
        makeMemCell({
          memcell_id: 'mc_decoy_tenant',
          tenant_id: otherTenant,
          namespace: ns,
          session_id: 'sess_main',
          seq_start: 2,
          seq_end: 2,
          observation_ids: [decoyTenantObs.observation_id],
          time_start: '2026-05-17T22:35:00.000Z',
          time_end: '2026-05-17T22:40:00.000Z',
          text: 'Secret tenant decoy',
        }),
      )

      const decoySessObs = makeObs({
        tenant_id: tenant,
        namespace: ns,
        session_id: 'sess_other',
        sequence: 2,
        source_event_id: 'decoy_sess',
        content: 'Other session decoy',
        event_time: '2026-05-15T09:16:00.000Z',
        received_at: '2026-05-15T09:16:00.000Z',
      })
      await storage.commitObservation({
        observation: decoySessObs,
        working_state: makeWs(decoySessObs, 1),
        enqueue_segmentation_job: false,
      })
      await storage.commitMemCell(
        makeMemCell({
          memcell_id: 'mc_decoy_sess',
          tenant_id: tenant,
          namespace: ns,
          session_id: 'sess_other',
          seq_start: 2,
          seq_end: 2,
          observation_ids: [decoySessObs.observation_id],
          time_start: '2026-05-15T09:16:00.000Z',
          time_end: '2026-05-15T09:18:00.000Z',
          text: 'Other session decoy',
        }),
      )

      // Commit one active fact on May 17 and one superseded fact on May 17.
      const scope = await storage.getScopeState(tenant, ns)
      const may17ObsId = obsIds[3]
      if (!may17ObsId) throw new Error('Expected obsIds[3]')
      const committed = await storage.commitConsolidation({
        tenant_id: tenant,
        namespace: ns,
        episode_id: null,
        pipeline_version: 'v4',
        expected_scope_epoch: scope.deletion_epoch,
        source_observation_ids: [may17ObsId],
        actions: [
          {
            action: {
              kind: 'new',
              target_fact_id: null,
              proposition: {
                subject_id: 'user',
                predicate: 'bedtime',
                value: '22:30',
                statement: 'User went to sleep at 10:30 PM on May 17.',
                polarity: 'neutral',
                modality: 'certain',
                qualifiers: {},
                category: 'event',
                cardinality: 'single',
                epistemic_kind: 'reported_fact',
              },
              relation_to_prior: 'independent',
              valid_from: '2026-05-17T22:30:00.000Z',
              valid_to: null,
              time_precision: 'minute',
              time_basis: 'event_timestamp',
              source_refs: [{ observation_id: may17ObsId, start: 0, end: 10, source_content_hash: sha256Hex('may17') }],
              reason_code: 'new_evidence',
              brief_justification: 'May 17 bedtime',
              uncertainty: 'low',
            },
            slot_key: 'user:bedtime:may17',
            proposition_key: 'user:bedtime:may17:2230',
            independent_families: ['fam_may17'],
            model_run_id: null,
            source_memcell_id: 'mc_3',
            memory_kind: 'fact',
          },
        ],
        now_iso: '2026-05-17T22:45:00.000Z',
      })
      expect(committed[0]?.polarity).toBe('neutral')
      expect(committed[0]?.source_memcell_id).toBe('mc_3')

      // 1. Temporal range query for May 17 MUST return mc_3 + May 17 bedtime fact, NEVER decoys from otherNs or otherTenant!
      const may17Res = await storage.searchByTimeRange({
        tenant_id: tenant,
        namespaces: [ns],
        start_utc: '2026-05-17T00:00:00.000Z',
        end_utc: '2026-05-17T23:59:59.000Z',
        activeOnly: true,
        limit: 20,
      })
      expect(may17Res.memcells.map(m => m.memcell_id)).toEqual(['mc_3'])
      expect(may17Res.facts.map(f => f.statement)).toEqual(['User went to sleep at 10:30 PM on May 17.'])

      // 2. Adjacent MemCells around mc_1 (seq 1..1, radius 1) MUST return [mc_0, mc_2] ONLY (never decoy_sess, decoy_ns, decoy_tenant).
      const adj = await storage.getAdjacentMemCells({
        tenant_id: tenant,
        namespace: ns,
        session_id: 'sess_main',
        anchor_seq_start: 1,
        anchor_seq_end: 1,
        radius: 1,
      })
      expect(adj.map(m => m.memcell_id)).toEqual(['mc_0', 'mc_2'])

      // 3. Delete obs for mc_2 and mc_3 -> MUST vanish from BOTH searchByTimeRange AND getAdjacentMemCells!
      const obs2Id = obsIds[2]
      if (!obs2Id) throw new Error('Expected obsIds[2]')
      await storage.executeDeletionClosure({
        tenant_id: tenant,
        namespace: ns,
        request_id: 'req_del_v4_temp',
        observation_ids: [obs2Id, may17ObsId],
        episode_ids: [],
        fact_ids: [],
        delete_entire_namespace: false,
        now_iso: '2026-05-20T00:00:00.000Z',
      })

      const postDelRange = await storage.searchByTimeRange({
        tenant_id: tenant,
        namespaces: [ns],
        start_utc: '2026-05-17T00:00:00.000Z',
        end_utc: '2026-05-17T23:59:59.000Z',
        activeOnly: true,
      })
      expect(postDelRange.memcells).toHaveLength(0)
      expect(postDelRange.facts).toHaveLength(0)

      const postDelAdj = await storage.getAdjacentMemCells({
        tenant_id: tenant,
        namespace: ns,
        session_id: 'sess_main',
        anchor_seq_start: 1,
        anchor_seq_end: 1,
        radius: 1,
      })
      expect(postDelAdj.map(m => m.memcell_id)).toEqual(['mc_0', 'mc_4'])
    } finally {
      storage.close()
    }
  })

  it('lists >100 active facts by normalized subject, enforces Pollution Shield on verifyLiveCandidates, and supports all 5 MentalModelKinds + centroid + D_closure', async () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'v4-subject-shield.sqlite')
    const backupPath = join(dir, 'v4-backup.sqlite')
    const restoredPath = join(dir, 'v4-restored.sqlite')
    const storage = createEmbeddedMemoryStorage({ dbPath })
    try {
      const tenant = 'tenant_shield'
      const ns: QualifiedNamespace = 'project:shield'
      const otherNs: QualifiedNamespace = 'project:shield_other'

      const toolObs = makeObs({
        tenant_id: tenant,
        namespace: ns,
        sequence: 0,
        source_event_id: 'tool_env_1',
        source_kind: 'tool_output',
        content: 'Clicked "Login as Customer" button on Admin Portal.',
        metadata: { environment_id: 'admin-portal', domain: 'web' },
      })
      await storage.commitObservation({ observation: toolObs, working_state: makeWs(toolObs, 1), enqueue_segmentation_job: false })
      const loadedTool = await storage.getObservationsByIds(tenant, [toolObs.observation_id])
      expect(loadedTool[0]?.source_kind).toBe('tool_output')

      const mcOld = makeMemCell({
        memcell_id: 'mc_old_fact',
        tenant_id: tenant,
        namespace: ns,
        observation_ids: [toolObs.observation_id],
        text: 'Alice speaks Russian.',
      })
      await storage.commitMemCell(mcOld)

      // Commit 110 active facts for subject "Alice" (exceeding any 60-fact cap!).
      const scope = await storage.getScopeState(tenant, ns)
      const actions = Array.from({ length: 110 }, (_, i) => ({
        action: {
          kind: 'new' as const,
          target_fact_id: null,
          proposition: {
            subject_id: i % 2 === 0 ? 'Alice' : '  alice ',
            predicate: `pref_${String(i + 1).padStart(3, '0')}`,
            value: `val_${String(i + 1)}`,
            statement: `Alice fact #${String(i + 1)}.`,
            polarity: i % 3 === 0 ? ('negative' as const) : i % 3 === 1 ? ('neutral' as const) : ('positive' as const),
            modality: 'certain' as const,
            qualifiers: {},
            category: 'preference',
            cardinality: 'single' as const,
            epistemic_kind: 'reported_fact' as const,
          },
          relation_to_prior: 'independent' as const,
          valid_from: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
          valid_to: null,
          time_precision: 'day' as const,
          time_basis: 'event_timestamp' as const,
          source_refs: [{ observation_id: toolObs.observation_id, start: 0, end: 10, source_content_hash: toolObs.content_sha256 }],
          reason_code: 'new_evidence' as const,
          brief_justification: 'Bulk subject seed',
          uncertainty: 'low' as const,
        },
        slot_key: `alice:pref_${String(i + 1).padStart(3, '0')}`,
        proposition_key: `alice:pref_${String(i + 1).padStart(3, '0')}:v1`,
        independent_families: [`fam_s_${String(i + 1)}`],
        model_run_id: null,
        source_memcell_id: mcOld.memcell_id,
      }))
      const committed = await storage.commitConsolidation({
        tenant_id: tenant,
        namespace: ns,
        episode_id: null,
        pipeline_version: 'v4',
        expected_scope_epoch: scope.deletion_epoch,
        source_observation_ids: [toolObs.observation_id],
        actions,
        now_iso: '2026-02-01T00:00:00.000Z',
      })
      expect(committed).toHaveLength(110)

      // Query by normalized subject_ids -> MUST return all 110 (zero 60-fact cap!).
      const allAlice = await storage.listActiveFactsBySubject({
        tenant_id: tenant,
        namespaces: [ns],
        subject_ids: ['  ALICE  '],
      })
      expect(allAlice).toHaveLength(110)
      expect(await storage.listActiveFactsBySubject({ tenant_id: tenant, namespaces: [otherNs], subject_ids: ['alice'] })).toHaveLength(0)

      // Mark mc_old_fact superseded by fact #1 (idempotent!) and verify verifyLiveCandidates propagates superseded_fact_ids.
      const supersededFactId = committed[0]?.fact_id
      if (!supersededFactId) throw new Error('Expected committed[0]')
      const markedFirst = await storage.markMemCellsSupersededByFact({
        tenant_id: tenant,
        namespace: ns,
        memcell_ids: [mcOld.memcell_id],
        superseded_fact_id: supersededFactId,
      })
      expect(markedFirst).toBe(1)
      const markedAgain = await storage.markMemCellsSupersededByFact({
        tenant_id: tenant,
        namespace: ns,
        memcell_ids: [mcOld.memcell_id],
        superseded_fact_id: supersededFactId,
      })
      expect(markedAgain).toBe(0)

      const liveCandidates = await storage.verifyLiveCandidates(
        tenant,
        [ns],
        [`MC:${mcOld.memcell_id}:v1`],
        VALID_ANY,
        FUTURE_CUTOFF,
      )
      expect(liveCandidates.get(`MC:${mcOld.memcell_id}:v1`)?.superseded_fact_ids).toEqual([supersededFactId])

      // Upsert all 5 MentalModelKinds including centroid_vector + cluster_count on topic MemScene.
      const kinds: readonly { kind: MentalModelKind; key: string; centroid?: readonly number[]; clusterCount?: number }[] = [
        { kind: 'profile', key: 'scope_profile' },
        { kind: 'entity', key: 'entity:alice' },
        { kind: 'topic', key: 'topic:baking', centroid: [0.6, 0.8, 0, 0], clusterCount: 4 },
        { kind: 'timeline', key: 'scope_timeline' },
        { kind: 'timeline', key: 'obslog:2026-05-10:sess_shield:1' },
        { kind: 'environment', key: 'env:admin-portal' },
      ]
      for (const [index, spec] of kinds.entries()) {
        const mm: MentalModelRecord = {
          model_id: `mm_${index}`,
          tenant_id: tenant,
          namespace: ns,
          model_key: spec.key,
          model_kind: spec.kind,
          title: `Title ${spec.kind}`,
          content: `Grounded ${spec.kind} summary`,
          source_fact_ids: spec.key.startsWith('obslog:') ? [] : [supersededFactId],
          source_memcell_ids: spec.key.startsWith('obslog:') ? [] : [mcOld.memcell_id],
          source_observation_ids: [toolObs.observation_id],
          version: 1,
          dirty: false,
          content_hash: sha256Hex(`mm:${spec.key}`),
          embedding_space_id: 'space_v4_4d',
          embedding_vector: [0.6, 0.8, 0, 0],
          ...(spec.centroid === undefined ? {} : { centroid_vector: spec.centroid }),
          ...(spec.clusterCount === undefined ? {} : { cluster_count: spec.clusterCount }),
          updated_at: '2026-05-15T00:00:00.000Z',
        }
        const saved = await storage.upsertMentalModel(mm)
        expect(saved.model_kind).toBe(spec.kind)
      }

      const listedTopic = await storage.listMentalModels({ tenant_id: tenant, namespaces: [ns], model_kind: 'topic' })
      expect(listedTopic).toHaveLength(1)
      expect(listedTopic[0]?.centroid_vector).toEqual([0.6, 0.8, 0, 0])
      expect(listedTopic[0]?.cluster_count).toBe(4)

      const listedTimeline = await storage.listMentalModels({ tenant_id: tenant, namespaces: [ns], model_kind: 'timeline' })
      expect(listedTimeline.map(m => m.model_key).sort()).toEqual(['obslog:2026-05-10:sess_shield:1', 'scope_timeline'])

      const listedEnv = await storage.listMentalModels({ tenant_id: tenant, namespaces: [ns], model_kind: 'environment' })
      expect(listedEnv.map(m => m.model_key)).toEqual(['env:admin-portal'])

      const inspectModels = (inspected: EmbeddedMemoryStorage, deleted: boolean) => {
        inspected.runInTransaction((db) => {
          const rows = db.prepare(
            'SELECT title, content, centroid_vector_blob, cluster_count, record_json FROM mental_models WHERE tenant_id = ? AND namespace = ?',
          ).all(tenant, ns)
          expect(rows).toHaveLength(kinds.length)
          for (const table of ['mental_models_fts', 'mental_model_embeddings']) {
            expect(db.prepare(`SELECT model_id FROM ${table} WHERE tenant_id = ? AND namespace = ?`).all(tenant, ns))
              .toHaveLength(deleted ? 0 : kinds.length)
          }
          if (deleted) {
            for (const row of rows) {
              expect(row).toMatchObject({ title: '[PURGED]', content: '', centroid_vector_blob: null, cluster_count: 1 })
              expect(row.record_json).not.toContain('Grounded')
              expect(row.record_json).not.toContain('centroid_vector')
              expect(row.record_json).not.toContain('embedding_vector')
            }
          }
        })
      }
      inspectModels(storage, false)
      await storage.backupToFile(backupPath)
      const delRes = await storage.executeDeletionClosure({
        tenant_id: tenant,
        namespace: ns,
        request_id: 'req_del_all_5_kinds',
        observation_ids: [toolObs.observation_id],
        episode_ids: [],
        fact_ids: [],
        delete_entire_namespace: false,
        now_iso: '2026-06-01T00:00:00.000Z',
      })
      expect(delRes.closure.mental_model_ids).toHaveLength(kinds.length)
      expect(await storage.listMentalModels({ tenant_id: tenant, namespaces: [ns] })).toHaveLength(0)
      inspectModels(storage, true)

      const tombstones = await storage.exportTombstones()
      await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
        backupPath,
        targetPath: restoredPath,
        tombstones,
        nowIso: '2026-06-02T00:00:00.000Z',
      })
      const restored = createEmbeddedMemoryStorage({ dbPath: restoredPath })
      try {
        expect(await restored.listMentalModels({ tenant_id: tenant, namespaces: [ns] })).toHaveLength(0)
        expect(await restored.listActiveFactsBySubject({ tenant_id: tenant, namespaces: [ns], subject_ids: ['alice'] })).toHaveLength(0)
        inspectModels(restored, true)
      } finally {
        restored.close()
      }
    } finally {
      storage.close()
    }
  })

  it('hydrates embedding_vector from memcell_embeddings on getMemCellsByIds, searchByTimeRange, and getAdjacentMemCells', async () => {
    const dir = makeTempDir()
    const storage = createEmbeddedMemoryStorage({ dbPath: join(dir, 'v4-emb-hydrate.sqlite') })
    try {
      const tenant = 'tenant_emb_hyd'
      const ns: QualifiedNamespace = 'project:emb_hyd'
      const vec0 = [0.6, 0.8, 0, 0]
      const vec1 = [0, 0, 0.6, 0.8]

      await storage.commitMemCell(
        makeMemCell({
          memcell_id: 'mc_hyd_0',
          tenant_id: tenant,
          namespace: ns,
          session_id: 'sess_hyd',
          seq_start: 0,
          seq_end: 0,
          time_start: '2026-05-12T10:00:00.000Z',
          time_end: '2026-05-12T10:05:00.000Z',
          embedding_space_id: 'space_hyd_4d',
          embedding_vector: vec0,
          created_at: '2026-05-12T10:05:00.000Z',
        }),
      )
      await storage.commitMemCell(
        makeMemCell({
          memcell_id: 'mc_hyd_1',
          tenant_id: tenant,
          namespace: ns,
          session_id: 'sess_hyd',
          seq_start: 1,
          seq_end: 1,
          time_start: '2026-05-12T11:00:00.000Z',
          time_end: '2026-05-12T11:05:00.000Z',
          embedding_space_id: '',
          created_at: '2026-05-12T11:05:00.000Z',
        }),
      )
      await storage.upsertMemCellEmbeddings({
        tenant_id: tenant,
        namespace: ns,
        embedding_space_id: 'space_hyd_4d',
        model_fingerprint: 'fp_hyd',
        embeddings: [{ memcell_id: 'mc_hyd_1', vector: vec1 }],
      })

      const byIds = await storage.getMemCellsByIds(tenant, [ns], ['mc_hyd_0', 'mc_hyd_1'])
      expect(byIds).toHaveLength(2)
      expect(byIds[0]?.embedding_vector?.length).toBe(4)
      expect(byIds[0]?.embedding_vector?.[0]).toBeCloseTo(0.6, 5)
      expect(byIds[1]?.embedding_vector?.length).toBe(4)
      expect(byIds[1]?.embedding_vector?.[3]).toBeCloseTo(0.8, 5)

      const byRange = await storage.searchByTimeRange({
        tenant_id: tenant,
        namespaces: [ns],
        start_utc: '2026-05-12T00:00:00.000Z',
        end_utc: '2026-05-12T23:59:59.000Z',
      })
      expect(byRange.memcells.map(m => m.memcell_id)).toEqual(['mc_hyd_0', 'mc_hyd_1'])
      expect(byRange.memcells[0]?.embedding_vector?.[1]).toBeCloseTo(0.8, 5)
      expect(byRange.memcells[1]?.embedding_vector?.[2]).toBeCloseTo(0.6, 5)

      const adj = await storage.getAdjacentMemCells({
        tenant_id: tenant,
        namespace: ns,
        session_id: 'sess_hyd',
        anchor_seq_start: 0,
        anchor_seq_end: 0,
        radius: 1,
      })
      expect(adj.map(m => m.memcell_id)).toEqual(['mc_hyd_1'])
      expect(adj[0]?.embedding_vector?.[3]).toBeCloseTo(0.8, 5)
    } finally {
      storage.close()
    }
  })
})

it('purges a synthesized fact when one required fragment is deleted and when a pre-deletion backup is restored', async () => {
  const dir = makeTempDir()
  const backupPath = join(dir, 'synthesis-backup.sqlite')
  const restoredPath = join(dir, 'synthesis-restored.sqlite')
  const storage = createEmbeddedMemoryStorage({ dbPath: join(dir, 'synthesis-source.sqlite') })
  const tenant = 'tenant_synthesis_fragments'
  const ns: QualifiedNamespace = 'project:synthesis_fragments'
  try {
    const first = makeObs({ tenant_id: tenant, namespace: ns, sequence: 1, source_event_id: 'color', content: 'I selected cobalt blue.' })
    const second = makeObs({ tenant_id: tenant, namespace: ns, sequence: 2, source_event_id: 'item', content: 'It was a mug. I also chose a tray.' })
    for (const observation of [first, second]) {
      await storage.commitObservation({
        observation, working_state: makeWs(observation, observation.sequence), enqueue_segmentation_job: false,
      })
    }
    const scope = await storage.getScopeState(tenant, ns)
    const at = '2026-06-01T00:00:00.000Z'
    const [synthesized, standalone] = await storage.commitConsolidation({
      tenant_id: tenant,
      namespace: ns,
      episode_id: null,
      pipeline_version: 'pipeline.v3',
      expected_scope_epoch: scope.deletion_epoch,
      source_observation_ids: [first.observation_id, second.observation_id],
      now_iso: at,
      actions: ['cobalt blue mug', 'tray'].map((value, index) => ({
        action: {
          kind: 'new',
          target_fact_id: null,
          proposition: {
            subject_id: 'account owner', predicate: 'chose', value, statement: `Account owner chose a ${value}.`,
            polarity: 'positive', modality: 'reported', qualifiers: {}, category: 'fact',
            cardinality: 'multiple', epistemic_kind: 'reported_fact',
          },
          relation_to_prior: 'independent',
          valid_from: at, valid_to: null, time_precision: 'instant', time_basis: 'event_timestamp',
          source_refs: (index === 0 ? [first, second] : [second]).map(o => ({
            observation_id: o.observation_id, start: 0, end: 1, source_content_hash: o.content_sha256,
            ...(index === 0 ? { required_for_derivation: true as const } : {}),
          })),
          reason_code: 'new_evidence', brief_justification: 'Fact grounded in its source turns', uncertainty: 'low',
        },
        slot_key: `choice:${String(index)}`,
        proposition_key: value,
        independent_families: [],
        model_run_id: null,
      })),
    })
    expect(synthesized?.source_refs.every(ref => ref.required_for_derivation === true)).toBe(true)
    await storage.backupToFile(backupPath)
    const deletion = await storage.executeDeletionClosure({
      tenant_id: tenant, namespace: ns, request_id: 'delete-color', observation_ids: [first.observation_id],
      episode_ids: [], fact_ids: [], delete_entire_namespace: false, now_iso: '2026-06-02T00:00:00.000Z',
    })
    expect(deletion.closure.fact_ids_to_purge).toEqual([synthesized?.fact_id])
    const liveFacts = await storage.listFacts({ tenant_id: tenant, namespaces: [ns], activeOnly: true })
    expect(liveFacts.map(f => f.fact_id)).toEqual([standalone?.fact_id])
    const tombstones = (await storage.exportTombstones()).filter(t => t.target_type === 'observation')
    await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
      backupPath, targetPath: restoredPath, tombstones, nowIso: '2026-06-03T00:00:00.000Z',
    })
    const restored = createEmbeddedMemoryStorage({ dbPath: restoredPath })
    try {
      const restoredFacts = await restored.listFacts({ tenant_id: tenant, namespaces: [ns], activeOnly: true })
      expect(restoredFacts.map(f => f.fact_id)).toEqual([standalone?.fact_id])
      expect(await restored.areAnyTombstoned(tenant, [synthesized?.fact_id ?? ''])).toBe(true)
    } finally {
      restored.close()
    }
  } finally {
    storage.close()
  }
})
