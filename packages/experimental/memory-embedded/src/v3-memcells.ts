/**
 * v3 MemCell (coherent multi-turn dialogue windows), consolidated Mental Model (evolving
 * reflection pages), and Graphiti-style active graph edge invalidation helpers for
 * `@moonweaveai/orsus-experimental-memory-embedded`.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/v3-memcells
 */

import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { ResolvedEmbeddedMemorySpec } from './config.ts'
import { EmbeddedMemoryError } from './errors.ts'
import type { IsTombstonedFn } from './layer0.ts'
import {
  buildCjkLexicalIndexText,
  buildCodeIdentifierIndexText,
  buildSafeFts5MatchQuery,
  cosineSimilarityBlob,
  encodeVectorFloat32Blob,
  isFactBitemporallyVisible,
  sha256Hex,
  validateAndNormVector,
} from './lexical.ts'
import {
  colNumber,
  colString,
  colUint8Array,
  isGraphRelationEdge,
  isMemCellRecord,
  isMentalModelRecord,
  parseJsonGuarded,
  queryAllRows,
  queryOneRow,
} from './row-parsers.ts'
import type {
  CommitMemCellResult,
  GraphRelationEdge,
  InvalidateGraphEdgesInput,
  ListMentalModelsInput,
  MarkMentalModelsDirtyInput,
  MemCellBm25SearchInput,
  MemCellDenseSearchInput,
  MemCellRecord,
  MemCellSearchHit,
  MentalModelBm25SearchInput,
  MentalModelDenseSearchInput,
  MentalModelRecord,
  MentalModelSearchHit,
  QualifiedNamespace,
  UpsertMemCellEmbeddingsInput,
  ValidTimeFilter,
} from './types.ts'

function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

function isMemCellTimeVisible(
  cell: Pick<MemCellRecord, 'time_start' | 'time_end' | 'created_at'>,
  validFilter: ValidTimeFilter,
  recordedCutoffIso: string,
): boolean {
  const effectiveValidFrom = cell.time_start ?? cell.created_at
  return isFactBitemporallyVisible(
    {
      valid_from: effectiveValidFrom,
      valid_to: null,
      recorded_from: cell.created_at,
      recorded_to: null,
    },
    validFilter,
    recordedCutoffIso,
  )
}

function isMemCellLineageLive(
  tenantId: string,
  cell: MemCellRecord,
  isTombstoned: IsTombstonedFn,
): boolean {
  if (cell.retention_status !== 'active') return false
  if (isTombstoned(tenantId, cell.memcell_id)) return false
  for (const obsId of cell.observation_ids) {
    if (isTombstoned(tenantId, obsId)) return false
  }
  return true
}

function isMentalModelLineageLive(
  tenantId: string,
  model: MentalModelRecord,
  isTombstoned: IsTombstonedFn,
): boolean {
  if (isTombstoned(tenantId, model.model_id)) return false
  for (const obsId of model.source_observation_ids) {
    if (isTombstoned(tenantId, obsId)) return false
  }
  for (const factId of model.source_fact_ids) {
    if (isTombstoned(tenantId, factId)) return false
  }
  for (const mcId of model.source_memcell_ids) {
    if (isTombstoned(tenantId, mcId)) return false
  }
  return true
}

function assertRegisteredSpaceDimension(
  db: DatabaseSync,
  tenantId: string,
  embeddingSpaceId: string,
  actualDim: number,
): void {
  const spaceRow = queryOneRow(
    db,
    'SELECT dimensions FROM embedding_spaces WHERE tenant_id = ? AND embedding_space_id = ?',
    tenantId,
    embeddingSpaceId,
  )
  if (spaceRow !== undefined) {
    const expectedDim = colNumber(spaceRow['dimensions'], -1)
    if (expectedDim !== actualDim) {
      throw new EmbeddedMemoryError(
        'EMBEDDING_SPACE_ERROR',
        `Embedding dimension mismatch for space "${embeddingSpaceId}": expected ${String(expectedDim)}, got ${String(actualDim)}`,
        { embeddingSpaceId, expectedDim, actualDim },
      )
    }
  }
}

function upsertMemCellFtsInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  cell: MemCellRecord,
): void {
  db.prepare('DELETE FROM memcells_fts WHERE tenant_id = ? AND memcell_id = ?').run(cell.tenant_id, cell.memcell_id)
  const cjk = buildCjkLexicalIndexText(cell.text, spec.ftsTokenizer)
  const code = buildCodeIdentifierIndexText(cell.text)
  if (cjk.length === 0 && code.length === 0) return
  db.prepare(
    `INSERT INTO memcells_fts (memcell_id, tenant_id, namespace, session_id, cjk_text, code_text)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(cell.memcell_id, cell.tenant_id, cell.namespace, cell.session_id, cjk, code)
}

function upsertMentalModelFtsInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  model: MentalModelRecord,
): void {
  db.prepare('DELETE FROM mental_models_fts WHERE tenant_id = ? AND model_id = ?').run(model.tenant_id, model.model_id)
  const combined = `${model.title}\n${model.content}`
  const cjk = buildCjkLexicalIndexText(combined, spec.ftsTokenizer)
  const code = buildCodeIdentifierIndexText(combined)
  if (cjk.length === 0 && code.length === 0) return
  db.prepare(
    `INSERT INTO mental_models_fts (model_id, tenant_id, namespace, model_kind, cjk_text, code_text)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(model.model_id, model.tenant_id, model.namespace, model.model_kind, cjk, code)
}

function upsertMemCellEmbeddingRowInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: {
    readonly tenantId: string
    readonly memcellId: string
    readonly namespace: QualifiedNamespace
    readonly embeddingSpaceId: string
    readonly modelFingerprint: string
    readonly vector: readonly number[]
    readonly nowIso: string
  },
): void {
  const norm = validateAndNormVector(input.vector, input.embeddingSpaceId, spec.vectorGuard)
  assertRegisteredSpaceDimension(db, input.tenantId, input.embeddingSpaceId, input.vector.length)
  const blob = encodeVectorFloat32Blob(input.vector)
  const digest = sha256Hex(`${input.embeddingSpaceId}:${input.modelFingerprint}:${input.vector.join(',')}`)
  db.prepare(
    `INSERT INTO memcell_embeddings (
       tenant_id, memcell_id, embedding_space_id, namespace, model_fingerprint,
       dimensions, vector_blob, l2_norm, vector_sha256, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, memcell_id, embedding_space_id)
     DO UPDATE SET
       model_fingerprint = excluded.model_fingerprint,
       dimensions = excluded.dimensions,
       vector_blob = excluded.vector_blob,
       l2_norm = excluded.l2_norm,
       vector_sha256 = excluded.vector_sha256,
       created_at = excluded.created_at`,
  ).run(
    input.tenantId,
    input.memcellId,
    input.embeddingSpaceId,
    input.namespace,
    input.modelFingerprint,
    input.vector.length,
    blob,
    norm,
    digest,
    input.nowIso,
  )
}

function upsertMentalModelEmbeddingRowInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: {
    readonly tenantId: string
    readonly modelId: string
    readonly namespace: QualifiedNamespace
    readonly embeddingSpaceId: string
    readonly vector: readonly number[]
    readonly updatedAt: string
  },
): void {
  const norm = validateAndNormVector(input.vector, input.embeddingSpaceId, spec.vectorGuard)
  assertRegisteredSpaceDimension(db, input.tenantId, input.embeddingSpaceId, input.vector.length)
  const blob = encodeVectorFloat32Blob(input.vector)
  const digest = sha256Hex(`${input.embeddingSpaceId}:${input.vector.join(',')}`)
  db.prepare(
    `INSERT INTO mental_model_embeddings (
       tenant_id, model_id, embedding_space_id, namespace, dimensions,
       vector_blob, l2_norm, vector_sha256, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, model_id, embedding_space_id)
     DO UPDATE SET
       dimensions = excluded.dimensions,
       vector_blob = excluded.vector_blob,
       l2_norm = excluded.l2_norm,
       vector_sha256 = excluded.vector_sha256,
       updated_at = excluded.updated_at`,
  ).run(
    input.tenantId,
    input.modelId,
    input.embeddingSpaceId,
    input.namespace,
    input.vector.length,
    blob,
    norm,
    digest,
    input.updatedAt,
  )
}

/**
 * Commit a coherent multi-turn MemCell idempotently on `(tenant_id, namespace, content_hash)`
 * and index it synchronously into `memcells_fts` (and optional dense embedding).
 * @param db - Open SQLite handle inside an active write transaction.
 * @param spec - Resolved embedded memory specification.
 * @param record - MemCell record to commit.
 * @returns Committed MemCell and deduplication flag.
 */
