/** Procedures, entity aliases, authorized graph edges, write policies, model run ledger, and audit log repository. */

import {
  lockScopeStates,
  parsePgInt,
  PgConnectionManager,
  registerMemoryObjectVersion,
  sortUniqueIds,
  toUtcDate,
} from '../connection.ts'
import { AuthorizationError, DeletionEpochConflictError, ValidationError } from '../errors.ts'
import { mintId, sha256Hex } from '../hashing.ts'
import type { GraphRelationType, TenantContext } from '../types.ts'
import { factReadWithdrawalClause } from './facts.ts'

// Use the existing evidence JSON for source spans. Old direct edges still use typed endpoints.
const RELATION_TOMBSTONE_FILTER = `
  NOT EXISTS (
    SELECT 1 FROM memory.tombstones t
    WHERE t.tenant_id = re.tenant_id
      AND (
        (t.target_type = 'scope' AND t.scope_id = re.namespace)
        OR (t.target_type = re.source_type AND t.target_id = re.source_id)
        OR (t.target_type = re.target_type AND t.target_id = re.target_id)
        OR (t.target_type = 'fact' AND t.target_id = re.evidence_ref->>'fact_id')
        OR EXISTS (
          SELECT 1 FROM jsonb_path_query(re.evidence_ref, '$.source_refs[*]') AS src(ref)
          WHERE (t.target_type = 'observation' AND t.target_id = src.ref->>'observation_id')
             OR t.target_id = src.ref->>'original_source_id'
        )
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM memory.layer0_tombstones t
    JOIN LATERAL jsonb_path_query(re.evidence_ref, '$.source_refs[*]') AS src(ref)
      ON t.target_id = src.ref->>'passage_id'
    WHERE t.tenant_id = re.tenant_id AND t.target_type = 'passage'
  )`

// Older pipeline records shared an ID format for manual links and extracted relations with no saved source.
const LEGACY_RELATION_FILTER = `NOT (
  re.source_type = 'fact' AND re.target_type = 'fact'
  AND re.edge_id ~ '^edge_[0-9a-f]{18}$' AND re.evidence_ref->>'label' IS NULL
  AND COALESCE(re.evidence_ref->'source_refs', '[]'::jsonb) = '[]'::jsonb
)`

/** Input for creating a procedure version (Section 21). */
export interface CreateProcedureInput {
  readonly procedureId?: string
  readonly revision?: number
  readonly namespace: string
  readonly goalType: string
  readonly title: string
  readonly preconditions?: readonly unknown[]
  readonly environmentFingerprint: string
  readonly steps: readonly unknown[]
  readonly postconditions?: readonly unknown[]
  readonly failureSignals?: readonly unknown[]
  readonly recovery?: readonly unknown[]
  readonly supportRuns?: readonly string[]
  readonly counterexamples?: readonly unknown[]
  readonly validationStatus?: 'candidate' | 'verified' | 'deprecated' | 'invalidated'
  /** Mandatory when `validationStatus === 'verified'` (must be a trusted verifier identity). */
  readonly verifiedBy?: string | null
}

/** Input for inserting a graph relation edge (Section 15.8). */
export interface CreateRelationEdgeInput {
  readonly edgeId?: string
  readonly namespace: string
  readonly expectedScopeEpoch?: number
  readonly expectedAclVersion?: number
  readonly sourceType: 'entity' | 'observation' | 'episode' | 'fact' | 'procedure'
  readonly sourceId: string
  readonly sourceRevision?: number
  readonly targetType: 'entity' | 'observation' | 'episode' | 'fact' | 'procedure'
  readonly targetId: string
  readonly targetRevision?: number
  readonly relationType: GraphRelationType
  readonly evidenceRef?: Readonly<Record<string, unknown>>
  readonly validFrom: Date | string
  readonly validTo?: Date | string | null
  readonly recordedFrom?: Date | string
  /** Repeated inserts preserve the original revision and closed validity interval. */
  readonly idempotent?: boolean
  readonly epistemicStatus?: string
  readonly weight?: number
}

