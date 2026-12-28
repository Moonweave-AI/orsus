/**
 * Embedded SQLite (`node:sqlite`) storage implementation for OrsusMem V9 Unified CLS:
 * L0 bitemporal supersession counters, L1 `v9_episodes`, L2 bidirectional `memory_entity_incidences`,
 * L3 `v9_syntheses`, homogeneous 4-scale dense/BM25/temporal discovery, disjunctive-conjunctive
 * `D_closure` deletion, and read-gate liveness checks.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/v9-unified-cls
 */

import { CONTRADICTS_QUALIFIER, LOST_TO_QUALIFIER } from '@moonweaveai/orsus-experimental-memory-math'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { groupAssertionSourceRefs, mergeAssertionSourceRefs, selectSufficientAssertionRefs } from './assertion-source-groups.ts'
import type { ResolvedEmbeddedMemorySpec } from './config.ts'
import { retireDecidedPassagesInTx } from './decided-passages.ts'
import { EmbeddedMemoryError } from './errors.ts'
import {
  buildCjkLexicalIndexText,
  buildCodeIdentifierIndexText,
  buildSafeFts5MatchQuery,
  canonicalJson,
  cosineSimilarityBlob,
  decodeVectorFloat32Blob,
  encodeVectorFloat32Blob,
  mintId,
  passageScopeToken,
  sha256Hex,
  validateAndNormVector,
} from './lexical.ts'
import {
  colNullableString,
  colNumber,
  colString,
  colUint8Array,
  isFactVersionRecord,
  isRawPassageRecord,
  parseJsonGuarded,
  parseQualifiedNamespace,
  queryAllRows,
  queryOneRow,
} from './row-parsers.ts'
import type {
  FactVersionRecord,
  QualifiedNamespace,
  RetentionStatus,
  SourceRef,
} from './types.ts'
import {
  isV9BitemporallyEligible,
  normalizeV9EntityKey,
  type V9ActiveConsolidationGraph,
  type V9CommitWindowInput,
  type V9CommitWindowResult,
  type V9EligibleIncidenceMatch,
  type V9EntityIncidenceRecord,
  type V9EpisodeRecord,
  type V9MemoryGranularity,
  type V9RelationTriple,
  type V9SynthesisRecord,
  type V9TemporalWindow,
  type V9TrustLevel,
  type V9UnifiedBm25SearchInput,
  type V9UnifiedDenseSearchInput,
  type V9UnifiedStorageHit,
  type V9UnifiedTemporalSearchInput,
  type V9UpsertSynthesisInput,
} from './v9-types.ts'

const ALL_GRANULARITIES: readonly V9MemoryGranularity[] = ['source_unit', 'episode', 'assertion', 'synthesis']

/** SQLite DDL for Schema v18 (`unified_cls_v9`) new tables and indexes. */
export const SCHEMA_V18_TABLES_SQL = `
CREATE INDEX IF NOT EXISTS idx_raw_passages_bitemporal_v9
  ON raw_passages (tenant_id, namespace, retention_status, recorded_at, superseded_at);

CREATE TABLE IF NOT EXISTS v9_episodes (
  episode_id          TEXT NOT NULL,
  tenant_id           TEXT NOT NULL,
  namespace           TEXT NOT NULL,
  session_id          TEXT NOT NULL,
  seq_start           INTEGER NOT NULL CHECK (seq_start >= 0),
  seq_end             INTEGER NOT NULL CHECK (seq_end >= seq_start),
  valid_from          TEXT NOT NULL,
  valid_to            TEXT,
  recorded_from       TEXT NOT NULL,
  recorded_to         TEXT,
  narrative_text      TEXT NOT NULL,
  support_groups_json TEXT NOT NULL,
  community_key       TEXT,
  retention_status    TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  content_sha256      TEXT NOT NULL,
  PRIMARY KEY (tenant_id, episode_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_v9_episodes_eligible
  ON v9_episodes (tenant_id, namespace, retention_status, recorded_from, valid_from, valid_to);

CREATE VIRTUAL TABLE IF NOT EXISTS v9_episodes_fts USING fts5 (
  episode_id UNINDEXED,
  tenant_id UNINDEXED,
  namespace UNINDEXED,
  cjk_text,
  code_text,
  scope_token,
  tokenize = 'unicode61 tokenchars ''_.-:/'''
);

CREATE TABLE IF NOT EXISTS v9_episode_embeddings (
  tenant_id          TEXT NOT NULL,
  episode_id         TEXT NOT NULL,
  embedding_space_id TEXT NOT NULL,
  namespace          TEXT NOT NULL,
  model_fingerprint  TEXT NOT NULL,
  dimensions         INTEGER NOT NULL CHECK (dimensions > 0),
  vector_blob        BLOB NOT NULL,
  l2_norm            REAL NOT NULL CHECK (l2_norm > 0),
  vector_sha256      TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  PRIMARY KEY (tenant_id, episode_id, embedding_space_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_v9_episode_embeddings_space
  ON v9_episode_embeddings (tenant_id, embedding_space_id, namespace);

CREATE TABLE IF NOT EXISTS memory_entity_incidences (
  tenant_id        TEXT NOT NULL,
  namespace        TEXT NOT NULL,
  entity_norm      TEXT NOT NULL,
  entity_display   TEXT NOT NULL,
  fact_version_id  TEXT NOT NULL,
  fact_id          TEXT NOT NULL,
  revision         INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  relation_label   TEXT NOT NULL,
  endpoint_role    TEXT NOT NULL CHECK (endpoint_role IN ('source', 'target')),
  valid_from       TEXT NOT NULL,
  valid_to         TEXT,
  recorded_from    TEXT NOT NULL,
  recorded_to      TEXT,
  retention_status TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  PRIMARY KEY (tenant_id, namespace, entity_norm, fact_version_id, relation_label, endpoint_role)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_entity_inc_lookup
  ON memory_entity_incidences (tenant_id, namespace, entity_norm, retention_status, recorded_from, valid_to);

CREATE INDEX IF NOT EXISTS idx_entity_inc_fact
  ON memory_entity_incidences (tenant_id, namespace, fact_version_id);

CREATE INDEX IF NOT EXISTS idx_entity_inc_fact_id
  ON memory_entity_incidences (tenant_id, namespace, fact_id);

CREATE TABLE IF NOT EXISTS v9_syntheses (
  synthesis_id         TEXT NOT NULL,
  tenant_id            TEXT NOT NULL,
  namespace            TEXT NOT NULL,
  community_key        TEXT NOT NULL,
  revision             INTEGER NOT NULL CHECK (revision >= 1),
  is_latest            INTEGER NOT NULL DEFAULT 1 CHECK (is_latest IN (0, 1)),
  valid_from           TEXT NOT NULL,
  valid_to             TEXT,
  recorded_from        TEXT NOT NULL,
  recorded_to          TEXT,
  covered_log_position INTEGER NOT NULL DEFAULT 0 CHECK (covered_log_position >= 0),
  summary_text         TEXT NOT NULL,
  support_groups_json  TEXT NOT NULL,
  dirty                INTEGER NOT NULL DEFAULT 0 CHECK (dirty IN (0, 1)),
  retention_status     TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  trust                TEXT NOT NULL DEFAULT 'untrusted' CHECK (trust IN ('verified', 'internal', 'untrusted')),
  PRIMARY KEY (tenant_id, synthesis_id, revision)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_v9_syntheses_scope
  ON v9_syntheses (tenant_id, namespace, community_key, retention_status, dirty);

CREATE VIRTUAL TABLE IF NOT EXISTS v9_syntheses_fts USING fts5 (
  synthesis_id UNINDEXED,
  revision UNINDEXED,
  tenant_id UNINDEXED,
  namespace UNINDEXED,
  cjk_text,
  code_text,
  scope_token,
  tokenize = 'unicode61 tokenchars ''_.-:/'''
);

CREATE TABLE IF NOT EXISTS v9_synthesis_embeddings (
  tenant_id          TEXT NOT NULL,
  synthesis_id       TEXT NOT NULL,
  revision           INTEGER NOT NULL CHECK (revision >= 1),
  embedding_space_id TEXT NOT NULL,
  namespace          TEXT NOT NULL,
  model_fingerprint  TEXT NOT NULL,
  dimensions         INTEGER NOT NULL CHECK (dimensions > 0),
  vector_blob        BLOB NOT NULL,
  l2_norm            REAL NOT NULL CHECK (l2_norm > 0),
  vector_sha256      TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  PRIMARY KEY (tenant_id, synthesis_id, revision, embedding_space_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_v9_synthesis_embeddings_space
  ON v9_synthesis_embeddings (tenant_id, embedding_space_id, namespace);

CREATE TABLE IF NOT EXISTS v9_tombstones (
  tenant_id       TEXT NOT NULL,
  tombstone_id    TEXT NOT NULL,
  namespace       TEXT NOT NULL,
  target_type     TEXT NOT NULL CHECK (target_type IN ('v9_episode', 'v9_synthesis')),
  target_id       TEXT NOT NULL,
  target_revision INTEGER,
  deletion_epoch  INTEGER NOT NULL CHECK (deletion_epoch >= 0),
  deleted_at      TEXT NOT NULL,
  PRIMARY KEY (tenant_id, tombstone_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_v9_tombstones_target
  ON v9_tombstones (tenant_id, target_type, target_id);

CREATE INDEX IF NOT EXISTS idx_v9_tombstones_target_rev
  ON v9_tombstones (tenant_id, target_type, target_id, target_revision);
`

/**
 * Upgrade an embedded SQLite handle in-place to Schema v18 (`unified_cls_v9`).
 * Idempotent across fresh databases and upgrades from schema versions 1..17.
 * @param db - Open SQLite handle inside an active `BEGIN IMMEDIATE` transaction.
 */
export function migrateUnifiedClsV9InTx(db: DatabaseSync): void {
  const rpCols = new Set(db.prepare('PRAGMA table_info(raw_passages)').all().map(r => colString(r['name'])))
  if (!rpCols.has('superseded_at')) {
    db.exec('ALTER TABLE raw_passages ADD COLUMN superseded_at TEXT')
  }
  if (!rpCols.has('superseded_by_fact_id')) {
    db.exec('ALTER TABLE raw_passages ADD COLUMN superseded_by_fact_id TEXT')
  }
  if (!rpCols.has('active_claim_ref_count')) {
    db.exec('ALTER TABLE raw_passages ADD COLUMN active_claim_ref_count INTEGER NOT NULL DEFAULT 0')
  }

  const fvCols = new Set(db.prepare('PRAGMA table_info(fact_versions)').all().map(r => colString(r['name'])))
  if (!fvCols.has('supersedes_fact_ids_json')) {
    db.exec("ALTER TABLE fact_versions ADD COLUMN supersedes_fact_ids_json TEXT NOT NULL DEFAULT '[]'")
  }
  if (!fvCols.has('extends_fact_ids_json')) {
    db.exec("ALTER TABLE fact_versions ADD COLUMN extends_fact_ids_json TEXT NOT NULL DEFAULT '[]'")
  }

  db.exec(SCHEMA_V18_TABLES_SQL)
}

function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