export function commitMemCellInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  record: MemCellRecord,
): CommitMemCellResult {
  const existing = queryOneRow(
    db,
    `SELECT record_json FROM memcells
     WHERE tenant_id = ? AND namespace = ? AND content_hash = ?`,
    record.tenant_id,
    record.namespace,
    record.content_hash,
  )
  if (existing !== undefined) {
    const parsed = parseJsonGuarded(existing['record_json'], 'memcells.record_json', isMemCellRecord)
    if (record.embedding_vector !== undefined && record.embedding_space_id.length > 0) {
      upsertMemCellEmbeddingRowInTx(db, spec, {
        tenantId: parsed.tenant_id,
        memcellId: parsed.memcell_id,
        namespace: parsed.namespace,
        embeddingSpaceId: record.embedding_space_id,
        modelFingerprint: record.embedding_model_fingerprint ?? record.embedding_space_id,
        vector: record.embedding_vector,
        nowIso: record.created_at,
      })
    }
    return { memcell: parsed, dedup_hit: true }
  }

  const stored: MemCellRecord = {
    ...record,
    embedding_vector: undefined,
  }
  db.prepare(
    `INSERT INTO memcells (
       tenant_id, memcell_id, namespace, session_id, seq_start, seq_end,
       time_start, time_end, text, content_hash, retention_status,
       embedding_space_id, embedding_model_fingerprint, created_at, record_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    stored.tenant_id,
    stored.memcell_id,
    stored.namespace,
    stored.session_id,
    stored.seq_start,
    stored.seq_end,
    stored.time_start,
    stored.time_end,
    stored.text,
    stored.content_hash,
    stored.retention_status,
    stored.embedding_space_id,
    stored.embedding_model_fingerprint ?? null,
    stored.created_at,
    JSON.stringify(stored),
  )

  if (stored.retention_status === 'active') {
    upsertMemCellFtsInTx(db, spec, stored)
  }
  if (record.embedding_vector !== undefined && record.embedding_space_id.length > 0) {
    upsertMemCellEmbeddingRowInTx(db, spec, {
      tenantId: stored.tenant_id,
      memcellId: stored.memcell_id,
      namespace: stored.namespace,
      embeddingSpaceId: record.embedding_space_id,
      modelFingerprint: record.embedding_model_fingerprint ?? record.embedding_space_id,
      vector: record.embedding_vector,
      nowIso: stored.created_at,
    })
  }
  return { memcell: stored, dedup_hit: false }
}

/**
 * Attach or update dense embeddings on active, non-tombstoned MemCells within one embedding space.
 * @param db - Open SQLite handle inside an active write transaction.
 * @param spec - Resolved embedded memory specification.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - MemCell embeddings batch.
 * @returns Count of active MemCells updated.
 */
export function upsertMemCellEmbeddingsInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  isTombstoned: IsTombstonedFn,
  input: UpsertMemCellEmbeddingsInput,
): number {
  const nowIso = new Date().toISOString()
  let updated = 0
  for (const item of input.embeddings) {
    const row = queryOneRow(
      db,
      `SELECT retention_status, record_json FROM memcells
       WHERE tenant_id = ? AND namespace = ? AND memcell_id = ?`,
      input.tenant_id,
      input.namespace,
      item.memcell_id,
    )
    if (row === undefined || colString(row['retention_status']) !== 'active') continue
    const parsed = parseJsonGuarded(row['record_json'], 'memcells.record_json', isMemCellRecord)
    if (!isMemCellLineageLive(input.tenant_id, parsed, isTombstoned)) continue

    upsertMemCellEmbeddingRowInTx(db, spec, {
      tenantId: input.tenant_id,
      memcellId: item.memcell_id,
      namespace: input.namespace,
      embeddingSpaceId: input.embedding_space_id,
      modelFingerprint: input.model_fingerprint,
      vector: item.vector,
      nowIso,
    })
    const refreshed: MemCellRecord = {
      ...parsed,
      embedding_space_id: input.embedding_space_id,
      embedding_model_fingerprint: input.model_fingerprint,
    }
    db.prepare(
      `UPDATE memcells
       SET embedding_space_id = ?, embedding_model_fingerprint = ?, record_json = ?
       WHERE tenant_id = ? AND namespace = ? AND memcell_id = ?`,
    ).run(
      input.embedding_space_id,
      input.model_fingerprint,
      JSON.stringify(refreshed),
      input.tenant_id,
      input.namespace,
      item.memcell_id,
    )
    updated += 1
  }
  return updated
}

/**
 * Execute FTS5 BM25 lexical search over active, non-tombstoned MemCells.
 * @param db - Open SQLite handle.
 * @param spec - Resolved embedded memory specification.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - MemCell BM25 search query.
 * @returns Ranked MemCell hits.
 */
export function searchMemCellsBm25InTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  isTombstoned: IsTombstonedFn,
  input: MemCellBm25SearchInput,
): readonly MemCellSearchHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const matchExpr = buildSafeFts5MatchQuery(input.query, spec.ftsTokenizer)
  if (matchExpr === null) return []

  const nsPh = sqlPlaceholders(input.namespaces.length)
  const rawLimit = Math.max(
    input.limit * spec.ftsTokenizer.bm25CandidateMultiplier,
    spec.ftsTokenizer.bm25CandidateFloor,
  )
  const sessionClause = input.session_id !== undefined ? 'AND session_id = ?' : ''
  const args: SQLInputValue[] = [
    spec.ftsTokenizer.cjkColumnWeight,
    spec.ftsTokenizer.codeColumnWeight,
    matchExpr,
    input.tenant_id,
    ...input.namespaces,
  ]
  if (input.session_id !== undefined) args.push(input.session_id)
  args.push(rawLimit)

  const ftsRows = queryAllRows(
    db,
    `SELECT memcell_id, -bm25(memcells_fts, 0.0, 0.0, 0.0, 0.0, ?, ?) AS score
     FROM memcells_fts
     WHERE memcells_fts MATCH ?
       AND tenant_id = ?
       AND namespace IN (${nsPh})
       ${sessionClause}
     ORDER BY score DESC, memcell_id ASC
     LIMIT ?`,
    ...args,
  )

  const hits: MemCellSearchHit[] = []
  for (const r of ftsRows) {
    if (hits.length >= input.limit) break
    const mcId = colString(r['memcell_id'])
    if (isTombstoned(input.tenant_id, mcId)) continue
    const row = queryOneRow(
      db,
      `SELECT record_json FROM memcells
       WHERE tenant_id = ? AND memcell_id = ? AND retention_status = 'active'`,
      input.tenant_id,
      mcId,
    )
    if (row === undefined) continue
    const cell = parseJsonGuarded(row['record_json'], 'memcells.record_json', isMemCellRecord)
    if (!isMemCellLineageLive(input.tenant_id, cell, isTombstoned)) continue
    if (!isMemCellTimeVisible(cell, input.valid_time, input.recorded_time_cutoff)) continue
    const score = colNumber(r['score'], 0)
    if (score <= 0) continue
    hits.push({
      memory_version_id: `MC:${cell.memcell_id}:v1`,
      memcell_id: cell.memcell_id,
      session_id: cell.session_id,
      seq_start: cell.seq_start,
      seq_end: cell.seq_end,
      namespace: cell.namespace,
      raw_score: score,
      rank: hits.length + 1,
      memcell: cell,
    })
  }
  return hits
}

/**
 * Execute space-isolated cosine vector search over active, non-tombstoned MemCells.
 * @param db - Open SQLite handle.
 * @param spec - Resolved embedded memory specification.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - MemCell dense search query.
 * @returns Ranked MemCell hits strictly within `input.embedding_space_id`.
 */
export function searchMemCellsDenseInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  isTombstoned: IsTombstonedFn,
  input: MemCellDenseSearchInput,
): readonly MemCellSearchHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const qNorm = validateAndNormVector(input.query_vector, input.embedding_space_id, spec.vectorGuard)
  assertRegisteredSpaceDimension(db, input.tenant_id, input.embedding_space_id, input.query_vector.length)

  const nsPh = sqlPlaceholders(input.namespaces.length)
  const sessionClause = input.session_id !== undefined ? 'AND mc.session_id = ?' : ''
  const args: SQLInputValue[] = [input.tenant_id, input.embedding_space_id, ...input.namespaces]
  if (input.session_id !== undefined) args.push(input.session_id)

  const rows = queryAllRows(
    db,
    `SELECT e.memcell_id, e.vector_blob, e.l2_norm, e.dimensions, mc.record_json
     FROM memcell_embeddings e
     JOIN memcells mc
       ON mc.tenant_id = e.tenant_id AND mc.memcell_id = e.memcell_id
     WHERE e.tenant_id = ?
       AND e.embedding_space_id = ?
       AND e.namespace IN (${nsPh})
       AND mc.retention_status = 'active'
       ${sessionClause}`,
    ...args,
  )

  const scored: { readonly cell: MemCellRecord; readonly score: number }[] = []
  for (const r of rows) {
    const mcId = colString(r['memcell_id'])
    if (isTombstoned(input.tenant_id, mcId)) continue
    const blob = colUint8Array(r['vector_blob'])
    if (blob === null || colNumber(r['dimensions'], 0) !== input.query_vector.length) continue
    const cell = parseJsonGuarded(r['record_json'], 'memcells.record_json', isMemCellRecord)
    if (!isMemCellLineageLive(input.tenant_id, cell, isTombstoned)) continue
    if (!isMemCellTimeVisible(cell, input.valid_time, input.recorded_time_cutoff)) continue
    const score = cosineSimilarityBlob(
      blob,
      input.query_vector,
      qNorm,
      spec.vectorGuard,
    )
    if (score === null || !Number.isFinite(score)) continue
    scored.push({ cell, score })
  }

  scored.sort((a, b) => b.score - a.score || a.cell.memcell_id.localeCompare(b.cell.memcell_id))
  return scored.slice(0, input.limit).map((item, idx) => ({
    memory_version_id: `MC:${item.cell.memcell_id}:v1`,
    memcell_id: item.cell.memcell_id,
    session_id: item.cell.session_id,
    seq_start: item.cell.seq_start,
    seq_end: item.cell.seq_end,
    namespace: item.cell.namespace,
    raw_score: item.score,
    rank: idx + 1,
    memcell: item.cell,
  }))
}

/**
 * Fetch active, non-tombstoned MemCells by explicit IDs within authorized namespaces.
 * @param db - Open SQLite handle.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param tenantId - Tenant identifier.
 * @param namespaces - Authorized namespaces.
 * @param memcellIds - Requested MemCell IDs.
 * @param recordedTimeCutoff - Optional recorded-time cutoff ISO string.
 * @returns Matching live MemCells in requested order.
 */
export function getMemCellsByIdsInTx(
  db: DatabaseSync,
  isTombstoned: IsTombstonedFn,
  tenantId: string,
  namespaces: readonly QualifiedNamespace[],
  memcellIds: readonly string[],
  recordedTimeCutoff?: string,
): readonly MemCellRecord[] {
  if (namespaces.length === 0 || memcellIds.length === 0) return []
  const nsPh = sqlPlaceholders(namespaces.length)
  const idPh = sqlPlaceholders(memcellIds.length)
  const rows = queryAllRows(
    db,
    `SELECT memcell_id, record_json FROM memcells
     WHERE tenant_id = ?
       AND namespace IN (${nsPh})
       AND memcell_id IN (${idPh})
       AND retention_status = 'active'`,
    tenantId,
    ...namespaces,
    ...memcellIds,
  )
  const cutoffMs = recordedTimeCutoff === undefined ? Number.POSITIVE_INFINITY : Date.parse(recordedTimeCutoff)
  const byId = new Map<string, MemCellRecord>()
  for (const r of rows) {
    const mcId = colString(r['memcell_id'])
    if (isTombstoned(tenantId, mcId)) continue
    const cell = parseJsonGuarded(r['record_json'], 'memcells.record_json', isMemCellRecord)
    if (!isMemCellLineageLive(tenantId, cell, isTombstoned)) continue
    if (Date.parse(cell.created_at) > cutoffMs) continue
    byId.set(mcId, cell)
  }
  const out: MemCellRecord[] = []
  for (const id of memcellIds) {
    const found = byId.get(id)
    if (found !== undefined) out.push(found)
  }
  return out
}

/**
 * Upsert an evolving Mental Model keyed by `(tenant_id, namespace, model_key)`, monotonically
 * incrementing `version` when updating an existing key and refreshing FTS5 + optional embedding.
 * @param db - Open SQLite handle inside an active write transaction.
 * @param spec - Resolved embedded memory specification.
 * @param record - Mental Model payload to upsert.
 * @returns Persisted Mental Model with resolved `model_id` and monotonic `version`.
 */
export function upsertMentalModelInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  record: MentalModelRecord,
): MentalModelRecord {
  const existing = queryOneRow(
    db,
    `SELECT model_id, version FROM mental_models
     WHERE tenant_id = ? AND namespace = ? AND model_key = ?`,
    record.tenant_id,
    record.namespace,
    record.model_key,
  )
  const resolvedId = existing !== undefined ? colString(existing['model_id'], record.model_id) : record.model_id
  const nextVersion = existing !== undefined ? Math.max(colNumber(existing['version'], 0) + 1, record.version) : Math.max(1, record.version)
  const stored: MentalModelRecord = {
    ...record,
    model_id: resolvedId,
    version: nextVersion,
    embedding_vector: undefined,
  }

  db.prepare(
    `INSERT INTO mental_models (
       tenant_id, model_id, namespace, model_key, model_kind, title, content,
       version, dirty, content_hash, retention_status, embedding_space_id, updated_at, record_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
     ON CONFLICT (tenant_id, namespace, model_key)
     DO UPDATE SET
       model_kind = excluded.model_kind,
       title = excluded.title,
       content = excluded.content,
       version = excluded.version,
       dirty = excluded.dirty,
       content_hash = excluded.content_hash,
       retention_status = 'active',
       embedding_space_id = excluded.embedding_space_id,
       updated_at = excluded.updated_at,
       record_json = excluded.record_json`,
  ).run(
    stored.tenant_id,
    stored.model_id,
    stored.namespace,
    stored.model_key,
    stored.model_kind,
    stored.title,
    stored.content,
    stored.version,
    stored.dirty ? 1 : 0,
    stored.content_hash,
    stored.embedding_space_id,
    stored.updated_at,
    JSON.stringify(stored),
  )

  upsertMentalModelFtsInTx(db, spec, stored)
  if (record.embedding_vector !== undefined && record.embedding_space_id.length > 0) {
    upsertMentalModelEmbeddingRowInTx(db, spec, {
      tenantId: stored.tenant_id,
      modelId: stored.model_id,
      namespace: stored.namespace,
      embeddingSpaceId: record.embedding_space_id,
      vector: record.embedding_vector,
      updatedAt: stored.updated_at,
    })
  }
  return stored
}

/**
 * List active, non-tombstoned Mental Models filtered by optional kind, key, or dirty flag.
 * @param db - Open SQLite handle.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - Listing filter criteria.
 * @returns Matching live Mental Models ordered by `updated_at DESC, model_key ASC`.
 */
export function listMentalModelsInTx(
  db: DatabaseSync,
  isTombstoned: IsTombstonedFn,
  input: ListMentalModelsInput,
): readonly MentalModelRecord[] {
  if (input.namespaces.length === 0) return []
  const nsPh = sqlPlaceholders(input.namespaces.length)
  const clauses: string[] = ['tenant_id = ?', `namespace IN (${nsPh})`, "retention_status = 'active'"]
  const args: SQLInputValue[] = [input.tenant_id, ...input.namespaces]
  if (input.model_kind !== undefined) {
    clauses.push('model_kind = ?')
    args.push(input.model_kind)
  }
  if (input.model_key !== undefined) {
    clauses.push('model_key = ?')
    args.push(input.model_key)
  }
  if (input.dirty_only === true) {
    clauses.push('dirty = 1')
  }

  const rows = queryAllRows(
    db,
    `SELECT record_json FROM mental_models
     WHERE ${clauses.join(' AND ')}
     ORDER BY updated_at DESC, model_key ASC`,
    ...args,
  )
  const out: MentalModelRecord[] = []
  const limit = input.limit ?? Number.POSITIVE_INFINITY
  for (const r of rows) {
    if (out.length >= limit) break
    const model = parseJsonGuarded(r['record_json'], 'mental_models.record_json', isMentalModelRecord)
    if (!isMentalModelLineageLive(input.tenant_id, model, isTombstoned)) continue
    out.push(model)
  }
  return out
}

/**
 * Execute FTS5 BM25 lexical search over active, non-tombstoned Mental Models.
 * @param db - Open SQLite handle.
 * @param spec - Resolved embedded memory specification.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - Mental Model BM25 search query.
 * @returns Ranked Mental Model hits.
 */
export function searchMentalModelsBm25InTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  isTombstoned: IsTombstonedFn,
  input: MentalModelBm25SearchInput,
): readonly MentalModelSearchHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const matchExpr = buildSafeFts5MatchQuery(input.query, spec.ftsTokenizer)
  if (matchExpr === null) return []

  const nsPh = sqlPlaceholders(input.namespaces.length)
  const rawLimit = Math.max(
    input.limit * spec.ftsTokenizer.bm25CandidateMultiplier,
    spec.ftsTokenizer.bm25CandidateFloor,
  )
  const kindClause = input.model_kind !== undefined ? 'AND model_kind = ?' : ''
  const args: SQLInputValue[] = [
    spec.ftsTokenizer.cjkColumnWeight,
    spec.ftsTokenizer.codeColumnWeight,
    matchExpr,
    input.tenant_id,
    ...input.namespaces,
  ]
  if (input.model_kind !== undefined) args.push(input.model_kind)
  args.push(rawLimit)

  const ftsRows = queryAllRows(
    db,
    `SELECT model_id, -bm25(mental_models_fts, 0.0, 0.0, 0.0, 0.0, ?, ?) AS score
     FROM mental_models_fts
     WHERE mental_models_fts MATCH ?
       AND tenant_id = ?
       AND namespace IN (${nsPh})
       ${kindClause}
     ORDER BY score DESC, model_id ASC
     LIMIT ?`,
    ...args,
  )
  const cutoffMs = Date.parse(input.recorded_time_cutoff)
  const hits: MentalModelSearchHit[] = []
  for (const r of ftsRows) {
    if (hits.length >= input.limit) break
    const modelId = colString(r['model_id'])
    if (isTombstoned(input.tenant_id, modelId)) continue
    const row = queryOneRow(
      db,
      `SELECT record_json FROM mental_models
       WHERE tenant_id = ? AND model_id = ? AND retention_status = 'active'`,
      input.tenant_id,
      modelId,
    )
    if (row === undefined) continue
    const model = parseJsonGuarded(row['record_json'], 'mental_models.record_json', isMentalModelRecord)
    if (!isMentalModelLineageLive(input.tenant_id, model, isTombstoned)) continue
    if (Date.parse(model.updated_at) > cutoffMs) continue
    const score = colNumber(r['score'], 0)
    if (score <= 0) continue
    hits.push({
      memory_version_id: `MM:${model.model_id}:v1`,
      model_id: model.model_id,
      model_key: model.model_key,
      model_kind: model.model_kind,
      namespace: model.namespace,
      raw_score: score,
      rank: hits.length + 1,
      model,
    })
  }
  return hits
}

/**
 * Execute space-isolated cosine vector search over active, non-tombstoned Mental Models.
 * @param db - Open SQLite handle.
 * @param spec - Resolved embedded memory specification.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - Mental Model dense search query.
 * @returns Ranked Mental Model hits strictly within `input.embedding_space_id`.
 */
export function searchMentalModelsDenseInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  isTombstoned: IsTombstonedFn,
  input: MentalModelDenseSearchInput,
): readonly MentalModelSearchHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const qNorm = validateAndNormVector(input.query_vector, input.embedding_space_id, spec.vectorGuard)
  assertRegisteredSpaceDimension(db, input.tenant_id, input.embedding_space_id, input.query_vector.length)

  const nsPh = sqlPlaceholders(input.namespaces.length)
  const kindClause = input.model_kind !== undefined ? 'AND mm.model_kind = ?' : ''
  const args: SQLInputValue[] = [input.tenant_id, input.embedding_space_id, ...input.namespaces]
  if (input.model_kind !== undefined) args.push(input.model_kind)

  const rows = queryAllRows(
    db,
    `SELECT e.model_id, e.vector_blob, e.l2_norm, e.dimensions, mm.record_json
     FROM mental_model_embeddings e
     JOIN mental_models mm
       ON mm.tenant_id = e.tenant_id AND mm.model_id = e.model_id
     WHERE e.tenant_id = ?
       AND e.embedding_space_id = ?
       AND e.namespace IN (${nsPh})
       AND mm.retention_status = 'active'
       ${kindClause}`,
    ...args,
  )

  const cutoffMs = Date.parse(input.recorded_time_cutoff)
  const scored: { readonly model: MentalModelRecord; readonly score: number }[] = []
  for (const r of rows) {
    const modelId = colString(r['model_id'])
    if (isTombstoned(input.tenant_id, modelId)) continue
    const blob = colUint8Array(r['vector_blob'])
    if (blob === null || colNumber(r['dimensions'], 0) !== input.query_vector.length) continue
    const model = parseJsonGuarded(r['record_json'], 'mental_models.record_json', isMentalModelRecord)
    if (!isMentalModelLineageLive(input.tenant_id, model, isTombstoned)) continue
    if (Date.parse(model.updated_at) > cutoffMs) continue
    const score = cosineSimilarityBlob(
      blob,
      input.query_vector,
      qNorm,
      spec.vectorGuard,
    )
    if (score === null || !Number.isFinite(score)) continue
    scored.push({ model, score })
  }

  scored.sort((a, b) => b.score - a.score || a.model.model_id.localeCompare(b.model.model_id))
  return scored.slice(0, input.limit).map((item, idx) => ({
    memory_version_id: `MM:${item.model.model_id}:v1`,
    model_id: item.model.model_id,
    model_key: item.model.model_key,
    model_kind: item.model.model_kind,
    namespace: item.model.namespace,
    raw_score: item.score,
    rank: idx + 1,
    model: item.model,
  }))
}

/**
 * Mark active Mental Models citing any of the specified fact, MemCell, or observation IDs as `dirty = true`.
 * @param db - Open SQLite handle inside an active write transaction.
 * @param input - Source IDs that changed or were superseded.
 * @returns Count of Mental Models marked dirty.
 */
export function markMentalModelsDirtyForSourcesInTx(
  db: DatabaseSync,
  input: MarkMentalModelsDirtyInput,
): number {
  const factSet = new Set(input.fact_ids ?? [])
  const mcSet = new Set(input.memcell_ids ?? [])
  const obsSet = new Set(input.observation_ids ?? [])
  if (factSet.size === 0 && mcSet.size === 0 && obsSet.size === 0) return 0

  const rows = queryAllRows(
    db,
    `SELECT model_id, record_json FROM mental_models
     WHERE tenant_id = ? AND namespace = ? AND retention_status = 'active'`,
    input.tenant_id,
    input.namespace,
  )
  let marked = 0
  for (const r of rows) {
    const model = parseJsonGuarded(r['record_json'], 'mental_models.record_json', isMentalModelRecord)
    const touches =
      model.source_fact_ids.some(id => factSet.has(id))
      || model.source_memcell_ids.some(id => mcSet.has(id))
      || model.source_observation_ids.some(id => obsSet.has(id))
    if (!touches) continue
    if (!model.dirty) {
      const updated: MentalModelRecord = { ...model, dirty: true }
      db.prepare(
        `UPDATE mental_models SET dirty = 1, record_json = ?
         WHERE tenant_id = ? AND model_id = ?`,
      ).run(JSON.stringify(updated), input.tenant_id, model.model_id)
      marked += 1
    }
  }
  return marked
}

/**
 * Close `valid_to` and `recorded_to` and set `epistemic_status = 'superseded'` on active
 * conflicting graph edges matching `(tenant_id, namespace, source_id[, relation])` (Graphiti Edge Invalidation).
 * @param db - Open SQLite handle inside an active write transaction.
 * @param input - Edge invalidation target and effective timestamps.
 * @returns Count of active graph edges invalidated.
 */
export function invalidateGraphEdgesInTx(
  db: DatabaseSync,
  input: InvalidateGraphEdgesInput,
): number {
  const relClause = input.relation !== undefined ? 'AND relation = ?' : ''
  const args: SQLInputValue[] = [input.tenant_id, input.namespace, input.source_id]
  if (input.relation !== undefined) args.push(input.relation)

  const rows = queryAllRows(
    db,
    `SELECT edge_id, edge_json FROM relation_edges
     WHERE tenant_id = ?
       AND namespace = ?
       AND source_id = ?
       AND valid_to IS NULL
       AND recorded_to IS NULL
       AND retention_status = 'active'
       ${relClause}`,
    ...args,
  )
  const requestedValidToMs = Date.parse(input.valid_to)
  let count = 0
  for (const r of rows) {
    const edge = parseJsonGuarded(r['edge_json'], 'relation_edges.edge_json', isGraphRelationEdge)
    const edgeValidFromMs = edge.valid_from === null ? Number.NEGATIVE_INFINITY : Date.parse(edge.valid_from)
    const effectiveValidTo =
      Number.isFinite(edgeValidFromMs) && Number.isFinite(requestedValidToMs) && requestedValidToMs <= edgeValidFromMs
        ? new Date(edgeValidFromMs + 1).toISOString()
        : input.valid_to
    const closed: GraphRelationEdge = {
      ...edge,
      valid_to: effectiveValidTo,
      recorded_to: input.now_iso,
      epistemic_status: 'superseded',
    }
    db.prepare(
      `UPDATE relation_edges
       SET valid_to = ?, recorded_to = ?, epistemic_status = 'superseded', edge_json = ?
       WHERE tenant_id = ? AND edge_id = ?`,
    ).run(effectiveValidTo, input.now_iso, JSON.stringify(closed), input.tenant_id, edge.edge_id)
    count += 1
  }
  return count
}
