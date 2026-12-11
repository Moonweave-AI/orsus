/**
 * PostgreSQL 17 + pgvector + ParadeDB BM25 repository for v3 MemCells (coherent multi-turn
 * dialogue windows), consolidated Mental Models (evolving reflection pages), and Graphiti-style
 * active entity graph edge invalidation.
 * @module @moonweaveai/orsus-experimental-memory-pg/src/repos/v3-memcells
 */

import type { PoolClient } from 'pg'
import { parsePgInt, PgConnectionManager, sortUniqueIds, toUtcDate } from '../connection.ts'
import { EmbeddingSpaceError, ValidationError } from '../errors.ts'
import { computeVectorL2Norm, formatPgVectorLiteral, sha256Hex } from '../hashing.ts'
import type { RetentionStatus, TenantContext } from '../types.ts'

/** Validated configuration for {@link MemCellAndMentalModelRepository}. */
export interface MemCellRepositoryConfig {
  /** Minimum accepted Euclidean L2 norm for stored/query vectors (default `1e-6`, Section 9.6.2). */
  readonly minVectorL2Norm?: number
  /** Over-fetch multiplier applied before post-BM25 filtering (default `4`). */
  readonly bm25OverfetchMultiplier?: number
  /** Minimum raw BM25 candidate fetch floor (default `64`). */
  readonly bm25OverfetchFloor?: number
  /** Default HNSW `ef_search` for pgvector queries (default `64`). */
  readonly defaultHnswEfSearch?: number
}

/** Resolved immutable specification for {@link MemCellAndMentalModelRepository}. */
export interface ResolvedMemCellRepositorySpec {
  readonly minVectorL2Norm: number
  readonly bm25OverfetchMultiplier: number
  readonly bm25OverfetchFloor: number
  readonly defaultHnswEfSearch: number
}

/**
 * Resolve and validate {@link MemCellRepositoryConfig}.
 * @param config - Optional caller configuration.
 * @returns Validated immutable specification.
 */
