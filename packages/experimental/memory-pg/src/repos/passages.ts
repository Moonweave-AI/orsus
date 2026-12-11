/**
 * PostgreSQL + pgvector + ParadeDB BM25 repository for Layer 0 lossless raw passages,
 * strictly scoped neighbor windows, space-isolated passage embeddings, and structured trajectories.
 * @module @moonweaveai/orsus-experimental-memory-pg/src/repos/passages
 */

import type { PoolClient } from 'pg'
import { parsePgInt, PgConnectionManager, sortUniqueIds, toUtcDate } from '../connection.ts'
import { ConflictError, EmbeddingSpaceError, ValidationError } from '../errors.ts'
import { computeVectorL2Norm, formatPgVectorLiteral, sha256Hex } from '../hashing.ts'
import type { RetentionStatus, TenantContext } from '../types.ts'

/** Validated configuration for {@link PassageAndTrajectoryRepository}. */
export interface PassageRepositoryConfig {
  /** Minimum accepted Euclidean L2 norm for passage vectors (default `1e-6`, Section 9.6.2). */
  readonly minVectorL2Norm?: number
  /** Over-fetch multiplier applied before post-BM25 temporal filtering (default `4`). */
  readonly bm25OverfetchMultiplier?: number
  /** Minimum raw BM25 candidate fetch size (default `64`). */
  readonly bm25OverfetchFloor?: number
  /** Default HNSW `ef_search` for pgvector passage dense queries (default `64`). */
  readonly defaultHnswEfSearch?: number
}

/** Resolved immutable specification for {@link PassageAndTrajectoryRepository}. */
export interface ResolvedPassageRepositorySpec {
  readonly minVectorL2Norm: number
  readonly bm25OverfetchMultiplier: number
  readonly bm25OverfetchFloor: number
  readonly defaultHnswEfSearch: number
}

/**
 * Resolve and validate {@link PassageRepositoryConfig}.
 * @param config - Optional caller configuration.
 * @returns Validated immutable specification.
 */
export function resolvePassageRepositoryConfig(
  config: PassageRepositoryConfig = {},
): ResolvedPassageRepositorySpec {
  const minVectorL2Norm = config.minVectorL2Norm ?? 1e-6
  if (!Number.isFinite(minVectorL2Norm) || minVectorL2Norm <= 0) {
    throw new ValidationError('minVectorL2Norm must be finite and > 0', { minVectorL2Norm })
  }
  const bm25OverfetchMultiplier = config.bm25OverfetchMultiplier ?? 4
  if (!Number.isSafeInteger(bm25OverfetchMultiplier) || bm25OverfetchMultiplier < 1) {
    throw new ValidationError('bm25OverfetchMultiplier must be a positive integer')
  }
  const bm25OverfetchFloor = config.bm25OverfetchFloor ?? 64
  if (!Number.isSafeInteger(bm25OverfetchFloor) || bm25OverfetchFloor < 1) {
    throw new ValidationError('bm25OverfetchFloor must be a positive integer')
  }
  const defaultHnswEfSearch = config.defaultHnswEfSearch ?? 64
  if (!Number.isSafeInteger(defaultHnswEfSearch) || defaultHnswEfSearch < 1) {
    throw new ValidationError('defaultHnswEfSearch must be a positive integer')
  }
  return { minVectorL2Norm, bm25OverfetchMultiplier, bm25OverfetchFloor, defaultHnswEfSearch }
}

/** Persisted Layer 0 raw passage row in PostgreSQL. */
export interface PgRawPassageRow {
  readonly tenantId: string
  readonly passageId: string
  readonly namespace: string
  readonly observationId: string
  readonly sessionId: string
  readonly sequence: number
  readonly passageOrdinal: number
  readonly startCodePoint: number
  readonly endCodePoint: number
  readonly charStart: number
  readonly charEnd: number
  readonly speakerId: string
  readonly speakerRole: string
  readonly sourceKind: string
  readonly epistemicRole: string
  readonly eventTime: Date | null
  readonly recordedAt: Date
  readonly resolvedTimeAnchors: readonly unknown[]
  readonly text: string
  readonly indexedText: string
  readonly contentHash: string
  readonly retentionStatus: RetentionStatus
  readonly embeddingSpaceId: string
  readonly embeddingModelFingerprint: string | null
  readonly createdAt: Date
}