/** Deletion epoch and ACL version of a `scope_state` row; a scope without a row is at epoch 0 and ACL version 1. */
function scopeFenceOf(scopeRow: ReturnType<typeof queryOneRow>): { readonly currentEpoch: number; readonly currentAcl: number } {
  return {
    currentEpoch: scopeRow === undefined ? 0 : colNumber(scopeRow['deletion_epoch'], 0),
    currentAcl: scopeRow === undefined ? 1 : colNumber(scopeRow['acl_version'], 1),
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseSourceRef(value: unknown): SourceRef | undefined {
  if (!isPlainRecord(value)) return undefined
  if (typeof value['observation_id'] !== 'string' || typeof value['start'] !== 'number'
    || typeof value['end'] !== 'number' || typeof value['source_content_hash'] !== 'string') {
    return undefined
  }
  const ref: SourceRef = {
    observation_id: value['observation_id'],
    ...(typeof value['passage_id'] === 'string' ? { passage_id: value['passage_id'] } : {}),
    start: value['start'],
    end: value['end'],
    source_content_hash: value['source_content_hash'],
    ...(value['source_coordinate_space'] === 'canonical_v1' || value['source_coordinate_space'] === 'literal_v2'
      ? { source_coordinate_space: value['source_coordinate_space'] } : {}),
    ...(typeof value['original_source_id'] === 'string' ? { original_source_id: value['original_source_id'] } : {}),
    ...(typeof value['evidence_family_id'] === 'string' ? { evidence_family_id: value['evidence_family_id'] } : {}),
  }
  return ref
}

function parseSupportGroups(raw: unknown): readonly (readonly SourceRef[])[] {
  if (typeof raw !== 'string') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (_err) {
    // Malformed legacy JSON degrades safely to an empty support list.
    return []
  }
  if (!Array.isArray(parsed)) return []
  const groups: (readonly SourceRef[])[] = []
  for (const group of parsed) {
    if (!Array.isArray(group)) continue
    const refs: SourceRef[] = []
    for (const item of group) {
      const ref = parseSourceRef(item)
      if (ref !== undefined) refs.push(ref)
    }
    if (refs.length > 0) groups.push(refs)
  }
  return groups
}

function parseStringArray(raw: unknown): readonly string[] {
  if (typeof raw !== 'string') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (_err) {
    // Malformed JSON array defaults to empty.
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

function parseRetentionStatus(raw: unknown): RetentionStatus {
  if (raw === 'active' || raw === 'archived' || raw === 'tombstoned' || raw === 'purged') return raw
  return 'active'
}

function parseV9Trust(raw: unknown): V9TrustLevel {
  if (raw === 'verified' || raw === 'internal' || raw === 'untrusted') return raw
  return 'untrusted'
}

function resolveObservationTrustInTx(
  db: DatabaseSync,
  tenantId: string,
  namespace: QualifiedNamespace,
  groups: readonly (readonly SourceRef[])[],
): V9TrustLevel {
  const obsIds = [...new Set(groups.flatMap(group => group.map(ref => ref.observation_id)))]
  if (obsIds.length === 0) return 'untrusted'
  const ph = sqlPlaceholders(obsIds.length)
  const rows = queryAllRows(
    db,
    `SELECT observation_id, speaker_role, metadata_json FROM observations
     WHERE tenant_id = ? AND namespace = ? AND observation_id IN (${ph})`,
    tenantId,
    namespace,
    ...obsIds,
  )
  if (rows.length !== obsIds.length) return 'untrusted'
  let hasInternal = false
  for (const row of rows) {
    let metaTrust: unknown
    const rawMeta = row['metadata_json']
    if (typeof rawMeta === 'string') {
      try {
        const parsed: unknown = JSON.parse(rawMeta)
        if (isPlainRecord(parsed)) metaTrust = parsed['trust']
      } catch (_err) {
        // Malformed metadata fails closed to untrusted.
        return 'untrusted'
      }
    }
    if (metaTrust === 'untrusted') return 'untrusted'
    if (metaTrust === 'internal') {
      hasInternal = true
      continue
    }
    if (metaTrust === 'verified') continue
    const role = colString(row['speaker_role'])
    if (role === 'external' || role === 'tool') return 'untrusted'
    hasInternal = true
  }
  return hasInternal ? 'internal' : 'verified'
}

function factSupportGroupsFromRefs(refs: readonly SourceRef[]): readonly (readonly SourceRef[])[] {
  if (refs.length === 0) return []
  const byGroup = new Map<string, SourceRef[]>()
  const ungrouped: SourceRef[] = []
  for (const ref of refs) {
    if (ref.derivation_groups === undefined || ref.derivation_groups.length === 0) {
      ungrouped.push(ref)
      continue
    }
    for (const g of ref.derivation_groups) {
      const list = byGroup.get(g.id) ?? []
      list.push(ref)
      byGroup.set(g.id, list)
    }
  }
  const out: (readonly SourceRef[])[] = [...byGroup.values()]
  if (ungrouped.length > 0) out.push(ungrouped)
  return out
}

function isSupportGroupAliveInTx(
  db: DatabaseSync,
  tenantId: string,
  namespace: QualifiedNamespace,
  groups: readonly (readonly SourceRef[])[],
): { readonly alive: boolean; readonly survivingGroups: readonly (readonly SourceRef[])[]; readonly changed: boolean } {
  if (groups.length === 0) return { alive: false, survivingGroups: [], changed: false }
  const isRefRevoked = (ref: SourceRef): boolean => {
    const obsDead = queryOneRow(
      db,
      `SELECT 1 FROM tombstones
       WHERE tenant_id = ? AND target_id IN (?, ?, ?) LIMIT 1`,
      tenantId,
      namespace,
      ref.observation_id,
      ref.original_source_id ?? ref.observation_id,
    ) !== undefined
    if (obsDead) return true
    const obsLive = queryOneRow(
      db,
      `SELECT 1 FROM observations
       WHERE tenant_id = ? AND namespace = ? AND observation_id = ? AND retention_status IN ('active', 'archived') LIMIT 1`,
      tenantId,
      namespace,
      ref.observation_id,
    ) !== undefined
    if (!obsLive) return true
    if (ref.passage_id !== undefined) {
      const passageDead = queryOneRow(
        db,
        `SELECT 1 FROM layer0_tombstones
         WHERE tenant_id = ? AND target_type = 'passage' AND target_id = ? LIMIT 1`,
        tenantId,
        ref.passage_id,
      ) !== undefined
      if (passageDead) return true
      const passageLive = queryOneRow(
        db,
        `SELECT 1 FROM raw_passages
         WHERE tenant_id = ? AND namespace = ? AND passage_id = ? AND retention_status = 'active' LIMIT 1`,
        tenantId,
        namespace,
        ref.passage_id,
      ) !== undefined
      if (!passageLive) return true
    }
    return false
  }

  const surviving: (readonly SourceRef[])[] = []
  let changed = false
  for (const group of groups) {
    if (group.length > 0 && group.every(ref => !isRefRevoked(ref))) {
      surviving.push(group)
    } else {
      changed = true
    }
  }
  return { alive: surviving.length > 0, survivingGroups: surviving, changed }
}

function assertRegisteredSpaceDimensionInTx(
  db: DatabaseSync,
  tenantId: string,
  embeddingSpaceId: string,
  actualDim: number,
): void {
  const row = queryOneRow(
    db,
    'SELECT dimensions FROM embedding_spaces WHERE tenant_id = ? AND embedding_space_id = ?',
    tenantId,
    embeddingSpaceId,
  )
  if (row !== undefined) {
    const expected = colNumber(row['dimensions'], -1)
    if (expected !== actualDim) {
      throw new EmbeddedMemoryError(
        'EMBEDDING_SPACE_ERROR',
        `Embedding dimension mismatch for space "${embeddingSpaceId}": expected ${String(expected)}, got ${String(actualDim)}`,
        { embeddingSpaceId, expected, actualDim },
      )
    }
  }
}

function upsertEpisodeFtsInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  record: V9EpisodeRecord,
): void {
  db.prepare('DELETE FROM v9_episodes_fts WHERE tenant_id = ? AND episode_id = ?').run(
    record.tenant_id,
    record.episode_id,
  )
  const cjk = buildCjkLexicalIndexText(record.narrative_text, spec.ftsTokenizer)
  const code = buildCodeIdentifierIndexText(record.narrative_text)
  if (cjk.length === 0 && code.length === 0) return
  db.prepare(
    `INSERT INTO v9_episodes_fts (episode_id, tenant_id, namespace, cjk_text, code_text, scope_token)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    record.episode_id,
    record.tenant_id,
    record.namespace,
    cjk,
    code,
    passageScopeToken(record.tenant_id, record.namespace),
  )
}

function upsertSynthesisFtsInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  record: V9SynthesisRecord,
): void {
  db.prepare('DELETE FROM v9_syntheses_fts WHERE tenant_id = ? AND synthesis_id = ? AND revision = ?').run(
    record.tenant_id,
    record.synthesis_id,
    record.revision,
  )
  const cjk = buildCjkLexicalIndexText(record.summary_text, spec.ftsTokenizer)
  const code = buildCodeIdentifierIndexText(record.summary_text)
  if (cjk.length === 0 && code.length === 0) return
  db.prepare(
    `INSERT INTO v9_syntheses_fts (synthesis_id, revision, tenant_id, namespace, cjk_text, code_text, scope_token)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.synthesis_id,
    record.revision,
    record.tenant_id,
    record.namespace,
    cjk,
    code,
    passageScopeToken(record.tenant_id, record.namespace),
  )
}

function upsertFactSearchIndexInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  fact: FactVersionRecord,
): void {
  db.prepare(
    'DELETE FROM memory_fts WHERE tenant_id = ? AND object_kind = \'fact\' AND object_id = ? AND revision = ?',
  ).run(fact.tenant_id, fact.fact_id, fact.revision)
  const text = `${fact.subject_id} ${fact.predicate} ${fact.statement}`
  const cjk = buildCjkLexicalIndexText(text, spec.ftsTokenizer)
  const code = buildCodeIdentifierIndexText(text)
  if (cjk.length === 0 && code.length === 0) return
  db.prepare(
    `INSERT INTO memory_fts (doc_key, tenant_id, namespace, object_kind, object_id, revision, chunk_start, chunk_end, cjk_text, code_text)
     VALUES (?, ?, ?, 'fact', ?, ?, NULL, NULL, ?, ?)`,
  ).run(`fact:${fact.fact_id}:v${String(fact.revision)}`, fact.tenant_id, fact.namespace, fact.fact_id, fact.revision, cjk, code)
}

function insertFactEmbeddingInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  fact: FactVersionRecord,
  embeddingSpaceId: string,
  vector: readonly number[],
  nowIso: string,
): void {
  const norm = validateAndNormVector(vector, embeddingSpaceId, spec.vectorGuard)
  assertRegisteredSpaceDimensionInTx(db, fact.tenant_id, embeddingSpaceId, vector.length)
  const blob = encodeVectorFloat32Blob(vector)
  const digest = sha256Hex(`${embeddingSpaceId}:${fact.fact_id}:${String(fact.revision)}:${vector.join(',')}`)
  db.prepare(
    `INSERT INTO embedding_records (
       tenant_id, object_kind, object_id, revision, chunk_index, embedding_space_id,
       namespace, dimensions, vector_blob, l2_norm, vector_sha256, created_at
     ) VALUES (?, 'fact', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, object_kind, object_id, revision, chunk_index, embedding_space_id)
     DO UPDATE SET
       dimensions = excluded.dimensions,
       vector_blob = excluded.vector_blob,
       l2_norm = excluded.l2_norm,
       vector_sha256 = excluded.vector_sha256,
       created_at = excluded.created_at`,
  ).run(
    fact.tenant_id,
    fact.fact_id,
    fact.revision,
    embeddingSpaceId,
    fact.namespace,
    vector.length,
    blob,
    norm,
    digest,
    nowIso,
  )
}

/**
 * Close a current fact revision at the time its successor is recorded.
 * @param db - database inside the caller's transaction.
 * @param row - the current revision.
 * @param recordedAt - recorded time of the successor.
 */
export function closeFactRevisionInTx(db: DatabaseSync, row: FactVersionRecord, recordedAt: string): void {
  const closed: FactVersionRecord = { ...row, recorded_to: recordedAt, is_latest: false }
  db.prepare(
    `UPDATE fact_versions
     SET recorded_to = ?, is_latest = 0, record_json = ?
     WHERE tenant_id = ? AND fact_id = ? AND revision = ?`,
  ).run(recordedAt, JSON.stringify(closed), row.tenant_id, row.fact_id, row.revision)
}

/**
 * Give a new fact revision the stored vectors of an earlier one.
 * @param db - database inside the caller's transaction.
 * @param row - the new revision; vectors it already has are kept.
 * @param priorRevision - revision the vectors are read from.
 */
export function copyFactVectorsInTx(db: DatabaseSync, row: FactVersionRecord, priorRevision: number): void {
  db.prepare(
    `INSERT INTO embedding_records (
       tenant_id, object_kind, object_id, revision, chunk_index, chunk_start, chunk_end,
       embedding_space_id, namespace, dimensions, vector_blob, l2_norm, vector_sha256, created_at
     )
     SELECT tenant_id, object_kind, object_id, ?, chunk_index, chunk_start, chunk_end,
            embedding_space_id, namespace, dimensions, vector_blob, l2_norm, vector_sha256, ?
     FROM embedding_records
     WHERE tenant_id = ? AND namespace = ? AND object_kind = 'fact' AND object_id = ? AND revision = ?
     ON CONFLICT (tenant_id, object_kind, object_id, revision, chunk_index, embedding_space_id) DO NOTHING`,
  ).run(row.revision, row.recorded_from, row.tenant_id, row.namespace, row.fact_id, priorRevision)
}

/** Replace a current fact revision with `next`, which differs only in its evidence, and carry its projections over. */
function reviseFactEvidenceInTx(
  db: DatabaseSync, spec: ResolvedEmbeddedMemorySpec, prior: FactVersionRecord, next: FactVersionRecord,
): void {
  const recordedAt = next.recorded_from
  const key = [prior.tenant_id, prior.namespace, prior.fact_id, prior.revision] as const
  db.prepare(
    `INSERT INTO fact_versions (
       tenant_id, fact_id, revision, namespace, slot_key, proposition_key, cardinality,
       subject_id, predicate, epistemic_kind, epistemic_status, retention_status, statement,
       valid_from, valid_to, recorded_from, recorded_to, supersedes_fact_id,
       supersedes_fact_ids_json, extends_fact_ids_json, mandatory_constraint,
       embedding_space_id, needs_revalidation, is_latest, relation_kind, polarity, record_json,
       canonical_claim_slot_key
     )
     SELECT tenant_id, fact_id, ?, namespace, slot_key, proposition_key, cardinality,
       subject_id, predicate, epistemic_kind, epistemic_status, retention_status, statement,
       valid_from, valid_to, ?, NULL, supersedes_fact_id,
       supersedes_fact_ids_json, extends_fact_ids_json, mandatory_constraint,
       embedding_space_id, needs_revalidation, is_latest, relation_kind, polarity, ?,
       canonical_claim_slot_key
     FROM fact_versions WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
  ).run(next.revision, recordedAt, canonicalJson(next), ...key)
  // Closed after the copy, which takes `is_latest` from the row as it was.
  closeFactRevisionInTx(db, prior, recordedAt)
  upsertFactSearchIndexInTx(db, spec, next)
  copyFactVectorsInTx(db, next, prior.revision)
  db.prepare(
    `INSERT INTO memory_entity_incidences (
       tenant_id, namespace, entity_norm, entity_display, fact_version_id, fact_id, revision,
       relation_label, endpoint_role, valid_from, valid_to, recorded_from, recorded_to, retention_status
     )
     SELECT tenant_id, namespace, entity_norm, entity_display, ?, fact_id, ?,
       relation_label, endpoint_role, valid_from, valid_to, ?, NULL, retention_status
     FROM memory_entity_incidences WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
  ).run(`F:${next.fact_id}:v${String(next.revision)}`, next.revision, recordedAt, ...key)
  db.prepare(
    'UPDATE memory_entity_incidences SET recorded_to = ? WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?',
  ).run(recordedAt, ...key)
  db.prepare(
    `INSERT INTO fact_closure_witnesses (tenant_id, namespace, source_type, source_id, fact_id, revision)
     SELECT tenant_id, namespace, source_type, source_id, fact_id, ?
     FROM fact_closure_witnesses WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
  ).run(next.revision, ...key)
}

function insertIncidencesForFactInTx(
  db: DatabaseSync,
  fact: FactVersionRecord,
  relations: readonly V9RelationTriple[],
): number {
  const factVersionId = `F:${fact.fact_id}:v${String(fact.revision)}`
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO memory_entity_incidences (
       tenant_id, namespace, entity_norm, entity_display, fact_version_id, fact_id, revision,
       relation_label, endpoint_role, valid_from, valid_to, recorded_from, recorded_to, retention_status
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
  )
  let count = 0
  const seen = new Set<string>()
  const addEndpoint = (display: string, relation: string, role: 'source' | 'target'): void => {
    const norm = normalizeV9EntityKey(display)
    const rel = relation.trim().length > 0 ? relation.trim() : 'related_to'
    if (norm.length === 0) return
    const key = `${norm}\0${rel}\0${role}`
    if (seen.has(key)) return
    seen.add(key)
    stmt.run(
      fact.tenant_id,
      fact.namespace,
      norm,
      display.trim(),
      factVersionId,
      fact.fact_id,
      fact.revision,
      rel,
      role,
      fact.valid_from,
      fact.valid_to,
      fact.recorded_from,
      fact.recorded_to,
    )
    count += 1
  }
  for (const triple of relations) {
    addEndpoint(triple.source, triple.relation, 'source')
    addEndpoint(triple.target, triple.relation, 'target')
  }
  return count
}

function incrementPassageRefsInTx(
  db: DatabaseSync,
  tenantId: string,
  namespace: QualifiedNamespace,
  sourceRefs: readonly SourceRef[],
): void {
  const passageIds = [...new Set(sourceRefs.flatMap(ref => (ref.passage_id === undefined ? [] : [ref.passage_id])))]
  if (passageIds.length === 0) return
  const stmt = db.prepare(
    `UPDATE raw_passages
     SET active_claim_ref_count = active_claim_ref_count + 1,
         superseded_at = NULL,
         superseded_by_fact_id = NULL
     WHERE tenant_id = ? AND namespace = ? AND passage_id = ? AND retention_status = 'active'`,
  )
  for (const passageId of passageIds) {
    stmt.run(tenantId, namespace, passageId)
  }
}

/**
 * Release the passages a withdrawn claim cited, marking superseded those no other active claim uses.
 * @param db - database inside the caller's transaction.
 * @param tenantId - tenant.
 * @param namespace - scope of the claim.
 * @param oldRefs - source references of the withdrawn claim.
 * @param retainedPassageIds - passages the successor still cites.
 * @param effectiveAt - time the claim ended.
 * @param supersededByFactId - fact recorded as superseding the passages.
 * @returns the number of passages marked superseded.
 */
function decrementAndMaybeSupersedePassagesInTx(
  db: DatabaseSync,
  tenantId: string,
  namespace: QualifiedNamespace,
  oldRefs: readonly SourceRef[],
  retainedPassageIds: ReadonlySet<string>,
  effectiveAt: string,
  supersededByFactId: string,
): number {
  const oldPassageIds = [...new Set(oldRefs.flatMap(ref => (ref.passage_id === undefined ? [] : [ref.passage_id])))]
  let superseded = 0
  const decStmt = db.prepare(
    `UPDATE raw_passages
     SET active_claim_ref_count = MAX(0, active_claim_ref_count - 1)
     WHERE tenant_id = ? AND namespace = ? AND passage_id = ? AND retention_status = 'active'`,
  )
  const checkStmt = db.prepare(
    `SELECT active_claim_ref_count FROM raw_passages
     WHERE tenant_id = ? AND namespace = ? AND passage_id = ? AND retention_status = 'active'`,
  )
  const supStmt = db.prepare(
    `UPDATE raw_passages
     SET superseded_at = ?, superseded_by_fact_id = ?
     WHERE tenant_id = ? AND namespace = ? AND passage_id = ? AND retention_status = 'active'`,
  )
  for (const passageId of oldPassageIds) {
    decStmt.run(tenantId, namespace, passageId)
    if (retainedPassageIds.has(passageId)) continue
    const row = checkStmt.get(tenantId, namespace, passageId)
    if (row !== undefined && colNumber(row['active_claim_ref_count'], 1) === 0) {
      supStmt.run(effectiveAt, supersededByFactId, tenantId, namespace, passageId)
      superseded += 1
    }
  }
  return superseded
}

function markDependentSynthesesDirtyInTx(
  db: DatabaseSync,
  tenantId: string,
  namespace: QualifiedNamespace,
  affectedObsOrPassageIds: ReadonlySet<string>,
  markAllScopeRolling: boolean,
): number {
  const rows = queryAllRows(
    db,
    `SELECT synthesis_id, revision, community_key, support_groups_json
     FROM v9_syntheses
     WHERE tenant_id = ? AND namespace = ? AND retention_status = 'active' AND is_latest = 1 AND dirty = 0`,
    tenantId,
    namespace,
  )
  let marked = 0
  const updateStmt = db.prepare(
    'UPDATE v9_syntheses SET dirty = 1 WHERE tenant_id = ? AND synthesis_id = ? AND revision = ?',
  )
  for (const row of rows) {
    const communityKey = colString(row['community_key'])
    let hit = markAllScopeRolling && communityKey === 'scope_rolling_summary'
    if (!hit && affectedObsOrPassageIds.size > 0) {
      const groups = parseSupportGroups(row['support_groups_json'])
      for (const group of groups) {
        if (group.some(ref => affectedObsOrPassageIds.has(ref.observation_id)
          || (ref.passage_id !== undefined && affectedObsOrPassageIds.has(ref.passage_id)))) {
          hit = true
          break
        }
      }
    }
    if (hit) {
      updateStmt.run(tenantId, colString(row['synthesis_id']), colNumber(row['revision'], 1))
      marked += 1
    }
  }
  return marked
}

/**
 * Commit one V9 Phase 1-2 extraction and reconciliation window atomically in SQLite.
 * Enforces scope deletion epoch, ACL version, and non-tombstoned source observations.
 * @param db - Open SQLite handle inside an active `BEGIN IMMEDIATE` transaction.
 * @param spec - Resolved embedded storage configuration.
 * @param input - Window episodes, reconciliation actions, embeddings, and fence metadata.
 * @returns Committed L1 episodes, L2 fact mutations, incidence/supersession counts, and dirty syntheses.
 */
export function commitV9ExtractionAndReconciliationInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: V9CommitWindowInput,
): V9CommitWindowResult {
  const scopeRow = queryOneRow(
    db,
    'SELECT deletion_epoch, acl_version, next_log_position FROM scope_state WHERE tenant_id = ? AND namespace = ?',
    input.tenant_id,
    input.namespace,
  )
  const { currentEpoch, currentAcl } = scopeFenceOf(scopeRow)
  if (currentEpoch !== input.expected_scope_epoch) {
    throw new EmbeddedMemoryError(
      'VERSION_CONFLICT',
      `Scope "${input.namespace}" deletion epoch changed (${String(input.expected_scope_epoch)} -> ${String(currentEpoch)})`,
      { expected: input.expected_scope_epoch, actual: currentEpoch },
    )
  }
  if (input.expected_acl_version !== undefined && currentAcl !== input.expected_acl_version) {
    throw new EmbeddedMemoryError(
      'SOURCE_REVOKED',
      `Scope "${input.namespace}" ACL version changed (${String(input.expected_acl_version)} -> ${String(currentAcl)})`,
    )
  }
  if (input.source_observation_ids.length > 0) {
    const cancelled = queryOneRow(
      db,
      `SELECT 1 FROM jobs
       WHERE tenant_id = ? AND namespace = ? AND job_type = 'segment' AND status = 'cancelled'
         AND idempotency_key IN (SELECT 'retain:' || value FROM json_each(?))
       LIMIT 1`,
      input.tenant_id,
      input.namespace,
      JSON.stringify(input.source_observation_ids),
    )
    if (cancelled !== undefined) {
      throw new EmbeddedMemoryError('SOURCE_REVOKED', 'A source observation Retain job was cancelled before commit')
    }
  }

  const scopeTombstoned = queryOneRow(
    db,
    'SELECT 1 FROM tombstones WHERE tenant_id = ? AND target_id = ? LIMIT 1',
    input.tenant_id,
    input.namespace,
  ) !== undefined
  if (scopeTombstoned) {
    throw new EmbeddedMemoryError('SOURCE_REVOKED', `Scope "${input.namespace}" has been tombstoned`)
  }
  for (const obsId of input.source_observation_ids) {
    const dead = queryOneRow(
      db,
      'SELECT 1 FROM tombstones WHERE tenant_id = ? AND target_id = ? LIMIT 1',
      input.tenant_id,
      obsId,
    ) !== undefined
    if (dead) {
      throw new EmbeddedMemoryError('SOURCE_REVOKED', `Source observation "${obsId}" was tombstoned before commit`)
    }
  }

  const spaceId = input.embedding_space_id ?? null
  const modelFingerprint = input.model_fingerprint ?? 'v9-unified-cls'
  const episodes: V9EpisodeRecord[] = []
  const affectedSourceIds = new Set<string>(input.source_observation_ids)

  for (const ep of input.episodes) {
    const contentSha = sha256Hex(`${input.namespace}:${ep.session_id}:${String(ep.seq_start)}:${String(ep.seq_end)}:${ep.narrative_text}`)
    const record: V9EpisodeRecord = {
      episode_id: ep.episode_id,
      tenant_id: input.tenant_id,
      namespace: input.namespace,
      session_id: ep.session_id,
      seq_start: ep.seq_start,
      seq_end: ep.seq_end,
      valid_from: ep.valid_from,
      valid_to: ep.valid_to,
      recorded_from: input.now_iso,
      recorded_to: null,
      narrative_text: ep.narrative_text,
      support_groups: ep.support_groups,
      community_key: ep.community_key ?? null,
      retention_status: 'active',
      content_sha256: contentSha,
    }
    db.prepare(
      `INSERT INTO v9_episodes (
         episode_id, tenant_id, namespace, session_id, seq_start, seq_end,
         valid_from, valid_to, recorded_from, recorded_to, narrative_text,
         support_groups_json, community_key, retention_status, content_sha256
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'active', ?)
       ON CONFLICT (tenant_id, episode_id)
       DO UPDATE SET
         narrative_text = excluded.narrative_text,
         support_groups_json = excluded.support_groups_json,
         valid_from = excluded.valid_from,
         valid_to = excluded.valid_to,
         community_key = excluded.community_key,
         content_sha256 = excluded.content_sha256`,
    ).run(
      record.episode_id,
      record.tenant_id,
      record.namespace,
      record.session_id,
      record.seq_start,
      record.seq_end,
      record.valid_from,
      record.valid_to,
      record.recorded_from,
      record.narrative_text,
      canonicalJson(record.support_groups),
      record.community_key,
      record.content_sha256,
    )
    upsertEpisodeFtsInTx(db, spec, record)
    if (spaceId !== null && ep.embedding_vector !== undefined && ep.embedding_vector.length > 0) {
      const norm = validateAndNormVector(ep.embedding_vector, spaceId, spec.vectorGuard)
      assertRegisteredSpaceDimensionInTx(db, input.tenant_id, spaceId, ep.embedding_vector.length)
      const blob = encodeVectorFloat32Blob(ep.embedding_vector)
      const digest = sha256Hex(`${spaceId}:${record.episode_id}:${ep.embedding_vector.join(',')}`)
      db.prepare(
        `INSERT INTO v9_episode_embeddings (
           tenant_id, episode_id, embedding_space_id, namespace, model_fingerprint,
           dimensions, vector_blob, l2_norm, vector_sha256, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, episode_id, embedding_space_id)
         DO UPDATE SET
           model_fingerprint = excluded.model_fingerprint,
           dimensions = excluded.dimensions,
           vector_blob = excluded.vector_blob,
           l2_norm = excluded.l2_norm,
           vector_sha256 = excluded.vector_sha256,
           created_at = excluded.created_at`,
      ).run(
        input.tenant_id,
        record.episode_id,
        spaceId,
        input.namespace,
        modelFingerprint,
        ep.embedding_vector.length,
        blob,
        norm,
        digest,
        input.now_iso,
      )
    }
    episodes.push(record)
  }

  const addedFacts: FactVersionRecord[] = []
  const updatedFacts: FactVersionRecord[] = []
  const extendedFacts: FactVersionRecord[] = []
  const invalidatedFactIds: string[] = []
  const noopFactIds: string[] = []
  let incidencesCreated = 0
  let incidencesClosed = 0
  let passagesSuperseded = 0

  const loadActiveFact = (factId: string): FactVersionRecord | undefined => {
    const row = queryOneRow(
      db,
      `SELECT record_json FROM fact_versions
       WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND retention_status = 'active' AND recorded_to IS NULL
       ORDER BY revision DESC LIMIT 1`,
      input.tenant_id,
      input.namespace,
      factId,
    )
    return row === undefined ? undefined : parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
  }

  const isPinned = (fact: FactVersionRecord): boolean => {
    const control = queryOneRow(
      db, 'SELECT pinned FROM fact_controls WHERE tenant_id = ? AND namespace = ? AND fact_id = ?',
      input.tenant_id, input.namespace, fact.fact_id,
    )
    return (control?.['pinned'] ?? Number(fact.mandatory_constraint)) === 1
  }

  const insertNewFact = (params: {
    readonly factId: string
    readonly statement: string
    readonly validFrom: string
    readonly validTo: string | null
    readonly relations: readonly V9RelationTriple[]
    readonly sourceRefs: readonly SourceRef[]
    readonly supersedesIds: readonly string[]
    readonly extendsIds: readonly string[]
    /** Slot of the facts this one disagrees with or replaces. */
    readonly targetSlot?: string | undefined
    /** Current facts this one was recorded as contradicting; it is then stored as disputed until a person decides. */
    readonly contradicts?: readonly string[]
    readonly pinned?: boolean
    readonly embeddingVector?: readonly number[] | undefined
  }): FactVersionRecord => {
    const validFromMs = Date.parse(params.validFrom)
    const normalizedValidTo = params.validTo === null
      ? null
      : (() => {
        const toMs = Date.parse(params.validTo)
        if (!Number.isFinite(toMs)) return null
        return toMs > validFromMs ? params.validTo : new Date(validFromMs + 1).toISOString()
      })()
    const groupedRefs = groupAssertionSourceRefs(params.sourceRefs)
    const primaryTriple = params.relations[0]
    const subjectId = primaryTriple !== undefined && primaryTriple.source.trim().length > 0
      ? primaryTriple.source.trim()
      : 'context'
    const predicate = primaryTriple !== undefined && primaryTriple.relation.trim().length > 0
      ? primaryTriple.relation.trim()
      : 'asserts'
    const propKey = sha256Hex(`${input.namespace}:${params.statement.trim()}:${params.validFrom}`)
    const slotKey = params.targetSlot
      ?? sha256Hex(`${input.namespace}:${normalizeV9EntityKey(subjectId)}:${normalizeV9EntityKey(predicate)}:${params.factId}`)
    const cardinality = params.targetSlot === undefined ? 'multiple' : 'single'
    const epistemicStatus = params.targetSlot === undefined || params.contradicts === undefined ? 'supported' : 'disputed'
    const families = [...new Set(groupedRefs.map(ref => ref.evidence_family_id ?? ref.observation_id))]
    const fact: FactVersionRecord = {
      fact_id: params.factId,
      revision: 1,
      tenant_id: input.tenant_id,
      namespace: input.namespace,
      slot_key: slotKey,
      proposition_key: propKey,
      cardinality,
      subject_id: subjectId,
      predicate,
      value: params.statement,
      qualifiers: params.contradicts === undefined ? {} : { [CONTRADICTS_QUALIFIER]: params.contradicts },
      polarity: 'neutral',
      modality: 'asserted',
      category: 'assertion',
      epistemic_kind: 'reported_fact',
      epistemic_status: epistemicStatus,
      retention_status: 'active',
      statement: params.statement,
      valid_from: params.validFrom,
      valid_to: normalizedValidTo,
      time_precision: 'instant',
      time_basis: 'event_timestamp',
      recorded_from: input.now_iso,
      recorded_to: null,
      source_refs: groupedRefs,
      independent_evidence_families: families,
      fact_confidence: null,
      confidence_kind: 'not_calibrated',
      supersedes_fact_id: params.supersedesIds[0] ?? null,
      supersedes_fact_ids: params.supersedesIds,
      extends_fact_ids: params.extendsIds,
      ...(params.supersedesIds.length > 0 ? { relation_kind: 'updates' as const } : {}),
      ...(params.extendsIds.length > 0 ? { relation_kind: 'extends' as const } : {}),
      is_latest: true,
      memory_kind: 'fact',
      mandatory_constraint: params.pinned === true,
      model_run_id: input.model_run_id ?? null,
      embedding_space_id: spaceId,
    }
    db.prepare(
      `INSERT OR REPLACE INTO fact_versions (
         tenant_id, fact_id, revision, namespace, slot_key, proposition_key, cardinality,
         subject_id, predicate, epistemic_kind, epistemic_status, retention_status, statement,
         valid_from, valid_to, recorded_from, recorded_to, supersedes_fact_id,
         supersedes_fact_ids_json, extends_fact_ids_json, mandatory_constraint,
         embedding_space_id, needs_revalidation, is_latest, relation_kind, polarity, record_json
       ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, 'reported_fact', ?, 'active', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 0, 1, ?, 'neutral', ?)`,
    ).run(
      fact.tenant_id,
      fact.fact_id,
      fact.namespace,
      fact.slot_key,
      fact.proposition_key,
      fact.cardinality,
      fact.subject_id,
      fact.predicate,
      fact.epistemic_status,
      fact.statement,
      fact.valid_from,
      fact.valid_to,
      fact.recorded_from,
      fact.supersedes_fact_id,
      canonicalJson(params.supersedesIds),
      canonicalJson(params.extendsIds),
      fact.mandatory_constraint ? 1 : 0,
      spaceId,
      fact.relation_kind ?? null,
      canonicalJson(fact),
    )
    for (const ref of groupedRefs) {
      affectedSourceIds.add(ref.observation_id)
      if (ref.passage_id !== undefined) affectedSourceIds.add(ref.passage_id)
      db.prepare(
        `INSERT OR IGNORE INTO evidence_edges (
           tenant_id, edge_id, namespace, parent_type, parent_id, child_type, child_id,
           relation, original_source_id, evidence_family_id, created_at
         ) VALUES (?, ?, ?, 'observation', ?, 'fact', ?, 'supports', ?, ?, ?)`,
      ).run(
        input.tenant_id,
        mintId('edge'),
        input.namespace,
        ref.observation_id,
        fact.fact_id,
        ref.original_source_id ?? ref.observation_id,
        ref.evidence_family_id ?? ref.observation_id,
        input.now_iso,
      )
    }
    upsertFactSearchIndexInTx(db, spec, fact)
    if (spaceId !== null && params.embeddingVector !== undefined && params.embeddingVector.length > 0) {
      insertFactEmbeddingInTx(db, spec, fact, spaceId, params.embeddingVector, input.now_iso)
    }
    incidencesCreated += insertIncidencesForFactInTx(db, fact, params.relations)
    incrementPassageRefsInTx(db, input.tenant_id, input.namespace, groupedRefs)
    return fact
  }

  const closeTargets = (
    targetFactIds: readonly string[],
    effectiveBasisIso: string,
    retainedPassageIds: ReadonlySet<string>,
    supersededById: string,
    epistemicStatus: 'invalidated' | 'superseded',
    lostTo?: string,
  ): { readonly closedIds: readonly string[]; readonly effectiveAt: string } => {
    const targets: FactVersionRecord[] = []
    for (const id of targetFactIds) {
      const existing = loadActiveFact(id)
      if (existing !== undefined) targets.push(existing)
    }
    if (targets.length === 0) return { closedIds: [], effectiveAt: effectiveBasisIso }
    let effectiveMs = Date.parse(effectiveBasisIso)
    if (!Number.isFinite(effectiveMs)) effectiveMs = Date.parse(input.now_iso)
    for (const t of targets) {
      const tMs = Date.parse(t.valid_from)
      if (Number.isFinite(tMs) && tMs + 1 > effectiveMs) effectiveMs = tMs + 1
    }
    const effectiveAt = new Date(effectiveMs).toISOString()
    for (const old of targets) {
      const closedFact: FactVersionRecord = {
        ...old,
        valid_to: effectiveAt,
        epistemic_status: epistemicStatus,
        is_latest: false,
        ...(lostTo === undefined ? {} : { qualifiers: { ...old.qualifiers, [LOST_TO_QUALIFIER]: lostTo } }),
      }
      db.prepare(
        `UPDATE fact_versions
         SET valid_to = ?, epistemic_status = ?, is_latest = 0, record_json = ?
         WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
      ).run(effectiveAt, epistemicStatus, canonicalJson(closedFact), input.tenant_id, input.namespace, old.fact_id, old.revision)
      const incRes = db.prepare(
        `UPDATE memory_entity_incidences
         SET valid_to = ?
         WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ? AND valid_to IS NULL`,
      ).run(effectiveAt, input.tenant_id, input.namespace, old.fact_id, old.revision)
      incidencesClosed += Number(incRes.changes)
      for (const ref of old.source_refs) {
        affectedSourceIds.add(ref.observation_id)
        if (ref.passage_id !== undefined) affectedSourceIds.add(ref.passage_id)
      }
      passagesSuperseded += decrementAndMaybeSupersedePassagesInTx(
        db,
        input.tenant_id,
        input.namespace,
        old.source_refs,
        retainedPassageIds,
        effectiveAt,
        supersededById,
      )
    }
    return { closedIds: targets.map(t => t.fact_id), effectiveAt }
  }

  for (const action of input.actions) {
    switch (action.kind) {
      case 'ADD': {
        addedFacts.push(insertNewFact({
          factId: action.fact_id,
          statement: action.statement,
          validFrom: action.valid_from,
          validTo: action.valid_to,
          relations: action.relations,
          sourceRefs: action.source_refs,
          supersedesIds: [],
          extendsIds: [],
          embeddingVector: action.embedding_vector,
        }))
        break
      }
      case 'UPDATE': {
        const targets = action.target_fact_ids.flatMap(id => loadActiveFact(id) ?? [])
        // A target that ended in the meantime, such as one a person decided about, is not replaced: they are asked.
        const replaces = action.replaces_targets === true && targets.every(target => target.valid_to === null
          && target.epistemic_status !== 'superseded' && target.epistemic_status !== 'invalidated')
        const slot = targets[0]?.slot_key
        for (const target of targets.slice(1)) {
          if (target.slot_key === slot) continue
          // A value from another slot does not compete with the first target, only with the new claim.
          const cardinality = !replaces && target.epistemic_status === 'supported' ? 'multiple' : target.cardinality
          db.prepare(
            `UPDATE fact_versions SET slot_key = ?, cardinality = ?, record_json = ?
             WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
          ).run(String(slot), cardinality, canonicalJson({ ...target, slot_key: String(slot), cardinality }),
            input.tenant_id, input.namespace, target.fact_id, target.revision)
        }
        const claim = {
          factId: action.fact_id,
          statement: action.statement,
          validTo: action.valid_to,
          relations: action.relations,
          sourceRefs: action.source_refs,
          extendsIds: [],
          embeddingVector: action.embedding_vector,
          targetSlot: slot,
        }
        if (replaces) {
          const pinned = targets.some(target => isPinned(target))
          const { closedIds, effectiveAt } = closeTargets(
            targets.map(target => target.fact_id),
            action.valid_from,
            new Set(action.source_refs.flatMap(ref => ref.passage_id ?? [])),
            action.fact_id,
            'superseded',
            action.statement,
          )
          updatedFacts.push(insertNewFact({ ...claim, validFrom: effectiveAt, supersedesIds: closedIds, pinned }))
          for (const target of targets) {
            retireDecidedPassagesInTx(
              db, input.tenant_id, input.namespace, target.source_refs, target.fact_id, effectiveAt)
          }
          break
        }
        // The new claim disagrees with its targets. Both stay, in one slot, until a person decides.
        updatedFacts.push(insertNewFact({
          ...claim, validFrom: action.valid_from, supersedesIds: [], contradicts: targets.map(target => target.fact_id),
        }))
        break
      }
      case 'EXTEND': {
        extendedFacts.push(insertNewFact({
          factId: action.fact_id,
          statement: action.statement,
          validFrom: action.valid_from,
          validTo: action.valid_to,
          relations: action.relations,
          sourceRefs: action.source_refs,
          supersedesIds: [],
          extendsIds: [action.target_fact_id],
          embeddingVector: action.embedding_vector,
        }))
        break
      }
      case 'INVALIDATE': {
        const { closedIds } = closeTargets(
          action.target_fact_ids,
          action.effective_at,
          new Set<string>(),
          action.target_fact_ids[0] ?? 'invalidated',
          'invalidated',
        )
        invalidatedFactIds.push(...closedIds)
        break
      }
      case 'NOOP': {
        const target = loadActiveFact(action.target_fact_id)
        if (target === undefined) break
        const existingPassages = new Set(target.source_refs.flatMap(r => (r.passage_id === undefined ? [] : [r.passage_id])))
        const addedGrouped = groupAssertionSourceRefs(action.source_refs)
        const merged = mergeAssertionSourceRefs(target.source_refs, addedGrouped)
        const families = [
          ...new Set([
            ...target.independent_evidence_families,
            ...addedGrouped.map(r => r.evidence_family_id ?? r.observation_id),
          ]),
        ]
        noopFactIds.push(target.fact_id)
        // A repeated claim whose sources add nothing leaves the fact as it is.
        if (canonicalJson(merged) === canonicalJson(target.source_refs)) break
        // A later revision, because a revision cannot cite a source received after it was recorded.
        reviseFactEvidenceInTx(db, spec, target, {
          ...target,
          revision: target.revision + 1,
          recorded_from: new Date(Math.max(Date.parse(input.now_iso), Date.parse(target.recorded_from) + 1)).toISOString(),
          source_refs: merged,
          independent_evidence_families: families,
        })
        const newlyAddedRefs = addedGrouped.filter(r => r.passage_id !== undefined && !existingPassages.has(r.passage_id))
        incrementPassageRefsInTx(db, input.tenant_id, input.namespace, newlyAddedRefs)
        for (const ref of addedGrouped) {
          db.prepare(
            `INSERT OR IGNORE INTO evidence_edges (
               tenant_id, edge_id, namespace, parent_type, parent_id, child_type, child_id,
               relation, original_source_id, evidence_family_id, created_at
             ) VALUES (?, ?, ?, 'observation', ?, 'fact', ?, 'supports', ?, ?, ?)`,
          ).run(
            input.tenant_id,
            mintId('edge'),
            input.namespace,
            ref.observation_id,
            target.fact_id,
            ref.original_source_id ?? ref.observation_id,
            ref.evidence_family_id ?? ref.observation_id,
            input.now_iso,
          )
        }
        break
      }
    }
  }

  const hasMutations = episodes.length > 0 || addedFacts.length > 0 || updatedFacts.length > 0
    || extendedFacts.length > 0 || invalidatedFactIds.length > 0
  const synthesesMarkedDirty = hasMutations
    ? markDependentSynthesesDirtyInTx(db, input.tenant_id, input.namespace, affectedSourceIds, true)
    : 0

  return {
    episodes,
    added_facts: addedFacts,
    updated_facts: updatedFacts,
    extended_facts: extendedFacts,
    invalidated_fact_ids: invalidatedFactIds,
    noop_fact_ids: noopFactIds,
    incidences_created: incidencesCreated,
    incidences_closed: incidencesClosed,
    passages_superseded: passagesSuperseded,
    syntheses_marked_dirty: synthesesMarkedDirty,
  }
}

function loadEmbeddingVectorInTx(
  db: DatabaseSync,
  tenantId: string,
  spaceId: string | undefined,
  granularity: V9MemoryGranularity,
  objectId: string,
  revision: number,
): readonly number[] | undefined {
  if (spaceId === undefined || spaceId.length === 0) return undefined
  let row: Record<string, unknown> | undefined
  if (granularity === 'source_unit') {
    row = queryOneRow(
      db,
      'SELECT vector_blob FROM passage_embeddings WHERE tenant_id = ? AND passage_id = ? AND embedding_space_id = ?',
      tenantId,
      objectId,
      spaceId,
    )
  } else if (granularity === 'episode') {
    row = queryOneRow(
      db,
      'SELECT vector_blob FROM v9_episode_embeddings WHERE tenant_id = ? AND episode_id = ? AND embedding_space_id = ?',
      tenantId,
      objectId,
      spaceId,
    )
  } else if (granularity === 'assertion') {
    row = queryOneRow(
      db,
      `SELECT vector_blob FROM embedding_records
       WHERE tenant_id = ? AND object_kind = 'fact' AND object_id = ? AND revision = ? AND chunk_index = 0 AND embedding_space_id = ?`,
      tenantId,
      objectId,
      revision,
      spaceId,
    )
  } else {
    row = queryOneRow(
      db,
      'SELECT vector_blob FROM v9_synthesis_embeddings WHERE tenant_id = ? AND synthesis_id = ? AND revision = ? AND embedding_space_id = ?',
      tenantId,
      objectId,
      revision,
      spaceId,
    )
  }
  if (row === undefined) return undefined
  const blob = colUint8Array(row['vector_blob'])
  return blob === null ? undefined : (decodeVectorFloat32Blob(blob) ?? undefined)
}

function buildL0Hit(
  db: DatabaseSync,
  row: Record<string, unknown>,
  rawScore: number,
  spaceId: string | undefined,
  preloadedVector?: readonly number[],
): V9UnifiedStorageHit | undefined {
  const passage = parseJsonGuarded(row['record_json'], 'raw_passages.record_json', isRawPassageRecord)
  const validFrom = passage.event_time ?? passage.recorded_at
  const validTo = colNullableString(row['superseded_at'])
  const supersededBy = colNullableString(row['superseded_by_fact_id'])
  const obsRow = queryOneRow(
    db,
    `SELECT content_sha256, original_source_id, evidence_family_id, canonical_content_sha256
     FROM observations WHERE tenant_id = ? AND namespace = ? AND observation_id = ? AND retention_status = 'active'`,
    passage.tenant_id,
    passage.namespace,
    passage.observation_id,
  )
  if (obsRow === undefined) return undefined
  const exactSpan: SourceRef = {
    observation_id: passage.observation_id,
    passage_id: passage.passage_id,
    start: passage.start_code_point,
    end: passage.end_code_point,
    source_content_hash: colString(obsRow['content_sha256']),
    source_coordinate_space: colNullableString(obsRow['canonical_content_sha256']) === null ? 'canonical_v1' : 'literal_v2',
    original_source_id: colString(obsRow['original_source_id']),
    evidence_family_id: colString(obsRow['evidence_family_id']),
  }
  return {
    node_id: `L0:${passage.passage_id}:v1`,
    object_id: passage.passage_id,
    revision: 1,
    tenant_id: passage.tenant_id,
    namespace: passage.namespace,
    granularity: 'source_unit',
    text: passage.text,
    valid_from: validFrom,
    valid_to: validTo,
    recorded_from: passage.recorded_at,
    recorded_to: null,
    session_id: passage.session_id,
    sequence: passage.sequence,
    speaker_id: passage.speaker_id,
    speaker_role: passage.epistemic_role,
    supersedes_ids: [],
    extends_ids: [],
    superseded_by_fact_id: supersededBy,
    support_groups: [[exactSpan]],
    exact_span: exactSpan,
    embedding: preloadedVector ?? loadEmbeddingVectorInTx(db, passage.tenant_id, spaceId, 'source_unit', passage.passage_id, 1),
    raw_score: rawScore,
    rank: 0,
  }
}

function buildL1Hit(
  db: DatabaseSync,
  row: Record<string, unknown>,
  rawScore: number,
  spaceId: string | undefined,
  preloadedVector?: readonly number[],
): V9UnifiedStorageHit {
  const episodeId = colString(row['episode_id'])
  const tenantId = colString(row['tenant_id'])
  const namespace = parseQualifiedNamespace(colString(row['namespace']))
  const groups = parseSupportGroups(row['support_groups_json'])
  return {
    node_id: `L1:${episodeId}:v1`,
    object_id: episodeId,
    revision: 1,
    tenant_id: tenantId,
    namespace,
    granularity: 'episode',
    text: colString(row['narrative_text']),
    valid_from: colString(row['valid_from']),
    valid_to: colNullableString(row['valid_to']),
    recorded_from: colString(row['recorded_from']),
    recorded_to: colNullableString(row['recorded_to']),
    session_id: colString(row['session_id']),
    sequence: colNumber(row['seq_start'], 0),
    supersedes_ids: [],
    extends_ids: [],
    support_groups: groups,
    embedding: preloadedVector ?? loadEmbeddingVectorInTx(db, tenantId, spaceId, 'episode', episodeId, 1),
    raw_score: rawScore,
    rank: 0,
  }
}

function buildL2Hit(
  db: DatabaseSync,
  row: Record<string, unknown>,
  rawScore: number,
  spaceId: string | undefined,
  preloadedVector?: readonly number[],
): V9UnifiedStorageHit | undefined {
  const fact = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
  const supersedesFromCol = parseStringArray(row['supersedes_fact_ids_json'])
  const extendsFromCol = parseStringArray(row['extends_fact_ids_json'])
  const supersedesIds = supersedesFromCol.length > 0
    ? supersedesFromCol
    : (fact.supersedes_fact_ids ?? (fact.supersedes_fact_id !== null ? [fact.supersedes_fact_id] : []))
  const extendsIds = extendsFromCol.length > 0 ? extendsFromCol : (fact.extends_fact_ids ?? [])
  const groups = factSupportGroupsFromRefs(fact.source_refs)
  if (groups.length > 0 && !isSupportGroupAliveInTx(db, fact.tenant_id, fact.namespace, groups).alive) {
    return undefined
  }
  return {
    node_id: `F:${fact.fact_id}:v${String(fact.revision)}`,
    object_id: fact.fact_id,
    revision: fact.revision,
    tenant_id: fact.tenant_id,
    namespace: fact.namespace,
    granularity: 'assertion',
    text: fact.statement,
    valid_from: fact.valid_from,
    valid_to: fact.valid_to,
    recorded_from: fact.recorded_from,
    recorded_to: fact.recorded_to,
    epistemic_kind: fact.epistemic_kind,
    epistemic_status: fact.epistemic_status,
    supersedes_ids: supersedesIds,
    extends_ids: extendsIds,
    support_groups: groups,
    embedding: preloadedVector ?? loadEmbeddingVectorInTx(db, fact.tenant_id, spaceId, 'assertion', fact.fact_id, fact.revision),
    raw_score: rawScore,
    rank: 0,
  }
}

function buildL3Hit(
  db: DatabaseSync,
  row: Record<string, unknown>,
  rawScore: number,
  spaceId: string | undefined,
  preloadedVector?: readonly number[],
): V9UnifiedStorageHit {
  const synthesisId = colString(row['synthesis_id'])
  const revision = colNumber(row['revision'], 1)
  const tenantId = colString(row['tenant_id'])
  const namespace = parseQualifiedNamespace(colString(row['namespace']))
  const groups = parseSupportGroups(row['support_groups_json'])
  return {
    node_id: `L3:${synthesisId}:v${String(revision)}`,
    object_id: synthesisId,
    revision,
    tenant_id: tenantId,
    namespace,
    granularity: 'synthesis',
    text: colString(row['summary_text']),
    valid_from: colString(row['valid_from']),
    valid_to: colNullableString(row['valid_to']),
    recorded_from: colString(row['recorded_from']),
    recorded_to: colNullableString(row['recorded_to']),
    supersedes_ids: [],
    extends_ids: [],
    support_groups: groups,
    embedding: preloadedVector ?? loadEmbeddingVectorInTx(db, tenantId, spaceId, 'synthesis', synthesisId, revision),
    raw_score: rawScore,
    rank: 0,
    trust: parseV9Trust(row['trust']),
  }
}

function isObjectTombstonedInTx(db: DatabaseSync, tenantId: string, namespace: string, ids: readonly string[]): boolean {
  const unique = [...new Set([namespace, ...ids])]
  const ph = sqlPlaceholders(unique.length)
  return queryOneRow(
    db,
    `SELECT 1 FROM tombstones WHERE tenant_id = ? AND target_id IN (${ph}) LIMIT 1`,
    tenantId,
    ...unique,
  ) !== undefined
}

/** Tenant and requested times that decide whether a stored row is visible. */
type V9RowWindow = Pick<V9UnifiedTemporalSearchInput, 'tenant_id' | 'temporal_window' | 'recorded_time_cutoff'>

/** Valid-from of a passage that is neither tombstoned nor outside the window, else `undefined`. */
function visiblePassageValidFromInTx(
  db: DatabaseSync,
  window: V9RowWindow,
  row: Record<string, unknown>,
  namespace: string,
  passageId: string,
): string | undefined {
  if (isObjectTombstonedInTx(db, window.tenant_id, namespace, [colString(row['observation_id']), passageId])) return undefined
  const validFrom = colNullableString(row['event_time']) ?? colString(row['recorded_at'])
  const validTo = colNullableString(row['superseded_at'])
  return isV9BitemporallyEligible(validFrom, validTo, colString(row['recorded_at']), null, window.temporal_window, window.recorded_time_cutoff)
    ? validFrom
    : undefined
}

/** Whether a bitemporal version row is neither tombstoned (itself or any of `ids`) nor outside the window. */
function isVersionRowVisibleInTx(
  db: DatabaseSync,
  window: V9RowWindow,
  row: Record<string, unknown>,
  namespace: string,
  ids: readonly string[],
): boolean {
  if (isObjectTombstonedInTx(db, window.tenant_id, namespace, ids)) return false
  return isV9BitemporallyEligible(
    colString(row['valid_from']),
    colNullableString(row['valid_to']),
    colString(row['recorded_from']),
    colNullableString(row['recorded_to']),
    window.temporal_window,
    window.recorded_time_cutoff,
  )
}

/** Whether an episode or synthesis row records no support groups or still has a live one. */
function hasLiveSupportInTx(
  db: DatabaseSync,
  tenantId: string,
  namespace: QualifiedNamespace,
  row: Record<string, unknown>,
): boolean {
  const groups = parseSupportGroups(row['support_groups_json'])
  return groups.length === 0 || isSupportGroupAliveInTx(db, tenantId, namespace, groups).alive
}

/** {@link isVersionRowVisibleInTx} plus live support, for episode and synthesis rows. */
function isSupportedRowVisibleInTx(
  db: DatabaseSync,
  window: V9RowWindow,
  row: Record<string, unknown>,
  namespace: QualifiedNamespace,
): boolean {
  return isVersionRowVisibleInTx(db, window, row, namespace, [])
    && hasLiveSupportInTx(db, window.tenant_id, namespace, row)
}

/** Whether a search may return this `v9_episodes` row. */
function isEpisodeCandidateInTx(
  db: DatabaseSync,
  window: V9RowWindow,
  excluded: ReadonlySet<string>,
  row: Record<string, unknown>,
): boolean {
  if (excluded.has(`L1:${colString(row['episode_id'])}:v1`)) return false
  return isSupportedRowVisibleInTx(db, window, row, parseQualifiedNamespace(colString(row['namespace'])))
}

/** Whether a search may return this `v9_syntheses` row. */
function isSynthesisCandidateInTx(
  db: DatabaseSync,
  window: V9RowWindow,
  excluded: ReadonlySet<string>,
  row: Record<string, unknown>,
): boolean {
  if (excluded.has(`L3:${colString(row['synthesis_id'])}:v${String(colNumber(row['revision'], 1))}`)) return false
  return isSupportedRowVisibleInTx(db, window, row, parseQualifiedNamespace(colString(row['namespace'])))
}

/** Whether a search may return this `fact_versions` row. */
function isAssertionCandidateInTx(
  db: DatabaseSync,
  window: V9RowWindow,
  excluded: ReadonlySet<string>,
  row: Record<string, unknown>,
): boolean {
  const factId = colString(row['fact_id'])
  if (excluded.has(`F:${factId}:v${String(colNumber(row['revision'], 1))}`)) return false
  return isVersionRowVisibleInTx(db, window, row, colString(row['namespace']), [factId])
}

/** Cosine score and decoded vector of a row's `vector_blob`, or `undefined` when it cannot be scored. */
function scoreVectorRow(
  spec: ResolvedEmbeddedMemorySpec,
  queryVector: readonly number[],
  queryNorm: number,
  row: Record<string, unknown>,
) {
  const blob = colUint8Array(row['vector_blob'])
  // A vector with a non-finite component would score NaN and leave the ranking order undefined.
  const vec = blob && decodeVectorFloat32Blob(blob)
  if (!blob || !vec) return undefined
  const score = cosineSimilarityBlob(blob, queryVector, queryNorm, spec.vectorGuard)
  if (score === null) return undefined
  return { score, vec }
}

function finalizeRankedHits(hits: V9UnifiedStorageHit[], limit: number): readonly V9UnifiedStorageHit[] {
  hits.sort((a, b) => (b.raw_score - a.raw_score) || (a.node_id < b.node_id ? -1 : a.node_id > b.node_id ? 1 : 0))
  return hits.slice(0, limit).map((hit, idx) => ({ ...hit, rank: idx + 1 }))
}

/**
 * Execute space-isolated exact Float32 dense search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records.
 * @param db - Open SQLite handle.
 * @param spec - Resolved embedded storage configuration.
 * @param input - Query vector, embedding space, authorized namespaces, temporal window, and limit.
 * @returns Homogeneous ranked multi-scale hits satisfying eligibility predicate `E`.
 */
export function searchUnifiedDenseInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: V9UnifiedDenseSearchInput,
): readonly V9UnifiedStorageHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const qNorm = validateAndNormVector(input.query_vector, input.embedding_space_id, spec.vectorGuard)
  assertRegisteredSpaceDimensionInTx(db, input.tenant_id, input.embedding_space_id, input.query_vector.length)
  const granularities = new Set(input.granularities ?? ALL_GRANULARITIES)
  const excluded = new Set(input.exclude_node_ids ?? [])
  const nsPh = sqlPlaceholders(input.namespaces.length)
  const hits: V9UnifiedStorageHit[] = []

  if (granularities.has('source_unit')) {
    const rows = queryAllRows(
      db,
      `SELECT rp.passage_id, rp.namespace, rp.observation_id, rp.event_time, rp.recorded_at,
              rp.superseded_at, rp.superseded_by_fact_id, rp.record_json, pe.vector_blob, pe.l2_norm
       FROM passage_embeddings pe
       JOIN raw_passages rp ON rp.tenant_id = pe.tenant_id AND rp.namespace = pe.namespace AND rp.passage_id = pe.passage_id
       WHERE pe.tenant_id = ? AND pe.embedding_space_id = ? AND pe.namespace IN (${nsPh})
         AND pe.dimensions = ? AND rp.source_atom = 1 AND rp.retention_status = 'active'
         AND NOT EXISTS (SELECT 1 FROM layer0_tombstones lt WHERE lt.tenant_id = rp.tenant_id AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id)`,
      input.tenant_id,
      input.embedding_space_id,
      ...input.namespaces,
      input.query_vector.length,
    )
    for (const row of rows) {
      const passageId = colString(row['passage_id'])
      const nodeId = `L0:${passageId}:v1`
      if (excluded.has(nodeId)) continue
      const ns = colString(row['namespace'])
      if (visiblePassageValidFromInTx(db, input, row, ns, passageId) === undefined) continue
      const scored = scoreVectorRow(spec, input.query_vector, qNorm, row)
      if (scored === undefined) continue
      const hit = buildL0Hit(db, row, scored.score, input.embedding_space_id, scored.vec)
      if (hit !== undefined) hits.push(hit)
    }
  }

  if (granularities.has('episode')) {
    const rows = queryAllRows(
      db,
      `SELECT e.*, ee.vector_blob, ee.l2_norm
       FROM v9_episode_embeddings ee
       JOIN v9_episodes e ON e.tenant_id = ee.tenant_id AND e.episode_id = ee.episode_id
       WHERE ee.tenant_id = ? AND ee.embedding_space_id = ? AND ee.namespace IN (${nsPh})
         AND ee.dimensions = ? AND e.retention_status = 'active'
         AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = e.tenant_id AND vt.target_type = 'v9_episode' AND vt.target_id = e.episode_id)`,
      input.tenant_id,
      input.embedding_space_id,
      ...input.namespaces,
      input.query_vector.length,
    )
    for (const row of rows) {
      if (!isEpisodeCandidateInTx(db, input, excluded, row)) continue
      const scored = scoreVectorRow(spec, input.query_vector, qNorm, row)
      if (scored === undefined) continue
      hits.push(buildL1Hit(db, row, scored.score, input.embedding_space_id, scored.vec))
    }
  }

  if (granularities.has('assertion')) {
    const rows = queryAllRows(
      db,
      `SELECT f.fact_id, f.revision, f.namespace, f.valid_from, f.valid_to, f.recorded_from, f.recorded_to,
              f.supersedes_fact_ids_json, f.extends_fact_ids_json, f.record_json, er.vector_blob, er.l2_norm
       FROM embedding_records er
       JOIN fact_versions f ON f.tenant_id = er.tenant_id AND f.fact_id = er.object_id AND f.revision = er.revision
       WHERE er.tenant_id = ? AND er.object_kind = 'fact' AND er.chunk_index = 0
         AND er.embedding_space_id = ? AND er.namespace IN (${nsPh}) AND er.dimensions = ?
         AND f.retention_status = 'active' AND f.epistemic_status <> 'invalidated'`,
      input.tenant_id,
      input.embedding_space_id,
      ...input.namespaces,
      input.query_vector.length,
    )
    for (const row of rows) {
      if (!isAssertionCandidateInTx(db, input, excluded, row)) continue
      const scored = scoreVectorRow(spec, input.query_vector, qNorm, row)
      if (scored === undefined) continue
      const hit = buildL2Hit(db, row, scored.score, input.embedding_space_id, scored.vec)
      if (hit !== undefined) hits.push(hit)
    }
  }

  if (granularities.has('synthesis')) {
    const rows = queryAllRows(
      db,
      `SELECT s.*, se.vector_blob, se.l2_norm
       FROM v9_synthesis_embeddings se
       JOIN v9_syntheses s ON s.tenant_id = se.tenant_id AND s.synthesis_id = se.synthesis_id AND s.revision = se.revision
       WHERE se.tenant_id = ? AND se.embedding_space_id = ? AND se.namespace IN (${nsPh})
         AND se.dimensions = ? AND s.retention_status = 'active' AND s.is_latest = 1 AND s.dirty = 0
         AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = s.tenant_id AND vt.target_type = 'v9_synthesis' AND vt.target_id = s.synthesis_id AND (vt.target_revision IS NULL OR vt.target_revision = s.revision))`,
      input.tenant_id,
      input.embedding_space_id,
      ...input.namespaces,
      input.query_vector.length,
    )
    for (const row of rows) {
      if (!isSynthesisCandidateInTx(db, input, excluded, row)) continue
      const scored = scoreVectorRow(spec, input.query_vector, qNorm, row)
      if (scored === undefined) continue
      hits.push(buildL3Hit(db, row, scored.score, input.embedding_space_id, scored.vec))
    }
  }

  return finalizeRankedHits(hits, input.limit)
}

/**
 * Execute multilingual CJK + code FTS5 BM25 search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records.
 * @param db - Open SQLite handle.
 * @param spec - Resolved embedded storage configuration.
 * @param input - Query string, authorized namespaces, temporal window, and limit.
 * @returns Homogeneous ranked multi-scale hits satisfying eligibility predicate `E`.
 */
export function searchUnifiedBm25InTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: V9UnifiedBm25SearchInput,
): readonly V9UnifiedStorageHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const matchQuery = buildSafeFts5MatchQuery(input.query, spec.ftsTokenizer)
  if (matchQuery === null) return []
  const granularities = new Set(input.granularities ?? ALL_GRANULARITIES)
  const excluded = new Set(input.exclude_node_ids ?? [])
  const nsPh = sqlPlaceholders(input.namespaces.length)
  const perScaleLimit = Math.max(input.limit * 2, 32)
  const hits: V9UnifiedStorageHit[] = []

  if (granularities.has('source_unit')) {
    const scopeTokens = input.namespaces.map(ns => passageScopeToken(input.tenant_id, ns))
    const scopeExpr = scopeTokens.map(tok => `source_scope:${tok}`).join(' OR ')
    const scopedMatch = `(${scopeExpr}) AND (${matchQuery})`
    const rows = queryAllRows(
      db,
      `SELECT rp.passage_id, rp.namespace, rp.observation_id, rp.event_time, rp.recorded_at,
              rp.superseded_at, rp.superseded_by_fact_id, rp.record_json, (-bm25(passages_fts)) AS score
       FROM passages_fts
       CROSS JOIN raw_passages rp ON rp.tenant_id = passages_fts.tenant_id AND rp.passage_id = passages_fts.passage_id
       WHERE passages_fts MATCH ? AND rp.tenant_id = ? AND rp.namespace IN (${nsPh})
         AND rp.source_atom = 1 AND rp.retention_status = 'active'
         AND NOT EXISTS (SELECT 1 FROM layer0_tombstones lt WHERE lt.tenant_id = rp.tenant_id AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id)
       ORDER BY score DESC LIMIT ?`,
      scopedMatch,
      input.tenant_id,
      ...input.namespaces,
      perScaleLimit,
    )
    for (const row of rows) {
      const passageId = colString(row['passage_id'])
      if (excluded.has(`L0:${passageId}:v1`)) continue
      const ns = colString(row['namespace'])
      if (visiblePassageValidFromInTx(db, input, row, ns, passageId) === undefined) continue
      const hit = buildL0Hit(db, row, Math.max(0.0001, colNumber(row['score'], 0)), input.embedding_space_id)
      if (hit !== undefined) hits.push(hit)
    }
  }

  if (granularities.has('episode')) {
    const scopeTokens = input.namespaces.map(ns => passageScopeToken(input.tenant_id, ns))
    const scopeExpr = scopeTokens.map(tok => `scope_token:${tok}`).join(' OR ')
    const scopedMatch = `(${scopeExpr}) AND (${matchQuery})`
    const rows = queryAllRows(
      db,
      `SELECT e.*, (-bm25(v9_episodes_fts)) AS score
       FROM v9_episodes_fts
       CROSS JOIN v9_episodes e ON e.tenant_id = v9_episodes_fts.tenant_id AND e.episode_id = v9_episodes_fts.episode_id
       WHERE v9_episodes_fts MATCH ? AND e.tenant_id = ? AND e.namespace IN (${nsPh}) AND e.retention_status = 'active'
         AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = e.tenant_id AND vt.target_type = 'v9_episode' AND vt.target_id = e.episode_id)
       ORDER BY score DESC LIMIT ?`,
      scopedMatch,
      input.tenant_id,
      ...input.namespaces,
      perScaleLimit,
    )
    for (const row of rows) {
      if (!isEpisodeCandidateInTx(db, input, excluded, row)) continue
      hits.push(buildL1Hit(db, row, Math.max(0.0001, colNumber(row['score'], 0)), input.embedding_space_id))
    }
  }

  if (granularities.has('assertion')) {
    const rows = queryAllRows(
      db,
      `SELECT f.fact_id, f.revision, f.namespace, f.valid_from, f.valid_to, f.recorded_from, f.recorded_to,
              f.supersedes_fact_ids_json, f.extends_fact_ids_json, f.record_json, (-bm25(memory_fts)) AS score
       FROM memory_fts
       CROSS JOIN fact_versions f ON f.tenant_id = memory_fts.tenant_id AND f.fact_id = memory_fts.object_id AND f.revision = CAST(memory_fts.revision AS INTEGER)
       WHERE memory_fts MATCH ? AND memory_fts.object_kind = 'fact'
         AND memory_fts.tenant_id = ? AND memory_fts.namespace IN (${nsPh})
         AND f.tenant_id = ? AND f.namespace IN (${nsPh})
         AND f.retention_status = 'active' AND f.epistemic_status <> 'invalidated'
       ORDER BY score DESC LIMIT ?`,
      matchQuery,
      input.tenant_id,
      ...input.namespaces,
      input.tenant_id,
      ...input.namespaces,
      perScaleLimit,
    )
    for (const row of rows) {
      if (!isAssertionCandidateInTx(db, input, excluded, row)) continue
      const hit = buildL2Hit(db, row, Math.max(0.0001, colNumber(row['score'], 0)), input.embedding_space_id)
      if (hit !== undefined) hits.push(hit)
    }
  }

  if (granularities.has('synthesis')) {
    const scopeTokens = input.namespaces.map(ns => passageScopeToken(input.tenant_id, ns))
    const scopeExpr = scopeTokens.map(tok => `scope_token:${tok}`).join(' OR ')
    const scopedMatch = `(${scopeExpr}) AND (${matchQuery})`
    const rows = queryAllRows(
      db,
      `SELECT s.*, (-bm25(v9_syntheses_fts)) AS score
       FROM v9_syntheses_fts
       CROSS JOIN v9_syntheses s ON s.tenant_id = v9_syntheses_fts.tenant_id AND s.synthesis_id = v9_syntheses_fts.synthesis_id AND s.revision = v9_syntheses_fts.revision
       WHERE v9_syntheses_fts MATCH ? AND s.tenant_id = ? AND s.namespace IN (${nsPh})
         AND s.retention_status = 'active' AND s.is_latest = 1 AND s.dirty = 0
         AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = s.tenant_id AND vt.target_type = 'v9_synthesis' AND vt.target_id = s.synthesis_id AND (vt.target_revision IS NULL OR vt.target_revision = s.revision))
       ORDER BY score DESC LIMIT ?`,
      scopedMatch,
      input.tenant_id,
      ...input.namespaces,
      perScaleLimit,
    )
    for (const row of rows) {
      if (!isSynthesisCandidateInTx(db, input, excluded, row)) continue
      hits.push(buildL3Hit(db, row, Math.max(0.0001, colNumber(row['score'], 0)), input.embedding_space_id))
    }
  }

  return finalizeRankedHits(hits, input.limit)
}

/**
 * Execute first-class temporal interval overlap search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records.
 * @param db - Open SQLite handle.
 * @param input - Authorized namespaces, bounded temporal window, recorded cutoff, and limit.
 * @returns Homogeneous hits overlapping `temporal_window`, ordered by recency within the interval.
 */
export function searchUnifiedTemporalInTx(
  db: DatabaseSync,
  input: V9UnifiedTemporalSearchInput,
): readonly V9UnifiedStorageHit[] {
  if (input.namespaces.length === 0 || input.limit <= 0) return []
  const granularities = new Set(input.granularities ?? ALL_GRANULARITIES)
  const excluded = new Set(input.exclude_node_ids ?? [])
  const nsPh = sqlPlaceholders(input.namespaces.length)
  const hits: V9UnifiedStorageHit[] = []

  const temporalScore = (validFrom: string): number => {
    const ms = Date.parse(validFrom)
    return Number.isFinite(ms) ? ms / 1e13 : 0
  }

  if (granularities.has('source_unit')) {
    const rows = queryAllRows(
      db,
      `SELECT passage_id, namespace, observation_id, event_time, recorded_at,
              superseded_at, superseded_by_fact_id, record_json
       FROM raw_passages
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND source_atom = 1 AND retention_status = 'active'
         AND NOT EXISTS (SELECT 1 FROM layer0_tombstones lt WHERE lt.tenant_id = raw_passages.tenant_id AND lt.target_type = 'passage' AND lt.target_id = raw_passages.passage_id)`,
      input.tenant_id,
      ...input.namespaces,
    )
    for (const row of rows) {
      const passageId = colString(row['passage_id'])
      if (excluded.has(`L0:${passageId}:v1`)) continue
      const ns = colString(row['namespace'])
      const validFrom = visiblePassageValidFromInTx(db, input, row, ns, passageId)
      if (validFrom === undefined) continue
      const hit = buildL0Hit(db, row, temporalScore(validFrom), input.embedding_space_id)
      if (hit !== undefined) hits.push(hit)
    }
  }

  if (granularities.has('episode')) {
    const rows = queryAllRows(
      db,
      `SELECT * FROM v9_episodes
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND retention_status = 'active'
         AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = v9_episodes.tenant_id AND vt.target_type = 'v9_episode' AND vt.target_id = v9_episodes.episode_id)`,
      input.tenant_id,
      ...input.namespaces,
    )
    for (const row of rows) {
      if (!isEpisodeCandidateInTx(db, input, excluded, row)) continue
      const validFrom = colString(row['valid_from'])
      hits.push(buildL1Hit(db, row, temporalScore(validFrom), input.embedding_space_id))
    }
  }

  if (granularities.has('assertion')) {
    const rows = queryAllRows(
      db,
      `SELECT fact_id, revision, namespace, valid_from, valid_to, recorded_from, recorded_to,
              supersedes_fact_ids_json, extends_fact_ids_json, record_json
       FROM fact_versions
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND retention_status = 'active' AND epistemic_status <> 'invalidated'`,
      input.tenant_id,
      ...input.namespaces,
    )
    for (const row of rows) {
      if (!isAssertionCandidateInTx(db, input, excluded, row)) continue
      const validFrom = colString(row['valid_from'])
      const hit = buildL2Hit(db, row, temporalScore(validFrom), input.embedding_space_id)
      if (hit !== undefined) hits.push(hit)
    }
  }

  if (granularities.has('synthesis')) {
    const rows = queryAllRows(
      db,
      `SELECT * FROM v9_syntheses
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND retention_status = 'active' AND is_latest = 1 AND dirty = 0
         AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = v9_syntheses.tenant_id AND vt.target_type = 'v9_synthesis' AND vt.target_id = v9_syntheses.synthesis_id AND (vt.target_revision IS NULL OR vt.target_revision = v9_syntheses.revision))`,
      input.tenant_id,
      ...input.namespaces,
    )
    for (const row of rows) {
      if (!isSynthesisCandidateInTx(db, input, excluded, row)) continue
      const validFrom = colString(row['valid_from'])
      hits.push(buildL3Hit(db, row, temporalScore(validFrom), input.embedding_space_id))
    }
  }

  return finalizeRankedHits(hits, input.limit)
}

/**
 * Symmetric bidirectional entity-incidence lookup across `endpoint_role IN ('source', 'target')`.
 * Enforces `E(x, A, T_q, t_r)` and returns paired L2 assertions with peer entities and unit vectors.
 * @param db - Open SQLite handle.
 * @param input - Tenant, authorized scopes, normalized entity keys, temporal window, and limit.
 * @returns Eligible incidence matches ready for Boltzmann Softmax PPR and Phase 2 reconciliation.
 */
export function listEligibleIncidencesByEntitiesInTx(
  db: DatabaseSync,
  input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly entity_norms: readonly string[]
    readonly temporal_window: V9TemporalWindow
    readonly recorded_time_cutoff: string
    readonly embedding_space_id?: string | undefined
    readonly limit: number
  },
): readonly V9EligibleIncidenceMatch[] {
  const norms = [...new Set(input.entity_norms.map(normalizeV9EntityKey).filter(k => k.length > 0))]
  if (input.namespaces.length === 0 || norms.length === 0 || input.limit <= 0) return []
  const nsPh = sqlPlaceholders(input.namespaces.length)
  const entPh = sqlPlaceholders(norms.length)
  const incRows = queryAllRows(
    db,
    `SELECT * FROM memory_entity_incidences
     WHERE tenant_id = ? AND namespace IN (${nsPh}) AND entity_norm IN (${entPh})
       AND retention_status = 'active'
     ORDER BY valid_from DESC, fact_version_id ASC`,
    input.tenant_id,
    ...input.namespaces,
    ...norms,
  )

  const assertionCache = new Map<string, V9UnifiedStorageHit | null>()
  const peerCache = new Map<string, readonly { readonly entity_norm: string; readonly entity_display: string }[]>()
  const out: V9EligibleIncidenceMatch[] = []

  for (const row of incRows) {
    if (out.length >= input.limit) break
    const ns = parseQualifiedNamespace(colString(row['namespace']))
    const factId = colString(row['fact_id'])
    const rev = colNumber(row['revision'], 1)
    const factVersionId = colString(row['fact_version_id'])
    if (isObjectTombstonedInTx(db, input.tenant_id, ns, [factId])) continue
    const validFrom = colString(row['valid_from'])
    const validTo = colNullableString(row['valid_to'])
    const recordedFrom = colString(row['recorded_from'])
    const recordedTo = colNullableString(row['recorded_to'])
    if (!isV9BitemporallyEligible(validFrom, validTo, recordedFrom, recordedTo, input.temporal_window, input.recorded_time_cutoff)) continue

    let assertion = assertionCache.get(factVersionId)
    if (assertion === undefined) {
      const fRow = queryOneRow(
        db,
        `SELECT fact_id, revision, namespace, valid_from, valid_to, recorded_from, recorded_to,
                supersedes_fact_ids_json, extends_fact_ids_json, record_json
         FROM fact_versions
         WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?
           AND retention_status = 'active' AND epistemic_status <> 'invalidated'`,
        input.tenant_id,
        ns,
        factId,
        rev,
      )
      const built = fRow === undefined ? undefined : buildL2Hit(db, fRow, 1, input.embedding_space_id)
      assertion = built !== undefined && isV9BitemporallyEligible(
        built.valid_from, built.valid_to, built.recorded_from, built.recorded_to,
        input.temporal_window, input.recorded_time_cutoff,
      ) ? built : null
      assertionCache.set(factVersionId, assertion)
    }
    if (assertion === null) continue

    let peers = peerCache.get(factVersionId)
    if (peers === undefined) {
      const pRows = queryAllRows(
        db,
        `SELECT DISTINCT entity_norm, entity_display FROM memory_entity_incidences
         WHERE tenant_id = ? AND namespace = ? AND fact_version_id = ? AND retention_status = 'active'`,
        input.tenant_id,
        ns,
        factVersionId,
      )
      peers = pRows.map(p => ({ entity_norm: colString(p['entity_norm']), entity_display: colString(p['entity_display']) }))
      peerCache.set(factVersionId, peers)
    }

    const roleRaw = colString(row['endpoint_role'])
    const incidence: V9EntityIncidenceRecord = {
      tenant_id: input.tenant_id,
      namespace: ns,
      entity_norm: colString(row['entity_norm']),
      entity_display: colString(row['entity_display']),
      fact_version_id: factVersionId,
      fact_id: factId,
      revision: rev,
      relation_label: colString(row['relation_label']),
      endpoint_role: roleRaw === 'target' ? 'target' : 'source',
      valid_from: validFrom,
      valid_to: validTo,
      recorded_from: recordedFrom,
      recorded_to: recordedTo,
      retention_status: parseRetentionStatus(row['retention_status']),
    }
    out.push({ incidence, assertion, peer_entities: peers })
  }

  return out
}

/**
 * Hydrate active `L1` episodes, active `L2` assertions, active `memory_entity_incidences`, and
 * current `v9_syntheses` for Phase 3 threshold-free topological community consolidation.
 * @param db - Open SQLite handle.
 * @param tenantId - Tenant identifier.
 * @param namespace - Target qualified namespace.
 * @returns Scope graph snapshot for community detection and sleep-time synthesis.
 */
export function listActiveGraphForConsolidationInTx(
  db: DatabaseSync,
  tenantId: string,
  namespace: QualifiedNamespace,
): V9ActiveConsolidationGraph {
  const scopeRow = queryOneRow(
    db,
    'SELECT next_log_position FROM scope_state WHERE tenant_id = ? AND namespace = ?',
    tenantId,
    namespace,
  )
  const logPosition = scopeRow === undefined ? 0 : colNumber(scopeRow['next_log_position'], 0)

  const epRows = queryAllRows(
    db,
    `SELECT * FROM v9_episodes
     WHERE tenant_id = ? AND namespace = ? AND retention_status = 'active' AND valid_to IS NULL
       AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = v9_episodes.tenant_id AND vt.target_type = 'v9_episode' AND vt.target_id = v9_episodes.episode_id)
     ORDER BY valid_from ASC, seq_start ASC`,
    tenantId,
    namespace,
  )
  const episodes: V9EpisodeRecord[] = []
  for (const row of epRows) {
    const groups = parseSupportGroups(row['support_groups_json'])
    if (groups.length > 0 && !isSupportGroupAliveInTx(db, tenantId, namespace, groups).alive) continue
    episodes.push({
      episode_id: colString(row['episode_id']),
      tenant_id: tenantId,
      namespace,
      session_id: colString(row['session_id']),
      seq_start: colNumber(row['seq_start'], 0),
      seq_end: colNumber(row['seq_end'], 0),
      valid_from: colString(row['valid_from']),
      valid_to: colNullableString(row['valid_to']),
      recorded_from: colString(row['recorded_from']),
      recorded_to: colNullableString(row['recorded_to']),
      narrative_text: colString(row['narrative_text']),
      support_groups: groups,
      community_key: colNullableString(row['community_key']),
      retention_status: parseRetentionStatus(row['retention_status']),
      content_sha256: colString(row['content_sha256']),
      trust: resolveObservationTrustInTx(db, tenantId, namespace, groups),
    })
  }

  const factRows = queryAllRows(
    db,
    `SELECT record_json FROM fact_versions
     WHERE tenant_id = ? AND namespace = ? AND retention_status = 'active'
       AND recorded_to IS NULL AND valid_to IS NULL AND epistemic_status NOT IN ('invalidated', 'superseded')
     ORDER BY valid_from ASC, fact_id ASC`,
    tenantId,
    namespace,
  )
  const facts: FactVersionRecord[] = []
  const factTrust: Record<string, V9TrustLevel> = {}
  for (const row of factRows) {
    const fact = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
    if (isObjectTombstonedInTx(db, tenantId, namespace, [fact.fact_id])) continue
    const refIds = fact.source_refs.flatMap(ref => (
      ref.original_source_id === undefined
        ? [ref.observation_id]
        : [ref.observation_id, ref.original_source_id]
    ))
    if (refIds.length > 0 && isObjectTombstonedInTx(db, tenantId, namespace, refIds)) continue
    facts.push(fact)
    factTrust[`${fact.fact_id}:v${String(fact.revision)}`] = resolveObservationTrustInTx(
      db,
      tenantId,
      namespace,
      fact.source_refs.length > 0 ? [fact.source_refs] : [],
    )
  }

  const incRows = queryAllRows(
    db,
    `SELECT * FROM memory_entity_incidences
     WHERE tenant_id = ? AND namespace = ? AND retention_status = 'active' AND valid_to IS NULL AND recorded_to IS NULL`,
    tenantId,
    namespace,
  )
  const incidences: V9EntityIncidenceRecord[] = incRows.map(row => ({
    tenant_id: tenantId,
    namespace,
    entity_norm: colString(row['entity_norm']),
    entity_display: colString(row['entity_display']),
    fact_version_id: colString(row['fact_version_id']),
    fact_id: colString(row['fact_id']),
    revision: colNumber(row['revision'], 1),
    relation_label: colString(row['relation_label']),
    endpoint_role: colString(row['endpoint_role']) === 'target' ? 'target' : 'source',
    valid_from: colString(row['valid_from']),
    valid_to: colNullableString(row['valid_to']),
    recorded_from: colString(row['recorded_from']),
    recorded_to: colNullableString(row['recorded_to']),
    retention_status: parseRetentionStatus(row['retention_status']),
  }))

  const existingSyntheses = listV9SynthesesInTx(db, tenantId, [namespace])
  return {
    tenant_id: tenantId,
    namespace,
    log_position: logPosition,
    episodes,
    facts,
    fact_trust: factTrust,
    incidences,
    existing_syntheses: existingSyntheses,
  }
}

/**
 * List active latest L3 `v9_syntheses` across authorized namespaces.
 * @param db - Open SQLite handle.
 * @param tenantId - Tenant identifier.
 * @param namespaces - Authorized namespaces.
 * @param communityKey - Optional filter on `community_key`.
 * @param dirtyOnly - When true, return only syntheses flagged `dirty = 1`.
 * @returns Active latest L3 synthesis records.
 */
export function listV9SynthesesInTx(
  db: DatabaseSync,
  tenantId: string,
  namespaces: readonly QualifiedNamespace[],
  communityKey?: string,
  dirtyOnly?: boolean,
): readonly V9SynthesisRecord[] {
  if (namespaces.length === 0) return []
  const nsPh = sqlPlaceholders(namespaces.length)
  const clauses = [
    'tenant_id = ?',
    `namespace IN (${nsPh})`,
    "retention_status = 'active'",
    'is_latest = 1',
    "NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = v9_syntheses.tenant_id AND vt.target_type = 'v9_synthesis' AND vt.target_id = v9_syntheses.synthesis_id AND (vt.target_revision IS NULL OR vt.target_revision = v9_syntheses.revision))",
  ]
  const params: SQLInputValue[] = [tenantId, ...namespaces]
  if (communityKey !== undefined) {
    clauses.push('community_key = ?')
    params.push(communityKey)
  }
  if (dirtyOnly === true) {
    clauses.push('dirty = 1')
  }
  const rows = queryAllRows(
    db,
    `SELECT * FROM v9_syntheses WHERE ${clauses.join(' AND ')} ORDER BY recorded_from DESC, synthesis_id ASC`,
    ...params,
  )
  return rows.map(row => ({
    synthesis_id: colString(row['synthesis_id']),
    tenant_id: tenantId,
    namespace: parseQualifiedNamespace(colString(row['namespace'])),
    community_key: colString(row['community_key']),
    revision: colNumber(row['revision'], 1),
    valid_from: colString(row['valid_from']),
    valid_to: colNullableString(row['valid_to']),
    recorded_from: colString(row['recorded_from']),
    recorded_to: colNullableString(row['recorded_to']),
    covered_log_position: colNumber(row['covered_log_position'], 0),
    summary_text: colString(row['summary_text']),
    support_groups: parseSupportGroups(row['support_groups_json']),
    dirty: colNumber(row['dirty'], 0) === 1,
    retention_status: parseRetentionStatus(row['retention_status']),
    trust: parseV9Trust(row['trust']),
  }))
}

/**
 * Commit a new revision of an L3 community synthesis or scope rolling summary in SQLite.
 * Closes the prior latest revision's `recorded_to` non-destructively and indexes FTS5 + embedding.
 * @param db - Open SQLite handle inside an active `BEGIN IMMEDIATE` transaction.
 * @param spec - Resolved embedded storage configuration.
 * @param input - Synthesis text, support groups, optional embedding, and scope fence.
 * @returns Newly committed latest {@link V9SynthesisRecord}.
 */
export function upsertV9SynthesisInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  input: V9UpsertSynthesisInput,
): V9SynthesisRecord {
  const scopeRow = queryOneRow(
    db,
    'SELECT deletion_epoch, acl_version FROM scope_state WHERE tenant_id = ? AND namespace = ?',
    input.tenant_id,
    input.namespace,
  )
  const { currentEpoch, currentAcl } = scopeFenceOf(scopeRow)
  if (currentEpoch !== input.expected_scope_epoch) {
    throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Scope deletion epoch changed during L3 synthesis commit')
  }
  if (input.expected_acl_version !== undefined && currentAcl !== input.expected_acl_version) {
    throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Scope ACL version changed during L3 synthesis commit')
  }

  const prev = queryOneRow(
    db,
    `SELECT synthesis_id, revision FROM v9_syntheses
     WHERE tenant_id = ? AND namespace = ? AND community_key = ? AND is_latest = 1 AND retention_status = 'active'
     ORDER BY revision DESC LIMIT 1`,
    input.tenant_id,
    input.namespace,
    input.community_key,
  )
  const synthesisId = prev === undefined ? input.synthesis_id : colString(prev['synthesis_id'])
  const maxRevRow = prev !== undefined
    ? prev
    : queryOneRow(
      db,
      `SELECT MAX(revision) AS revision FROM v9_syntheses
       WHERE tenant_id = ? AND synthesis_id = ?`,
      input.tenant_id,
      synthesisId,
    )
  const rowMax = maxRevRow === undefined || maxRevRow['revision'] === null ? 0 : colNumber(maxRevRow['revision'], 0)
  const tombRevRow = queryOneRow(
    db,
    `SELECT MAX(target_revision) AS revision FROM v9_tombstones
     WHERE tenant_id = ? AND target_type = 'v9_synthesis' AND target_id = ?`,
    input.tenant_id,
    synthesisId,
  )
  const tombMax = tombRevRow === undefined || tombRevRow['revision'] === null ? 0 : colNumber(tombRevRow['revision'], 0)
  const priorMax = Math.max(rowMax, tombMax)
  const nextRevision = priorMax + 1
  if (prev !== undefined) {
    db.prepare(
      `UPDATE v9_syntheses
       SET is_latest = 0, recorded_to = ?
       WHERE tenant_id = ? AND synthesis_id = ? AND revision = ?`,
    ).run(input.now_iso, input.tenant_id, synthesisId, colNumber(prev['revision'], 1))
  }

  const trust = parseV9Trust(input.trust)
  const record: V9SynthesisRecord = {
    synthesis_id: synthesisId,
    tenant_id: input.tenant_id,
    namespace: input.namespace,
    community_key: input.community_key,
    revision: nextRevision,
    valid_from: input.valid_from,
    valid_to: input.valid_to,
    recorded_from: input.now_iso,
    recorded_to: null,
    covered_log_position: input.covered_log_position,
    summary_text: input.summary_text,
    support_groups: input.support_groups,
    dirty: false,
    retention_status: 'active',
    trust,
  }
  db.prepare(
    `INSERT INTO v9_syntheses (
       synthesis_id, tenant_id, namespace, community_key, revision, is_latest,
       valid_from, valid_to, recorded_from, recorded_to, covered_log_position,
       summary_text, support_groups_json, dirty, retention_status, trust
     ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, NULL, ?, ?, ?, 0, 'active', ?)`,
  ).run(
    record.synthesis_id,
    record.tenant_id,
    record.namespace,
    record.community_key,
    record.revision,
    record.valid_from,
    record.valid_to,
    record.recorded_from,
    record.covered_log_position,
    record.summary_text,
    canonicalJson(record.support_groups),
    trust,
  )
  upsertSynthesisFtsInTx(db, spec, record)

  const spaceId = input.embedding_space_id ?? null
  if (spaceId !== null && input.embedding_vector !== undefined && input.embedding_vector.length > 0) {
    const norm = validateAndNormVector(input.embedding_vector, spaceId, spec.vectorGuard)
    assertRegisteredSpaceDimensionInTx(db, input.tenant_id, spaceId, input.embedding_vector.length)
    const blob = encodeVectorFloat32Blob(input.embedding_vector)
    const digest = sha256Hex(`${spaceId}:${record.synthesis_id}:${String(record.revision)}:${input.embedding_vector.join(',')}`)
    db.prepare(
      `INSERT INTO v9_synthesis_embeddings (
         tenant_id, synthesis_id, revision, embedding_space_id, namespace, model_fingerprint,
         dimensions, vector_blob, l2_norm, vector_sha256, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, synthesis_id, revision, embedding_space_id)
       DO UPDATE SET
         model_fingerprint = excluded.model_fingerprint,
         dimensions = excluded.dimensions,
         vector_blob = excluded.vector_blob,
         l2_norm = excluded.l2_norm,
         vector_sha256 = excluded.vector_sha256,
         created_at = excluded.created_at`,
    ).run(
      input.tenant_id,
      record.synthesis_id,
      record.revision,
      spaceId,
      input.namespace,
      input.model_fingerprint ?? 'v9-unified-cls',
      input.embedding_vector.length,
      blob,
      norm,
      digest,
      input.now_iso,
    )
  }

  return record
}

/**
 * Hydrate specific V9 homogeneous nodes by their canonical `node_id` (`L0:`, `L1:`, `L2:`, `L3:`).
 * Enforces namespace authorization, tombstone checks, and bitemporal eligibility `E`.
 * @param db - Open SQLite handle.
 * @param input - Tenant, namespaces, requested node IDs, temporal window, cutoff, and optional space ID.
 * @returns Map from `node_id` to hydrated {@link V9UnifiedStorageHit}.
 */
export function getV9NodesByIdsInTx(
  db: DatabaseSync,
  input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly node_ids: readonly string[]
    readonly temporal_window: V9TemporalWindow
    readonly recorded_time_cutoff: string
    readonly embedding_space_id?: string | undefined
  },
): ReadonlyMap<string, V9UnifiedStorageHit> {
  const out = new Map<string, V9UnifiedStorageHit>()
  if (input.namespaces.length === 0 || input.node_ids.length === 0) return out
  const nsSet = new Set<string>(input.namespaces)

  for (const nodeId of new Set(input.node_ids)) {
    const match = /^(L0|L1|L2|L3|F):(.+):v([1-9]\d*)$/u.exec(nodeId)
    if (match === null) continue
    const prefix = match[1]
    const objId = match[2]
    const rev = Number(match[3])
    if (prefix === undefined || objId === undefined || !Number.isSafeInteger(rev)) continue

    if (prefix === 'L0') {
      if (rev !== 1) continue
      const row = queryOneRow(
        db,
        `SELECT passage_id, namespace, observation_id, event_time, recorded_at,
                superseded_at, superseded_by_fact_id, record_json
         FROM raw_passages WHERE tenant_id = ? AND passage_id = ? AND retention_status = 'active'
           AND NOT EXISTS (SELECT 1 FROM layer0_tombstones lt WHERE lt.tenant_id = raw_passages.tenant_id AND lt.target_type = 'passage' AND lt.target_id = raw_passages.passage_id)`,
        input.tenant_id,
        objId,
      )
      if (row === undefined) continue
      const ns = colString(row['namespace'])
      if (!nsSet.has(ns) || visiblePassageValidFromInTx(db, input, row, ns, objId) === undefined) continue
      const hit = buildL0Hit(db, row, 1, input.embedding_space_id)
      if (hit !== undefined) out.set(nodeId, hit)
    } else if (prefix === 'L1') {
      if (rev !== 1) continue
      const row = queryOneRow(
        db,
        `SELECT * FROM v9_episodes WHERE tenant_id = ? AND episode_id = ? AND retention_status = 'active'
           AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = v9_episodes.tenant_id AND vt.target_type = 'v9_episode' AND vt.target_id = v9_episodes.episode_id)`,
        input.tenant_id,
        objId,
      )
      if (row === undefined) continue
      const ns = parseQualifiedNamespace(colString(row['namespace']))
      if (!nsSet.has(ns) || !isSupportedRowVisibleInTx(db, input, row, ns)) continue
      out.set(nodeId, buildL1Hit(db, row, 1, input.embedding_space_id))
    } else if (prefix === 'L2' || prefix === 'F') {
      const row = queryOneRow(
        db,
        `SELECT fact_id, revision, namespace, valid_from, valid_to, recorded_from, recorded_to,
                supersedes_fact_ids_json, extends_fact_ids_json, record_json
         FROM fact_versions WHERE tenant_id = ? AND fact_id = ? AND revision = ?
           AND retention_status = 'active' AND epistemic_status <> 'invalidated'`,
        input.tenant_id,
        objId,
        rev,
      )
      if (row === undefined) continue
      const ns = colString(row['namespace'])
      if (!nsSet.has(ns) || !isVersionRowVisibleInTx(db, input, row, ns, [objId])) continue
      const hit = buildL2Hit(db, row, 1, input.embedding_space_id)
      if (hit !== undefined) out.set(nodeId, hit)
    } else {
      const row = queryOneRow(
        db,
        `SELECT * FROM v9_syntheses WHERE tenant_id = ? AND synthesis_id = ? AND revision = ? AND retention_status = 'active' AND dirty = 0
           AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = v9_syntheses.tenant_id AND vt.target_type = 'v9_synthesis' AND vt.target_id = v9_syntheses.synthesis_id AND (vt.target_revision IS NULL OR vt.target_revision = v9_syntheses.revision))`,
        input.tenant_id,
        objId,
        rev,
      )
      if (row === undefined) continue
      const ns = parseQualifiedNamespace(colString(row['namespace']))
      if (!nsSet.has(ns) || !isSupportedRowVisibleInTx(db, input, row, ns)) continue
      out.set(nodeId, buildL3Hit(db, row, 1, input.embedding_space_id))
    }
  }
  return out
}

/** The row's namespace when the read may see it, else `undefined`. */
function readableRowNamespace(
  row: Record<string, unknown>,
  authorizedNamespaces: ReadonlySet<string>,
  expectedNamespace: QualifiedNamespace | undefined,
): QualifiedNamespace | undefined {
  const ns = parseQualifiedNamespace(colString(row['namespace']))
  if (!authorizedNamespaces.has(ns) || (expectedNamespace !== undefined && expectedNamespace !== ns)) return undefined
  return ns
}

/** Read-gate verdict for an episode or synthesis row. */
function isSupportedVersionLiveInTx(
  db: DatabaseSync,
  tenantId: string,
  authorizedNamespaces: ReadonlySet<string>,
  expectedNamespace: QualifiedNamespace | undefined,
  row: Record<string, unknown> | undefined,
): boolean {
  if (row === undefined) return false
  const ns = readableRowNamespace(row, authorizedNamespaces, expectedNamespace)
  if (ns === undefined || isObjectTombstonedInTx(db, tenantId, ns, [])) return false
  return hasLiveSupportInTx(db, tenantId, ns, row)
}

/**
 * Verify read-gate liveness for V9 version identifiers (`L1:`, `L2:`, `L3:`) inside `finalizeReadLinearization`.
 * @param db - Open SQLite handle inside the read-gate transaction.
 * @param tenantId - Authenticated tenant identifier.
 * @param authorizedNamespaces - Set of authorized namespaces for the current read.
 * @param versionId - Candidate version ID (`L1:<id>:v1`, `L2:<id>:v<rev>`, `L3:<id>:v<rev>`).
 * @param expectedNamespace - Optional namespace claimed by the candidate.
 * @returns `true` if live and authorized, `false` if revoked/missing, or `undefined` if not a V9 prefix.
 */
export function checkV9ReadVersionLiveInTx(
  db: DatabaseSync,
  tenantId: string,
  authorizedNamespaces: ReadonlySet<string>,
  versionId: string,
  expectedNamespace?: QualifiedNamespace,
): boolean | undefined {
  const match = /^(L1|L2|L3|F):(.+):v([1-9]\d*)$/u.exec(versionId)
  if (match === null) return undefined
  const prefix = match[1]
  const objId = match[2]
  const rev = Number(match[3])
  if (prefix === undefined || objId === undefined || !Number.isSafeInteger(rev)) return false

  if (prefix === 'L1') {
    const row = queryOneRow(
      db,
      `SELECT namespace, support_groups_json FROM v9_episodes
       WHERE tenant_id = ? AND episode_id = ? AND retention_status = 'active'
         AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = v9_episodes.tenant_id AND vt.target_type = 'v9_episode' AND vt.target_id = v9_episodes.episode_id)`,
      tenantId,
      objId,
    )
    return isSupportedVersionLiveInTx(db, tenantId, authorizedNamespaces, expectedNamespace, row)
  }

  if (prefix === 'L2' || prefix === 'F') {
    const row = queryOneRow(
      db,
      `SELECT namespace, record_json FROM fact_versions
       WHERE tenant_id = ? AND fact_id = ? AND revision = ? AND retention_status = 'active' AND epistemic_status <> 'invalidated'`,
      tenantId,
      objId,
      rev,
    )
    if (row === undefined) return false
    const ns = readableRowNamespace(row, authorizedNamespaces, expectedNamespace)
    if (ns === undefined || isObjectTombstonedInTx(db, tenantId, ns, [objId])) return false
    const fact = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
    const selection = selectSufficientAssertionRefs(fact.source_refs, (ref) => {
      if (isObjectTombstonedInTx(db, tenantId, ns, [ref.observation_id, ref.original_source_id ?? ref.observation_id])) return true
      if (ref.passage_id !== undefined && queryOneRow(
        db,
        'SELECT 1 FROM layer0_tombstones WHERE tenant_id = ? AND target_type = \'passage\' AND target_id = ? LIMIT 1',
        tenantId,
        ref.passage_id,
      ) !== undefined) return true
      return false
    })
    return fact.source_refs.length === 0 || selection.sourceRefs.length > 0
  }

  const row = queryOneRow(
    db,
    `SELECT namespace, support_groups_json FROM v9_syntheses
     WHERE tenant_id = ? AND synthesis_id = ? AND revision = ? AND retention_status = 'active'
       AND NOT EXISTS (SELECT 1 FROM v9_tombstones vt WHERE vt.tenant_id = v9_syntheses.tenant_id AND vt.target_type = 'v9_synthesis' AND vt.target_id = v9_syntheses.synthesis_id AND (vt.target_revision IS NULL OR vt.target_revision = v9_syntheses.revision))`,
    tenantId,
    objId,
    rev,
  )
  return isSupportedVersionLiveInTx(db, tenantId, authorizedNamespaces, expectedNamespace, row)
}

/** Support left to an episode or synthesis by a deletion; a row without support groups survives unless its scope goes. */
function closureSupportStatusInTx(
  db: DatabaseSync,
  scope: { readonly tenant_id: string; readonly namespace: QualifiedNamespace; readonly delete_entire_namespace: boolean },
  groups: readonly (readonly SourceRef[])[],
): ReturnType<typeof isSupportGroupAliveInTx> {
  if (scope.delete_entire_namespace) return { alive: false, survivingGroups: [], changed: true }
  if (groups.length === 0) return { alive: true, survivingGroups: groups, changed: false }
  return isSupportGroupAliveInTx(db, scope.tenant_id, scope.namespace, groups)
}

/**
 * Propagate disjunctive-conjunctive `D_closure` deletion across V9 `v9_episodes`, `memory_entity_incidences`,
 * `v9_syntheses`, and `raw_passages` ref-counts inside an active deletion transaction.
 * @param db - Open SQLite handle inside `executeDeletionClosure`.
 * @param input - Tenant, namespace, deletion epoch, deleted fact IDs, scope flag, and timestamp.
 * @returns Counts of purged V9 episodes, incidences, syntheses, and dirtied surviving syntheses.
 */
export function purgeV9ClosureInTx(
  db: DatabaseSync,
  input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly deletion_epoch: number
    readonly purged_fact_ids: ReadonlySet<string>
    readonly delete_entire_namespace: boolean
    readonly now_iso: string
  },
): {
  readonly episodes_purged: number
  readonly incidences_purged: number
  readonly syntheses_purged: number
  readonly syntheses_dirtied: number
} {
  let episodesPurged = 0
  let incidencesPurged = 0
  let synthesesPurged = 0
  let synthesesDirtied = 0

  // 1. Purge entity incidences for deleted facts or deleted namespace.
  if (input.delete_entire_namespace) {
    const res = db.prepare(
      `UPDATE memory_entity_incidences SET retention_status = 'purged', recorded_to = COALESCE(recorded_to, ?)
       WHERE tenant_id = ? AND namespace = ? AND retention_status <> 'purged'`,
    ).run(input.now_iso, input.tenant_id, input.namespace)
    incidencesPurged += Number(res.changes)
  } else {
    const factIds = [...input.purged_fact_ids]
    if (factIds.length > 0) {
      const ph = sqlPlaceholders(factIds.length)
      const res = db.prepare(
        `UPDATE memory_entity_incidences SET retention_status = 'purged', recorded_to = COALESCE(recorded_to, ?)
         WHERE tenant_id = ? AND namespace = ? AND fact_id IN (${ph}) AND retention_status <> 'purged'`,
      ).run(input.now_iso, input.tenant_id, input.namespace, ...factIds)
      incidencesPurged += Number(res.changes)
    }
    // Also clean incidences whose backing fact_version was purged by grouped-assertion pruning.
    const orphanRes = db.prepare(
      `UPDATE memory_entity_incidences SET retention_status = 'purged', recorded_to = COALESCE(recorded_to, ?)
       WHERE tenant_id = ? AND namespace = ? AND retention_status IN ('active', 'archived')
         AND NOT EXISTS (
           SELECT 1 FROM fact_versions f
           WHERE f.tenant_id = memory_entity_incidences.tenant_id
             AND f.namespace = memory_entity_incidences.namespace
             AND f.fact_id = memory_entity_incidences.fact_id
             AND f.revision = memory_entity_incidences.revision
             AND f.retention_status IN ('active', 'archived')
             AND f.epistemic_status <> 'invalidated'
         )`,
    ).run(input.now_iso, input.tenant_id, input.namespace)
    incidencesPurged += Number(orphanRes.changes)
  }

  // 2. Evaluate disjunctive-conjunctive liveness on all active v9_episodes.
  const epRows = queryAllRows(
    db,
    `SELECT episode_id, support_groups_json FROM v9_episodes
     WHERE tenant_id = ? AND namespace = ? AND retention_status <> 'purged'`,
    input.tenant_id,
    input.namespace,
  )
  for (const row of epRows) {
    const episodeId = colString(row['episode_id'])
    const groups = parseSupportGroups(row['support_groups_json'])
    const status = closureSupportStatusInTx(db, input, groups)
    if (!status.alive) {
      db.prepare(
        `INSERT OR IGNORE INTO v9_tombstones (tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, deleted_at)
         VALUES (?, ?, ?, 'v9_episode', ?, ?, ?)`,
      ).run(input.tenant_id, mintId('tmb'), input.namespace, episodeId, input.deletion_epoch, input.now_iso)
      db.prepare(
        `UPDATE v9_episodes
         SET narrative_text = '[PURGED]', support_groups_json = '[]', retention_status = 'purged',
             recorded_to = COALESCE(recorded_to, ?)
         WHERE tenant_id = ? AND episode_id = ?`,
      ).run(input.now_iso, input.tenant_id, episodeId)
      db.prepare('DELETE FROM v9_episodes_fts WHERE tenant_id = ? AND episode_id = ?').run(input.tenant_id, episodeId)
      db.prepare('DELETE FROM v9_episode_embeddings WHERE tenant_id = ? AND episode_id = ?').run(input.tenant_id, episodeId)
      episodesPurged += 1
    } else if (status.changed) {
      db.prepare('UPDATE v9_episodes SET support_groups_json = ? WHERE tenant_id = ? AND episode_id = ?').run(
        canonicalJson(status.survivingGroups),
        input.tenant_id,
        episodeId,
      )
    }
  }

  // 3. Evaluate disjunctive-conjunctive liveness on all active v9_syntheses (purge if unsupported, dirty if partially affected).
  const synRows = queryAllRows(
    db,
    `SELECT synthesis_id, revision, support_groups_json FROM v9_syntheses
     WHERE tenant_id = ? AND namespace = ? AND retention_status <> 'purged'`,
    input.tenant_id,
    input.namespace,
  )
  for (const row of synRows) {
    const synthesisId = colString(row['synthesis_id'])
    const rev = colNumber(row['revision'], 1)
    const groups = parseSupportGroups(row['support_groups_json'])
    const status = closureSupportStatusInTx(db, input, groups)
    if (!status.alive) {
      db.prepare(
        `INSERT OR IGNORE INTO v9_tombstones (tenant_id, tombstone_id, namespace, target_type, target_id, target_revision, deletion_epoch, deleted_at)
         VALUES (?, ?, ?, 'v9_synthesis', ?, ?, ?, ?)`,
      ).run(
        input.tenant_id,
        mintId('tmb'),
        input.namespace,
        synthesisId,
        input.delete_entire_namespace ? null : rev,
        input.deletion_epoch,
        input.now_iso,
      )
      db.prepare(
        `UPDATE v9_syntheses
         SET summary_text = '[PURGED]', support_groups_json = '[]', dirty = 1, is_latest = 0,
             retention_status = 'purged', recorded_to = COALESCE(recorded_to, ?)
         WHERE tenant_id = ? AND synthesis_id = ? AND revision = ?`,
      ).run(input.now_iso, input.tenant_id, synthesisId, rev)
      db.prepare('DELETE FROM v9_syntheses_fts WHERE tenant_id = ? AND synthesis_id = ? AND revision = ?').run(
        input.tenant_id,
        synthesisId,
        rev,
      )
      db.prepare('DELETE FROM v9_synthesis_embeddings WHERE tenant_id = ? AND synthesis_id = ? AND revision = ?').run(
        input.tenant_id,
        synthesisId,
        rev,
      )
      synthesesPurged += 1
    } else if (status.changed) {
      // Partial support group revoked: purge textual remnant from indexes and mark dirty so Phase 3 rebuilds cleanly.
      db.prepare(
        `UPDATE v9_syntheses SET support_groups_json = ?, summary_text = '', dirty = 1
         WHERE tenant_id = ? AND synthesis_id = ? AND revision = ?`,
      ).run(canonicalJson(status.survivingGroups), input.tenant_id, synthesisId, rev)
      db.prepare('DELETE FROM v9_syntheses_fts WHERE tenant_id = ? AND synthesis_id = ? AND revision = ?').run(
        input.tenant_id,
        synthesisId,
        rev,
      )
      db.prepare('DELETE FROM v9_synthesis_embeddings WHERE tenant_id = ? AND synthesis_id = ? AND revision = ?').run(
        input.tenant_id,
        synthesisId,
        rev,
      )
      synthesesDirtied += 1
    }
  }

  // 4. Clear stale superseded_by_fact_id references on surviving passages when the superseding fact was deleted.
  if (!input.delete_entire_namespace && input.purged_fact_ids.size > 0) {
    const factIds = [...input.purged_fact_ids]
    const ph = sqlPlaceholders(factIds.length)
    db.prepare(
      `UPDATE raw_passages
       SET superseded_at = NULL, superseded_by_fact_id = NULL
       WHERE tenant_id = ? AND namespace = ? AND retention_status = 'active'
         AND superseded_by_fact_id IN (${ph})`,
    ).run(input.tenant_id, input.namespace, ...factIds)
  }

  return {
    episodes_purged: episodesPurged,
    incidences_purged: incidencesPurged,
    syntheses_purged: synthesesPurged,
    syntheses_dirtied: synthesesDirtied,
  }
}
