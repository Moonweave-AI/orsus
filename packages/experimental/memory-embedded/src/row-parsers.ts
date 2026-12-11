/**
 * Typed SQLite boundary row and JSON parsers for `@moonweaveai/orsus-experimental-memory-embedded`.
 * Validates persisted columns and JSON strings explicitly without TypeScript `as` casts or `!`.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/row-parsers
 */

import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { EmbeddedMemoryError } from './errors.ts'
import type {
  DurableEmbeddedTombstone,
  EmbeddedEmbeddingSpace,
  EpisodeRecord,
  EpisodeSpan,
  EpistemicStatus,
  ExposureReceipt,
  FactVersionRecord,
  FeedbackEvent,
  FsrsMemoryState,
  GraphRelationEdge,
  MemCellRecord,
  MemoryJobRecord,
  MemoryNamespaceKind,
  MentalModelRecord,
  MultimodalEvidenceRef,
  ObservationRecord,
  ProceduralMemoryRecord,
  QualifiedNamespace,
  RawPassageRecord,
  RetentionStatus,
  ReviewHistoryEntry,
  TimeBasis,
  TimePrecision,
  TimeQuality,
  TrajectoryRecord,
  WorkingState,
  WritePolicyRecord,
} from './types.ts'

/** Validated plain key-value SQLite row. */
export type SqliteRowRecord = Readonly<Record<string, unknown>>

/**
 * Type guard verifying an unknown value is a non-null non-array object record.
 * @param value - Value to inspect.
 * @returns True when `value` is a plain object record.
 */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Execute a SQLite SELECT returning at most one validated record row without type assertions.
 * @param db - Open `DatabaseSync` connection.
 * @param sql - Parameterized SQL statement.
 * @param params - Bound SQL parameters.
 * @returns Row record or undefined when no row matched.
 */
export function queryOneRow(
  db: DatabaseSync,
  sql: string,
  ...params: readonly SQLInputValue[]
): SqliteRowRecord | undefined {
  const raw = db.prepare(sql).get(...params)
  if (raw === undefined) return undefined
  if (!isPlainRecord(raw)) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Unexpected non-record SQLite row returned by queryOneRow')
  }
  return raw
}

/**
 * Execute a SQLite SELECT returning all matching validated record rows without type assertions.
 * @param db - Open `DatabaseSync` connection.
 * @param sql - Parameterized SQL statement.
 * @param params - Bound SQL parameters.
 * @returns Array of row records.
 */
export function queryAllRows(
  db: DatabaseSync,
  sql: string,
  ...params: readonly SQLInputValue[]
): readonly SqliteRowRecord[] {
  const rawRows = db.prepare(sql).all(...params)
  const out: SqliteRowRecord[] = []
  for (const row of rawRows) {
    if (isPlainRecord(row)) out.push(row)
  }
  return out
}

/**
 * Read a string column with fallback.
 * @param value - Raw SQLite column value.
 * @param fallback - Value returned when `value` is not a string.
 * @returns String column value or `fallback`.
 */
export function colString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

/**
 * Read a nullable string column.
 * @param value - Raw SQLite column value.
 * @returns String column value or `null`.
 */
export function colNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/**
 * Read a finite numeric column with fallback.
 * @param value - Raw SQLite column value.
 * @param fallback - Value returned when `value` is not a finite number.
 * @returns Finite numeric value or `fallback`.
 */
export function colNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * Read a BLOB column as `Uint8Array`, or null when missing.
 * @param value - Raw SQLite column value.
 * @returns Byte view of the BLOB or `null`.
 */
export function colUint8Array(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  return null
}

/**
 * Parse a JSON string column and validate it through a caller-supplied type guard.
 * @param raw - Raw SQLite column value.
 * @param label - Diagnostic column label.
 * @param guard - Type guard validating the parsed payload.
 * @returns Validated parsed value.
 */
export function parseJsonGuarded<T>(
  raw: unknown,
  label: string,
  guard: (value: unknown) => value is T,
): T {
  if (typeof raw !== 'string') {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', `Expected JSON string for ${label}`)
  }
  const parsed: unknown = JSON.parse(raw)
  if (!guard(parsed)) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', `Invalid persisted JSON payload for ${label}`)
  }
  return parsed
}

/**
 * Parse a JSON string column guaranteed to be a plain record.
 * @param raw - Raw SQLite column value.
 * @param label - Diagnostic column label.
 * @returns Parsed plain record.
 */