/** Authorized graph edge returned for PPR propagation, separating `contradicts` counter-evidence (Section 15.8). */
export interface AuthorizedGraphEdge {
  readonly edgeId: string
  readonly namespace: string
  readonly sourceType: string
  readonly sourceId: string
  readonly targetType: string
  readonly targetId: string
  readonly relationType: GraphRelationType
  readonly weight: number
  readonly evidenceRef: Readonly<Record<string, unknown>>
  readonly validFrom: Date
  readonly validTo: Date | null
  readonly recordedFrom: Date
  readonly epistemicStatus: string
  readonly isCounterEvidence: boolean
}

/** Input for recording a metered model run & optional cache entry (Sections 20.3 & 20.4). */
export interface RecordModelRunInput {
  readonly modelRunId?: string
  readonly scopeId?: string | null
  readonly taskType: string
  readonly modelId: string
  readonly modelRevision: string
  readonly servedName: string
  readonly runtimeImageDigest: string
  readonly promptVersion: string
  readonly schemaVersion: string
  readonly inputSourceIds: readonly string[]
  readonly inputHash: string
  readonly cacheKey?: string | null
  readonly temperature?: number | null
  readonly maxOutputTokens?: number | null
  readonly attempt?: number
  readonly status: string
  readonly outputRef?: string | null
  readonly cachedOutput?: Readonly<Record<string, unknown>> | null
  readonly validationStatus: string
  readonly usage?: Readonly<Record<string, unknown>>
  readonly latencyMs?: number | null
  readonly costUsd?: number | null
  readonly cacheHit?: boolean
}

/**
 * Repository for procedural versions, entity aliases, authorized graph edges, write policies,
 * model-run cache ledger, and audit log queries.
 */
export class AuxiliaryRepository {
  readonly #conn: PgConnectionManager

  /**
   * Create an auxiliary repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   */
  constructor(conn: PgConnectionManager) {
    this.#conn = conn
  }

