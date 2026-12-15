/** Real ParadeDB BM25 search, optional OpenSearch BM25 adapter, and space-isolated pgvector HNSW with bounded exact reranking. */

import {
  parsePgInt,
  PgConnectionManager,
  sortUniqueIds,
  toUtcDate,
} from '../connection.ts'
import {
  configureDenseSearch,
  denseSearchSql,
  inferDenseStorageType,
  resolveDenseSearchPolicy,
  resolveDenseSearchSpace,
} from '../dense-search.ts'
import { EmbeddingSpaceError, ValidationError } from '../errors.ts'
import { computeVectorL2Norm, formatPgVectorLiteral, sha256Hex } from '../hashing.ts'
import type {
  EmbeddingSpaceRecord,
  EmbeddingStorageType,
  MemoryObjectType,
  PgDenseSearchConfig,
  SearchCandidateHit,
  TenantContext,
} from '../types.ts'

/** Input for registering an isolated embedding space (Section 9.10). */
export interface RegisterEmbeddingSpaceInput {
  readonly embeddingSpaceId: string
  readonly modelId: string
  readonly modelRevision: string
  readonly tokenizerRevision: string
  readonly dimensions: number
  readonly storageType?: EmbeddingStorageType
  readonly pooling: string
  readonly normalize?: boolean
  readonly queryTemplateVersion: string
  readonly documentTemplateVersion: string
  readonly maxInputTokens: number
  readonly outputDtype?: 'float32' | 'float16' | 'bfloat16'
  readonly distanceMetric?: 'cosine' | 'inner_product' | 'l2'
  readonly status?: 'shadow' | 'active' | 'draining' | 'retired'
}

/** Input for storing an embedding vector bound strictly to one `embedding_space_id`. */
export interface UpsertEmbeddingInput {
  readonly objectType: MemoryObjectType
  readonly objectId: string
  readonly objectRevision: number
  readonly embeddingSpaceId: string
  readonly chunkIndex?: number
  readonly namespace: string
  readonly vector: readonly number[]
  readonly chunkTextHash: string
  readonly validFrom?: Date | string | null
  readonly validTo?: Date | string | null
  /** Omit to use the database clock on insert and preserve the start on update. */
  readonly recordedFrom?: Date | string | undefined
  /** Omit to preserve the end on update. Pass null to write an open recorded interval. */
  readonly recordedTo?: Date | string | null | undefined
}

/** Input for upserting a ParadeDB BM25 document (Section 9.6.1). */
export interface UpsertSearchDocumentInput {
  readonly scopeId: string
  readonly objectType: MemoryObjectType
  readonly objectId: string
  readonly objectRevision: number
  readonly chunkIndex?: number
  readonly title?: string
  readonly searchText: string
  readonly searchTextCode?: string
  readonly entityIds?: readonly string[]
  readonly status?: string
  readonly epistemicStatus?: string
  readonly validFrom?: Date | string | null
  readonly validTo?: Date | string | null
  readonly recordedFrom?: Date | string
  readonly recordedTo?: Date | string | null
}

/** Query parameters for ParadeDB BM25 search. */
export interface Bm25SearchQuery {
  readonly query: string
  /** Optional code-identifier query routed to `search_text_code` (`pdb.source_code`). */
  readonly codeQuery?: string
  readonly scopeIds: readonly string[]
  /** Require an authoritative fact revision at the recorded cutoff before lexical ranking. */
  readonly factCandidates?: 'active' | 'current_revision' | undefined
  readonly objectTypes?: readonly MemoryObjectType[]
  readonly entityIds?: readonly string[]
  readonly validAt?: Date | string
  /** Exclusive lower overlap bound for fact candidates. */
  readonly factValidFrom?: Date | string
  /** Exclusive upper overlap bound for fact candidates. */
  readonly factValidTo?: Date | string
  readonly recordedAt?: Date | string
  readonly topK: number
}

/** Query parameters for space-isolated, bounded pgvector candidate search. */
export interface DenseSearchQuery {
  readonly embeddingSpaceId: string
  readonly queryVector: readonly number[]
  readonly scopeIds: readonly string[]
  /** Require an authoritative fact revision at the recorded cutoff before candidate selection. */
  readonly factCandidates?: 'active' | 'current_revision' | undefined
  readonly objectTypes?: readonly MemoryObjectType[]
  /** Restrict vector scoring to these object IDs. An empty list matches no objects. */
  readonly objectIds?: readonly string[]
  readonly validAt?: Date | string
  /** Exclusive lower overlap bound for fact candidates. */
  readonly factValidFrom?: Date | string
  /** Exclusive upper overlap bound for fact candidates. */
  readonly factValidTo?: Date | string
  readonly recordedAt?: Date | string
  readonly topK: number
  /** Optional HNSW `ef_search` override (default 64). */
  readonly efSearch?: number
}

/** Result of atomically switching the active embedding space (Section 9.10). */
export interface SwitchEmbeddingSpaceResult {
  readonly previousActiveSpaceId: string | null
  readonly newActiveSpaceId: string
  readonly previousDisposition: 'draining' | 'shadow' | 'retired'
}

