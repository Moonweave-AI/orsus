/** Final Read Linearization Gate transaction and exposure receipt repository (Sections 16, 19.5, 25.10). */

import type { PoolClient } from 'pg'
import {
  lockScopeStates,
  PgConnectionManager,
  sortUniqueIds,
} from '../connection.ts'
import { ValidationError } from '../errors.ts'
import type {
  MemoryObjectType,
  ReadGateCandidate,
  ReadLinearizationReceipt,
  ReadLinearizationRequest,
  TenantContext,
} from '../types.ts'

async function hasTombstonedAncestorInTx(
  client: PoolClient,
  tenantId: string,
  candidate: ReadGateCandidate,
): Promise<boolean> {
  // Check direct tombstone on candidate or its scope, plus transitive evidence_edges ancestors.
  const res = await client.query<{ found: number }>(
    `WITH RECURSIVE ancestors(obj_type, obj_id) AS (
       SELECT $2::text, $3::text
       UNION
       SELECT ee.parent_type, ee.parent_id
       FROM memory.evidence_edges ee
       JOIN ancestors a
         ON ee.tenant_id = $1
        AND ee.child_type = a.obj_type
        AND ee.child_id = a.obj_id
     )
     SELECT 1 AS found
     FROM memory.tombstones t
     WHERE t.tenant_id = $1
       AND (
         (t.target_type = 'scope' AND t.scope_id = $4)
         OR EXISTS (
           SELECT 1 FROM ancestors a
           WHERE t.target_type = a.obj_type AND t.target_id = a.obj_id
         )
       )
     LIMIT 1`,
    [tenantId, candidate.objectType, candidate.objectId, candidate.scopeId],
  )
  if (res.rows.length > 0) return true

  // Also check explicit lineageSources attached to the candidate (even if edges were already purged).
  if (candidate.lineageSources !== undefined && candidate.lineageSources.length > 0) {
    for (const src of candidate.lineageSources) {
      const srcRes = await client.query<{ found: number }>(
        `SELECT 1 AS found FROM memory.tombstones
         WHERE tenant_id = $1 AND target_type = $2 AND target_id = $3
         LIMIT 1`,
        [tenantId, src.objectType, src.objectId],
      )
      if (srcRes.rows.length > 0) return true
    }
  }
  return false
}

async function verifyCandidateLiveStateInTx(
  client: PoolClient,
  tenantId: string,
  candidate: ReadGateCandidate,
  authorizedScopes: ReadonlySet<string>,
  barrieredScopes: ReadonlySet<string>,
  epochChangedScopes: ReadonlySet<string>,
  aclChangedScopes: ReadonlySet<string>,
): Promise<string | null> {
  if (!authorizedScopes.has(candidate.scopeId)) {
    return 'unauthorized_scope'
  }
  if (aclChangedScopes.has(candidate.scopeId)) {
    return 'acl_version_changed'
  }
  if (barrieredScopes.has(candidate.scopeId) && candidate.objectType !== 'observation') {
    return 'read_barrier_active'
  }

  // Verify live version in typed object-version registry.
  const movRes = await client.query<{ scope_id: string; retention_status: string }>(
    `SELECT scope_id, retention_status
     FROM memory.memory_object_versions
     WHERE tenant_id = $1 AND object_type = $2 AND object_id = $3 AND object_revision = $4`,
    [tenantId, candidate.objectType, candidate.objectId, candidate.objectRevision],
  )
  const mov = movRes.rows[0]
  if (mov === undefined) {
    return 'missing_version'
  }
  if (mov.scope_id !== candidate.scopeId) {
    return 'scope_mismatch'
  }
  if (mov.retention_status === 'tombstoned' || mov.retention_status === 'purged') {
    return `retention_${mov.retention_status}`
  }

  // Verify no direct or ancestor tombstone exists.
  if (await hasTombstonedAncestorInTx(client, tenantId, candidate)) {
    return 'lineage_tombstoned'
  }

  // For facts, verify the version is not invalidated or purged.
  if (candidate.objectType === 'fact') {
    const factRes = await client.query<{ epistemic_status: string; retention_status: string }>(
      `SELECT epistemic_status, retention_status
       FROM memory.fact_versions
       WHERE tenant_id = $1 AND fact_id = $2 AND revision = $3`,
      [tenantId, candidate.objectId, candidate.objectRevision],
    )
    const fact = factRes.rows[0]
    if (fact === undefined) return 'missing_fact'
    if (fact.retention_status === 'tombstoned' || fact.retention_status === 'purged') {
      return `fact_${fact.retention_status}`
    }
    if (fact.epistemic_status === 'invalidated' || fact.epistemic_status === 'pending_revalidation') {
      return `fact_${fact.epistemic_status}`
    }
  }

  if (epochChangedScopes.has(candidate.scopeId) && candidate.objectType !== 'observation') {
    return 'deletion_epoch_advanced'
  }
  return null
}

