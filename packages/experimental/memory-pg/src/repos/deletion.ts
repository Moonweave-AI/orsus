/** Stage 8 Deletion Closure (`D_closure`), read barrier serialization, survivor revalidation, and tombstone replay. */

import { LOST_TO_QUALIFIER } from '@moonweaveai/orsus-experimental-memory-math'
import type { PoolClient } from 'pg'
import {
  appendNamespaceChangeLog,
  lockScopeStates,
  parsePgInt,
  PgConnectionManager,
  sortUniqueIds,
} from '../connection.ts'
import { ValidationError } from '../errors.ts'
import { mintId } from '../hashing.ts'
import type {
  DeletionReceiptRecord,
  DeletionTarget,
  TenantContext,
  TransactionBarrierHooks,
} from '../types.ts'
import { enqueueJobInTx } from './jobs.ts'
import { pruneWorkingStatesInTx } from './observations.ts'
import { purgeV9ClosureInTx } from './v9-unified-cls.ts'

/** Input for initiating and executing recursive deletion closure `D_closure` (Sections 18.4 & 19.5). */
export interface ExecuteDeletionInput {
  readonly authorizedRequestId: string
  readonly targets: readonly DeletionTarget[]
  readonly reason?: string
  /** Temporary read-barrier duration in milliseconds while closure runs. Default 60000. */
  readonly barrierDurationMs?: number
  /** If true, stops after Phase 1 (tombstones + epoch bump + active read barrier) without lifting barrier yet. */
  readonly stopAfterTombstonePhase?: boolean
  readonly hooks?: TransactionBarrierHooks
}

/** Exact predecessor and revised version to fence when a closure witness is revoked. */
export interface FactClosureFence {
  readonly fact_id: string
  readonly prior_revision: number
  readonly revised_revision: number
  readonly recorded_cutoff: string
}

/** External tombstone entry exported for backup-restore non-resurrection replay (Section 18.4). */
export interface DurableTombstoneEntry {
  readonly tenantId: string
  readonly tombstoneId: string
  readonly scopeId: string
  readonly targetType:
    | DeletionTarget['targetType']
    | 'passage'
    | 'trajectory'
    | 'memcell'
    | 'mental_model'
    | 'v9_episode'
    | 'v9_synthesis'
  readonly targetId: string
  readonly targetRevision: number | null
  readonly deletionEpoch: number
  readonly authorizedRequestId: string
  readonly reason: string
  readonly deletedAt: string
  readonly closureFences?: readonly FactClosureFence[] | undefined
}

/** Auditable deletion receipt augmented with exact transitive closure and cancelled job IDs. */
export interface DeletionClosureReceipt extends DeletionReceiptRecord {
  readonly closureObservationIds?: readonly string[] | undefined
  readonly closureEpisodeIds?: readonly string[] | undefined
  readonly closureFactIds?: readonly string[] | undefined
  readonly closureRelationEdgeIds?: readonly string[] | undefined
  readonly cancelledJobIds?: readonly string[] | undefined
}

async function applyFactClosureFences(
  client: PoolClient,
  tenantId: string,
  scopes: readonly string[],
  tombstoneIds: readonly string[],
): Promise<number> {
  await client.query(
    `UPDATE memory.retain_checkpoints SET unresolved_transition_count = NULL, window_unresolved_transition_count = NULL,
         source_summary_json = NULL, source_summary_epoch = NULL
     WHERE tenant_id = $1 AND namespace = ANY($2::text[])
       AND (unresolved_transition_count IS NOT NULL OR window_unresolved_transition_count IS NOT NULL
         OR source_summary_json IS NOT NULL)`,
    [tenantId, scopes],
  )
  await client.query(
    'DELETE FROM memory.retain_window_source_receipts WHERE tenant_id = $1 AND namespace = ANY($2::text[])',
    [tenantId, scopes],
  )
  const result = await client.query<{ count: string }>(
    'SELECT memory.revoke_fact_closure_versions($1, $2::text[], $3::text[]) AS count',
    [tenantId, scopes, tombstoneIds],
  )
  return parsePgInt(result.rows[0]?.count ?? '0')
}

interface DeletionReceiptRow {
  tenant_id: string
  receipt_id: string
  authorized_request_id: string
  scope_ids: readonly string[]
  tombstone_ids: readonly string[]
  closure_observation_ids: readonly string[]
  closure_episode_ids: readonly string[]
  closure_fact_ids: readonly string[]
  closure_relation_edge_ids: readonly string[]
  cancelled_job_ids: readonly string[]
  deletion_epochs: Readonly<Record<string, number>>
  status: DeletionReceiptRecord['status']
  purged_counts: Readonly<Record<string, number>>
  revalidated_fact_ids: readonly string[]
  backup_retention_notice: string
  external_control_boundary_notice: string
  created_at: Date
  completed_at: Date | null
}

function mapReceiptRow(row: DeletionReceiptRow): DeletionClosureReceipt {
  return {
    tenantId: row.tenant_id,
    receiptId: row.receipt_id,
    authorizedRequestId: row.authorized_request_id,
    scopeIds: row.scope_ids,
    tombstoneIds: row.tombstone_ids,
    closureObservationIds: row.closure_observation_ids,
    closureEpisodeIds: row.closure_episode_ids,
    closureFactIds: row.closure_fact_ids,
    closureRelationEdgeIds: row.closure_relation_edge_ids,
    cancelledJobIds: row.cancelled_job_ids,
    deletionEpochs: row.deletion_epochs,
    status: row.status,
    purgedCounts: row.purged_counts,
    revalidatedFactIds: row.revalidated_fact_ids,
    backupRetentionNotice: row.backup_retention_notice,
    externalControlBoundaryNotice: row.external_control_boundary_notice,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  }
}

const DEFAULT_BACKUP_NOTICE =
  'Historical offline backups remain subject to retention windows; restoring any older snapshot MUST execute mandatory external tombstone ledger replay and projection rebuild before opening reads.'

const DEFAULT_EXTERNAL_BOUNDARY_NOTICE =
  'Database deletion guarantees non-visibility for all reads linearized after this deletion_epoch; bytes already delivered to external callers prior to linearization cannot be remotely erased.'

/**
 * Execute recursive fixed-point deletion closure `D_closure = mu D (D_0 U Union Child(x))`
 * inside an active transaction, purging derived records while preserving and marking
 * survivor facts that retain independent non-tombstoned evidence sources (Section 18.4).
 * @param client - Active transactional `PoolClient`.
 * @param tenantId - Tenant identifier.
 * @param scopeIds - Scopes affected by the deletion.
 * @returns Purged counts per table and list of survivor fact IDs queued for revalidation.
 */
