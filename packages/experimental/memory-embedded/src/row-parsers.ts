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
  SceneCueProjection,
  ModelRunRecord,
  MultimodalEvidenceRef,
  ObservationRecord,
  ProceduralMemoryRecord,
  QualifiedNamespace,
  RawPassageRecord,
  ReaderEvidenceReceipt,
  RetentionStatus,
  SourceDerivationGroup,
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
 * Validate a stored ModelRun record before returning it to usage readers.
 * @param value - Parsed durable record.
 * @returns True for a valid audited run.
 */
export function isModelRunRecord(value: unknown): value is ModelRunRecord {
  if (!isPlainRecord(value)) return false
  const usage = value['usage']
  return typeof value['run_id'] === 'string'
    && typeof value['tenant_id'] === 'string'
    && typeof value['task_type'] === 'string'
    && typeof value['model_id'] === 'string'
    && typeof value['model_revision'] === 'string'
    && typeof value['served_name'] === 'string'
    && typeof value['prompt_version'] === 'string'
    && typeof value['schema_version'] === 'string'
    && Array.isArray(value['input_source_ids'])
    && value['input_source_ids'].every((id: unknown) => typeof id === 'string')
    && typeof value['input_hash'] === 'string'
    && (typeof value['temperature'] === 'number' || value['temperature'] === null)
    && typeof value['max_output_tokens'] === 'number'
    && typeof value['attempt'] === 'number'
    && (value['status'] === 'succeeded' || value['status'] === 'failed' || value['status'] === 'repaired')
    && (value['validation_status'] === 'validated' || value['validation_status'] === 'rejected'
      || value['validation_status'] === 'deferred')
    && isPlainRecord(usage)
    && typeof usage['input_tokens'] === 'number'
    && typeof usage['output_tokens'] === 'number'
    && (typeof value['latency_ms'] === 'number' || value['latency_ms'] === null)
    && typeof value['cache_hit'] === 'boolean'
    && typeof value['created_at'] === 'string'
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

const NAMESPACE_KINDS = {
  user: true, project: true, session: true, team: true, agent_private: true, environment: true,
} satisfies Record<MemoryNamespaceKind, true>

/**
 * Recognize a supported namespace prefix followed by a nonempty, opaque identifier.
 * @param value - String presented by a storage or HTTP adapter.
 * @returns Whether the full string is a qualified namespace, including any colons in its identifier.
 */
export function isQualifiedNamespace(value: string): value is QualifiedNamespace {
  const separator = value.indexOf(':')
  return separator > 0 && separator < value.length - 1 && Object.hasOwn(NAMESPACE_KINDS, value.slice(0, separator))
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
  if (!isQualifiedNamespace(value)) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', `Unknown namespace kind in "${value}"`)
  }
  return value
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
    case 'tool_output':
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
    case 'v9_episode':
    case 'v9_synthesis':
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
    && value['constraints'].every((item: unknown) => isPlainRecord(item) && typeof item['observation_id'] === 'string')
    && Array.isArray(value['pending_actions'])
    && value['pending_actions'].every((item: unknown) => isPlainRecord(item) && typeof item['observation_id'] === 'string'
      && (item['result_observation_id'] === undefined || typeof item['result_observation_id'] === 'string'))
    && (value['active_goal'] === null || typeof value['active_goal'] === 'string')
    && (value['active_goal_observation_id'] === undefined || value['active_goal_observation_id'] === null
      || typeof value['active_goal_observation_id'] === 'string')
    && (value['unresolved_question_observation_ids'] === undefined
      || (Array.isArray(value['unresolved_question_observation_ids'])
        && value['unresolved_question_observation_ids'].every((id: unknown) => typeof id === 'string')))
    && Array.isArray(value['unresolved_questions'])
    && value['unresolved_questions'].every((item: unknown) => typeof item === 'string')
    && Array.isArray(value['recent_observations'])
    && value['recent_observations'].every((item: unknown) => isPlainRecord(item) && typeof item['observation_id'] === 'string')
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
 * Validate the identifier and size carried by a persisted assertion support membership.
 * @param value - Decoded source membership input.
 * @returns Whether the group ID and positive exact member count are structurally valid.
 */
export function isSourceDerivationGroup(value: unknown): value is SourceDerivationGroup {
  return isPlainRecord(value) && isDigest(value['id'])
    && typeof value['member_count'] === 'number'
    && Number.isSafeInteger(value['member_count']) && value['member_count'] > 0
}

function hasValidSourceDerivations(ref: unknown): boolean {
  if (!isPlainRecord(ref) || ref['derivation_groups'] === undefined) return true
  const groups: unknown = ref['derivation_groups']
  if (!Array.isArray(groups)) return false
  const memberships: readonly unknown[] = groups
  const start = ref['start']
  const end = ref['end']
  return typeof ref['observation_id'] === 'string' && ref['observation_id'].length > 0
    && (ref['passage_id'] === undefined || typeof ref['passage_id'] === 'string')
    && typeof start === 'number' && Number.isSafeInteger(start) && start >= 0
    && typeof end === 'number' && Number.isSafeInteger(end) && end > start
    && isDigest(ref['source_content_hash']) && ref['required_for_derivation'] === undefined
    && memberships.length > 0 && memberships.every(isSourceDerivationGroup)
    && new Set(memberships.map(group => group.id)).size === memberships.length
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
    && Array.isArray(value['source_refs']) && value['source_refs'].every(hasValidSourceDerivations)
    && (value['closure_source_refs'] === undefined || (Array.isArray(value['closure_source_refs'])
      && value['closure_source_refs'].every((ref: unknown) => isPlainRecord(ref)
        && typeof ref['observation_id'] === 'string' && typeof ref['source_content_hash'] === 'string'
        && typeof ref['start'] === 'number' && typeof ref['end'] === 'number'
        && (ref['original_source_id'] === undefined || typeof ref['original_source_id'] === 'string')
        && (ref['passage_id'] === undefined || typeof ref['passage_id'] === 'string'))))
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
    && (value['reader_presented_ids'] === undefined || (Array.isArray(value['reader_presented_ids'])
      && value['reader_presented_ids'].every((id: unknown) => typeof id === 'string')))
    && (value['reader_evidence'] === undefined || isReaderEvidenceReceipt(value['reader_evidence']))
    && Array.isArray(value['removed_at_gate_ids'])
  )
}