export function parseJsonObject(raw: unknown, label: string): Readonly<Record<string, unknown>> {
  return parseJsonGuarded(raw, label, isPlainRecord)
}

/**
 * Parse a JSON string column guaranteed to be a string array.
 * @param raw - Raw SQLite column value.
 * @param label - Diagnostic column label.
 * @returns Parsed string array.
 */
export function parseJsonStringArray(raw: unknown, label: string): readonly string[] {
  return parseJsonGuarded(raw, label, (v): v is readonly string[] => Array.isArray(v) && v.every(item => typeof item === 'string'))
}

/**
 * Parse a JSON string column guaranteed to be a number array.
 * @param raw - Raw SQLite column value.
 * @param label - Diagnostic column label.
 * @returns Parsed finite number array.
 */
export function parseJsonNumberArray(raw: unknown, label: string): readonly number[] {
  return parseJsonGuarded(
    raw,
    label,
    (v): v is readonly number[] => Array.isArray(v) && v.every(item => typeof item === 'number' && Number.isFinite(item)),
  )
}

const NAMESPACE_KINDS = new Set<string>(['user', 'project', 'session', 'team', 'agent_private', 'environment'])

function isNamespaceKind(value: string): value is MemoryNamespaceKind {
  return NAMESPACE_KINDS.has(value)
}

/**
 * Validate and narrow a persisted namespace string into a {@link QualifiedNamespace}.
 * @param value - Raw persisted namespace string.
 * @returns Validated qualified namespace.
 */
export function parseQualifiedNamespace(value: unknown): QualifiedNamespace {
  if (typeof value !== 'string') {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Namespace column must be a string')
  }
  const colonIdx = value.indexOf(':')
  if (colonIdx <= 0) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', `Invalid qualified namespace "${value}"`)
  }
  const prefix = value.slice(0, colonIdx)
  const rest = value.slice(colonIdx + 1)
  if (!isNamespaceKind(prefix) || rest.length === 0) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', `Unknown namespace kind in "${value}"`)
  }
  return `${prefix}:${rest}`
}

/**
 * Narrow a persisted time precision string.
 * @param value - Raw SQLite column value.
 * @returns Validated {@link TimePrecision}.
 */
export function parseTimePrecision(value: unknown): TimePrecision {
  switch (value) {
    case 'instant':
    case 'minute':
    case 'hour':
    case 'day':
    case 'month':
    case 'year':
    case 'interval':
    case 'unknown':
      return value
    default:
      return 'unknown'
  }
}

/**
 * Narrow a persisted time basis string.
 * @param value - Raw SQLite column value.
 * @returns Validated {@link TimeBasis}.
 */
export function parseTimeBasis(value: unknown): TimeBasis {
  switch (value) {
    case 'event_timestamp':
    case 'received_timestamp':
    case 'user_local_calendar_day':
    case 'relative_expression':
    case 'inferred_interval':
    case 'unknown':
      return value
    default:
      return 'unknown'
  }
}

/**
 * Narrow a persisted time quality string.
 * @param value - Raw SQLite column value.
 * @returns Validated {@link TimeQuality}.
 */
export function parseTimeQuality(value: unknown): TimeQuality {
  switch (value) {
    case 'verified_clock':
    case 'client_reported':
    case 'delayed_import':
    case 'estimated':
    case 'missing':
      return value
    default:
      return 'client_reported'
  }
}

/**
 * Narrow a persisted speaker role string.
 * @param value - Raw SQLite column value.
 * @returns Validated speaker role.
 */
export function parseSpeakerRole(value: unknown): ObservationRecord['speaker_role'] {
  switch (value) {
    case 'user':
    case 'assistant':
    case 'tool':
    case 'system':
    case 'external':
      return value
    default:
      return 'user'
  }
}

/**
 * Narrow a persisted source kind string.
 * @param value - Raw SQLite column value.
 * @returns Validated source kind.
 */
export function parseSourceKind(value: unknown): ObservationRecord['source_kind'] {
  switch (value) {
    case 'direct_statement':
    case 'quote':
    case 'tool_result':
    case 'agent_output':
    case 'external_doc':
    case 'imported_record':
    case 'multimodal_transcript':
      return value
    default:
      return 'direct_statement'
  }
}

