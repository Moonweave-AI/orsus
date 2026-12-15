/** Final Read Linearization Gate transaction and exposure receipt repository (Sections 16, 19.5, 25.10). */

import type { PoolClient } from 'pg'
import {
  lockScopeStates,
  PgConnectionManager,
  sortUniqueIds,
} from '../connection.ts'
import { AuthorizationError, ConflictError, ValidationError } from '../errors.ts'
import { mintId } from '../hashing.ts'
import type {
  ContextPackExposureReceipt,
  ContextPackReader,
  MemoryObjectType,
  ReadGateCandidate,
  ReadLinearizationReceipt,
  ReadLinearizationRequest,
  TenantContext,
} from '../types.ts'
import { findLiveV9NodesInTx } from './v9-unified-cls.ts'

interface CoreCandidateState {
  readonly ordinal: number
  readonly stored_scope: string | null
  readonly reason: string | null
}

async function loadCoreCandidateStates(
  client: PoolClient,
  tenantId: string,
  candidates: readonly ReadGateCandidate[],
  authorizedScopes: ReadonlySet<string>,
): Promise<ReadonlyMap<number, CoreCandidateState>> {
  const requested = candidates.flatMap((candidate, ordinal) => authorizedScopes.has(candidate.scopeId) ? [{
    ordinal,
    object_type: candidate.objectType,
    object_id: candidate.objectId,
    revision: candidate.objectRevision,
    scope_id: candidate.scopeId,
    lineage: candidate.lineageSources?.map(source => ({ object_type: source.objectType, object_id: source.objectId })) ?? [],
  }] : [])
  if (requested.length === 0) return new Map()
  const { rows } = await client.query<CoreCandidateState>(
    `WITH RECURSIVE candidates AS (
       SELECT * FROM jsonb_to_recordset($2::jsonb)
       AS input(ordinal integer, object_type text, object_id text, revision bigint, scope_id text, lineage jsonb)
     ), versions AS (
       SELECT c.*, v.scope_id AS stored_scope, v.retention_status AS version_status,
              f.fact_id, f.retention_status AS fact_status, f.epistemic_status, f.source_refs
       FROM candidates c
       LEFT JOIN memory.memory_object_versions v
         ON v.tenant_id = $1 AND v.object_type = c.object_type AND v.object_id = c.object_id
         AND v.object_revision = c.revision
       LEFT JOIN memory.fact_versions f
         ON c.object_type = 'fact' AND f.tenant_id = $1 AND f.fact_id = c.object_id AND f.revision = c.revision
     ), ancestors(ordinal, object_type, object_id, revision) AS (
       SELECT ordinal, object_type, object_id, revision FROM versions
       WHERE stored_scope = scope_id AND version_status NOT IN ('tombstoned', 'purged')
       UNION
       SELECT a.ordinal, e.parent_type, e.parent_id, e.parent_revision
       FROM ancestors a
       JOIN memory.evidence_edges e ON e.tenant_id = $1 AND e.child_type = a.object_type
         AND e.child_id = a.object_id AND e.child_revision = a.revision
     ), lineage AS (
       SELECT ordinal, object_type, object_id FROM ancestors
       UNION ALL
       SELECT v.ordinal, 'observation', ids.id
       FROM versions v, jsonb_array_elements(v.source_refs) src(ref)
       CROSS JOIN LATERAL (VALUES (src.ref->>'observationId'), (src.ref->>'originalSourceId')) ids(id)
       WHERE ids.id IS NOT NULL
       UNION ALL
       SELECT c.ordinal, source.object_type, source.object_id
       FROM candidates c, jsonb_to_recordset(c.lineage) AS source(object_type text, object_id text)
     ), revoked AS (
       SELECT DISTINCT l.ordinal
       FROM lineage l JOIN memory.tombstones t
         ON t.tenant_id = $1 AND t.target_type = l.object_type AND t.target_id = l.object_id
     )
     SELECT v.ordinal, v.stored_scope,
       CASE
         WHEN v.stored_scope IS NULL THEN 'missing_version'
         WHEN v.stored_scope <> v.scope_id THEN 'scope_mismatch'
         WHEN v.version_status IN ('tombstoned', 'purged') THEN 'retention_' || v.version_status
         WHEN r.ordinal IS NOT NULL OR EXISTS (
           SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND t.target_type = 'scope' AND t.scope_id = v.scope_id
         ) THEN 'lineage_tombstoned'
         WHEN v.object_type = 'fact' AND v.fact_id IS NULL THEN 'missing_fact'
         WHEN v.fact_status IN ('tombstoned', 'purged') THEN 'fact_' || v.fact_status
         WHEN v.epistemic_status IN ('invalidated', 'pending_revalidation') THEN 'fact_' || v.epistemic_status
       END AS reason
     FROM versions v LEFT JOIN revoked r USING (ordinal)`,
    [tenantId, JSON.stringify(requested)],
  )
  return new Map(rows.map(row => [row.ordinal, row]))
}