/** Side-by-side shadow read comparison between active and candidate embedding spaces (Section 9.10). */
export interface ShadowReadComparisonResult {
  readonly activeSpaceId: string
  readonly shadowSpaceId: string
  readonly activeHits: readonly SearchCandidateHit[]
  readonly shadowHits: readonly SearchCandidateHit[]
  readonly topKOverlap: number
  readonly topKOverlapRatio: number
  readonly activeLatencyMs: number
  readonly shadowLatencyMs: number
}

/**
 * Repository owning real ParadeDB BM25 lexical search (`pg_search`), pgvector space-isolated
 * HNSW with bounded candidate reranking and dual-index
 * space registration (Sections 9.6, 9.10, 15.3, 15.4).
 */
export class SearchRepository {
  readonly #conn: PgConnectionManager
  readonly #dense: Required<PgDenseSearchConfig>

  /**
   * Create a search repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   * @param dense - Optional deployment retrieval limits.
   */
  constructor(conn: PgConnectionManager, dense?: PgDenseSearchConfig) {
    this.#dense = resolveDenseSearchPolicy(dense)
    this.#conn = conn
  }

  /**
   * Register an isolated embedding space. Rejects unpinned placeholder revisions
   * (`RESOLVE_AND_PIN_BEFORE_DEPLOYMENT`) per Section 9.10.
   * @param ctx - Authenticated tenant context.
   * @param input - Embedding space signature.
   * @returns Registered embedding space record.
   */
  async registerEmbeddingSpace(
    ctx: TenantContext,
    input: RegisterEmbeddingSpaceInput,
  ): Promise<EmbeddingSpaceRecord> {
    if (
      input.modelRevision.trim() === ''
      || input.modelRevision === 'RESOLVE_AND_PIN_BEFORE_DEPLOYMENT'
      || input.tokenizerRevision.trim() === ''
      || input.tokenizerRevision === 'RESOLVE_AND_PIN_BEFORE_DEPLOYMENT'
    ) {
      throw new EmbeddingSpaceError(
        'Embedding space must pin real resolved modelRevision and tokenizerRevision before deployment',
        { embeddingSpaceId: input.embeddingSpaceId },
      )
    }
    const inferredStorage = inferDenseStorageType(input.dimensions)
    const storageType = input.storageType ?? inferredStorage
    if (
      (storageType === 'vector_1024' && input.dimensions !== 1024)
      || (storageType === 'halfvec_2048' && input.dimensions !== 2048)
    ) {
      throw new EmbeddingSpaceError(
        `Storage type '${storageType}' does not match dimensions ${String(input.dimensions)}`,
        { storageType, dimensions: input.dimensions },
      )
    }

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        tenant_id: string
        embedding_space_id: string
        model_id: string
        model_revision: string
        tokenizer_revision: string
        dimensions: number
        storage_type: EmbeddingStorageType
        pooling: string
        normalize: boolean
        query_template_version: string
        document_template_version: string
        max_input_tokens: number
        output_dtype: EmbeddingSpaceRecord['outputDtype']
        distance_metric: EmbeddingSpaceRecord['distanceMetric']
        status: EmbeddingSpaceRecord['status']
      }>(
        `INSERT INTO memory.embedding_spaces (
           tenant_id, embedding_space_id, model_id, model_revision, tokenizer_revision,
           dimensions, storage_type, pooling, normalize,
           query_template_version, document_template_version,
           max_input_tokens, output_dtype, distance_metric, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         ON CONFLICT (tenant_id, embedding_space_id) DO UPDATE SET
           status = EXCLUDED.status
         RETURNING *`,
        [
          ctx.tenantId,
          input.embeddingSpaceId,
          input.modelId,
          input.modelRevision,
          input.tokenizerRevision,
          input.dimensions,
          storageType,
          input.pooling,
          input.normalize ?? true,
          input.queryTemplateVersion,
          input.documentTemplateVersion,
          input.maxInputTokens,
          input.outputDtype ?? 'float32',
          input.distanceMetric ?? 'cosine',
          input.status ?? 'active',
        ],
      )
      const row = res.rows[0]
      if (row === undefined) {
        throw new EmbeddingSpaceError('Failed to register embedding space', {
          embeddingSpaceId: input.embeddingSpaceId,
        })
      }
      if (
        row.model_id !== input.modelId
        || row.model_revision !== input.modelRevision
        || row.dimensions !== input.dimensions
      ) {
        throw new EmbeddingSpaceError(
          `Existing embedding_space_id '${input.embeddingSpaceId}' is immutable and bound to ${row.model_id}@${row.model_revision} (${String(row.dimensions)}d)`,
          { embeddingSpaceId: input.embeddingSpaceId },
        )
      }
      return {
        tenantId: row.tenant_id,
        embeddingSpaceId: row.embedding_space_id,
        modelId: row.model_id,
        modelRevision: row.model_revision,
        tokenizerRevision: row.tokenizer_revision,
        dimensions: row.dimensions,
        storageType: row.storage_type,
        pooling: row.pooling,
        normalize: row.normalize,
        queryTemplateVersion: row.query_template_version,
        documentTemplateVersion: row.document_template_version,
        maxInputTokens: row.max_input_tokens,
        outputDtype: row.output_dtype,
        distanceMetric: row.distance_metric,
        status: row.status,
      }
    })
  }

  /**
   * Upsert a validated embedding vector into its strictly isolated `embedding_space_id`.
   * Rejects non-finite values, near-zero norms (`<= 1e-6`), and dimension mismatches.
   * @param ctx - Authenticated tenant context.
   * @param input - Embedding record payload.
   */
  async upsertEmbedding(ctx: TenantContext, input: UpsertEmbeddingInput): Promise<void> {
    let norm: number
    let literal: string
    try {
      norm = computeVectorL2Norm(input.vector)
      literal = formatPgVectorLiteral(input.vector)
    } catch (err) {
      throw new EmbeddingSpaceError(
        err instanceof Error ? err.message : 'Invalid embedding vector values',
        { embeddingSpaceId: input.embeddingSpaceId },
      )
    }
    if (norm <= 1e-6) {
      throw new EmbeddingSpaceError('Refusing to store zero or near-zero norm embedding vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        l2Norm: norm,
      })
    }

    const validFrom = input.validFrom !== undefined && input.validFrom !== null
      ? toUtcDate(input.validFrom, 'validFrom')
      : null
    const validTo = input.validTo !== undefined && input.validTo !== null
      ? toUtcDate(input.validTo, 'validTo')
      : null

    const recordedFrom = input.recordedFrom === undefined ? null : toUtcDate(input.recordedFrom, 'recordedFrom')
    const recordedTo = input.recordedTo != null ? toUtcDate(input.recordedTo, 'recordedTo') : null

    await this.#conn.withTenantTransaction(ctx, async (client) => {
      const spaceRes = await client.query<{
        dimensions: number
        storage_type: EmbeddingStorageType
      }>(
        `SELECT dimensions, storage_type
         FROM memory.embedding_spaces
         WHERE tenant_id = $1 AND embedding_space_id = $2`,
        [ctx.tenantId, input.embeddingSpaceId],
      )
      const space = spaceRes.rows[0]
      if (space === undefined) {
        throw new EmbeddingSpaceError(
          `Unknown embedding_space_id '${input.embeddingSpaceId}'`,
          { embeddingSpaceId: input.embeddingSpaceId },
        )
      }
      if (input.vector.length !== space.dimensions) {
        throw new EmbeddingSpaceError(
          `Vector length ${String(input.vector.length)} does not match space '${input.embeddingSpaceId}' dimension ${String(space.dimensions)}`,
          {
            embeddingSpaceId: input.embeddingSpaceId,
            expectedDimensions: space.dimensions,
            actualDimensions: input.vector.length,
          },
        )
      }

      const vec1024 = space.storage_type === 'vector_1024' ? literal : null
      const half2048 = space.storage_type === 'halfvec_2048' ? literal : null
      const vecRaw = space.storage_type === 'vector_generic' ? literal : null
      const vectorSha = sha256Hex(`${input.embeddingSpaceId}:${literal}`)

      await client.query(
        `INSERT INTO memory.embedding_records AS stored (
           tenant_id, object_type, object_id, object_revision, embedding_space_id, chunk_index,
           namespace, dimensions, vector_1024, halfvec_2048, vector_raw,
           vector_sha256, l2_norm, chunk_text_hash, valid_from, valid_to, recorded_from, recorded_to
         )
         VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9::vector(1024), $10::halfvec(2048), $11::vector,
           $12, $13, $14, $15, $16, ${recordedFrom === null ? 'DEFAULT' : '$17::timestamptz'}, $18::timestamptz
         )
         ON CONFLICT (tenant_id, object_type, object_id, object_revision, embedding_space_id, chunk_index)
         DO UPDATE SET
           vector_1024 = EXCLUDED.vector_1024,
           halfvec_2048 = EXCLUDED.halfvec_2048,
           vector_raw = EXCLUDED.vector_raw,
           vector_sha256 = EXCLUDED.vector_sha256,
           l2_norm = EXCLUDED.l2_norm,
           chunk_text_hash = EXCLUDED.chunk_text_hash,
           valid_from = EXCLUDED.valid_from,
           valid_to = EXCLUDED.valid_to,
           recorded_from = CASE WHEN $17::timestamptz IS NULL THEN stored.recorded_from ELSE EXCLUDED.recorded_from END,
           recorded_to = CASE WHEN $19::boolean THEN EXCLUDED.recorded_to ELSE stored.recorded_to END`,
        [
          ctx.tenantId,
          input.objectType,
          input.objectId,
          input.objectRevision,
          input.embeddingSpaceId,
          input.chunkIndex ?? 0,
          input.namespace,
          space.dimensions,
          vec1024,
          half2048,
          vecRaw,
          vectorSha,
          norm,
          input.chunkTextHash,
          validFrom,
          validTo,
          recordedFrom,
          recordedTo,
          input.recordedTo !== undefined,
        ],
      )
    })
  }

  /**
   * Retrieve pgvector candidates in one embedding space and rerank only the bounded authorized set.
   * @param ctx - Authenticated tenant context.
   * @param query - Dense search query parameters.
   * @returns Ranked hits with deterministic tie-breaking. A selective query can return fewer than `topK`.
   */
  async searchDense(ctx: TenantContext, query: DenseSearchQuery): Promise<SearchCandidateHit[]> {
    if (query.scopeIds.length === 0 || query.objectIds?.length === 0) return []
    let norm: number
    let literal: string
    try {
      norm = computeVectorL2Norm(query.queryVector)
      literal = formatPgVectorLiteral(query.queryVector)
    } catch (err) {
      throw new EmbeddingSpaceError(
        err instanceof Error ? err.message : 'Invalid query vector',
        { embeddingSpaceId: query.embeddingSpaceId },
      )
    }
    if (norm <= 1e-6) {
      throw new EmbeddingSpaceError('Query vector has zero or near-zero norm', {
        embeddingSpaceId: query.embeddingSpaceId,
      })
    }

    const scopes = sortUniqueIds(query.scopeIds)
    const validAt = query.validAt === undefined ? null : toUtcDate(query.validAt, 'validAt')
    const recordedAt = query.recordedAt === undefined ? null : toUtcDate(query.recordedAt, 'recordedAt')
    const factValidFrom = query.factValidFrom === undefined ? null : toUtcDate(query.factValidFrom, 'factValidFrom')
    const factValidTo = query.factValidTo === undefined ? null : toUtcDate(query.factValidTo, 'factValidTo')
    const dimensions = query.queryVector.length

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const codec = await resolveDenseSearchSpace(client, ctx.tenantId, query.embeddingSpaceId, dimensions)
      if (codec === null) {
        throw new EmbeddingSpaceError(`Unknown embedding_space_id '${query.embeddingSpaceId}'`, {
          embeddingSpaceId: query.embeddingSpaceId,
        })
      }
      const candidateCount = await configureDenseSearch(client, this.#dense, query.topK, query.efSearch)
      const vector = denseSearchSql(codec, 'er', dimensions, '$4')
      const whereClauses = [
        'er.tenant_id = $1', 'er.embedding_space_id = $2', 'er.namespace = ANY($3::text[])',
        vector.predicate, 'er.dimensions = $6',
        `EXISTS (
          SELECT 1 FROM memory.memory_object_versions mov
          WHERE mov.tenant_id = er.tenant_id AND mov.scope_id = er.namespace
            AND mov.object_type = er.object_type AND mov.object_id = er.object_id AND mov.object_revision = er.object_revision
            AND mov.retention_status IN ('active', 'archived')
          OFFSET 0
        )`,
        `NOT EXISTS (
          SELECT 1 FROM memory.tombstones t
          WHERE t.tenant_id = er.tenant_id AND (
            (t.target_type = er.object_type AND t.target_id = er.object_id)
            OR (t.target_type = 'scope' AND t.scope_id = er.namespace)
          )
          OFFSET 0
        )`,
      ]
      const params: unknown[] = [ctx.tenantId, query.embeddingSpaceId, scopes, literal, candidateCount,
        dimensions, query.topK, validAt, recordedAt]
      const projectionTime = `($8::timestamptz IS NULL OR
        ((er.valid_from IS NULL OR er.valid_from <= $8) AND (er.valid_to IS NULL OR $8 < er.valid_to)))
        AND ($9::timestamptz IS NULL OR (er.recorded_from <= $9 AND (er.recorded_to IS NULL OR $9 < er.recorded_to)))`
      const factTime = `memory.retain_fact_candidate_is_live(
        er.tenant_id, er.namespace, er.object_id, er.object_revision, $8, $9, $10, $11, $12
      )`
      if (query.factCandidates !== undefined) {
        params.push(query.factCandidates === 'active', factValidFrom, factValidTo)
        whereClauses.push("er.object_type = 'fact'", factTime)
      } else if (factValidFrom !== null || factValidTo !== null) {
        params.push(false, factValidFrom, factValidTo)
        whereClauses.push(`CASE WHEN er.object_type = 'fact' THEN ${factTime} ELSE ${projectionTime} END`)
      } else {
        whereClauses.push(projectionTime)
      }
      if (query.objectTypes !== undefined && query.objectTypes.length > 0) {
        params.push([...query.objectTypes])
        whereClauses.push(`er.object_type = ANY($${String(params.length)}::text[])`)
      }
      if (query.objectIds !== undefined) {
        params.push([...query.objectIds])
        whereClauses.push(`er.object_id = ANY($${String(params.length)}::text[])`)
      }
      const { rows } = await client.query<{
        object_type: MemoryObjectType
        object_id: string
        object_revision: string
        chunk_index: number
        namespace: string
        cosine_similarity: number
      }>(
        `WITH candidates AS MATERIALIZED (
          SELECT er.object_type, er.object_id, er.object_revision, er.chunk_index, er.namespace,
                 er.vector_1024, er.halfvec_2048, er.vector_raw
          FROM memory.embedding_records er
          WHERE ${whereClauses.join(' AND ')}
          ORDER BY ${vector.coarseDistance}
          LIMIT $5
        )
        SELECT er.object_type, er.object_id, er.object_revision, er.chunk_index, er.namespace,
               1.0 - (${vector.exactDistance}) AS cosine_similarity
        FROM candidates er
        ORDER BY cosine_similarity DESC, er.object_id ASC, er.object_revision DESC, er.chunk_index ASC
        LIMIT $7`,
        params,
      )
      return rows.map((row, idx) => ({
        objectType: row.object_type,
        objectId: row.object_id,
        objectRevision: parsePgInt(row.object_revision),
        chunkIndex: row.chunk_index,
        scopeId: row.namespace,
        score: row.cosine_similarity,
        rank: idx + 1,
        engine: 'pgvector_hnsw',
        embeddingSpaceId: query.embeddingSpaceId,
      }))
    })
  }

  /**
   * Upsert a document into `memory.search_documents` indexed by ParadeDB BM25 (`pg_search`).
   * @param ctx - Authenticated tenant context.
   * @param input - Document text, code field, entities, and temporal fields.
   * @returns Primary key `doc_id`.
   */
  async upsertSearchDocument(
    ctx: TenantContext,
    input: UpsertSearchDocumentInput,
  ): Promise<string> {
    const chunkIndex = input.chunkIndex ?? 0
    const docId = `${ctx.tenantId}:${input.objectType}:${input.objectId}:v${String(input.objectRevision)}:${String(chunkIndex)}`
    const validFrom = input.validFrom !== undefined && input.validFrom !== null
      ? toUtcDate(input.validFrom, 'validFrom')
      : null
    const validTo = input.validTo !== undefined && input.validTo !== null
      ? toUtcDate(input.validTo, 'validTo')
      : null
    const recordedFrom = input.recordedFrom !== undefined
      ? toUtcDate(input.recordedFrom, 'recordedFrom')
      : new Date()
    const recordedTo = input.recordedTo !== undefined && input.recordedTo !== null
      ? toUtcDate(input.recordedTo, 'recordedTo')
      : null

    await this.#conn.withTenantTransaction(ctx, async (client) => {
      await client.query(
        `INSERT INTO memory.search_documents (
           doc_id, tenant_id, scope_id, object_type, object_id, object_revision, chunk_index,
           title, search_text, search_text_code, entity_ids, status, epistemic_status,
           valid_from, valid_to, recorded_from, recorded_to, updated_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11::text[], $12, $13,
           $14, $15, $16, $17, clock_timestamp()
         )
         ON CONFLICT (doc_id) DO UPDATE SET
           title = EXCLUDED.title,
           search_text = EXCLUDED.search_text,
           search_text_code = EXCLUDED.search_text_code,
           entity_ids = EXCLUDED.entity_ids,
           status = EXCLUDED.status,
           epistemic_status = EXCLUDED.epistemic_status,
           valid_from = EXCLUDED.valid_from,
           valid_to = EXCLUDED.valid_to,
           recorded_from = EXCLUDED.recorded_from,
           recorded_to = EXCLUDED.recorded_to,
           updated_at = clock_timestamp()`,
        [
          docId,
          ctx.tenantId,
          input.scopeId,
          input.objectType,
          input.objectId,
          input.objectRevision,
          chunkIndex,
          input.title ?? '',
          input.searchText,
          input.searchTextCode ?? '',
          [...(input.entityIds ?? [])],
          input.status ?? 'active',
          input.epistemicStatus ?? 'supported',
          validFrom,
          validTo,
          recordedFrom,
          recordedTo,
        ],
      )
    })
    return docId
  }

  /**
   * Execute real ParadeDB BM25 (`pg_search`) lexical search over `memory.search_documents`
   * using `pdb.score(doc_id)`, CJK/ICU (`pdb.icu`), code identifiers (`pdb.source_code`),
   * and exact keyword filters (`pdb.literal`), never PostgreSQL `ts_rank` (Section 9.6.1 & 15.3).
   * @param ctx - Authenticated tenant context.
   * @param query - BM25 search query and authorized filters.
   * @returns Ranked BM25 hits with deterministic tie-breaking.
   */
  async searchBm25(ctx: TenantContext, query: Bm25SearchQuery): Promise<SearchCandidateHit[]> {
    if (query.topK <= 0) {
      throw new ValidationError('topK must be positive', { topK: query.topK })
    }
    if (query.scopeIds.length === 0 || (query.factCandidates !== undefined && query.objectTypes !== undefined
      && query.objectTypes.length > 0 && !query.objectTypes.includes('fact'))) return []
    const textQuery = query.query.trim()
    const codeQuery = (query.codeQuery ?? '').trim()
    if (textQuery === '' && codeQuery === '') return []

    const scopes = sortUniqueIds(query.scopeIds)
    const validAt = query.validAt !== undefined ? toUtcDate(query.validAt, 'validAt') : null
    const recordedAt = query.recordedAt !== undefined ? toUtcDate(query.recordedAt, 'recordedAt') : null
    const factValidFrom = query.factValidFrom === undefined ? null : toUtcDate(query.factValidFrom, 'factValidFrom')
    const factValidTo = query.factValidTo === undefined ? null : toUtcDate(query.factValidTo, 'factValidTo')

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const bitemporal = query.factCandidates !== undefined || factValidFrom !== null || factValidTo !== null
      const functionCall = bitemporal
        ? `memory.search_bitemporal_bm25($1::text, $2::text, $3::text[], $4::text[], $5::timestamptz, $6::timestamptz,
            $7::integer, $8::boolean, $9::timestamptz, $10::timestamptz, $11::text[])`
        : 'memory.search_bm25($1::text, $2::text, $3::text[], $4::text[], $5::text[], $6::timestamptz, $7::timestamptz, $8::integer)'
      const params = bitemporal
        ? [
          textQuery, codeQuery, scopes, query.entityIds ?? null, validAt, recordedAt, query.topK,
          query.factCandidates === undefined ? null : query.factCandidates === 'active',
          factValidFrom, factValidTo, query.objectTypes ?? null,
        ]
        : [textQuery, codeQuery, scopes, query.objectTypes ?? null, query.entityIds ?? null, validAt, recordedAt, query.topK]
      const res = await client.query<{
        object_type: MemoryObjectType
        object_id: string
        object_revision: string
        chunk_index: number
        scope_id: string
        bm25_score: number
      }>(
        `SELECT object_type, object_id, object_revision, chunk_index, scope_id, bm25_score FROM ${functionCall}`,
        params,
      )

      return res.rows.map((row, idx) => ({
        objectType: row.object_type,
        objectId: row.object_id,
        objectRevision: parsePgInt(row.object_revision),
        chunkIndex: row.chunk_index,
        scopeId: row.scope_id,
        score: row.bm25_score,
        rank: idx + 1,
        engine: 'paradedb_bm25',
      }))
    })
  }

  /**
   * List all registered embedding spaces for a tenant ordered by space ID (Section 9.10).
   * @param ctx - Authenticated tenant context.
   * @returns All registered embedding space records.
   */
  async listEmbeddingSpaces(ctx: TenantContext): Promise<EmbeddingSpaceRecord[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        tenant_id: string
        embedding_space_id: string
        model_id: string
        model_revision: string
        tokenizer_revision: string
        dimensions: number
        storage_type: EmbeddingStorageType
        pooling: string
        normalize: boolean
        query_template_version: string
        document_template_version: string
        max_input_tokens: number
        output_dtype: EmbeddingSpaceRecord['outputDtype']
        distance_metric: EmbeddingSpaceRecord['distanceMetric']
        status: EmbeddingSpaceRecord['status']
      }>(
        'SELECT * FROM memory.embedding_spaces WHERE tenant_id = $1 ORDER BY embedding_space_id ASC',
        [ctx.tenantId],
      )
      return res.rows.map(row => ({
        tenantId: row.tenant_id,
        embeddingSpaceId: row.embedding_space_id,
        modelId: row.model_id,
        modelRevision: row.model_revision,
        tokenizerRevision: row.tokenizer_revision,
        dimensions: row.dimensions,
        storageType: row.storage_type,
        pooling: row.pooling,
        normalize: row.normalize,
        queryTemplateVersion: row.query_template_version,
        documentTemplateVersion: row.document_template_version,
        maxInputTokens: row.max_input_tokens,
        outputDtype: row.output_dtype,
        distanceMetric: row.distance_metric,
        status: row.status,
      }))
    })
  }

  /**
   * Resolve the currently active embedding space for a tenant.
   * @param ctx - Authenticated tenant context.
   * @returns Active embedding space record or null if none is marked active.
   */
  async getActiveEmbeddingSpace(ctx: TenantContext): Promise<EmbeddingSpaceRecord | null> {
    const spaces = await this.listEmbeddingSpaces(ctx)
    return spaces.find(s => s.status === 'active') ?? null
  }

  /**
   * Atomically switch the tenant's active embedding space during a Ch. 9.10 dual-index
   * upgrade or rollback, transitioning any prior active space to `previousDisposition`
   * (default `'draining'` so rollback remains instant).
   * @param ctx - Authenticated tenant context.
   * @param targetSpaceId - Registered embedding space ID to promote to `'active'`.
   * @param previousDisposition - New status assigned to the demoted active space.
   * @returns Switch summary naming previous and new active spaces.
   */
  async switchActiveEmbeddingSpace(
    ctx: TenantContext,
    targetSpaceId: string,
    previousDisposition: 'draining' | 'shadow' | 'retired' = 'draining',
  ): Promise<SwitchEmbeddingSpaceResult> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const locked = await client.query<{ embedding_space_id: string; status: string }>(
        `SELECT embedding_space_id, status
         FROM memory.embedding_spaces
         WHERE tenant_id = $1
         ORDER BY embedding_space_id ASC
         FOR UPDATE`,
        [ctx.tenantId],
      )
      const target = locked.rows.find(r => r.embedding_space_id === targetSpaceId)
      if (target === undefined) {
        throw new EmbeddingSpaceError(`Target embedding space '${targetSpaceId}' is not registered`, {
          targetSpaceId,
        })
      }
      const prevActive = locked.rows.find(r => r.status === 'active' && r.embedding_space_id !== targetSpaceId)
      if (prevActive !== undefined) {
        await client.query(
          `UPDATE memory.embedding_spaces
           SET status = $3
           WHERE tenant_id = $1 AND embedding_space_id = $2`,
          [ctx.tenantId, prevActive.embedding_space_id, previousDisposition],
        )
      }
      await client.query(
        `UPDATE memory.embedding_spaces
         SET status = 'active'
         WHERE tenant_id = $1 AND embedding_space_id = $2`,
        [ctx.tenantId, targetSpaceId],
      )
      return {
        previousActiveSpaceId: prevActive?.embedding_space_id ?? null,
        newActiveSpaceId: targetSpaceId,
        previousDisposition,
      }
    })
  }

  /**
   * Execute an isolated Ch. 9.10 shadow read comparing the active space against a candidate
   * space without mixing vector spaces, returning both ranked hit lists, overlap ratio, and
   * independent wall-clock query latencies.
   * @param ctx - Authenticated tenant context.
   * @param params - Active/shadow space IDs, space-matched query vectors, scopes, and topK.
   * @returns Structured shadow-read comparison report.
   */
  async shadowReadCompare(
    ctx: TenantContext,
    params: {
      readonly activeSpaceId: string
      readonly shadowSpaceId: string
      readonly activeQueryVector: readonly number[]
      readonly shadowQueryVector: readonly number[]
      readonly scopeIds: readonly string[]
      readonly topK: number
    },
  ): Promise<ShadowReadComparisonResult> {
    if (params.activeSpaceId === params.shadowSpaceId) {
      throw new EmbeddingSpaceError('Shadow read requires two distinct embedding_space_id values')
    }
    const tActiveStart = performance.now()
    const activeHits = await this.searchDense(ctx, {
      embeddingSpaceId: params.activeSpaceId,
      queryVector: params.activeQueryVector,
      scopeIds: params.scopeIds,
      topK: params.topK,
    })
    const activeLatencyMs = performance.now() - tActiveStart

    const tShadowStart = performance.now()
    const shadowHits = await this.searchDense(ctx, {
      embeddingSpaceId: params.shadowSpaceId,
      queryVector: params.shadowQueryVector,
      scopeIds: params.scopeIds,
      topK: params.topK,
    })
    const shadowLatencyMs = performance.now() - tShadowStart

    const activeIds = new Set(activeHits.map(h => `${h.objectType}:${h.objectId}`))
    let overlap = 0
    for (const h of shadowHits) {
      if (activeIds.has(`${h.objectType}:${h.objectId}`)) overlap += 1
    }
    const denom = Math.max(1, Math.min(params.topK, Math.max(activeHits.length, shadowHits.length)))
    return {
      activeSpaceId: params.activeSpaceId,
      shadowSpaceId: params.shadowSpaceId,
      activeHits,
      shadowHits,
      topKOverlap: overlap,
      topKOverlapRatio: overlap / denom,
      activeLatencyMs,
      shadowLatencyMs,
    }
  }
}