/**
 * Narrow a persisted modality string.
 * @param value - Raw SQLite column value.
 * @returns Validated modality.
 */
export function parseModality(value: unknown): ObservationRecord['modality'] {
  switch (value) {
    case 'text':
    case 'image':
    case 'audio':
    case 'video':
    case 'document':
    case 'trajectory':
    case 'structured':
      return value
    default:
      return 'text'
  }
}

/**
 * Narrow a persisted job type string.
 * @param value - Raw SQLite column value.
 * @returns Validated job type.
 */
export function parseJobType(value: unknown): MemoryJobRecord['job_type'] {
  switch (value) {
    case 'segment':
    case 'encode':
    case 'consolidate':
    case 'fast_path_extract':
    case 'revalidate':
    case 'delete_closure':
    case 'maintenance_replay':
      return value
    default:
      throw new EmbeddedMemoryError('VALIDATION_FAILED', `Unknown persisted job_type "${String(value)}"`)
  }
}

/**
 * Narrow a persisted job status string.
 * @param value - Raw SQLite column value.
 * @returns Validated job status.
 */
export function parseJobStatus(value: unknown): MemoryJobRecord['status'] {
  switch (value) {
    case 'pending':
    case 'running':
    case 'retry':
    case 'succeeded':
    case 'dead':
    case 'cancelled':
      return value
    default:
      throw new EmbeddedMemoryError('VALIDATION_FAILED', `Unknown persisted job status "${String(value)}"`)
  }
}

/**
 * Narrow a persisted searchable object kind string.
 * @param value - Raw SQLite column value.
 * @returns Validated searchable object kind.
 */
export function parseSearchObjectKind(value: unknown): 'fact' | 'episode' | 'procedure' {
  switch (value) {
    case 'fact':
    case 'episode':
    case 'procedure':
      return value
    default:
      throw new EmbeddedMemoryError('VALIDATION_FAILED', `Unknown persisted object_kind "${String(value)}"`)
  }
}

/**
 * Narrow a persisted epistemic status string.
 * @param value - Raw SQLite column value.
 * @returns Validated {@link EpistemicStatus}.
 */
export function parseEpistemicStatus(value: unknown): EpistemicStatus {
  switch (value) {
    case 'hypothesis':
    case 'supported':
    case 'disputed':
    case 'superseded':
    case 'invalidated':
      return value
    default:
      return 'hypothesis'
  }
}

/**
 * Narrow a persisted retention status string.
 * @param value - Raw SQLite column value.
 * @returns Validated {@link RetentionStatus}.
 */
export function parseRetentionStatus(value: unknown): RetentionStatus {
  switch (value) {
    case 'active':
    case 'archived':
    case 'tombstoned':
    case 'purged':
      return value
    default:
      return 'active'
  }
}

/**
 * Narrow a persisted embedding space lifecycle status.
 * @param value - Raw SQLite column value.
 * @returns Validated embedding space status.
 */
export function parseEmbeddingSpaceStatus(value: unknown): EmbeddedEmbeddingSpace['status'] {
  switch (value) {
    case 'shadow':
    case 'active':
    case 'draining':
    case 'retired':
      return value
    default:
      return 'active'
  }
}

/**
 * Narrow a persisted tombstone target type.
 * @param value - Raw SQLite column value.
 * @returns Validated tombstone target type.
 */
export function parseTombstoneTargetType(value: unknown): DurableEmbeddedTombstone['target_type'] {
  switch (value) {
    case 'observation':
    case 'episode':
    case 'fact':
    case 'procedure':
    case 'scope':
    case 'feedback':
    case 'passage':
    case 'trajectory':
    case 'memcell':
    case 'mental_model':
      return value
    default:
      throw new EmbeddedMemoryError('VALIDATION_FAILED', `Unknown persisted tombstone target_type "${String(value)}"`)
  }
}

/**
 * Runtime structural guard for persisted {@link RawPassageRecord} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link RawPassageRecord} structure.
 */
export function isRawPassageRecord(value: unknown): value is RawPassageRecord {
  return (
    isPlainRecord(value)
    && typeof value['passage_id'] === 'string'
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['observation_id'] === 'string'
    && typeof value['session_id'] === 'string'
    && typeof value['sequence'] === 'number'
    && typeof value['passage_ordinal'] === 'number'
    && typeof value['text'] === 'string'
    && typeof value['indexed_text'] === 'string'
    && typeof value['content_hash'] === 'string'
  )
}