function isOffsetInterval(start: unknown, end: unknown): boolean {
  return typeof start === 'number' && typeof end === 'number'
    && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start
}

function isDigest(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value)
}

/**
 * Validate the non-content metadata stored for exact rendered reader evidence.
 * @param value - Decoded durable metadata from either storage engine.
 * @returns Whether the reader evidence records have valid IDs, hashes, and offset intervals.
 */
export function isReaderEvidenceReceipt(value: unknown): value is ReaderEvidenceReceipt {
  return isPlainRecord(value) && isDigest(value['presented_rendered_sha256'])
    && Array.isArray(value['reader_presented_ids']) && value['reader_presented_ids'].every(id => typeof id === 'string')
    && Array.isArray(value['supporting_navigation_ids']) && value['supporting_navigation_ids'].every(id => typeof id === 'string')
    && Array.isArray(value['presented_source_groups']) && value['presented_source_groups'].every((group: unknown) =>
    isPlainRecord(group) && typeof group['anchor_memory_version_id'] === 'string'
      && Array.isArray(group['member_memory_version_ids'])
      && group['member_memory_version_ids'].every((id: unknown) => typeof id === 'string')
      && (group['assertion'] === undefined || (isPlainRecord(group['assertion'])
        && typeof group['assertion']['fact_version_id'] === 'string'
        && isDigest(group['assertion']['derivation_group_id'])
        && Array.isArray(group['assertion']['members']) && group['assertion']['members'].length > 0
        && group['assertion']['members'].every((member: unknown) =>
          isPlainRecord(member) && typeof member['ref'] === 'string' && isOffsetInterval(member['start'], member['end'])))))
    && Array.isArray(value['presented_source_spans']) && value['presented_source_spans'].every((span: unknown) =>
    isPlainRecord(span) && typeof span['ref'] === 'string' && typeof span['memory_version_id'] === 'string'
      && typeof span['observation_id'] === 'string'
      && typeof span['namespace'] === 'string' && isQualifiedNamespace(span['namespace'])
      && isDigest(span['source_content_hash']) && isDigest(span['excerpt_sha256']) && span['offset_unit'] === 'unicode_code_point'
      && (span['source_coordinate_space'] === undefined || span['source_coordinate_space'] === 'canonical_v1'
        || span['source_coordinate_space'] === 'literal_v2')
      && isOffsetInterval(span['start'], span['end'])
      && isOffsetInterval(span['rendered_start'], span['rendered_end'])
      && isOffsetInterval(span['header_start'], span['header_end']))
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
    && Array.isArray(value['source_refs'])
    && value['source_refs'].every((ref: unknown) => isPlainRecord(ref) && typeof ref['observation_id'] === 'string')
    && (value['label'] === undefined || typeof value['label'] === 'string')
    && (value['fact_id'] === undefined || typeof value['fact_id'] === 'string')
    && (value['multi_valued'] === undefined || typeof value['multi_valued'] === 'boolean')
    && (value['invalidated_at'] === undefined || typeof value['invalidated_at'] === 'string')
    && (value['invalidation_recorded_at'] === undefined || typeof value['invalidation_recorded_at'] === 'string')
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
    && (value['fragment_index'] === undefined || (
      typeof value['fragment_index'] === 'number'
      && Number.isSafeInteger(value['fragment_index'])
      && value['fragment_index'] >= 0
    ))
    && Array.isArray(value['observation_ids'])
    && Array.isArray(value['source_event_ids'])
    && typeof value['text'] === 'string'
    && (value['completed_retain_batch_keys'] === undefined || (
      Array.isArray(value['completed_retain_batch_keys'])
      && value['completed_retain_batch_keys'].every((key: unknown) => typeof key === 'string')
    ))
    && typeof value['content_hash'] === 'string'
    && typeof value['created_at'] === 'string'
  )
}

