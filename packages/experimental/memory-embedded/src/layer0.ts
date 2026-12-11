/**
 * Layer 0 lossless raw passage storage (FTS5 BM25 + space-isolated Float32 embeddings +
 * strictly scoped neighbor window) and structured environment/workflow trajectory persistence
 * for `@moonweaveai/orsus-experimental-memory-embedded`.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/layer0
 */

import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { ResolvedEmbeddedMemorySpec } from './config.ts'
import { EmbeddedMemoryError } from './errors.ts'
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
  isRawPassageRecord,
  isTrajectoryRecord,
  parseJsonGuarded,
  queryAllRows,
  queryOneRow,
} from './row-parsers.ts'
import type {
  CommitRawPassagesInput,
  CommitRawPassagesResult,
  FetchPassageWindowInput,
  PassageBm25SearchInput,
  PassageDenseSearchInput,
  PassageSearchHit,
  QualifiedNamespace,
  RawPassageRecord,
  TrajectoryRecord,
  TrajectorySearchInput,
  UpsertPassageEmbeddingsInput,
  ValidTimeFilter,
} from './types.ts'

/** Predicate checking whether an ID is tombstoned in either core or Layer 0 tombstone tables. */
export type IsTombstonedFn = (tenantId: string, targetId: string) => boolean

function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

function isPassageTimeVisible(
  passage: Pick<RawPassageRecord, 'event_time' | 'recorded_at'>,
  validFilter: ValidTimeFilter,
  recordedCutoffIso: string,
): boolean {
  const effectiveValidFrom = passage.event_time ?? passage.recorded_at
  return isFactBitemporallyVisible(
    {
      valid_from: effectiveValidFrom,
      valid_to: null,
      recorded_from: passage.recorded_at,
      recorded_to: null,
    },
    validFilter,
    recordedCutoffIso,
  )
}

function upsertPassageFtsInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  passage: RawPassageRecord,
): void {
  db.prepare('DELETE FROM passages_fts WHERE tenant_id = ? AND passage_id = ?').run(
    passage.tenant_id,
    passage.passage_id,
  )
  const cjk = buildCjkLexicalIndexText(passage.indexed_text, spec.ftsTokenizer)
  const code = buildCodeIdentifierIndexText(passage.indexed_text)
  if (cjk.length === 0 && code.length === 0) return
  db.prepare(
    `INSERT INTO passages_fts (
       passage_id, tenant_id, namespace, observation_id, session_id, sequence, cjk_text, code_text
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    passage.passage_id,
    passage.tenant_id,
    passage.namespace,
    passage.observation_id,
    passage.session_id,
    passage.sequence,
    cjk,
    code,
  )
}

function upsertTrajectoryFtsInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  record: TrajectoryRecord,
): void {
  db.prepare('DELETE FROM trajectories_fts WHERE tenant_id = ? AND trajectory_id = ?').run(
    record.tenant_id,
    record.trajectory_id,
  )
  const searchable = [
    record.environment_id,
    record.domain,
    record.goal,
    record.state_before,
    record.action_taken,
    record.state_after,
    record.pitfall_or_constraint ?? '',
    ...record.preconditions,
  ].join(' ')
  const cjk = buildCjkLexicalIndexText(searchable, spec.ftsTokenizer)
  const code = buildCodeIdentifierIndexText(searchable)
  if (cjk.length === 0 && code.length === 0) return
  db.prepare(
    `INSERT INTO trajectories_fts (trajectory_id, tenant_id, namespace, cjk_text, code_text)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(record.trajectory_id, record.tenant_id, record.namespace, cjk, code)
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

function insertPassageEmbeddingInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: {
    readonly tenantId: string
    readonly passageId: string
    readonly namespace: QualifiedNamespace
    readonly observationId: string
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
    `INSERT INTO passage_embeddings (
       tenant_id, passage_id, embedding_space_id, namespace, observation_id,
       model_fingerprint, dimensions, vector_blob, l2_norm, vector_sha256, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, passage_id, embedding_space_id)
     DO UPDATE SET
       model_fingerprint = excluded.model_fingerprint,
       dimensions = excluded.dimensions,
       vector_blob = excluded.vector_blob,
       l2_norm = excluded.l2_norm,
       vector_sha256 = excluded.vector_sha256,
       created_at = excluded.created_at`,
  ).run(
    input.tenantId,
    input.passageId,
    input.embeddingSpaceId,
    input.namespace,
    input.observationId,
    input.modelFingerprint,
    input.vector.length,
    blob,
    norm,
    digest,
    input.nowIso,
  )
}

/**
 * Commit Layer 0 lossless passages idempotently inside an active write transaction.
 * @param db - Open SQLite handle inside `BEGIN IMMEDIATE`.
 * @param spec - Resolved storage specification.
 * @param input - Observation passages batch.
 * @returns Committed passages with inserted and deduplicated counts.
 */
export function commitRawPassagesInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: CommitRawPassagesInput,
): CommitRawPassagesResult {
  const committed: RawPassageRecord[] = []
  let insertedCount = 0
  let dedupCount = 0

  for (const p of input.passages) {
    const existingByOrdinal = queryOneRow(
      db,
      `SELECT content_hash, record_json FROM raw_passages
       WHERE tenant_id = ? AND namespace = ? AND observation_id = ? AND passage_ordinal = ?`,
      input.tenant_id,
      input.namespace,
      input.observation_id,
      p.passage_ordinal,
    )
    if (existingByOrdinal !== undefined) {
      const existingHash = colString(existingByOrdinal['content_hash'])
      if (existingHash !== p.content_hash) {
        throw new EmbeddedMemoryError(
          'IDEMPOTENCY_CONTENT_CONFLICT',
          `Passage ordinal ${String(p.passage_ordinal)} for observation "${input.observation_id}" already committed with different content_hash`,
          { observation_id: input.observation_id, passage_ordinal: p.passage_ordinal },
        )
      }
      committed.push(parseJsonGuarded(existingByOrdinal['record_json'], 'raw_passages.record_json', isRawPassageRecord))
      dedupCount += 1
      continue
    }

    const existingByHash = queryOneRow(
      db,
      `SELECT record_json FROM raw_passages
       WHERE tenant_id = ? AND namespace = ? AND observation_id = ? AND content_hash = ?
       LIMIT 1`,
      input.tenant_id,
      input.namespace,
      input.observation_id,
      p.content_hash,
    )
    if (existingByHash !== undefined) {
      committed.push(parseJsonGuarded(existingByHash['record_json'], 'raw_passages.record_json', isRawPassageRecord))
      dedupCount += 1
      continue
    }

    const normalized: RawPassageRecord = {
      ...p,
      tenant_id: input.tenant_id,
      namespace: input.namespace,
      observation_id: input.observation_id,
    }
    db.prepare(
      `INSERT INTO raw_passages (
         tenant_id, passage_id, namespace, observation_id, session_id, sequence, passage_ordinal,
         start_code_point, end_code_point, char_start, char_end,
         speaker_id, speaker_role, source_kind, epistemic_role, event_time, recorded_at,
         resolved_time_anchors_json, text, indexed_text, content_hash, retention_status,
         embedding_space_id, embedding_model_fingerprint, created_at, record_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      normalized.tenant_id,
      normalized.passage_id,
      normalized.namespace,
      normalized.observation_id,
      normalized.session_id,
      normalized.sequence,
      normalized.passage_ordinal,
      normalized.start_code_point,
      normalized.end_code_point,
      normalized.char_start,
      normalized.char_end,
      normalized.speaker_id,
      normalized.speaker_role,
      normalized.source_kind,
      normalized.epistemic_role,
      normalized.event_time,
      normalized.recorded_at,
      JSON.stringify(normalized.resolved_time_anchors),
      normalized.text,
      normalized.indexed_text,
      normalized.content_hash,
      normalized.retention_status,
      normalized.embedding_space_id,
      normalized.embedding_model_fingerprint ?? null,
      normalized.created_at,
      JSON.stringify(normalized),
    )

    upsertPassageFtsInTx(db, spec, normalized)
    if (normalized.embedding_vector !== undefined && normalized.embedding_space_id.length > 0) {
      insertPassageEmbeddingInTx(db, spec, {
        tenantId: normalized.tenant_id,
        passageId: normalized.passage_id,
        namespace: normalized.namespace,
        observationId: normalized.observation_id,
        embeddingSpaceId: normalized.embedding_space_id,
        modelFingerprint: normalized.embedding_model_fingerprint ?? normalized.embedding_space_id,
        vector: normalized.embedding_vector,
        nowIso: normalized.created_at,
      })
    }
    committed.push(normalized)
    insertedCount += 1
  }

  return { committed, inserted_count: insertedCount, dedup_count: dedupCount }
}

/**
 * Attach or update dense embeddings on active, non-tombstoned Layer 0 passages bound strictly
 * to `(embedding_space_id, model_fingerprint)`.
 * @param db - Open SQLite handle inside `BEGIN IMMEDIATE`.
 * @param spec - Resolved storage specification.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - Passage embedding batch.
 * @returns Number of active passages updated.
 */
export function upsertPassageEmbeddingsInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  isTombstoned: IsTombstonedFn,
  input: UpsertPassageEmbeddingsInput,
): number {
  const nowIso = new Date().toISOString()
  let updated = 0
  for (const item of input.embeddings) {
    validateAndNormVector(item.vector, input.embedding_space_id, spec.vectorGuard)
    assertRegisteredSpaceDimension(db, input.tenant_id, input.embedding_space_id, item.vector.length)
    const row = queryOneRow(
      db,
      `SELECT observation_id, retention_status, record_json FROM raw_passages
       WHERE tenant_id = ? AND namespace = ? AND passage_id = ?`,
      input.tenant_id,
      input.namespace,
      item.passage_id,
    )
    if (row === undefined) continue
    if (colString(row['retention_status']) !== 'active') continue
    const observationId = colString(row['observation_id'])
    if (isTombstoned(input.tenant_id, item.passage_id) || isTombstoned(input.tenant_id, observationId)) continue

    insertPassageEmbeddingInTx(db, spec, {
      tenantId: input.tenant_id,
      passageId: item.passage_id,
      namespace: input.namespace,
      observationId,
      embeddingSpaceId: input.embedding_space_id,
      modelFingerprint: input.model_fingerprint,
      vector: item.vector,
      nowIso,
    })

    const existing = parseJsonGuarded(row['record_json'], 'raw_passages.record_json', isRawPassageRecord)
    const refreshed: RawPassageRecord = {
      ...existing,
      embedding_space_id: input.embedding_space_id,
      embedding_model_fingerprint: input.model_fingerprint,
      embedding_vector: item.vector,
    }
    db.prepare(
      `UPDATE raw_passages
       SET embedding_space_id = ?, embedding_model_fingerprint = ?, record_json = ?
       WHERE tenant_id = ? AND passage_id = ?`,
    ).run(
      input.embedding_space_id,
      input.model_fingerprint,
      JSON.stringify(refreshed),
      input.tenant_id,
      item.passage_id,
    )
    updated += 1
  }
  return updated
}

/**
 * Execute SQLite FTS5 BM25 lexical search over active, non-tombstoned Layer 0 passages.
 * @param db - Open SQLite handle.
 * @param spec - Resolved storage specification.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - BM25 passage search query.
 * @returns Ranked Layer 0 passage hits with `memory_version_id: 'L0:<passage_id>:v1'`.
 */
export function searchPassagesBm25InTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  isTombstoned: IsTombstonedFn,
  input: PassageBm25SearchInput,
): readonly PassageSearchHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const matchExpr = buildSafeFts5MatchQuery(input.query, spec.ftsTokenizer)
  if (matchExpr === null) return []

  const nsPh = sqlPlaceholders(input.namespaces.length)
  const rawLimit = Math.max(
    input.limit * spec.ftsTokenizer.bm25CandidateMultiplier,
    spec.ftsTokenizer.bm25CandidateFloor,
  )
  const params: SQLInputValue[] = [matchExpr, input.tenant_id, ...input.namespaces]
  const sessionClause = input.session_id === undefined ? '' : ' AND session_id = ?'
  if (input.session_id !== undefined) params.push(input.session_id)
  params.push(rawLimit)

  // passages_fts has 8 columns: 6 UNINDEXED + cjk_text + code_text.
  const ftsRows = queryAllRows(
    db,
    `SELECT passage_id,
            -bm25(passages_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, ${String(spec.ftsTokenizer.cjkColumnWeight)}, ${String(spec.ftsTokenizer.codeColumnWeight)}) AS bm25_score
     FROM passages_fts
     WHERE passages_fts MATCH ?
       AND tenant_id = ?
       AND namespace IN (${nsPh})${sessionClause}
     ORDER BY bm25_score DESC, passage_id ASC
     LIMIT ?`,
    ...params,
  )

  const scored: { readonly passage: RawPassageRecord; readonly score: number }[] = []
  const seen = new Set<string>()
  for (const r of ftsRows) {
    const passageId = colString(r['passage_id'])
    if (seen.has(passageId)) continue
    seen.add(passageId)
    const score = colNumber(r['bm25_score'], 0)
    if (score <= 0) continue
    if (isTombstoned(input.tenant_id, passageId)) continue
    const pRow = queryOneRow(
      db,
      `SELECT retention_status, record_json FROM raw_passages
       WHERE tenant_id = ? AND passage_id = ?`,
      input.tenant_id,
      passageId,
    )
    if (pRow === undefined || colString(pRow['retention_status']) !== 'active') continue
    const passage = parseJsonGuarded(pRow['record_json'], 'raw_passages.record_json', isRawPassageRecord)
    if (isTombstoned(input.tenant_id, passage.observation_id)) continue
    if (!isPassageTimeVisible(passage, input.valid_time, input.recorded_time_cutoff)) continue
    scored.push({ passage, score })
  }

  scored.sort((a, b) => b.score - a.score || a.passage.passage_id.localeCompare(b.passage.passage_id))
  return scored.slice(0, input.limit).map((item, idx) => ({
    memory_version_id: `L0:${item.passage.passage_id}:v1`,
    passage_id: item.passage.passage_id,
    observation_id: item.passage.observation_id,
    session_id: item.passage.session_id,
    sequence: item.passage.sequence,
    passage_ordinal: item.passage.passage_ordinal,
    namespace: item.passage.namespace,
    raw_score: item.score,
    rank: idx + 1,
    passage: item.passage,
  }))
}

/**
 * Execute space-isolated exact cosine vector search over active, non-tombstoned Layer 0 passages.
 * @param db - Open SQLite handle.
 * @param spec - Resolved storage specification.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - Dense passage search query.
 * @returns Ranked Layer 0 passage hits strictly within `input.embedding_space_id`.
 */
export function searchPassagesDenseInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  isTombstoned: IsTombstonedFn,
  input: PassageDenseSearchInput,
): readonly PassageSearchHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const queryNorm = validateAndNormVector(input.query_vector, input.embedding_space_id, spec.vectorGuard)
  assertRegisteredSpaceDimension(db, input.tenant_id, input.embedding_space_id, input.query_vector.length)

  const nsPh = sqlPlaceholders(input.namespaces.length)
  const embRows = queryAllRows(
    db,
    `SELECT pe.passage_id, pe.vector_blob, rp.retention_status, rp.session_id, rp.record_json
     FROM passage_embeddings pe
     INNER JOIN raw_passages rp
       ON rp.tenant_id = pe.tenant_id AND rp.passage_id = pe.passage_id
     WHERE pe.tenant_id = ?
       AND pe.embedding_space_id = ?
       AND pe.namespace IN (${nsPh})
       AND rp.retention_status = 'active'`,
    input.tenant_id,
    input.embedding_space_id,
    ...input.namespaces,
  )

  const scored: { readonly passage: RawPassageRecord; readonly score: number }[] = []
  for (const r of embRows) {
    if (input.session_id !== undefined && colString(r['session_id']) !== input.session_id) continue
    const passageId = colString(r['passage_id'])
    if (isTombstoned(input.tenant_id, passageId)) continue
    const blob = colUint8Array(r['vector_blob'])
    if (blob === null) continue
    const sim = cosineSimilarityBlob(blob, input.query_vector, queryNorm, spec.vectorGuard)
    if (sim === null || sim <= -1) continue
    const passage = parseJsonGuarded(r['record_json'], 'raw_passages.record_json', isRawPassageRecord)
    if (isTombstoned(input.tenant_id, passage.observation_id)) continue
    if (!isPassageTimeVisible(passage, input.valid_time, input.recorded_time_cutoff)) continue
    scored.push({ passage, score: sim })
  }

  scored.sort((a, b) => b.score - a.score || a.passage.passage_id.localeCompare(b.passage.passage_id))
  return scored.slice(0, input.limit).map((item, idx) => ({
    memory_version_id: `L0:${item.passage.passage_id}:v1`,
    passage_id: item.passage.passage_id,
    observation_id: item.passage.observation_id,
    session_id: item.passage.session_id,
    sequence: item.passage.sequence,
    passage_ordinal: item.passage.passage_ordinal,
    namespace: item.passage.namespace,
    raw_score: item.score,
    rank: idx + 1,
    passage: item.passage,
  }))
}

/**
 * Fetch active, non-tombstoned Layer 0 passages by explicit IDs within authorized namespaces.
 * @param db - Open SQLite handle.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param tenantId - Tenant identifier.
 * @param namespaces - Authorized namespaces.
 * @param passageIds - Requested passage IDs.
 * @param recordedTimeCutoff - Optional recorded-time cutoff ISO string.
 * @returns Matching live passages in requested order.
 */
export function getPassagesByIdsInTx(
  db: DatabaseSync,
  isTombstoned: IsTombstonedFn,
  tenantId: string,
  namespaces: readonly QualifiedNamespace[],
  passageIds: readonly string[],
  recordedTimeCutoff?: string,
): readonly RawPassageRecord[] {
  if (namespaces.length === 0 || passageIds.length === 0) return []
  const nsPh = sqlPlaceholders(namespaces.length)
  const idPh = sqlPlaceholders(passageIds.length)
  const rows = queryAllRows(
    db,
    `SELECT passage_id, record_json FROM raw_passages
     WHERE tenant_id = ?
       AND namespace IN (${nsPh})
       AND passage_id IN (${idPh})
       AND retention_status = 'active'`,
    tenantId,
    ...namespaces,
    ...passageIds,
  )
  const cutoffMs = recordedTimeCutoff === undefined ? Number.POSITIVE_INFINITY : Date.parse(recordedTimeCutoff)
  const byId = new Map<string, RawPassageRecord>()
  for (const r of rows) {
    const pid = colString(r['passage_id'])
    if (isTombstoned(tenantId, pid)) continue
    const passage = parseJsonGuarded(r['record_json'], 'raw_passages.record_json', isRawPassageRecord)
    if (isTombstoned(tenantId, passage.observation_id)) continue
    if (Date.parse(passage.recorded_at) > cutoffMs) continue
    byId.set(pid, passage)
  }
  const out: RawPassageRecord[] = []
  for (const pid of passageIds) {
    const found = byId.get(pid)
    if (found !== undefined) out.push(found)
  }
  return out
}

/**
 * Fetch `±window_radius` neighbor passages strictly within `(tenant_id, namespace, session_id)`
 * ordered by `(sequence ASC, passage_ordinal ASC)` and capped at `max_passages`.
 * @param db - Open SQLite handle.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - Window query parameters.
 * @returns Ordered neighboring live passages.
 */
export function fetchPassageNeighborWindowInTx(
  db: DatabaseSync,
  isTombstoned: IsTombstonedFn,
  input: FetchPassageWindowInput,
): readonly RawPassageRecord[] {
  if (input.max_passages <= 0) return []
  const radius = Math.max(0, Math.trunc(input.window_radius))
  const lowSeq = Math.max(0, Math.trunc(input.center_sequence) - radius)
  const highSeq = Math.trunc(input.center_sequence) + radius
  const cutoffMs = Date.parse(input.recorded_time_cutoff)

  const rows = queryAllRows(
    db,
    `SELECT passage_id, record_json FROM raw_passages
     WHERE tenant_id = ?
       AND namespace = ?
       AND session_id = ?
       AND sequence BETWEEN ? AND ?
       AND retention_status = 'active'
     ORDER BY sequence ASC, passage_ordinal ASC`,
    input.tenant_id,
    input.namespace,
    input.session_id,
    lowSeq,
    highSeq,
  )

  const out: RawPassageRecord[] = []
  for (const r of rows) {
    if (out.length >= input.max_passages) break
    const pid = colString(r['passage_id'])
    if (isTombstoned(input.tenant_id, pid)) continue
    const passage = parseJsonGuarded(r['record_json'], 'raw_passages.record_json', isRawPassageRecord)
    if (isTombstoned(input.tenant_id, passage.observation_id)) continue
    if (Date.parse(passage.recorded_at) > cutoffMs) continue
    out.push(passage)
  }
  return out
}

/**
 * Persist a structured environment/workflow trajectory idempotently by `(tenant_id, namespace, content_hash)`.
 * @param db - Open SQLite handle inside `BEGIN IMMEDIATE`.
 * @param spec - Resolved storage specification.
 * @param record - Trajectory record to save.
 * @returns Trajectory ID and deduplication indicator.
 */
export function saveTrajectoryInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  record: TrajectoryRecord,
): { readonly trajectory_id: string; readonly dedup_hit: boolean } {
  const existing = queryOneRow(
    db,
    `SELECT trajectory_id FROM trajectories
     WHERE tenant_id = ? AND namespace = ? AND content_hash = ?
     LIMIT 1`,
    record.tenant_id,
    record.namespace,
    record.content_hash,
  )
  if (existing !== undefined) {
    return { trajectory_id: colString(existing['trajectory_id']), dedup_hit: true }
  }

  db.prepare(
    `INSERT INTO trajectories (
       tenant_id, trajectory_id, namespace, observation_id, episode_id, session_id, sequence,
       environment_id, domain, goal, outcome, content_hash, retention_status, event_time, recorded_at, record_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.tenant_id,
    record.trajectory_id,
    record.namespace,
    record.observation_id,
    record.episode_id,
    record.session_id,
    record.sequence,
    record.environment_id,
    record.domain,
    record.goal,
    record.outcome,
    record.content_hash,
    record.retention_status,
    record.event_time,
    record.recorded_at,
    JSON.stringify(record),
  )
  upsertTrajectoryFtsInTx(db, spec, record)
  return { trajectory_id: record.trajectory_id, dedup_hit: false }
}

/**
 * Search active, non-tombstoned structured trajectories filtered by authorized namespaces,
 * recorded cutoff, environment/domain/outcome, and ranked by FTS5 BM25 + precondition overlap.
 * @param db - Open SQLite handle.
 * @param spec - Resolved storage specification.
 * @param isTombstoned - Tombstone lookup predicate.
 * @param input - Trajectory search query.
 * @returns Ranked matching trajectories.
 */
export function searchTrajectoriesInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  isTombstoned: IsTombstonedFn,
  input: TrajectorySearchInput,
): readonly TrajectoryRecord[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const nsPh = sqlPlaceholders(input.namespaces.length)
  const clauses: string[] = ['tenant_id = ?', `namespace IN (${nsPh})`, "retention_status = 'active'"]
  const params: SQLInputValue[] = [input.tenant_id, ...input.namespaces]
  if (input.environment_id !== undefined) {
    clauses.push('environment_id = ?')
    params.push(input.environment_id)
  }
  if (input.domain !== undefined) {
    clauses.push('domain = ?')
    params.push(input.domain)
  }
  if (input.outcome !== undefined) {
    clauses.push('outcome = ?')
    params.push(input.outcome)
  }

  const rows = queryAllRows(
    db,
    `SELECT trajectory_id, record_json FROM trajectories WHERE ${clauses.join(' AND ')}`,
    ...params,
  )
  if (rows.length === 0) return []

  const bm25Scores = new Map<string, number>()
  const matchExpr = buildSafeFts5MatchQuery(input.query, spec.ftsTokenizer)
  if (matchExpr !== null) {
    const ftsRows = queryAllRows(
      db,
      `SELECT trajectory_id,
              -bm25(trajectories_fts, 0.0, 0.0, 0.0, ${String(spec.ftsTokenizer.cjkColumnWeight)}, ${String(spec.ftsTokenizer.codeColumnWeight)}) AS bm25_score
       FROM trajectories_fts
       WHERE trajectories_fts MATCH ?
         AND tenant_id = ?
         AND namespace IN (${nsPh})`,
      matchExpr,
      input.tenant_id,
      ...input.namespaces,
    )
    for (const fr of ftsRows) {
      bm25Scores.set(colString(fr['trajectory_id']), colNumber(fr['bm25_score'], 0))
    }
  }

  const wantedPreconditions = new Set(
    (input.preconditions ?? []).map(p => p.trim().toLowerCase()).filter(p => p.length > 0),
  )
  const cutoffMs = Date.parse(input.recorded_time_cutoff)

  const scored: { readonly record: TrajectoryRecord; readonly score: number }[] = []
  for (const r of rows) {
    const tid = colString(r['trajectory_id'])
    if (isTombstoned(input.tenant_id, tid)) continue
    const rec = parseJsonGuarded(r['record_json'], 'trajectories.record_json', isTrajectoryRecord)
    if (isTombstoned(input.tenant_id, rec.observation_id)) continue
    if (Date.parse(rec.recorded_at) > cutoffMs) continue

    const bm25 = bm25Scores.get(tid) ?? 0
    let preOverlap = 0
    if (wantedPreconditions.size > 0 && rec.preconditions.length > 0) {
      let matched = 0
      for (const pre of rec.preconditions) {
        if (wantedPreconditions.has(pre.trim().toLowerCase())) matched += 1
      }
      preOverlap = matched / wantedPreconditions.size
    }
    if (matchExpr !== null && bm25 <= 0 && preOverlap <= 0) continue
    scored.push({ record: rec, score: bm25 + preOverlap })
  }

  scored.sort(
    (a, b) =>
      b.score - a.score
      || Date.parse(b.record.recorded_at) - Date.parse(a.record.recorded_at)
      || a.record.trajectory_id.localeCompare(b.record.trajectory_id),
  )
  return scored.slice(0, input.limit).map(s => s.record)
}
