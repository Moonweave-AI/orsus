/**
 * Layer 0 lossless raw passage storage (FTS5 BM25 + space-isolated Float32 embeddings +
 * strictly scoped neighbor window) and structured environment/workflow trajectory persistence
 * for `@moonweaveai/orsus-experimental-memory-embedded`.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/layer0
 */

import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { searchAngularCandidates } from './angular-index.ts'
import type { ResolvedEmbeddedMemorySpec } from './config.ts'
import { EmbeddedMemoryError } from './errors.ts'
import { trajectoryPrecondition } from './trajectory-index.ts'
import {
  buildCjkLexicalIndexText,
  buildCodeIdentifierIndexText,
  buildSafeFts5MatchQuery,
  cosineSimilarityBlob,
  encodeVectorFloat32Blob,
  passageScopeToken,
  passageTimeSql,
  sha256Hex,
  validateAndNormVector,
} from './lexical.ts'
import {
  colNullableString,
  colNumber,
  colString,
  colUint8Array,
  isRawPassageRecord,
  isTrajectoryRecord,
  parseJsonGuarded,
  parseSpeakerRole,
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
  SourcePassageLookupInput,
  SourceEmbeddingPageInput,
  SourceEmbeddingPageRow,
  TrajectoryRecord,
  TrajectorySearchInput,
  UpsertPassageEmbeddingsInput,
} from './types.ts'

/** Predicate checking whether an ID is tombstoned in either core or Layer 0 tombstone tables. */
export type IsTombstonedFn = (tenantId: string, targetId: string) => boolean

function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

/**
 * Refresh the searchable text under a live passage's immutable ID.
 * @param db - Storage in its projection transaction.
 * @param spec - Resolved tokenizer settings.
 * @param passage - Literal passage and its stored author.
 * @param sourceAtom - Index the canonical author's declared speaker and role.
 */
export function upsertPassageFtsInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  passage: RawPassageRecord,
  sourceAtom: boolean,
): void {
  db.prepare('DELETE FROM passages_fts WHERE tenant_id = ? AND passage_id = ?').run(
    passage.tenant_id,
    passage.passage_id,
  )
  insertPassageFtsInTx(db, spec, passage, sourceAtom)
}

function insertPassageFtsInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  passage: RawPassageRecord,
  sourceAtom: boolean,
): void {
  const indexed = sourceAtom ? `${passage.speaker_id} ${passage.speaker_role}\n${passage.text}` : passage.indexed_text
  const cjk = buildCjkLexicalIndexText(indexed, spec.ftsTokenizer)
  const code = buildCodeIdentifierIndexText(passage.indexed_text)
  if (cjk.length === 0 && code.length === 0) return
  db.prepare(
    `INSERT INTO passages_fts (
       passage_id, tenant_id, namespace, observation_id, session_id, sequence, cjk_text, code_text, source_scope
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    passage.passage_id,
    passage.tenant_id,
    passage.namespace,
    passage.observation_id,
    passage.session_id,
    passage.sequence,
    cjk,
    code,
    sourceAtom ? passageScopeToken(passage.tenant_id, passage.namespace) : null,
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
 * @param sourceAtom - Select the intake-owned ordinal space.
 * @returns Committed passages with inserted and deduplicated counts.
 */
export function commitRawPassagesInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: CommitRawPassagesInput,
  sourceAtom = false,
): CommitRawPassagesResult {
  const committed: RawPassageRecord[] = []
  let insertedCount = 0
  let dedupCount = 0

  for (const p of input.passages) {
    const existingByOrdinal = queryOneRow(
      db,
      `SELECT content_hash, record_json FROM raw_passages
       WHERE tenant_id = ? AND namespace = ? AND observation_id = ?
         AND ((source_atom = ? AND passage_ordinal = ?) OR (source_atom = 1 AND passage_id = ? AND ? = 0))
       ORDER BY passage_id = ? DESC LIMIT 1`,
      input.tenant_id,
      input.namespace,
      input.observation_id,
      Number(sourceAtom),
      p.passage_ordinal,
      p.passage_id, Number(sourceAtom), p.passage_id,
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
         AND (source_atom = ? OR (source_atom = 1 AND ? = 0 AND start_code_point = ? AND end_code_point = ?))
       LIMIT 1`,
      input.tenant_id,
      input.namespace,
      input.observation_id,
      p.content_hash,
      Number(sourceAtom), Number(sourceAtom), p.start_code_point, p.end_code_point,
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
         embedding_space_id, embedding_model_fingerprint, created_at, record_json, source_atom
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      Number(sourceAtom),
    )

    insertPassageFtsInTx(db, spec, normalized, sourceAtom)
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
 * Read one bounded source-atom page and its encoding fingerprint in the requested space.
 * @param db - Open SQLite storage handle.
 * @param input - Authorized namespace, optional observation and cursor, and page limit.
 * @returns Canonical source spans in cursor order.
 */
export function readSourceEmbeddingPage(
  db: DatabaseSync,
  input: SourceEmbeddingPageInput,
): readonly SourceEmbeddingPageRow[] {
  const byObservation = input.observation_id !== undefined
  const args: SQLInputValue[] = [input.embedding_space_id, input.tenant_id, input.namespace]
  if (input.observation_id !== undefined) args.push(input.observation_id)
  const cursor = input.after
  if (cursor !== undefined) args.push(...(byObservation ? [cursor.start_code_point, cursor.passage_id] : [cursor.passage_id]))
  args.push(input.limit)
  return queryAllRows(db, `
    SELECT p.passage_id, p.observation_id, p.start_code_point, p.text, p.content_hash, e.model_fingerprint,
           p.speaker_id, p.speaker_role, p.event_time,
           json_extract(o.metadata_json, '$.speaker_identity_kind') AS speaker_identity_kind
    FROM raw_passages p
    JOIN observations o ON o.tenant_id = p.tenant_id AND o.namespace = p.namespace
      AND o.observation_id = p.observation_id AND o.parent_observation_id IS NULL AND o.retention_status = 'active'
    LEFT JOIN passage_embeddings e ON e.tenant_id = p.tenant_id AND e.namespace = p.namespace
      AND e.passage_id = p.passage_id AND e.embedding_space_id = ?
    WHERE p.tenant_id = ? AND p.namespace = ? AND p.source_atom = 1 AND p.retention_status = 'active'
      ${byObservation ? 'AND p.observation_id = ?' : ''}
      ${cursor === undefined ? '' : byObservation ? 'AND (p.start_code_point, p.passage_id) > (?, ?)' : 'AND p.passage_id > ?'}
      AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.tenant_id = o.tenant_id
        AND t.target_id IN (o.namespace, o.observation_id, o.original_source_id))
      AND NOT EXISTS (SELECT 1 FROM layer0_tombstones t WHERE t.tenant_id = p.tenant_id
        AND ((t.target_type = 'passage' AND t.target_id = p.passage_id)
          OR (t.target_type = 'observation' AND t.target_id IN (o.observation_id, o.original_source_id))))
    ORDER BY ${byObservation ? 'p.start_code_point, p.passage_id' : 'p.passage_id'} LIMIT ?
  `, ...args).map((row) => {
    const kind = row['speaker_identity_kind']
    return {
      passage_id: colString(row['passage_id']), observation_id: colString(row['observation_id']),
      start_code_point: colNumber(row['start_code_point']), text: colString(row['text']),
      content_hash: colString(row['content_hash']), model_fingerprint: colNullableString(row['model_fingerprint']),
      speaker_id: colString(row['speaker_id']), speaker_role: parseSpeakerRole(row['speaker_role']),
      speaker_identity_kind: kind === 'declared' || kind === 'role' || kind === 'unavailable' ? kind : undefined,
      event_time: colNullableString(row['event_time']),
    }
  })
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
      `SELECT p.observation_id, p.retention_status, p.record_json, p.source_atom, p.content_hash,
              o.original_source_id, o.retention_status AS source_status
       FROM raw_passages p LEFT JOIN observations o ON o.tenant_id = p.tenant_id
         AND o.namespace = p.namespace AND o.observation_id = p.observation_id
       WHERE p.tenant_id = ? AND p.namespace = ? AND p.passage_id = ?`,
      input.tenant_id,
      input.namespace,
      item.passage_id,
    )
    if (row === undefined) continue
    if (colString(row['retention_status']) !== 'active') continue
    const observationId = colString(row['observation_id'])
    if (isTombstoned(input.tenant_id, item.passage_id) || isTombstoned(input.tenant_id, observationId)) continue
    if (input.expected_scope_epoch !== undefined) {
      const original = colNullableString(row['original_source_id'])
      if (row['source_status'] !== 'active' || original !== null && isTombstoned(input.tenant_id, original)) continue
      if (colNumber(row['source_atom']) !== 1 || item.expected_content_hash !== row['content_hash']) {
        throw new EmbeddedMemoryError('SOURCE_REVOKED', 'The source span changed before dense indexing')
      }
    }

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
      embedding_vector: input.expected_scope_epoch === undefined ? item.vector : undefined,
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

function passageView(
  input: Pick<FetchPassageWindowInput, 'source_atoms_only' | 'recorded_time_cutoff' | 'valid_time'>,
  window?: { readonly low: number; readonly high: number },
): { readonly clause: string; readonly values: readonly SQLInputValue[] } {
  if (input.source_atoms_only === true) return { clause: 'AND rp.source_atom = 1', values: [] }
  const time = passageTimeSql('published.recorded_at', 'COALESCE(published.event_time, published.recorded_at)',
    'COALESCE(published.event_time, published.recorded_at)', input.valid_time ?? { relation: 'any' }, input.recorded_time_cutoff)
  return {
    clause: `AND (rp.source_atom = 0 OR NOT EXISTS (
      SELECT 1 FROM raw_passages published
      WHERE published.tenant_id = rp.tenant_id AND published.namespace = rp.namespace
        AND published.observation_id = rp.observation_id AND published.session_id = rp.session_id
        AND published.source_atom = 0 AND published.retention_status = 'active'
        ${time.clause}
        ${window === undefined ? '' : 'AND published.sequence BETWEEN ? AND ?'}
        AND NOT EXISTS (SELECT 1 FROM layer0_tombstones t WHERE t.tenant_id = published.tenant_id
          AND t.target_id = published.passage_id)
        AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.tenant_id = published.tenant_id
          AND t.target_id = published.passage_id)
    ))`,
    values: window === undefined ? time.values : [...time.values, window.low, window.high],
  }
}

const LIVE_PASSAGE_OBSERVATION_SQL = `AND EXISTS (
  SELECT 1 FROM observations o WHERE o.tenant_id = rp.tenant_id AND o.namespace = rp.namespace
    AND o.observation_id = rp.observation_id AND o.retention_status IN ('active', 'archived')
    AND (rp.source_atom = 0 OR (o.retention_status = 'active' AND o.parent_observation_id IS NULL))
    AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.tenant_id = o.tenant_id AND t.target_id = o.original_source_id)
)`

const LIVE_PASSAGE_SQL = `AND NOT EXISTS (SELECT 1 FROM layer0_tombstones t WHERE t.tenant_id = rp.tenant_id
    AND t.target_id = rp.passage_id)
  AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.tenant_id = rp.tenant_id
    AND t.target_id IN (rp.namespace, rp.observation_id, rp.passage_id))`

/**
 * Execute SQLite FTS5 BM25 lexical search over active, non-tombstoned Layer 0 passages.
 * @param db - Open SQLite handle.
 * @param spec - Resolved storage specification.
 * @param input - BM25 passage search query.
 * @returns Ranked Layer 0 passage hits with `memory_version_id: 'L0:<passage_id>:v1'`.
 */
export function searchPassagesBm25InTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: PassageBm25SearchInput,
): readonly PassageSearchHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const textMatch = buildSafeFts5MatchQuery(input.query, spec.ftsTokenizer)
  if (textMatch === null) return []
  const matchExpr = input.source_atoms_only === true
    ? `(${textMatch}) AND (${input.namespaces
      .map(namespace => `source_scope:${passageScopeToken(input.tenant_id, namespace)}`).join(' OR ')})`
    : textMatch

  const nsPh = sqlPlaceholders(input.namespaces.length)
  const time = passageTimeSql(
    'rp.recorded_at',
    'COALESCE(rp.event_time, rp.recorded_at)',
    'COALESCE(rp.event_time, rp.recorded_at)',
    input.valid_time,
    input.recorded_time_cutoff,
  )
  const view = passageView(input)
  const sessionClause = input.session_id === undefined ? '' : 'AND rp.session_id = ?'
  const rows = queryAllRows(
    db,
    `SELECT rp.record_json, -bm25(passages_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, ?, ?, 0.0) AS score
     FROM passages_fts
     JOIN raw_passages rp
       ON rp.tenant_id = passages_fts.tenant_id AND rp.passage_id = passages_fts.passage_id AND rp.namespace = passages_fts.namespace
     WHERE passages_fts MATCH ?
       AND rp.tenant_id = ?
       AND rp.namespace IN (${nsPh})
       AND rp.retention_status = 'active'
       ${view.clause}
       ${LIVE_PASSAGE_OBSERVATION_SQL}
       ${sessionClause}
       ${time.clause}
       ${LIVE_PASSAGE_SQL}
     ORDER BY score DESC, rp.passage_id ASC
     LIMIT ?`,
    spec.ftsTokenizer.cjkColumnWeight,
    spec.ftsTokenizer.codeColumnWeight,
    matchExpr,
    input.tenant_id,
    ...input.namespaces,
    ...view.values,
    ...(input.session_id === undefined ? [] : [input.session_id]),
    ...time.values,
    input.limit,
  )
  return rows.map((row, index) => {
    const record = parseJsonGuarded(row['record_json'], 'raw_passages.record_json', isRawPassageRecord)
    return {
      memory_version_id: `L0:${record.passage_id}:v1`,
      passage_id: record.passage_id,
      observation_id: record.observation_id,
      session_id: record.session_id,
      sequence: record.sequence,
      passage_ordinal: record.passage_ordinal,
      namespace: record.namespace,
      raw_score: colNumber(row['score'], 0),
      rank: index + 1,
      passage: record,
    }
  })
}