/** Configuration for the optional OpenSearch BM25 adapter (Section 9.6.1 & 19.1). */
export interface OpenSearchBm25Config {
  readonly baseUrl: string
  readonly indexName: string
  readonly k1?: number
  readonly b?: number
  readonly timeoutMs?: number
}

/**
 * Optional OpenSearch BM25 adapter complementing ParadeDB BM25 (`docker compose --profile opensearch`),
 * supporting configurable BM25 `(k1, b)`, CJK + code multi-field mappings, and exact keyword filters.
 */
export class OpenSearchBm25Adapter {
  readonly #config: OpenSearchBm25Config

  /**
   * Create an OpenSearch BM25 adapter.
   * @param config - OpenSearch endpoint, index name, and BM25 parameters.
   */
  constructor(config: OpenSearchBm25Config) {
    this.#config = config
  }

  /**
   * Build the Section 9.6.1 multi-field OpenSearch index settings and mappings (`cjk`, `code`, keywords, dates).
   * @returns OpenSearch PUT index body.
   */
  buildIndexDefinition(): Readonly<Record<string, unknown>> {
    return {
      settings: {
        index: {
          similarity: {
            memory_bm25: {
              type: 'BM25',
              k1: this.#config.k1 ?? 1.2,
              b: this.#config.b ?? 0.75,
            },
          },
        },
        analysis: {
          analyzer: {
            code_identifier_analyzer: {
              type: 'pattern',
              pattern: '[^\\p{L}\\p{N}_./:-]+',
              lowercase: true,
            },
          },
        },
      },
      mappings: {
        properties: {
          tenant_id: { type: 'keyword' },
          scope_id: { type: 'keyword' },
          object_type: { type: 'keyword' },
          object_id: { type: 'keyword' },
          object_revision: { type: 'long' },
          chunk_index: { type: 'integer' },
          entity_ids: { type: 'keyword' },
          status: { type: 'keyword' },
          epistemic_status: { type: 'keyword' },
          title: { type: 'text', analyzer: 'cjk', similarity: 'memory_bm25' },
          search_text: {
            type: 'text',
            analyzer: 'cjk',
            similarity: 'memory_bm25',
            fields: {
              code: {
                type: 'text',
                analyzer: 'code_identifier_analyzer',
                similarity: 'memory_bm25',
              },
            },
          },
          valid_from: { type: 'date' },
          valid_to: { type: 'date' },
          recorded_from: { type: 'date' },
          recorded_to: { type: 'date' },
        },
      },
    }
  }