/**
 * Runtime structural guard for persisted {@link TrajectoryRecord} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link TrajectoryRecord} structure.
 */
export function isTrajectoryRecord(value: unknown): value is TrajectoryRecord {
  return (
    isPlainRecord(value)
    && typeof value['trajectory_id'] === 'string'
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['observation_id'] === 'string'
    && typeof value['environment_id'] === 'string'
    && typeof value['domain'] === 'string'
    && typeof value['goal'] === 'string'
    && typeof value['action_taken'] === 'string'
    && Array.isArray(value['preconditions'])
  )
}

/**
 * Runtime structural guard for persisted {@link WorkingState} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link WorkingState} structure.
 */
export function isWorkingState(value: unknown): value is WorkingState {
  return (
    isPlainRecord(value)
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['session_id'] === 'string'
    && Array.isArray(value['constraints'])
    && Array.isArray(value['pending_actions'])
    && Array.isArray(value['unresolved_questions'])
    && Array.isArray(value['recent_observations'])
    && typeof value['updated_at'] === 'string'
    && typeof value['version'] === 'number'
  )
}

/**
 * Runtime structural guard for persisted {@link WritePolicyRecord} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link WritePolicyRecord} structure.
 */
export function isWritePolicyRecord(value: unknown): value is WritePolicyRecord {
  return (
    isPlainRecord(value)
    && typeof value['policy_id'] === 'string'
    && isPlainRecord(value['scope'])
    && typeof value['version'] === 'number'
    && Array.isArray(value['retain'])
    && Array.isArray(value['review_before_promote'])
    && Array.isArray(value['expires_with_task'])
    && typeof value['effective_at'] === 'string'
  )
}

/**
 * Runtime structural guard for persisted {@link MultimodalEvidenceRef} arrays.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` is an array of {@link MultimodalEvidenceRef} entries.
 */
export function isMultimodalRefArray(value: unknown): value is readonly MultimodalEvidenceRef[] {
  return (
    Array.isArray(value)
    && value.every(
      item =>
        isPlainRecord(item)
        && typeof item['asset_id'] === 'string'
        && typeof item['object_uri'] === 'string'
        && typeof item['mime_type'] === 'string'
        && typeof item['checksum_sha256'] === 'string',
    )
  )
}

/**
 * Runtime structural guard for persisted {@link EpisodeSpan} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link EpisodeSpan} structure.
 */
export function isEpisodeSpan(value: unknown): value is EpisodeSpan {
  return (
    isPlainRecord(value)
    && typeof value['span_id'] === 'string'
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['session_id'] === 'string'
    && typeof value['start_seq'] === 'number'
    && typeof value['end_seq'] === 'number'
    && Array.isArray(value['observation_ids'])
  )
}

/**
 * Runtime structural guard for persisted {@link EpisodeRecord} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link EpisodeRecord} structure.
 */
export function isEpisodeRecord(value: unknown): value is EpisodeRecord {
  return (
    isPlainRecord(value)
    && typeof value['episode_id'] === 'string'
    && typeof value['revision'] === 'number'
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['title'] === 'string'
    && typeof value['summary'] === 'string'
    && Array.isArray(value['observation_ids'])
  )
}

/**
 * Runtime structural guard for persisted {@link FactVersionRecord} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link FactVersionRecord} structure.
 */
export function isFactVersionRecord(value: unknown): value is FactVersionRecord {
  return (
    isPlainRecord(value)
    && typeof value['fact_id'] === 'string'
    && typeof value['revision'] === 'number'
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['slot_key'] === 'string'
    && typeof value['statement'] === 'string'
    && typeof value['valid_from'] === 'string'
    && typeof value['recorded_from'] === 'string'
    && Array.isArray(value['source_refs'])
  )
}

/**
 * Runtime structural guard for persisted {@link ExposureReceipt} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link ExposureReceipt} structure.
 */
export function isExposureReceipt(value: unknown): value is ExposureReceipt {
  return (
    isPlainRecord(value)
    && typeof value['exposure_receipt_id'] === 'string'
    && typeof value['query_id'] === 'string'
    && typeof value['context_pack_id'] === 'string'
    && typeof value['linearized_at'] === 'string'
    && isPlainRecord(value['scope_epochs'])
    && Array.isArray(value['retrieved_ids'])
    && Array.isArray(value['presented_ids'])
    && Array.isArray(value['removed_at_gate_ids'])
  )
}