/** Input for committing a batch of Layer 0 raw passages idempotently. */
export interface PgCommitPassagesInput {
  readonly namespace: string
  readonly observationId: string
  readonly passages: readonly {
    readonly passageId: string
    readonly sessionId: string
    readonly sequence: number
    readonly passageOrdinal: number
    readonly startCodePoint: number
    readonly endCodePoint: number
    readonly charStart: number
    readonly charEnd: number
    readonly speakerId: string
    readonly speakerRole: string
    readonly sourceKind: string
    readonly epistemicRole: string
    readonly eventTime: Date | string | null
    readonly recordedAt: Date | string
    readonly resolvedTimeAnchors: readonly unknown[]
    readonly text: string
    readonly indexedText: string
    readonly contentHash: string
    readonly retentionStatus: RetentionStatus
    readonly embeddingSpaceId: string
    readonly embeddingModelFingerprint?: string | null
    readonly embeddingVector?: readonly number[]
    readonly createdAt: Date | string
  }[]
}

/** Persisted structured trajectory row in PostgreSQL. */
export interface PgTrajectoryRow {
  readonly tenantId: string
  readonly trajectoryId: string
  readonly namespace: string
  readonly observationId: string
  readonly episodeId: string | null
  readonly sessionId: string
  readonly sequence: number
  readonly environmentId: string
  readonly domain: string
  readonly goal: string
  readonly stateBefore: string
  readonly actionTaken: string
  readonly stateAfter: string
  readonly outcome: 'succeeded' | 'failed' | 'partial' | 'unknown'
  readonly pitfallOrConstraint: string | null
  readonly preconditions: readonly string[]
  readonly sourceRefs: readonly unknown[]
  readonly contentHash: string
  readonly retentionStatus: RetentionStatus
  readonly eventTime: Date | null
  readonly recordedAt: Date
}

/** Input for saving a structured trajectory idempotently by `contentHash`. */
export interface PgSaveTrajectoryInput {
  readonly trajectoryId: string
  readonly namespace: string
  readonly observationId: string
  readonly episodeId: string | null
  readonly sessionId: string
  readonly sequence: number
  readonly environmentId: string
  readonly domain: string
  readonly goal: string
  readonly stateBefore: string
  readonly actionTaken: string
  readonly stateAfter: string
  readonly outcome: 'succeeded' | 'failed' | 'partial' | 'unknown'
  readonly pitfallOrConstraint: string | null
  readonly preconditions: readonly string[]
  readonly sourceRefs: readonly unknown[]
  readonly contentHash: string
  readonly retentionStatus: RetentionStatus
  readonly eventTime: Date | string | null
  readonly recordedAt: Date | string
}

interface RawPassageDbRow {
  tenant_id: string
  passage_id: string
  namespace: string
  observation_id: string
  session_id: string
  sequence: string | number
  passage_ordinal: number
  start_code_point: number
  end_code_point: number
  char_start: number
  char_end: number
  speaker_id: string
  speaker_role: string
  source_kind: string
  epistemic_role: string
  event_time: Date | null
  recorded_at: Date
  resolved_time_anchors: readonly unknown[]
  text: string
  indexed_text: string
  content_hash: string
  retention_status: RetentionStatus
  embedding_space_id: string
  embedding_model_fingerprint: string | null
  created_at: Date
}

interface TrajectoryDbRow {
  tenant_id: string
  trajectory_id: string
  namespace: string
  observation_id: string
  episode_id: string | null
  session_id: string
  sequence: string | number
  environment_id: string
  domain: string
  goal: string
  state_before: string
  action_taken: string
  state_after: string
  outcome: 'succeeded' | 'failed' | 'partial' | 'unknown'
  pitfall_or_constraint: string | null
  preconditions: readonly string[]
  source_refs: readonly unknown[]
  content_hash: string
  retention_status: RetentionStatus
  event_time: Date | null
  recorded_at: Date
}

function mapPassageRow(r: RawPassageDbRow): PgRawPassageRow {
  return {
    tenantId: r.tenant_id,
    passageId: r.passage_id,
    namespace: r.namespace,
    observationId: r.observation_id,
    sessionId: r.session_id,
    sequence: parsePgInt(r.sequence),
    passageOrdinal: r.passage_ordinal,
    startCodePoint: r.start_code_point,
    endCodePoint: r.end_code_point,
    charStart: r.char_start,
    charEnd: r.char_end,
    speakerId: r.speaker_id,
    speakerRole: r.speaker_role,
    sourceKind: r.source_kind,
    epistemicRole: r.epistemic_role,
    eventTime: r.event_time,
    recordedAt: r.recorded_at,
    resolvedTimeAnchors: Array.isArray(r.resolved_time_anchors) ? r.resolved_time_anchors : [],
    text: r.text,
    indexedText: r.indexed_text,
    contentHash: r.content_hash,
    retentionStatus: r.retention_status,
    embeddingSpaceId: r.embedding_space_id,
    embeddingModelFingerprint: r.embedding_model_fingerprint,
    createdAt: r.created_at,
  }
}