/**
 * Rank a bounded, space-isolated Layer 0 passage pool by exact cosine similarity.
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

  const time = passageTimeSql(
    'rp.recorded_at',
    'COALESCE(rp.event_time, rp.recorded_at)',
    'COALESCE(rp.event_time, rp.recorded_at)',
    input.valid_time,
    input.recorded_time_cutoff,
  )
  const view = passageView(input)
  const sessionClause = input.session_id === undefined ? '' : 'AND rp.session_id = ?'
  const readVector = db.prepare(
    `SELECT pe.vector_blob, rp.record_json
     FROM passage_embeddings pe
     INNER JOIN raw_passages rp
       ON rp.tenant_id = pe.tenant_id AND rp.passage_id = pe.passage_id AND rp.namespace = pe.namespace
     WHERE pe.tenant_id = ? AND pe.embedding_space_id = ? AND pe.namespace = ? AND pe.passage_id = ?
       AND rp.retention_status = 'active'
       ${view.clause}
       ${LIVE_PASSAGE_OBSERVATION_SQL}
       ${LIVE_PASSAGE_SQL}
       ${sessionClause}
       ${time.clause}`,
  )
  const bounds = [...view.values, ...(input.session_id === undefined ? [] : [input.session_id]), ...time.values]
  const getVector = (key: { readonly namespace: string; readonly objectId: string }) =>
    readVector.get(input.tenant_id, input.embedding_space_id, key.namespace, key.objectId, ...bounds)
  const keys = searchAngularCandidates(db, {
    tenantId: input.tenant_id,
    namespaces: input.namespaces,
    spaceId: input.embedding_space_id,
    kinds: ['passage'],
    sourcePassageView: input.source_atoms_only === true ? input : undefined,
    candidateAllowed: input.source_atoms_only === true ? undefined : key => getVector(key) !== undefined,
    queryVector: input.query_vector,
    effort: spec.angularSearch,
  })
  const scored: { readonly passage: RawPassageRecord; readonly score: number }[] = []
  for (const key of keys) {
    if (isTombstoned(input.tenant_id, key.objectId)) continue
    const r = getVector(key)
    if (r === undefined) continue
    const passage = parseJsonGuarded(r['record_json'], 'raw_passages.record_json', isRawPassageRecord)
    if (isTombstoned(input.tenant_id, passage.namespace) || isTombstoned(input.tenant_id, passage.observation_id)) continue
    const blob = colUint8Array(r['vector_blob'])
    if (blob === null) continue
    const sim = cosineSimilarityBlob(blob, input.query_vector, queryNorm, spec.vectorGuard)
    if (sim === null || sim <= -1) continue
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
 * Seek existing source atoms by authorized scoped observation coordinates.
 * @param db - Open SQLite storage.
 * @param input - Source locators and their recorded or event cutoff.
 * @returns Unique matching source spans in locator and code-point order under the requested bound.
 */