async function propagateClosureInTx(
  client: PoolClient,
  tenantId: string,
  scopeIds: readonly string[],
  seedTombstoneIds?: readonly string[],
): Promise<{
  readonly purgedCounts: Record<string, number>
  readonly revalidatedFactIds: string[]
  readonly observationIds: string[]
  readonly episodeIds: string[]
  readonly factIds: string[]
  readonly relationEdgeIds: string[]
}> {
  // Compute recursive closure from the active request's tombstones (or all scope tombstones during replay).
  const seedFilter = seedTombstoneIds === undefined ? null : [...seedTombstoneIds]
  const closureRes = await client.query<{ obj_type: string; obj_id: string }>(
    `WITH RECURSIVE unsupported AS MATERIALIZED (
       SELECT * FROM memory.unsupported_grouped_fact_assertions($1, $2::text[])
     ), seed AS (
       SELECT target_type AS obj_type, target_id AS obj_id
       FROM memory.tombstones
       WHERE tenant_id = $1
         AND scope_id = ANY($2::text[])
         AND ($3::text[] IS NULL OR tombstone_id = ANY($3::text[]))
         AND target_type IN ('observation', 'episode', 'fact', 'procedure')
       UNION
       SELECT 'observation', o.observation_id
       FROM memory.observations o
       JOIN memory.tombstones t
         ON t.tenant_id = o.tenant_id AND t.target_type = 'scope' AND t.scope_id = o.namespace
         AND ($3::text[] IS NULL OR t.tombstone_id = ANY($3::text[]))
       WHERE o.tenant_id = $1 AND o.namespace = ANY($2::text[])
       UNION
       SELECT 'episode', e.episode_id
       FROM memory.episodes e
       JOIN memory.tombstones t
         ON t.tenant_id = e.tenant_id AND t.target_type = 'scope' AND t.scope_id = e.namespace
         AND ($3::text[] IS NULL OR t.tombstone_id = ANY($3::text[]))
       WHERE e.tenant_id = $1 AND e.namespace = ANY($2::text[])
       UNION
       SELECT 'fact', f.fact_id
       FROM memory.fact_versions f
       JOIN memory.tombstones t
         ON t.tenant_id = f.tenant_id AND t.target_type = 'scope' AND t.scope_id = f.namespace
         AND ($3::text[] IS NULL OR t.tombstone_id = ANY($3::text[]))
       WHERE f.tenant_id = $1 AND f.namespace = ANY($2::text[])
       UNION
       SELECT 'procedure', p.procedure_id
       FROM memory.procedure_versions p
       JOIN memory.tombstones t
         ON t.tenant_id = p.tenant_id AND t.target_type = 'scope' AND t.scope_id = p.namespace
         AND ($3::text[] IS NULL OR t.tombstone_id = ANY($3::text[]))
       WHERE p.tenant_id = $1 AND p.namespace = ANY($2::text[])
     ),
     closure(obj_type, obj_id) AS (
       (SELECT obj_type, obj_id FROM seed UNION SELECT 'fact', fact_id FROM unsupported)
       UNION
       SELECT ee.child_type, ee.child_id
       FROM memory.evidence_edges ee
       JOIN closure c
         ON ee.tenant_id = $1
        AND ee.parent_type = c.obj_type
        AND ee.parent_id = c.obj_id
       WHERE c.obj_type <> 'fact'
         OR EXISTS (SELECT 1 FROM seed WHERE obj_type = 'fact' AND obj_id = c.obj_id)
         OR EXISTS (SELECT 1 FROM unsupported lost WHERE lost.scope_id = ee.scope_id AND lost.fact_id = c.obj_id
           AND lost.revision = ee.parent_revision)
         OR NOT EXISTS (SELECT 1 FROM memory.fact_versions f WHERE f.tenant_id = ee.tenant_id
           AND f.namespace = ee.scope_id AND f.fact_id = c.obj_id AND f.assertion_grouped)
     )
     SELECT DISTINCT obj_type, obj_id FROM closure`,
    [tenantId, [...scopeIds], seedFilter],
  )

  const closureObs = new Set<string>()
  const closureEp = new Set<string>()
  const closureFact = new Set<string>()
  const closureProc = new Set<string>()
  for (const row of closureRes.rows) {
    if (row.obj_type === 'observation') closureObs.add(row.obj_id)
    else if (row.obj_type === 'episode') closureEp.add(row.obj_id)
    else if (row.obj_type === 'fact') closureFact.add(row.obj_id)
    else if (row.obj_type === 'procedure') closureProc.add(row.obj_id)
  }

  // Direct fact tombstones are unconditionally purged even if another source exists.
  const directFactTombRes = await client.query<{ target_id: string }>(
    `SELECT target_id FROM memory.tombstones
     WHERE tenant_id = $1 AND scope_id = ANY($2::text[]) AND target_type = 'fact'
     UNION SELECT f.fact_id FROM memory.fact_versions f JOIN memory.tombstones t
       ON t.tenant_id = f.tenant_id AND t.scope_id = f.namespace AND t.target_type = 'scope'
     WHERE f.tenant_id = $1 AND f.namespace = ANY($2::text[])`,
    [tenantId, [...scopeIds]],
  )
  const directTombstonedFacts = new Set(directFactTombRes.rows.map(r => r.target_id))
  const grouped = await client.query<{ fact_id: string }>(
    `SELECT DISTINCT f.fact_id FROM memory.fact_versions f
     WHERE f.tenant_id = $1 AND f.namespace = ANY($2::text[]) AND f.fact_id = ANY($3::text[]) AND f.assertion_grouped`,
    [tenantId, [...scopeIds], [...closureFact]],
  )
  const groupedIdentities = new Set(grouped.rows.map(row => row.fact_id))
  // Read before the first purge blanks them; the last step removes copies of the statements that are gone afterwards.
  const affectedStatements = (await client.query<{ statement: string }>(
    `SELECT DISTINCT statement FROM memory.fact_versions
     WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND fact_id = ANY($3::text[]) AND retention_status <> 'purged'`,
    [tenantId, [...scopeIds], [...new Set([...closureFact, ...directTombstonedFacts])]],
  )).rows.map(row => row.statement)
  const prunedGrouped = await client.query<{ fact_id: string; revision: string }>(
    'SELECT fact_id, revision::text AS revision FROM memory.prune_grouped_fact_assertions_returning($1, $2::text[])',
    [tenantId, [...scopeIds]],
  )
  const retiredGroupedCount = prunedGrouped.rows.length
  const prunedGroupedFactIds = [...new Set(prunedGrouped.rows.map(row => row.fact_id))]
  // Promote a grouped fact into whole-fact purge only when every revision has been retired.
  const fullyPurgedGroupedFacts = prunedGroupedFactIds.length === 0
    ? []
    : (await client.query<{ fact_id: string }>(
      `SELECT f.fact_id FROM unnest($3::text[]) AS f(fact_id)
       WHERE NOT EXISTS (
         SELECT 1 FROM memory.fact_versions fv
         WHERE fv.tenant_id = $1 AND fv.namespace = ANY($2::text[])
           AND fv.fact_id = f.fact_id AND fv.retention_status <> 'purged'
       )`,
      [tenantId, [...scopeIds], prunedGroupedFactIds],
    )).rows.map(row => row.fact_id)

  // Include prior scope tombstones in survivor exclusion so overlapping Phase-1 deletions never look live.
  const priorTombObsRes = seedFilter === null
    ? { rows: [] as { target_id: string }[] }
    : await client.query<{ target_id: string }>(
      `SELECT target_id FROM memory.tombstones
       WHERE tenant_id = $1 AND scope_id = ANY($2::text[]) AND target_type IN ('observation', 'episode', 'procedure')`,
      [tenantId, [...scopeIds]],
    )
  // Identify survivor facts: in closure via an upstream parent, NOT directly tombstoned,
  // and retaining at least one supporting evidence edge whose parent AND original_source_id
  // are completely outside the deletion closure!
  const allDeletedIds = new Set<string>([
    ...closureObs,
    ...closureEp,
    ...closureProc,
    ...directTombstonedFacts,
    ...priorTombObsRes.rows.map(r => r.target_id),
  ])
  const purgedFacts = new Set<string>(fullyPurgedGroupedFacts)
  const survivorFacts: { readonly factId: string; readonly scopeId: string }[] = []

  for (const factId of closureFact) {
    if (directTombstonedFacts.has(factId)) {
      purgedFacts.add(factId)
      continue
    }
    if (groupedIdentities.has(factId)) continue
    const edgesRes = await client.query<{
      scope_id: string
      parent_type: string
      parent_id: string
      original_source_id: string
      required_for_derivation: boolean | null
    }>(
      `SELECT scope_id, parent_type, parent_id, original_source_id,
              source_offsets @> '{"requiredForDerivation":true}'::jsonb AS required_for_derivation
       FROM memory.evidence_edges
       WHERE tenant_id = $1 AND child_type = 'fact' AND child_id = $2
         AND relation IN ('supports', 'derived_from')`,
      [tenantId, factId],
    )
    const isRemoved = (e: typeof edgesRes.rows[number]): boolean => {
      const parentDeleted =
        (e.parent_type === 'observation' && closureObs.has(e.parent_id))
        || (e.parent_type === 'episode' && closureEp.has(e.parent_id))
        || (e.parent_type === 'fact' && directTombstonedFacts.has(e.parent_id))
        || (e.parent_type === 'procedure' && closureProc.has(e.parent_id))
      const originalDeleted = allDeletedIds.has(e.original_source_id)
      return parentDeleted || originalDeleted
    }
    if (edgesRes.rows.some(edge => edge.required_for_derivation === true && isRemoved(edge))) {
      purgedFacts.add(factId)
      continue
    }
    const survivingEdge = edgesRes.rows.find(edge => !isRemoved(edge))
    if (survivingEdge !== undefined) {
      survivorFacts.push({ factId, scopeId: survivingEdge.scope_id })
    } else {
      purgedFacts.add(factId)
    }
  }

  // Legacy imports and structured bridge writes keep dedicated backing observations.
  // Run after grouped and non-grouped survivor evaluation, keyed on purgedFacts only, so
  // bridge observations still supporting surviving facts are never revoked prematurely.
  if (purgedFacts.size > 0) {
    const purgedFactIds = [...purgedFacts]
    const backingRes = await client.query<{ observation_id: string; namespace: string }>(
      `WITH deleted_facts(fact_id) AS (SELECT unnest($3::text[]))
       SELECT o.observation_id, o.namespace
       FROM deleted_facts f
       CROSS JOIN memory.observations o
       WHERE o.tenant_id = $1 AND o.namespace = ANY($2::text[])
         AND o.source_id = 'orsus-bridge'
         AND o.source_event_id = 'legacy:fact:' || f.fact_id
         AND o.metadata->>'orsus_write_origin' = 'legacy_memory_sqlite'
       UNION
       SELECT o.observation_id, o.namespace
       FROM memory.observations o
       WHERE o.tenant_id = $1 AND o.namespace = ANY($2::text[])
         AND o.source_id = 'orsus-bridge'
         AND o.metadata->>'orsus_write_origin' IN ('declared_write', 'derived_receipt')
         AND (
           EXISTS (
             SELECT 1 FROM memory.evidence_edges e
             WHERE e.tenant_id = o.tenant_id AND e.scope_id = o.namespace
               AND e.parent_type = 'observation' AND e.parent_id = o.observation_id
               AND e.child_type = 'fact' AND e.child_id = ANY($3::text[])
           )
           OR EXISTS (
             SELECT 1 FROM memory.fact_versions fv, jsonb_array_elements(fv.source_refs) AS r(ref)
             WHERE fv.tenant_id = o.tenant_id AND fv.namespace = o.namespace
               AND fv.fact_id = ANY($3::text[])
               AND COALESCE(r.ref->>'observationId', r.ref->>'observation_id') = o.observation_id
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM memory.evidence_edges e
           JOIN memory.fact_versions fv ON fv.tenant_id = e.tenant_id AND fv.namespace = e.scope_id
             AND fv.fact_id = e.child_id AND fv.retention_status <> 'purged'
           WHERE e.tenant_id = o.tenant_id AND e.scope_id = o.namespace
             AND e.parent_type = 'observation'
             AND (e.parent_id = o.observation_id OR e.original_source_id = o.observation_id)
             AND e.child_type = 'fact' AND NOT (e.child_id = ANY($3::text[]))
         )
         AND NOT EXISTS (
           SELECT 1 FROM memory.fact_versions fv, jsonb_array_elements(fv.source_refs) AS r(ref)
           WHERE fv.tenant_id = o.tenant_id AND fv.namespace = o.namespace
             AND fv.retention_status <> 'purged'
             AND NOT (fv.fact_id = ANY($3::text[]))
             AND COALESCE(r.ref->>'observationId', r.ref->>'observation_id') = o.observation_id
         )`,
      [tenantId, [...scopeIds], purgedFactIds],
    )
    for (const row of backingRes.rows) {
      if (closureObs.has(row.observation_id)) continue
      closureObs.add(row.observation_id)
      const epRes = await client.query<{ deletion_epoch: string }>(
        'SELECT deletion_epoch FROM memory.scope_state WHERE tenant_id = $1 AND scope_id = $2',
        [tenantId, row.namespace],
      )
      const ep = Math.max(1, parsePgInt(epRes.rows[0]?.deletion_epoch ?? '1'))
      await client.query(
        `INSERT INTO memory.tombstones (
           tenant_id, tombstone_id, scope_id, target_type, target_id, deletion_epoch, authorized_request_id, reason
         ) VALUES ($1, $2, $3, 'observation', $4, $5, $6, 'backing_observation_revoked')
         ON CONFLICT (tenant_id, tombstone_id) DO NOTHING`,
        [tenantId, mintId('tomb'), row.namespace, row.observation_id, ep, `backing:${row.observation_id}`],
      )
    }
  }

  const purgedObjectPairs: { readonly type: string; readonly id: string }[] = [
    ...[...closureObs].map(id => ({ type: 'observation', id })),
    ...[...closureEp].map(id => ({ type: 'episode', id })),
    ...[...purgedFacts].map(id => ({ type: 'fact', id })),
    ...[...closureProc].map(id => ({ type: 'procedure', id })),
  ]
  const purgedTypes = purgedObjectPairs.map(p => p.type)
  const purgedIds = purgedObjectPairs.map(p => p.id)

  const purgedCounts: Record<string, number> = {
    observations: 0,
    passages: 0,
    passageEmbeddings: 0,
    trajectories: 0,
    episodes: 0,
    facts: retiredGroupedCount,
    procedures: 0,
    embeddings: 0,
    searchDocuments: 0,
    relationEdges: 0,
    evidenceEdges: 0,
    modelRunsCache: 0,
  }

  if (purgedObjectPairs.length > 0) {
    // 1. Purge vector embeddings (pgvector).
    const delEmb = await client.query(
      `DELETE FROM memory.embedding_records er
       USING unnest($2::text[], $3::text[]) AS p(obj_type, obj_id)
       WHERE er.tenant_id = $1 AND er.object_type = p.obj_type AND er.object_id = p.obj_id`,
      [tenantId, purgedTypes, purgedIds],
    )
    purgedCounts.embeddings = delEmb.rowCount ?? 0

    // 2. Purge ParadeDB BM25 search documents.
    const delDocs = await client.query(
      `DELETE FROM memory.search_documents sd
       USING unnest($2::text[], $3::text[]) AS p(obj_type, obj_id)
       WHERE sd.tenant_id = $1 AND sd.object_type = p.obj_type AND sd.object_id = p.obj_id`,
      [tenantId, purgedTypes, purgedIds],
    )
    purgedCounts.searchDocuments = delDocs.rowCount ?? 0

    // 4. Purge evidence edges touching purged objects (including revoked parent edges of survivor facts).
    const delEv = await client.query(
      `DELETE FROM memory.evidence_edges ee
       WHERE ee.tenant_id = $1
         AND EXISTS (
           SELECT 1 FROM unnest($2::text[], $3::text[]) AS p(obj_type, obj_id)
           WHERE (ee.parent_type = p.obj_type AND ee.parent_id = p.obj_id)
              OR (ee.child_type = p.obj_type AND ee.child_id = p.obj_id)
         )`,
      [tenantId, purgedTypes, purgedIds],
    )
    purgedCounts.evidenceEdges = delEv.rowCount ?? 0

    // Mark memory_object_versions purged.
    await client.query(
      `UPDATE memory.memory_object_versions mov
       SET retention_status = 'purged', content_hash = NULL
       FROM unnest($2::text[], $3::text[]) AS p(obj_type, obj_id)
       WHERE mov.tenant_id = $1 AND mov.object_type = p.obj_type AND mov.object_id = p.obj_id`,
      [tenantId, purgedTypes, purgedIds],
    )
  }

  // 7. Purge observations, Layer 0 passages & passage embeddings, trajectories, episodes, facts, procedures.
  const scopeTombRes = await client.query<{ scope_id: string; deletion_epoch: string }>(
    `SELECT scope_id, MAX(deletion_epoch) AS deletion_epoch
     FROM memory.tombstones
     WHERE tenant_id = $1 AND scope_id = ANY($2::text[]) AND target_type = 'scope'
     GROUP BY scope_id`,
    [tenantId, [...scopeIds]],
  )
  const deletedScopes = scopeTombRes.rows.map(r => r.scope_id)
  await client.query(
    `UPDATE memory.retain_checkpoints SET prepared_plan = NULL, prepared_scope_epoch = NULL
     WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND prepared_plan IS NOT NULL`,
    [tenantId, [...scopeIds]],
  )
  await client.query(
    'DELETE FROM memory.retain_action_receipts WHERE tenant_id = $1 AND namespace = ANY($2::text[])',
    [tenantId, [...scopeIds]],
  )
  if (deletedScopes.length > 0) {
    await client.query(
      'DELETE FROM memory.entity_aliases WHERE tenant_id = $1 AND namespace = ANY($2::text[])',
      [tenantId, deletedScopes],
    )
    await client.query(
      'DELETE FROM memory.retain_checkpoints WHERE tenant_id = $1 AND namespace = ANY($2::text[])',
      [tenantId, deletedScopes],
    )
  }
  const epochByScopeRes = await client.query<{ scope_id: string; deletion_epoch: string }>(
    `SELECT scope_id, deletion_epoch FROM memory.scope_state
     WHERE tenant_id = $1 AND scope_id = ANY($2::text[])`,
    [tenantId, [...scopeIds]],
  )
  const epochByScope = new Map(epochByScopeRes.rows.map(r => [r.scope_id, Math.max(1, parsePgInt(r.deletion_epoch))]))

  const passagesToPurgeRes = await client.query<{ passage_id: string; namespace: string }>(
    `SELECT rp.passage_id, rp.namespace
     FROM memory.raw_passages rp
     WHERE rp.tenant_id = $1
       AND rp.namespace = ANY($2::text[])
       AND rp.retention_status <> 'purged'
       AND (
         rp.observation_id = ANY($3::text[])
         OR rp.namespace = ANY($4::text[])
         OR EXISTS (
           SELECT 1 FROM memory.layer0_tombstones lt
           WHERE lt.tenant_id = $1 AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id
         )
       )`,
    [tenantId, [...scopeIds], [...closureObs], deletedScopes],
  )
  if (passagesToPurgeRes.rows.length > 0) {
    const passageIds = passagesToPurgeRes.rows.map(r => r.passage_id)
    for (const row of passagesToPurgeRes.rows) {
      const ep = epochByScope.get(row.namespace) ?? 1
      await client.query(
        `INSERT INTO memory.layer0_tombstones (
           tenant_id, tombstone_id, scope_id, target_type, target_id, deletion_epoch, authorized_request_id, reason
         ) VALUES ($1, $2, $3, 'passage', $4, $5, $6, 'deletion_closure')
         ON CONFLICT (tenant_id, tombstone_id) DO NOTHING`,
        [tenantId, mintId('tmb'), row.namespace, row.passage_id, ep, `closure:${row.passage_id}`],
      )
    }
    const delPassEmb = await client.query(
      `DELETE FROM memory.passage_embeddings
       WHERE tenant_id = $1 AND passage_id = ANY($2::text[])`,
      [tenantId, passageIds],
    )
    purgedCounts.passageEmbeddings = delPassEmb.rowCount ?? 0
    const purgePass = await client.query(
      `UPDATE memory.raw_passages
       SET text = '', indexed_text = '', search_text_code = '',
           resolved_time_anchors = '[]'::jsonb, retention_status = 'purged'
       WHERE tenant_id = $1 AND passage_id = ANY($2::text[])`,
      [tenantId, passageIds],
    )
    purgedCounts.passages = purgePass.rowCount ?? 0
  }

  const relationFactIds = [...new Set([
    ...[...closureFact].filter(id => !groupedIdentities.has(id)),
    ...purgedFacts,
  ])]
  const delRelations = await client.query<{ edge_id: string }>(
    `DELETE FROM memory.relation_edges re
     WHERE re.tenant_id = $1 AND re.namespace = ANY($2::text[])
       AND (
         re.namespace = ANY($3::text[])
         OR EXISTS (
           SELECT 1 FROM unnest($4::text[], $5::text[]) AS p(obj_type, obj_id)
           WHERE (re.source_type = p.obj_type AND re.source_id = p.obj_id)
              OR (re.target_type = p.obj_type AND re.target_id = p.obj_id)
         )
         OR re.evidence_ref->>'fact_id' = ANY($7::text[])
         OR EXISTS (
           SELECT 1 FROM jsonb_path_query(re.evidence_ref, '$.source_refs[*]') AS src(ref)
           WHERE src.ref->>'observation_id' = ANY($6::text[])
              OR src.ref->>'original_source_id' = ANY($5::text[])
              OR EXISTS (
                SELECT 1 FROM memory.layer0_tombstones t
                WHERE t.tenant_id = re.tenant_id AND t.target_type = 'passage'
                  AND t.target_id = src.ref->>'passage_id'
              )
         )
       )
     RETURNING re.edge_id`,
    [tenantId, [...scopeIds], deletedScopes, purgedTypes, purgedIds, [...closureObs], relationFactIds],
  )
  purgedCounts.relationEdges = delRelations.rowCount ?? 0
  const purgedRelationEdgeIds = delRelations.rows.map(r => r.edge_id)

  const trajectoriesToPurgeRes = await client.query<{ trajectory_id: string; namespace: string }>(
    `SELECT tr.trajectory_id, tr.namespace
     FROM memory.trajectories tr
     WHERE tr.tenant_id = $1
       AND tr.namespace = ANY($2::text[])
       AND tr.retention_status <> 'purged'
       AND (
         tr.observation_id = ANY($3::text[])
         OR tr.episode_id = ANY($4::text[])
         OR tr.namespace = ANY($5::text[])
         OR EXISTS (
           SELECT 1 FROM memory.layer0_tombstones lt
           WHERE lt.tenant_id = $1 AND lt.target_type = 'trajectory' AND lt.target_id = tr.trajectory_id
         )
       )`,
    [tenantId, [...scopeIds], [...closureObs], [...closureEp], deletedScopes],
  )
  if (trajectoriesToPurgeRes.rows.length > 0) {
    const trajectoryIds = trajectoriesToPurgeRes.rows.map(r => r.trajectory_id)
    for (const row of trajectoriesToPurgeRes.rows) {
      const ep = epochByScope.get(row.namespace) ?? 1
      await client.query(
        `INSERT INTO memory.layer0_tombstones (
           tenant_id, tombstone_id, scope_id, target_type, target_id, deletion_epoch, authorized_request_id, reason
         ) VALUES ($1, $2, $3, 'trajectory', $4, $5, $6, 'deletion_closure')
         ON CONFLICT (tenant_id, tombstone_id) DO NOTHING`,
        [tenantId, mintId('tmb'), row.namespace, row.trajectory_id, ep, `closure:${row.trajectory_id}`],
      )
    }
    const purgeTraj = await client.query(
      `UPDATE memory.trajectories
       SET goal = '[PURGED]', state_before = '', action_taken = '', state_after = '',
           pitfall_or_constraint = NULL, search_text = '', search_text_code = '', preconditions = ARRAY[]::text[],
           retention_status = 'purged'
       WHERE tenant_id = $1 AND trajectory_id = ANY($2::text[])`,
      [tenantId, trajectoryIds],
    )
    purgedCounts.trajectories = purgeTraj.rowCount ?? 0
  }

  // Purge v3 MemCells & embeddings referencing any deleted observation or scope.
  const memcellsToPurgeRes = await client.query<{ memcell_id: string; namespace: string }>(
    `SELECT mc.memcell_id, mc.namespace
     FROM memory.memcells mc
     WHERE mc.tenant_id = $1
       AND mc.namespace = ANY($2::text[])
       AND mc.retention_status <> 'purged'
       AND (
         (cardinality($3::text[]) > 0 AND mc.observation_ids && $3::text[])
         OR mc.namespace = ANY($4::text[])
         OR EXISTS (
           SELECT 1 FROM memory.v3_tombstones vt
           WHERE vt.tenant_id = $1 AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
         )
       )`,
    [tenantId, [...scopeIds], [...closureObs], deletedScopes],
  )
  const purgedMemCellIds = memcellsToPurgeRes.rows.map(r => r.memcell_id)
  if (purgedMemCellIds.length > 0) {
    for (const row of memcellsToPurgeRes.rows) {
      const ep = epochByScope.get(row.namespace) ?? 1
      await client.query(
        `INSERT INTO memory.v3_tombstones (
           tenant_id, tombstone_id, scope_id, target_type, target_id, deletion_epoch, authorized_request_id, reason
         ) VALUES ($1, $2, $3, 'memcell', $4, $5, $6, 'deletion_closure')
         ON CONFLICT (tenant_id, tombstone_id) DO NOTHING`,
        [tenantId, mintId('tmb'), row.namespace, row.memcell_id, ep, `closure:${row.memcell_id}`],
      )
    }
    const delMcEmb = await client.query(
      `DELETE FROM memory.memcell_embeddings
       WHERE tenant_id = $1 AND memcell_id = ANY($2::text[])`,
      [tenantId, purgedMemCellIds],
    )
    purgedCounts.memcellEmbeddings = delMcEmb.rowCount ?? 0
    const purgeMc = await client.query(
      `UPDATE memory.memcells
       SET text = '', search_text_code = '', retention_status = 'purged'
       WHERE tenant_id = $1 AND memcell_id = ANY($2::text[])`,
      [tenantId, purgedMemCellIds],
    )
    purgedCounts.memcells = purgeMc.rowCount ?? 0
  }

  // Purge v3 Mental Models & embeddings citing any deleted observation, fact, MemCell, or scope.
  const mentalModelsToPurgeRes = await client.query<{ model_id: string; namespace: string }>(
    `SELECT mm.model_id, mm.namespace
     FROM memory.mental_models mm
     WHERE mm.tenant_id = $1
       AND mm.namespace = ANY($2::text[])
       AND mm.retention_status <> 'purged'
       AND (
         (cardinality($3::text[]) > 0 AND mm.source_observation_ids && $3::text[])
         OR (cardinality($4::text[]) > 0 AND mm.source_fact_ids && $4::text[])
         OR (cardinality($5::text[]) > 0 AND mm.source_memcell_ids && $5::text[])
         OR mm.namespace = ANY($6::text[])
         OR EXISTS (
           SELECT 1 FROM memory.v3_tombstones vt
           WHERE vt.tenant_id = $1 AND vt.target_type = 'mental_model' AND vt.target_id = mm.model_id
         )
       )`,
    [tenantId, [...scopeIds], [...closureObs], [...purgedFacts], purgedMemCellIds, deletedScopes],
  )
  const purgedMentalModelIds = mentalModelsToPurgeRes.rows.map(r => r.model_id)
  if (purgedMentalModelIds.length > 0) {
    for (const row of mentalModelsToPurgeRes.rows) {
      const ep = epochByScope.get(row.namespace) ?? 1
      await client.query(
        `INSERT INTO memory.v3_tombstones (
           tenant_id, tombstone_id, scope_id, target_type, target_id, deletion_epoch, authorized_request_id, reason
         ) VALUES ($1, $2, $3, 'mental_model', $4, $5, $6, 'deletion_closure')
         ON CONFLICT (tenant_id, tombstone_id) DO NOTHING`,
        [tenantId, mintId('tmb'), row.namespace, row.model_id, ep, `closure:${row.model_id}`],
      )
    }
    const delMmEmb = await client.query(
      `DELETE FROM memory.mental_model_embeddings
       WHERE tenant_id = $1 AND model_id = ANY($2::text[])`,
      [tenantId, purgedMentalModelIds],
    )
    purgedCounts.mentalModelEmbeddings = delMmEmb.rowCount ?? 0
    const purgeMm = await client.query(
      `UPDATE memory.mental_models
       SET title = '[PURGED]', content = '', search_text = '', search_text_code = '',
           centroid_vector = NULL, cluster_count = 1,
           dirty = true, retention_status = 'purged'
       WHERE tenant_id = $1 AND model_id = ANY($2::text[])`,
      [tenantId, purgedMentalModelIds],
    )
    purgedCounts.mentalModels = purgeMm.rowCount ?? 0
  }

  const v9Purged = await purgeV9ClosureInTx(
    client,
    tenantId,
    scopeIds,
    deletedScopes,
    purgedFacts,
    epochByScope,
  )
  if (v9Purged.v9Episodes > 0) purgedCounts.v9Episodes = v9Purged.v9Episodes
  if (v9Purged.v9Incidences > 0) purgedCounts.v9Incidences = v9Purged.v9Incidences
  if (v9Purged.v9Syntheses > 0) purgedCounts.v9Syntheses = v9Purged.v9Syntheses

  const cacheSourceIds = new Set([
    ...purgedIds,
    ...passagesToPurgeRes.rows.map(row => row.passage_id),
    ...trajectoriesToPurgeRes.rows.map(row => row.trajectory_id),
    ...purgedMemCellIds,
    ...purgedMentalModelIds,
  ])
  if (cacheSourceIds.size > 0) {
    const delCache = await client.query(
      `DELETE FROM memory.model_runs mr
       WHERE mr.tenant_id = $1
         AND EXISTS (
           SELECT 1 FROM unnest(mr.input_source_ids) AS src(raw_id)
           WHERE src.raw_id = ANY($2::text[])
              OR split_part(src.raw_id, ':', 1) = ANY($2::text[])
              OR substring(src.raw_id FROM '^(?:F|E|O|P|L0|T|MC|MM):(.+):v[0-9]+$') = ANY($2::text[])
         )`,
      [tenantId, [...cacheSourceIds]],
    )
    purgedCounts.modelRunsCache = delCache.rowCount ?? 0
  }

  if (closureObs.size > 0) {
    const res = await client.query(
      `UPDATE memory.observations
       SET content = NULL, object_uri = NULL, retention_status = 'purged',
           metadata = jsonb_build_object('purged', true)
       WHERE tenant_id = $1 AND observation_id = ANY($2::text[])`,
      [tenantId, [...closureObs]],
    )
    purgedCounts.observations = res.rowCount ?? 0
  }
  await pruneWorkingStatesInTx(client, tenantId, scopeIds)
  if (closureEp.size > 0) {
    const res = await client.query(
      `UPDATE memory.episodes
       SET title = '[PURGED]', summary = '[PURGED]', summary_claims = '[]'::jsonb,
           retention_status = 'purged'
       WHERE tenant_id = $1 AND episode_id = ANY($2::text[])`,
      [tenantId, [...closureEp]],
    )
    purgedCounts.episodes = res.rowCount ?? 0
  }
  if (purgedFacts.size > 0) {
    await client.query('DELETE FROM memory.fact_controls WHERE tenant_id = $1 AND fact_id = ANY($2::text[])',
      [tenantId, [...purgedFacts]])
    const res = await client.query(
      `UPDATE memory.fact_versions
       SET statement = '[PURGED]', value = 'null'::jsonb, source_refs = '[]'::jsonb, closure_source_refs = '[]'::jsonb, closure_dependency_ids = '{}'::text[],
           epistemic_status = 'invalidated', retention_status = 'purged',
           is_latest = false,
           recorded_to = COALESCE(recorded_to, GREATEST(clock_timestamp(), recorded_from + interval '1 microsecond'))
       WHERE tenant_id = $1 AND fact_id = ANY($2::text[]) AND retention_status <> 'purged'`,
      [tenantId, [...purgedFacts]],
    )
    purgedCounts.facts = retiredGroupedCount + (res.rowCount ?? 0)
  }
  if (closureProc.size > 0) {
    const res = await client.query(
      `UPDATE memory.procedure_versions
       SET title = '[PURGED]', steps = '[]'::jsonb, retention_status = 'purged',
           recorded_to = COALESCE(recorded_to, GREATEST(clock_timestamp(), recorded_from + interval '1 microsecond'))
       WHERE tenant_id = $1 AND procedure_id = ANY($2::text[])`,
      [tenantId, [...closureProc]],
    )
    purgedCounts.procedures = res.rowCount ?? 0
  }

  // 8. Revalidate survivor facts that retain independent valid sources (Section 18.4 step 5).
  const revalidatedFactIds: string[] = []
  for (const survivor of survivorFacts) {
    await client.query(
      `WITH versions AS (
         SELECT f.revision,
                COALESCE(jsonb_agg(src.ref ORDER BY src.ordinal) FILTER (WHERE NOT src.revoked), '[]'::jsonb) AS surviving_refs,
                bool_or(src.revoked) AS affected
         FROM memory.fact_versions f
         CROSS JOIN LATERAL (
           SELECT ref, ordinal, COALESCE(ref->>'observationId' = ANY($4::text[]), false)
             OR COALESCE(ref->>'originalSourceId' = ANY($4::text[]), false) AS revoked
           FROM jsonb_array_elements(f.source_refs) WITH ORDINALITY AS source(ref, ordinal)
         ) src
         WHERE f.tenant_id = $1 AND f.namespace = $2 AND f.fact_id = $3
         GROUP BY f.revision
       ), states AS (
         SELECT v.*, v.surviving_refs = '[]'::jsonb AND NOT EXISTS (
           SELECT 1 FROM memory.evidence_edges e
           WHERE e.tenant_id = $1 AND e.scope_id = $2 AND e.child_type = 'fact'
             AND e.child_id = $3 AND e.child_revision = v.revision AND e.relation IN ('supports', 'derived_from')
             AND NOT (e.original_source_id = ANY($4::text[]))
         ) AS purge
         FROM versions v WHERE v.affected
       ), amended AS (
         UPDATE memory.fact_versions f
         SET source_refs = s.surviving_refs,
             statement = CASE WHEN s.purge THEN '[PURGED]' ELSE f.statement END,
             value = CASE WHEN s.purge THEN 'null'::jsonb ELSE f.value END,
             retention_status = CASE WHEN s.purge THEN 'purged' ELSE f.retention_status END,
             epistemic_status = CASE WHEN s.purge THEN 'invalidated' ELSE f.epistemic_status END,
             is_latest = CASE WHEN s.purge THEN false ELSE f.is_latest END,
             recorded_to = CASE WHEN s.purge THEN
               COALESCE(f.recorded_to, GREATEST(clock_timestamp(), f.recorded_from + interval '1 microsecond')) ELSE f.recorded_to END
         FROM states s WHERE f.tenant_id = $1 AND f.namespace = $2 AND f.fact_id = $3 AND f.revision = s.revision
         RETURNING f.revision, f.retention_status
       )
       UPDATE memory.memory_object_versions v SET retention_status = 'purged', content_hash = NULL
       FROM amended a WHERE a.retention_status = 'purged' AND v.tenant_id = $1 AND v.scope_id = $2
         AND v.object_type = 'fact' AND v.object_id = $3 AND v.object_revision = a.revision`,
      [tenantId, survivor.scopeId, survivor.factId, [...closureObs]],
    )
    await client.query(
      `UPDATE memory.fact_versions
       SET epistemic_status = 'pending_revalidation'
       WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3 AND recorded_to IS NULL
         AND retention_status IN ('active', 'archived')`,
      [tenantId, survivor.scopeId, survivor.factId],
    )
    // Earlier independently supported versions retain their search projections.
    await client.query(
      `WITH pending AS (
         SELECT tenant_id, namespace, fact_id, revision FROM memory.fact_versions
         WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3
           AND (retention_status = 'purged' OR (recorded_to IS NULL AND epistemic_status = 'pending_revalidation'))
       ), documents AS (
         DELETE FROM memory.search_documents sd USING pending f
         WHERE sd.tenant_id = f.tenant_id AND sd.scope_id = f.namespace
           AND sd.object_type = 'fact' AND sd.object_id = f.fact_id AND sd.object_revision = f.revision
       )
       DELETE FROM memory.embedding_records er USING pending f
       WHERE er.tenant_id = f.tenant_id AND er.namespace = f.namespace
         AND er.object_type = 'fact' AND er.object_id = f.fact_id AND er.object_revision = f.revision`,
      [tenantId, survivor.scopeId, survivor.factId],
    )
    await enqueueJobInTx(client, tenantId, {
      scopeId: survivor.scopeId,
      jobType: 'fact_revalidation_after_deletion',
      idempotencyKey: `revalidate_survivor:${survivor.factId}:${Date.now().toString(36)}`,
      payload: {
        factId: survivor.factId,
        reason: 'upstream_source_deleted_with_surviving_independent_evidence',
      },
      priority: 10,
    })
    revalidatedFactIds.push(survivor.factId)
  }

  // A fact that lost to a purged one repeats its statement. The empty mark stays, so restoring the fact still brings its
  // sources back.
  await client.query(
    `UPDATE memory.fact_versions f
     SET qualifiers = CASE WHEN f.retention_status = 'purged' THEN '{}'::jsonb ELSE jsonb_set(f.qualifiers, ARRAY[$4::text], '""'::jsonb) END
     WHERE f.tenant_id = $1 AND f.namespace = ANY($2::text[]) AND f.qualifiers <> '{}'::jsonb
       AND (f.retention_status = 'purged' OR (f.qualifiers->>$4::text = ANY($3::text[]) AND NOT EXISTS (
         SELECT 1 FROM memory.fact_versions kept
         WHERE kept.tenant_id = f.tenant_id AND kept.namespace = f.namespace AND kept.retention_status <> 'purged'
           AND kept.statement = f.qualifiers->>$4::text)))`,
    [tenantId, [...scopeIds], affectedStatements, LOST_TO_QUALIFIER],
  )

  return {
    purgedCounts,
    revalidatedFactIds,
    observationIds: [...closureObs],
    episodeIds: [...closureEp],
    factIds: [...purgedFacts],
    relationEdgeIds: purgedRelationEdgeIds,
  }
}