function mapTrajectoryRow(r: TrajectoryDbRow): PgTrajectoryRow {
  return {
    tenantId: r.tenant_id,
    trajectoryId: r.trajectory_id,
    namespace: r.namespace,
    observationId: r.observation_id,
    episodeId: r.episode_id,
    sessionId: r.session_id,
    sequence: parsePgInt(r.sequence),
    environmentId: r.environment_id,
    domain: r.domain,
    goal: r.goal,
    stateBefore: r.state_before,
    actionTaken: r.action_taken,
    stateAfter: r.state_after,
    outcome: r.outcome,
    pitfallOrConstraint: r.pitfall_or_constraint,
    preconditions: Array.isArray(r.preconditions) ? r.preconditions : [],
    sourceRefs: Array.isArray(r.source_refs) ? r.source_refs : [],
    contentHash: r.content_hash,
    retentionStatus: r.retention_status,
    eventTime: r.event_time,
    recordedAt: r.recorded_at,
  }
}

function extractCodeTokens(text: string): string {
  const matches = text.normalize('NFKC').match(/[A-Za-z0-9][A-Za-z0-9_./:-]{1,}/gu)
  return matches === null ? '' : [...new Set(matches)].join(' ')
}

/**
 * Repository managing PostgreSQL Layer 0 lossless passages (`raw_passages`), space-isolated
 * pgvector `passage_embeddings`, ParadeDB BM25 passage/trajectory search, strictly scoped
 * neighbor windows, and structured `trajectories`.
 */
export class PassageAndTrajectoryRepository {
  readonly #conn: PgConnectionManager
  readonly #spec: ResolvedPassageRepositorySpec

  /**
   * Create a Layer 0 passage & trajectory repository.
   * @param conn - PostgreSQL connection manager.
   * @param config - Optional validated search/vector guard config.
   */
  constructor(conn: PgConnectionManager, config: PassageRepositoryConfig = {}) {
    this.#conn = conn
    this.#spec = resolvePassageRepositoryConfig(config)
  }

  /**
   * Commit Layer 0 raw passages idempotently on `(tenant_id, namespace, observation_id, passage_ordinal)`
   * and `content_hash`. Rejects content mismatch for an existing ordinal with `ConflictError`.
   * @param ctx - Authenticated tenant context.
   * @param input - Observation passages batch.
   * @returns Committed rows with inserted and deduplicated counts.
   */
  async commitRawPassages(
    ctx: TenantContext,
    input: PgCommitPassagesInput,
  ): Promise<{ readonly committed: readonly PgRawPassageRow[]; readonly insertedCount: number; readonly dedupCount: number }> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const committed: PgRawPassageRow[] = []
      let insertedCount = 0
      let dedupCount = 0