export function resolveMemCellRepositoryConfig(
  config: MemCellRepositoryConfig = {},
): ResolvedMemCellRepositorySpec {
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

/** Classification of consolidated v3 Mental Models. */
export type PgMentalModelKind = 'profile' | 'entity' | 'topic'

/** Persisted v3 MemCell row in PostgreSQL. */
export interface PgMemCellRow {
  readonly tenantId: string
  readonly memcellId: string
  readonly namespace: string
  readonly sessionId: string
  readonly seqStart: number
  readonly seqEnd: number
  readonly observationIds: readonly string[]
  readonly sourceEventIds: readonly string[]
  readonly timeStart: Date | null
  readonly timeEnd: Date | null
  readonly text: string
  readonly contentHash: string
  readonly retentionStatus: RetentionStatus
  readonly embeddingSpaceId: string
  readonly embeddingModelFingerprint: string | null
  readonly createdAt: Date
}

/** Input for committing a v3 MemCell idempotently by `(tenant_id, namespace, content_hash)`. */
export interface PgCommitMemCellInput {
  readonly memcellId: string
  readonly namespace: string
  readonly sessionId: string
  readonly seqStart: number
  readonly seqEnd: number
  readonly observationIds: readonly string[]
  readonly sourceEventIds: readonly string[]
  readonly timeStart: Date | string | null
  readonly timeEnd: Date | string | null
  readonly text: string
  readonly contentHash: string
  readonly retentionStatus: RetentionStatus
  readonly embeddingSpaceId: string
  readonly embeddingModelFingerprint?: string | null
  readonly embeddingVector?: readonly number[]
  readonly createdAt: Date | string
}

/** Persisted v3 Mental Model row in PostgreSQL. */
export interface PgMentalModelRow {
  readonly tenantId: string
  readonly modelId: string
  readonly namespace: string
  readonly modelKey: string
  readonly modelKind: PgMentalModelKind
  readonly title: string
  readonly content: string
  readonly sourceFactIds: readonly string[]
  readonly sourceMemcellIds: readonly string[]
  readonly sourceObservationIds: readonly string[]
  readonly version: number
  readonly dirty: boolean
  readonly contentHash: string
  readonly retentionStatus: RetentionStatus
  readonly embeddingSpaceId: string
  readonly updatedAt: Date
}

/** Input for upserting an evolving Mental Model keyed by `(tenant_id, namespace, model_key)`. */
export interface PgUpsertMentalModelInput {
  readonly modelId: string
  readonly namespace: string
  readonly modelKey: string
  readonly modelKind: PgMentalModelKind
  readonly title: string
  readonly content: string
  readonly sourceFactIds: readonly string[]
  readonly sourceMemcellIds: readonly string[]
  readonly sourceObservationIds: readonly string[]
  readonly version: number
  readonly dirty: boolean
  readonly contentHash: string
  readonly embeddingSpaceId: string
  readonly embeddingVector?: readonly number[]
  readonly updatedAt: Date | string
}

interface MemCellDbRow {
  tenant_id: string
  memcell_id: string
  namespace: string
  session_id: string
  seq_start: string | number
  seq_end: string | number
  observation_ids: readonly string[]
  source_event_ids: readonly string[]
  time_start: Date | null
  time_end: Date | null
  text: string
  content_hash: string
  retention_status: RetentionStatus
  embedding_space_id: string
  embedding_model_fingerprint: string | null
  created_at: Date
}

interface MentalModelDbRow {
  tenant_id: string
  model_id: string
  namespace: string
  model_key: string
  model_kind: PgMentalModelKind
  title: string
  content: string
  source_fact_ids: readonly string[]
  source_memcell_ids: readonly string[]
  source_observation_ids: readonly string[]
  version: number
  dirty: boolean
  content_hash: string
  retention_status: RetentionStatus
  embedding_space_id: string
  updated_at: Date
}

function mapMemCellRow(r: MemCellDbRow): PgMemCellRow {
  return {
    tenantId: r.tenant_id,
    memcellId: r.memcell_id,
    namespace: r.namespace,
    sessionId: r.session_id,
    seqStart: parsePgInt(r.seq_start),
    seqEnd: parsePgInt(r.seq_end),
    observationIds: [...r.observation_ids],
    sourceEventIds: [...r.source_event_ids],
    timeStart: r.time_start,
    timeEnd: r.time_end,
    text: r.text,
    contentHash: r.content_hash,
    retentionStatus: r.retention_status,
    embeddingSpaceId: r.embedding_space_id,
    embeddingModelFingerprint: r.embedding_model_fingerprint,
    createdAt: r.created_at,
  }
}

function mapMentalModelRow(r: MentalModelDbRow): PgMentalModelRow {
  return {
    tenantId: r.tenant_id,
    modelId: r.model_id,
    namespace: r.namespace,
    modelKey: r.model_key,
    modelKind: r.model_kind,
    title: r.title,
    content: r.content,
    sourceFactIds: [...r.source_fact_ids],
    sourceMemcellIds: [...r.source_memcell_ids],
    sourceObservationIds: [...r.source_observation_ids],
    version: r.version,
    dirty: r.dirty,
    contentHash: r.content_hash,
    retentionStatus: r.retention_status,
    embeddingSpaceId: r.embedding_space_id,
    updatedAt: r.updated_at,
  }
}

function extractCodeTokens(text: string): string {
  const matches = text.match(/[A-Za-z0-9_./:-]{3,}/gu)
  return matches === null ? '' : [...new Set(matches)].join(' ')
}

function makeDocId(tenantId: string, prefix: string, objectId: string): string {
  return `${tenantId}:${prefix}:${objectId}`
}

/**
 * PostgreSQL 17 repository for v3 MemCells, consolidated Mental Models, and Graphiti-style
 * active entity edge invalidation, enforcing RLS, embedding-space isolation, and tombstones.
 */
export class MemCellAndMentalModelRepository {
  readonly #conn: PgConnectionManager
  readonly #spec: ResolvedMemCellRepositorySpec

  /**
   * Construct a v3 MemCell and Mental Model repository.
   * @param conn - Pooled PostgreSQL connection manager.
   * @param config - Optional validated repository tuning parameters.
   */
  constructor(conn: PgConnectionManager, config: MemCellRepositoryConfig = {}) {
    this.#conn = conn
    this.#spec = resolveMemCellRepositoryConfig(config)
  }

  async #upsertMemCellEmbeddingWithClient(
    client: PoolClient,
    tenantId: string,
    input: {
      readonly namespace: string
      readonly memcellId: string
      readonly embeddingSpaceId: string
      readonly modelFingerprint: string
      readonly vector: readonly number[]
    },
  ): Promise<void> {
    let norm: number
    try {
      norm = computeVectorL2Norm(input.vector)
    } catch (error) {
      throw new EmbeddingSpaceError('Invalid MemCell embedding vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        cause: error instanceof Error ? error.message : String(error),
      })
    }
    if (norm < this.#spec.minVectorL2Norm) {
      throw new EmbeddingSpaceError('MemCell embedding vector L2 norm is below minimum threshold', {
        embeddingSpaceId: input.embeddingSpaceId,
        norm,
      })
    }
    const lit = formatPgVectorLiteral(input.vector)
    const v1024 = input.vector.length === 1024 ? lit : null
    const hv2048 = input.vector.length === 2048 ? lit : null
    const vRaw = input.vector.length !== 1024 && input.vector.length !== 2048 ? lit : null
    const digest = sha256Hex(`${input.embeddingSpaceId}:${input.modelFingerprint}:${lit}`)
    await client.query(
      `INSERT INTO memory.memcell_embeddings (
         tenant_id, memcell_id, embedding_space_id, namespace, model_fingerprint,
         dimensions, vector_1024, halfvec_2048, vector_raw, l2_norm, vector_sha256
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::vector(1024), $8::halfvec(2048), $9::vector, $10, $11)
       ON CONFLICT (tenant_id, memcell_id, embedding_space_id)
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
        input.memcellId,
        input.embeddingSpaceId,
        input.namespace,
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

  async #upsertMentalModelEmbeddingWithClient(
    client: PoolClient,
    tenantId: string,
    input: {
      readonly namespace: string
      readonly modelId: string
      readonly embeddingSpaceId: string
      readonly vector: readonly number[]
      readonly updatedAt: Date
    },
  ): Promise<void> {
    let norm: number
    try {
      norm = computeVectorL2Norm(input.vector)
    } catch (error) {
      throw new EmbeddingSpaceError('Invalid MentalModel embedding vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        cause: error instanceof Error ? error.message : String(error),
      })
    }
    if (norm < this.#spec.minVectorL2Norm) {
      throw new EmbeddingSpaceError('MentalModel embedding vector L2 norm is below minimum threshold', {
        embeddingSpaceId: input.embeddingSpaceId,
        norm,
      })
    }
    const lit = formatPgVectorLiteral(input.vector)
    const v1024 = input.vector.length === 1024 ? lit : null
    const hv2048 = input.vector.length === 2048 ? lit : null
    const vRaw = input.vector.length !== 1024 && input.vector.length !== 2048 ? lit : null
    const digest = sha256Hex(`${input.embeddingSpaceId}:${lit}`)
    await client.query(
      `INSERT INTO memory.mental_model_embeddings (
         tenant_id, model_id, embedding_space_id, namespace,
         dimensions, vector_1024, halfvec_2048, vector_raw, l2_norm, vector_sha256, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6::vector(1024), $7::halfvec(2048), $8::vector, $9, $10, $11)
       ON CONFLICT (tenant_id, model_id, embedding_space_id)
       DO UPDATE SET
         dimensions = EXCLUDED.dimensions,
         vector_1024 = EXCLUDED.vector_1024,
         halfvec_2048 = EXCLUDED.halfvec_2048,
         vector_raw = EXCLUDED.vector_raw,
         l2_norm = EXCLUDED.l2_norm,
         vector_sha256 = EXCLUDED.vector_sha256,
         updated_at = EXCLUDED.updated_at`,
      [
        tenantId,
        input.modelId,
        input.embeddingSpaceId,
        input.namespace,
        input.vector.length,
        v1024,
        hv2048,
        vRaw,
        norm,
        digest,
        input.updatedAt,
      ],
    )
  }

  /**
   * Commit one coherent multi-turn MemCell idempotently on `(tenant_id, namespace, content_hash)`.
   * @param ctx - Authenticated tenant context.
   * @param input - MemCell payload.
   * @returns Committed MemCell row and deduplication flag.
   */
  async commitMemCell(
    ctx: TenantContext,
    input: PgCommitMemCellInput,
  ): Promise<{ readonly memcell: PgMemCellRow; readonly dedupHit: boolean }> {
    const timeStart = input.timeStart === null ? null : toUtcDate(input.timeStart, 'timeStart')
    const timeEnd = input.timeEnd === null ? null : toUtcDate(input.timeEnd, 'timeEnd')
    const createdAt = toUtcDate(input.createdAt, 'createdAt')
    const codeText = extractCodeTokens(input.text)

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const existing = await client.query<MemCellDbRow>(
        `SELECT * FROM memory.memcells
         WHERE tenant_id = $1 AND namespace = $2 AND content_hash = $3`,
        [ctx.tenantId, input.namespace, input.contentHash],
      )
      const row = existing.rows[0]
      if (row !== undefined) {
        if (input.embeddingVector !== undefined && input.embeddingSpaceId.length > 0) {
          await this.#upsertMemCellEmbeddingWithClient(client, ctx.tenantId, {
            namespace: input.namespace,
            memcellId: row.memcell_id,
            embeddingSpaceId: input.embeddingSpaceId,
            modelFingerprint: input.embeddingModelFingerprint ?? input.embeddingSpaceId,
            vector: input.embeddingVector,
          })
        }
        return { memcell: mapMemCellRow(row), dedupHit: true }
      }

      const ins = await client.query<MemCellDbRow>(
        `INSERT INTO memory.memcells (
           doc_id, tenant_id, memcell_id, namespace, session_id, seq_start, seq_end,
           observation_ids, source_event_ids, time_start, time_end, text, search_text_code,
           content_hash, retention_status, embedding_space_id, embedding_model_fingerprint, created_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8::text[], $9::text[], $10, $11, $12, $13,
           $14, $15, $16, $17, $18
         ) RETURNING *`,
        [
          makeDocId(ctx.tenantId, 'mc', input.memcellId),
          ctx.tenantId,
          input.memcellId,
          input.namespace,
          input.sessionId,
          input.seqStart,
          input.seqEnd,
          [...input.observationIds],
          [...input.sourceEventIds],
          timeStart,
          timeEnd,
          input.text,
          codeText,
          input.contentHash,
          input.retentionStatus,
          input.embeddingSpaceId,
          input.embeddingModelFingerprint ?? null,
          createdAt,
        ],
      )
      const inserted = ins.rows[0]
      if (inserted === undefined) {
        throw new ValidationError('MemCell insert returned no row', { memcellId: input.memcellId })
      }
      if (input.embeddingVector !== undefined && input.embeddingSpaceId.length > 0) {
        await this.#upsertMemCellEmbeddingWithClient(client, ctx.tenantId, {
          namespace: input.namespace,
          memcellId: input.memcellId,
          embeddingSpaceId: input.embeddingSpaceId,
          modelFingerprint: input.embeddingModelFingerprint ?? input.embeddingSpaceId,
          vector: input.embeddingVector,
        })
      }
      return { memcell: mapMemCellRow(inserted), dedupHit: false }
    })
  }

  /**
   * Attach or update dense embeddings on active, non-tombstoned MemCells bound to one space.
   * @param ctx - Authenticated tenant context.
   * @param input - MemCell embeddings batch.
   * @returns Number of active MemCells updated.
   */
  async upsertMemCellEmbeddings(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly embeddingSpaceId: string
      readonly modelFingerprint: string
      readonly embeddings: readonly { readonly memcellId: string; readonly vector: readonly number[] }[]
    },
  ): Promise<number> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      let updated = 0
      for (const item of input.embeddings) {
        const mcRes = await client.query<{ retention_status: RetentionStatus; observation_ids: readonly string[] }>(
          `SELECT retention_status, observation_ids FROM memory.memcells
           WHERE tenant_id = $1 AND namespace = $2 AND memcell_id = $3`,
          [ctx.tenantId, input.namespace, item.memcellId],
        )
        const mcRow = mcRes.rows[0]
        if (mcRow === undefined || mcRow.retention_status !== 'active') continue
        const tombRes = await client.query<{ found: number }>(
          `SELECT 1 AS found FROM memory.v3_tombstones
           WHERE tenant_id = $1 AND target_type = 'memcell' AND target_id = $2
           UNION ALL
           SELECT 1 AS found FROM memory.tombstones
           WHERE tenant_id = $1 AND target_type = 'observation' AND target_id = ANY($3::text[])
           LIMIT 1`,
          [ctx.tenantId, item.memcellId, [...mcRow.observation_ids]],
        )
        if (tombRes.rows.length > 0) continue

        await this.#upsertMemCellEmbeddingWithClient(client, ctx.tenantId, {
          namespace: input.namespace,
          memcellId: item.memcellId,
          embeddingSpaceId: input.embeddingSpaceId,
          modelFingerprint: input.modelFingerprint,
          vector: item.vector,
        })
        await client.query(
          `UPDATE memory.memcells
           SET embedding_space_id = $4, embedding_model_fingerprint = $5
           WHERE tenant_id = $1 AND namespace = $2 AND memcell_id = $3`,
          [ctx.tenantId, input.namespace, item.memcellId, input.embeddingSpaceId, input.modelFingerprint],
        )
        updated += 1
      }
      return updated
    })
  }

  /**
   * Execute ParadeDB BM25 lexical search over active, non-tombstoned MemCells.
   * @param ctx - Authenticated tenant context.
   * @param input - MemCell BM25 search query.
   * @returns Ranked hits hydrated with full {@link PgMemCellRow}.
   */
  async searchMemCellsBm25(
    ctx: TenantContext,
    input: {
      readonly query: string
      readonly scopeIds: readonly string[]
      readonly sessionId?: string
      readonly recordedAt?: Date | string
      readonly topK: number
    },
  ): Promise<readonly { readonly memcell: PgMemCellRow; readonly score: number; readonly rank: number }[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    const textQuery = input.query.trim()
    const codeQuery = extractCodeTokens(textQuery)
    if (textQuery.length === 0 && codeQuery.length === 0) return []
    const recordedAt = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')
    const rawLimit = Math.max(input.topK * this.#spec.bm25OverfetchMultiplier, this.#spec.bm25OverfetchFloor)

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const bm25Res = await client.query<{ memcell_id: string; bm25_score: number }>(
        `SELECT memcell_id, bm25_score
         FROM memory.search_memcells_bm25($1, $2, $3::text[], $4, $5, $6)`,
        [textQuery, codeQuery, [...sortUniqueIds(input.scopeIds)], input.sessionId ?? null, recordedAt, rawLimit],
      )
      if (bm25Res.rows.length === 0) return []
      const ids = bm25Res.rows.map(r => r.memcell_id)
      const scoreById = new Map(bm25Res.rows.map(r => [r.memcell_id, r.bm25_score]))
      const rowsRes = await client.query<MemCellDbRow>(
        `SELECT * FROM memory.memcells
         WHERE tenant_id = $1 AND memcell_id = ANY($2::text[]) AND retention_status = 'active'`,
        [ctx.tenantId, ids],
      )
      const byId = new Map(rowsRes.rows.map(r => [r.memcell_id, mapMemCellRow(r)]))
      const out: { readonly memcell: PgMemCellRow; readonly score: number; readonly rank: number }[] = []
      for (const id of ids) {
        if (out.length >= input.topK) break
        const memcell = byId.get(id)
        const score = scoreById.get(id) ?? 0
        if (memcell === undefined || score <= 0) continue
        out.push({ memcell, score, rank: out.length + 1 })
      }
      return out
    })
  }

  /**
   * Execute space-isolated pgvector cosine search over active, non-tombstoned MemCells.
   * @param ctx - Authenticated tenant context.
   * @param input - MemCell dense search query.
   * @returns Ranked hits strictly within `input.embeddingSpaceId`.
   */
  async searchMemCellsDense(
    ctx: TenantContext,
    input: {
      readonly embeddingSpaceId: string
      readonly queryVector: readonly number[]
      readonly scopeIds: readonly string[]
      readonly sessionId?: string
      readonly recordedAt?: Date | string
      readonly topK: number
    },
  ): Promise<readonly { readonly memcell: PgMemCellRow; readonly score: number; readonly rank: number }[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    let norm: number
    try {
      norm = computeVectorL2Norm(input.queryVector)
    } catch (error) {
      throw new EmbeddingSpaceError('Invalid MemCell query vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        cause: error instanceof Error ? error.message : String(error),
      })
    }
    if (norm < this.#spec.minVectorL2Norm) {
      throw new EmbeddingSpaceError('MemCell query vector norm is below minimum threshold', {
        embeddingSpaceId: input.embeddingSpaceId,
        norm,
      })
    }
    const lit = formatPgVectorLiteral(input.queryVector)
    const recordedAt = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')
    const sortedScopes = [...sortUniqueIds(input.scopeIds)]
    const vecExpr = input.queryVector.length === 1024
      ? 'me.vector_1024 <=> $1::vector(1024)'
      : input.queryVector.length === 2048
        ? 'me.halfvec_2048 <=> $1::halfvec(2048)'
        : 'me.vector_raw <=> $1::vector'
    const notNullCol = input.queryVector.length === 1024
      ? 'me.vector_1024 IS NOT NULL'
      : input.queryVector.length === 2048
        ? 'me.halfvec_2048 IS NOT NULL'
        : 'me.vector_raw IS NOT NULL'

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      await client.query(`SET LOCAL hnsw.ef_search = ${String(this.#spec.defaultHnswEfSearch)}`)
      const res = await client.query<MemCellDbRow & { similarity: number }>(
        `SELECT mc.*, (1.0 - (${vecExpr}))::double precision AS similarity
         FROM memory.memcell_embeddings me
         JOIN memory.memcells mc
           ON mc.tenant_id = me.tenant_id AND mc.memcell_id = me.memcell_id
         WHERE me.tenant_id = $2
           AND me.embedding_space_id = $3
           AND me.namespace = ANY($4::text[])
           AND me.dimensions = $5
           AND ${notNullCol}
           AND mc.retention_status = 'active'
           AND ($6::text IS NULL OR mc.session_id = $6)
           AND ($7::timestamptz IS NULL OR mc.created_at <= $7)
           AND NOT EXISTS (
             SELECT 1 FROM memory.v3_tombstones vt
             WHERE vt.tenant_id = $2 AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $2
               AND (
                 (t.target_type = 'observation' AND t.target_id = ANY(mc.observation_ids))
                 OR (t.target_type = 'scope' AND t.scope_id = mc.namespace)
               )
           )
         ORDER BY ${vecExpr} ASC, mc.memcell_id ASC
         LIMIT $8`,
        [
          lit,
          ctx.tenantId,
          input.embeddingSpaceId,
          sortedScopes,
          input.queryVector.length,
          input.sessionId ?? null,
          recordedAt,
          input.topK,
        ],
      )
      return res.rows.map((r, idx) => ({
        memcell: mapMemCellRow(r),
        score: r.similarity,
        rank: idx + 1,
      }))
    })
  }

  /**
   * Fetch active, non-tombstoned MemCells by explicit IDs within authorized scopes.
   * @param ctx - Authenticated tenant context.
   * @param scopeIds - Authorized scopes.
   * @param memcellIds - Requested MemCell IDs.
   * @param recordedAt - Optional recorded-time cutoff.
   * @returns Matching live MemCells in requested order.
   */
  async getMemCellsByIds(
    ctx: TenantContext,
    scopeIds: readonly string[],
    memcellIds: readonly string[],
    recordedAt?: Date | string,
  ): Promise<readonly PgMemCellRow[]> {
    if (scopeIds.length === 0 || memcellIds.length === 0) return []
    const cutoff = recordedAt === undefined ? null : toUtcDate(recordedAt, 'recordedAt')
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<MemCellDbRow>(
        `SELECT mc.* FROM memory.memcells mc
         WHERE mc.tenant_id = $1
           AND mc.namespace = ANY($2::text[])
           AND mc.memcell_id = ANY($3::text[])
           AND mc.retention_status = 'active'
           AND ($4::timestamptz IS NULL OR mc.created_at <= $4)
           AND NOT EXISTS (
             SELECT 1 FROM memory.v3_tombstones vt
             WHERE vt.tenant_id = $1 AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1
               AND (
                 (t.target_type = 'observation' AND t.target_id = ANY(mc.observation_ids))
                 OR (t.target_type = 'scope' AND t.scope_id = mc.namespace)
               )
           )`,
        [ctx.tenantId, [...sortUniqueIds(scopeIds)], [...memcellIds], cutoff],
      )
      const byId = new Map(res.rows.map(r => [r.memcell_id, mapMemCellRow(r)]))
      const out: PgMemCellRow[] = []
      for (const id of memcellIds) {
        const found = byId.get(id)
        if (found !== undefined) out.push(found)
      }
      return out
    })
  }

  /**
   * Upsert one evolving Mental Model keyed by `(tenant_id, namespace, model_key)`, monotonically
   * incrementing `version` on updates and refreshing ParadeDB BM25 + optional pgvector embedding.
   * @param ctx - Authenticated tenant context.
   * @param input - Mental Model payload.
   * @returns Persisted Mental Model row.
   */
  async upsertMentalModel(ctx: TenantContext, input: PgUpsertMentalModelInput): Promise<PgMentalModelRow> {
    const updatedAt = toUtcDate(input.updatedAt, 'updatedAt')
    const searchText = `${input.title}\n${input.content}`
    const codeText = extractCodeTokens(searchText)

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const existing = await client.query<{ model_id: string; version: number }>(
        `SELECT model_id, version FROM memory.mental_models
         WHERE tenant_id = $1 AND namespace = $2 AND model_key = $3`,
        [ctx.tenantId, input.namespace, input.modelKey],
      )
      const resolvedId = existing.rows[0]?.model_id ?? input.modelId
      const nextVersion = existing.rows[0] !== undefined
        ? Math.max(existing.rows[0].version + 1, input.version)
        : Math.max(1, input.version)

      const res = await client.query<MentalModelDbRow>(
        `INSERT INTO memory.mental_models (
           doc_id, tenant_id, model_id, namespace, model_key, model_kind, title, content,
           search_text, search_text_code, source_fact_ids, source_memcell_ids, source_observation_ids,
           version, dirty, content_hash, retention_status, embedding_space_id, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8,
           $9, $10, $11::text[], $12::text[], $13::text[],
           $14, $15, $16, 'active', $17, $18
         )
         ON CONFLICT (tenant_id, namespace, model_key)
         DO UPDATE SET
           model_kind = EXCLUDED.model_kind,
           title = EXCLUDED.title,
           content = EXCLUDED.content,
           search_text = EXCLUDED.search_text,
           search_text_code = EXCLUDED.search_text_code,
           source_fact_ids = EXCLUDED.source_fact_ids,
           source_memcell_ids = EXCLUDED.source_memcell_ids,
           source_observation_ids = EXCLUDED.source_observation_ids,
           version = EXCLUDED.version,
           dirty = EXCLUDED.dirty,
           content_hash = EXCLUDED.content_hash,
           retention_status = 'active',
           embedding_space_id = EXCLUDED.embedding_space_id,
           updated_at = EXCLUDED.updated_at
         RETURNING *`,
        [
          makeDocId(ctx.tenantId, 'mm', resolvedId),
          ctx.tenantId,
          resolvedId,
          input.namespace,
          input.modelKey,
          input.modelKind,
          input.title,
          input.content,
          searchText,
          codeText,
          [...input.sourceFactIds],
          [...input.sourceMemcellIds],
          [...input.sourceObservationIds],
          nextVersion,
          input.dirty,
          input.contentHash,
          input.embeddingSpaceId,
          updatedAt,
        ],
      )
      const persisted = res.rows[0]
      if (persisted === undefined) {
        throw new ValidationError('MentalModel upsert returned no row', { modelKey: input.modelKey })
      }
      if (input.embeddingVector !== undefined && input.embeddingSpaceId.length > 0) {
        await this.#upsertMentalModelEmbeddingWithClient(client, ctx.tenantId, {
          namespace: input.namespace,
          modelId: persisted.model_id,
          embeddingSpaceId: input.embeddingSpaceId,
          vector: input.embeddingVector,
          updatedAt,
        })
      }
      return mapMentalModelRow(persisted)
    })
  }

  /**
   * List active, non-tombstoned Mental Models filtered by optional kind, key, or dirty flag.
   * @param ctx - Authenticated tenant context.
   * @param input - Listing filter criteria.
   * @returns Matching live Mental Model rows.
   */
  async listMentalModels(
    ctx: TenantContext,
    input: {
      readonly scopeIds: readonly string[]
      readonly modelKind?: PgMentalModelKind
      readonly modelKey?: string
      readonly dirtyOnly?: boolean
      readonly limit?: number
    },
  ): Promise<readonly PgMentalModelRow[]> {
    if (input.scopeIds.length === 0) return []
    const sortedScopes = [...sortUniqueIds(input.scopeIds)]
    const limitVal = input.limit ?? 1000
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<MentalModelDbRow>(
        `SELECT mm.* FROM memory.mental_models mm
         WHERE mm.tenant_id = $1
           AND mm.namespace = ANY($2::text[])
           AND mm.retention_status = 'active'
           AND ($3::text IS NULL OR mm.model_kind = $3)
           AND ($4::text IS NULL OR mm.model_key = $4)
           AND ($5::boolean = false OR mm.dirty = true)
           AND NOT EXISTS (
             SELECT 1 FROM memory.v3_tombstones vt
             WHERE vt.tenant_id = $1
               AND (
                 (vt.target_type = 'mental_model' AND vt.target_id = mm.model_id)
                 OR (vt.target_type = 'memcell' AND vt.target_id = ANY(mm.source_memcell_ids))
               )
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1
               AND (
                 (t.target_type = 'observation' AND t.target_id = ANY(mm.source_observation_ids))
                 OR (t.target_type = 'fact' AND t.target_id = ANY(mm.source_fact_ids))
                 OR (t.target_type = 'scope' AND t.scope_id = mm.namespace)
               )
           )
         ORDER BY mm.updated_at DESC, mm.model_key ASC
         LIMIT $6`,
        [ctx.tenantId, sortedScopes, input.modelKind ?? null, input.modelKey ?? null, input.dirtyOnly === true, limitVal],
      )
      return res.rows.map(mapMentalModelRow)
    })
  }

  /**
   * Execute ParadeDB BM25 lexical search over active, non-tombstoned Mental Models.
   * @param ctx - Authenticated tenant context.
   * @param input - Mental Model BM25 search query.
   * @returns Ranked Mental Model hits.
   */
  async searchMentalModelsBm25(
    ctx: TenantContext,
    input: {
      readonly query: string
      readonly scopeIds: readonly string[]
      readonly modelKind?: PgMentalModelKind
      readonly recordedAt?: Date | string
      readonly topK: number
    },
  ): Promise<readonly { readonly model: PgMentalModelRow; readonly score: number; readonly rank: number }[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    const textQuery = input.query.trim()
    const codeQuery = extractCodeTokens(textQuery)
    if (textQuery.length === 0 && codeQuery.length === 0) return []
    const recordedAt = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')
    const rawLimit = Math.max(input.topK * this.#spec.bm25OverfetchMultiplier, this.#spec.bm25OverfetchFloor)

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const bm25Res = await client.query<{ model_id: string; bm25_score: number }>(
        `SELECT model_id, bm25_score
         FROM memory.search_mental_models_bm25($1, $2, $3::text[], $4, $5, $6)`,
        [textQuery, codeQuery, [...sortUniqueIds(input.scopeIds)], input.modelKind ?? null, recordedAt, rawLimit],
      )
      if (bm25Res.rows.length === 0) return []
      const ids = bm25Res.rows.map(r => r.model_id)
      const scoreById = new Map(bm25Res.rows.map(r => [r.model_id, r.bm25_score]))
      const rowsRes = await client.query<MentalModelDbRow>(
        `SELECT * FROM memory.mental_models
         WHERE tenant_id = $1 AND model_id = ANY($2::text[]) AND retention_status = 'active'`,
        [ctx.tenantId, ids],
      )
      const byId = new Map(rowsRes.rows.map(r => [r.model_id, mapMentalModelRow(r)]))
      const out: { readonly model: PgMentalModelRow; readonly score: number; readonly rank: number }[] = []
      for (const id of ids) {
        if (out.length >= input.topK) break
        const model = byId.get(id)
        const score = scoreById.get(id) ?? 0
        if (model === undefined || score <= 0) continue
        out.push({ model, score, rank: out.length + 1 })
      }
      return out
    })
  }

  /**
   * Execute space-isolated pgvector cosine search over active, non-tombstoned Mental Models.
   * @param ctx - Authenticated tenant context.
   * @param input - Mental Model dense search query.
   * @returns Ranked Mental Model hits strictly within `input.embeddingSpaceId`.
   */
  async searchMentalModelsDense(
    ctx: TenantContext,
    input: {
      readonly embeddingSpaceId: string
      readonly queryVector: readonly number[]
      readonly scopeIds: readonly string[]
      readonly modelKind?: PgMentalModelKind
      readonly recordedAt?: Date | string
      readonly topK: number
    },
  ): Promise<readonly { readonly model: PgMentalModelRow; readonly score: number; readonly rank: number }[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    let norm: number
    try {
      norm = computeVectorL2Norm(input.queryVector)
    } catch (error) {
      throw new EmbeddingSpaceError('Invalid MentalModel query vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        cause: error instanceof Error ? error.message : String(error),
      })
    }
    if (norm < this.#spec.minVectorL2Norm) {
      throw new EmbeddingSpaceError('MentalModel query vector norm is below minimum threshold', {
        embeddingSpaceId: input.embeddingSpaceId,
        norm,
      })
    }
    const lit = formatPgVectorLiteral(input.queryVector)
    const recordedAt = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')
    const sortedScopes = [...sortUniqueIds(input.scopeIds)]
    const vecExpr = input.queryVector.length === 1024
      ? 'mme.vector_1024 <=> $1::vector(1024)'
      : input.queryVector.length === 2048
        ? 'mme.halfvec_2048 <=> $1::halfvec(2048)'
        : 'mme.vector_raw <=> $1::vector'
    const notNullCol = input.queryVector.length === 1024
      ? 'mme.vector_1024 IS NOT NULL'
      : input.queryVector.length === 2048
        ? 'mme.halfvec_2048 IS NOT NULL'
        : 'mme.vector_raw IS NOT NULL'

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      await client.query(`SET LOCAL hnsw.ef_search = ${String(this.#spec.defaultHnswEfSearch)}`)
      const res = await client.query<MentalModelDbRow & { similarity: number }>(
        `SELECT mm.*, (1.0 - (${vecExpr}))::double precision AS similarity
         FROM memory.mental_model_embeddings mme
         JOIN memory.mental_models mm
           ON mm.tenant_id = mme.tenant_id AND mm.model_id = mme.model_id
         WHERE mme.tenant_id = $2
           AND mme.embedding_space_id = $3
           AND mme.namespace = ANY($4::text[])
           AND mme.dimensions = $5
           AND ${notNullCol}
           AND mm.retention_status = 'active'
           AND ($6::text IS NULL OR mm.model_kind = $6)
           AND ($7::timestamptz IS NULL OR mm.updated_at <= $7)
           AND NOT EXISTS (
             SELECT 1 FROM memory.v3_tombstones vt
             WHERE vt.tenant_id = $2
               AND (
                 (vt.target_type = 'mental_model' AND vt.target_id = mm.model_id)
                 OR (vt.target_type = 'memcell' AND vt.target_id = ANY(mm.source_memcell_ids))
               )
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $2
               AND (
                 (t.target_type = 'observation' AND t.target_id = ANY(mm.source_observation_ids))
                 OR (t.target_type = 'fact' AND t.target_id = ANY(mm.source_fact_ids))
                 OR (t.target_type = 'scope' AND t.scope_id = mm.namespace)
               )
           )
         ORDER BY ${vecExpr} ASC, mm.model_id ASC
         LIMIT $8`,
        [
          lit,
          ctx.tenantId,
          input.embeddingSpaceId,
          sortedScopes,
          input.queryVector.length,
          input.modelKind ?? null,
          recordedAt,
          input.topK,
        ],
      )
      return res.rows.map((r, idx) => ({
        model: mapMentalModelRow(r),
        score: r.similarity,
        rank: idx + 1,
      }))
    })
  }

  /**
   * Mark active Mental Models citing any of the specified fact, MemCell, or observation IDs as `dirty = true`.
   * @param ctx - Authenticated tenant context.
   * @param input - Changed source IDs.
   * @returns Count of Mental Models newly marked dirty.
   */
  async markMentalModelsDirtyForSources(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly factIds?: readonly string[]
      readonly memcellIds?: readonly string[]
      readonly observationIds?: readonly string[]
    },
  ): Promise<number> {
    const facts = [...(input.factIds ?? [])]
    const memcells = [...(input.memcellIds ?? [])]
    const observations = [...(input.observationIds ?? [])]
    if (facts.length === 0 && memcells.length === 0 && observations.length === 0) return 0

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query(
        `UPDATE memory.mental_models
         SET dirty = true
         WHERE tenant_id = $1
           AND namespace = $2
           AND retention_status = 'active'
           AND dirty = false
           AND (
             (cardinality($3::text[]) > 0 AND source_fact_ids && $3::text[])
             OR (cardinality($4::text[]) > 0 AND source_memcell_ids && $4::text[])
             OR (cardinality($5::text[]) > 0 AND source_observation_ids && $5::text[])
           )`,
        [ctx.tenantId, input.namespace, facts, memcells, observations],
      )
      return res.rowCount ?? 0
    })
  }

  /**
   * Close `valid_to` and `recorded_to` and mark `epistemic_status = 'superseded'` on active
   * conflicting entity graph edges (Graphiti Edge Invalidation).
   * @param ctx - Authenticated tenant context.
   * @param input - Source entity, optional relation filter, and invalidation timestamps.
   * @returns Count of active graph edges invalidated.
   */
  async invalidateGraphEdges(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly sourceId: string
      readonly relation?: string
      readonly validTo: Date | string
      readonly nowIso: Date | string
    },
  ): Promise<number> {
    const validTo = toUtcDate(input.validTo, 'validTo')
    toUtcDate(input.nowIso, 'nowIso')
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query(
        `UPDATE memory.relation_edges
         SET valid_to = GREATEST($5::timestamptz, valid_from + interval '1 millisecond'),
             epistemic_status = 'superseded'
         WHERE tenant_id = $1
           AND namespace = $2
           AND source_id = $3
           AND ($4::text IS NULL OR relation_type = $4)
           AND valid_to IS NULL
           AND retention_status = 'active'
           AND epistemic_status NOT IN ('superseded', 'invalidated')`,
        [ctx.tenantId, input.namespace, input.sourceId, input.relation ?? null, validTo],
      )
      return res.rowCount ?? 0
    })
  }
}