  /**
   * Ensure the OpenSearch index exists with the configured BM25 similarity and analyzers.
   */
  async ensureIndex(): Promise<void> {
    const base = this.#config.baseUrl.replace(/\/+$/, '')
    const head = await fetch(`${base}/${encodeURIComponent(this.#config.indexName)}`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(this.#config.timeoutMs ?? 5_000),
    })
    if (head.ok) return
    const put = await fetch(`${base}/${encodeURIComponent(this.#config.indexName)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(this.buildIndexDefinition()),
      signal: AbortSignal.timeout(this.#config.timeoutMs ?? 10_000),
    })
    if (!put.ok) {
      throw new ValidationError(`OpenSearch index creation failed with HTTP ${String(put.status)}`, {
        status: put.status,
        body: await put.text(),
      })
    }
  }

  /**
   * Index or overwrite a single versioned document in OpenSearch.
   * @param tenantId - Tenant identifier.
   * @param input - Document fields.
   */
  async upsertDocument(tenantId: string, input: UpsertSearchDocumentInput): Promise<void> {
    const base = this.#config.baseUrl.replace(/\/+$/, '')
    const chunkIndex = input.chunkIndex ?? 0
    const docId = `${tenantId}:${input.objectType}:${input.objectId}:v${String(input.objectRevision)}:${String(chunkIndex)}`
    const res = await fetch(
      `${base}/${encodeURIComponent(this.#config.indexName)}/_doc/${encodeURIComponent(docId)}?refresh=wait_for`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          scope_id: input.scopeId,
          object_type: input.objectType,
          object_id: input.objectId,
          object_revision: input.objectRevision,
          chunk_index: chunkIndex,
          title: input.title ?? '',
          search_text: input.searchText,
          entity_ids: input.entityIds ?? [],
          status: input.status ?? 'active',
          epistemic_status: input.epistemicStatus ?? 'supported',
          valid_from: input.validFrom ?? null,
          valid_to: input.validTo ?? null,
          recorded_from: input.recordedFrom ?? new Date().toISOString(),
          recorded_to: input.recordedTo ?? null,
        }),
        signal: AbortSignal.timeout(this.#config.timeoutMs ?? 10_000),
      },
    )
    if (!res.ok) {
      throw new ValidationError(`OpenSearch upsert failed with HTTP ${String(res.status)}`, {
        status: res.status,
      })
    }
  }