async function findLiveMentalModels(
  client: PoolClient,
  tenantId: string,
  candidates: NonNullable<ReadLinearizationRequest['mentalModels']>,
  scopes: readonly string[],
): Promise<ReadonlySet<string>> {
  if (candidates.length === 0 || scopes.length === 0) return new Set()
  const { rows } = await client.query<{ candidate_key: string }>(
    `SELECT requested.candidate_key
     FROM unnest($2::text[], $3::text[], $4::text[], $5::integer[])
       AS requested(candidate_key, model_id, scope_id, revision)
     JOIN memory.mental_models mm
       ON mm.tenant_id = $1 AND mm.model_id = requested.model_id
       AND (requested.scope_id IS NULL OR mm.namespace = requested.scope_id)
     WHERE mm.retention_status = 'active'
       AND mm.namespace = ANY($6::text[])
       AND (requested.revision IS NULL OR mm.version = requested.revision)
       AND NOT EXISTS (
         SELECT 1 FROM memory.v3_tombstones vt WHERE vt.tenant_id = $1
           AND ((vt.target_type = 'mental_model' AND vt.target_id = mm.model_id)
             OR (vt.target_type = 'memcell' AND vt.target_id = ANY(mm.source_memcell_ids)))
       )
       AND NOT EXISTS (
         SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1
           AND ((t.target_type = 'observation' AND t.target_id = ANY(mm.source_observation_ids))
             OR (t.target_type = 'fact' AND t.target_id = ANY(mm.source_fact_ids))
             OR (t.target_type = 'scope' AND t.scope_id = mm.namespace))
       )`,
    [
      tenantId,
      candidates.map(candidate => candidate.key),
      candidates.map(candidate => candidate.modelId),
      candidates.map(candidate => candidate.scopeId ?? null),
      candidates.map(candidate => candidate.requiredRevision ?? null),
      scopes,
    ],
  )
  return new Set(rows.map(row => row.candidate_key))
}

async function findLiveDerivedObjects(
  client: PoolClient,
  tenantId: string,
  candidates: NonNullable<ReadLinearizationRequest['derivedObjects']>,
  scopes: readonly string[],
  cutoff: string | undefined,
): Promise<ReadonlySet<string>> {
  if (candidates.length === 0 || scopes.length === 0) return new Set()
  const { rows } = await client.query<{ key: string }>(
    `WITH requested AS (
       SELECT * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS r(key, object_type, object_id, scope_id)
     ), retained AS (
       SELECT r.key, p.namespace, ARRAY[p.observation_id] AS source_ids, NULL::text AS episode_id
       FROM requested r JOIN memory.raw_passages p ON
         p.tenant_id = $1 AND r.object_type = 'passage' AND p.passage_id = r.object_id
       WHERE p.retention_status = 'active' AND ($7::timestamptz IS NULL OR p.recorded_at <= $7)
         AND (r.scope_id IS NULL OR r.scope_id = p.namespace)
         AND NOT EXISTS (
           SELECT 1 FROM memory.layer0_tombstones t
           WHERE t.tenant_id = $1 AND t.target_type = 'passage' AND t.target_id = p.passage_id
         )
       UNION ALL
       SELECT r.key, tr.namespace, ARRAY[tr.observation_id], tr.episode_id
       FROM requested r JOIN memory.trajectories tr ON
         tr.tenant_id = $1 AND r.object_type = 'trajectory' AND tr.trajectory_id = r.object_id
       WHERE tr.retention_status = 'active' AND ($7::timestamptz IS NULL OR tr.recorded_at <= $7)
         AND (r.scope_id IS NULL OR r.scope_id = tr.namespace)
         AND NOT EXISTS (
           SELECT 1 FROM memory.layer0_tombstones t
           WHERE t.tenant_id = $1 AND t.target_type = 'trajectory' AND t.target_id = tr.trajectory_id
         )
       UNION ALL
       SELECT r.key, mc.namespace, mc.observation_ids, NULL
       FROM requested r JOIN memory.memcells mc ON
         mc.tenant_id = $1 AND r.object_type = 'memcell' AND mc.memcell_id = r.object_id
       WHERE mc.retention_status = 'active' AND ($7::timestamptz IS NULL OR mc.created_at <= $7)
         AND (r.scope_id IS NULL OR r.scope_id = mc.namespace)
         AND NOT EXISTS (
           SELECT 1 FROM memory.v3_tombstones t
           WHERE t.tenant_id = $1 AND t.target_type = 'memcell' AND t.target_id = mc.memcell_id
         )
     )
     SELECT item.key FROM retained item
     WHERE item.namespace = ANY($6::text[])
       AND NOT EXISTS (
         SELECT 1 FROM memory.tombstones t
         WHERE t.tenant_id = $1
           AND (
             (t.target_type = 'observation' AND t.target_id = ANY(item.source_ids))
             OR (t.target_type = 'episode' AND t.target_id = item.episode_id)
             OR (t.target_type = 'scope' AND t.scope_id = item.namespace)
           )
       )`,
    [
      tenantId,
      candidates.map(candidate => candidate.key),
      candidates.map(candidate => candidate.objectType),
      candidates.map(candidate => candidate.objectId),
      candidates.map(candidate => candidate.scopeId ?? null),
      scopes,
      cutoff ?? null,
    ],
  )
  return new Set(rows.map(row => row.key))
}