      for (const p of input.passages) {
        const existingOrd = await client.query<RawPassageDbRow>(
          `SELECT * FROM memory.raw_passages
           WHERE tenant_id = $1 AND namespace = $2 AND observation_id = $3 AND passage_ordinal = $4`,
          [ctx.tenantId, input.namespace, input.observationId, p.passageOrdinal],
        )
        const ordRow = existingOrd.rows[0]
        if (ordRow !== undefined) {
          if (ordRow.content_hash !== p.contentHash) {
            throw new ConflictError(
              `Passage ordinal ${String(p.passageOrdinal)} for observation "${input.observationId}" already committed with different content_hash`,
              { observationId: input.observationId, passageOrdinal: p.passageOrdinal },
            )
          }
          committed.push(mapPassageRow(ordRow))
          dedupCount += 1
          continue
        }

        const existingHash = await client.query<RawPassageDbRow>(
          `SELECT * FROM memory.raw_passages
           WHERE tenant_id = $1 AND namespace = $2 AND observation_id = $3 AND content_hash = $4
           LIMIT 1`,
          [ctx.tenantId, input.namespace, input.observationId, p.contentHash],
        )
        const hashRow = existingHash.rows[0]
        if (hashRow !== undefined) {
          committed.push(mapPassageRow(hashRow))
          dedupCount += 1
          continue
        }

        const docId = `${ctx.tenantId}:${p.passageId}`
        const eventTime = p.eventTime === null ? null : toUtcDate(p.eventTime, 'eventTime')
        const recordedAt = toUtcDate(p.recordedAt, 'recordedAt')
        const createdAt = toUtcDate(p.createdAt, 'createdAt')
        const codeText = extractCodeTokens(p.indexedText)

        const ins = await client.query<RawPassageDbRow>(
          `INSERT INTO memory.raw_passages (
             doc_id, tenant_id, passage_id, namespace, observation_id, session_id, sequence, passage_ordinal,
             start_code_point, end_code_point, char_start, char_end,
             speaker_id, speaker_role, source_kind, epistemic_role, event_time, recorded_at,
             resolved_time_anchors, text, indexed_text, search_text_code, content_hash,
             retention_status, embedding_space_id, embedding_model_fingerprint, created_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8,
             $9, $10, $11, $12,
             $13, $14, $15, $16, $17, $18,
             $19::jsonb, $20, $21, $22, $23,
             $24, $25, $26, $27
           ) RETURNING *`,
          [
            docId,
            ctx.tenantId,
            p.passageId,
            input.namespace,
            input.observationId,
            p.sessionId,
            p.sequence,
            p.passageOrdinal,
            p.startCodePoint,
            p.endCodePoint,
            p.charStart,
            p.charEnd,
            p.speakerId,
            p.speakerRole,
            p.sourceKind,
            p.epistemicRole,
            eventTime,
            recordedAt,
            JSON.stringify(p.resolvedTimeAnchors),
            p.text,
            p.indexedText,
            codeText,
            p.contentHash,
            p.retentionStatus,
            p.embeddingSpaceId,
            p.embeddingModelFingerprint ?? null,
            createdAt,
          ],
        )
        const insertedRow = ins.rows[0]
        if (insertedRow !== undefined) {
          committed.push(mapPassageRow(insertedRow))
          insertedCount += 1
        }
        if (p.embeddingVector !== undefined && p.embeddingSpaceId.length > 0) {
          await this.#upsertPassageEmbeddingWithClient(client, ctx.tenantId, {
            namespace: input.namespace,
            passageId: p.passageId,
            observationId: input.observationId,
            embeddingSpaceId: p.embeddingSpaceId,
            modelFingerprint: p.embeddingModelFingerprint ?? p.embeddingSpaceId,
            vector: p.embeddingVector,
          })
        }
      }

      return { committed, insertedCount, dedupCount }
    })
  }

  async #upsertPassageEmbeddingWithClient(
    client: PoolClient,
    tenantId: string,
    input: {
      readonly namespace: string
      readonly passageId: string
      readonly observationId: string
      readonly embeddingSpaceId: string
      readonly modelFingerprint: string
      readonly vector: readonly number[]
    },
  ): Promise<void> {
    let norm: number
    let literal: string
    try {
      norm = computeVectorL2Norm(input.vector)
      literal = formatPgVectorLiteral(input.vector)
    } catch (err: unknown) {
      throw new EmbeddingSpaceError(err instanceof Error ? err.message : 'Invalid passage vector', {
        embeddingSpaceId: input.embeddingSpaceId,
      })
    }
    if (norm <= this.#spec.minVectorL2Norm) {
      throw new EmbeddingSpaceError('Refusing zero or near-zero norm passage embedding vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        l2Norm: norm,
      })
    }

    const spaceRes = await client.query<{ dimensions: number; storage_type: string }>(
      `SELECT dimensions, storage_type FROM memory.embedding_spaces
       WHERE tenant_id = $1 AND embedding_space_id = $2`,
      [tenantId, input.embeddingSpaceId],
    )
    const space = spaceRes.rows[0]
    if (space !== undefined && space.dimensions !== input.vector.length) {
      throw new EmbeddingSpaceError(
        `Passage vector dimension ${String(input.vector.length)} does not match space '${input.embeddingSpaceId}' (${String(space.dimensions)})`,
        { embeddingSpaceId: input.embeddingSpaceId, expected: space.dimensions, actual: input.vector.length },
      )
    }

    const v1024 = input.vector.length === 1024 ? literal : null
    const hv2048 = input.vector.length === 2048 ? literal : null
    const vRaw = v1024 === null && hv2048 === null ? literal : null
    const digest = sha256Hex(`${input.embeddingSpaceId}:${input.modelFingerprint}:${literal}`)

    await client.query(
      `INSERT INTO memory.passage_embeddings (
         tenant_id, passage_id, embedding_space_id, namespace, observation_id, model_fingerprint,
         dimensions, vector_1024, halfvec_2048, vector_raw, l2_norm, vector_sha256
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector(1024), $9::halfvec(2048), $10::vector, $11, $12)
       ON CONFLICT (tenant_id, passage_id, embedding_space_id)
       DO UPDATE SET
         model_fingerprint = EXCLUDED.model_fingerprint,
         dimensions = EXCLUDED.dimensions,
         vector_1024 = EXCLUDED.vector_1024,
         halfvec_2048 = EXCLUDED.halfvec_2048,
         vector_raw = EXCLUDED.vector_raw,
         l2_norm = EXCLUDED.l2_norm,
         vector_sha256 = EXCLUDED.vector_sha256,
         created_at = now()`,
      [
        tenantId,
        input.passageId,
        input.embeddingSpaceId,
        input.namespace,
        input.observationId,
        input.modelFingerprint,
        input.vector.length,
        v1024,
        hv2048,
        vRaw,
        norm,
        digest,
      ],
    )
  }

  /**
   * Attach or update dense embeddings on active, non-tombstoned Layer 0 passages bound to
   * `(embeddingSpaceId, modelFingerprint)`.
   * @param ctx - Authenticated tenant context.
   * @param input - Passage embedding batch.
   * @returns Number of active passages updated.
   */
  async upsertPassageEmbeddings(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly embeddingSpaceId: string
      readonly modelFingerprint: string
      readonly embeddings: readonly { readonly passageId: string; readonly vector: readonly number[] }[]
    },
  ): Promise<number> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      let updated = 0
      for (const item of input.embeddings) {
        const pRes = await client.query<{ observation_id: string; retention_status: RetentionStatus }>(
          `SELECT observation_id, retention_status FROM memory.raw_passages
           WHERE tenant_id = $1 AND namespace = $2 AND passage_id = $3`,
          [ctx.tenantId, input.namespace, item.passageId],
        )
        const pRow = pRes.rows[0]
        if (pRow === undefined || pRow.retention_status !== 'active') continue
        const tombRes = await client.query<{ found: number }>(
          `SELECT 1 AS found FROM memory.layer0_tombstones
           WHERE tenant_id = $1 AND target_type = 'passage' AND target_id = $2
           UNION ALL
           SELECT 1 AS found FROM memory.tombstones
           WHERE tenant_id = $1 AND target_type = 'observation' AND target_id = $3
           LIMIT 1`,
          [ctx.tenantId, item.passageId, pRow.observation_id],
        )
        if (tombRes.rows.length > 0) continue

        await this.#upsertPassageEmbeddingWithClient(client, ctx.tenantId, {
          namespace: input.namespace,
          passageId: item.passageId,
          observationId: pRow.observation_id,
          embeddingSpaceId: input.embeddingSpaceId,
          modelFingerprint: input.modelFingerprint,
          vector: item.vector,
        })
        await client.query(
          `UPDATE memory.raw_passages
           SET embedding_space_id = $4, embedding_model_fingerprint = $5
           WHERE tenant_id = $1 AND namespace = $2 AND passage_id = $3`,
          [ctx.tenantId, input.namespace, item.passageId, input.embeddingSpaceId, input.modelFingerprint],
        )
        updated += 1
      }
      return updated
    })
  }

  /**
   * Execute ParadeDB BM25 lexical search over active, non-tombstoned Layer 0 passages via the
   * fail-closed `SECURITY DEFINER` function `memory.search_passages_bm25`.
   * @param ctx - Authenticated tenant context.
   * @param input - Passage BM25 search query.
   * @returns Ranked hits hydrated with full {@link PgRawPassageRow}.
   */
  async searchPassagesBm25(
    ctx: TenantContext,
    input: {
      readonly query: string
      readonly scopeIds: readonly string[]
      readonly sessionId?: string
      readonly recordedAt?: Date | string
      readonly topK: number
    },
  ): Promise<readonly { readonly passage: PgRawPassageRow; readonly score: number; readonly rank: number }[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    const textQuery = input.query.trim()
    const codeQuery = extractCodeTokens(textQuery)
    if (textQuery.length === 0 && codeQuery.length === 0) return []
    const recordedAt = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')
    const rawLimit = Math.max(input.topK * this.#spec.bm25OverfetchMultiplier, this.#spec.bm25OverfetchFloor)

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const bm25Res = await client.query<{ passage_id: string; bm25_score: number }>(
        `SELECT passage_id, bm25_score
         FROM memory.search_passages_bm25($1, $2, $3::text[], $4, $5, $6)`,
        [textQuery, codeQuery, [...sortUniqueIds(input.scopeIds)], input.sessionId ?? null, recordedAt, rawLimit],
      )
      if (bm25Res.rows.length === 0) return []
      const ids = bm25Res.rows.map(r => r.passage_id)
      const scoreById = new Map(bm25Res.rows.map(r => [r.passage_id, r.bm25_score]))
      const rowsRes = await client.query<RawPassageDbRow>(
        `SELECT * FROM memory.raw_passages
         WHERE tenant_id = $1 AND passage_id = ANY($2::text[]) AND retention_status = 'active'`,
        [ctx.tenantId, ids],
      )
      const byId = new Map(rowsRes.rows.map(r => [r.passage_id, mapPassageRow(r)]))
      const out: { readonly passage: PgRawPassageRow; readonly score: number; readonly rank: number }[] = []
      for (const pid of ids) {
        if (out.length >= input.topK) break
        const passage = byId.get(pid)
        const score = scoreById.get(pid) ?? 0
        if (passage === undefined || score <= 0) continue
        out.push({ passage, score, rank: out.length + 1 })
      }
      return out
    })
  }

  /**
   * Execute space-isolated pgvector cosine search over active, non-tombstoned Layer 0 passages.
   * @param ctx - Authenticated tenant context.
   * @param input - Dense passage search query.
   * @returns Ranked hits strictly within `input.embeddingSpaceId`.
   */
  async searchPassagesDense(
    ctx: TenantContext,
    input: {
      readonly embeddingSpaceId: string
      readonly queryVector: readonly number[]
      readonly scopeIds: readonly string[]
      readonly sessionId?: string
      readonly recordedAt?: Date | string
      readonly topK: number
    },
  ): Promise<readonly { readonly passage: PgRawPassageRow; readonly score: number; readonly rank: number }[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    let norm: number
    let literal: string
    try {
      norm = computeVectorL2Norm(input.queryVector)
      literal = formatPgVectorLiteral(input.queryVector)
    } catch (err: unknown) {
      throw new EmbeddingSpaceError(err instanceof Error ? err.message : 'Invalid query vector', {
        embeddingSpaceId: input.embeddingSpaceId,
      })
    }
    if (norm <= this.#spec.minVectorL2Norm) {
      throw new EmbeddingSpaceError('Refusing zero or near-zero norm query vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        l2Norm: norm,
      })
    }
    const recordedAt = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const spaceRes = await client.query<{ dimensions: number }>(
        `SELECT dimensions FROM memory.embedding_spaces
         WHERE tenant_id = $1 AND embedding_space_id = $2`,
        [ctx.tenantId, input.embeddingSpaceId],
      )
      const space = spaceRes.rows[0]
      if (space !== undefined && space.dimensions !== input.queryVector.length) {
        throw new EmbeddingSpaceError(
          `Query vector dimension ${String(input.queryVector.length)} does not match space '${input.embeddingSpaceId}' (${String(space.dimensions)})`,
          { embeddingSpaceId: input.embeddingSpaceId, expected: space.dimensions, actual: input.queryVector.length },
        )
      }

      const distanceExpr = input.queryVector.length === 1024
        ? 'pe.vector_1024 <=> $3::vector(1024)'
        : input.queryVector.length === 2048
          ? 'pe.halfvec_2048 <=> $3::halfvec(2048)'
          : 'pe.vector_raw <=> $3::vector'
      const nonNullCol = input.queryVector.length === 1024
        ? 'pe.vector_1024 IS NOT NULL'
        : input.queryVector.length === 2048
          ? 'pe.halfvec_2048 IS NOT NULL'
          : 'pe.vector_raw IS NOT NULL'

      await client.query(`SET LOCAL hnsw.ef_search = ${String(this.#spec.defaultHnswEfSearch)}`)
      const res = await client.query<RawPassageDbRow & { similarity: number }>(
        `SELECT rp.*, (1.0 - (${distanceExpr}))::double precision AS similarity
         FROM memory.passage_embeddings pe
         INNER JOIN memory.raw_passages rp
           ON rp.tenant_id = pe.tenant_id AND rp.passage_id = pe.passage_id
         WHERE pe.tenant_id = $1
           AND pe.embedding_space_id = $2
           AND pe.namespace = ANY($4::text[])
           AND ${nonNullCol}
           AND rp.retention_status = 'active'
           AND ($5::text IS NULL OR rp.session_id = $5)
           AND ($6::timestamptz IS NULL OR rp.recorded_at <= $6)
           AND NOT EXISTS (
             SELECT 1 FROM memory.layer0_tombstones lt
             WHERE lt.tenant_id = $1 AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1
               AND (
                 (t.target_type = 'observation' AND t.target_id = rp.observation_id)
                 OR (t.target_type = 'scope' AND t.scope_id = rp.namespace)
               )
           )
         ORDER BY ${distanceExpr} ASC, rp.passage_id ASC
         LIMIT $7`,
        [
          ctx.tenantId,
          input.embeddingSpaceId,
          literal,
          [...sortUniqueIds(input.scopeIds)],
          input.sessionId ?? null,
          recordedAt,
          input.topK,
        ],
      )
      return res.rows.map((r, idx) => ({
        passage: mapPassageRow(r),
        score: r.similarity,
        rank: idx + 1,
      }))
    })
  }

  /**
   * Fetch active, non-tombstoned Layer 0 passages by explicit IDs within authorized scopes.
   * @param ctx - Authenticated tenant context.
   * @param scopeIds - Authorized namespaces.
   * @param passageIds - Requested passage IDs.
   * @param recordedAt - Optional recorded-time cutoff.
   * @returns Live passages in requested order.
   */
  async getPassagesByIds(
    ctx: TenantContext,
    scopeIds: readonly string[],
    passageIds: readonly string[],
    recordedAt?: Date | string,
  ): Promise<readonly PgRawPassageRow[]> {
    if (scopeIds.length === 0 || passageIds.length === 0) return []
    const cutoff = recordedAt === undefined ? null : toUtcDate(recordedAt, 'recordedAt')
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<RawPassageDbRow>(
        `SELECT rp.* FROM memory.raw_passages rp
         WHERE rp.tenant_id = $1
           AND rp.namespace = ANY($2::text[])
           AND rp.passage_id = ANY($3::text[])
           AND rp.retention_status = 'active'
           AND ($4::timestamptz IS NULL OR rp.recorded_at <= $4)
           AND NOT EXISTS (
             SELECT 1 FROM memory.layer0_tombstones lt
             WHERE lt.tenant_id = $1 AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1
               AND (
                 (t.target_type = 'observation' AND t.target_id = rp.observation_id)
                 OR (t.target_type = 'scope' AND t.scope_id = rp.namespace)
               )
           )`,
        [ctx.tenantId, [...sortUniqueIds(scopeIds)], [...passageIds], cutoff],
      )
      const byId = new Map(res.rows.map(r => [r.passage_id, mapPassageRow(r)]))
      const out: PgRawPassageRow[] = []
      for (const pid of passageIds) {
        const found = byId.get(pid)
        if (found !== undefined) out.push(found)
      }
      return out
    })
  }

  /**
   * Fetch `±windowRadius` neighbor passages strictly within `(tenantId, namespace, sessionId)`
   * ordered by `(sequence ASC, passage_ordinal ASC)` and capped at `maxPassages`.
   * @param ctx - Authenticated tenant context.
   * @param input - Window anchor and bounds.
   * @returns Ordered neighboring live passages.
   */
  async fetchPassageNeighborWindow(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly sessionId: string
      readonly centerSequence: number
      readonly windowRadius: number
      readonly recordedAt: Date | string
      readonly maxPassages: number
    },
  ): Promise<readonly PgRawPassageRow[]> {
    if (input.maxPassages <= 0) return []
    const radius = Math.max(0, Math.trunc(input.windowRadius))
    const lowSeq = Math.max(0, Math.trunc(input.centerSequence) - radius)
    const highSeq = Math.trunc(input.centerSequence) + radius
    const cutoff = toUtcDate(input.recordedAt, 'recordedAt')

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<RawPassageDbRow>(
        `SELECT rp.* FROM memory.raw_passages rp
         WHERE rp.tenant_id = $1
           AND rp.namespace = $2
           AND rp.session_id = $3
           AND rp.sequence BETWEEN $4 AND $5
           AND rp.retention_status = 'active'
           AND rp.recorded_at <= $6
           AND NOT EXISTS (
             SELECT 1 FROM memory.layer0_tombstones lt
             WHERE lt.tenant_id = $1 AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1
               AND (
                 (t.target_type = 'observation' AND t.target_id = rp.observation_id)
                 OR (t.target_type = 'scope' AND t.scope_id = rp.namespace)
               )
           )
         ORDER BY rp.sequence ASC, rp.passage_ordinal ASC
         LIMIT $7`,
        [ctx.tenantId, input.namespace, input.sessionId, lowSeq, highSeq, cutoff, input.maxPassages],
      )
      return res.rows.map(mapPassageRow)
    })
  }

  /**
   * Save a structured environment/workflow trajectory idempotently by `(tenant_id, namespace, content_hash)`.
   * @param ctx - Authenticated tenant context.
   * @param input - Trajectory record payload.
   * @returns Trajectory ID and deduplication indicator.
   */
  async saveTrajectory(
    ctx: TenantContext,
    input: PgSaveTrajectoryInput,
  ): Promise<{ readonly trajectoryId: string; readonly dedupHit: boolean }> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const existing = await client.query<{ trajectory_id: string }>(
        `SELECT trajectory_id FROM memory.trajectories
         WHERE tenant_id = $1 AND namespace = $2 AND content_hash = $3
         LIMIT 1`,
        [ctx.tenantId, input.namespace, input.contentHash],
      )
      const found = existing.rows[0]
      if (found !== undefined) {
        return { trajectoryId: found.trajectory_id, dedupHit: true }
      }

      const searchText = [
        input.environmentId,
        input.domain,
        input.goal,
        input.stateBefore,
        input.actionTaken,
        input.stateAfter,
        input.pitfallOrConstraint ?? '',
        ...input.preconditions,
      ].join(' ')
      const searchTextCode = extractCodeTokens(searchText)
      const eventTime = input.eventTime === null ? null : toUtcDate(input.eventTime, 'eventTime')
      const recordedAt = toUtcDate(input.recordedAt, 'recordedAt')

      await client.query(
        `INSERT INTO memory.trajectories (
           doc_id, tenant_id, trajectory_id, namespace, observation_id, episode_id, session_id, sequence,
           environment_id, domain, goal, state_before, action_taken, state_after, outcome,
           pitfall_or_constraint, preconditions, source_refs, content_hash, search_text, search_text_code,
           retention_status, event_time, recorded_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8,
           $9, $10, $11, $12, $13, $14, $15,
           $16, $17::text[], $18::jsonb, $19, $20, $21,
           $22, $23, $24
         )`,
        [
          `${ctx.tenantId}:${input.trajectoryId}`,
          ctx.tenantId,
          input.trajectoryId,
          input.namespace,
          input.observationId,
          input.episodeId,
          input.sessionId,
          input.sequence,
          input.environmentId,
          input.domain,
          input.goal,
          input.stateBefore,
          input.actionTaken,
          input.stateAfter,
          input.outcome,
          input.pitfallOrConstraint,
          [...input.preconditions],
          JSON.stringify(input.sourceRefs),
          input.contentHash,
          searchText,
          searchTextCode,
          input.retentionStatus,
          eventTime,
          recordedAt,
        ],
      )
      return { trajectoryId: input.trajectoryId, dedupHit: false }
    })
  }

  /**
   * Search active, non-tombstoned trajectories by scope, environment/domain/outcome, ParadeDB BM25,
   * and precondition overlap.
   * @param ctx - Authenticated tenant context.
   * @param input - Trajectory search filters.
   * @returns Ranked matching trajectories.
   */
  async searchTrajectories(
    ctx: TenantContext,
    input: {
      readonly scopeIds: readonly string[]
      readonly query: string
      readonly environmentId?: string
      readonly domain?: string
      readonly outcome?: 'succeeded' | 'failed' | 'partial' | 'unknown'
      readonly preconditions?: readonly string[]
      readonly recordedAt: Date | string
      readonly topK: number
    },
  ): Promise<readonly PgTrajectoryRow[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    const cutoff = toUtcDate(input.recordedAt, 'recordedAt')
    const sortedScopes = [...sortUniqueIds(input.scopeIds)]
    const textQuery = input.query.trim()
    const codeQuery = extractCodeTokens(textQuery)

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const bm25Scores = new Map<string, number>()
      if (textQuery.length > 0 || codeQuery.length > 0) {
        const bm25Res = await client.query<{ trajectory_id: string; bm25_score: number }>(
          `SELECT trajectory_id, bm25_score
           FROM memory.search_trajectories_bm25($1, $2, $3::text[], $4, $5, $6, $7, $8)`,
          [
            textQuery,
            codeQuery,
            sortedScopes,
            input.environmentId ?? null,
            input.domain ?? null,
            input.outcome ?? null,
            cutoff,
            Math.max(input.topK * this.#spec.bm25OverfetchMultiplier, this.#spec.bm25OverfetchFloor),
          ],
        )
        for (const r of bm25Res.rows) {
          bm25Scores.set(r.trajectory_id, r.bm25_score)
        }
      }

      const rowsRes = await client.query<TrajectoryDbRow>(
        `SELECT tr.* FROM memory.trajectories tr
         WHERE tr.tenant_id = $1
           AND tr.namespace = ANY($2::text[])
           AND tr.retention_status = 'active'
           AND tr.recorded_at <= $3
           AND ($4::text IS NULL OR tr.environment_id = $4)
           AND ($5::text IS NULL OR tr.domain = $5)
           AND ($6::text IS NULL OR tr.outcome = $6)
           AND NOT EXISTS (
             SELECT 1 FROM memory.layer0_tombstones lt
             WHERE lt.tenant_id = $1 AND lt.target_type = 'trajectory' AND lt.target_id = tr.trajectory_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1
               AND (
                 (t.target_type = 'observation' AND t.target_id = tr.observation_id)
                 OR (t.target_type = 'scope' AND t.scope_id = tr.namespace)
               )
           )`,
        [ctx.tenantId, sortedScopes, cutoff, input.environmentId ?? null, input.domain ?? null, input.outcome ?? null],
      )

      const wantedPre = new Set((input.preconditions ?? []).map(p => p.trim().toLowerCase()).filter(p => p.length > 0))
      const scored: { readonly row: PgTrajectoryRow; readonly score: number }[] = []
      for (const dbRow of rowsRes.rows) {
        const mapped = mapTrajectoryRow(dbRow)
        const bm25 = bm25Scores.get(mapped.trajectoryId) ?? 0
        let preOverlap = 0
        if (wantedPre.size > 0 && mapped.preconditions.length > 0) {
          let matched = 0
          for (const pre of mapped.preconditions) {
            if (wantedPre.has(pre.trim().toLowerCase())) matched += 1
          }
          preOverlap = matched / wantedPre.size
        }
        if ((textQuery.length > 0 || codeQuery.length > 0) && bm25 <= 0 && preOverlap <= 0) continue
        scored.push({ row: mapped, score: bm25 + preOverlap })
      }

      scored.sort(
        (a, b) =>
          b.score - a.score
          || b.row.recordedAt.getTime() - a.row.recordedAt.getTime()
          || a.row.trajectoryId.localeCompare(b.row.trajectoryId),
      )
      return scored.slice(0, input.topK).map(s => s.row)
    })
  }
}