  /**
   * Delete all OpenSearch documents belonging to purged objects during deletion closure.
   * @param tenantId - Tenant identifier.
   * @param objectIds - Purged object identifiers.
   */
  async purgeObjects(tenantId: string, objectIds: readonly string[]): Promise<void> {
    if (objectIds.length === 0) return
    const base = this.#config.baseUrl.replace(/\/+$/, '')
    const res = await fetch(
      `${base}/${encodeURIComponent(this.#config.indexName)}/_delete_by_query?refresh=true`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: {
            bool: {
              filter: [
                { term: { tenant_id: tenantId } },
                { terms: { object_id: [...objectIds] } },
              ],
            },
          },
        }),
        signal: AbortSignal.timeout(this.#config.timeoutMs ?? 10_000),
      },
    )
    if (!res.ok) {
      throw new ValidationError(`OpenSearch purge failed with HTTP ${String(res.status)}`, {
        status: res.status,
      })
    }
  }

  /**
   * Execute an OpenSearch BM25 search with tenant/scope/status filters.
   * @param tenantId - Tenant identifier.
   * @param query - BM25 search parameters.
   * @returns Ranked hits marked with `engine: 'opensearch_bm25'`.
   */
  async search(tenantId: string, query: Bm25SearchQuery): Promise<SearchCandidateHit[]> {
    const base = this.#config.baseUrl.replace(/\/+$/, '')
    const filter: unknown[] = [
      { term: { tenant_id: tenantId } },
      { terms: { scope_id: [...query.scopeIds] } },
      { term: { status: 'active' } },
    ]
    if (query.objectTypes !== undefined && query.objectTypes.length > 0) {
      filter.push({ terms: { object_type: [...query.objectTypes] } })
    }
    const should: unknown[] = []
    if (query.query.trim() !== '') {
      should.push({
        multi_match: {
          query: query.query,
          fields: ['title^1.5', 'search_text'],
        },
      })
    }
    if (query.codeQuery !== undefined && query.codeQuery.trim() !== '') {
      should.push({
        match: {
          'search_text.code': query.codeQuery,
        },
      })
    }
    const res = await fetch(`${base}/${encodeURIComponent(this.#config.indexName)}/_search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        size: query.topK,
        query: {
          bool: {
            filter,
            should,
            minimum_should_match: 1,
          },
        },
        sort: [{ _score: 'desc' }, { object_id: 'asc' }],
      }),
      signal: AbortSignal.timeout(this.#config.timeoutMs ?? 10_000),
    })
    if (!res.ok) {
      throw new ValidationError(`OpenSearch search failed with HTTP ${String(res.status)}`, {
        status: res.status,
      })
    }
    const body = (await res.json()) as {
      hits?: {
        hits?: readonly {
          _score?: number
          _source?: {
            object_type: MemoryObjectType
            object_id: string
            object_revision: number
            chunk_index: number
            scope_id: string
          }
        }[]
      }
    }
    const rawHits = body.hits?.hits ?? []
    const hits: SearchCandidateHit[] = []
    for (const h of rawHits) {
      if (h._source === undefined) continue
      hits.push({
        objectType: h._source.object_type,
        objectId: h._source.object_id,
        objectRevision: h._source.object_revision,
        chunkIndex: h._source.chunk_index,
        scopeId: h._source.scope_id,
        score: h._score ?? 0,
        rank: hits.length + 1,
        engine: 'opensearch_bm25',
      })
    }
    return hits
  }
}
