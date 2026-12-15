/** Materialize authorized original observation text as existing Layer 0 passages. */

import type { DatabaseSync } from 'node:sqlite'
import type { ResolvedEmbeddedMemorySpec } from './config.ts'
import { partitionDiscourseUnits, type AtomicDiscourseSpan } from './discourse.ts'
import { EmbeddedMemoryError } from './errors.ts'
import { commitRawPassagesInTx, upsertPassageFtsInTx } from './layer0.ts'
import { sha256Hex } from './lexical.ts'
import { isRawSourceObservation, OBSERVATION_EPISTEMIC_ROLE } from './observation-citations.ts'
import { colNullableString, colNumber, colString, isRawPassageRecord, parseJsonGuarded, parseJsonObject,
  parseQualifiedNamespace, parseSourceKind, parseSpeakerRole, queryOneRow } from './row-parsers.ts'
import type { ObservationRecord, RawPassageRecord } from './types.ts'

type SourceObservation = Pick<ObservationRecord,
  'tenant_id' | 'namespace' | 'observation_id' | 'session_id' | 'sequence' | 'speaker_id' | 'speaker_role'
  | 'source_kind' | 'event_time' | 'received_at' | 'content' | 'object_uri' | 'parent_observation_id' | 'content_sha256'
  | 'source_id' | 'metadata'>

/**
 * Read committed source availability without recreating individually withdrawn spans.
 * @param db - Storage inside an observation transaction.
 * @param source - The authoritative observation.
 * @returns Available original text or attachment locator.
 */
export function sourceMaterializationInTx(
  db: DatabaseSync,
  source: SourceObservation,
): 'searchable_text' | 'locator_only' | undefined {
  if (source.parent_observation_id !== null || !isRawSourceObservation(source)) return undefined
  if (queryOneRow(db, `SELECT 1 FROM raw_passages WHERE tenant_id = ? AND namespace = ? AND observation_id = ?
    AND source_atom = 1 AND retention_status = 'active' LIMIT 1`,
  source.tenant_id, source.namespace, source.observation_id) !== undefined) return 'searchable_text'
  return (source.content === null || !/[^\t\n\r ]/u.test(source.content)) && source.object_uri !== null ? 'locator_only' : undefined
}

/**
 * Create source passage rows in the observation transaction. Existing rows fix the span boundaries for retries.
 * @param db - Storage with an active observation transaction.
 * @param spec - Resolved storage options.
 * @param source - Committed original source record.
 * @param maxCodePoints - Optional resolved code-point limit for newly accepted observations.
 * @param precomputedSpans - Optional UAX #29 spans computed against the bound embedding model budget.
 * @returns Committed source availability when a readable text or an attachment locator exists.
 */
