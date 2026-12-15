/**
 * v3 MemCell (coherent multi-turn dialogue windows), consolidated Mental Model (evolving
 * reflection pages), and Graphiti-style active graph edge invalidation helpers for
 * `@moonweaveai/orsus-experimental-memory-embedded`.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/v3-memcells
 */

import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { searchAngularCandidates } from './angular-index.ts'
import type { ResolvedEmbeddedMemorySpec } from './config.ts'
import { EmbeddedMemoryError } from './errors.ts'
import type { IsTombstonedFn } from './layer0.ts'
import {
  buildCjkLexicalIndexText,
  buildCodeIdentifierIndexText,
  buildSafeFts5MatchQuery,
  cosineSimilarityBlob,
  decodeVectorFloat32Blob,
  encodeVectorFloat32Blob,
  passageTimeSql,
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
  AdjacentMemCellsInput,
  CommitMemCellResult,
  GraphRelationEdge,
  InvalidateGraphEdgesInput,
  ListMentalModelsInput,
  MarkMemCellsSupersededInput,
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
} from './types.ts'

function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

function isMemCellLineageLive(
  tenantId: string,
  cell: MemCellRecord,
  isTombstoned: IsTombstonedFn,
): boolean {
  if (cell.retention_status !== 'active') return false
  if (isTombstoned(tenantId, cell.namespace) || isTombstoned(tenantId, cell.memcell_id)) return false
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
    if (record.completed_retain_batch_keys === undefined || record.completed_retain_batch_keys.length === 0) {
      return { memcell: parsed, dedup_hit: true }
    }
    const updated = {
      ...parsed,
      completed_retain_batch_keys: [...new Set([
        ...(parsed.completed_retain_batch_keys ?? []),
        ...record.completed_retain_batch_keys,
      ])],
    }
    db.prepare('UPDATE memcells SET record_json = ? WHERE tenant_id = ? AND memcell_id = ?')
      .run(JSON.stringify(updated), parsed.tenant_id, parsed.memcell_id)
    return { memcell: updated, dedup_hit: true }
  }

  const stored: MemCellRecord = {
    ...record,
    embedding_vector: undefined,
  }
  const supersededIds = stored.superseded_fact_ids ?? []
  db.prepare(
    `INSERT INTO memcells (
       tenant_id, memcell_id, namespace, session_id, seq_start, seq_end,
       time_start, time_end, text, content_hash, retention_status,
       embedding_space_id, embedding_model_fingerprint, superseded_fact_ids_json, created_at, record_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    JSON.stringify(supersededIds),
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
 * @param input - MemCell BM25 search query.
 * @returns Ranked MemCell hits.
 */
export function searchMemCellsBm25InTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: MemCellBm25SearchInput,
): readonly MemCellSearchHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const matchExpr = buildSafeFts5MatchQuery(input.query, spec.ftsTokenizer)
  if (matchExpr === null) return []

  const nsPh = sqlPlaceholders(input.namespaces.length)
  const time = passageTimeSql(
    'mc.created_at',
    'COALESCE(mc.time_start, mc.created_at)',
    'COALESCE(mc.time_end, mc.time_start, mc.created_at)',
    input.valid_time,
    input.recorded_time_cutoff,
  )
  const sessionClause = input.session_id === undefined ? '' : 'AND mc.session_id = ?'
  const rows = queryAllRows(
    db,
    `SELECT mc.record_json, -bm25(memcells_fts, 0.0, 0.0, 0.0, 0.0, ?, ?) AS score
     FROM memcells_fts
     JOIN memcells mc
       ON mc.tenant_id = memcells_fts.tenant_id AND mc.memcell_id = memcells_fts.memcell_id AND mc.namespace = memcells_fts.namespace
     WHERE memcells_fts MATCH ?
       AND mc.tenant_id = ?
       AND mc.namespace IN (${nsPh})
       AND mc.retention_status = 'active'
       ${sessionClause}
       ${time.clause}
       AND NOT EXISTS (
         SELECT 1 FROM v3_tombstones dt
         WHERE dt.tenant_id = mc.tenant_id AND dt.target_id = mc.memcell_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM tombstones t
         WHERE t.tenant_id = mc.tenant_id
           AND (t.target_id = mc.namespace OR t.target_id = mc.memcell_id
             OR t.target_id IN (SELECT value FROM json_each(mc.record_json, '$.observation_ids')))
       )
     ORDER BY score DESC, mc.memcell_id ASC
     LIMIT ?`,
    spec.ftsTokenizer.cjkColumnWeight,
    spec.ftsTokenizer.codeColumnWeight,
    matchExpr,
    input.tenant_id,
    ...input.namespaces,
    ...(input.session_id === undefined ? [] : [input.session_id]),
    ...time.values,
    input.limit,
  )
  return rows.map((row, index) => {
    const record = parseJsonGuarded(row['record_json'], 'memcells.record_json', isMemCellRecord)
    return {
      memory_version_id: `MC:${record.memcell_id}:v1`,
      memcell_id: record.memcell_id,
      session_id: record.session_id,
      seq_start: record.seq_start,
      seq_end: record.seq_end,
      namespace: record.namespace,
      raw_score: colNumber(row['score'], 0),
      rank: index + 1,
      memcell: record,
    }
  })
}

/**
 * Rank a bounded, space-isolated MemCell pool by exact cosine similarity.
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

  const time = passageTimeSql(
    'mc.created_at',
    'COALESCE(mc.time_start, mc.created_at)',
    'COALESCE(mc.time_end, mc.time_start, mc.created_at)',
    input.valid_time,
    input.recorded_time_cutoff,
  )
  const sessionClause = input.session_id === undefined ? '' : 'AND mc.session_id = ?'
  const keys = searchAngularCandidates(db, {
    tenantId: input.tenant_id,
    namespaces: input.namespaces,
    spaceId: input.embedding_space_id,
    kinds: ['memcell'],
    queryVector: input.query_vector,
    effort: spec.angularSearch,
  })
  const readVector = db.prepare(
    `SELECT e.vector_blob, e.dimensions, mc.record_json
     FROM memcell_embeddings e
     JOIN memcells mc
       ON mc.tenant_id = e.tenant_id AND mc.memcell_id = e.memcell_id AND mc.namespace = e.namespace
     WHERE e.tenant_id = ? AND e.embedding_space_id = ? AND e.namespace = ? AND e.memcell_id = ?
       AND mc.retention_status = 'active'
       ${sessionClause}
       ${time.clause}`,
  )
  const sessionValues = input.session_id === undefined ? [] : [input.session_id]
  const scored: { readonly cell: MemCellRecord; readonly score: number }[] = []
  for (const key of keys) {
    if (isTombstoned(input.tenant_id, key.objectId)) continue
    const r = readVector.get(
      input.tenant_id, input.embedding_space_id, key.namespace, key.objectId, ...sessionValues, ...time.values,
    )
    if (r === undefined) continue
    const blob = colUint8Array(r['vector_blob'])
    if (blob === null || colNumber(r['dimensions'], 0) !== input.query_vector.length) continue
    const cell = parseJsonGuarded(r['record_json'], 'memcells.record_json', isMemCellRecord)
    if (!isMemCellLineageLive(input.tenant_id, cell, isTombstoned)) continue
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

function hydrateMemCellEmbeddingsInTx(
  db: DatabaseSync,
  tenantId: string,
  cells: readonly MemCellRecord[],
): readonly MemCellRecord[] {
  if (cells.length === 0) return cells
  const uniqueIds = [...new Set(cells.map(c => c.memcell_id))]
  const byMemCell = new Map<string, { readonly embeddingSpaceId: string; readonly vector: readonly number[] }[]>()
  const batchSize = 500
  for (let offset = 0; offset < uniqueIds.length; offset += batchSize) {
    const batch = uniqueIds.slice(offset, offset + batchSize)
    const idPh = sqlPlaceholders(batch.length)
    const rows = queryAllRows(
      db,
      `SELECT memcell_id, embedding_space_id, vector_blob
       FROM memcell_embeddings
       WHERE tenant_id = ? AND memcell_id IN (${idPh})
       ORDER BY created_at DESC`,
      tenantId,
      ...batch,
    )
    for (const r of rows) {
      const mcId = colString(r['memcell_id'])
      const blob = colUint8Array(r['vector_blob'])
      if (blob === null) continue
      const vec = decodeVectorFloat32Blob(blob)
      if (vec === null || vec.length === 0) continue
      const list = byMemCell.get(mcId) ?? []
      list.push({ embeddingSpaceId: colString(r['embedding_space_id']), vector: vec })
      byMemCell.set(mcId, list)
    }
  }
  return cells.map((cell) => {
    const candidates = byMemCell.get(cell.memcell_id)
    if (candidates === undefined || candidates.length === 0) return cell
    const exact = cell.embedding_space_id.length > 0
      ? candidates.find(c => c.embeddingSpaceId === cell.embedding_space_id)
      : undefined
    const chosen = exact ?? candidates[0]
    if (chosen === undefined) return cell
    return {
      ...cell,
      embedding_space_id: cell.embedding_space_id.length > 0 ? cell.embedding_space_id : chosen.embeddingSpaceId,
      embedding_vector: chosen.vector,
    }
  })
}

/**
 * Fetch active, non-tombstoned MemCells by explicit IDs within authorized namespaces.
 * @param db - Open SQLite handle.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param tenantId - Tenant identifier.
 * @param namespaces - Authorized namespaces.
 * @param memcellIds - Requested MemCell IDs.
 * @param recordedTimeCutoff - Optional recorded-time cutoff ISO string.
 * @param hydrateEmbeddings - attach dense vectors when the caller needs them.
 * @returns Matching live MemCells in requested order.
 */
export function getMemCellsByIdsInTx(
  db: DatabaseSync,
  isTombstoned: IsTombstonedFn,
  tenantId: string,
  namespaces: readonly QualifiedNamespace[],
  memcellIds: readonly string[],
  recordedTimeCutoff?: string,
  hydrateEmbeddings = true,
): readonly MemCellRecord[] {
  if (namespaces.length === 0 || memcellIds.length === 0) return []
  const nsPh = sqlPlaceholders(namespaces.length)
  const rows = queryAllRows(
    db,
    `SELECT memcell_id, record_json FROM memcells
     WHERE tenant_id = ?
       AND namespace IN (${nsPh})
       AND memcell_id IN (SELECT value FROM json_each(?))
       AND retention_status = 'active'`,
    tenantId,
    ...namespaces,
    JSON.stringify(memcellIds),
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
  return hydrateEmbeddings ? hydrateMemCellEmbeddingsInTx(db, tenantId, out) : out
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
    `SELECT model_id, version, retention_status, content_hash FROM mental_models
     WHERE tenant_id = ? AND namespace = ? AND model_key = ?`,
    record.tenant_id,
    record.namespace,
    record.model_key,
  )
  const resolvedId = existing?.['retention_status'] === 'active'
    ? colString(existing['model_id'], record.model_id)
    : record.model_id
  const nextVersion = existing !== undefined ? Math.max(colNumber(existing['version'], 0) + 1, record.version) : Math.max(1, record.version)
  const clusterCount = Math.max(1, Math.floor(record.cluster_count ?? 1))
  const centroidBlob =
    record.centroid_vector !== undefined && record.centroid_vector.length > 0
      ? encodeVectorFloat32Blob(record.centroid_vector)
      : null
  const stored: MentalModelRecord = {
    ...record,
    model_id: resolvedId,
    version: nextVersion,
    cluster_count: clusterCount,
    embedding_vector: undefined,
  }

  db.prepare(
    `INSERT INTO mental_models (
       tenant_id, model_id, namespace, model_key, model_kind, title, content,
       version, dirty, content_hash, retention_status, embedding_space_id,
       centroid_vector_blob, cluster_count, updated_at, record_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, namespace, model_key)
     DO UPDATE SET
       model_id = excluded.model_id,
       model_kind = excluded.model_kind,
       title = excluded.title,
       content = excluded.content,
       version = excluded.version,
       dirty = excluded.dirty,
       content_hash = excluded.content_hash,
       retention_status = 'active',
       embedding_space_id = excluded.embedding_space_id,
       centroid_vector_blob = COALESCE(excluded.centroid_vector_blob, mental_models.centroid_vector_blob),
       cluster_count = excluded.cluster_count,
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
    centroidBlob,
    clusterCount,
    stored.updated_at,
    JSON.stringify(stored),
  )

  if (record.scene_projection?.kind === 'selection' && existing?.['content_hash'] !== stored.content_hash && existing !== undefined) {
    db.prepare('DELETE FROM mental_model_embeddings WHERE tenant_id = ? AND namespace = ? AND model_id = ?')
      .run(stored.tenant_id, stored.namespace, colString(existing['model_id']))
  }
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
  if (input.model_ids !== undefined) {
    if (input.model_ids.length === 0) return []
    clauses.push(`model_id IN (${sqlPlaceholders(input.model_ids.length)})`)
    args.push(...input.model_ids)
  }
  const sceneKey = input.scene_key
  if (sceneKey !== undefined) {
    clauses.push('substr(model_key, 1, 77) = ? AND dirty = 0')
    args.push(sceneKey)
  } else if (input.model_key_prefix !== undefined) {
    clauses.push('substr(model_key, 1, length(?)) = ?')
    args.push(input.model_key_prefix, input.model_key_prefix)
  }
  if (input.recorded_time_cutoff !== undefined) {
    clauses.push('updated_at <= ?')
    args.push(input.recorded_time_cutoff)
  }
  if (input.dirty_only === true) {
    clauses.push('dirty = 1')
  }

  const rows = queryAllRows(
    db,
    `SELECT record_json FROM mental_models
     WHERE ${clauses.join(' AND ')}
     ORDER BY updated_at DESC, model_key ASC
     ${sceneKey === undefined ? '' : 'LIMIT ?'}`,
    ...args,
    ...(sceneKey === undefined ? [] : [input.limit ?? -1]),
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
  const excludedKinds = input.exclude_model_kinds ?? []
  const excludedKindsClause = excludedKinds.length === 0
    ? ''
    : `AND model_kind NOT IN (${sqlPlaceholders(excludedKinds.length)})`
  const sceneClause = input.scene_documents_only === true
    ? `AND EXISTS (SELECT 1 FROM mental_models mm
       WHERE mm.tenant_id = mental_models_fts.tenant_id AND mm.model_id = mental_models_fts.model_id
         AND mm.namespace = mental_models_fts.namespace AND mm.model_key GLOB 'topic:scene:*'
         AND mm.retention_status = 'active' AND mm.dirty = 0 AND mm.updated_at <= ?)`
    : input.exclude_scene_documents === true
      ? `AND NOT EXISTS (SELECT 1 FROM mental_models mm
         WHERE mm.tenant_id = mental_models_fts.tenant_id AND mm.model_id = mental_models_fts.model_id
           AND mm.namespace = mental_models_fts.namespace AND mm.model_key GLOB 'topic:scene:*')`
      : ''
  const args: SQLInputValue[] = [
    spec.ftsTokenizer.cjkColumnWeight,
    spec.ftsTokenizer.codeColumnWeight,
    matchExpr,
    input.tenant_id,
    ...input.namespaces,
  ]
  if (input.model_kind !== undefined) args.push(input.model_kind)
  args.push(...excludedKinds)
  if (input.scene_documents_only === true) args.push(input.recorded_time_cutoff)
  args.push(rawLimit)

  const ftsRows = queryAllRows(
    db,
    `SELECT model_id, -bm25(mental_models_fts, 0.0, 0.0, 0.0, 0.0, ?, ?) AS score
     FROM mental_models_fts
     WHERE mental_models_fts MATCH ?
       AND tenant_id = ?
       AND namespace IN (${nsPh})
       ${kindClause}
       ${excludedKindsClause}
       ${sceneClause}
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
 * Rank a bounded, space-isolated Mental Model pool by exact cosine similarity.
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

  const kindClause = input.model_kind === undefined ? '' : 'AND mm.model_kind = ?'
  const keys = searchAngularCandidates(db, {
    tenantId: input.tenant_id,
    namespaces: input.namespaces,
    spaceId: input.embedding_space_id,
    kinds: ['mental_model'],
    excludeMentalModelKinds: input.exclude_model_kinds,
    sceneDocumentsOnly: input.scene_documents_only,
    excludeSceneDocuments: input.exclude_scene_documents,
    queryVector: input.query_vector,
    effort: spec.angularSearch,
  })
  const readVector = db.prepare(
    `SELECT e.vector_blob, e.dimensions, mm.record_json
     FROM mental_model_embeddings e
     JOIN mental_models mm
       ON mm.tenant_id = e.tenant_id AND mm.model_id = e.model_id AND mm.namespace = e.namespace
     WHERE e.tenant_id = ? AND e.embedding_space_id = ? AND e.namespace = ? AND e.model_id = ?
       AND mm.retention_status = 'active'
       ${kindClause}
       ${input.scene_documents_only === true ? "AND mm.model_key GLOB 'topic:scene:*' AND mm.dirty = 0" : ''}`,
  )
  const kindValues = input.model_kind === undefined ? [] : [input.model_kind]
  const cutoffMs = Date.parse(input.recorded_time_cutoff)
  const scored: { readonly model: MentalModelRecord; readonly score: number }[] = []
  for (const key of keys) {
    if (isTombstoned(input.tenant_id, key.objectId) || isTombstoned(input.tenant_id, key.namespace)) continue
    const r = readVector.get(input.tenant_id, input.embedding_space_id, key.namespace, key.objectId, ...kindValues)
    if (r === undefined) continue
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
  if (input.replacement_edge_id !== undefined && queryOneRow(
    db,
    'SELECT 1 FROM relation_edges WHERE tenant_id = ? AND namespace = ? AND edge_id = ?',
    input.tenant_id,
    input.namespace,
    input.replacement_edge_id,
  ) !== undefined) return 0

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

/**
 * List live MemCells ordered by newest recorded arrival.
 * @param db - open SQLite handle.
 * @param isTombstoned - tombstone lookup predicate.
 * @param tenantId - owning tenant.
 * @param namespaces - authorized scopes.
 * @param limit - maximum matching passages.
 * @param recordedTimeCutoff - include passages recorded through this instant.
 * @param offset - number of live ordered matches to skip.
 * @returns live matching MemCells without hydrated embeddings.
 */
export function listRecentMemCellsInTx(
  db: DatabaseSync,
  isTombstoned: IsTombstonedFn,
  tenantId: string,
  namespaces: readonly QualifiedNamespace[],
  limit: number,
  recordedTimeCutoff: string,
  offset = 0,
): readonly MemCellRecord[] {
  if (namespaces.length === 0 || limit <= 0) return []
  const rows = db.prepare(
    `SELECT record_json FROM memcells
     WHERE tenant_id = ? AND namespace IN (${sqlPlaceholders(namespaces.length)})
       AND retention_status = 'active' AND created_at <= ?
     ORDER BY created_at DESC, memcell_id ASC`,
  ).iterate(tenantId, ...namespaces, recordedTimeCutoff)
  const live: MemCellRecord[] = []
  let matched = 0
  for (const row of rows) {
    const cell = parseJsonGuarded(row['record_json'], 'memcells.record_json', isMemCellRecord)
    if (isTombstoned(tenantId, cell.namespace) || !isMemCellLineageLive(tenantId, cell, isTombstoned)) continue
    if (matched++ < offset) continue
    live.push(cell)
    if (live.length >= limit) break
  }
  return live
}

/**
 * Query active, non-tombstoned MemCells overlapping `[startUtc, endUtc]` within authorized
 * namespaces (v4 Phase B first-class temporal-range index).
 * @param db - Open SQLite handle.
 * @param input - Authorized tenant/namespaces, inclusive `[startUtc, endUtc]`, and optional limit.
 * @returns Matching live MemCells ordered by effective start timestamp ascending.
 */
export function searchMemCellsByTimeRangeInTx(
  db: DatabaseSync,
  input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly start_utc: string
    readonly end_utc: string
    readonly recorded_time_cutoff?: string | undefined
    readonly limit: number
  },
): readonly MemCellRecord[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const startMs = Date.parse(input.start_utc)
  const endMs = Date.parse(input.end_utc)
  const cutoff = input.recorded_time_cutoff === undefined ? null : Date.parse(input.recorded_time_cutoff)
  if (!(startMs <= endMs) || (cutoff !== null && !Number.isFinite(cutoff))) return []

  const nsPh = sqlPlaceholders(input.namespaces.length)
  const rows = queryAllRows(
    db,
    `SELECT mc.record_json
     FROM memcells mc
     WHERE mc.tenant_id = ?
       AND mc.namespace IN (${nsPh})
       AND mc.retention_status = 'active'
       AND (? IS NULL OR mc.created_at <= ?)
       AND COALESCE(mc.time_start, mc.created_at) <= ?
       AND COALESCE(mc.time_end, mc.time_start, mc.created_at) >= ?
       AND NOT EXISTS (
         SELECT 1 FROM v3_tombstones t
         WHERE t.tenant_id = mc.tenant_id AND t.target_type = 'memcell' AND t.target_id = mc.memcell_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM tombstones t
         WHERE t.tenant_id = mc.tenant_id AND t.target_id IN (mc.namespace, mc.memcell_id)
       )
       AND NOT EXISTS (
         SELECT 1 FROM json_each(mc.record_json, '$.observation_ids') ref
         CROSS JOIN tombstones t WHERE t.tenant_id = mc.tenant_id AND t.target_id = ref.value
       )
     ORDER BY COALESCE(mc.time_start, mc.created_at) ASC, mc.memcell_id ASC
     LIMIT ?`,
    input.tenant_id,
    ...input.namespaces,
    cutoff === null ? null : new Date(cutoff).toISOString(),
    cutoff === null ? null : new Date(cutoff).toISOString(),
    new Date(endMs).toISOString(),
    new Date(startMs).toISOString(),
    input.limit,
  )
  return hydrateMemCellEmbeddingsInTx(db, input.tenant_id,
    rows.map(row => parseJsonGuarded(row['record_json'], 'memcells.record_json', isMemCellRecord)))
}

/**
 * Fetch up to `±radius` immediately preceding and following active, non-tombstoned MemCells
 * within the exact same `(tenant_id, namespace, session_id)` (v4 Phase D).
 * @param db - Open SQLite handle.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - Anchor sequence range, session scope, radius, and optional limit.
 * @returns Adjacent live MemCells ordered by `seq_start ASC, seq_end ASC`.
 */
export function getAdjacentMemCellsInTx(
  db: DatabaseSync,
  isTombstoned: IsTombstonedFn,
  input: AdjacentMemCellsInput,
): readonly MemCellRecord[] {
  const radius = Math.max(1, Math.floor(input.radius))
  const limit = Math.max(1, Math.floor(input.limit ?? radius * 2))

  const rows = queryAllRows(
    db,
    `SELECT memcell_id, record_json
     FROM memcells
     WHERE tenant_id = ?
       AND namespace = ?
       AND session_id = ?
       AND retention_status = 'active'
     ORDER BY seq_start ASC, seq_end ASC, json_extract(record_json, '$.fragment_index') ASC, memcell_id ASC`,
    input.tenant_id,
    input.namespace,
    input.session_id,
  )
  const live: MemCellRecord[] = []
  for (const r of rows) {
    const mcId = colString(r['memcell_id'])
    if (isTombstoned(input.tenant_id, mcId)) continue
    const cell = parseJsonGuarded(r['record_json'], 'memcells.record_json', isMemCellRecord)
    if (!isMemCellLineageLive(input.tenant_id, cell, isTombstoned)) continue
    live.push(cell)
  }
  const fragment = input.anchor_fragment_index
  const before = live.filter(c =>
    c.seq_end < input.anchor_seq_start
    || (fragment !== undefined && c.seq_start === input.anchor_seq_start && c.seq_end === input.anchor_seq_end
      && c.fragment_index !== undefined && c.fragment_index < fragment),
  ).slice(-radius)
  const after = live.filter(c =>
    c.seq_start > input.anchor_seq_end
    || (fragment !== undefined && c.seq_start === input.anchor_seq_start && c.seq_end === input.anchor_seq_end
      && c.fragment_index !== undefined && c.fragment_index > fragment),
  ).slice(0, radius)
  return hydrateMemCellEmbeddingsInTx(db, input.tenant_id, [...before, ...after].slice(0, limit))
}

/**
 * Idempotently append `superseded_fact_id` onto active MemCells in `(tenant_id, namespace)`
 * (v4 Phase A Superseded-MemCell Pollution Shield).
 * @param db - Open SQLite handle inside an active write transaction.
 * @param input - Target namespace, MemCell IDs, and superseded fact ID.
 * @returns Count of MemCells modified.
 */
export function markMemCellsSupersededByFactInTx(
  db: DatabaseSync,
  input: MarkMemCellsSupersededInput,
): number {
  const factId = input.superseded_fact_id.trim()
  const uniqueIds = [...new Set(input.memcell_ids.filter(id => id.length > 0))]
  if (uniqueIds.length === 0 || factId.length === 0) return 0

  const idPh = sqlPlaceholders(uniqueIds.length)
  const rows = queryAllRows(
    db,
    `SELECT memcell_id, record_json
     FROM memcells
     WHERE tenant_id = ?
       AND namespace = ?
       AND memcell_id IN (${idPh})
       AND retention_status = 'active'`,
    input.tenant_id,
    input.namespace,
    ...uniqueIds,
  )
  let updated = 0
  const stmt = db.prepare(
    `UPDATE memcells
     SET superseded_fact_ids_json = ?, record_json = ?
     WHERE tenant_id = ? AND memcell_id = ?`,
  )
  for (const r of rows) {
    const cell = parseJsonGuarded(r['record_json'], 'memcells.record_json', isMemCellRecord)
    const prevIds = cell.superseded_fact_ids ?? []
    if (prevIds.includes(factId)) continue
    const nextIds = [...prevIds, factId]
    const nextCell: MemCellRecord = { ...cell, superseded_fact_ids: nextIds }
    stmt.run(JSON.stringify(nextIds), JSON.stringify(nextCell), input.tenant_id, cell.memcell_id)
    updated += 1
  }
  return updated
}