/**
 * Repository implementing Stage 8 authorized deletion closure (`D_closure`), exclusive
 * `scope_state FOR UPDATE` serialization against consolidation and reads, survivor
 * revalidation, and external tombstone ledger export/replay (Sections 18.4, 19.5, 22.4).
 */
export class DeletionRepository {
  readonly #conn: PgConnectionManager

  /**
   * Create a deletion repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   */
  constructor(conn: PgConnectionManager) {
    this.#conn = conn
  }

  /**
   * Execute authorized deletion strictly obeying canonical lock ordering (Section 19.5):
   * 1. Lock sorted `scope_state` control rows `FOR UPDATE` (serializes against consolidation & read gate!).
   * 2. Bump `deletion_epoch = deletion_epoch + 1` and raise temporary `read_barrier_until`.
   * 3. Cancel in-flight pending/running jobs on the affected scopes (`scope_state` -> `jobs` lock order!).
   * 4. Insert tombstones, outbox events, namespace change log, and receipt.
   * 5. Unless `stopAfterTombstonePhase` is set (for testing active read barriers), run recursive
   *    fixed-point `D_closure` purge + survivor revalidation and lift `read_barrier_until`.
   * @param ctx - Authenticated tenant context.
   * @param input - Authorized deletion targets and options.
   * @returns Auditable deletion receipt.
   */
  async executeDeletion(
    ctx: TenantContext,
    input: ExecuteDeletionInput,
  ): Promise<DeletionClosureReceipt> {
    if (input.targets.length === 0) {
      throw new ValidationError('Deletion requires at least one explicit target')
    }
    const sortedScopes = sortUniqueIds(input.targets.map(t => t.scopeId))
    const barrierMs = input.barrierDurationMs ?? 60_000
    const reason = input.reason ?? 'user_requested'

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      // Idempotency check by authorizedRequestId.
      const existingRes = await client.query<DeletionReceiptRow>(
        `SELECT * FROM memory.deletion_receipts
         WHERE tenant_id = $1 AND authorized_request_id = $2`,
        [ctx.tenantId, input.authorizedRequestId],
      )
      if (existingRes.rows[0] !== undefined) {
        return mapReceiptRow(existingRes.rows[0])
      }

      // Lock Order Step 1: Exclusive FOR UPDATE on sorted scope_state rows!
      await lockScopeStates(client, ctx.tenantId, sortedScopes, 'update')

      // Bump deletion_epoch and raise read barrier on every affected scope.
      const epochRes = await client.query<{ scope_id: string; deletion_epoch: string }>(
        `UPDATE memory.scope_state
         SET deletion_epoch = deletion_epoch + 1,
             read_barrier_until = clock_timestamp() + ($3::double precision * interval '1 millisecond'),
             updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND scope_id = ANY($2::text[])
         RETURNING scope_id, deletion_epoch`,
        [ctx.tenantId, sortedScopes, barrierMs],
      )
      const deletionEpochs: Record<string, number> = {}
      for (const row of epochRes.rows) {
        deletionEpochs[row.scope_id] = parsePgInt(row.deletion_epoch)
      }
      await input.hooks?.afterScopeLock?.()

      // Lock Order Step 2: Cancel in-flight jobs on affected scopes in sorted job_id order.
      const cancelledJobsRes = await client.query<{ job_id: string }>(
        `WITH doomed AS (
           SELECT tenant_id, job_id
           FROM memory.jobs
           WHERE tenant_id = $1
             AND scope_id = ANY($2::text[])
             AND status IN ('pending', 'retry', 'running')
             AND job_type NOT IN ('fact_revalidation_after_deletion')
           ORDER BY job_id ASC
           FOR UPDATE
         )
         UPDATE memory.jobs AS j
         SET status = 'cancelled',
             leased_until = NULL,
             fence = j.fence + 1,
             last_error = 'cancelled_by_deletion',
             updated_at = clock_timestamp()
         FROM doomed AS d
         WHERE j.tenant_id = d.tenant_id AND j.job_id = d.job_id
         RETURNING j.job_id`,
        [ctx.tenantId, sortedScopes],
      )
      const cancelledJobIds = cancelledJobsRes.rows.map(r => r.job_id)
      await input.hooks?.afterJobLock?.()

      // Insert tombstones, namespace_change_log, and outbox entries.
      const tombstoneIds: string[] = []
      for (const target of input.targets) {
        const tombstoneId = mintId('tomb')
        const epoch = deletionEpochs[target.scopeId] ?? 1
        await client.query(
          `INSERT INTO memory.tombstones (
             tenant_id, tombstone_id, scope_id, target_type, target_id,
             target_revision, deletion_epoch, authorized_request_id, reason
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            ctx.tenantId,
            tombstoneId,
            target.scopeId,
            target.targetType,
            target.targetId,
            target.targetRevision ?? null,
            epoch,
            input.authorizedRequestId,
            reason,
          ],
        )
        tombstoneIds.push(tombstoneId)

        const logPos = await appendNamespaceChangeLog(client, {
          tenantId: ctx.tenantId,
          scopeId: target.scopeId,
          eventType: 'tombstone_committed',
          objectType: target.targetType,
          objectId: target.targetId,
          objectRevision: target.targetRevision ?? 1,
          payload: { tombstoneId, deletionEpoch: epoch, authorizedRequestId: input.authorizedRequestId },
        })

        await client.query(
          `INSERT INTO memory.outbox (
             tenant_id, event_id, scope_id, object_type, object_id, object_revision,
             event_type, payload, namespace_position
           )
           VALUES ($1, $2, $3, $4, $5, $6, 'deletion_tombstoned', $7::jsonb, $8)`,
          [
            ctx.tenantId,
            mintId('out'),
            target.scopeId,
            target.targetType,
            target.targetId,
            target.targetRevision ?? 1,
            JSON.stringify({ tombstoneId, deletionEpoch: epoch }),
            logPos,
          ],
        )
      }

      const retiredClosures = await applyFactClosureFences(client, ctx.tenantId, sortedScopes, tombstoneIds)
      let status: DeletionReceiptRecord['status'] = 'tombstoned'
      const closureCounts: Record<string, number> = retiredClosures === 0 ? {} : { factClosureVersions: retiredClosures }
      let purgedCounts = closureCounts
      let revalidatedFactIds: string[] = []
      let closureObservationIds: string[] = []
      let closureEpisodeIds: string[] = []
      let closureFactIds: string[] = []
      let closureRelationEdgeIds: string[] = []
      let completedAt: Date | null = null

      if (!input.stopAfterTombstonePhase) {
        const closure = await propagateClosureInTx(client, ctx.tenantId, sortedScopes, tombstoneIds)
        purgedCounts = { ...closure.purgedCounts, ...closureCounts }
        revalidatedFactIds = closure.revalidatedFactIds
        closureObservationIds = closure.observationIds
        closureEpisodeIds = closure.episodeIds
        closureFactIds = closure.factIds
        closureRelationEdgeIds = closure.relationEdgeIds
        status = revalidatedFactIds.length > 0 ? 'completed_with_survivors' : 'completed'

        // Lift temporary read barriers only on scopes with no other unfinalized Phase-1 deletion.
        await client.query(
          `UPDATE memory.scope_state s
           SET read_barrier_until = NULL, updated_at = clock_timestamp()
           WHERE s.tenant_id = $1 AND s.scope_id = ANY($2::text[])
             AND NOT EXISTS (
               SELECT 1 FROM memory.deletion_receipts r
               WHERE r.tenant_id = s.tenant_id AND r.status = 'tombstoned' AND s.scope_id = ANY(r.scope_ids)
             )`,
          [ctx.tenantId, sortedScopes],
        )
        const nowRes = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now')
        completedAt = nowRes.rows[0]?.now ?? new Date()
      } else {
        await pruneWorkingStatesInTx(client, ctx.tenantId, sortedScopes)
      }

      const receiptId = mintId('del')
      const receiptRes = await client.query<DeletionReceiptRow>(
        `INSERT INTO memory.deletion_receipts (
           tenant_id, receipt_id, authorized_request_id, scope_ids, tombstone_ids,
           closure_observation_ids, closure_episode_ids, closure_fact_ids, closure_relation_edge_ids, cancelled_job_ids,
           deletion_epochs, status, purged_counts, revalidated_fact_ids,
           backup_retention_notice, external_control_boundary_notice, completed_at
         )
         VALUES (
           $1, $2, $3, $4::text[], $5::text[],
           $6::text[], $7::text[], $8::text[], $9::text[], $10::text[],
           $11::jsonb, $12, $13::jsonb, $14::text[], $15, $16, $17
         )
         RETURNING *`,
        [
          ctx.tenantId,
          receiptId,
          input.authorizedRequestId,
          sortedScopes,
          tombstoneIds,
          closureObservationIds,
          closureEpisodeIds,
          closureFactIds,
          closureRelationEdgeIds,
          cancelledJobIds,
          JSON.stringify(deletionEpochs),
          status,
          JSON.stringify(purgedCounts),
          revalidatedFactIds,
          DEFAULT_BACKUP_NOTICE,
          DEFAULT_EXTERNAL_BOUNDARY_NOTICE,
          completedAt,
        ],
      )

      await input.hooks?.beforeCommit?.()

      const row = receiptRes.rows[0]
      if (row === undefined) {
        throw new ValidationError('Failed to persist deletion receipt')
      }
      return {
        ...mapReceiptRow(row),
        closureObservationIds,
        closureEpisodeIds,
        closureFactIds,
        closureRelationEdgeIds,
        cancelledJobIds,
      }
    })
  }

  /**
   * Complete Phase 2 closure propagation and lift read barriers for a previously tombstoned deletion.
   * @param ctx - Authenticated tenant context.
   * @param receiptId - Deletion receipt identifier from Phase 1.
   * @returns Updated completed deletion receipt.
   */
  async finalizeDeletionClosure(
    ctx: TenantContext,
    receiptId: string,
  ): Promise<DeletionClosureReceipt> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const existingRes = await client.query<DeletionReceiptRow>(
        `SELECT * FROM memory.deletion_receipts
         WHERE tenant_id = $1 AND receipt_id = $2
         FOR UPDATE`,
        [ctx.tenantId, receiptId],
      )
      const existing = existingRes.rows[0]
      if (existing === undefined) {
        throw new ValidationError(`Deletion receipt '${receiptId}' not found`)
      }
      if (existing.status !== 'tombstoned') {
        return mapReceiptRow(existing)
      }
      const sortedScopes = sortUniqueIds(existing.scope_ids)
      await lockScopeStates(client, ctx.tenantId, sortedScopes, 'update')
      const closure = await propagateClosureInTx(client, ctx.tenantId, sortedScopes, existing.tombstone_ids)
      const status: DeletionReceiptRecord['status'] =
        closure.revalidatedFactIds.length > 0 ? 'completed_with_survivors' : 'completed'

      await client.query(
        `UPDATE memory.scope_state s
         SET read_barrier_until = NULL, updated_at = clock_timestamp()
         WHERE s.tenant_id = $1 AND s.scope_id = ANY($2::text[])
           AND NOT EXISTS (
             SELECT 1 FROM memory.deletion_receipts r
             WHERE r.tenant_id = s.tenant_id AND r.status = 'tombstoned'
               AND r.receipt_id <> $3 AND s.scope_id = ANY(r.scope_ids)
           )`,
        [ctx.tenantId, sortedScopes, receiptId],
      )

      const updatedRes = await client.query<DeletionReceiptRow>(
        `UPDATE memory.deletion_receipts
         SET status = $3,
             purged_counts = $4::jsonb,
             revalidated_fact_ids = $5::text[],
             closure_observation_ids = $6::text[],
             closure_episode_ids = $7::text[],
             closure_fact_ids = $8::text[],
             closure_relation_edge_ids = $9::text[],
             completed_at = clock_timestamp()
         WHERE tenant_id = $1 AND receipt_id = $2
         RETURNING *`,
        [
          ctx.tenantId,
          receiptId,
          status,
          JSON.stringify({ ...existing.purged_counts, ...closure.purgedCounts }),
          closure.revalidatedFactIds,
          closure.observationIds,
          closure.episodeIds,
          closure.factIds,
          closure.relationEdgeIds,
        ],
      )
      const row = updatedRes.rows[0]
      if (row === undefined) {
        throw new ValidationError('Failed to update deletion receipt')
      }
      return mapReceiptRow(row)
    })
  }

  /**
   * Export durable tombstones for a tenant so they can be stored externally alongside backups.
   * @param ctx - Authenticated tenant context.
   * @returns Ordered durable tombstone entries.
   */
  async exportTombstones(ctx: TenantContext): Promise<DurableTombstoneEntry[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        tenant_id: string
        tombstone_id: string
        scope_id: string
        target_type: DurableTombstoneEntry['targetType']
        target_id: string
        target_revision: string | null
        deletion_epoch: string
        authorized_request_id: string
        reason: string
        deleted_at: Date
        closure_fences: readonly FactClosureFence[]
      }>(
        `SELECT tenant_id, tombstone_id, scope_id, target_type, target_id,
                target_revision, deletion_epoch, authorized_request_id, reason, deleted_at, closure_fences
         FROM memory.tombstones
         WHERE tenant_id = $1
         UNION ALL
         SELECT tenant_id, tombstone_id, scope_id, target_type, target_id,
                NULL::bigint AS target_revision, deletion_epoch, authorized_request_id, reason, deleted_at,
                closure_fences
         FROM memory.layer0_tombstones
         WHERE tenant_id = $1
         UNION ALL
         SELECT tenant_id, tombstone_id, scope_id, target_type, target_id,
                NULL::bigint AS target_revision, deletion_epoch, authorized_request_id, reason, deleted_at,
                '[]'::jsonb AS closure_fences
         FROM memory.v3_tombstones
         WHERE tenant_id = $1
         UNION ALL
         SELECT tenant_id, tombstone_id, scope_id, target_type, target_id,
                target_revision, deletion_epoch, 'v9_closure'::text AS authorized_request_id,
                'v9_closure'::text AS reason, deleted_at, '[]'::jsonb AS closure_fences
         FROM memory.v9_tombstones
         WHERE tenant_id = $1
         ORDER BY deleted_at ASC, tombstone_id ASC`,
        [ctx.tenantId],
      )
      return res.rows.map(r => ({
        tenantId: r.tenant_id,
        tombstoneId: r.tombstone_id,
        scopeId: r.scope_id,
        targetType: r.target_type,
        targetId: r.target_id,
        targetRevision: r.target_revision !== null ? parsePgInt(r.target_revision) : null,
        deletionEpoch: parsePgInt(r.deletion_epoch),
        authorizedRequestId: r.authorized_request_id,
        reason: r.reason,
        deletedAt: r.deleted_at.toISOString(),
        ...(r.closure_fences.length === 0 ? {} : { closureFences: r.closure_fences }),
      }))
    })
  }

  /**
   * Replay an external tombstone ledger after restoring an older database snapshot,
   * re-applying `D_closure` and resetting projection offsets so deleted memories can NEVER
   * resurrect after backup restore (Sections 18.4 & 22.4).
   * @param ctx - Authenticated tenant context.
   * @param entries - Durable tombstone entries exported after the snapshot was taken.
   * @returns Replay summary with purged counts and affected scopes.
   */
  async replayExternalTombstones(
    ctx: TenantContext,
    entries: readonly DurableTombstoneEntry[],
  ): Promise<{
    readonly replayedCount: number
    readonly purgedCounts: Readonly<Record<string, number>>
    readonly revalidatedFactIds: readonly string[]
  }> {
    const tenantEntries = entries.filter(e => e.tenantId === ctx.tenantId)
    if (tenantEntries.length === 0) {
      return { replayedCount: 0, purgedCounts: {}, revalidatedFactIds: [] }
    }
    const sortedScopes = sortUniqueIds(tenantEntries.map(e => e.scopeId))

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      await lockScopeStates(client, ctx.tenantId, sortedScopes, 'update')

      // Raise temporary read barrier during replay.
      await client.query(
        `UPDATE memory.scope_state
         SET read_barrier_until = clock_timestamp() + interval '5 minutes',
             updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND scope_id = ANY($2::text[])`,
        [ctx.tenantId, sortedScopes],
      )

      for (const e of tenantEntries) {
        if (e.targetType === 'passage' || e.targetType === 'trajectory') {
          await client.query(
            `INSERT INTO memory.layer0_tombstones (
               tenant_id, tombstone_id, scope_id, target_type, target_id,
               deletion_epoch, authorized_request_id, reason, deleted_at, closure_fences
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
             ON CONFLICT (tenant_id, tombstone_id) DO UPDATE
             SET closure_fences = COALESCE((
               SELECT jsonb_agg(DISTINCT fence)
               FROM jsonb_array_elements(memory.layer0_tombstones.closure_fences || excluded.closure_fences) AS entry(fence)
             ), '[]'::jsonb)
             WHERE memory.layer0_tombstones.scope_id = excluded.scope_id
               AND memory.layer0_tombstones.target_type = excluded.target_type
               AND memory.layer0_tombstones.target_id = excluded.target_id`,
            [
              ctx.tenantId,
              e.tombstoneId,
              e.scopeId,
              e.targetType,
              e.targetId,
              e.deletionEpoch,
              e.authorizedRequestId,
              e.reason,
              new Date(e.deletedAt),
              JSON.stringify(e.closureFences ?? []),
            ],
          )
        } else if (e.targetType === 'memcell' || e.targetType === 'mental_model') {
          await client.query(
            `INSERT INTO memory.v3_tombstones (
               tenant_id, tombstone_id, scope_id, target_type, target_id,
               deletion_epoch, authorized_request_id, reason, deleted_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (tenant_id, tombstone_id) DO NOTHING`,
            [
              ctx.tenantId,
              e.tombstoneId,
              e.scopeId,
              e.targetType,
              e.targetId,
              e.deletionEpoch,
              e.authorizedRequestId,
              e.reason,
              new Date(e.deletedAt),
            ],
          )
        } else if (e.targetType === 'v9_episode' || e.targetType === 'v9_synthesis') {
          await client.query(
            `INSERT INTO memory.v9_tombstones (
               tenant_id, tombstone_id, scope_id, target_type, target_id, target_revision,
               deletion_epoch, deleted_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (tenant_id, tombstone_id) DO NOTHING`,
            [
              ctx.tenantId,
              e.tombstoneId,
              e.scopeId,
              e.targetType,
              e.targetId,
              e.targetType === 'v9_synthesis' ? (e.targetRevision ?? null) : null,
              e.deletionEpoch,
              new Date(e.deletedAt),
            ],
          )
        } else {
          await client.query(
            `INSERT INTO memory.tombstones (
               tenant_id, tombstone_id, scope_id, target_type, target_id,
               target_revision, deletion_epoch, authorized_request_id, reason, deleted_at, closure_fences
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
             ON CONFLICT (tenant_id, tombstone_id) DO UPDATE
             SET closure_fences = COALESCE((
               SELECT jsonb_agg(DISTINCT fence)
               FROM jsonb_array_elements(memory.tombstones.closure_fences || excluded.closure_fences) AS entry(fence)
             ), '[]'::jsonb)
             WHERE memory.tombstones.scope_id = excluded.scope_id
               AND memory.tombstones.target_type = excluded.target_type
               AND memory.tombstones.target_id = excluded.target_id`,
            [
              ctx.tenantId,
              e.tombstoneId,
              e.scopeId,
              e.targetType,
              e.targetId,
              e.targetRevision,
              e.deletionEpoch,
              e.authorizedRequestId,
              e.reason,
              new Date(e.deletedAt),
              JSON.stringify(e.closureFences ?? []),
            ],
          )
        }
        await client.query(
          `UPDATE memory.scope_state
           SET deletion_epoch = GREATEST(deletion_epoch, $3) + 1,
               updated_at = clock_timestamp()
           WHERE tenant_id = $1 AND scope_id = $2`,
          [ctx.tenantId, e.scopeId, e.deletionEpoch],
        )
      }

      const tombstoneIds = tenantEntries.map(entry => entry.tombstoneId)
      const retiredClosures = await applyFactClosureFences(client, ctx.tenantId, sortedScopes, tombstoneIds)
      const closure = await propagateClosureInTx(client, ctx.tenantId, sortedScopes)

      // Reset projection offsets on affected scopes so projections rebuild from post-replay state.
      await client.query(
        `UPDATE memory.projection_offsets
         SET contiguous_position = 0,
             completed_positions = '{}'::bigint[],
             failed_positions = '{}'::bigint[],
             last_error = 'reset_after_tombstone_replay',
             updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND scope_id = ANY($2::text[])`,
        [ctx.tenantId, sortedScopes],
      )

      // Lift barriers now that replay and closure purge are complete.
      await client.query(
        `UPDATE memory.scope_state
         SET read_barrier_until = NULL, updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND scope_id = ANY($2::text[])`,
        [ctx.tenantId, sortedScopes],
      )

      return {
        replayedCount: tenantEntries.length,
        purgedCounts: retiredClosures === 0 ? closure.purgedCounts : { ...closure.purgedCounts, factClosureVersions: retiredClosures },
        revalidatedFactIds: closure.revalidatedFactIds,
      }
    })
  }
}
