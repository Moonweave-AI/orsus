/**
 * Q03 R3 SQLite (`v22`) regression tests covering:
 * - Schema `v21 -> v22` forward upgrade (nullable `v9_tombstones.target_revision` and
 *   `retain_checkpoints.reservation_{owner,expires_at}` columns + index);
 * - Q03-R03-002: status-independent equivalent write identity across `supported`/`disputed`
 *   and `active`/`archived` rows;
 * - Q03-R3-R03-011: replacing a cancelled reservation rejects skipping live observations
 *   between `previous.seq_end` and replacement `seq_start`;
 * - Q03-R3-R03-012: reservation ownership blocks conflicting concurrent writers, rejects stale
 *   owners on commit/completion, and allows reclaiming expired reservations;
 * - Q03-R3-R03-013: manual retry allows `dead` segment jobs with a current-epoch receipt while
 *   still rejecting skipped sequences without receipts and stale pre-delete epoch receipts;
 * - Q03-R3-R03-015: per-revision `v9_synthesis` tombstones preserve surviving independent revisions
 *   across list, dense/BM25/temporal search, hydration, read liveness, and tombstone replay;
 * - Q03-R3-R03-016: consolidation reads exclude explicitly tombstoned `v9_episode`/`v9_synthesis`
 *   rows even when support groups remain live;
 * - Q03-R3-R03-020: `getV9NodesByIds` rejects `L0`/`L1` node IDs with revision other than `1`.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { resolveEmbeddedMemoryConfig } from '../src/config.ts'
import {
  createEmbeddedMemoryStorage,
  EmbeddedMemoryStorage,
  sha256Hex,
  type QualifiedNamespace,
  type RetainWindowSourceReceipt,
} from '../src/index.ts'
import { EMBEDDED_SCHEMA_VERSION, openEmbeddedDatabase } from '../src/schema.ts'
import {
  checkV9ReadVersionLiveInTx,
  getV9NodesByIdsInTx,
  listActiveGraphForConsolidationInTx,
  listV9SynthesesInTx,
  purgeV9ClosureInTx,
  upsertV9SynthesisInTx,
} from '../src/v9-unified-cls.ts'

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

function makeReceipt(seqStart: number, seqEnd: number, sequences: readonly number[]): RetainWindowSourceReceipt {
  return {
    schema_version: 'retain-window-sources.v2',
    seq_start: seqStart,
    seq_end: seqEnd,
    source_dispositions: sequences.map(sequence => ({ sequence, disposition: 'source_only' as const })),
  }
}

async function seedObs(
  storage: ReturnType<typeof createEmbeddedMemoryStorage>,
  tenantId: string,
  namespace: QualifiedNamespace,
  sessionId: string,
  idx: number,
  content: string,
): Promise<{ readonly obsId: string; readonly hash: string; readonly jobId: string }> {
  const iso = `2026-12-01T10:0${String(idx)}:00.000Z`
  const res = await storage.commitObservation({
    observation: {
      observation_id: `obs_${sessionId}_${String(idx)}`,
      tenant_id: tenantId,
      namespace,
      owner_id: 'owner-1',
      session_id: sessionId,
      sequence: 0,
      source_id: 'chat',
      source_event_id: `${sessionId}-ev-${String(idx)}`,
      idempotency_key: `${sessionId}-ev-${String(idx)}`,
      dedup_key: `${tenantId}:chat:${sessionId}-ev-${String(idx)}`,
      event_time: iso,
      received_at: iso,
      time_precision: 'instant',
      time_basis: 'event_timestamp',
      time_quality: 'verified_clock',
      speaker_id: 'alice',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      modality: 'text',
      content,
      object_uri: null,
      content_sha256: sha256Hex(content),
      parent_observation_id: null,
      tool_execution_id: null,
      acl_version: 1,
      retention_policy_id: 'default',
      schema_version: 'observation.v2',
      original_source_id: `orig_${sessionId}_${String(idx)}`,
      evidence_family_id: `fam_${sessionId}_${String(idx)}`,
      metadata: {},
    },
    source_span_max_codepoints: 200,
    enqueue_segmentation_job: true,
    retain_projection: true,
  })
  return {
    obsId: res.observation.observation_id,
    hash: res.observation.content_sha256,
    jobId: res.segmentation_job_id ?? '',
  }
}

describe('Q03 R3 SQLite v22 regressions', () => {
  it('upgrades a v21 database cleanly to v22 preserving legacy NULL columns', () => {
    const dir = makeTempDir('orsus-q03-v22-')
    const dbPath = join(dir, 'memory.sqlite')
    const initial = openEmbeddedDatabase({ dbPath })
    initial.exec(`
      INSERT INTO v9_tombstones (tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, deleted_at)
      VALUES ('t1', 'tmb_legacy', 'team:s', 'v9_synthesis', 'syn_legacy', 1, '2026-12-01T00:00:00.000Z');
      INSERT INTO retain_checkpoints (tenant_id, namespace, session_id, seq_start, seq_end, passage_target_tokens, passage_max_tokens, completed_memcell_ids_json)
      VALUES ('t1', 'team:s', 'sess_legacy', 1, 2, 100, 200, NULL);
      UPDATE meta SET schema_version = 21 WHERE singleton = 1;
      DELETE FROM schema_migrations WHERE version = 22;
      DROP INDEX IF EXISTS idx_v9_tombstones_target_rev;
    `)
    initial.close()

    const upgraded = openEmbeddedDatabase({ dbPath })
    onTestFinished(() => { upgraded.close() })
    expect(upgraded.prepare('SELECT schema_version FROM meta').get()).toEqual({ schema_version: EMBEDDED_SCHEMA_VERSION })
    expect(EMBEDDED_SCHEMA_VERSION).toBe(22)
    expect(upgraded.prepare("SELECT target_revision FROM v9_tombstones WHERE tombstone_id = 'tmb_legacy'").get())
      .toEqual({ target_revision: null })
    expect(upgraded.prepare("SELECT reservation_owner, reservation_expires_at FROM retain_checkpoints WHERE session_id = 'sess_legacy'").get())
      .toEqual({ reservation_owner: null, reservation_expires_at: null })
    const idx = upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_v9_tombstones_target_rev'").get()
    expect(idx).toEqual({ name: 'idx_v9_tombstones_target_rev' })
  })

  it('Q03-R03-002 keeps equivalent fact identity across disputed/supported transitions and archived rows', async () => {
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    onTestFinished(() => { storage.close() })
    const tenantId = 'tenant-002'
    const namespace = 'team:eq-id' as QualifiedNamespace
    const obs1 = await seedObs(storage, tenantId, namespace, 's-eq', 1, 'Port is 8080.')
    const obs2 = await seedObs(storage, tenantId, namespace, 's-eq', 2, 'Port is 9090.')

    const mkInput = (value: string, obs: typeof obs1, factId?: string) => ({
      tenant_id: tenantId,
      namespace,
      episode_id: null,
      pipeline_version: 'pipeline.v9' as const,
      expected_scope_epoch: 0,
      source_observation_ids: [obs.obsId],
      now_iso: '2026-12-01T11:00:00.000Z',
      actions: [{
        action: {
          kind: 'new' as const,
          target_fact_id: null,
          proposition: {
            subject_id: 'svc',
            predicate: 'port',
            value,
            statement: `Service port is ${value}.`,
            polarity: 'positive' as const,
            modality: 'fact',
            qualifiers: {},
            category: 'project',
            cardinality: 'single' as const,
            epistemic_kind: 'observed_fact' as const,
          },
          relation_to_prior: 'independent' as const,
          valid_from: '2026-12-01T10:00:00.000Z',
          valid_to: null,
          time_precision: 'instant' as const,
          time_basis: 'event_timestamp' as const,
          source_refs: [{
            observation_id: obs.obsId,
            start: 0,
            end: 5,
            source_content_hash: obs.hash,
            original_source_id: obs.obsId,
            evidence_family_id: obs.obsId,
          }],
          reason_code: 'new_evidence' as const,
          brief_justification: 'identity check',
          uncertainty: 'low' as const,
          on_conflict: 'record_disputed' as const,
        },
        new_fact_id: factId,
        slot_key: 'svc:port',
        proposition_key: `svc:port:${value}`,
        independent_families: [obs.obsId],
        model_run_id: null,
      }],
    })

    const r1 = await storage.commitConsolidation(mkInput('8080', obs1, 'fact_v1'))
    const r2 = await storage.commitConsolidation(mkInput('9090', obs2, 'fact_v2'))
    expect(r1[0]?.epistemic_status).toBe('supported')
    expect(r2[0]?.epistemic_status).toBe('disputed')

    // Remove the conflicting supported fact, then retry the identical disputed write -> must keep fact_v2!
    storage.runInTransaction((db) => {
      db.prepare("UPDATE fact_versions SET recorded_to = '2026-12-01T10:30:00.000Z', is_latest = 0 WHERE fact_id = 'fact_v1'").run()
    })
    const r2Retry = await storage.commitConsolidation(mkInput('9090', obs2, 'fact_v2_duplicate'))
    expect(r2Retry[0]?.fact_id).toBe('fact_v2')

    // Archive fact_v2, then retry identical write -> must still reuse fact_v2 rather than minting a second active row.
    storage.runInTransaction((db) => {
      db.prepare("UPDATE fact_versions SET retention_status = 'archived' WHERE fact_id = 'fact_v2'").run()
    })
    const r2Archived = await storage.commitConsolidation(mkInput('9090', obs2, 'fact_v2_after_archive'))
    expect(r2Archived[0]?.fact_id).toBe('fact_v2')
  })

  it('Q03-R3-R03-011 rejects skipping live observations between cancelled reservation end and replacement start', async () => {
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    onTestFinished(() => { storage.close() })
    const tenantId = 'tenant-011'
    const namespace = 'team:skip-gap' as QualifiedNamespace
    const sessionId = 's-gap'
    const obs: Awaited<ReturnType<typeof seedObs>>[] = []
    for (let i = 1; i <= 6; i += 1) {
      obs.push(await seedObs(storage, tenantId, namespace, sessionId, i, `line ${String(i)}`))
    }
    const baseCp = {
      tenant_id: tenantId,
      namespace,
      session_id: sessionId,
      passage_target_tokens: 100,
      passage_max_tokens: 200,
      completed_memcell_ids: null,
    }
    await storage.saveRetainCheckpoint(
      { ...baseCp, seq_start: 1, seq_end: 2, reservation_owner: 'owner-a', reservation_expires_at: '2099-01-01T00:00:00.000Z' },
      { expected_scope_epoch: 0, observation_ids: [obs[0]!.obsId, obs[1]!.obsId] },
    )
    // Cancel seq 1 and seq 2, leave seq 3 and seq 4 live, attempt jumping straight to [5, 6].
    await storage.transitionJobStatus({ tenant_id: tenantId, job_id: obs[0]!.jobId, namespaces: [namespace], action: 'cancel', now_iso: '2026-12-01T11:00:00.000Z' })
    await storage.transitionJobStatus({ tenant_id: tenantId, job_id: obs[1]!.jobId, namespaces: [namespace], action: 'cancel', now_iso: '2026-12-01T11:00:00.000Z' })
    await expect(storage.saveRetainCheckpoint(
      { ...baseCp, seq_start: 5, seq_end: 6, reservation_owner: 'owner-b', reservation_expires_at: '2099-01-01T00:00:00.000Z' },
      { expected_scope_epoch: 0, observation_ids: [obs[4]!.obsId, obs[5]!.obsId] },
    )).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

    // Cancelling seq 3 and seq 4 makes [5, 6] a valid replacement.
    await storage.transitionJobStatus({ tenant_id: tenantId, job_id: obs[2]!.jobId, namespaces: [namespace], action: 'cancel', now_iso: '2026-12-01T11:00:00.000Z' })
    await storage.transitionJobStatus({ tenant_id: tenantId, job_id: obs[3]!.jobId, namespaces: [namespace], action: 'cancel', now_iso: '2026-12-01T11:00:00.000Z' })
    const moved = await storage.saveRetainCheckpoint(
      { ...baseCp, seq_start: 5, seq_end: 6, reservation_owner: 'owner-b', reservation_expires_at: '2099-01-01T00:00:00.000Z' },
      { expected_scope_epoch: 0, observation_ids: [obs[4]!.obsId, obs[5]!.obsId] },
    )
    expect(moved.seq_start).toBe(5)
    expect(moved.seq_end).toBe(6)
    expect(moved.reservation_owner).toBe('owner-b')
  })

  it('Q03-R3-R03-012 blocks conflicting owners, allows expired reclaim, and rejects stale owner commit', async () => {
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    onTestFinished(() => { storage.close() })
    const tenantId = 'tenant-012'
    const namespace = 'team:owners' as QualifiedNamespace
    const sessionId = 's-owners'
    const obs1 = await seedObs(storage, tenantId, namespace, sessionId, 1, 'hello one')

    await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'writer-a',
        reservation_expires_at: '2099-01-01T00:00:00.000Z',
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId] },
    )
    await expect(storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'writer-b',
        reservation_expires_at: '2099-01-01T00:00:00.000Z',
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId] },
    )).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

    // Force writer-a's lease expired so writer-b reclaims it.
    storage.runInTransaction((db) => {
      db.prepare("UPDATE retain_checkpoints SET reservation_expires_at = '2020-01-01T00:00:00.000Z' WHERE session_id = ?").run(sessionId)
    })
    const reclaimed = await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'writer-b',
        reservation_expires_at: '2099-01-01T00:00:00.000Z',
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId] },
    )
    expect(reclaimed.reservation_owner).toBe('writer-b')

    // Stale writer-a completion must fail and roll back episodes/facts.
    await expect(storage.commitV9ExtractionAndReconciliation({
      tenant_id: tenantId,
      namespace,
      expected_scope_epoch: 0,
      source_observation_ids: [obs1.obsId],
      episodes: [{
        episode_id: 'ep_stale_a',
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        valid_from: '2026-12-01T10:01:00.000Z',
        valid_to: null,
        narrative_text: 'Stale write',
        support_groups: [],
      }],
      actions: [],
      now_iso: '2026-12-01T10:05:00.000Z',
      checkpoint_completion: {
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_token: 'writer-a',
        source_receipt: makeReceipt(1, 1, [1]),
      },
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    expect(storage.runInTransaction(db => db.prepare("SELECT count(*) AS n FROM v9_episodes WHERE episode_id = 'ep_stale_a'").get()))
      .toEqual({ n: 0 })

    // MEM-FP-06: writer-b completes [1, 1]; delayed tokenless atomic completion and mismatched tokenless checkpoint both conflict.
    await storage.commitV9ExtractionAndReconciliation({
      tenant_id: tenantId,
      namespace,
      expected_scope_epoch: 0,
      source_observation_ids: [obs1.obsId],
      episodes: [{
        episode_id: 'ep_winner_b',
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        valid_from: '2026-12-01T10:01:00.000Z',
        valid_to: null,
        narrative_text: 'Winner B',
        support_groups: [],
      }],
      actions: [],
      now_iso: '2026-12-01T10:05:00.000Z',
      checkpoint_completion: {
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_token: 'writer-b',
        source_receipt: makeReceipt(1, 1, [1]),
      },
    })
    await expect(storage.commitV9ExtractionAndReconciliation({
      tenant_id: tenantId,
      namespace,
      expected_scope_epoch: 0,
      source_observation_ids: [obs1.obsId],
      episodes: [{
        episode_id: 'ep_tokenless_late',
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        valid_from: '2026-12-01T10:01:00.000Z',
        valid_to: null,
        narrative_text: 'Late tokenless write',
        support_groups: [],
      }],
      actions: [],
      now_iso: '2026-12-01T10:06:00.000Z',
      checkpoint_completion: {
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        source_receipt: makeReceipt(1, 1, [1]),
      },
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    expect(storage.runInTransaction(db => db.prepare("SELECT count(*) AS n FROM v9_episodes WHERE episode_id = 'ep_tokenless_late'").get()))
      .toEqual({ n: 0 })
    await expect(storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        completed_memcell_ids: ['ep_mismatched'],
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId] },
    )).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    const idempotent = await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        completed_memcell_ids: ['ep_winner_b'],
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId] },
    )
    expect(idempotent.completed_memcell_ids).toEqual(['ep_winner_b'])
  })

  it('Q03-R3-R03-013 allows retrying dead job with current-epoch receipt but rejects missing or stale-epoch receipt', async () => {
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    onTestFinished(() => { storage.close() })
    const tenantId = 'tenant-013'
    const namespace = 'team:retry-dead' as QualifiedNamespace
    const sessionId = 's-retry'
    const obs1 = await seedObs(storage, tenantId, namespace, sessionId, 1, 'receipt present')
    const obs2 = await seedObs(storage, tenantId, namespace, sessionId, 2, 'skipped no receipt')

    await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: sessionId,
        seq_start: 1,
        seq_end: 2,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId] },
    )
    // Complete [1, 1] with a receipt for seq 1 only; advance checkpoint past seq 2 without a receipt for seq 2.
    await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: sessionId,
        seq_start: 1,
        seq_end: 2,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        completed_memcell_ids: [],
        completed_source_receipt: {
          schema_version: 'retain-window-sources.v2',
          seq_start: 1,
          seq_end: 2,
          source_dispositions: [{ sequence: 1, disposition: 'source_only' }, { sequence: 2, disposition: 'source_only' }],
        },
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId, obs2.obsId] },
    )
    storage.runInTransaction((db) => {
      db.prepare("UPDATE jobs SET status = 'dead' WHERE tenant_id = ? AND job_id IN (?, ?)").run(tenantId, obs1.jobId, obs2.jobId)
      db.prepare('UPDATE retain_window_source_receipts SET receipt_json = ? WHERE session_id = ?')
        .run(JSON.stringify(makeReceipt(1, 2, [1])), sessionId)
    })

    const retried1 = await storage.transitionJobStatus({
      tenant_id: tenantId, job_id: obs1.jobId, namespaces: [namespace], action: 'retry', now_iso: '2026-12-01T12:00:00.000Z',
    })
    expect(retried1?.status).toBe('pending')

    await expect(storage.transitionJobStatus({
      tenant_id: tenantId, job_id: obs2.jobId, namespaces: [namespace], action: 'retry', now_iso: '2026-12-01T12:00:00.000Z',
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

    // Bumping scope deletion_epoch invalidates old receipt for retries.
    storage.runInTransaction((db) => {
      db.prepare("UPDATE jobs SET status = 'dead' WHERE tenant_id = ? AND job_id = ?").run(tenantId, obs1.jobId)
      db.prepare('UPDATE scope_state SET deletion_epoch = 1 WHERE tenant_id = ? AND namespace = ?').run(tenantId, namespace)
    })
    expect(await storage.hasRetainSourceReceiptForSequence(tenantId, namespace, sessionId, 1)).toBe(false)
    await expect(storage.transitionJobStatus({
      tenant_id: tenantId, job_id: obs1.jobId, namespaces: [namespace], action: 'retry', now_iso: '2026-12-01T12:01:00.000Z',
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  })

  it('Q03-R3-R03-015/016/020 scope synthesis tombstones by revision, filter consolidation reads, and reject non-v1 L0/L1 IDs', async () => {
    const dir = makeTempDir('orsus-q03-015-')
    const backupPath = join(dir, 'pre-purge.sqlite')
    const restoredPath = join(dir, 'restored.sqlite')
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    onTestFinished(() => { storage.close() })
    const tenantId = 'tenant-015'
    const namespace = 'team:syn-rev' as QualifiedNamespace
    const obs1 = await seedObs(storage, tenantId, namespace, 's-syn', 1, 'alpha')
    const obs2 = await seedObs(storage, tenantId, namespace, 's-syn', 2, 'beta')
    const spec = resolveEmbeddedMemoryConfig({ dbPath: ':memory:' })
    const temporalWindow = {
      kind: 'all_time' as const,
      start_utc: null,
      end_utc: null,
      reference_time_utc: '2026-12-02T00:00:00.000Z',
    }

    const synV1 = storage.runInTransaction(db => upsertV9SynthesisInTx(db, spec, {
      synthesis_id: 'syn_shared',
      tenant_id: tenantId,
      namespace,
      community_key: 'comm-1',
      valid_from: '2026-12-01T10:00:00.000Z',
      valid_to: null,
      covered_log_position: 1,
      summary_text: 'Version one summary',
      support_groups: [[{ observation_id: obs1.obsId, start: 0, end: 5, source_content_hash: obs1.hash }]],
      expected_scope_epoch: 0,
      now_iso: '2026-12-01T10:01:00.000Z',
    }))
    const synV2 = storage.runInTransaction(db => upsertV9SynthesisInTx(db, spec, {
      synthesis_id: 'syn_shared',
      tenant_id: tenantId,
      namespace,
      community_key: 'comm-1',
      valid_from: '2026-12-01T10:02:00.000Z',
      valid_to: null,
      covered_log_position: 2,
      summary_text: 'Version two summary',
      support_groups: [[{ observation_id: obs2.obsId, start: 0, end: 4, source_content_hash: obs2.hash }]],
      expected_scope_epoch: 0,
      now_iso: '2026-12-01T10:03:00.000Z',
    }))
    expect(synV1.revision).toBe(1)
    expect(synV2.revision).toBe(2)
    await storage.backupToFile(backupPath)

    storage.runInTransaction((db) => {
      db.prepare("INSERT INTO tombstones (tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at) VALUES (?, 'tmb_o1', ?, 'observation', ?, 1, 'req-1', '2026-12-01T10:04:00.000Z')")
        .run(tenantId, namespace, obs1.obsId)
      purgeV9ClosureInTx(db, {
        tenant_id: tenantId,
        namespace,
        deletion_epoch: 1,
        purged_fact_ids: new Set(),
        delete_entire_namespace: false,
        now_iso: '2026-12-01T10:04:00.000Z',
      })
    })
    const tombRev = storage.runInTransaction(db =>
      db.prepare("SELECT target_revision FROM v9_tombstones WHERE target_id = 'syn_shared'").get(),
    )
    expect(tombRev).toEqual({ target_revision: 1 })
    const exported = await storage.exportTombstones(tenantId)
    expect(exported.find(t => t.target_type === 'v9_synthesis')?.target_revision).toBe(1)

    await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
      backupPath,
      targetPath: restoredPath,
      tombstones: exported.filter(t => t.target_type === 'v9_synthesis'),
      nowIso: '2026-12-01T10:04:30.000Z',
    })
    const restored = createEmbeddedMemoryStorage({ dbPath: restoredPath })
    onTestFinished(() => { restored.close() })
    expect(restored.runInTransaction(db => listV9SynthesesInTx(db, tenantId, [namespace])).map(s => `${s.synthesis_id}:v${String(s.revision)}`))
      .toEqual(['syn_shared:v2'])
    expect(restored.runInTransaction(db => checkV9ReadVersionLiveInTx(db, tenantId, new Set([namespace]), 'L3:syn_shared:v1'))).toBe(false)
    expect(restored.runInTransaction(db => checkV9ReadVersionLiveInTx(db, tenantId, new Set([namespace]), 'L3:syn_shared:v2'))).toBe(true)

    const liveSyntheses = storage.runInTransaction(db => listV9SynthesesInTx(db, tenantId, [namespace]))
    expect(liveSyntheses.map(s => `${s.synthesis_id}:v${String(s.revision)}`)).toEqual(['syn_shared:v2'])
    expect(storage.runInTransaction(db => checkV9ReadVersionLiveInTx(db, tenantId, new Set([namespace]), 'L3:syn_shared:v1'))).toBe(false)
    expect(storage.runInTransaction(db => checkV9ReadVersionLiveInTx(db, tenantId, new Set([namespace]), 'L3:syn_shared:v2'))).toBe(true)

    // Q03-R3-R03-016: explicit v9_episode / v9_synthesis tombstones exclude rows even when support is live.
    storage.runInTransaction((db) => {
      db.prepare(`INSERT INTO v9_episodes (episode_id, tenant_id, namespace, session_id, seq_start, seq_end, valid_from, valid_to, recorded_from, recorded_to, narrative_text, support_groups_json, community_key, retention_status, content_sha256)
        VALUES ('ep_tomb', ?, ?, 's-syn', 2, 2, '2026-12-01T10:02:00.000Z', NULL, '2026-12-01T10:02:00.000Z', NULL, 'Should be hidden', ?, 'comm-1', 'active', 'sha-ep')`)
        .run(tenantId, namespace, JSON.stringify([[{ observation_id: obs2.obsId, start: 0, end: 4, source_content_hash: obs2.hash }]]))
      db.prepare("INSERT INTO v9_tombstones (tenant_id, tombstone_id, namespace, target_type, target_id, target_revision, deletion_epoch, deleted_at) VALUES (?, 'tmb_ep_live', ?, 'v9_episode', 'ep_tomb', NULL, 1, '2026-12-01T10:05:00.000Z')")
        .run(tenantId, namespace)
      db.prepare("INSERT INTO v9_tombstones (tenant_id, tombstone_id, namespace, target_type, target_id, target_revision, deletion_epoch, deleted_at) VALUES (?, 'tmb_syn_v2', ?, 'v9_synthesis', 'syn_shared', 2, 1, '2026-12-01T10:05:00.000Z')")
        .run(tenantId, namespace)
    })
    const graph = storage.runInTransaction(db => listActiveGraphForConsolidationInTx(db, tenantId, namespace))
    expect(graph.episodes).toEqual([])
    expect(graph.existing_syntheses).toEqual([])

    // Q03-R3-R03-020: getV9NodesByIds rejects L0/L1 with revision != 1.
    storage.runInTransaction((db) => {
      db.prepare(`INSERT INTO v9_episodes (episode_id, tenant_id, namespace, session_id, seq_start, seq_end, valid_from, valid_to, recorded_from, recorded_to, narrative_text, support_groups_json, community_key, retention_status, content_sha256)
        VALUES ('ep_live', ?, ?, 's-syn', 2, 2, '2026-12-01T10:02:00.000Z', NULL, '2026-12-01T10:02:00.000Z', NULL, 'Visible v1', '[]', 'comm-1', 'active', 'sha-ep2')`)
        .run(tenantId, namespace)
    })
    const nodes = storage.runInTransaction(db => getV9NodesByIdsInTx(db, {
      tenant_id: tenantId,
      namespaces: [namespace],
      node_ids: ['L1:ep_live:v1', 'L1:ep_live:v2'],
      temporal_window: temporalWindow,
      recorded_time_cutoff: '2026-12-02T00:00:00.000Z',
    }))
    expect([...nodes.keys()]).toEqual(['L1:ep_live:v1'])
  })

  it('Q03-R3-R03-010/011/012/015/022 enforce untrusted update status, gap checks, tokenless completion rejection, tombstone revision floor, and immediate release', async () => {
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    onTestFinished(() => { storage.close() })
    const tenantId = 'tenant-r4-sqlite'
    const namespace = 'team:r4-sqlite' as QualifiedNamespace
    const obs1 = await seedObs(storage, tenantId, namespace, 's-r4', 1, 'alpha')
    const obs2 = await seedObs(storage, tenantId, namespace, 's-r4', 2, 'beta')
    const obs3 = await seedObs(storage, tenantId, namespace, 's-r4', 3, 'gamma')
    const obs4 = await seedObs(storage, tenantId, namespace, 's-r4', 4, 'delta')

    // 010: untrusted update (supersedes) must write epistemic_status='hypothesis', never 'supported'.
    const ref1 = {
      observation_id: obs1.obsId,
      start: 0,
      end: 5,
      source_content_hash: obs1.hash,
      original_source_id: obs1.obsId,
      evidence_family_id: obs1.obsId,
    }
    const baseFact = await storage.commitConsolidation({
      tenant_id: tenantId,
      namespace,
      episode_id: null,
      pipeline_version: 'pipeline.v9',
      expected_scope_epoch: 0,
      source_observation_ids: [obs1.obsId],
      now_iso: '2026-12-01T10:10:00.000Z',
      actions: [{
        action: {
          kind: 'new',
          target_fact_id: null,
          proposition: {
            subject_id: 'svc',
            predicate: 'mode',
            value: 'safe',
            statement: 'Mode is safe.',
            polarity: 'positive',
            modality: 'fact',
            qualifiers: {},
            category: 'project',
            cardinality: 'single',
            epistemic_kind: 'inference',
          },
          relation_to_prior: 'independent',
          valid_from: '2026-12-01T10:00:00.000Z',
          valid_to: null,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          source_refs: [ref1],
          reason_code: 'new_evidence',
          brief_justification: 'initial inference',
          uncertainty: 'low',
        },
        new_fact_id: 'fact_inf_1',
        slot_key: 'svc:mode',
        proposition_key: 'svc:mode:safe',
        independent_families: [obs1.obsId],
        model_run_id: null,
      }],
    })
    expect(baseFact[0]?.epistemic_status).toBe('hypothesis')
    const superseded = await storage.commitConsolidation({
      tenant_id: tenantId,
      namespace,
      episode_id: null,
      pipeline_version: 'pipeline.v9',
      expected_scope_epoch: 0,
      source_observation_ids: [obs2.obsId],
      now_iso: '2026-12-01T10:12:00.000Z',
      actions: [{
        action: {
          kind: 'update',
          target_fact_id: 'fact_inf_1',
          proposition: {
            subject_id: 'svc',
            predicate: 'mode',
            value: 'strict',
            statement: 'Mode is strict.',
            polarity: 'positive',
            modality: 'fact',
            qualifiers: {},
            category: 'project',
            cardinality: 'single',
            epistemic_kind: 'inference',
          },
          relation_to_prior: 'temporally_supersedes',
          valid_from: '2026-12-01T10:05:00.000Z',
          valid_to: null,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          source_refs: [{
            observation_id: obs2.obsId,
            start: 0,
            end: 4,
            source_content_hash: obs2.hash,
            original_source_id: obs2.obsId,
            evidence_family_id: obs2.obsId,
          }],
          reason_code: 'state_change',
          brief_justification: 'untrusted supersession',
          uncertainty: 'low',
        },
        new_fact_id: 'fact_inf_2',
        slot_key: 'svc:mode',
        proposition_key: 'svc:mode:strict',
        independent_families: [obs2.obsId],
        model_run_id: null,
      }],
    })
    expect(superseded[0]?.epistemic_status).toBe('hypothesis')

    // 011: initial reservation cannot skip live seq 1..2; completed [1, 1] cannot jump to [3, 4] past live seq 2.
    await expect(storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: 's-r4',
        seq_start: 3,
        seq_end: 4,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'owner-skip',
        reservation_expires_at: '2099-01-01T00:00:00.000Z',
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs3.obsId, obs4.obsId] },
    )).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

    // 012 + 022: tokenless completion over owned reservation throws; owner expiring own reservation lets successor reclaim immediately.
    await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: 's-r4',
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'owner-live',
        reservation_expires_at: '2099-01-01T00:00:00.000Z',
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId] },
    )
    await expect(storage.commitV9ExtractionAndReconciliation({
      tenant_id: tenantId,
      namespace,
      expected_scope_epoch: 0,
      source_observation_ids: [obs1.obsId],
      episodes: [{
        episode_id: 'ep_tokenless',
        session_id: 's-r4',
        seq_start: 1,
        seq_end: 1,
        valid_from: '2026-12-01T10:00:00.000Z',
        valid_to: null,
        narrative_text: 'Must fail tokenless',
        support_groups: [],
      }],
      actions: [],
      now_iso: '2026-12-01T10:15:00.000Z',
      checkpoint_completion: {
        session_id: 's-r4',
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        source_receipt: makeReceipt(1, 1, [1]),
      },
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

    await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: 's-r4',
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'owner-live',
        reservation_expires_at: new Date(0).toISOString(),
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId] },
    )
    const reclaimed = await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: 's-r4',
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'owner-next',
        reservation_expires_at: '2099-01-01T00:00:00.000Z',
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId] },
    )
    expect(reclaimed.reservation_owner).toBe('owner-next')

    await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: 's-r4',
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'owner-next',
        completed_memcell_ids: [],
        completed_source_receipt: makeReceipt(1, 1, [1]),
      },
      { expected_scope_epoch: 0, observation_ids: [obs1.obsId] },
    )
    await expect(storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: 's-r4',
        seq_start: 3,
        seq_end: 4,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'owner-gap',
        reservation_expires_at: '2099-01-01T00:00:00.000Z',
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs3.obsId, obs4.obsId] },
    )).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

    // 015: tombstone-only target_revision prevents reusing withdrawn synthesis revision.
    const spec = resolveEmbeddedMemoryConfig({ dbPath: ':memory:' })
    storage.runInTransaction((db) => {
      db.prepare("INSERT INTO v9_tombstones (tenant_id, tombstone_id, namespace, target_type, target_id, target_revision, deletion_epoch, deleted_at) VALUES (?, 'tmb_only_rev1', ?, 'v9_synthesis', 'syn_rebuilt', 1, 1, '2026-12-01T10:00:00.000Z')")
        .run(tenantId, namespace)
    })
    const rebuilt = storage.runInTransaction(db => upsertV9SynthesisInTx(db, spec, {
      synthesis_id: 'syn_rebuilt',
      tenant_id: tenantId,
      namespace,
      community_key: 'comm-rebuilt',
      valid_from: '2026-12-01T10:20:00.000Z',
      valid_to: null,
      covered_log_position: 2,
      summary_text: 'Rebuilt after restore',
      support_groups: [],
      expected_scope_epoch: 0,
      now_iso: '2026-12-01T10:21:00.000Z',
    }))
    expect(rebuilt.revision).toBe(2)
  })
})