  /**
   * Persist a procedural memory version, enforcing that `validation_status = 'verified'`
   * can only be written with an explicit `verifiedBy` identity (Section 19.2 & 21).
   * @param ctx - Authenticated tenant context.
   * @param input - Procedure payload.
   * @returns Stored procedure ID and revision.
   */
  async createProcedure(
    ctx: TenantContext,
    input: CreateProcedureInput,
  ): Promise<{ readonly procedureId: string; readonly revision: number }> {
    const status = input.validationStatus ?? 'candidate'
    if (status === 'verified' && (input.verifiedBy === undefined || input.verifiedBy === null || input.verifiedBy.trim() === '')) {
      throw new AuthorizationError('Candidate procedures cannot be marked verified without trusted verifiedBy identity')
    }
    const procedureId = input.procedureId ?? mintId('proc')
    const revision = input.revision ?? 1
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      await lockScopeStates(client, ctx.tenantId, [input.namespace], 'share')
      await registerMemoryObjectVersion(client, {
        tenantId: ctx.tenantId,
        objectType: 'procedure',
        objectId: procedureId,
        objectRevision: revision,
        scopeId: input.namespace,
        contentHash: sha256Hex(JSON.stringify({ title: input.title, steps: input.steps })),
        retentionStatus: 'active',
      })
      if (revision > 1) {
        await client.query(
          `UPDATE memory.procedure_versions
           SET recorded_to = clock_timestamp()
           WHERE tenant_id = $1 AND procedure_id = $2 AND recorded_to IS NULL`,
          [ctx.tenantId, procedureId],
        )
      }
      await client.query(
        `INSERT INTO memory.procedure_versions (
           tenant_id, procedure_id, revision, namespace, goal_type, title,
           preconditions, environment_fingerprint, steps, postconditions,
           failure_signals, recovery, support_runs, counterexamples,
           validation_status, verified_by
         )
         VALUES (
           $1, $2, $3, $4, $5, $6,
           $7::jsonb, $8, $9::jsonb, $10::jsonb,
           $11::jsonb, $12::jsonb, $13::text[], $14::jsonb,
           $15, $16
         )`,
        [
          ctx.tenantId,
          procedureId,
          revision,
          input.namespace,
          input.goalType,
          input.title,
          JSON.stringify(input.preconditions ?? []),
          input.environmentFingerprint,
          JSON.stringify(input.steps),
          JSON.stringify(input.postconditions ?? []),
          JSON.stringify(input.failureSignals ?? []),
          JSON.stringify(input.recovery ?? []),
          [...(input.supportRuns ?? [])],
          JSON.stringify(input.counterexamples ?? []),
          status,
          input.verifiedBy ?? null,
        ],
      )
      return { procedureId, revision }
    })
  }

  /**
   * Register a scoped entity alias without forcibly merging distinct same-named entities (Section 19.2).
   * @param ctx - Authenticated tenant context.
   * @param input - Entity alias record.
   */
  async upsertEntityAlias(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly entityId: string
      readonly rawAlias: string
      readonly normalizationRule?: string
      readonly entityType?: string
      readonly disambiguationNote?: string | null
    },
  ): Promise<void> {
    const normalizedAlias = input.rawAlias.normalize('NFKC').trim().toLowerCase()
    if (normalizedAlias === '') {
      throw new ValidationError('Entity alias must be non-empty')
    }
    await this.#conn.withTenantTransaction(ctx, async (client) => {
      await client.query(
        `INSERT INTO memory.entity_aliases (
           tenant_id, namespace, entity_id, normalized_alias, raw_alias,
           normalization_rule, entity_type, disambiguation_note
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id, namespace, entity_id, normalized_alias)
         DO UPDATE SET
           raw_alias = EXCLUDED.raw_alias,
           disambiguation_note = EXCLUDED.disambiguation_note`,
        [
          ctx.tenantId,
          input.namespace,
          input.entityId,
          normalizedAlias,
          input.rawAlias,
          input.normalizationRule ?? 'nfkc_lower_trim',
          input.entityType ?? 'generic',
          input.disambiguationNote ?? null,
        ],
      )
    })
  }

  /**
   * Insert a directed graph relation edge with explicit validity and scope authorization (Section 15.8).
   * A scope or source tombstone rejects the write while deletion and writes hold conflicting scope locks.
   * @param ctx - Authenticated tenant context.
   * @param input - Graph relation edge payload.
   * @returns Edge identifier.
   */
  async createRelationEdge(
    ctx: TenantContext,
    input: CreateRelationEdgeInput,
  ): Promise<string> {
    const edgeId = input.edgeId ?? mintId('rel')
    const validFrom = toUtcDate(input.validFrom, 'validFrom')
    const validTo = input.validTo !== undefined && input.validTo !== null
      ? toUtcDate(input.validTo, 'validTo')
      : null
    const recordedFrom = input.recordedFrom === undefined ? null : toUtcDate(input.recordedFrom, 'recordedFrom')
    await this.#conn.withTenantTransaction(ctx, async (client) => {
      const [scope] = await lockScopeStates(client, ctx.tenantId, [input.namespace], 'share')
      if ((input.expectedScopeEpoch !== undefined && scope?.deletionEpoch !== input.expectedScopeEpoch)
        || (input.expectedAclVersion !== undefined && scope?.aclVersion !== input.expectedAclVersion)) {
        throw new DeletionEpochConflictError('Graph edge scope changed before commit', { scopeId: input.namespace })
      }
      const evidenceRef = JSON.stringify(input.evidenceRef ?? {})
      const permitted = await client.query(
        `SELECT 1 FROM (
           VALUES ($1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::jsonb)
         ) AS re(tenant_id, namespace, source_type, source_id, target_type, target_id, evidence_ref)
         WHERE ${RELATION_TOMBSTONE_FILTER}`,
        [ctx.tenantId, input.namespace, input.sourceType, input.sourceId, input.targetType, input.targetId, evidenceRef],
      )
      if (permitted.rowCount !== 1) {
        throw new DeletionEpochConflictError('Graph edge refers to a deleted scope or source')
      }
      const factId = input.evidenceRef?.['fact_id']
      if (typeof factId === 'string') {
        const fact = await client.query(
          `SELECT 1 FROM memory.fact_versions
           WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3
             AND recorded_to IS NULL AND retention_status = 'active' LIMIT 1`,
          [ctx.tenantId, input.namespace, factId],
        )
        if (fact.rowCount !== 1) throw new ValidationError('The edge fact is absent from its scope')
      }
      await client.query(
        `INSERT INTO memory.relation_edges (
           tenant_id, edge_id, namespace,
           source_type, source_id, source_revision,
           target_type, target_id, target_revision,
           relation_type, evidence_ref, valid_from, valid_to, epistemic_status, weight, created_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, COALESCE($16::timestamptz, now()))
         ${input.idempotent === true ? 'ON CONFLICT (tenant_id, edge_id) DO NOTHING' : ''}`,
        [
          ctx.tenantId,
          edgeId,
          input.namespace,
          input.sourceType,
          input.sourceId,
          input.sourceRevision ?? 1,
          input.targetType,
          input.targetId,
          input.targetRevision ?? 1,
          input.relationType,
          evidenceRef,
          validFrom,
          validTo,
          input.epistemicStatus ?? 'supported',
          input.weight ?? 1.0,
          recordedFrom,
        ],
      )
    })
    return edgeId
  }

  /**
   * Record the first invalidation of an exact edge, preserving its original validity interval.
   * @param ctx - Authenticated tenant context.
   * @param input - Authorized scopes, edge identifier, and both invalidation timestamps.
   * @returns Whether a live edge was found.
   */
  async invalidateRelationEdge(ctx: TenantContext, input: {
    readonly scopeIds: readonly string[]
    readonly edgeId: string
    readonly invalidatedAt: string
    readonly recordedAt: string
  }): Promise<boolean> {
    if (input.scopeIds.length === 0) return false
    const invalidatedAt = toUtcDate(input.invalidatedAt, 'invalidatedAt')
    const recordedAt = toUtcDate(input.recordedAt, 'recordedAt')
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const identity = await client.query<{ namespace: string }>(
        'SELECT namespace FROM memory.relation_edges WHERE tenant_id = $1 AND edge_id = $2 AND namespace = ANY($3::text[])',
        [ctx.tenantId, input.edgeId, [...input.scopeIds]],
      )
      const row = identity.rows[0]
      if (row === undefined) return false
      await lockScopeStates(client, ctx.tenantId, [row.namespace], 'share')
      const result = await client.query(
        `UPDATE memory.relation_edges re
         SET evidence_ref = CASE WHEN evidence_ref ? 'invalidation_recorded_at' THEN evidence_ref
           ELSE evidence_ref || jsonb_build_object('invalidated_at', $4::text, 'invalidation_recorded_at', $5::text) END
         WHERE re.tenant_id = $1 AND re.edge_id = $2 AND re.namespace = $3 AND re.retention_status = 'active'
           AND ${LEGACY_RELATION_FILTER} AND ${RELATION_TOMBSTONE_FILTER}`,
        [ctx.tenantId, input.edgeId, row.namespace, invalidatedAt.toISOString(), recordedAt.toISOString()],
      )
      return result.rowCount === 1
    })
  }

  /**
   * Query an authorized, time-valid, non-tombstoned subgraph BEFORE PPR propagation, separating
   * `contradicts` edges into the counter-evidence channel (Section 7.4 & 15.8).
   * @param ctx - Authenticated tenant context.
   * @param query - Authorized scopes, valid and recorded time filters, and edge limit.
   * @returns Propagation edges and counter-evidence edges.
   */
  async queryAuthorizedSubgraph(
    ctx: TenantContext,
    query: {
      readonly scopeIds: readonly string[]
      readonly validAt: Date | string
      readonly recordedAt?: Date | string
      readonly activeOnly?: boolean
      readonly includeHistory?: boolean
      readonly limit?: number
      /** Match the bridge's stable merge of propagation and counter-evidence rows within one millisecond. */
      readonly latestOffset?: number
      /** Narrow ASCII candidates. The caller compares Unicode with JavaScript case folding. */
      readonly entityHint?: string | undefined
    },
  ): Promise<{
    readonly propagationEdges: readonly AuthorizedGraphEdge[]
    readonly counterEvidenceEdges: readonly AuthorizedGraphEdge[]
  }> {
    if (query.scopeIds.length === 0) {
      return { propagationEdges: [], counterEvidenceEdges: [] }
    }
    const scopes = sortUniqueIds(query.scopeIds)
    const validAt = toUtcDate(query.validAt, 'validAt')
    const recordedAt = query.recordedAt === undefined ? null : toUtcDate(query.recordedAt, 'recordedAt')
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        edge_id: string
        namespace: string
        source_type: string
        source_id: string
        target_type: string
        target_id: string
        relation_type: GraphRelationType
        weight: number
        evidence_ref: Readonly<Record<string, unknown>>
        valid_from: Date
        valid_to: Date | null
        created_at: Date
        epistemic_status: string
      }>(
        `SELECT re.edge_id, re.namespace, re.source_type, re.source_id,
                re.target_type, re.target_id, re.relation_type, re.weight, re.evidence_ref,
                re.valid_from, re.valid_to, re.created_at, re.epistemic_status
         FROM memory.relation_edges re
         WHERE re.tenant_id = $1
           AND re.namespace = ANY($2::text[])
           AND re.retention_status = 'active'
           AND ($4::timestamptz IS NULL OR re.created_at <= $4)
           AND ($9::text IS NULL OR lower(re.source_id) = $9 OR lower(re.target_id) = $9
             OR octet_length(re.source_id) <> length(re.source_id) OR octet_length(re.target_id) <> length(re.target_id))
           AND (
             $7::boolean
             OR (
               (
                 ($5 AND re.valid_from <= $3 AND re.valid_to IS NULL AND re.epistemic_status NOT IN ('superseded', 'invalidated'))
                 OR (NOT $5 AND re.epistemic_status = 'supported'
                     AND re.valid_from <= $3 AND (re.valid_to IS NULL OR $3 < re.valid_to))
               )
               AND (
                 re.evidence_ref->>'invalidation_recorded_at' IS NULL
                 OR (re.evidence_ref->>'invalidation_recorded_at')::timestamptz > COALESCE($4, now())
                 OR (NOT $5 AND (re.evidence_ref->>'invalidated_at')::timestamptz > $3)
               )
             )
           )
           AND ${LEGACY_RELATION_FILTER}
           AND ${RELATION_TOMBSTONE_FILTER}
         ORDER BY ${query.latestOffset === undefined ? '' : "date_trunc('milliseconds', re.created_at) DESC, (re.relation_type = 'contradicts'), "}re.edge_id ASC
         LIMIT $6 OFFSET $8`,
        [
          ctx.tenantId, scopes, validAt, recordedAt, query.activeOnly === true,
          query.limit ?? (query.activeOnly === true || query.includeHistory === true ? null : 500), query.includeHistory === true,
          query.latestOffset ?? 0, query.entityHint || null,
        ],
      )
      const propagationEdges: AuthorizedGraphEdge[] = []
      const counterEvidenceEdges: AuthorizedGraphEdge[] = []
      for (const row of res.rows) {
        const edge: AuthorizedGraphEdge = {
          edgeId: row.edge_id,
          namespace: row.namespace,
          sourceType: row.source_type,
          sourceId: row.source_id,
          targetType: row.target_type,
          targetId: row.target_id,
          relationType: row.relation_type,
          weight: row.weight,
          evidenceRef: row.evidence_ref,
          validFrom: row.valid_from,
          validTo: row.valid_to,
          recordedFrom: row.created_at,
          epistemicStatus: row.epistemic_status,
          isCounterEvidence: row.relation_type === 'contradicts',
        }
        if (edge.isCounterEvidence) {
          counterEvidenceEdges.push(edge)
        } else {
          propagationEdges.push(edge)
        }
      }
      return { propagationEdges, counterEvidenceEdges }
    })
  }

  /**
   * Read V9 entity pairs backed by one authorized, retained fact revision and relation.
   * @param ctx - Authenticated tenant context.
   * @param query - Authorized scopes, recording cutoff, optional valid time and entity, and page bounds.
   * @returns Endpoint labels and fact times in descending recording order.
   */
  async listGraphIncidencePairs(ctx: TenantContext, query: {
    readonly scopeIds: readonly string[]
    readonly recordedAt: string
    readonly validAt: string | undefined
    readonly entity: string | undefined
    readonly limit: number
    readonly offset: number
  }): Promise<readonly {
    namespace: string
    fact_id: string
    source_id: string
    target_id: string
    relation_label: string
    valid_from: Date
    valid_to: Date | null
    recorded_from: Date
  }[]> {
    if (query.scopeIds.length === 0) return []
    const recordedAt = toUtcDate(query.recordedAt, 'recordedAt')
    const validAt = query.validAt === undefined ? null : toUtcDate(query.validAt, 'validAt')
    const entity = query.entity?.normalize('NFC').replace(/\s+/gu, ' ').trim() || null
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const result = await client.query<{
        namespace: string
        fact_id: string
        source_id: string
        target_id: string
        relation_label: string
        valid_from: Date
        valid_to: Date | null
        recorded_from: Date
      }>(
        `SELECT f.namespace, f.fact_id, f.valid_from, f.valid_to, f.recorded_from,
                s.entity_display AS source_id, d.entity_display AS target_id, s.relation_label
         FROM memory.fact_versions f
         JOIN memory.memory_entity_incidences s ON s.tenant_id = f.tenant_id AND s.namespace = f.namespace
           AND s.fact_id = f.fact_id AND s.revision = f.revision AND s.endpoint_role = 'source'
         JOIN memory.memory_entity_incidences d ON d.tenant_id = s.tenant_id AND d.namespace = s.namespace
           AND d.fact_version_id = s.fact_version_id AND d.fact_id = s.fact_id AND d.revision = s.revision
           AND d.relation_label = s.relation_label AND d.endpoint_role = 'target'
         WHERE f.tenant_id = $1 AND f.namespace = ANY($2::text[])
           AND f.retention_status = 'active' AND s.retention_status = 'active' AND d.retention_status = 'active'
           AND ($5::text IS NULL OR s.entity_norm = $5 OR d.entity_norm = $5)
           AND f.recorded_from <= $3 AND (f.recorded_to IS NULL OR $3 < f.recorded_to)
           AND s.recorded_from <= $3 AND (s.recorded_to IS NULL OR $3 < s.recorded_to)
           AND d.recorded_from <= $3 AND (d.recorded_to IS NULL OR $3 < d.recorded_to)
           AND CASE WHEN $4::timestamptz IS NULL THEN
             f.valid_to IS NULL AND s.valid_to IS NULL AND d.valid_to IS NULL
             AND f.epistemic_status NOT IN ('superseded', 'invalidated') AND f.is_latest
           ELSE f.valid_from <= $4 AND (f.valid_to IS NULL OR $4 < f.valid_to)
             AND s.valid_from <= $4 AND (s.valid_to IS NULL OR $4 < s.valid_to)
             AND d.valid_from <= $4 AND (d.valid_to IS NULL OR $4 < d.valid_to) END
           ${factReadWithdrawalClause}
         ORDER BY f.recorded_from DESC, f.fact_id, f.revision, s.fact_version_id, s.relation_label, s.entity_norm, d.entity_norm
         LIMIT $6 OFFSET $7`,
        [ctx.tenantId, sortUniqueIds(query.scopeIds), recordedAt, validAt, entity, query.limit, query.offset],
      )
      return result.rows
    })
  }

  /**
   * Record a metered model run (and optional cached output keyed by `COMM-01` `cacheKey`)
   * with explicit `inputSourceIds` so deletion closure purges dependent cached outputs.
   * @param ctx - Authenticated tenant context.
   * @param input - Model run details.
   * @returns Recorded `modelRunId`.
   */
  async recordModelRun(ctx: TenantContext, input: RecordModelRunInput): Promise<string> {
    const modelRunId = input.modelRunId ?? mintId('mrun')
    await this.#conn.withTenantTransaction(ctx, async (client) => {
      await client.query(
        `INSERT INTO memory.model_runs (
           tenant_id, model_run_id, scope_id, task_type, model_id, model_revision,
           served_name, runtime_image_digest, prompt_version, schema_version,
           input_source_ids, input_hash, cache_key, temperature, max_output_tokens,
           attempt, status, output_ref, cached_output, validation_status,
           usage, latency_ms, cost_usd, cache_hit
         )
         VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11::text[], $12, $13, $14, $15,
           $16, $17, $18, $19::jsonb, $20,
           $21::jsonb, $22, $23, $24
         )`,
        [
          ctx.tenantId,
          modelRunId,
          input.scopeId ?? null,
          input.taskType,
          input.modelId,
          input.modelRevision,
          input.servedName,
          input.runtimeImageDigest,
          input.promptVersion,
          input.schemaVersion,
          [...input.inputSourceIds],
          input.inputHash,
          input.cacheKey ?? null,
          input.temperature ?? null,
          input.maxOutputTokens ?? null,
          input.attempt ?? 1,
          input.status,
          input.outputRef ?? null,
          input.cachedOutput !== undefined && input.cachedOutput !== null
            ? JSON.stringify(input.cachedOutput)
            : null,
          input.validationStatus,
          JSON.stringify(input.usage ?? {}),
          input.latencyMs ?? null,
          input.costUsd ?? null,
          input.cacheHit ?? false,
        ],
      )
    })
    return modelRunId
  }

  /**
   * Look up a non-purged cached model output by `COMM-01` cache key.
   * @param ctx - Authenticated tenant context.
   * @param cacheKey - Deterministic `COMM-01` cache key.
   * @returns Cached output object or null if absent/purged.
   */
  async lookupModelCache(
    ctx: TenantContext,
    cacheKey: string,
  ): Promise<{ readonly modelRunId: string; readonly cachedOutput: Readonly<Record<string, unknown>> } | null> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        model_run_id: string
        cached_output: Readonly<Record<string, unknown>> | null
      }>(
        `SELECT model_run_id, cached_output
         FROM memory.model_runs
         WHERE tenant_id = $1 AND cache_key = $2 AND cached_output IS NOT NULL
         ORDER BY created_at DESC
         LIMIT 1`,
        [ctx.tenantId, cacheKey],
      )
      const row = res.rows[0]
      if (row === undefined || row.cached_output === null) return null
      return { modelRunId: row.model_run_id, cachedOutput: row.cached_output }
    })
  }

  /**
   * Store a versioned write policy for a scope (Section 22.5).
   * @param ctx - Authenticated tenant context.
   * @param input - Policy document and author identity.
   */
  async upsertWritePolicy(
    ctx: TenantContext,
    input: {
      readonly scopeId: string
      readonly policyVersion: string
      readonly policyDocument: Readonly<Record<string, unknown>>
      readonly updatedBy: string
    },
  ): Promise<void> {
    await this.#conn.withTenantTransaction(ctx, async (client) => {
      await lockScopeStates(client, ctx.tenantId, [input.scopeId], 'update')
      await client.query(
        `UPDATE memory.write_policies
         SET is_active = false
         WHERE tenant_id = $1 AND scope_id = $2 AND is_active = true`,
        [ctx.tenantId, input.scopeId],
      )
      await client.query(
        `INSERT INTO memory.write_policies (
           tenant_id, scope_id, policy_version, policy_document, is_active, updated_by
         )
         VALUES ($1, $2, $3, $4::jsonb, true, $5)
         ON CONFLICT (tenant_id, scope_id, policy_version)
         DO UPDATE SET
           policy_document = EXCLUDED.policy_document,
           is_active = true,
           updated_by = EXCLUDED.updated_by`,
        [
          ctx.tenantId,
          input.scopeId,
          input.policyVersion,
          JSON.stringify(input.policyDocument),
          input.updatedBy,
        ],
      )
    })
  }

  /**
   * Count audit log entries for a target entity.
   * @param ctx - Authenticated tenant context.
   * @param targetType - Optional target type filter.
   * @returns Count of audit records in tenant scope.
   */
  async countAuditEntries(ctx: TenantContext, targetType?: string): Promise<number> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = targetType !== undefined
        ? await client.query<{ cnt: string }>(
          'SELECT COUNT(*) AS cnt FROM memory.audit_log WHERE tenant_id = $1 AND target_type = $2',
          [ctx.tenantId, targetType],
        )
        : await client.query<{ cnt: string }>(
          'SELECT COUNT(*) AS cnt FROM memory.audit_log WHERE tenant_id = $1',
          [ctx.tenantId],
        )
      return parsePgInt(res.rows[0]?.cnt ?? '0')
    })
  }
}