/**
 * Implements the Final Read Linearization Gate (Sections 19.5 & 25.10): acquires `FOR SHARE`
 * on sorted `scope_state` control rows, verifies read barriers, ACL versions, `deletion_epoch`,
 * live object versions, and lineage tombstones, writes `retrieval_runs` + `memory_exposures`,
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

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      // Lock all scope_state rows FOR SHARE in canonical sorted order.
      const lockedScopes = await lockScopeStates(client, ctx.tenantId, sortedScopes, 'share')
      await request.hooks?.afterScopeLock?.()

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

      const acceptedPresented: ReadGateCandidate[] = []
      const filteredOut: { readonly candidate: ReadGateCandidate; readonly reason: string }[] = []
      const unresolvedGaps: string[] = []

      for (const candidate of request.candidates) {
        const failReason = await verifyCandidateLiveStateInTx(
          client,
          ctx.tenantId,
          candidate,
          authorizedSet,
          barrieredScopes,
          epochChangedScopes,
          aclChangedScopes,
        )
        if (failReason !== null) {
          filteredOut.push({ candidate, reason: failReason })
          if (candidate.mandatoryEvidenceSlot !== undefined && candidate.mandatoryEvidenceSlot !== null) {
            unresolvedGaps.push(`${candidate.mandatoryEvidenceSlot}:${failReason}`)
          }
        } else if (candidate.presented) {
          acceptedPresented.push(candidate)
        }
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

      // Persist candidate & presented exposures (preserving retrieved >= presented >= used >= beneficial).
      const filteredMap = new Map(
        filteredOut.map(f => [
          `${f.candidate.objectType}:${f.candidate.objectId}:${String(f.candidate.objectRevision)}`,
          f.reason,
        ]),
      )
      for (const c of request.candidates) {
        const key = `${c.objectType}:${c.objectId}:${String(c.objectRevision)}`
        const reason = filteredMap.get(key) ?? null
        // Only write FK-referenced exposures when the version row actually exists in memory_object_versions.
        if (reason === 'missing_version') continue
        const actuallyPresented = reason === null && c.presented
        await client.query(
          `INSERT INTO memory.memory_exposures (
             tenant_id, query_id, object_type, object_id, object_revision, scope_id,
             bm25_rank, dense_rank, rrf_rank, rerank_rank, rerank_score,
             retrieved, presented, presented_tokens, used, beneficial, filtered_out_reason
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, true, $12, $13, NULL, NULL, $14)
           ON CONFLICT (tenant_id, query_id, object_type, object_id, object_revision)
           DO UPDATE SET
             presented = EXCLUDED.presented,
             presented_tokens = EXCLUDED.presented_tokens,
             filtered_out_reason = EXCLUDED.filtered_out_reason`,
          [
            ctx.tenantId,
            request.queryId,
            c.objectType,
            c.objectId,
            c.objectRevision,
            c.scopeId,
            c.bm25Rank ?? null,
            c.denseRank ?? null,
            c.rrfRank ?? null,
            c.rerankRank ?? null,
            c.rerankScore ?? null,
            actuallyPresented,
            actuallyPresented ? c.presentedTokens : 0,
            reason,
          ],
        )
      }

      await request.hooks?.beforeCommit?.()

      return {
        queryId: request.queryId,
        linearizedAt,
        scopeEpochs,
        acceptedPresented,
        filteredOut,
        unresolvedGaps,
        readBarrierTriggered: barrieredScopes.size > 0,
      }
    })
  }

  /**
   * Record post-action `used` and `beneficial` evidence on previously presented exposures.
   * Enforces the DB invariant `retrieved >= presented >= used >= beneficial`.
   * @param ctx - Authenticated tenant context.
   * @param queryId - Retrieval run query ID.
   * @param updates - Usage and benefit flags per memory version.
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
  ): Promise<void> {
    await this.#conn.withTenantTransaction(ctx, async (client) => {
      for (const u of updates) {
        await client.query(
          `UPDATE memory.memory_exposures
           SET used = $6, beneficial = $7
           WHERE tenant_id = $1 AND query_id = $2
             AND object_type = $3 AND object_id = $4 AND object_revision = $5`,
          [
            ctx.tenantId,
            queryId,
            u.objectType,
            u.objectId,
            u.objectRevision,
            u.used,
            u.beneficial,
          ],
        )
      }
    })
  }
}