export function materializeSourcePassagesInTx(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  source: SourceObservation,
  maxCodePoints = spec.sourceSpanMaxCodePoints,
  precomputedSpans?: readonly AtomicDiscourseSpan[],
): 'searchable_text' | 'locator_only' | undefined {
  if (source.parent_observation_id !== null || !isRawSourceObservation(source) || queryOneRow(db, `SELECT 1 FROM tombstones
    WHERE tenant_id = ? AND (target_id = ? OR target_id = ?) LIMIT 1`,
  source.tenant_id, source.namespace, source.observation_id) !== undefined) return undefined
  if (!Number.isSafeInteger(maxCodePoints) || maxCodePoints <= 0) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Source span maximum must be a positive safe integer')
  }
  if (source.content === null || !/[^\t\n\r ]/u.test(source.content)) return source.object_uri === null ? undefined : 'locator_only'
  if (queryOneRow(db, `SELECT 1 FROM raw_passages WHERE tenant_id = ? AND namespace = ? AND observation_id = ?
      AND source_atom = 1 LIMIT 1`, source.tenant_id, source.namespace, source.observation_id) !== undefined) {
    return sourceMaterializationInTx(db, source)
  }


  const points = Array.from(source.content)
  const existing = db.prepare(`SELECT p.passage_id, p.start_code_point, p.end_code_point, p.char_start, p.char_end, p.text, p.record_json
    FROM raw_passages p WHERE p.tenant_id = ? AND p.namespace = ? AND p.observation_id = ?
      AND p.source_atom = 0 AND p.retention_status = 'active' AND p.text = json_extract(p.record_json, '$.text')
      AND p.recorded_at = ? AND p.event_time IS ? AND p.session_id = ? AND p.sequence = ?
      AND p.speaker_id = ? AND p.speaker_role = ? AND p.source_kind = ?
      AND NOT EXISTS (SELECT 1 FROM layer0_tombstones t
        WHERE t.tenant_id = p.tenant_id AND t.target_type = 'passage' AND t.target_id = p.passage_id)
    ORDER BY p.start_code_point, p.end_code_point`).all(
    source.tenant_id, source.namespace, source.observation_id, source.received_at, source.event_time,
    source.session_id, source.sequence, source.speaker_id, source.speaker_role, source.source_kind,
  )
  let priorEnd = 0
  let priorCharEnd = 0
  const complete = existing.every((row) => {
    const start = colNumber(row['start_code_point'], -1)
    const end = colNumber(row['end_code_point'], -1)
    const charStart = colNumber(row['char_start'], -1)
    const charEnd = colNumber(row['char_end'], -1)
    const text = colString(row['text'])
    if (start !== priorEnd || end <= start || end > points.length
      || charStart !== priorCharEnd || charEnd !== charStart + text.length
      || points.slice(start, end).join('') !== text) return false
    priorEnd = end
    priorCharEnd = charEnd
    return true
  })
  if (complete && priorEnd === points.length) {
    const promote = db.prepare('UPDATE raw_passages SET source_atom = 1 WHERE tenant_id = ? AND namespace = ? AND passage_id = ?')
    for (const row of existing) {
      const passage = parseJsonGuarded(row['record_json'], 'raw_passages.record_json', isRawPassageRecord)
      promote.run(source.tenant_id, source.namespace, passage.passage_id)
      upsertPassageFtsInTx(db, spec, passage, true)
    }
    return 'searchable_text'
  }
  const spans: readonly AtomicDiscourseSpan[] = precomputedSpans !== undefined && precomputedSpans.length > 0
    && precomputedSpans.map(s => s.text).join('') === source.content
    ? precomputedSpans
    : partitionDiscourseUnits(source.content, Math.max(1, maxCodePoints), () => 1, maxCodePoints)
  const passages: RawPassageRecord[] = spans.map((span, ordinal) => ({
    passage_id: `source:${source.observation_id}:${String(span.start_code_point)}:${String(span.end_code_point)}`,
    tenant_id: source.tenant_id, namespace: source.namespace, observation_id: source.observation_id,
    session_id: source.session_id, sequence: source.sequence, passage_ordinal: ordinal,
    start_code_point: span.start_code_point, end_code_point: span.end_code_point,
    char_start: span.char_start, char_end: span.char_end,
    speaker_id: source.speaker_id, speaker_role: source.speaker_role, source_kind: source.source_kind,
    epistemic_role: OBSERVATION_EPISTEMIC_ROLE[source.speaker_role], event_time: source.event_time, recorded_at: source.received_at,
    resolved_time_anchors: [], text: span.text, indexed_text: span.text,
    content_hash: sha256Hex(source.content_sha256 + ':' + String(span.start_code_point) + ':' + String(span.end_code_point)),
    retention_status: 'active', embedding_space_id: '', created_at: source.received_at,
    superseded_at: null, superseded_by_fact_id: null, active_claim_ref_count: 0,
  }))
  const adopt = db.prepare(`UPDATE raw_passages AS p SET source_atom = 1
    WHERE tenant_id = ? AND namespace = ? AND observation_id = ? AND passage_ordinal = ?
      AND source_atom = 0 AND retention_status = 'active'
      AND start_code_point = ? AND end_code_point = ? AND char_start = ? AND char_end = ?
      AND text = ? AND text = json_extract(record_json, '$.text') AND recorded_at = ? AND event_time IS ?
      AND session_id = ? AND sequence = ? AND speaker_id = ? AND speaker_role = ? AND source_kind = ?
      AND NOT EXISTS (SELECT 1 FROM layer0_tombstones t
        WHERE t.tenant_id = p.tenant_id AND t.target_type = 'passage' AND t.target_id = p.passage_id)
    RETURNING record_json`)
  const pending = passages.filter((passage) => {
    const adopted = adopt.get(
      source.tenant_id, source.namespace, source.observation_id, passage.passage_ordinal,
      passage.start_code_point, passage.end_code_point, passage.char_start, passage.char_end,
      passage.text, passage.recorded_at, passage.event_time,
      passage.session_id, passage.sequence, passage.speaker_id, passage.speaker_role, passage.source_kind,
    )
    if (adopted === undefined) return true
    upsertPassageFtsInTx(db, spec, parseJsonGuarded(adopted['record_json'], 'raw_passages.record_json', isRawPassageRecord), true)
    return false
  })
  if (pending.length > 0) {
    commitRawPassagesInTx(db, spec, {
      tenant_id: source.tenant_id, namespace: source.namespace, observation_id: source.observation_id, passages: pending,
    }, true)
  }
  return 'searchable_text'
}

/**
 * Backfill active original observations in bounded keyset pages during the source index migration.
 * @param db - Migrating storage with an active transaction.
 * @param spec - Resolved storage options.
 */
export function migrateSourcePassagesInTx(db: DatabaseSync, spec: ResolvedEmbeddedMemorySpec): void {
  const candidates = db.prepare(`SELECT o.rowid, o.tenant_id, o.namespace, o.observation_id, o.session_id,
     o.sequence, o.speaker_id, o.speaker_role, o.source_kind, o.event_time, o.received_at, o.content, o.object_uri,
     o.content_sha256, o.source_id, o.metadata_json
   FROM observations o
   WHERE o.rowid > ? AND o.content IS NOT NULL AND o.parent_observation_id IS NULL AND o.retention_status = 'active'
     AND NOT EXISTS (SELECT 1 FROM tombstones t
       WHERE t.tenant_id = o.tenant_id AND t.target_id IN (o.namespace, o.observation_id, o.original_source_id))
   ORDER BY o.rowid LIMIT 256`)
  let after = 0
  for (;;) {
    const page = candidates.all(after)
    if (page.length === 0) break
    for (const row of page) {
      after = colNumber(row['rowid'], 0)
      materializeSourcePassagesInTx(db, spec, {
        tenant_id: colString(row['tenant_id']), namespace: parseQualifiedNamespace(colString(row['namespace'])),
        observation_id: colString(row['observation_id']), session_id: colString(row['session_id']),
        sequence: colNumber(row['sequence'], 0), speaker_id: colString(row['speaker_id']),
        speaker_role: parseSpeakerRole(row['speaker_role']), source_kind: parseSourceKind(row['source_kind']),
        event_time: colNullableString(row['event_time']), received_at: colString(row['received_at']),
        content: colNullableString(row['content']), object_uri: colNullableString(row['object_uri']),
        content_sha256: colString(row['content_sha256']), parent_observation_id: null,
        source_id: colString(row['source_id']), metadata: parseJsonObject(row['metadata_json'], 'observations.metadata_json'),
      })
    }
  }
}