function coreVersionId(candidate: Pick<ReadGateCandidate, 'objectType' | 'objectId' | 'objectRevision'>): string {
  const { objectType, objectId, objectRevision } = candidate
  const prefix = objectType === 'episode' ? 'E' : objectType === 'procedure' ? 'P' : objectType === 'observation' ? 'O' : 'F'
  return `${prefix}:${objectId}:v${String(objectRevision)}`
}

/**
 * Implements the Final Read Linearization Gate (Sections 19.5 & 25.10): acquires `FOR SHARE`
 * on sorted `scope_state` control rows, verifies read barriers, ACL versions, `deletion_epoch`,
 * live object versions, and lineage tombstones, then writes retrieval, exposure, and Context Pack rows,
 * and defines the exact read linearization point.
 */
export class ReadGateRepository {
  readonly #conn: PgConnectionManager

  /**
   * Create a read-gate repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   */
  constructor(conn: PgConnectionManager) {
    this.#conn = conn
  }

  /**
   * Execute the Final Read Linearization Gate transaction. Any candidate invalidated during
   * retrieval/rendering is removed from `acceptedPresented`; if it covered a mandatory evidence
   * slot, that slot is surfaced in `unresolvedGaps`.
   * @param ctx - Authenticated tenant context.
   * @param request - Rendered candidate set and snapshot metadata to linearize.
   * @returns Linearization receipt with accepted items, filtered-out reasons, and scope epochs.
   */
  async linearizeRead(
    ctx: TenantContext,
    request: ReadLinearizationRequest,
  ): Promise<ReadLinearizationReceipt> {
    const sortedScopes = sortUniqueIds(request.scopeSet)
    if (sortedScopes.length === 0) {
      throw new ValidationError('linearizeRead requires at least one authorized scope')
    }
    const authorizedSet = new Set(sortedScopes)
    const pack = request.contextPack
    const allowedScopes = ctx.scopeSet === undefined ? undefined : new Set(ctx.scopeSet)
    if (pack !== undefined && (!authorizedSet.has(pack.reader.primaryScopeId)
      || (allowedScopes !== undefined && sortedScopes.some(scope => !allowedScopes.has(scope))))) {
      throw new AuthorizationError('Context Pack scopes must be authorized for this read')
    }

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      // Lock all scope_state rows FOR SHARE in canonical sorted order.
      const lockedScopes = await lockScopeStates(client, ctx.tenantId, sortedScopes, 'share')
      await request.hooks?.afterScopeLock?.()
      const proofScopes = sortUniqueIds(request.candidates.flatMap(candidate =>
        candidate.proofLogPosition === undefined || !authorizedSet.has(candidate.scopeId) ? [] : [candidate.scopeId],
      ))
      const proofPositions = new Map<string, number>()
      if (proofScopes.length > 0) {
        const positions = await client.query<{ scope_id: string; next_position: string }>(
          `SELECT scope_id, next_position FROM memory.namespace_log_counters
           WHERE tenant_id = $1 AND scope_id = ANY($2::text[])
           ORDER BY scope_id FOR SHARE`,
          [ctx.tenantId, proofScopes],
        )
        for (const row of positions.rows) proofPositions.set(row.scope_id, Number(row.next_position))
      }

      const clockRes = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now')
      const linearizedAt = clockRes.rows[0]?.now ?? new Date()

      const scopeEpochs: Record<string, number> = {}
      const barrieredScopes = new Set<string>()
      const epochChangedScopes = new Set<string>()
      const aclChangedScopes = new Set<string>()

      for (const scope of lockedScopes) {
        scopeEpochs[scope.scopeId] = scope.deletionEpoch
        if (scope.readBarrierUntil !== null && scope.readBarrierUntil.getTime() > linearizedAt.getTime()) {
          barrieredScopes.add(scope.scopeId)
        }
        const expectedEpoch = request.expectedScopeEpochs?.[scope.scopeId]
        if (expectedEpoch !== undefined && scope.deletionEpoch !== expectedEpoch) {
          epochChangedScopes.add(scope.scopeId)
        }
        const expectedAcl = request.expectedAclVersions?.[scope.scopeId]
        if (expectedAcl !== undefined && scope.aclVersion !== expectedAcl) {
          aclChangedScopes.add(scope.scopeId)
        }
      }

      const mentalModels = request.mentalModels ?? []
      const eligibleDerivedScopes = sortedScopes.filter(scope =>
        !barrieredScopes.has(scope) && !aclChangedScopes.has(scope) && !epochChangedScopes.has(scope),
      )
      const liveMentalModelKeys = await findLiveMentalModels(client, ctx.tenantId, mentalModels, eligibleDerivedScopes)
      const derivedObjects = request.derivedObjects ?? []
      const liveDerivedKeys = await findLiveDerivedObjects(
        client, ctx.tenantId, derivedObjects, eligibleDerivedScopes, request.derivedRecordedBefore,
      )
      const v9Nodes = request.v9Nodes ?? []
      const liveV9Keys = await findLiveV9NodesInTx(client, ctx.tenantId, v9Nodes, eligibleDerivedScopes)
      const rejectedModels = mentalModels.filter(candidate => !liveMentalModelKeys.has(candidate.key))
      const useFallback = request.completePresentationMissing === true
        || rejectedModels.some(candidate => candidate.requiredForCompletePresentation === true)
      const proposed = useFallback
        ? request.candidates.map(candidate => ({
          ...candidate,
          presented: candidate.presentedIfLogUnavailable === true,
          presentedTokens: candidate.presentedIfLogUnavailable === true ? candidate.presentedTokens : 0,
        }))
        : request.candidates

      const acceptedPresented: ReadGateCandidate[] = []
      const filteredOut: { readonly candidate: ReadGateCandidate; readonly reason: string }[] = []
      const unresolvedGaps: string[] = []

      const states = await loadCoreCandidateStates(client, ctx.tenantId, proposed, authorizedSet)
      const exposures = new Map<string, {
        object_type: MemoryObjectType
        object_id: string
        revision: number
        scope_id: string
        bm25_rank: number | null
        dense_rank: number | null
        rrf_rank: number | null
        rerank_rank: number | null
        rerank_score: number | null
        presented: boolean
        presented_tokens: number
        filtered_out_reason: string | null
      }>()
      for (const [ordinal, candidate] of proposed.entries()) {
        const state = states.get(ordinal)
        let failReason: string | null
        if (!authorizedSet.has(candidate.scopeId)) failReason = 'unauthorized_scope'
        else if (aclChangedScopes.has(candidate.scopeId)) failReason = 'acl_version_changed'
        else if (barrieredScopes.has(candidate.scopeId) && candidate.objectType !== 'observation') failReason = 'read_barrier_active'
        else if (candidate.proofLogPosition !== undefined
          && proofPositions.get(candidate.scopeId) !== candidate.proofLogPosition) failReason = 'fact_proof_snapshot_changed'
        else if (state === undefined) failReason = 'missing_version'
        else if (state.reason !== null) failReason = state.reason
        else if (epochChangedScopes.has(candidate.scopeId) && candidate.objectType !== 'observation') failReason = 'deletion_epoch_advanced'
        else failReason = null

        if (failReason !== null) {
          filteredOut.push({ candidate, reason: failReason })
          if (candidate.mandatoryEvidenceSlot !== undefined && candidate.mandatoryEvidenceSlot !== null) {
            unresolvedGaps.push(`${candidate.mandatoryEvidenceSlot}:${failReason}`)
          }
        } else if (candidate.presented) {
          acceptedPresented.push(candidate)
        }

        if (state?.stored_scope !== candidate.scopeId) continue
        const key = JSON.stringify([candidate.objectType, candidate.objectId, candidate.objectRevision])
        const existing = exposures.get(key)
        const presented = failReason === null && candidate.presented
        const wasPresented = existing?.presented === true || presented
        exposures.set(key, {
          ...(existing ?? {
            object_type: candidate.objectType,
            object_id: candidate.objectId,
            revision: candidate.objectRevision,
            scope_id: candidate.scopeId,
            bm25_rank: candidate.bm25Rank ?? null,
            dense_rank: candidate.denseRank ?? null,
            rrf_rank: candidate.rrfRank ?? null,
            rerank_rank: candidate.rerankRank ?? null,
            rerank_score: candidate.rerankScore ?? null,
          }),
          presented: wasPresented,
          presented_tokens: Math.max(existing?.presented_tokens ?? 0, presented ? candidate.presentedTokens : 0),
          filtered_out_reason: wasPresented ? null : failReason,
        })
      }

      // Persist retrieval_runs with linearized_scope_epochs & linearized_at.
      await client.query(
        `INSERT INTO memory.retrieval_runs (
           tenant_id, query_id, scope_set, raw_query, parsed_plan, policy_version,
           budget, watermarks, linearized_scope_epochs, linearized_at, unresolved_gaps, degraded
         )
         VALUES ($1, $2, $3::text[], $4, $5::jsonb, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11::jsonb, $12)
         ON CONFLICT (tenant_id, query_id) DO UPDATE SET
           linearized_scope_epochs = EXCLUDED.linearized_scope_epochs,
           linearized_at = EXCLUDED.linearized_at,
           unresolved_gaps = EXCLUDED.unresolved_gaps,
           degraded = EXCLUDED.degraded`,
        [
          ctx.tenantId,
          request.queryId,
          sortedScopes,
          request.rawQuery,
          JSON.stringify(request.parsedPlan),
          request.policyVersion,
          JSON.stringify(request.budget),
          JSON.stringify(request.watermarks ?? {}),
          JSON.stringify(scopeEpochs),
          linearizedAt,
          JSON.stringify(unresolvedGaps),
          request.degraded ?? barrieredScopes.size > 0,
        ],
      )

      const derivedPresented = derivedObjects.filter(candidate =>
        liveDerivedKeys.has(candidate.key) && (useFallback ? candidate.presentedIfLogUnavailable : candidate.presented),
      ).map(candidate => candidate.key)
      const modelsPresented = mentalModels.filter(candidate =>
        liveMentalModelKeys.has(candidate.key) && (useFallback ? candidate.presentedIfLogUnavailable : candidate.presented),
      ).map(candidate => candidate.key)
      const v9Presented = v9Nodes.filter(candidate =>
        liveV9Keys.has(candidate.key) && (useFallback ? candidate.presentedIfLogUnavailable : candidate.presented),
      ).map(candidate => candidate.key)
      let contextPack: ContextPackExposureReceipt | undefined
      if (pack !== undefined) {
        const retrieved = new Set(pack.retrievedIds)
        const presented = new Set([...acceptedPresented.map(coreVersionId), ...derivedPresented, ...modelsPresented, ...v9Presented])
        if ([...presented].some(id => !retrieved.has(id))) {
          throw new ValidationError('Presented Context Pack versions must belong to the retrieved set')
        }
        const removed = new Set([
          ...filteredOut.map(item => coreVersionId(item.candidate)),
          ...pack.rejectedIds,
          ...derivedObjects.filter(candidate => !liveDerivedKeys.has(candidate.key)).map(candidate => candidate.key),
          ...v9Nodes.filter(candidate => !liveV9Keys.has(candidate.key)).map(candidate => candidate.key),
          ...rejectedModels.map(candidate => candidate.key),
        ])
        const presentedIds = [...retrieved].filter(id => presented.has(id))
        const readerEvidence = pack.resolveReaderEvidence?.(presentedIds)
        const readerPresentedIds = readerEvidence?.reader_presented_ids ?? pack.resolveReaderPresentedIds?.(presentedIds)
        if (readerEvidence !== undefined && ![...readerEvidence.reader_presented_ids, ...readerEvidence.supporting_navigation_ids]
          .concat(readerEvidence.presented_source_groups.flatMap(group =>
            [group.anchor_memory_version_id, ...group.member_memory_version_ids]))
          .every(id => presented.has(id))) {
          throw new ValidationError('Reader evidence must belong to the admitted versions')
        }
        if (readerEvidence !== undefined) {
          const shown = new Set(readerEvidence.reader_presented_ids)
          for (const [key, exposure] of exposures) {
            const id = coreVersionId({ objectType: exposure.object_type, objectId: exposure.object_id, objectRevision: exposure.revision })
            if (exposure.presented && !shown.has(id)) exposures.set(key, { ...exposure, presented: false, presented_tokens: 0 })
          }
        }
        contextPack = {
          receiptId: mintId('exp'),
          queryId: request.queryId,
          contextPackId: pack.contextPackId,
          linearizedAt,
          scopeEpochs,
          retrievedIds: [...retrieved],
          presentedIds: readerEvidence?.reader_presented_ids ?? presentedIds,
          readerPresentedIds,
          readerEvidence,
          removedIds: [...removed].filter(id => !presented.has(id)),
        }
        const inserted = await client.query(
          `INSERT INTO memory.context_pack_receipts (
             tenant_id, query_id, context_pack_id, receipt_id, reader_principal_id, reader_actor_type,
             primary_scope_id, scope_set, scope_epochs, linearized_at, retrieved_ids, presented_ids, removed_ids, reader_presented_ids, reader_evidence
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9::jsonb, $10, $11::text[], $12::text[], $13::text[], $14::text[], $15::jsonb)
           ON CONFLICT (tenant_id, query_id, context_pack_id) DO NOTHING`,
          [
            ctx.tenantId, request.queryId, pack.contextPackId, contextPack.receiptId, pack.reader.principalId, pack.reader.actorType,
            pack.reader.primaryScopeId, sortedScopes, JSON.stringify(scopeEpochs), linearizedAt,
            contextPack.retrievedIds, contextPack.presentedIds, contextPack.removedIds, contextPack.readerPresentedIds ?? null,
            readerEvidence === undefined ? null : JSON.stringify(readerEvidence),
          ],
        )
        if (inserted.rowCount !== 1) throw new ConflictError('Context Pack ID is already in use for this query')
      }

      if (exposures.size > 0) {
        await client.query(
          `INSERT INTO memory.memory_exposures (
             tenant_id, query_id, context_pack_id, object_type, object_id, object_revision, scope_id,
             bm25_rank, dense_rank, rrf_rank, rerank_rank, rerank_score,
             retrieved, presented, presented_tokens, used, beneficial, filtered_out_reason
           )
           SELECT $1, $2, $3, object_type, object_id, revision, scope_id,
                  bm25_rank, dense_rank, rrf_rank, rerank_rank, rerank_score,
                  true, presented, presented_tokens, NULL, NULL, filtered_out_reason
           FROM jsonb_to_recordset($4::jsonb) AS input(
             object_type text, object_id text, revision bigint, scope_id text,
             bm25_rank integer, dense_rank integer, rrf_rank integer, rerank_rank integer, rerank_score double precision,
             presented boolean, presented_tokens integer, filtered_out_reason text
           )
           ON CONFLICT (tenant_id, query_id, context_pack_id, object_type, object_id, object_revision)
           DO UPDATE SET
             presented = EXCLUDED.presented,
             presented_tokens = EXCLUDED.presented_tokens,
             filtered_out_reason = EXCLUDED.filtered_out_reason`,
          [ctx.tenantId, request.queryId, pack?.contextPackId ?? '', JSON.stringify([...exposures.values()])],
        )
      }

      await request.hooks?.beforeCommit?.()

      return {
        queryId: request.queryId,
        contextPack,
        linearizedAt,
        scopeEpochs,
        acceptedPresented,
        filteredOut,
        unresolvedGaps,
        readBarrierTriggered: barrieredScopes.size > 0,
        usedFallback: useFallback,
        ...(request.derivedObjects === undefined ? {} : {
          derivedObjects: {
            liveKeys: derivedObjects.filter(candidate => liveDerivedKeys.has(candidate.key)).map(candidate => candidate.key),
            rejectedKeys: derivedObjects.filter(candidate => !liveDerivedKeys.has(candidate.key)).map(candidate => candidate.key),
          },
        }),
        ...(request.mentalModels === undefined ? {} : {
          mentalModels: {
            presentedKeys: modelsPresented,
            rejectedKeys: rejectedModels.map(candidate => candidate.key),
            usedFallback: useFallback,
          },
        }),
      }
    })
  }

  /**
   * Look up a Context Pack receipt through tenant and all-scope RLS, limited to its original reader.
   * @param ctx - Authenticated tenant and currently readable scopes.
   * @param input - Exact query, pack, and authenticated reader identity.
   * @returns The receipt, or null when absent or inaccessible.
   */
  async getContextPackReceipt(ctx: TenantContext, input: {
    readonly queryId: string
    readonly contextPackId: string
    readonly reader: ContextPackReader
  }): Promise<ContextPackExposureReceipt | null> {
    if (ctx.scopeSet === undefined || !ctx.scopeSet.includes(input.reader.primaryScopeId)) return null
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const { rows } = await client.query<Omit<ContextPackExposureReceipt, 'readerPresentedIds'> & {
        readonly readerPresentedIds: readonly string[] | null
      }>(
        `SELECT receipt_id AS "receiptId", query_id AS "queryId", context_pack_id AS "contextPackId",
                linearized_at AS "linearizedAt", scope_epochs AS "scopeEpochs",
                retrieved_ids AS "retrievedIds", presented_ids AS "presentedIds", removed_ids AS "removedIds",
                reader_presented_ids AS "readerPresentedIds", reader_evidence AS "readerEvidence"
         FROM memory.context_pack_receipts
         WHERE tenant_id = $1 AND query_id = $2 AND context_pack_id = $3
           AND reader_principal_id = $4 AND reader_actor_type = $5 AND primary_scope_id = $6`,
        [ctx.tenantId, input.queryId, input.contextPackId, input.reader.principalId, input.reader.actorType, input.reader.primaryScopeId],
      )
      const row = rows[0]
      return row === undefined ? null : {
        ...row,
        readerPresentedIds: row.readerPresentedIds ?? undefined,
        readerEvidence: row.readerEvidence ?? undefined,
      }
    })
  }

  /**
   * Record post-action `used` and `beneficial` evidence on previously presented exposures.
   * Enforces the DB invariant `retrieved >= presented >= used >= beneficial`.
   * @param ctx - Authenticated tenant context.
   * @param queryId - Retrieval run query ID.
   * @param updates - Usage and benefit flags per memory version.
   * @param contextPack - Exact Context Pack and authenticated reader. Omit for a legacy query-level exposure.
   */
  async recordUsageOutcomes(
    ctx: TenantContext,
    queryId: string,
    updates: readonly {
      readonly objectType: MemoryObjectType
      readonly objectId: string
      readonly objectRevision: number
      readonly used: boolean | null
      readonly beneficial: boolean | null
    }[],
    contextPack?: { readonly contextPackId: string; readonly reader: ContextPackReader },
  ): Promise<void> {
    if (contextPack !== undefined && !ctx.scopeSet?.includes(contextPack.reader.primaryScopeId)) return
    await this.#conn.withTenantTransaction(ctx, async (client) => {
      for (const u of updates) {
        await client.query(
          `UPDATE memory.memory_exposures
           SET used = $6, beneficial = $7
           WHERE tenant_id = $1 AND query_id = $2
             AND object_type = $3 AND object_id = $4 AND object_revision = $5 AND context_pack_id = $8
             AND ($8 = '' OR EXISTS (
               SELECT 1 FROM memory.context_pack_receipts AS pack
               WHERE pack.tenant_id = $1 AND pack.query_id = $2 AND pack.context_pack_id = $8
                 AND pack.reader_principal_id = $9 AND pack.reader_actor_type = $10 AND pack.primary_scope_id = $11
             ))`,
          [
            ctx.tenantId,
            queryId,
            u.objectType,
            u.objectId,
            u.objectRevision,
            u.used,
            u.beneficial,
            contextPack?.contextPackId ?? '',
            contextPack?.reader.principalId ?? null,
            contextPack?.reader.actorType ?? null,
            contextPack?.reader.primaryScopeId ?? null,
          ],
        )
      }
    })
  }
}