/**
 * Validate durable scene navigation coordinates before using a projection.
 * @param value - decoded persisted scene metadata.
 * @returns whether the exact source locators and projection kind are valid.
 */
export function isSceneCueProjection(value: unknown): value is SceneCueProjection {
  return isPlainRecord(value) && (value['kind'] === 'member' || value['kind'] === 'selection')
    && Array.isArray(value['cues']) && value['cues'].length > 0
    && value['cues'].every((cue: unknown) => isPlainRecord(cue)
      && typeof cue['observation_id'] === 'string' && cue['observation_id'].length > 0
      && typeof cue['passage_id'] === 'string' && cue['passage_id'].length > 0
      && typeof cue['passage_content_hash'] === 'string' && cue['passage_content_hash'].length > 0
      && typeof cue['start'] === 'number' && Number.isSafeInteger(cue['start']) && cue['start'] >= 0
      && typeof cue['end'] === 'number' && Number.isSafeInteger(cue['end']) && cue['end'] > cue['start'])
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
    && (
      value['model_kind'] === 'profile'
      || value['model_kind'] === 'entity'
      || value['model_kind'] === 'topic'
      || value['model_kind'] === 'timeline'
      || value['model_kind'] === 'environment'
    )
    && typeof value['title'] === 'string'
    && typeof value['content'] === 'string'
    && Array.isArray(value['source_fact_ids'])
    && Array.isArray(value['source_memcell_ids'])
    && Array.isArray(value['source_observation_ids'])
    && typeof value['version'] === 'number'
    && typeof value['dirty'] === 'boolean'
    && typeof value['content_hash'] === 'string'
    && (value['scene_projection'] === undefined || isSceneCueProjection(value['scene_projection']))
    && typeof value['updated_at'] === 'string'
  )
}