export function getSourcePassagesInTx(db: DatabaseSync, input: SourcePassageLookupInput): readonly RawPassageRecord[] {
  if (input.limit <= 0 || input.namespaces.length === 0) return []
  const time = input.source_time.kind === 'verified_fact_proof'
    ? { clause: 'AND rp.recorded_at <= ?', values: [input.recorded_time_cutoff] }
    : passageTimeSql('rp.recorded_at', 'COALESCE(rp.event_time, rp.recorded_at)',
      'COALESCE(rp.event_time, rp.recorded_at)', input.source_time.valid_time, input.recorded_time_cutoff)
  const allowed = new Set(input.namespaces)
  const locators = input.sources.filter(source => allowed.has(source.namespace)
    && (input.source_time.kind === 'event' || (source.start !== undefined && source.end !== undefined
      && Number.isSafeInteger(source.start) && Number.isSafeInteger(source.end)
      && source.start >= 0 && source.end > source.start)))
  if (locators.length === 0) return []
  const rows = queryAllRows(db, `SELECT picked.record_json, MIN(CAST(locator.key AS INTEGER)) AS first_locator
    FROM json_each(?) locator
    CROSS JOIN json_each((
      SELECT json_group_array(passage_id) FROM (
        SELECT rp.passage_id FROM raw_passages rp
        JOIN observations o ON o.tenant_id = rp.tenant_id
          AND o.namespace = rp.namespace AND o.observation_id = rp.observation_id
        WHERE rp.tenant_id = ?
          AND rp.namespace = json_extract(locator.value, '$.namespace')
          AND rp.observation_id = json_extract(locator.value, '$.observation_id')
          AND rp.source_atom = 1 AND rp.retention_status = 'active'
          AND o.retention_status = 'active' AND o.parent_observation_id IS NULL
          AND rp.start_code_point >= COALESCE((
            SELECT MAX(prev.start_code_point) FROM raw_passages prev
            WHERE prev.tenant_id = rp.tenant_id AND prev.namespace = rp.namespace
              AND prev.observation_id = rp.observation_id AND prev.source_atom = 1 AND prev.retention_status = 'active'
              AND prev.start_code_point <= json_extract(locator.value, '$.start')
          ), 0)
          AND (json_extract(locator.value, '$.start') IS NULL OR rp.end_code_point > json_extract(locator.value, '$.start'))
          AND (json_extract(locator.value, '$.end') IS NULL OR rp.start_code_point < json_extract(locator.value, '$.end'))
          ${time.clause}
          AND NOT EXISTS (SELECT 1 FROM layer0_tombstones t
            WHERE t.tenant_id = rp.tenant_id AND t.target_type = 'passage' AND t.target_id = rp.passage_id)
          AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.tenant_id = rp.tenant_id
            AND t.target_id IN (rp.namespace, rp.observation_id, o.original_source_id))
        ORDER BY rp.start_code_point, rp.passage_id LIMIT ?
      )
    )) ids
    JOIN raw_passages picked ON picked.tenant_id = ? AND picked.passage_id = ids.value
    GROUP BY picked.passage_id, picked.start_code_point, picked.record_json
    ORDER BY first_locator, picked.start_code_point, picked.passage_id LIMIT ?`,
  JSON.stringify(locators), input.tenant_id, ...time.values, input.limit, input.tenant_id, input.limit)
  return rows.map(row => parseJsonGuarded(row['record_json'], 'raw_passages.record_json', isRawPassageRecord))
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
 * @param input - Window query parameters.
 * @returns Ordered neighboring live passages.
 */
export function fetchPassageNeighborWindowInTx(
  db: DatabaseSync,
  input: FetchPassageWindowInput,
): readonly RawPassageRecord[] {
  if (input.max_passages <= 0) return []
  const radius = Math.max(0, Math.trunc(input.window_radius))
  const lowSeq = Math.max(0, Math.trunc(input.center_sequence) - radius)
  const highSeq = Math.trunc(input.center_sequence) + radius
  const time = passageTimeSql('rp.recorded_at', 'COALESCE(rp.event_time, rp.recorded_at)',
    'COALESCE(rp.event_time, rp.recorded_at)', input.valid_time ?? { relation: 'any' }, input.recorded_time_cutoff)
  const view = passageView(input, { low: lowSeq, high: highSeq })
  const rows = queryAllRows(db, `SELECT rp.record_json FROM raw_passages rp
    WHERE rp.tenant_id = ? AND rp.namespace = ? AND rp.session_id = ? AND rp.sequence BETWEEN ? AND ?
      AND rp.retention_status = 'active'
      ${view.clause}
      ${LIVE_PASSAGE_OBSERVATION_SQL}
      ${time.clause}
      ${LIVE_PASSAGE_SQL}
    ORDER BY rp.sequence, rp.passage_ordinal, rp.passage_id LIMIT ?`,
  input.tenant_id, input.namespace, input.session_id, lowSeq, highSeq, ...view.values, ...time.values, input.max_passages)
  return rows.map(row => parseJsonGuarded(row['record_json'], 'raw_passages.record_json', isRawPassageRecord))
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
  const limit = Math.trunc(input.limit)
  if (input.namespaces.length === 0 || !Number.isSafeInteger(limit) || limit <= 0) return []
  const namespaces = [...new Set(input.namespaces)]
  const nsPh = sqlPlaceholders(namespaces.length)
  const clauses: string[] = ['tr.tenant_id = ?', `tr.namespace IN (${nsPh})`, "tr.retention_status = 'active'"]
  const eligibleParams: SQLInputValue[] = [input.tenant_id, ...namespaces]
  if (Number.isFinite(Date.parse(input.recorded_time_cutoff))) {
    clauses.push("unixepoch(tr.recorded_at, 'subsec') <= unixepoch(?, 'subsec')")
    eligibleParams.push(input.recorded_time_cutoff)
  }
  if (input.environment_id !== undefined) {
    clauses.push('tr.environment_id = ?')
    eligibleParams.push(input.environment_id)
  }
  if (input.domain !== undefined) {
    clauses.push('tr.domain = ?')
    eligibleParams.push(input.domain)
  }
  if (input.outcome !== undefined) {
    clauses.push('tr.outcome = ?')
    eligibleParams.push(input.outcome)
  }
  for (const table of ['tombstones', 'layer0_tombstones', 'v3_tombstones']) {
    clauses.push(`NOT EXISTS (
      SELECT 1 FROM ${table} t WHERE t.tenant_id = tr.tenant_id
        AND t.target_id IN (tr.trajectory_id, tr.observation_id, tr.namespace)
    )`)
  }

  const branches: string[] = []
  const params: SQLInputValue[] = []
  const candidateSets: string[] = []
  const match = buildSafeFts5MatchQuery(input.query, spec.ftsTokenizer)
  if (match !== null) {
    const { cjkColumnWeight, codeColumnWeight } = spec.ftsTokenizer
    candidateSets.push(`fts AS MATERIALIZED (
      SELECT e.trajectory_id, -bm25(trajectories_fts, 0.0, 0.0, 0.0, ${String(cjkColumnWeight)}, ${String(codeColumnWeight)}) AS score
      FROM trajectories_fts
      JOIN eligible e ON e.tenant_id = trajectories_fts.tenant_id
        AND e.namespace = trajectories_fts.namespace AND e.trajectory_id = trajectories_fts.trajectory_id
      WHERE trajectories_fts MATCH ?
    )`)
    params.push(match)
    branches.push('SELECT trajectory_id, score FROM fts WHERE score > 0')
  } else {
    candidateSets.push(`recent AS (
      SELECT id.value AS trajectory_id, 0.0 AS score
      FROM json_each(?) scope CROSS JOIN json_each((
        SELECT json_group_array(trajectory_id) FROM (
          SELECT trajectory_id FROM eligible
          WHERE namespace = scope.value ORDER BY recorded DESC, trajectory_id LIMIT ?
        )
      )) id
    )`)
    params.push(JSON.stringify(namespaces), limit)
    branches.push('SELECT trajectory_id, score FROM recent')
  }
  const wanted = [...new Set((input.preconditions ?? []).map(trajectoryPrecondition).filter(Boolean))]
  if (wanted.length > 0) {
    branches.push(`SELECT e.trajectory_id, sum(p.occurrences) * 1.0 / ? AS score
      FROM json_each(?) w JOIN trajectory_preconditions p ON p.precondition = w.value
      JOIN eligible e USING (tenant_id, namespace, trajectory_id)
      WHERE p.tenant_id = ? AND p.namespace IN (${nsPh})
      GROUP BY e.trajectory_id`)
    params.push(wanted.length, JSON.stringify(wanted), input.tenant_id, ...namespaces)
  }
  const rows = queryAllRows(
    db,
    `WITH eligible AS NOT MATERIALIZED (
       SELECT tr.tenant_id, tr.namespace, tr.trajectory_id, unixepoch(tr.recorded_at, 'subsec') AS recorded
       FROM trajectories tr WHERE ${clauses.join(' AND ')}
     ), ${candidateSets.join(', ')}, combined AS (
       ${branches.join(' UNION ALL ')}
     ), ranked AS MATERIALIZED (
       SELECT e.trajectory_id, e.recorded, sum(c.score) AS score
       FROM combined c JOIN eligible e USING (trajectory_id)
       GROUP BY e.trajectory_id, e.recorded ORDER BY score DESC, e.recorded DESC, e.trajectory_id LIMIT ?
     )
     SELECT tr.record_json FROM ranked r JOIN trajectories tr ON tr.tenant_id = ? AND tr.trajectory_id = r.trajectory_id
     ORDER BY r.score DESC, r.recorded DESC, r.trajectory_id`,
    ...eligibleParams, ...params, limit, input.tenant_id,
  )
  return rows.map(row => parseJsonGuarded(row['record_json'], 'trajectories.record_json', isTrajectoryRecord))
    .filter(record => !isTombstoned(input.tenant_id, record.trajectory_id) && !isTombstoned(input.tenant_id, record.observation_id))
}