/**
 * Runtime structural guard for persisted {@link GraphRelationEdge} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link GraphRelationEdge} structure.
 */
export function isGraphRelationEdge(value: unknown): value is GraphRelationEdge {
  return (
    isPlainRecord(value)
    && typeof value['edge_id'] === 'string'
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['source_id'] === 'string'
    && typeof value['target_id'] === 'string'
    && typeof value['relation'] === 'string'
    && typeof value['recorded_from'] === 'string'
  )
}

/**
 * Runtime structural guard for persisted {@link ProceduralMemoryRecord} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link ProceduralMemoryRecord} structure.
 */
export function isProceduralMemoryRecord(value: unknown): value is ProceduralMemoryRecord {
  return (
    isPlainRecord(value)
    && typeof value['procedure_id'] === 'string'
    && typeof value['revision'] === 'number'
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['goal_type'] === 'string'
    && Array.isArray(value['steps'])
    && typeof value['validation_status'] === 'string'
  )
}

/**
 * Runtime structural guard for persisted {@link FeedbackEvent} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link FeedbackEvent} structure.
 */
export function isFeedbackEvent(value: unknown): value is FeedbackEvent {
  return (
    isPlainRecord(value)
    && typeof value['feedback_event_id'] === 'string'
    && typeof value['revision'] === 'number'
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['task_family'] === 'string'
    && typeof value['environment_version'] === 'string'
    && Array.isArray(value['items'])
  )
}

/**
 * Runtime structural guard for persisted {@link ReviewHistoryEntry} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link ReviewHistoryEntry} structure.
 */
export function isReviewHistoryEntry(value: unknown): value is ReviewHistoryEntry {
  return (
    isPlainRecord(value)
    && typeof value['review_id'] === 'string'
    && typeof value['revision'] === 'number'
    && typeof value['tenant_id'] === 'string'
    && typeof value['memory_id'] === 'string'
    && typeof value['reviewed_at'] === 'string'
    && isPlainRecord(value['state_before'])
    && isPlainRecord(value['state_after'])
  )
}

/**
 * Runtime structural guard for persisted {@link FsrsMemoryState} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link FsrsMemoryState} structure.
 */
export function isFsrsMemoryState(value: unknown): value is FsrsMemoryState {
  return (
    isPlainRecord(value)
    && (value['algorithm'] === 'FSRS-6' || value['algorithm'] === 'FSRS-7')
    && typeof value['stability_days'] === 'number'
    && typeof value['difficulty'] === 'number'
    && typeof value['state_version'] === 'number'
  )
}

/**
 * Runtime structural guard for persisted {@link MemCellRecord} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link MemCellRecord} structure.
 */
export function isMemCellRecord(value: unknown): value is MemCellRecord {
  return (
    isPlainRecord(value)
    && typeof value['memcell_id'] === 'string'
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['session_id'] === 'string'
    && typeof value['seq_start'] === 'number'
    && typeof value['seq_end'] === 'number'
    && Array.isArray(value['observation_ids'])
    && Array.isArray(value['source_event_ids'])
    && typeof value['text'] === 'string'
    && typeof value['content_hash'] === 'string'
    && typeof value['created_at'] === 'string'
  )
}

/**
 * Runtime structural guard for persisted {@link MentalModelRecord} JSON.
 * @param value - Parsed JSON value.
 * @returns `true` when `value` satisfies the {@link MentalModelRecord} structure.
 */
export function isMentalModelRecord(value: unknown): value is MentalModelRecord {
  return (
    isPlainRecord(value)
    && typeof value['model_id'] === 'string'
    && typeof value['tenant_id'] === 'string'
    && typeof value['namespace'] === 'string'
    && typeof value['model_key'] === 'string'
    && (value['model_kind'] === 'profile' || value['model_kind'] === 'entity' || value['model_kind'] === 'topic')
    && typeof value['title'] === 'string'
    && typeof value['content'] === 'string'
    && Array.isArray(value['source_fact_ids'])
    && Array.isArray(value['source_memcell_ids'])
    && Array.isArray(value['source_observation_ids'])
    && typeof value['version'] === 'number'
    && typeof value['dirty'] === 'boolean'
    && typeof value['content_hash'] === 'string'
    && typeof value['updated_at'] === 'string'
  )
}
