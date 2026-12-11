/* oxlint-disable typescript/require-await -- node:sqlite runs synchronously while MemoryStoragePort methods return Promises. */
/**
 * Full `node:sqlite` implementation of Orsus `MemoryStoragePort` and `Layer0AndTrajectoryStoragePort`
 * with WAL + `BEGIN IMMEDIATE` serialization, SQLite FTS5 multilingual+code BM25, space-isolated
 * Float32 vector search, Layer 0 lossless passages & neighbor windows, structured trajectories,
 * Ch. 9.10 dual-index migration, lease/fence job locking, contiguous projection watermarks,
 * final read linearization gate, recursive `D_closure` deletion, and backup/restore non-resurrection.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/storage
 */

import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import {
  resolveEmbeddedMemoryConfig,
  type OpenEmbeddedDbOptions,
  type ResolvedEmbeddedMemorySpec,
} from './config.ts'
import { EmbeddedMemoryError } from './errors.ts'
import {
  commitRawPassagesInTx,
  fetchPassageNeighborWindowInTx,
  getPassagesByIdsInTx,
  saveTrajectoryInTx,
  searchPassagesBm25InTx,
  searchPassagesDenseInTx,
  searchTrajectoriesInTx,
  upsertPassageEmbeddingsInTx,
} from './layer0.ts'
import {
  advanceContiguousWatermark,
  buildCjkLexicalIndexText,
  buildCodeIdentifierIndexText,
  buildSafeFts5MatchQuery,
  cosineSimilarityBlob,
  encodeVectorFloat32Blob,
  isFactBitemporallyVisible,
  mintId,
  sha256Hex,
  validIntervalsOverlap,
  validateAndNormVector,
} from './lexical.ts'
import {
  colNullableString,
  colNumber,
  colString,
  colUint8Array,
  isEpisodeRecord,
  isEpisodeSpan,
  isExposureReceipt,
  isFactVersionRecord,
  isFeedbackEvent,
  isFsrsMemoryState,
  isGraphRelationEdge,
  isMemCellRecord,
  isMentalModelRecord,
  isMultimodalRefArray,
  isProceduralMemoryRecord,
  isRawPassageRecord,
  isReviewHistoryEntry,
  isTrajectoryRecord,
  isWorkingState,
  isWritePolicyRecord,
  parseEmbeddingSpaceStatus,
  parseEpistemicStatus,
  parseJobStatus,
  parseJobType,
  parseJsonGuarded,
  parseJsonNumberArray,
  parseJsonObject,
  parseJsonStringArray,
  parseModality,
  parseQualifiedNamespace,
  parseSearchObjectKind,
  parseSourceKind,
  parseSpeakerRole,
  parseTimeBasis,
  parseTimePrecision,
  parseTimeQuality,
  parseTombstoneTargetType,
  queryAllRows,
  queryOneRow,
  type SqliteRowRecord,
} from './row-parsers.ts'
import { openEmbeddedDatabase, runImmediateTransaction } from './schema.ts'
import {
  commitMemCellInTx,
  getMemCellsByIdsInTx,
  invalidateGraphEdgesInTx,
  listMentalModelsInTx,
  markMentalModelsDirtyForSourcesInTx,
  searchMemCellsBm25InTx,
  searchMemCellsDenseInTx,
  searchMentalModelsBm25InTx,
  searchMentalModelsDenseInTx,
  upsertMemCellEmbeddingsInTx,
  upsertMentalModelInTx,
} from './v3-memcells.ts'
import type {
  AtomicConsolidationCommitInput,
  AtomicIngestCommitInput,
  AtomicIngestCommitResult,
  CommitMemCellResult,
  CommitRawPassagesInput,
  CommitRawPassagesResult,
  DeletionClosure,
  DurableEmbeddedTombstone,
  EmbeddedEmbeddingSpace,
  EmbeddedProjectionOffset,
  EpisodeChunk,
  EpisodeRecord,
  EpisodeSpan,
  ExposureReceipt,
  FactVersionRecord,
  FeedbackEvent,
  FetchPassageWindowInput,
  FsrsMemoryState,
  GraphProjectionResult,
  GraphRelationEdge,
  InvalidateGraphEdgesInput,
  ListMentalModelsInput,
  MarkMentalModelsDirtyInput,
  MemCellBm25SearchInput,
  MemCellDenseSearchInput,
  MemCellRecord,
  MemCellSearchHit,
  MemoryJobRecord,
  MemoryUtilityRecord,
  MentalModelBm25SearchInput,
  MentalModelDenseSearchInput,
  MentalModelRecord,
  MentalModelSearchHit,
  ModelRunRecord,
  ObservationRecord,
  PassageBm25SearchInput,
  PassageDenseSearchInput,
  PassageSearchHit,
  ProceduralMemoryRecord,
  QualifiedNamespace,
  RawPassageRecord,
  RetrievalCandidate,
  ReviewHistoryEntry,
  StorageSearchHit,
  TrajectoryRecord,
  TrajectorySearchInput,
  UpsertMemCellEmbeddingsInput,
  UpsertPassageEmbeddingsInput,
  ValidTimeFilter,
  WatermarkSnapshot,
  WorkingState,
  WritePolicyRecord,
} from './types.ts'

/** Options for constructing {@link EmbeddedMemoryStorage}. */
export type EmbeddedMemoryStorageOptions = OpenEmbeddedDbOptions

/** Lease assertion parameters verified atomically inside a commit transaction. */
export interface JobLeaseAssertion {
  readonly job_id: string
  readonly worker_id: string
  readonly fence: number
  readonly now_iso?: string | undefined
}

/** Result of a Ch. 9.10 shadow-read comparison between active and shadow embedding spaces. */
export interface DualIndexShadowCompareResult {
  readonly active_space_id: string
  readonly shadow_space_id: string
  readonly active_hits: readonly StorageSearchHit[]
  readonly shadow_hits: readonly StorageSearchHit[]
  readonly top_k_overlap: number
}

/** Input for restoring a SQLite backup file with mandatory external tombstone replay. */
export interface RestoreWithTombstoneReplayInput {
  /** Path to the backup SQLite file produced earlier (potentially before deletions). */
  readonly backupPath: string
  /** Destination path where the restored SQLite file will be written. */
  readonly targetPath: string
  /** External durable tombstones to replay BEFORE lifting the read barrier. */
  readonly tombstones: readonly DurableEmbeddedTombstone[]
  /** Current ISO timestamp for audit receipts and read barrier management. */
  readonly nowIso?: string | undefined
  /** Optional barrier duration override in milliseconds (resolved via `resolveEmbeddedMemoryConfig` when omitted). */
  readonly barrierDurationMs?: number | undefined
}

/** Audit summary returned after restoring a backup with tombstone replay. */
export interface RestoreWithTombstoneReplayReport {
  readonly targetPath: string
  readonly tombstonesReplayed: number
  readonly observationsPurged: number
  readonly episodesPurged: number
  readonly passagesPurged: number
  readonly trajectoriesPurged: number
  readonly memcellsPurged: number
  readonly mentalModelsPurged: number
  readonly factsPurged: number
  readonly proceduresPurged: number
  readonly ftsRowsPurged: number
  readonly embeddingsPurged: number
  readonly readBarrierLifted: boolean
}

/** Input for atomically applying feedback with locked idempotency and optional revision replacement. */
export interface ApplyFeedbackAtomicInput {
  readonly event: FeedbackEvent
  readonly learningRate?: number | undefined
  readonly policyVersion?: string | undefined
}

/** Result of {@link EmbeddedMemoryStorage.applyFeedbackAtomic}. */
export interface ApplyFeedbackAtomicResult {
  readonly applied: boolean
  readonly duplicate: boolean
  readonly updatedUtilities: readonly MemoryUtilityRecord[]
}

interface ScopeRow {
  readonly deletion_epoch: number
  readonly acl_version: number
  readonly read_barrier_until: string | null
  readonly next_log_position: number
}

function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

function ftsDocKey(
  kind: 'fact' | 'episode' | 'procedure',
  objectId: string,
  revision: number,
  chunkIndex = -1,
): string {
  return chunkIndex >= 0
    ? `${kind}:${objectId}:v${String(revision)}:c${String(chunkIndex)}`
    : `${kind}:${objectId}:v${String(revision)}`
}

function versionIdOf(kind: 'fact' | 'episode' | 'procedure', objectId: string, revision: number): string {
  const prefix = kind === 'fact' ? 'F' : kind === 'episode' ? 'E' : 'P'
  return `${prefix}:${objectId}:v${String(revision)}`
}

function extractRawObjectId(versionOrId: string): string {
  if (/^(?:F|E|P|O|T|L0|MC|MM):[^:]+:v\d+$/u.test(versionOrId)) {
    return versionOrId.split(':')[1] ?? versionOrId
  }
  return versionOrId
}

/**
 * Production embedded SQLite storage engine backed by Node's built-in `node:sqlite` (`DatabaseSync`),
 * requiring zero Docker containers, zero native addons, and zero external runtime services.
 * Structurally implements the complete Orsus `MemoryStoragePort` and `Layer0AndTrajectoryStoragePort`.
 */
export class EmbeddedMemoryStorage {
  readonly #db: DatabaseSync
  readonly #spec: ResolvedEmbeddedMemorySpec
  #closed = false

  /**
   * Open or initialize an embedded SQLite memory store with validated configuration.
   * @param options - File path (`':memory:'` allowed for ephemeral tests) and validated storage config.
   */
  constructor(options: EmbeddedMemoryStorageOptions) {
    this.#spec = resolveEmbeddedMemoryConfig(options)
    this.#db = openEmbeddedDatabase(this.#spec)
  }

  /**
   * Return the filesystem path (or `':memory:'`) backing this storage engine.
   * @returns Configured SQLite database path.
   */
  getDatabasePath(): string {
    return this.#spec.dbPath
  }

  /**
   * Return the resolved immutable configuration specification for this storage engine.
   * @returns Resolved storage configuration.
   */
  getResolvedSpec(): ResolvedEmbeddedMemorySpec {
    return this.#spec
  }

  /**
   * Close the underlying `DatabaseSync` handle safely. Idempotent if called multiple times.
   */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#db.close()
  }

  /**
   * Execute synchronous work against the database inside a `BEGIN IMMEDIATE` transaction.
   * Used internally and by `@moonweaveai/orsus-experimental-memory-embedded` migration utilities.
   * @param body - Synchronous callback receiving the open `DatabaseSync` handle.
   * @returns Callback return value after commit.
   */
  runInTransaction<T>(body: (db: DatabaseSync) => T): T {
    this.#assertOpen()
    return runImmediateTransaction(this.#db, () => body(this.#db))
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'EmbeddedMemoryStorage handle is already closed')
    }
  }

  #ensureScopeInTx(tenantId: string, namespace: QualifiedNamespace, nowIso: string): ScopeRow {
    this.#db
      .prepare(
        `INSERT OR IGNORE INTO scope_state (
           tenant_id, namespace, deletion_epoch, acl_version, read_barrier_until, ingestion_enabled, next_log_position, updated_at
         ) VALUES (?, ?, 0, 1, NULL, 1, 0, ?)`,
      )
      .run(tenantId, namespace, nowIso)
    const row = queryOneRow(
      this.#db,
      `SELECT deletion_epoch, acl_version, read_barrier_until, next_log_position
       FROM scope_state
       WHERE tenant_id = ? AND namespace = ?`,
      tenantId,
      namespace,
    )
    if (row === undefined) {
      throw new EmbeddedMemoryError('NOT_FOUND', `Failed to materialize scope_state for ${namespace}`)
    }
    return {
      deletion_epoch: colNumber(row['deletion_epoch'], 0),
      acl_version: colNumber(row['acl_version'], 1),
      read_barrier_until: colNullableString(row['read_barrier_until']),
      next_log_position: colNumber(row['next_log_position'], 0),
    }
  }

  #appendNamespaceLogInTx(input: {
    readonly tenantId: string
    readonly namespace: QualifiedNamespace
    readonly eventType: string
    readonly objectType: string
    readonly objectId: string
    readonly objectRevision: number
    readonly payload: Readonly<Record<string, unknown>>
    readonly nowIso: string
  }): number {
    const scope = this.#ensureScopeInTx(input.tenantId, input.namespace, input.nowIso)
    const nextPos = scope.next_log_position + 1
    this.#db
      .prepare('UPDATE scope_state SET next_log_position = ?, updated_at = ? WHERE tenant_id = ? AND namespace = ?')
      .run(nextPos, input.nowIso, input.tenantId, input.namespace)
    const payloadJson = JSON.stringify(input.payload)
    this.#db
      .prepare(
        `INSERT INTO namespace_change_log (
           tenant_id, namespace, position, event_type, object_type, object_id, object_revision, payload_json, committed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.tenantId,
        input.namespace,
        nextPos,
        input.eventType,
        input.objectType,
        input.objectId,
        input.objectRevision,
        payloadJson,
        input.nowIso,
      )
    this.#db
      .prepare(
        `INSERT INTO outbox (
           tenant_id, event_id, namespace, object_type, object_id, object_revision, event_type, payload_json, namespace_position, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.tenantId,
        mintId('evt'),
        input.namespace,
        input.objectType,
        input.objectId,
        input.objectRevision,
        input.eventType,
        payloadJson,
        nextPos,
        input.nowIso,
      )
    return nextPos
  }

  #upsertFtsDocInTx(input: {
    readonly tenantId: string
    readonly namespace: QualifiedNamespace
    readonly objectKind: 'fact' | 'episode' | 'procedure'
    readonly objectId: string
    readonly revision: number
    readonly chunkIndex?: number | undefined
    readonly chunkStart?: number | null | undefined
    readonly chunkEnd?: number | null | undefined
    readonly text: string
  }): void {
    const key = ftsDocKey(input.objectKind, input.objectId, input.revision, input.chunkIndex ?? -1)
    this.#db.prepare('DELETE FROM memory_fts WHERE doc_key = ?').run(key)
    const cjkText = buildCjkLexicalIndexText(input.text, this.#spec.ftsTokenizer)
    const codeText = buildCodeIdentifierIndexText(input.text)
    if (cjkText.length === 0 && codeText.length === 0) return
    this.#db
      .prepare(
        `INSERT INTO memory_fts (
           doc_key, tenant_id, namespace, object_kind, object_id, revision, chunk_start, chunk_end, cjk_text, code_text
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        key,
        input.tenantId,
        input.namespace,
        input.objectKind,
        input.objectId,
        input.revision,
        input.chunkStart === undefined || input.chunkStart === null ? '' : String(input.chunkStart),
        input.chunkEnd === undefined || input.chunkEnd === null ? '' : String(input.chunkEnd),
        cjkText,
        codeText,
      )
  }

  #upsertEmbeddingInTx(input: {
    readonly tenantId: string
    readonly namespace: QualifiedNamespace
    readonly objectKind: 'fact' | 'episode' | 'procedure'
    readonly objectId: string
    readonly revision: number
    readonly chunkIndex: number
    readonly chunkStart: number | null
    readonly chunkEnd: number | null
    readonly embeddingSpaceId: string
    readonly vector: readonly number[]
    readonly nowIso: string
  }): void {
    const norm = validateAndNormVector(input.vector, input.embeddingSpaceId, this.#spec.vectorGuard)
    const spaceRow = queryOneRow(
      this.#db,
      'SELECT dimensions FROM embedding_spaces WHERE tenant_id = ? AND embedding_space_id = ?',
      input.tenantId,
      input.embeddingSpaceId,
    )
    if (spaceRow !== undefined) {
      const expectedDim = colNumber(spaceRow['dimensions'], -1)
      if (expectedDim !== input.vector.length) {
        throw new EmbeddedMemoryError(
          'EMBEDDING_SPACE_ERROR',
          `Embedding dimension mismatch for space "${input.embeddingSpaceId}": expected ${String(expectedDim)}, got ${String(input.vector.length)}`,
          { embeddingSpaceId: input.embeddingSpaceId, expectedDim, actualDim: input.vector.length },
        )
      }
    }
    const blob = encodeVectorFloat32Blob(input.vector)
    const digest = sha256Hex(`${input.embeddingSpaceId}:${input.vector.join(',')}`)
    this.#db
      .prepare(
        `INSERT INTO embedding_records (
           tenant_id, object_kind, object_id, revision, chunk_index, chunk_start, chunk_end,
           embedding_space_id, namespace, dimensions, vector_blob, l2_norm, vector_sha256, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, object_kind, object_id, revision, chunk_index, embedding_space_id)
         DO UPDATE SET
           vector_blob = excluded.vector_blob,
           l2_norm = excluded.l2_norm,
           vector_sha256 = excluded.vector_sha256,
           created_at = excluded.created_at`,
      )
      .run(
        input.tenantId,
        input.objectKind,
        input.objectId,
        input.revision,
        input.chunkIndex,
        input.chunkStart,
        input.chunkEnd,
        input.embeddingSpaceId,
        input.namespace,
        input.vector.length,
        blob,
        norm,
        digest,
        input.nowIso,
      )
  }

  #isTombstonedInTx(tenantId: string, targetId: string): boolean {
    const rawId = extractRawObjectId(targetId)
    const core = queryOneRow(
      this.#db,
      `SELECT 1 AS found FROM tombstones
       WHERE tenant_id = ? AND (target_id = ? OR target_id = ?)
       LIMIT 1`,
      tenantId,
      targetId,
      rawId,
    )
    if (core !== undefined) return true
    const l0 = queryOneRow(
      this.#db,
      `SELECT 1 AS found FROM layer0_tombstones
       WHERE tenant_id = ? AND (target_id = ? OR target_id = ?)
       LIMIT 1`,
      tenantId,
      targetId,
      rawId,
    )
    if (l0 !== undefined) return true
    const v3 = queryOneRow(
      this.#db,
      `SELECT 1 AS found FROM v3_tombstones
       WHERE tenant_id = ? AND (target_id = ? OR target_id = ?)
       LIMIT 1`,
      tenantId,
      targetId,
      rawId,
    )
    return v3 !== undefined
  }

  #enqueueJobInTx(
    job: Omit<MemoryJobRecord, 'job_id' | 'attempts' | 'fence' | 'leased_until' | 'lease_owner' | 'result_ref'>,
    nowIso: string,
  ): MemoryJobRecord {
    const existing = queryOneRow(
      this.#db,
      `SELECT * FROM jobs
       WHERE tenant_id = ? AND job_type = ? AND idempotency_key = ?`,
      job.tenant_id,
      job.job_type,
      job.idempotency_key,
    )
    if (existing !== undefined) {
      return this.#mapJobRow(existing)
    }
    const jobId = mintId('job')
    const ns = typeof job.payload['namespace'] === 'string' ? job.payload['namespace'] : ''
    this.#db
      .prepare(
        `INSERT INTO jobs (
           tenant_id, job_id, namespace, job_type, idempotency_key, payload_json, status,
           available_at, leased_until, lease_owner, fence, attempts, max_attempts, result_ref_json, last_error, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, 0, ?, NULL, ?, ?, ?)`,
      )
      .run(
        job.tenant_id,
        jobId,
        ns,
        job.job_type,
        job.idempotency_key,
        JSON.stringify(job.payload),
        job.status,
        job.available_at,
        this.#spec.runtimePolicy.defaultMaxJobAttempts,
        job.last_error ?? null,
        nowIso,
        nowIso,
      )
    return {
      ...job,
      job_id: jobId,
      leased_until: null,
      lease_owner: null,
      fence: 0,
      attempts: 0,
      result_ref: null,
    }
  }

  #mapJobRow(row: SqliteRowRecord): MemoryJobRecord {
    const lastError = colNullableString(row['last_error'])
    const resultRefRaw = colNullableString(row['result_ref_json'])
    return {
      tenant_id: colString(row['tenant_id']),
      job_id: colString(row['job_id']),
      job_type: parseJobType(row['job_type']),
      idempotency_key: colString(row['idempotency_key']),
      payload: parseJsonObject(row['payload_json'], 'jobs.payload_json'),
      status: parseJobStatus(row['status']),
      available_at: colString(row['available_at']),
      leased_until: colNullableString(row['leased_until']),
      lease_owner: colNullableString(row['lease_owner']),
      fence: colNumber(row['fence'], 0),
      attempts: colNumber(row['attempts'], 0),
      result_ref: resultRefRaw === null ? null : parseJsonObject(resultRefRaw, 'jobs.result_ref_json'),
      ...(lastError === null ? {} : { last_error: lastError }),
    }
  }

  #mapObservationRow(row: SqliteRowRecord): ObservationRecord {
    const origTime = colNullableString(row['original_time_expression'])
    const toolCallId = colNullableString(row['tool_call_id'])
    const toolPhase = colNullableString(row['tool_phase'])
    const mmRaw = colNullableString(row['multimodal_refs_json'])
    return {
      schema_version: 'observation.v1',
      observation_id: colString(row['observation_id']),
      tenant_id: colString(row['tenant_id']),
      owner_id: colString(row['owner_id']),
      namespace: parseQualifiedNamespace(row['namespace']),
      session_id: colString(row['session_id']),
      sequence: colNumber(row['sequence'], 0),
      source_id: colString(row['source_id']),
      source_event_id: colString(row['source_event_id']),
      dedup_key: colString(row['dedup_key']),
      event_time: colNullableString(row['event_time']),
      received_at: colString(row['received_at']),
      time_precision: parseTimePrecision(row['time_precision']),
      time_basis: parseTimeBasis(row['time_basis']),
      time_quality: parseTimeQuality(row['time_quality']),
      ...(origTime === null ? {} : { original_time_expression: origTime }),
      speaker_id: colString(row['speaker_id']),
      speaker_role: parseSpeakerRole(row['speaker_role']),
      source_kind: parseSourceKind(row['source_kind']),
      modality: parseModality(row['modality']),
      content: colNullableString(row['content']),
      object_uri: colNullableString(row['object_uri']),
      content_sha256: colString(row['content_sha256']),
      parent_observation_id: colNullableString(row['parent_observation_id']),
      original_source_id: colString(row['original_source_id']),
      evidence_family_id: colString(row['evidence_family_id']),
      tool_execution_id: colNullableString(row['tool_execution_id']),
      ...(toolCallId === null ? {} : { tool_call_id: toolCallId }),
      ...(toolPhase === 'call' || toolPhase === 'result' ? { tool_phase: toolPhase } : {}),
      ...(mmRaw === null ? {} : { multimodal_refs: parseJsonGuarded(mmRaw, 'multimodal_refs', isMultimodalRefArray) }),
      acl_version: colNumber(row['acl_version'], 1),
      retention_policy_id: colString(row['retention_policy_id'], 'default'),
      idempotency_key: colString(row['idempotency_key']),
      metadata: parseJsonObject(row['metadata_json'], 'observations.metadata_json'),
    }
  }

  #getWatermarksInTx(tenantId: string, namespace: QualifiedNamespace, nowIso: string): WatermarkSnapshot {
    const scope = this.#ensureScopeInTx(tenantId, namespace, nowIso)
    const seqRow = queryOneRow(
      this.#db,
      'SELECT COALESCE(MAX(last_committed_seq), 0) AS max_seq FROM session_state WHERE tenant_id = ? AND namespace = ?',
      tenantId,
      namespace,
    )
    const kRow = queryOneRow(
      this.#db,
      `SELECT contiguous_position FROM projection_offsets
       WHERE tenant_id = ? AND index_name = 'knowledge' AND namespace = ?`,
      tenantId,
      namespace,
    )
    const iRow = queryOneRow(
      this.#db,
      `SELECT contiguous_position FROM projection_offsets
       WHERE tenant_id = ? AND index_name = 'index' AND namespace = ?`,
      tenantId,
      namespace,
    )
    return {
      namespace,
      committed_sequence: colNumber(seqRow?.['max_seq'], 0),
      namespace_log_position: scope.next_log_position,
      knowledge_watermark: kRow === undefined ? scope.next_log_position : colNumber(kRow['contiguous_position'], 0),
      index_watermark: iRow === undefined ? scope.next_log_position : colNumber(iRow['contiguous_position'], 0),
    }
  }

  #assertJobLeaseInTx(tenantId: string, assertion: JobLeaseAssertion): void {
    const nowIso = assertion.now_iso ?? new Date().toISOString()
    const row = queryOneRow(
      this.#db,
      'SELECT status, leased_until, lease_owner, fence FROM jobs WHERE tenant_id = ? AND job_id = ?',
      tenantId,
      assertion.job_id,
    )
    if (row === undefined) {
      throw new EmbeddedMemoryError('STALE_LEASE', `Job "${assertion.job_id}" does not exist`, {
        jobId: assertion.job_id,
      })
    }
    const status = colString(row['status'])
    const leasedUntil = colNullableString(row['leased_until'])
    const leaseOwner = colNullableString(row['lease_owner'])
    const fence = colNumber(row['fence'], 0)
    if (
      status !== 'running'
      || leaseOwner !== assertion.worker_id
      || fence !== assertion.fence
      || leasedUntil === null
      || Date.parse(leasedUntil) <= Date.parse(nowIso)
    ) {
      throw new EmbeddedMemoryError(
        'STALE_LEASE',
        `Stale or expired lease on job "${assertion.job_id}" (owner=${String(leaseOwner)}, fence=${String(fence)}, expected=${String(assertion.fence)}, status=${status})`,
        {
          jobId: assertion.job_id,
          expectedOwner: assertion.worker_id,
          actualOwner: leaseOwner,
          expectedFence: assertion.fence,
          actualFence: fence,
          status,
          leasedUntil,
          nowIso,
        },
      )
    }
  }

  // ---------------------------------------------------------------------------
  // Layer0AndTrajectoryStoragePort: Lossless Raw Passages & Trajectories
  // ---------------------------------------------------------------------------

  /**
   * Commit Layer 0 lossless passages synchronously and idempotently by
   * `(tenant_id, namespace, observation_id, passage_ordinal)` and `content_hash`.
   * @param input - Passage batch bound to an authoritative observation.
   * @returns Committed passages with inserted and deduplicated counts.
   */
  async commitRawPassages(input: CommitRawPassagesInput): Promise<CommitRawPassagesResult> {
    this.#assertOpen()
    return this.runInTransaction((db) => {
      this.#ensureScopeInTx(input.tenant_id, input.namespace, new Date().toISOString())
      return commitRawPassagesInTx(db, this.#spec, input)
    })
  }

  /**
   * Attach or update dense embeddings on active, non-tombstoned Layer 0 passages
   * bound strictly to `(embedding_space_id, model_fingerprint)`.
   * @param input - Passage embedding batch.
   * @returns Count of active passages updated.
   */
  async upsertPassageEmbeddings(input: UpsertPassageEmbeddingsInput): Promise<number> {
    this.#assertOpen()
    return this.runInTransaction(db =>
      upsertPassageEmbeddingsInTx(db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input),
    )
  }

  /**
   * Run synchronous SQLite FTS5 BM25 lexical search over active, non-tombstoned Layer 0 passages.
   * @param input - Passage BM25 search parameters.
   * @returns Ranked Layer 0 passage hits (`memory_version_id: 'L0:<passage_id>:v1'`).
   */
  async searchPassagesBm25(input: PassageBm25SearchInput): Promise<readonly PassageSearchHit[]> {
    this.#assertOpen()
    return searchPassagesBm25InTx(this.#db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  /**
   * Run exact space-isolated dense cosine search over active, non-tombstoned Layer 0 passages.
   * @param input - Passage dense search parameters.
   * @returns Ranked Layer 0 passage hits strictly within `input.embedding_space_id`.
   */
  async searchPassagesDense(input: PassageDenseSearchInput): Promise<readonly PassageSearchHit[]> {
    this.#assertOpen()
    return searchPassagesDenseInTx(this.#db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  /**
   * Fetch active, non-tombstoned Layer 0 passages by explicit IDs within authorized namespaces.
   * @param tenantId - Tenant identifier.
   * @param namespaces - Authorized namespaces.
   * @param passageIds - Requested passage IDs.
   * @param recordedTimeCutoff - Optional recorded-time cutoff ISO string.
   * @returns Live passages in requested order.
   */
  async getPassagesByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    passageIds: readonly string[],
    recordedTimeCutoff?: string,
  ): Promise<readonly RawPassageRecord[]> {
    this.#assertOpen()
    return getPassagesByIdsInTx(
      this.#db,
      (tid, id) => this.#isTombstonedInTx(tid, id),
      tenantId,
      namespaces,
      passageIds,
      recordedTimeCutoff,
    )
  }

  /**
   * Fetch `±window_radius` neighbor passages strictly within `(tenant_id, namespace, session_id)`
   * ordered by `(sequence ASC, passage_ordinal ASC)` and capped at `max_passages`.
   * @param input - Neighbor window anchor and bounds.
   * @returns Ordered neighboring live passages.
   */
  async fetchPassageNeighborWindow(input: FetchPassageWindowInput): Promise<readonly RawPassageRecord[]> {
    this.#assertOpen()
    return fetchPassageNeighborWindowInTx(this.#db, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  /**
   * Persist a structured environment/workflow trajectory record idempotently by `content_hash`.
   * @param record - Trajectory record to save.
   * @returns Trajectory ID and deduplication flag.
   */
  async saveTrajectory(record: TrajectoryRecord): Promise<{ readonly trajectory_id: string; readonly dedup_hit: boolean }> {
    this.#assertOpen()
    return this.runInTransaction((db) => {
      this.#ensureScopeInTx(record.tenant_id, record.namespace, record.recorded_at)
      return saveTrajectoryInTx(db, this.#spec, record)
    })
  }

  /**
   * Retrieve active, non-tombstoned trajectories filtered by scope, environment/domain/outcome,
   * and ranked by FTS5 BM25 plus precondition overlap.
   * @param input - Trajectory search query.
   * @returns Ranked matching trajectories.
   */
  async searchTrajectories(input: TrajectorySearchInput): Promise<readonly TrajectoryRecord[]> {
    this.#assertOpen()
    return searchTrajectoriesInTx(this.#db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  // ---------------------------------------------------------------------------
  // V3MemCellAndMentalModelStoragePort: MemCells, Mental Models & Edge Invalidation
  // ---------------------------------------------------------------------------

  /**
   * Commit one coherent multi-turn MemCell idempotently by `(tenant_id, namespace, content_hash)`.
   * @param record - MemCell payload.
   * @returns Committed MemCell and deduplication status.
   */
  async commitMemCell(record: MemCellRecord): Promise<CommitMemCellResult> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      this.#ensureScopeInTx(record.tenant_id, record.namespace, record.created_at)
      return commitMemCellInTx(this.#db, this.#spec, record)
    })
  }

  /**
   * Attach or refresh dense embeddings on active, non-tombstoned MemCells bound to one space.
   * @param input - MemCell embeddings batch.
   * @returns Number of active MemCells updated.
   */
  async upsertMemCellEmbeddings(input: UpsertMemCellEmbeddingsInput): Promise<number> {
    this.#assertOpen()
    return this.runInTransaction(() =>
      upsertMemCellEmbeddingsInTx(this.#db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input),
    )
  }

  /**
   * Execute FTS5 BM25 lexical search over active, non-tombstoned v3 MemCells.
   * @param input - MemCell BM25 search query.
   * @returns Ranked MemCell hits (`MC:<memcell_id>:v1`).
   */
  async searchMemCellsBm25(input: MemCellBm25SearchInput): Promise<readonly MemCellSearchHit[]> {
    this.#assertOpen()
    return searchMemCellsBm25InTx(this.#db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  /**
   * Execute space-isolated dense vector search over active, non-tombstoned v3 MemCells.
   * @param input - MemCell dense search query.
   * @returns Ranked MemCell hits (`MC:<memcell_id>:v1`).
   */
  async searchMemCellsDense(input: MemCellDenseSearchInput): Promise<readonly MemCellSearchHit[]> {
    this.#assertOpen()
    return searchMemCellsDenseInTx(this.#db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  /**
   * Fetch active, non-tombstoned MemCells by ID within authorized scopes.
   * @param tenantId - Tenant identifier.
   * @param namespaces - Authorized namespaces.
   * @param memcellIds - Requested MemCell IDs.
   * @param recordedTimeCutoff - Optional recorded-time cutoff ISO string.
   * @returns Matching live MemCells.
   */
  async getMemCellsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    memcellIds: readonly string[],
    recordedTimeCutoff?: string,
  ): Promise<readonly MemCellRecord[]> {
    this.#assertOpen()
    return getMemCellsByIdsInTx(
      this.#db,
      (tid, id) => this.#isTombstonedInTx(tid, id),
      tenantId,
      namespaces,
      memcellIds,
      recordedTimeCutoff,
    )
  }

  /**
   * Upsert one evolving Mental Model keyed by `(tenant_id, namespace, model_key)`, monotonically
   * incrementing `version` on update.
   * @param record - Mental Model payload.
   * @returns Persisted Mental Model.
   */
  async upsertMentalModel(record: MentalModelRecord): Promise<MentalModelRecord> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      this.#ensureScopeInTx(record.tenant_id, record.namespace, record.updated_at)
      return upsertMentalModelInTx(this.#db, this.#spec, record)
    })
  }

  /**
   * List active, non-tombstoned Mental Models filtered by optional kind, key, or dirty flag.
   * @param input - Listing filter criteria.
   * @returns Matching live Mental Models.
   */
  async listMentalModels(input: ListMentalModelsInput): Promise<readonly MentalModelRecord[]> {
    this.#assertOpen()
    return listMentalModelsInTx(this.#db, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  /**
   * Execute FTS5 BM25 lexical search over active, non-tombstoned v3 Mental Models.
   * @param input - Mental Model BM25 search query.
   * @returns Ranked Mental Model hits (`MM:<model_id>:v1`).
   */
  async searchMentalModelsBm25(input: MentalModelBm25SearchInput): Promise<readonly MentalModelSearchHit[]> {
    this.#assertOpen()
    return searchMentalModelsBm25InTx(this.#db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  /**
   * Execute space-isolated dense vector search over active, non-tombstoned v3 Mental Models.
   * @param input - Mental Model dense search query.
   * @returns Ranked Mental Model hits (`MM:<model_id>:v1`).
   */
  async searchMentalModelsDense(input: MentalModelDenseSearchInput): Promise<readonly MentalModelSearchHit[]> {
    this.#assertOpen()
    return searchMentalModelsDenseInTx(this.#db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  /**
   * Mark Mental Models citing any of the specified fact, MemCell, or observation IDs as `dirty = true`.
   * @param input - Source mutation IDs.
   * @returns Count of Mental Models marked dirty.
   */
  async markMentalModelsDirtyForSources(input: MarkMentalModelsDirtyInput): Promise<number> {
    this.#assertOpen()
    return this.runInTransaction(() => markMentalModelsDirtyForSourcesInTx(this.#db, input))
  }

  /**
   * Close `valid_to` and `recorded_to` on active conflicting entity graph edges (Graphiti Edge Invalidation).
   * @param input - Target source entity, optional relation, and invalidation timestamps.
   * @returns Count of active graph edges invalidated.
   */
  async invalidateGraphEdges(input: InvalidateGraphEdgesInput): Promise<number> {
    this.#assertOpen()
    return this.runInTransaction(() => invalidateGraphEdgesInTx(this.#db, input))
  }

  // ---------------------------------------------------------------------------
  // MemoryStoragePort: Scope, Observations & Working State
  // ---------------------------------------------------------------------------

  /**
   * Ensure a `scope_state` control row exists and return its current deletion epoch, ACL version, and read barrier.
   * @param tenantId - Tenant identifier.
   * @param namespace - Qualified namespace.
   * @returns Current scope control state.
   */
  async getScopeState(tenantId: string, namespace: QualifiedNamespace): Promise<{
    readonly deletion_epoch: number
    readonly acl_version: number
    readonly read_barrier_until: string | null
  }> {
    this.#assertOpen()
    const row = this.runInTransaction(() => this.#ensureScopeInTx(tenantId, namespace, new Date().toISOString()))
    return {
      deletion_epoch: row.deletion_epoch,
      acl_version: row.acl_version,
      read_barrier_until: row.read_barrier_until,
    }
  }

  /**
   * Atomically commit an observation, enforcing `IN-01` dedup + 409 content-hash conflict,
   * monotonic session sequence, namespace change log, outbox, working state, and segmentation/fast-path jobs.
   * @param input - Atomic ingest payload.
   * @returns Committed observation, dedup status, watermarks, and job IDs.
   */
  async commitObservation(input: AtomicIngestCommitInput): Promise<AtomicIngestCommitResult> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const { observation } = input
      const nowIso = observation.received_at
      this.#ensureScopeInTx(observation.tenant_id, observation.namespace, nowIso)

      const existingRow = queryOneRow(
        this.#db,
        `SELECT * FROM observations
         WHERE tenant_id = ?
           AND (dedup_key = ? OR (source_id = ? AND source_event_id = ?))
         LIMIT 1`,
        observation.tenant_id,
        observation.dedup_key,
        observation.source_id,
        observation.source_event_id,
      )

      if (existingRow !== undefined) {
        const existingSha = colString(existingRow['content_sha256'])
        if (existingSha !== observation.content_sha256) {
          throw new EmbeddedMemoryError(
            'IDEMPOTENCY_CONTENT_CONFLICT',
            `Duplicate source identity (${observation.source_id}/${observation.source_event_id}) with differing content_sha256`,
            { source_id: observation.source_id, source_event_id: observation.source_event_id },
          )
        }
        const existingObs = this.#mapObservationRow(existingRow)
        const wsRow = queryOneRow(
          this.#db,
          'SELECT version FROM working_state WHERE tenant_id = ? AND namespace = ? AND session_id = ?',
          observation.tenant_id,
          observation.namespace,
          observation.session_id,
        )
        const watermarks = this.#getWatermarksInTx(observation.tenant_id, observation.namespace, nowIso)
        return {
          observation: existingObs,
          dedup_hit: true,
          watermarks: { ...watermarks, committed_sequence: existingObs.sequence },
          segmentation_job_id: null,
          fast_path_job_id: null,
          working_state_version: colNumber(wsRow?.['version'], input.working_state.version),
        }
      }

      this.#db
        .prepare(
          `INSERT OR IGNORE INTO session_state (
             tenant_id, namespace, session_id, last_committed_seq, next_segment_start_seq, provisional_span_json, version, fence, updated_at
           ) VALUES (?, ?, ?, 0, 1, NULL, 1, 0, ?)`,
        )
        .run(observation.tenant_id, observation.namespace, observation.session_id, nowIso)
      const seqRow = queryOneRow(
        this.#db,
        'SELECT last_committed_seq FROM session_state WHERE tenant_id = ? AND namespace = ? AND session_id = ?',
        observation.tenant_id,
        observation.namespace,
        observation.session_id,
      )
      const nextSeq = colNumber(seqRow?.['last_committed_seq'], 0) + 1
      this.#db
        .prepare(
          `UPDATE session_state
           SET last_committed_seq = ?, version = version + 1, updated_at = ?
           WHERE tenant_id = ? AND namespace = ? AND session_id = ?`,
        )
        .run(nextSeq, nowIso, observation.tenant_id, observation.namespace, observation.session_id)

      const logPos = this.#appendNamespaceLogInTx({
        tenantId: observation.tenant_id,
        namespace: observation.namespace,
        eventType: 'observation.committed',
        objectType: 'observation',
        objectId: observation.observation_id,
        objectRevision: 1,
        payload: { session_id: observation.session_id, sequence: nextSeq },
        nowIso,
      })

      const committedObs: ObservationRecord = { ...observation, sequence: nextSeq }
      this.#db
        .prepare(
          `INSERT INTO observations (
             tenant_id, observation_id, namespace, owner_id, session_id, sequence,
             source_id, source_event_id, dedup_key, event_time, received_at,
             time_precision, time_basis, time_quality, original_time_expression,
             speaker_id, speaker_role, source_kind, modality, content, object_uri,
             content_sha256, parent_observation_id, original_source_id, evidence_family_id,
             tool_execution_id, tool_call_id, tool_phase, multimodal_refs_json,
             acl_version, retention_policy_id, idempotency_key, retention_status, namespace_log_position, metadata_json
           ) VALUES (
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?
           )`,
        )
        .run(
          committedObs.tenant_id,
          committedObs.observation_id,
          committedObs.namespace,
          committedObs.owner_id,
          committedObs.session_id,
          committedObs.sequence,
          committedObs.source_id,
          committedObs.source_event_id,
          committedObs.dedup_key,
          committedObs.event_time,
          committedObs.received_at,
          committedObs.time_precision,
          committedObs.time_basis,
          committedObs.time_quality,
          committedObs.original_time_expression ?? null,
          committedObs.speaker_id,
          committedObs.speaker_role,
          committedObs.source_kind,
          committedObs.modality,
          committedObs.content,
          committedObs.object_uri,
          committedObs.content_sha256,
          committedObs.parent_observation_id,
          committedObs.original_source_id,
          committedObs.evidence_family_id,
          committedObs.tool_execution_id,
          committedObs.tool_call_id ?? null,
          committedObs.tool_phase ?? null,
          committedObs.multimodal_refs === undefined ? null : JSON.stringify(committedObs.multimodal_refs),
          committedObs.acl_version,
          committedObs.retention_policy_id,
          committedObs.idempotency_key,
          logPos,
          JSON.stringify(committedObs.metadata),
        )

      const wsUpdated: WorkingState = {
        ...input.working_state,
        recent_observations: input.working_state.recent_observations.map(o =>
          o.observation_id === committedObs.observation_id ? committedObs : o,
        ),
      }
      this.#db
        .prepare(
          `INSERT INTO working_state (tenant_id, namespace, session_id, state_json, version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, namespace, session_id)
           DO UPDATE SET state_json = excluded.state_json, version = excluded.version, updated_at = excluded.updated_at`,
        )
        .run(
          wsUpdated.tenant_id,
          wsUpdated.namespace,
          wsUpdated.session_id,
          JSON.stringify(wsUpdated),
          wsUpdated.version,
          wsUpdated.updated_at,
        )

      let segJobId: string | null = null
      if (input.enqueue_segmentation_job) {
        const job = this.#enqueueJobInTx(
          {
            tenant_id: committedObs.tenant_id,
            job_type: 'segment',
            idempotency_key: `seg:${committedObs.namespace}:${committedObs.session_id}:seq:${String(nextSeq)}`,
            payload: { namespace: committedObs.namespace, session_id: committedObs.session_id, target_seq: nextSeq },
            status: 'pending',
            available_at: committedObs.received_at,
          },
          nowIso,
        )
        segJobId = job.job_id
      }

      let fastPathJobId: string | null = null
      if (input.fast_path_instruction !== undefined) {
        const fpJob = this.#enqueueJobInTx(
          {
            tenant_id: committedObs.tenant_id,
            job_type: 'fast_path_extract',
            idempotency_key: `fast:${committedObs.observation_id}:${input.fast_path_instruction}`,
            payload: {
              namespace: committedObs.namespace,
              observation_id: committedObs.observation_id,
              instruction: input.fast_path_instruction,
            },
            status: 'pending',
            available_at: committedObs.received_at,
          },
          nowIso,
        )
        fastPathJobId = fpJob.job_id
      }

      const watermarks = this.#getWatermarksInTx(committedObs.tenant_id, committedObs.namespace, nowIso)
      return {
        observation: committedObs,
        dedup_hit: false,
        watermarks: { ...watermarks, committed_sequence: nextSeq },
        segmentation_job_id: segJobId,
        fast_path_job_id: fastPathJobId,
        working_state_version: wsUpdated.version,
      }
    })
  }

  /**
   * Fetch current Working State for a session.
   * @param tenantId - Tenant identifier.
   * @param namespace - Qualified namespace.
   * @param sessionId - Session identifier.
   * @returns Working state or null if none exists yet.
   */
  async getWorkingState(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<WorkingState | null> {
    this.#assertOpen()
    const row = queryOneRow(
      this.#db,
      'SELECT state_json FROM working_state WHERE tenant_id = ? AND namespace = ? AND session_id = ?',
      tenantId,
      namespace,
      sessionId,
    )
    return row === undefined ? null : parseJsonGuarded(row['state_json'], 'working_state.state_json', isWorkingState)
  }

  /**
   * Upsert Working State for a session atomically.
   * @param state - Updated working state.
   * @returns Persisted working state.
   */
  async saveWorkingState(state: WorkingState): Promise<WorkingState> {
    this.#assertOpen()
    this.runInTransaction(() => {
      this.#db
        .prepare(
          `INSERT INTO working_state (tenant_id, namespace, session_id, state_json, version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, namespace, session_id)
           DO UPDATE SET state_json = excluded.state_json, version = excluded.version, updated_at = excluded.updated_at`,
        )
        .run(state.tenant_id, state.namespace, state.session_id, JSON.stringify(state), state.version, state.updated_at)
    })
    return state
  }

  /**
   * Fetch the active write policy for a namespace.
   * @param tenantId - Tenant identifier.
   * @param namespace - Qualified namespace.
   * @returns Write policy or null.
   */
  async getWritePolicy(tenantId: string, namespace: QualifiedNamespace): Promise<WritePolicyRecord | null> {
    this.#assertOpen()
    const row = queryOneRow(
      this.#db,
      'SELECT policy_json FROM write_policies WHERE tenant_id = ? AND namespace = ?',
      tenantId,
      namespace,
    )
    return row === undefined ? null : parseJsonGuarded(row['policy_json'], 'write_policies.policy_json', isWritePolicyRecord)
  }

  /**
   * Persist or update a versioned write policy for a namespace.
   * @param policy - Policy record to store.
   * @returns Resolves after durable commit.
   */
  async saveWritePolicy(policy: WritePolicyRecord): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      this.#db
        .prepare(
          `INSERT INTO write_policies (tenant_id, namespace, policy_id, version, policy_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, namespace)
           DO UPDATE SET policy_id = excluded.policy_id, version = excluded.version, policy_json = excluded.policy_json, updated_at = excluded.updated_at`,
        )
        .run(
          policy.scope.tenant_id,
          policy.scope.namespace,
          policy.policy_id,
          policy.version,
          JSON.stringify(policy),
          policy.effective_at,
        )
    })
  }

  /**
   * Fetch live observations by explicit IDs, strictly excluding tombstoned and purged rows.
   * @param tenantId - Tenant identifier.
   * @param observationIds - Requested observation IDs.
   * @returns Live observations in requested order.
   */
  async getObservationsByIds(tenantId: string, observationIds: readonly string[]): Promise<readonly ObservationRecord[]> {
    this.#assertOpen()
    if (observationIds.length === 0) return []
    const placeholders = sqlPlaceholders(observationIds.length)
    const rows = queryAllRows(
      this.#db,
      `SELECT * FROM observations
       WHERE tenant_id = ?
         AND retention_status NOT IN ('tombstoned', 'purged')
         AND observation_id IN (${placeholders})`,
      tenantId,
      ...observationIds,
    )
    const byId = new Map<string, ObservationRecord>()
    for (const r of rows) {
      const id = colString(r['observation_id'])
      if (!this.#isTombstonedInTx(tenantId, id)) {
        byId.set(id, this.#mapObservationRow(r))
      }
    }
    const out: ObservationRecord[] = []
    for (const id of observationIds) {
      const obs = byId.get(id)
      if (obs !== undefined) out.push(obs)
    }
    return out
  }

  /**
   * Fetch ordered session observations starting at `fromSeq` up to `limit`.
   * @param tenantId - Tenant identifier.
   * @param namespace - Qualified namespace.
   * @param sessionId - Session identifier.
   * @param fromSeq - Inclusive lower sequence bound.
   * @param limit - Maximum row count.
   * @returns Live observations sorted by ascending sequence.
   */
  async listSessionObservations(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
    fromSeq: number,
    limit: number,
  ): Promise<readonly ObservationRecord[]> {
    this.#assertOpen()
    const rows = queryAllRows(
      this.#db,
      `SELECT * FROM observations
       WHERE tenant_id = ?
         AND namespace = ?
         AND session_id = ?
         AND sequence >= ?
         AND retention_status NOT IN ('tombstoned', 'purged')
       ORDER BY sequence ASC
       LIMIT ?`,
      tenantId,
      namespace,
      sessionId,
      fromSeq,
      Math.max(0, limit),
    )
    const out: ObservationRecord[] = []
    for (const r of rows) {
      const obs = this.#mapObservationRow(r)
      if (!this.#isTombstonedInTx(tenantId, obs.observation_id)) out.push(obs)
    }
    return out
  }

  /**
   * Fetch surrounding observation window around an anchor observation for `expand_source`.
   * @param tenantId - Tenant identifier.
   * @param namespace - Qualified namespace.
   * @param observationId - Anchor observation ID.
   * @param windowRadius - Sequence radius around the anchor.
   * @returns Ordered surrounding live observations.
   */
  async expandObservationWindow(
    tenantId: string,
    namespace: QualifiedNamespace,
    observationId: string,
    windowRadius: number,
  ): Promise<readonly ObservationRecord[]> {
    this.#assertOpen()
    if (this.#isTombstonedInTx(tenantId, observationId)) return []
    const anchor = queryOneRow(
      this.#db,
      `SELECT session_id, sequence FROM observations
       WHERE tenant_id = ? AND namespace = ? AND observation_id = ?
         AND retention_status NOT IN ('tombstoned', 'purged')`,
      tenantId,
      namespace,
      observationId,
    )
    if (anchor === undefined) return []
    const sessionId = colString(anchor['session_id'])
    const seq = colNumber(anchor['sequence'], 0)
    const radius = Math.max(0, Math.trunc(windowRadius))
    const rows = queryAllRows(
      this.#db,
      `SELECT * FROM observations
       WHERE tenant_id = ? AND namespace = ? AND session_id = ?
         AND sequence BETWEEN ? AND ?
         AND retention_status NOT IN ('tombstoned', 'purged')
       ORDER BY sequence ASC`,
      tenantId,
      namespace,
      sessionId,
      seq - radius,
      seq + radius,
    )
    return rows
      .map(r => this.#mapObservationRow(r))
      .filter(o => !this.#isTombstonedInTx(tenantId, o.observation_id))
  }

  // ---------------------------------------------------------------------------
  // MemoryStoragePort: Segmentation & Episodes
  // ---------------------------------------------------------------------------

  /**
   * Read the session segmentation cursor and current provisional tail span.
   * @param tenantId - Tenant identifier.
   * @param namespace - Qualified namespace.
   * @param sessionId - Session identifier.
   * @returns Segmentation cursor and optional provisional span.
   */
  async getSegmentationCursor(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
  ): Promise<{ readonly next_segment_start_seq: number; readonly provisional_span: EpisodeSpan | null }> {
    this.#assertOpen()
    const row = queryOneRow(
      this.#db,
      `SELECT next_segment_start_seq, provisional_span_json
       FROM session_state
       WHERE tenant_id = ? AND namespace = ? AND session_id = ?`,
      tenantId,
      namespace,
      sessionId,
    )
    if (row === undefined) {
      return { next_segment_start_seq: 1, provisional_span: null }
    }
    const provRaw = colNullableString(row['provisional_span_json'])
    return {
      next_segment_start_seq: colNumber(row['next_segment_start_seq'], 1),
      provisional_span: provRaw === null ? null : parseJsonGuarded(provRaw, 'provisional_span_json', isEpisodeSpan),
    }
  }

  /**
   * Atomically persist finalized spans (rejecting overlapping non-revision finalized intervals),
   * advance the segmentation cursor, and enqueue Stage 3 `encode` jobs.
   * @param input - Segmentation commit payload.
   * @returns Enqueued encode job IDs.
   */
  async commitSegmentation(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly session_id: string
    readonly finalized_spans: readonly EpisodeSpan[]
    readonly provisional_span: EpisodeSpan | null
    readonly next_segment_start_seq: number
    readonly late_revisions: readonly EpisodeSpan[]
  }): Promise<{ readonly encode_job_ids: readonly string[] }> {
    this.#assertOpen()
    const encodeJobIds = this.runInTransaction(() => {
      const nowIso = new Date().toISOString()
      this.#ensureScopeInTx(input.tenant_id, input.namespace, nowIso)
      this.#db
        .prepare(
          `INSERT OR IGNORE INTO session_state (
             tenant_id, namespace, session_id, last_committed_seq, next_segment_start_seq, provisional_span_json, version, fence, updated_at
           ) VALUES (?, ?, ?, 0, 1, NULL, 1, 0, ?)`,
        )
        .run(input.tenant_id, input.namespace, input.session_id, nowIso)

      const existingFinalized = queryAllRows(
        this.#db,
        `SELECT span_id, start_seq, end_seq FROM episode_spans
         WHERE tenant_id = ? AND namespace = ? AND session_id = ? AND state = 'finalized'`,
        input.tenant_id,
        input.namespace,
        input.session_id,
      )
      for (const span of input.finalized_spans) {
        if (span.supersedes_span_id !== undefined || span.is_late_revision === true) continue
        const overlap = existingFinalized.find(
          e =>
            colString(e['span_id']) !== span.span_id
            && span.start_seq <= colNumber(e['end_seq'], -1)
            && colNumber(e['start_seq'], Number.MAX_SAFE_INTEGER) <= span.end_seq,
        )
        if (overlap !== undefined) {
          throw new EmbeddedMemoryError(
            'VERSION_CONFLICT',
            `Finalized span [${String(span.start_seq)}, ${String(span.end_seq)}] overlaps existing span "${colString(overlap['span_id'])}"`,
            { span_id: span.span_id, overlapping_span_id: colString(overlap['span_id']) },
          )
        }
      }

      const insertSpan = this.#db.prepare(
        `INSERT INTO episode_spans (
           tenant_id, span_id, namespace, session_id, revision, start_seq, end_seq, state, is_late_revision, span_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, span_id, revision)
         DO UPDATE SET state = excluded.state, span_json = excluded.span_json`,
      )

      const allToEncode = [...input.finalized_spans, ...input.late_revisions]
      for (const span of allToEncode) {
        insertSpan.run(
          input.tenant_id,
          span.span_id,
          input.namespace,
          input.session_id,
          span.revision,
          span.start_seq,
          span.end_seq,
          span.state,
          span.is_late_revision === true ? 1 : 0,
          JSON.stringify(span),
          span.created_at,
        )
      }

      this.#db
        .prepare(
          `UPDATE session_state
           SET next_segment_start_seq = ?, provisional_span_json = ?, version = version + 1, updated_at = ?
           WHERE tenant_id = ? AND namespace = ? AND session_id = ?`,
        )
        .run(
          input.next_segment_start_seq,
          input.provisional_span === null ? null : JSON.stringify(input.provisional_span),
          nowIso,
          input.tenant_id,
          input.namespace,
          input.session_id,
        )

      const ids: string[] = []
      for (const span of allToEncode) {
        const job = this.#enqueueJobInTx(
          {
            tenant_id: input.tenant_id,
            job_type: 'encode',
            idempotency_key: `encode:${span.span_id}:r${String(span.revision)}`,
            payload: { span_id: span.span_id, namespace: span.namespace },
            status: 'pending',
            available_at: span.created_at,
          },
          nowIso,
        )
        ids.push(job.job_id)
      }
      return ids
    })
    return { encode_job_ids: encodeJobIds }
  }

  /**
   * List finalized episode spans committed for a session.
   * @param tenantId - Tenant identifier.
   * @param namespace - Qualified namespace.
   * @param sessionId - Session identifier.
   * @returns Ordered finalized spans.
   */
  async listFinalizedSpans(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<readonly EpisodeSpan[]> {
    this.#assertOpen()
    const rows = queryAllRows(
      this.#db,
      `SELECT span_json FROM episode_spans
       WHERE tenant_id = ? AND namespace = ? AND session_id = ? AND state = 'finalized'
       ORDER BY start_seq ASC, revision ASC`,
      tenantId,
      namespace,
      sessionId,
    )
    return rows.map(r => parseJsonGuarded(r['span_json'], 'episode_spans.span_json', isEpisodeSpan))
  }

  /**
   * Persist an encoded episode, its chunks, evidence edges, FTS5 BM25 documents, space-isolated embeddings,
   * and optional FSRS state atomically.
   * @param episode - Encoded episode record.
   * @param chunks - Optional episode retrieval chunks.
   * @returns Resolves after durable commit.
   */
  async commitEpisode(episode: EpisodeRecord, chunks: readonly EpisodeChunk[]): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      const nowIso = episode.created_at
      this.#ensureScopeInTx(episode.tenant_id, episode.namespace, nowIso)
      const fullEpisode: EpisodeRecord = chunks.length > 0 && episode.chunks.length === 0
        ? { ...episode, chunks }
        : episode

      this.#db
        .prepare(
          `INSERT INTO episodes (
             tenant_id, episode_id, revision, namespace, session_id, retention_status, embedding_space_id, created_at, record_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, episode_id, revision)
           DO UPDATE SET retention_status = excluded.retention_status, record_json = excluded.record_json`,
        )
        .run(
          fullEpisode.tenant_id,
          fullEpisode.episode_id,
          fullEpisode.revision,
          fullEpisode.namespace,
          fullEpisode.session_id,
          fullEpisode.retention_status,
          fullEpisode.embedding_space_id,
          fullEpisode.created_at,
          JSON.stringify(fullEpisode),
        )

      const insertChunk = this.#db.prepare(
        `INSERT INTO episode_chunks (
           tenant_id, chunk_id, parent_episode_id, parent_revision, namespace, chunk_index,
           start_code_point, end_code_point, embedding_space_id, text, chunk_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, chunk_id)
         DO UPDATE SET text = excluded.text, chunk_json = excluded.chunk_json`,
      )
      const effectiveChunks = chunks.length > 0 ? chunks : fullEpisode.chunks
      for (const ch of effectiveChunks) {
        insertChunk.run(
          fullEpisode.tenant_id,
          ch.chunk_id,
          fullEpisode.episode_id,
          fullEpisode.revision,
          fullEpisode.namespace,
          ch.chunk_index,
          ch.start_code_point,
          ch.end_code_point,
          ch.embedding_space_id,
          ch.text,
          JSON.stringify(ch),
        )
        this.#upsertFtsDocInTx({
          tenantId: fullEpisode.tenant_id,
          namespace: fullEpisode.namespace,
          objectKind: 'episode',
          objectId: fullEpisode.episode_id,
          revision: fullEpisode.revision,
          chunkIndex: ch.chunk_index,
          chunkStart: ch.start_code_point,
          chunkEnd: ch.end_code_point,
          text: ch.text,
        })
        if (ch.embedding_vector !== undefined) {
          this.#upsertEmbeddingInTx({
            tenantId: fullEpisode.tenant_id,
            namespace: fullEpisode.namespace,
            objectKind: 'episode',
            objectId: fullEpisode.episode_id,
            revision: fullEpisode.revision,
            chunkIndex: ch.chunk_index + 1,
            chunkStart: ch.start_code_point,
            chunkEnd: ch.end_code_point,
            embeddingSpaceId: ch.embedding_space_id,
            vector: ch.embedding_vector,
            nowIso,
          })
        }
      }

      const insertEdge = this.#db.prepare(
        `INSERT OR IGNORE INTO evidence_edges (
           tenant_id, edge_id, namespace, parent_type, parent_id, child_type, child_id,
           relation, original_source_id, evidence_family_id, created_at
         ) VALUES (?, ?, ?, 'observation', ?, 'episode', ?, 'derived_from', ?, ?, ?)`,
      )
      for (const obsId of fullEpisode.observation_ids) {
        insertEdge.run(
          fullEpisode.tenant_id,
          mintId('ev'),
          fullEpisode.namespace,
          obsId,
          fullEpisode.episode_id,
          obsId,
          obsId,
          nowIso,
        )
      }

      this.#upsertFtsDocInTx({
        tenantId: fullEpisode.tenant_id,
        namespace: fullEpisode.namespace,
        objectKind: 'episode',
        objectId: fullEpisode.episode_id,
        revision: fullEpisode.revision,
        text: `${fullEpisode.title} ${fullEpisode.summary} ${fullEpisode.search_text}`,
      })

      if (fullEpisode.embedding_space_id !== null && fullEpisode.embedding_vector !== undefined) {
        this.#upsertEmbeddingInTx({
          tenantId: fullEpisode.tenant_id,
          namespace: fullEpisode.namespace,
          objectKind: 'episode',
          objectId: fullEpisode.episode_id,
          revision: fullEpisode.revision,
          chunkIndex: 0,
          chunkStart: null,
          chunkEnd: null,
          embeddingSpaceId: fullEpisode.embedding_space_id,
          vector: fullEpisode.embedding_vector,
          nowIso,
        })
      }

      if (fullEpisode.fsrs_state !== null) {
        this.#db
          .prepare(
            `INSERT INTO fsrs_states (tenant_id, memory_id, state_version, state_json, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (tenant_id, memory_id)
             DO UPDATE SET state_version = excluded.state_version, state_json = excluded.state_json, updated_at = excluded.updated_at`,
          )
          .run(
            fullEpisode.tenant_id,
            fullEpisode.episode_id,
            fullEpisode.fsrs_state.state_version,
            JSON.stringify(fullEpisode.fsrs_state),
            nowIso,
          )
      }

      this.#appendNamespaceLogInTx({
        tenantId: fullEpisode.tenant_id,
        namespace: fullEpisode.namespace,
        eventType: 'episode.committed',
        objectType: 'episode',
        objectId: fullEpisode.episode_id,
        objectRevision: fullEpisode.revision,
        payload: { span_id: fullEpisode.span_id },
        nowIso,
      })
    })
  }

  /**
   * Fetch the latest non-tombstoned revision of an episode by ID.
   * @param tenantId - Tenant identifier.
   * @param episodeId - Episode identifier.
   * @returns Episode record or null.
   */
  async getEpisode(tenantId: string, episodeId: string): Promise<EpisodeRecord | null> {
    this.#assertOpen()
    if (this.#isTombstonedInTx(tenantId, episodeId)) return null
    const row = queryOneRow(
      this.#db,
      `SELECT record_json FROM episodes
       WHERE tenant_id = ? AND episode_id = ?
         AND retention_status NOT IN ('tombstoned', 'purged')
       ORDER BY revision DESC LIMIT 1`,
      tenantId,
      episodeId,
    )
    return row === undefined ? null : parseJsonGuarded(row['record_json'], 'episodes.record_json', isEpisodeRecord)
  }

  /**
   * List active episodes in authorized namespaces.
   * @param tenantId - Tenant identifier.
   * @param namespaces - Authorized namespaces.
   * @param limit - Maximum episode count.
   * @returns Latest revision per active episode.
   */
  async listEpisodes(tenantId: string, namespaces: readonly QualifiedNamespace[], limit: number): Promise<readonly EpisodeRecord[]> {
    this.#assertOpen()
    if (namespaces.length === 0 || limit <= 0) return []
    const placeholders = sqlPlaceholders(namespaces.length)
    const rows = queryAllRows(
      this.#db,
      `SELECT e.episode_id, e.record_json FROM episodes e
       INNER JOIN (
         SELECT tenant_id, episode_id, MAX(revision) AS max_rev
         FROM episodes
         WHERE tenant_id = ? AND namespace IN (${placeholders})
         GROUP BY tenant_id, episode_id
       ) latest ON e.tenant_id = latest.tenant_id AND e.episode_id = latest.episode_id AND e.revision = latest.max_rev
       WHERE e.retention_status NOT IN ('tombstoned', 'purged')
       ORDER BY e.created_at DESC
       LIMIT ?`,
      tenantId,
      ...namespaces,
      limit,
    )
    const out: EpisodeRecord[] = []
    for (const r of rows) {
      if (this.#isTombstonedInTx(tenantId, colString(r['episode_id']))) continue
      out.push(parseJsonGuarded(r['record_json'], 'episodes.record_json', isEpisodeRecord))
    }
    return out
  }

  // ---------------------------------------------------------------------------
  // MemoryStoragePort: Bitemporal Facts & Consolidation
  // ---------------------------------------------------------------------------

  /**
   * List facts visible under authorized namespaces and optional bitemporal cutoffs (`DATA-01`).
   * @param input - Query filters.
   * @returns Matching fact version records.
   */
  async listFacts(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly valid_time?: ValidTimeFilter | undefined
    readonly recorded_time_cutoff?: string | undefined
    readonly include_superseded?: boolean | undefined
    readonly include_tombstoned?: boolean | undefined
    readonly activeOnly?: boolean | undefined
    readonly subject_id?: string | undefined
    readonly slot_key?: string | undefined
    readonly fact_id?: string | undefined
    readonly limit?: number | undefined
  }): Promise<readonly FactVersionRecord[]> {
    this.#assertOpen()
    if (input.namespaces.length === 0) return []
    const clauses: string[] = ['tenant_id = ?', `namespace IN (${sqlPlaceholders(input.namespaces.length)})`]
    const params: SQLInputValue[] = [input.tenant_id, ...input.namespaces]
    if (input.include_tombstoned !== true) {
      clauses.push("retention_status NOT IN ('tombstoned', 'purged')")
    }
    if (input.include_superseded !== true || input.activeOnly === true) {
      clauses.push('recorded_to IS NULL')
    }
    if (input.activeOnly === true) {
      clauses.push('valid_to IS NULL')
      clauses.push('is_latest = 1')
      clauses.push("epistemic_status NOT IN ('superseded', 'invalidated')")
    }
    if (input.subject_id !== undefined) {
      clauses.push('subject_id = ?')
      params.push(input.subject_id)
    }
    if (input.slot_key !== undefined) {
      clauses.push('slot_key = ?')
      params.push(input.slot_key)
    }
    if (input.fact_id !== undefined) {
      clauses.push('fact_id = ?')
      params.push(input.fact_id)
    }

    const rows = queryAllRows(
      this.#db,
      `SELECT record_json FROM fact_versions
       WHERE ${clauses.join(' AND ')}
       ORDER BY recorded_from ASC, revision ASC`,
      ...params,
    )

    const validFilter = input.valid_time ?? { relation: 'any' }
    const out: FactVersionRecord[] = []
    for (const r of rows) {
      const fact = parseJsonGuarded(r['record_json'], 'fact_versions.record_json', isFactVersionRecord)
      if (input.include_tombstoned !== true && this.#isTombstonedInTx(input.tenant_id, fact.fact_id)) {
        continue
      }
      if (
        input.activeOnly === true
        && (fact.valid_to !== null
          || fact.recorded_to !== null
          || fact.is_latest === false
          || fact.epistemic_status === 'superseded'
          || fact.epistemic_status === 'invalidated')
      ) {
        continue
      }
      if (input.recorded_time_cutoff !== undefined) {
        if (!isFactBitemporallyVisible(fact, validFilter, input.recorded_time_cutoff)) continue
      } else if (validFilter.relation !== 'any') {
        const probeCutoff = validFilter.at_utc ?? validFilter.to_utc ?? new Date().toISOString()
        if (!isFactBitemporallyVisible({ ...fact, recorded_from: '1970-01-01T00:00:00.000Z', recorded_to: null }, validFilter, probeCutoff)) {
          continue
        }
      }
      out.push(fact)
      if (input.limit !== undefined && out.length >= input.limit) break
    }
    return out
  }

  /**
   * Fetch exact latest visible fact versions by `fact_id` in authorized namespaces without any recency cap.
   * Strictly tenant/namespace scoped, excludes tombstoned/non-active retention rows and closed `recorded_to`
   * rows, optionally restricts to active current-state rows (`activeOnly`), and preserves `factIds` order.
   * @param tenantId - Tenant identifier.
   * @param namespaces - Authorized namespaces.
   * @param factIds - Fact identifiers to fetch.
   * @param options - Optional filter restricting results to active current-state facts.
   * @returns Matching latest visible fact version records ordered by `factIds`.
   */
  async getFactsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    factIds: readonly string[],
    options?: { readonly activeOnly?: boolean | undefined },
  ): Promise<readonly FactVersionRecord[]> {
    this.#assertOpen()
    if (factIds.length === 0 || namespaces.length === 0) return []
    const uniqueIds: string[] = []
    const seen = new Set<string>()
    for (const id of factIds) {
      if (id.length > 0 && !seen.has(id)) {
        seen.add(id)
        uniqueIds.push(id)
      }
    }
    if (uniqueIds.length === 0) return []

    const nsPlaceholders = sqlPlaceholders(namespaces.length)
    const latestById = new Map<string, FactVersionRecord>()
    const batchSize = 500
    for (let offset = 0; offset < uniqueIds.length; offset += batchSize) {
      const batch = uniqueIds.slice(offset, offset + batchSize)
      const idPlaceholders = sqlPlaceholders(batch.length)
      const rows = queryAllRows(
        this.#db,
        `SELECT fact_id, revision, valid_to, is_latest, epistemic_status, record_json
         FROM fact_versions
         WHERE tenant_id = ?
           AND namespace IN (${nsPlaceholders})
           AND fact_id IN (${idPlaceholders})
           AND retention_status = 'active'
           AND recorded_to IS NULL
         ORDER BY fact_id ASC, revision DESC`,
        tenantId,
        ...namespaces,
        ...batch,
      )
      const latestRowSeen = new Set<string>()
      for (const r of rows) {
        const fid = colString(r['fact_id'])
        if (latestRowSeen.has(fid)) continue
        latestRowSeen.add(fid)
        if (this.#isTombstonedInTx(tenantId, fid)) continue
        const fact = parseJsonGuarded(r['record_json'], 'fact_versions.record_json', isFactVersionRecord)
        if (fact.retention_status !== 'active' || fact.recorded_to !== null) continue
        if (
          options?.activeOnly === true
          && (
            fact.valid_to !== null
            || fact.is_latest === false
            || colNumber(r['is_latest'], 1) !== 1
            || fact.epistemic_status === 'superseded'
            || fact.epistemic_status === 'invalidated'
          )
        ) {
          continue
        }
        latestById.set(fid, fact)
      }
    }

    const out: FactVersionRecord[] = []
    for (const fid of uniqueIds) {
      const hit = latestById.get(fid)
      if (hit !== undefined) out.push(hit)
    }
    return out
  }

  /**
   * Return full bitemporal revision chain and grounded source observations for one fact, episode, or procedure.
   * @param tenantId - Tenant identifier.
   * @param namespaces - Authorized namespaces.
   * @param memoryId - Target fact, episode, or procedure ID.
   * @param asOfUtc - Optional point-in-time cutoff.
   * @returns Version chain with source observations, or null if not found.
   */
  async getMemoryHistory(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    memoryId: string,
    asOfUtc?: string,
  ): Promise<{
    readonly object_kind: 'fact' | 'episode' | 'procedure'
    readonly versions: readonly (FactVersionRecord | EpisodeRecord | ProceduralMemoryRecord)[]
    readonly source_observations: readonly ObservationRecord[]
  } | null> {
    this.#assertOpen()
    if (namespaces.length === 0) return null
    const placeholders = sqlPlaceholders(namespaces.length)
    const factRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM fact_versions
       WHERE tenant_id = ?
         AND namespace IN (${placeholders})
         AND (fact_id = ? OR supersedes_fact_id = ?)
         AND retention_status <> 'purged'
       ORDER BY recorded_from ASC, revision ASC`,
      tenantId,
      ...namespaces,
      memoryId,
      memoryId,
    )
    const facts = factRows
      .map(r => parseJsonGuarded(r['record_json'], 'fact_versions.record_json', isFactVersionRecord))
      .filter(f => asOfUtc === undefined || isFactBitemporallyVisible(f, { relation: 'at', at_utc: asOfUtc }, asOfUtc))
    if (facts.length > 0) {
      const obsIds = [...new Set(facts.flatMap(v => v.source_refs.map(ref => ref.observation_id)))]
      const sources = await this.getObservationsByIds(tenantId, obsIds)
      return { object_kind: 'fact', versions: facts, source_observations: sources }
    }

    const epRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM episodes
       WHERE tenant_id = ? AND namespace IN (${placeholders}) AND episode_id = ? AND retention_status <> 'purged'
       ORDER BY revision ASC`,
      tenantId,
      ...namespaces,
      memoryId,
    )
    if (epRows.length > 0) {
      const episodes = epRows.map(r => parseJsonGuarded(r['record_json'], 'episodes.record_json', isEpisodeRecord))
      const obsIds = [...new Set(episodes.flatMap(e => e.observation_ids))]
      const sources = await this.getObservationsByIds(tenantId, obsIds)
      return { object_kind: 'episode', versions: episodes, source_observations: sources }
    }

    const procRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM procedure_versions
       WHERE tenant_id = ? AND namespace IN (${placeholders}) AND procedure_id = ? AND retention_status <> 'purged'
       ORDER BY revision ASC`,
      tenantId,
      ...namespaces,
      memoryId,
    )
    if (procRows.length > 0) {
      const procs = procRows.map(r => parseJsonGuarded(r['record_json'], 'procedure_versions.record_json', isProceduralMemoryRecord))
      return { object_kind: 'procedure', versions: procs, source_observations: [] }
    }

    return null
  }

  /**
   * Atomically verify scope `deletion_epoch`, source tombstones, optional job lease/fence,
   * single-value slot serialization, and bitemporal closure, then commit Stage 4 actions.
   * @param input - Consolidation commit payload.
   * @param leaseAssertion - Optional job lease assertion checked inside the same transaction.
   * @returns Newly committed fact version records.
   */
  async commitConsolidation(
    input: AtomicConsolidationCommitInput,
    leaseAssertion?: JobLeaseAssertion,
  ): Promise<readonly FactVersionRecord[]> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      if (leaseAssertion !== undefined) {
        this.#assertJobLeaseInTx(input.tenant_id, {
          ...leaseAssertion,
          now_iso: leaseAssertion.now_iso ?? input.now_iso,
        })
      }

      const scope = this.#ensureScopeInTx(input.tenant_id, input.namespace, input.now_iso)
      if (scope.deletion_epoch !== input.expected_scope_epoch) {
        throw new EmbeddedMemoryError(
          'SOURCE_REVOKED',
          `Scope deletion_epoch advanced (${String(input.expected_scope_epoch)} -> ${String(scope.deletion_epoch)}); aborting stale consolidation`,
          { expected_scope_epoch: input.expected_scope_epoch, actual_scope_epoch: scope.deletion_epoch },
        )
      }

      const allSourceObsIds = new Set<string>(input.source_observation_ids)
      for (const entry of input.actions) {
        for (const ref of entry.action.source_refs) {
          allSourceObsIds.add(ref.observation_id)
        }
      }
      for (const obsId of allSourceObsIds) {
        if (this.#isTombstonedInTx(input.tenant_id, obsId)) {
          throw new EmbeddedMemoryError(
            'SOURCE_REVOKED',
            `Source observation "${obsId}" was tombstoned before consolidation commit`,
            { observation_id: obsId },
          )
        }
        const obsState = queryOneRow(
          this.#db,
          'SELECT retention_status FROM observations WHERE tenant_id = ? AND observation_id = ?',
          input.tenant_id,
          obsId,
        )
        if (obsState !== undefined && (obsState['retention_status'] === 'tombstoned' || obsState['retention_status'] === 'purged')) {
          throw new EmbeddedMemoryError(
            'SOURCE_REVOKED',
            `Source observation "${obsId}" is ${colString(obsState['retention_status'])}`,
            { observation_id: obsId },
          )
        }
      }

      const insertFact = this.#db.prepare(
        `INSERT INTO fact_versions (
           tenant_id, fact_id, revision, namespace, slot_key, proposition_key, cardinality,
           subject_id, predicate, epistemic_kind, epistemic_status, retention_status, statement,
           valid_from, valid_to, recorded_from, recorded_to, supersedes_fact_id, mandatory_constraint,
           embedding_space_id, needs_revalidation, is_latest, relation_kind, record_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      )

      const insertEvidence = this.#db.prepare(
        `INSERT OR IGNORE INTO evidence_edges (
           tenant_id, edge_id, namespace, parent_type, parent_id, child_type, child_id,
           relation, original_source_id, evidence_family_id, created_at
         ) VALUES (?, ?, ?, 'observation', ?, 'fact', ?, 'supports', ?, ?, ?)`,
      )

      const persistFactRow = (
        row: FactVersionRecord,
        embeddingVector: readonly number[] | undefined,
      ): void => {
        const isLatestFlag = row.is_latest === false || row.valid_to !== null || row.recorded_to !== null || row.epistemic_status === 'superseded' || row.epistemic_status === 'invalidated' ? 0 : 1
        insertFact.run(
          row.tenant_id,
          row.fact_id,
          row.revision,
          row.namespace,
          row.slot_key,
          row.proposition_key,
          row.cardinality,
          row.subject_id,
          row.predicate,
          row.epistemic_kind,
          row.epistemic_status,
          row.retention_status,
          row.statement,
          row.valid_from,
          row.valid_to,
          row.recorded_from,
          row.recorded_to,
          row.supersedes_fact_id,
          row.mandatory_constraint ? 1 : 0,
          row.embedding_space_id ?? null,
          isLatestFlag,
          row.relation_kind ?? null,
          JSON.stringify(row),
        )
        for (const ref of row.source_refs) {
          insertEvidence.run(
            row.tenant_id,
            mintId('ev'),
            row.namespace,
            ref.observation_id,
            row.fact_id,
            ref.original_source_id ?? ref.observation_id,
            ref.evidence_family_id ?? ref.original_source_id ?? ref.observation_id,
            row.recorded_from,
          )
        }
        this.#upsertFtsDocInTx({
          tenantId: row.tenant_id,
          namespace: row.namespace,
          objectKind: 'fact',
          objectId: row.fact_id,
          revision: row.revision,
          text: `${row.subject_id} ${row.predicate} ${row.statement}`,
        })
        if (
          row.embedding_space_id !== undefined
          && row.embedding_space_id !== null
          && embeddingVector !== undefined
        ) {
          this.#upsertEmbeddingInTx({
            tenantId: row.tenant_id,
            namespace: row.namespace,
            objectKind: 'fact',
            objectId: row.fact_id,
            revision: row.revision,
            chunkIndex: 0,
            chunkStart: null,
            chunkEnd: null,
            embeddingSpaceId: row.embedding_space_id,
            vector: embeddingVector,
            nowIso: row.recorded_from,
          })
        }
      }

      const closeCurrentFactRow = (row: FactVersionRecord, nowIso: string): void => {
        const closedRow: FactVersionRecord = { ...row, recorded_to: nowIso, is_latest: false }
        this.#db
          .prepare(
            `UPDATE fact_versions
             SET recorded_to = ?, is_latest = 0, record_json = ?
             WHERE tenant_id = ? AND fact_id = ? AND revision = ?`,
          )
          .run(nowIso, JSON.stringify(closedRow), row.tenant_id, row.fact_id, row.revision)
      }

      const loadCurrentFact = (factId: string): FactVersionRecord => {
        const found = queryOneRow(
          this.#db,
          `SELECT record_json FROM fact_versions
           WHERE tenant_id = ? AND fact_id = ? AND recorded_to IS NULL
           ORDER BY revision DESC LIMIT 1`,
          input.tenant_id,
          factId,
        )
        if (found === undefined) {
          throw new EmbeddedMemoryError('VERSION_CONFLICT', `Target fact "${factId}" is not current`, { fact_id: factId })
        }
        return parseJsonGuarded(found['record_json'], 'fact_versions.record_json', isFactVersionRecord)
      }

      const out: FactVersionRecord[] = []
      for (const entry of input.actions) {
        const { action } = entry
        const nowIso = input.now_iso
        const validFrom = action.valid_from ?? nowIso

        if (action.kind === 'new') {
          let initialStatus: FactVersionRecord['epistemic_status'] =
            action.proposition.epistemic_kind === 'inference' || action.proposition.epistemic_kind === 'prediction'
              ? 'hypothesis'
              : 'supported'

          if (action.proposition.cardinality === 'single' && initialStatus === 'supported') {
            const activeRows = queryAllRows(
              this.#db,
              `SELECT fact_id, proposition_key, valid_from, valid_to FROM fact_versions
               WHERE tenant_id = ? AND namespace = ? AND slot_key = ?
                 AND recorded_to IS NULL
                 AND epistemic_status = 'supported'
                 AND retention_status = 'active'`,
              input.tenant_id,
              input.namespace,
              entry.slot_key,
            )
            const conflicting = activeRows.find(
              r =>
                colString(r['proposition_key']) !== entry.proposition_key
                && validIntervalsOverlap(
                  colString(r['valid_from']),
                  colNullableString(r['valid_to']),
                  validFrom,
                  action.valid_to,
                ),
            )
            if (conflicting !== undefined) {
              if (action.on_conflict === 'record_disputed') {
                initialStatus = 'disputed'
              } else {
                throw new EmbeddedMemoryError(
                  'SLOT_CONFLICT',
                  `Single-value slot "${entry.slot_key}" already holds overlapping active fact "${colString(conflicting['fact_id'])}"`,
                  { slot_key: entry.slot_key, existing_fact_id: colString(conflicting['fact_id']) },
                )
              }
            }
          }

          const factId = mintId('fact')
          const row: FactVersionRecord = {
            fact_id: factId,
            revision: 1,
            tenant_id: input.tenant_id,
            namespace: input.namespace,
            slot_key: entry.slot_key,
            proposition_key: entry.proposition_key,
            cardinality: action.proposition.cardinality,
            subject_id: action.proposition.subject_id,
            predicate: action.proposition.predicate,
            value: action.proposition.value,
            qualifiers: action.proposition.qualifiers,
            polarity: action.proposition.polarity,
            modality: action.proposition.modality,
            category: action.proposition.category,
            epistemic_kind: action.proposition.epistemic_kind,
            epistemic_status: initialStatus,
            retention_status: 'active',
            statement: action.proposition.statement,
            valid_from: validFrom,
            valid_to: action.valid_to,
            time_precision: action.time_precision,
            time_basis: action.time_basis,
            recorded_from: nowIso,
            recorded_to: null,
            source_refs: action.source_refs,
            independent_evidence_families: entry.independent_families,
            fact_confidence: null,
            confidence_kind: 'not_calibrated',
            supersedes_fact_id: null,
            mandatory_constraint: action.mandatory_constraint === true,
            model_run_id: entry.model_run_id,
            embedding_space_id: entry.embedding_space_id ?? null,
            ...(entry.embedding_vector === undefined ? {} : { embedding_vector: entry.embedding_vector }),
          }
          persistFactRow(row, entry.embedding_vector)
          out.push(row)
          this.#appendNamespaceLogInTx({
            tenantId: input.tenant_id,
            namespace: input.namespace,
            eventType: initialStatus === 'disputed' ? 'fact.disputed' : 'fact.created',
            objectType: 'fact',
            objectId: row.fact_id,
            objectRevision: row.revision,
            payload: { slot_key: row.slot_key },
            nowIso,
          })
        } else if (action.kind === 'reinforce' && action.target_fact_id !== null) {
          const existing = loadCurrentFact(action.target_fact_id)
          if (action.expected_target_revision !== undefined && existing.revision !== action.expected_target_revision) {
            throw new EmbeddedMemoryError(
              'VERSION_CONFLICT',
              `Revision mismatch on "${existing.fact_id}": expected ${String(action.expected_target_revision)}, got ${String(existing.revision)}`,
            )
          }
          const mergedFamilies = [...new Set([...existing.independent_evidence_families, ...entry.independent_families])].sort()
          const existingRefKeys = new Set(existing.source_refs.map(r => `${r.observation_id}:${String(r.start)}:${String(r.end)}`))
          const addedRefs = action.source_refs.filter(r => !existingRefKeys.has(`${r.observation_id}:${String(r.start)}:${String(r.end)}`))
          closeCurrentFactRow(existing, nowIso)
          const reinforced: FactVersionRecord = {
            ...existing,
            revision: existing.revision + 1,
            recorded_from: nowIso,
            recorded_to: null,
            source_refs: [...existing.source_refs, ...addedRefs],
            independent_evidence_families: mergedFamilies,
            model_run_id: entry.model_run_id,
          }
          persistFactRow(reinforced, entry.embedding_vector ?? existing.embedding_vector)
          out.push(reinforced)
          this.#appendNamespaceLogInTx({
            tenantId: input.tenant_id,
            namespace: input.namespace,
            eventType: 'fact.reinforced',
            objectType: 'fact',
            objectId: reinforced.fact_id,
            objectRevision: reinforced.revision,
            payload: { slot_key: reinforced.slot_key },
            nowIso,
          })
        } else if (action.kind === 'update' && action.target_fact_id !== null) {
          const oldRow = loadCurrentFact(action.target_fact_id)
          if (action.expected_target_revision !== undefined && oldRow.revision !== action.expected_target_revision) {
            throw new EmbeddedMemoryError(
              'VERSION_CONFLICT',
              `Revision mismatch on "${oldRow.fact_id}": expected ${String(action.expected_target_revision)}, got ${String(oldRow.revision)}`,
            )
          }
          closeCurrentFactRow(oldRow, nowIso)

          const oldValidEnd = Date.parse(validFrom) > Date.parse(oldRow.valid_from) ? validFrom : nowIso
          const closedHistoricalRow: FactVersionRecord = {
            ...oldRow,
            revision: oldRow.revision + 1,
            valid_to: oldValidEnd,
            recorded_from: nowIso,
            recorded_to: null,
            epistemic_status: 'superseded',
            model_run_id: entry.model_run_id,
          }
          persistFactRow(closedHistoricalRow, oldRow.embedding_vector)

          const newFactId = mintId('fact')
          const newRow: FactVersionRecord = {
            fact_id: newFactId,
            revision: 1,
            tenant_id: input.tenant_id,
            namespace: input.namespace,
            slot_key: entry.slot_key,
            proposition_key: entry.proposition_key,
            cardinality: action.proposition.cardinality,
            subject_id: action.proposition.subject_id,
            predicate: action.proposition.predicate,
            value: action.proposition.value,
            qualifiers: action.proposition.qualifiers,
            polarity: action.proposition.polarity,
            modality: action.proposition.modality,
            category: action.proposition.category,
            epistemic_kind: action.proposition.epistemic_kind,
            epistemic_status: 'supported',
            retention_status: 'active',
            statement: action.proposition.statement,
            valid_from: validFrom,
            valid_to: action.valid_to,
            time_precision: action.time_precision,
            time_basis: action.time_basis,
            recorded_from: nowIso,
            recorded_to: null,
            source_refs: action.source_refs,
            independent_evidence_families: entry.independent_families,
            fact_confidence: null,
            confidence_kind: 'not_calibrated',
            supersedes_fact_id: oldRow.fact_id,
            change_type: action.change_type ?? 'supersedes',
            mandatory_constraint: action.mandatory_constraint ?? oldRow.mandatory_constraint,
            model_run_id: entry.model_run_id,
            embedding_space_id: entry.embedding_space_id ?? null,
            ...(entry.embedding_vector === undefined ? {} : { embedding_vector: entry.embedding_vector }),
          }
          persistFactRow(newRow, entry.embedding_vector)
          out.push(newRow)
          this.#appendNamespaceLogInTx({
            tenantId: input.tenant_id,
            namespace: input.namespace,
            eventType: 'fact.updated',
            objectType: 'fact',
            objectId: newRow.fact_id,
            objectRevision: newRow.revision,
            payload: { supersedes_fact_id: oldRow.fact_id, slot_key: newRow.slot_key },
            nowIso,
          })
        } else if (action.kind === 'invalidate' && action.target_fact_id !== null) {
          const oldRow = loadCurrentFact(action.target_fact_id)
          if (action.expected_target_revision !== undefined && oldRow.revision !== action.expected_target_revision) {
            throw new EmbeddedMemoryError(
              'VERSION_CONFLICT',
              `Revision mismatch on "${oldRow.fact_id}": expected ${String(action.expected_target_revision)}, got ${String(oldRow.revision)}`,
            )
          }
          closeCurrentFactRow(oldRow, nowIso)
          const invalidated: FactVersionRecord = {
            ...oldRow,
            revision: oldRow.revision + 1,
            valid_to: validFrom,
            recorded_from: nowIso,
            recorded_to: null,
            epistemic_status: 'invalidated',
            model_run_id: entry.model_run_id,
          }
          persistFactRow(invalidated, oldRow.embedding_vector)
          out.push(invalidated)
          this.#appendNamespaceLogInTx({
            tenantId: input.tenant_id,
            namespace: input.namespace,
            eventType: 'fact.invalidated',
            objectType: 'fact',
            objectId: invalidated.fact_id,
            objectRevision: invalidated.revision,
            payload: { slot_key: invalidated.slot_key },
            nowIso,
          })
        } else {
          this.#appendNamespaceLogInTx({
            tenantId: input.tenant_id,
            namespace: input.namespace,
            eventType: `fact.${action.kind}`,
            objectType: 'fact',
            objectId: action.target_fact_id ?? 'noop',
            objectRevision: 1,
            payload: { slot_key: entry.slot_key },
            nowIso,
          })
        }
      }

      return out
    })
  }

  // ---------------------------------------------------------------------------
  // MemoryStoragePort: SQLite FTS5 BM25 & Space-Isolated Dense Search
  // ---------------------------------------------------------------------------

  #isCandidateVisibleInTx(
    tenantId: string,
    objectKind: 'fact' | 'episode' | 'procedure',
    objectId: string,
    revision: number,
    validTime: ValidTimeFilter,
    recordedCutoffIso: string,
    activeOnly = false,
  ): boolean {
    if (this.#isTombstonedInTx(tenantId, objectId)) return false
    if (objectKind === 'fact') {
      const row = queryOneRow(
        this.#db,
        `SELECT retention_status, epistemic_status, valid_from, valid_to, recorded_from, recorded_to, is_latest, record_json
         FROM fact_versions
         WHERE tenant_id = ? AND fact_id = ? AND revision = ?`,
        tenantId,
        objectId,
        revision,
      )
      if (row === undefined || colString(row['retention_status']) !== 'active') return false
      if (activeOnly) {
        const status = colString(row['epistemic_status'])
        if (
          colNullableString(row['valid_to']) !== null
          || colNullableString(row['recorded_to']) !== null
          || colNumber(row['is_latest'], 1) === 0
          || status === 'superseded'
          || status === 'invalidated'
        ) {
          return false
        }
        const parsedFact = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
        if (parsedFact.is_latest === false) return false
      }
      return isFactBitemporallyVisible(
        {
          valid_from: colString(row['valid_from']),
          valid_to: colNullableString(row['valid_to']),
          recorded_from: colString(row['recorded_from']),
          recorded_to: colNullableString(row['recorded_to']),
        },
        validTime,
        recordedCutoffIso,
      )
    }
    if (objectKind === 'episode') {
      const row = queryOneRow(
        this.#db,
        `SELECT retention_status, created_at FROM episodes
         WHERE tenant_id = ? AND episode_id = ? AND revision = ?`,
        tenantId,
        objectId,
        revision,
      )
      if (row === undefined || colString(row['retention_status']) !== 'active') return false
      return Date.parse(colString(row['created_at'])) <= Date.parse(recordedCutoffIso)
    }
    const row = queryOneRow(
      this.#db,
      `SELECT retention_status FROM procedure_versions
       WHERE tenant_id = ? AND procedure_id = ? AND revision = ?`,
      tenantId,
      objectId,
      revision,
    )
    return row !== undefined && colString(row['retention_status']) === 'active'
  }

  /**
   * Execute real SQLite FTS5 Okapi BM25 lexical search (multilingual n-grams + code identifiers)
   * filtered strictly by tenant, authorized namespaces, tombstones, retention status, and bitemporal cutoffs.
   * @param input - BM25 search parameters.
   * @returns Ranked search hits with positive BM25 scores.
   */
  async searchBm25(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query: string
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly limit: number
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly StorageSearchHit[]> {
    this.#assertOpen()
    if (input.namespaces.length === 0 || input.limit <= 0) return []
    const matchExpr = buildSafeFts5MatchQuery(input.query, this.#spec.ftsTokenizer)
    if (matchExpr === null) return []

    const placeholders = sqlPlaceholders(input.namespaces.length)
    const rawLimit = Math.max(
      input.limit * this.#spec.ftsTokenizer.bm25CandidateMultiplier,
      this.#spec.ftsTokenizer.bm25CandidateFloor,
    )
    const rows = queryAllRows(
      this.#db,
      `SELECT doc_key, namespace, object_kind, object_id, revision, chunk_start, chunk_end,
              -bm25(memory_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, ${String(this.#spec.ftsTokenizer.cjkColumnWeight)}, ${String(this.#spec.ftsTokenizer.codeColumnWeight)}) AS bm25_score
       FROM memory_fts
       WHERE memory_fts MATCH ?
         AND tenant_id = ?
         AND namespace IN (${placeholders})
       ORDER BY bm25_score DESC, doc_key ASC
       LIMIT ?`,
      matchExpr,
      input.tenant_id,
      ...input.namespaces,
      rawLimit,
    )

    const scored: {
      readonly memory_version_id: string
      readonly object_id: string
      readonly revision: number
      readonly object_kind: 'fact' | 'episode' | 'procedure'
      readonly namespace: QualifiedNamespace
      readonly raw_score: number
      readonly chunk_offset?: { readonly start: number; readonly end: number } | undefined
    }[] = []
    const seen = new Set<string>()

    for (const r of rows) {
      const objectKind = parseSearchObjectKind(r['object_kind'])
      const objectId = colString(r['object_id'])
      const revision = Number(r['revision'])
      const namespace = parseQualifiedNamespace(r['namespace'])
      const score = colNumber(r['bm25_score'], 0)
      if (score <= 0) continue
      if (
        !this.#isCandidateVisibleInTx(
          input.tenant_id,
          objectKind,
          objectId,
          revision,
          input.valid_time,
          input.recorded_time_cutoff,
          input.activeOnly === true,
        )
      ) {
        continue
      }
      const chunkStartRaw = colString(r['chunk_start'])
      const chunkEndRaw = colString(r['chunk_end'])
      const hasChunk = chunkStartRaw.length > 0 && chunkEndRaw.length > 0
      const versionId = versionIdOf(objectKind, objectId, revision)
      const dedupKey = hasChunk ? `${versionId}:${chunkStartRaw}:${chunkEndRaw}` : versionId
      if (seen.has(dedupKey)) continue
      seen.add(dedupKey)
      scored.push({
        memory_version_id: versionId,
        object_id: objectId,
        revision,
        object_kind: objectKind,
        namespace,
        raw_score: score,
        ...(hasChunk ? { chunk_offset: { start: Number(chunkStartRaw), end: Number(chunkEndRaw) } } : {}),
      })
    }

    scored.sort((a, b) => b.raw_score - a.raw_score || a.memory_version_id.localeCompare(b.memory_version_id))
    return scored.slice(0, input.limit).map((hit, idx) => ({
      ...hit,
      rank: idx + 1,
    }))
  }

  /**
   * Execute exact cosine similarity search strictly inside one `embedding_space_id`,
   * never mixing vectors from another embedding model even at identical dimensions.
   * @param input - Dense vector search parameters.
   * @returns Ranked hits with exact cosine similarity scores.
   */
  async searchDense(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query_vector: readonly number[]
    readonly embedding_space_id: string
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly limit: number
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly StorageSearchHit[]> {
    this.#assertOpen()
    if (input.namespaces.length === 0 || input.limit <= 0) return []
    const queryNorm = validateAndNormVector(input.query_vector, input.embedding_space_id, this.#spec.vectorGuard)

    const spaceRow = queryOneRow(
      this.#db,
      'SELECT dimensions FROM embedding_spaces WHERE tenant_id = ? AND embedding_space_id = ?',
      input.tenant_id,
      input.embedding_space_id,
    )
    if (spaceRow !== undefined) {
      const expectedDim = colNumber(spaceRow['dimensions'], -1)
      if (expectedDim !== input.query_vector.length) {
        throw new EmbeddedMemoryError(
          'EMBEDDING_SPACE_ERROR',
          `Query vector dimension ${String(input.query_vector.length)} does not match space "${input.embedding_space_id}" (${String(expectedDim)})`,
          { embedding_space_id: input.embedding_space_id, expectedDim, actualDim: input.query_vector.length },
        )
      }
    }

    const placeholders = sqlPlaceholders(input.namespaces.length)
    const rows = queryAllRows(
      this.#db,
      `SELECT object_kind, object_id, revision, chunk_start, chunk_end, namespace, vector_blob
       FROM embedding_records
       WHERE tenant_id = ?
         AND embedding_space_id = ?
         AND namespace IN (${placeholders})`,
      input.tenant_id,
      input.embedding_space_id,
      ...input.namespaces,
    )

    const scored: {
      readonly memory_version_id: string
      readonly object_id: string
      readonly revision: number
      readonly object_kind: 'fact' | 'episode' | 'procedure'
      readonly namespace: QualifiedNamespace
      readonly raw_score: number
      readonly chunk_offset?: { readonly start: number; readonly end: number } | undefined
    }[] = []

    for (const r of rows) {
      const blob = colUint8Array(r['vector_blob'])
      if (blob === null) continue
      const sim = cosineSimilarityBlob(blob, input.query_vector, queryNorm, this.#spec.vectorGuard)
      if (sim === null || sim <= -1) continue
      const objectKind = parseSearchObjectKind(r['object_kind'])
      const objectId = colString(r['object_id'])
      const revision = colNumber(r['revision'], 1)
      if (
        !this.#isCandidateVisibleInTx(
          input.tenant_id,
          objectKind,
          objectId,
          revision,
          input.valid_time,
          input.recorded_time_cutoff,
          input.activeOnly === true,
        )
      ) {
        continue
      }
      const chunkStart = r['chunk_start']
      const chunkEnd = r['chunk_end']
      const hasChunk = typeof chunkStart === 'number' && typeof chunkEnd === 'number'
      scored.push({
        memory_version_id: versionIdOf(objectKind, objectId, revision),
        object_id: objectId,
        revision,
        object_kind: objectKind,
        namespace: parseQualifiedNamespace(r['namespace']),
        raw_score: sim,
        ...(hasChunk ? { chunk_offset: { start: chunkStart, end: chunkEnd } } : {}),
      })
    }

    scored.sort((a, b) => b.raw_score - a.raw_score || a.memory_version_id.localeCompare(b.memory_version_id))
    return scored.slice(0, input.limit).map((hit, idx) => ({
      ...hit,
      rank: idx + 1,
    }))
  }

  /**
   * Authoritatively re-verify live versions, ACL, lineage, and tombstones for candidate IDs,
   * including `F:`, `E:`, `P:`, Layer 0 `L0:<passage_id>:v1`, and `T:<trajectory_id>:v1`.
   * @param tenantId - Tenant identifier.
   * @param namespaces - Authorized namespaces.
   * @param candidateVersionIds - Candidate version IDs or raw object IDs.
   * @param validTime - Bitemporal valid-time predicate.
   * @param recordedCutoffIso - Recorded-time cutoff.
   * @returns Map from canonical `memory_version_id` to hydrated {@link RetrievalCandidate}.
   */
  async verifyLiveCandidates(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    candidateVersionIds: readonly string[],
    validTime: ValidTimeFilter,
    recordedCutoffIso: string,
  ): Promise<ReadonlyMap<string, RetrievalCandidate>> {
    this.#assertOpen()
    const out = new Map<string, RetrievalCandidate>()
    if (namespaces.length === 0 || candidateVersionIds.length === 0) return out
    const wanted = new Set(candidateVersionIds)
    const rawIds = [...new Set(candidateVersionIds.map(extractRawObjectId))]
    const nsPh = sqlPlaceholders(namespaces.length)
    const idPh = sqlPlaceholders(rawIds.length)

    const factRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM fact_versions
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND fact_id IN (${idPh}) AND retention_status = 'active'`,
      tenantId,
      ...namespaces,
      ...rawIds,
    )
    for (const r of factRows) {
      const f = parseJsonGuarded(r['record_json'], 'fact_versions.record_json', isFactVersionRecord)
      const vid = versionIdOf('fact', f.fact_id, f.revision)
      if (!wanted.has(vid) && !wanted.has(f.fact_id)) continue
      if (this.#isTombstonedInTx(tenantId, f.fact_id)) continue
      if (!isFactBitemporallyVisible(f, validTime, recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: f.fact_id,
        revision: f.revision,
        object_kind: 'fact',
        namespace: f.namespace,
        text: f.statement,
        epistemic_kind: f.epistemic_kind,
        epistemic_status: f.epistemic_status,
        valid_from: f.valid_from,
        valid_to: f.valid_to,
        recorded_from: f.recorded_from,
        source_refs: f.source_refs,
        mandatory_constraint: f.mandatory_constraint,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
      })
    }

    const epRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM episodes
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND episode_id IN (${idPh}) AND retention_status = 'active'`,
      tenantId,
      ...namespaces,
      ...rawIds,
    )
    for (const r of epRows) {
      const ep = parseJsonGuarded(r['record_json'], 'episodes.record_json', isEpisodeRecord)
      const vid = versionIdOf('episode', ep.episode_id, ep.revision)
      if (!wanted.has(vid) && !wanted.has(ep.episode_id)) continue
      if (this.#isTombstonedInTx(tenantId, ep.episode_id)) continue
      if (Date.parse(ep.created_at) > Date.parse(recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: ep.episode_id,
        revision: ep.revision,
        object_kind: 'episode',
        namespace: ep.namespace,
        text: `${ep.title}: ${ep.summary}`,
        epistemic_kind: 'observed_fact',
        epistemic_status: 'supported',
        valid_from: ep.event_start_time,
        valid_to: ep.event_end_time,
        recorded_from: ep.created_at,
        source_refs: ep.summary_claims.flatMap(c => c.source_refs),
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
      })
    }

    const procRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM procedure_versions
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND procedure_id IN (${idPh}) AND retention_status = 'active'`,
      tenantId,
      ...namespaces,
      ...rawIds,
    )
    for (const r of procRows) {
      const p = parseJsonGuarded(r['record_json'], 'procedure_versions.record_json', isProceduralMemoryRecord)
      const vid = versionIdOf('procedure', p.procedure_id, p.revision)
      if (!wanted.has(vid) && !wanted.has(p.procedure_id)) continue
      if (this.#isTombstonedInTx(tenantId, p.procedure_id)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: p.procedure_id,
        revision: p.revision,
        object_kind: 'procedure',
        namespace: p.namespace,
        text: `[procedure:${p.goal_type}] steps: ${p.steps.join(' -> ')}`,
        epistemic_kind: 'observed_fact',
        epistemic_status: 'supported',
        valid_from: p.created_at,
        valid_to: null,
        recorded_from: p.updated_at,
        source_refs: [],
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
        environment_fingerprint: p.environment_fingerprint,
        preconditions: p.preconditions,
        validation_status: p.validation_status,
      })
    }

    // Layer 0 raw passages (`L0:<passage_id>:v1`).
    const passageRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM raw_passages
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND passage_id IN (${idPh}) AND retention_status = 'active'`,
      tenantId,
      ...namespaces,
      ...rawIds,
    )
    for (const r of passageRows) {
      const p = parseJsonGuarded(r['record_json'], 'raw_passages.record_json', isRawPassageRecord)
      const vid = `L0:${p.passage_id}:v1`
      if (!wanted.has(vid) && !wanted.has(p.passage_id)) continue
      if (this.#isTombstonedInTx(tenantId, p.passage_id) || this.#isTombstonedInTx(tenantId, p.observation_id)) continue
      const effectiveValidFrom = p.event_time ?? p.recorded_at
      if (
        !isFactBitemporallyVisible(
          { valid_from: effectiveValidFrom, valid_to: null, recorded_from: p.recorded_at, recorded_to: null },
          validTime,
          recordedCutoffIso,
        )
      ) {
        continue
      }
      out.set(vid, {
        memory_version_id: vid,
        object_id: p.passage_id,
        revision: 1,
        object_kind: 'raw_passage',
        namespace: p.namespace,
        text: p.indexed_text,
        epistemic_kind: p.epistemic_role === 'tool_observed' ? 'observed_fact' : 'reported_fact',
        epistemic_status: 'supported',
        valid_from: p.event_time,
        valid_to: null,
        recorded_from: p.recorded_at,
        source_refs: [
          {
            observation_id: p.observation_id,
            passage_id: p.passage_id,
            start: p.start_code_point,
            end: p.end_code_point,
            source_content_hash: p.content_hash,
          },
        ],
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
      })
    }

    // Structured trajectories (`T:<trajectory_id>:v1`).
    const trajRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM trajectories
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND trajectory_id IN (${idPh}) AND retention_status = 'active'`,
      tenantId,
      ...namespaces,
      ...rawIds,
    )
    for (const r of trajRows) {
      const t = parseJsonGuarded(r['record_json'], 'trajectories.record_json', isTrajectoryRecord)
      const vid = `T:${t.trajectory_id}:v1`
      if (!wanted.has(vid) && !wanted.has(t.trajectory_id)) continue
      if (this.#isTombstonedInTx(tenantId, t.trajectory_id) || this.#isTombstonedInTx(tenantId, t.observation_id)) continue
      if (Date.parse(t.recorded_at) > Date.parse(recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: t.trajectory_id,
        revision: 1,
        object_kind: 'trajectory',
        namespace: t.namespace,
        text: `[env:${t.environment_id}] [${t.domain}] goal=${t.goal} action=${t.action_taken} outcome=${t.outcome}${t.pitfall_or_constraint === null ? '' : ` pitfall=${t.pitfall_or_constraint}`}`,
        epistemic_kind: 'observed_fact',
        epistemic_status: 'supported',
        valid_from: t.event_time,
        valid_to: null,
        recorded_from: t.recorded_at,
        source_refs: t.source_refs,
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
        environment_fingerprint: t.environment_id,
        preconditions: t.preconditions,
      })
    }

    // v3 MemCells (`MC:<memcell_id>:v1`).
    const mcRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM memcells
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND memcell_id IN (${idPh}) AND retention_status = 'active'`,
      tenantId,
      ...namespaces,
      ...rawIds,
    )
    for (const r of mcRows) {
      const mc = parseJsonGuarded(r['record_json'], 'memcells.record_json', isMemCellRecord)
      const vid = `MC:${mc.memcell_id}:v1`
      if (!wanted.has(vid) && !wanted.has(mc.memcell_id)) continue
      if (this.#isTombstonedInTx(tenantId, mc.memcell_id)) continue
      if (mc.observation_ids.some(oid => this.#isTombstonedInTx(tenantId, oid))) continue
      if (Date.parse(mc.created_at) > Date.parse(recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: mc.memcell_id,
        revision: 1,
        object_kind: 'memcell',
        namespace: mc.namespace,
        text: mc.text,
        epistemic_kind: 'observed_fact',
        epistemic_status: 'supported',
        valid_from: mc.time_start,
        valid_to: mc.time_end,
        recorded_from: mc.created_at,
        source_refs: mc.observation_ids.map(oid => ({
          observation_id: oid,
          start: 0,
          end: mc.text.length,
          source_content_hash: mc.content_hash,
        })),
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
        memcell_id: mc.memcell_id,
      })
    }

    // v3 Mental Models (`MM:<model_id>:v1`).
    const mmRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM mental_models
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND model_id IN (${idPh}) AND retention_status = 'active'`,
      tenantId,
      ...namespaces,
      ...rawIds,
    )
    for (const r of mmRows) {
      const mm = parseJsonGuarded(r['record_json'], 'mental_models.record_json', isMentalModelRecord)
      const vid = `MM:${mm.model_id}:v1`
      if (!wanted.has(vid) && !wanted.has(mm.model_id)) continue
      if (
        this.#isTombstonedInTx(tenantId, mm.model_id)
        || mm.source_observation_ids.some(oid => this.#isTombstonedInTx(tenantId, oid))
        || mm.source_fact_ids.some(fid => this.#isTombstonedInTx(tenantId, fid))
        || mm.source_memcell_ids.some(mcid => this.#isTombstonedInTx(tenantId, mcid))
      ) {
        continue
      }
      if (Date.parse(mm.updated_at) > Date.parse(recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: mm.model_id,
        revision: mm.version,
        object_kind: 'mental_model',
        namespace: mm.namespace,
        text: `${mm.title}\n${mm.content}`,
        epistemic_kind: 'inference',
        epistemic_status: 'supported',
        valid_from: mm.updated_at,
        valid_to: null,
        recorded_from: mm.updated_at,
        source_refs: mm.source_observation_ids.map(oid => ({
          observation_id: oid,
          start: 0,
          end: mm.content.length,
          source_content_hash: mm.content_hash,
        })),
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
        mental_model_key: mm.model_key,
        mental_model_kind: mm.model_kind,
        title: mm.title,
      })
    }

    return out
  }

  /**
   * Execute the final read linearization gate transaction (Section 19.5):
   * checks active read barriers, re-verifies tombstones/retention/ACL (including parent
   * observations of `L0:` passages and `T:` trajectories), persists `retrieval_runs` and
   * `memory_exposures` (`retrieved >= presented >= used >= beneficial`), and returns the receipt.
   * @param input - Linearization gate request.
   * @returns Durable exposure receipt.
   */
  async finalizeReadLinearization(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query_id: string
    readonly context_pack_id: string
    readonly retrieved_ids: readonly string[]
    readonly presented_ids: readonly string[]
    readonly candidate_namespaces?: Readonly<Record<string, QualifiedNamespace>> | undefined
    readonly now_iso: string
  }): Promise<ExposureReceipt> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const sortedNamespaces = [...new Set(input.namespaces)].sort()
      const nsSet = new Set<string>(sortedNamespaces)
      const scopeEpochs: Record<string, number> = {}
      const nowMs = Date.parse(input.now_iso)

      for (const ns of sortedNamespaces) {
        const scope = this.#ensureScopeInTx(input.tenant_id, ns, input.now_iso)
        if (scope.read_barrier_until !== null && Date.parse(scope.read_barrier_until) > nowMs) {
          throw new EmbeddedMemoryError(
            'READ_BARRIER_ACTIVE',
            `Read barrier active on scope "${ns}" until ${scope.read_barrier_until}`,
            { namespace: ns, read_barrier_until: scope.read_barrier_until },
          )
        }
        scopeEpochs[ns] = scope.deletion_epoch
      }

      const removed: string[] = []
      const kept: string[] = []
      for (const pid of input.presented_ids) {
        const candidateNs = input.candidate_namespaces?.[pid]
        if (candidateNs !== undefined && !nsSet.has(candidateNs)) {
          removed.push(pid)
          continue
        }
        const rawId = extractRawObjectId(pid)
        if (this.#isTombstonedInTx(input.tenant_id, pid) || this.#isTombstonedInTx(input.tenant_id, rawId)) {
          removed.push(pid)
          continue
        }
        if (pid.startsWith('F:')) {
          const row = queryOneRow(
            this.#db,
            'SELECT retention_status FROM fact_versions WHERE tenant_id = ? AND fact_id = ? ORDER BY revision DESC LIMIT 1',
            input.tenant_id,
            rawId,
          )
          if (row !== undefined && (row['retention_status'] === 'tombstoned' || row['retention_status'] === 'purged')) {
            removed.push(pid)
            continue
          }
        } else if (pid.startsWith('E:')) {
          const row = queryOneRow(
            this.#db,
            'SELECT retention_status FROM episodes WHERE tenant_id = ? AND episode_id = ? ORDER BY revision DESC LIMIT 1',
            input.tenant_id,
            rawId,
          )
          if (row !== undefined && (row['retention_status'] === 'tombstoned' || row['retention_status'] === 'purged')) {
            removed.push(pid)
            continue
          }
        } else if (pid.startsWith('L0:')) {
          const row = queryOneRow(
            this.#db,
            'SELECT observation_id, namespace, retention_status FROM raw_passages WHERE tenant_id = ? AND passage_id = ?',
            input.tenant_id,
            rawId,
          )
          if (
            row !== undefined
            && (row['retention_status'] !== 'active'
              || !nsSet.has(colString(row['namespace']))
              || this.#isTombstonedInTx(input.tenant_id, colString(row['observation_id'])))
          ) {
            removed.push(pid)
            continue
          }
        } else if (pid.startsWith('T:')) {
          const row = queryOneRow(
            this.#db,
            'SELECT observation_id, namespace, retention_status FROM trajectories WHERE tenant_id = ? AND trajectory_id = ?',
            input.tenant_id,
            rawId,
          )
          if (
            row !== undefined
            && (row['retention_status'] !== 'active'
              || !nsSet.has(colString(row['namespace']))
              || this.#isTombstonedInTx(input.tenant_id, colString(row['observation_id'])))
          ) {
            removed.push(pid)
            continue
          }
        } else if (pid.startsWith('MC:')) {
          const row = queryOneRow(
            this.#db,
            'SELECT namespace, retention_status, record_json FROM memcells WHERE tenant_id = ? AND memcell_id = ?',
            input.tenant_id,
            rawId,
          )
          if (row === undefined) {
            removed.push(pid)
            continue
          }
          const mc = parseJsonGuarded(row['record_json'], 'memcells.record_json', isMemCellRecord)
          if (
            row['retention_status'] !== 'active'
            || !nsSet.has(colString(row['namespace']))
            || mc.observation_ids.some(oid => this.#isTombstonedInTx(input.tenant_id, oid))
          ) {
            removed.push(pid)
            continue
          }
        } else if (pid.startsWith('MM:')) {
          const row = queryOneRow(
            this.#db,
            'SELECT namespace, retention_status, record_json FROM mental_models WHERE tenant_id = ? AND model_id = ?',
            input.tenant_id,
            rawId,
          )
          if (row === undefined) {
            removed.push(pid)
            continue
          }
          const mm = parseJsonGuarded(row['record_json'], 'mental_models.record_json', isMentalModelRecord)
          if (
            row['retention_status'] !== 'active'
            || !nsSet.has(colString(row['namespace']))
            || mm.source_observation_ids.some(oid => this.#isTombstonedInTx(input.tenant_id, oid))
            || mm.source_fact_ids.some(fid => this.#isTombstonedInTx(input.tenant_id, fid))
            || mm.source_memcell_ids.some(mcid => this.#isTombstonedInTx(input.tenant_id, mcid))
          ) {
            removed.push(pid)
            continue
          }
        }
        kept.push(pid)
      }

      const outReceipt: ExposureReceipt = {
        exposure_receipt_id: mintId('exp'),
        query_id: input.query_id,
        context_pack_id: input.context_pack_id,
        linearized_at: input.now_iso,
        scope_epochs: scopeEpochs,
        retrieved_ids: [...input.retrieved_ids],
        presented_ids: kept,
        removed_at_gate_ids: removed,
      }

      this.#db
        .prepare(
          `INSERT INTO retrieval_runs (tenant_id, query_id, context_pack_id, linearized_at, scope_epochs_json, receipt_json)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, query_id, context_pack_id)
           DO UPDATE SET linearized_at = excluded.linearized_at, scope_epochs_json = excluded.scope_epochs_json, receipt_json = excluded.receipt_json`,
        )
        .run(
          input.tenant_id,
          input.query_id,
          input.context_pack_id,
          input.now_iso,
          JSON.stringify(scopeEpochs),
          JSON.stringify(outReceipt),
        )

      const keptSet = new Set(kept)
      const removedSet = new Set(removed)
      const allIds = [...new Set([...input.retrieved_ids, ...input.presented_ids])]
      const insertExp = this.#db.prepare(
        `INSERT INTO memory_exposures (
           tenant_id, query_id, context_pack_id, memory_version_id, retrieved, presented, used, beneficial, removed_reason
         ) VALUES (?, ?, ?, ?, 1, ?, NULL, NULL, ?)
         ON CONFLICT (tenant_id, query_id, context_pack_id, memory_version_id)
         DO UPDATE SET presented = excluded.presented, removed_reason = excluded.removed_reason`,
      )
      for (const vid of allIds) {
        insertExp.run(
          input.tenant_id,
          input.query_id,
          input.context_pack_id,
          vid,
          keptSet.has(vid) ? 1 : 0,
          removedSet.has(vid) ? 'removed_at_linearization_gate' : null,
        )
      }

      return outReceipt
    })
  }

  /**
   * Retrieve a previously persisted exposure receipt.
   * @param tenantId - Tenant identifier.
   * @param queryId - Query identifier.
   * @param contextPackId - Context pack identifier.
   * @returns Exposure receipt or null.
   */
  async getExposureReceipt(tenantId: string, queryId: string, contextPackId: string): Promise<ExposureReceipt | null> {
    this.#assertOpen()
    const row = queryOneRow(
      this.#db,
      'SELECT receipt_json FROM retrieval_runs WHERE tenant_id = ? AND query_id = ? AND context_pack_id = ?',
      tenantId,
      queryId,
      contextPackId,
    )
    return row === undefined ? null : parseJsonGuarded(row['receipt_json'], 'retrieval_runs.receipt_json', isExposureReceipt)
  }

  // ---------------------------------------------------------------------------
  // MemoryStoragePort: Graph Relations & Procedures
  // ---------------------------------------------------------------------------

  /**
   * Persist or update an authorized knowledge-graph relation edge.
   * @param edge - Relation edge record.
   * @returns Resolves after durable commit.
   */
  async saveGraphEdge(edge: GraphRelationEdge): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      this.#db
        .prepare(
          `INSERT INTO relation_edges (
             tenant_id, edge_id, namespace, source_id, target_id, relation, epistemic_status,
             retention_status, valid_from, valid_to, recorded_from, recorded_to, weight, edge_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, edge_id)
           DO UPDATE SET epistemic_status = excluded.epistemic_status, retention_status = excluded.retention_status,
                         valid_to = excluded.valid_to, recorded_to = excluded.recorded_to, weight = excluded.weight,
                         edge_json = excluded.edge_json`,
        )
        .run(
          edge.tenant_id,
          edge.edge_id,
          edge.namespace,
          edge.source_id,
          edge.target_id,
          edge.relation,
          edge.epistemic_status,
          edge.retention_status,
          edge.valid_from,
          edge.valid_to,
          edge.recorded_from,
          edge.recorded_to,
          edge.weight,
          JSON.stringify(edge),
        )
    })
  }

  /**
   * Query authorized subgraph edges, filtering ACL, tombstones, retention, and recorded time BEFORE propagation.
   * @param input - Subgraph filter criteria.
   * @returns Authorized active relation edges.
   */
  async listAuthorizedGraphEdges(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly GraphRelationEdge[]> {
    this.#assertOpen()
    if (input.namespaces.length === 0) return []
    const placeholders = sqlPlaceholders(input.namespaces.length)
    const rows = queryAllRows(
      this.#db,
      `SELECT edge_json FROM relation_edges
       WHERE tenant_id = ? AND namespace IN (${placeholders}) AND retention_status = 'active'`,
      input.tenant_id,
      ...input.namespaces,
    )
    const tauR = Date.parse(input.recorded_time_cutoff)
    const out: GraphRelationEdge[] = []
    for (const r of rows) {
      const edge = parseJsonGuarded(r['edge_json'], 'relation_edges.edge_json', isGraphRelationEdge)
      if (this.#isTombstonedInTx(input.tenant_id, edge.source_id) || this.#isTombstonedInTx(input.tenant_id, edge.target_id)) {
        continue
      }
      if (
        input.activeOnly === true
        && (edge.valid_to !== null
          || edge.recorded_to !== null
          || edge.epistemic_status === 'superseded'
          || edge.epistemic_status === 'invalidated')
      ) {
        continue
      }
      const rStart = Date.parse(edge.recorded_from)
      const rEnd = edge.recorded_to === null ? Number.POSITIVE_INFINITY : Date.parse(edge.recorded_to)
      if (!(rStart <= tauR && tauR < rEnd)) continue
      out.push(edge)
    }
    return out
  }

  /**
   * Build a bounded graph projection for `GET /v1/graph`.
   * @param input - Graph projection center and bounds.
   * @returns Bounded nodes, edges, and truncation flag.
   */
  async getGraphProjection(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly center_id: string | null
    readonly max_hops: number
    readonly max_nodes: number
  }): Promise<GraphProjectionResult> {
    this.#assertOpen()
    const rows = queryAllRows(
      this.#db,
      `SELECT edge_json FROM relation_edges
       WHERE tenant_id = ? AND namespace = ? AND retention_status = 'active'`,
      input.tenant_id,
      input.namespace,
    )
    const allEdges = rows
      .map(r => parseJsonGuarded(r['edge_json'], 'relation_edges.edge_json', isGraphRelationEdge))
      .filter(e => !this.#isTombstonedInTx(input.tenant_id, e.source_id) && !this.#isTombstonedInTx(input.tenant_id, e.target_id))

    const includedNodes = new Set<string>()
    let selectedEdges = allEdges
    let truncated = false

    if (input.center_id !== null) {
      includedNodes.add(input.center_id)
      let frontier = new Set<string>([input.center_id])
      for (let hop = 0; hop < input.max_hops; hop += 1) {
        const nextFrontier = new Set<string>()
        for (const e of allEdges) {
          if (frontier.has(e.source_id) && !includedNodes.has(e.target_id)) {
            if (includedNodes.size >= input.max_nodes) {
              truncated = true
              break
            }
            nextFrontier.add(e.target_id)
            includedNodes.add(e.target_id)
          }
          if (frontier.has(e.target_id) && !includedNodes.has(e.source_id)) {
            if (includedNodes.size >= input.max_nodes) {
              truncated = true
              break
            }
            nextFrontier.add(e.source_id)
            includedNodes.add(e.source_id)
          }
        }
        frontier = nextFrontier
        if (frontier.size === 0 || truncated) break
      }
      selectedEdges = allEdges.filter(e => includedNodes.has(e.source_id) && includedNodes.has(e.target_id))
    } else {
      for (const e of allEdges) {
        if (!includedNodes.has(e.source_id)) {
          if (includedNodes.size >= input.max_nodes) {
            truncated = true
            break
          }
          includedNodes.add(e.source_id)
        }
        if (!includedNodes.has(e.target_id)) {
          if (includedNodes.size >= input.max_nodes) {
            truncated = true
            break
          }
          includedNodes.add(e.target_id)
        }
      }
      selectedEdges = allEdges.filter(e => includedNodes.has(e.source_id) && includedNodes.has(e.target_id))
    }

    const nodes = [...includedNodes].map((id) => {
      const factRow = queryOneRow(
        this.#db,
        `SELECT statement, epistemic_status FROM fact_versions
         WHERE tenant_id = ? AND fact_id = ? AND recorded_to IS NULL ORDER BY revision DESC LIMIT 1`,
        input.tenant_id,
        id,
      )
      if (factRow !== undefined) {
        return {
          id,
          kind: 'fact' as const,
          label: colString(factRow['statement'], id),
          epistemic_status: parseEpistemicStatus(factRow['epistemic_status']),
        }
      }
      const epRow = queryOneRow(
        this.#db,
        'SELECT record_json FROM episodes WHERE tenant_id = ? AND episode_id = ? ORDER BY revision DESC LIMIT 1',
        input.tenant_id,
        id,
      )
      if (epRow !== undefined) {
        const ep = parseJsonGuarded(epRow['record_json'], 'episodes.record_json', isEpisodeRecord)
        return { id, kind: 'episode' as const, label: ep.title }
      }
      const obsRow = queryOneRow(
        this.#db,
        'SELECT content FROM observations WHERE tenant_id = ? AND observation_id = ?',
        input.tenant_id,
        id,
      )
      if (obsRow !== undefined) {
        return { id, kind: 'observation' as const, label: (colNullableString(obsRow['content']) ?? id).slice(0, 80) }
      }
      return { id, kind: 'entity' as const, label: id }
    })

    return {
      namespace: input.namespace,
      center_id: input.center_id,
      max_hops: input.max_hops,
      nodes,
      edges: selectedEdges,
      truncated,
    }
  }

  /**
   * Save or update a procedural skill record, enforcing the trusted-verifier guard on validated statuses.
   * @param procedure - Procedural memory record.
   * @returns Resolves after durable commit.
   */
  async saveProcedure(procedure: ProceduralMemoryRecord): Promise<void> {
    this.#assertOpen()
    if (
      (procedure.validation_status === 'sandbox_validated' || procedure.validation_status === 'in_use')
      && (procedure.validated_by_principal_id === null || procedure.validated_by_principal_id.trim().length === 0)
    ) {
      throw new EmbeddedMemoryError(
        'FORBIDDEN',
        `Procedure "${procedure.procedure_id}" cannot enter "${procedure.validation_status}" without a trusted verifier principal ID`,
        { procedure_id: procedure.procedure_id, validation_status: procedure.validation_status },
      )
    }
    this.runInTransaction(() => {
      this.#ensureScopeInTx(procedure.tenant_id, procedure.namespace, procedure.updated_at)
      this.#db
        .prepare(
          `INSERT INTO procedure_versions (
             tenant_id, procedure_id, revision, namespace, goal_type, environment_fingerprint,
             validation_status, validated_by_principal_id, retention_status, record_json, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, procedure_id, revision)
           DO UPDATE SET validation_status = excluded.validation_status,
                         validated_by_principal_id = excluded.validated_by_principal_id,
                         retention_status = excluded.retention_status,
                         record_json = excluded.record_json,
                         updated_at = excluded.updated_at`,
        )
        .run(
          procedure.tenant_id,
          procedure.procedure_id,
          procedure.revision,
          procedure.namespace,
          procedure.goal_type,
          procedure.environment_fingerprint,
          procedure.validation_status,
          procedure.validated_by_principal_id,
          procedure.retention_status,
          JSON.stringify(procedure),
          procedure.updated_at,
        )
      this.#upsertFtsDocInTx({
        tenantId: procedure.tenant_id,
        namespace: procedure.namespace,
        objectKind: 'procedure',
        objectId: procedure.procedure_id,
        revision: procedure.revision,
        text: `${procedure.goal_type} ${procedure.preconditions.join(' ')} ${procedure.steps.join(' ')}`,
      })
    })
  }

  /**
   * List authorized procedural memories (latest revision per procedure) filtered by goal and environment.
   * @param input - Procedure filter options.
   * @returns Matching active procedural skills.
   */
  async listProcedures(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly goal_type?: string | undefined
    readonly environment_fingerprint?: string | undefined
    readonly include_unvalidated?: boolean | undefined
  }): Promise<readonly ProceduralMemoryRecord[]> {
    this.#assertOpen()
    if (input.namespaces.length === 0) return []
    const placeholders = sqlPlaceholders(input.namespaces.length)
    const rows = queryAllRows(
      this.#db,
      `SELECT p.record_json FROM procedure_versions p
       INNER JOIN (
         SELECT tenant_id, procedure_id, MAX(revision) AS max_rev
         FROM procedure_versions
         WHERE tenant_id = ? AND namespace IN (${placeholders})
         GROUP BY tenant_id, procedure_id
       ) latest ON p.tenant_id = latest.tenant_id AND p.procedure_id = latest.procedure_id AND p.revision = latest.max_rev
       WHERE p.retention_status = 'active'`,
      input.tenant_id,
      ...input.namespaces,
    )
    const out: ProceduralMemoryRecord[] = []
    for (const r of rows) {
      const p = parseJsonGuarded(r['record_json'], 'procedure_versions.record_json', isProceduralMemoryRecord)
      if (this.#isTombstonedInTx(input.tenant_id, p.procedure_id)) continue
      if (input.goal_type !== undefined && p.goal_type !== input.goal_type) continue
      if (input.environment_fingerprint !== undefined && p.environment_fingerprint !== input.environment_fingerprint) continue
      if (input.include_unvalidated !== true && p.validation_status !== 'sandbox_validated' && p.validation_status !== 'in_use') {
        continue
      }
      out.push(p)
    }
    return out
  }

  // ---------------------------------------------------------------------------
  // MemoryStoragePort: Feedback, Utility & FSRS Review Replay
  // ---------------------------------------------------------------------------

  /**
   * Check whether `(feedback_event_id, revision)` was already processed.
   * @param tenantId - Tenant identifier.
   * @param feedbackEventId - Logical feedback event identifier.
   * @param revision - Feedback revision number.
   * @returns True when already processed.
   */
  async isFeedbackProcessed(tenantId: string, feedbackEventId: string, revision: number): Promise<boolean> {
    this.#assertOpen()
    const row = queryOneRow(
      this.#db,
      `SELECT 1 AS found FROM feedback_events
       WHERE tenant_id = ? AND feedback_event_id = ? AND revision = ? AND processed_at IS NOT NULL`,
      tenantId,
      feedbackEventId,
      revision,
    )
    return row !== undefined
  }

  /**
   * Persist a feedback event revision atomically, superseding any earlier active revision of the same ID.
   * @param event - Feedback event payload.
   * @returns Resolves after durable commit.
   */
  async recordFeedbackEvent(event: FeedbackEvent): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      this.#db
        .prepare(
          `UPDATE feedback_events SET is_active = 0
           WHERE tenant_id = ? AND feedback_event_id = ? AND revision < ?`,
        )
        .run(event.tenant_id, event.feedback_event_id, event.revision)
      this.#db
        .prepare(
          `INSERT INTO feedback_events (
             tenant_id, feedback_event_id, revision, namespace, task_run_id, is_active, processed_at, event_json
           ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
           ON CONFLICT (tenant_id, feedback_event_id, revision)
           DO UPDATE SET is_active = 1, processed_at = excluded.processed_at, event_json = excluded.event_json`,
        )
        .run(
          event.tenant_id,
          event.feedback_event_id,
          event.revision,
          event.namespace,
          event.task_run_id,
          event.observed_at,
          JSON.stringify(event),
        )
    })
  }

  /**
   * Apply a feedback event inside a single write-serialized `BEGIN IMMEDIATE` transaction,
   * re-checking processed status under lock, replacing prior revisions cleanly, and replaying
   * task-family utility EMA from active revisions without double-reinforcing.
   * @param input - Feedback event and optional EMA override parameters.
   * @returns Whether the event was newly applied or deduplicated, plus updated utility records.
   */
  async applyFeedbackAtomic(input: ApplyFeedbackAtomicInput): Promise<ApplyFeedbackAtomicResult> {
    this.#assertOpen()
    const eta = input.learningRate ?? this.#spec.runtimePolicy.defaultFeedbackLearningRate
    const policyVersion = input.policyVersion ?? this.#spec.runtimePolicy.defaultUtilityPolicyVersion
    if (!Number.isFinite(eta) || eta <= 0 || eta > 1) {
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Feedback learningRate eta must lie in (0, 1]', { eta })
    }
    return this.runInTransaction(() => {
      const { event } = input
      const existing = queryOneRow(
        this.#db,
        `SELECT processed_at FROM feedback_events
         WHERE tenant_id = ? AND feedback_event_id = ? AND revision = ?`,
        event.tenant_id,
        event.feedback_event_id,
        event.revision,
      )
      if (existing !== undefined && colNullableString(existing['processed_at']) !== null) {
        return { applied: false, duplicate: true, updatedUtilities: [] }
      }

      this.#db
        .prepare(
          `UPDATE feedback_events SET is_active = 0
           WHERE tenant_id = ? AND feedback_event_id = ? AND revision < ?`,
        )
        .run(event.tenant_id, event.feedback_event_id, event.revision)
      if (event.supersedes_feedback_id !== undefined) {
        this.#db
          .prepare('UPDATE feedback_events SET is_active = 0 WHERE tenant_id = ? AND feedback_event_id = ?')
          .run(event.tenant_id, event.supersedes_feedback_id)
      }

      this.#db
        .prepare(
          `INSERT INTO feedback_events (
             tenant_id, feedback_event_id, revision, namespace, task_run_id, is_active, processed_at, event_json
           ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          event.tenant_id,
          event.feedback_event_id,
          event.revision,
          event.namespace,
          event.task_run_id,
          event.observed_at,
          JSON.stringify(event),
        )

      // Update memory_exposures used/beneficial flags when an exposure exists (retrieved >= presented >= used >= beneficial).
      for (const item of event.items) {
        if (item.presented && item.utilized === true) {
          const beneficialVal = item.attributed_reward !== null && item.attributed_reward > 0 ? 1 : 0
          this.#db
            .prepare(
              `UPDATE memory_exposures
               SET used = CASE WHEN presented = 1 THEN 1 ELSE used END,
                   beneficial = CASE WHEN presented = 1 THEN ? ELSE beneficial END
               WHERE tenant_id = ? AND query_id = ? AND context_pack_id = ? AND memory_version_id = ?`,
            )
            .run(beneficialVal, event.tenant_id, event.query_id, event.context_pack_id, item.memory_version_id)
        }
      }

      const touchedIds = [...new Set(event.items.map(i => i.memory_version_id))]
      const activeRows = queryAllRows(
        this.#db,
        `SELECT event_json FROM feedback_events
         WHERE tenant_id = ? AND is_active = 1
         ORDER BY processed_at ASC, feedback_event_id ASC, revision ASC`,
        event.tenant_id,
      )
      const activeEvents = activeRows.map(r => parseJsonGuarded(r['event_json'], 'feedback_events.event_json', isFeedbackEvent))

      const updatedUtilities: MemoryUtilityRecord[] = []
      for (const memoryId of touchedIds) {
        const matchingRewards: number[] = []
        for (const ev of activeEvents) {
          if (ev.task_family !== event.task_family || ev.environment_version !== event.environment_version) continue
          for (const item of ev.items) {
            if (item.memory_version_id === memoryId && item.attributed_reward !== null) {
              matchingRewards.push(item.attributed_reward)
            }
          }
        }
        if (matchingRewards.length === 0) continue
        let estimate = matchingRewards[0] ?? 0
        for (let idx = 1; idx < matchingRewards.length; idx += 1) {
          const reward = matchingRewards[idx] ?? 0
          estimate = (1 - eta) * estimate + eta * reward
        }
        const rec: MemoryUtilityRecord = {
          tenant_id: event.tenant_id,
          memory_id: memoryId,
          task_family: event.task_family,
          environment_version: event.environment_version,
          feedback_count: matchingRewards.length,
          utility_estimate: estimate,
          policy_version: policyVersion,
          updated_at: event.observed_at,
        }
        this.#db
          .prepare(
            `INSERT INTO memory_utility (
               tenant_id, memory_id, task_family, environment_version, feedback_count, utility_estimate, policy_version, version, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
             ON CONFLICT (tenant_id, memory_id, task_family, environment_version)
             DO UPDATE SET feedback_count = excluded.feedback_count,
                           utility_estimate = excluded.utility_estimate,
                           policy_version = excluded.policy_version,
                           version = version + 1,
                           updated_at = excluded.updated_at`,
          )
          .run(
            rec.tenant_id,
            rec.memory_id,
            rec.task_family,
            rec.environment_version,
            rec.feedback_count,
            rec.utility_estimate,
            rec.policy_version,
            rec.updated_at,
          )
        updatedUtilities.push(rec)
      }

      return { applied: true, duplicate: false, updatedUtilities }
    })
  }

  /**
   * Fetch task-family utility state for one memory (returns null when unobserved, never `0`).
   * @param tenantId - Tenant identifier.
   * @param memoryId - Memory identifier.
   * @param taskFamily - Task family key.
   * @param environmentVersion - Environment version key.
   * @returns Utility record or null.
   */
  async getMemoryUtility(
    tenantId: string,
    memoryId: string,
    taskFamily: string,
    environmentVersion: string,
  ): Promise<MemoryUtilityRecord | null> {
    this.#assertOpen()
    const row = queryOneRow(
      this.#db,
      `SELECT * FROM memory_utility
       WHERE tenant_id = ? AND memory_id = ? AND task_family = ? AND environment_version = ?`,
      tenantId,
      memoryId,
      taskFamily,
      environmentVersion,
    )
    if (row === undefined) return null
    const count = colNumber(row['feedback_count'], 0)
    const rawEst = row['utility_estimate']
    if (count <= 0 || typeof rawEst !== 'number') return null
    return {
      tenant_id: colString(row['tenant_id']),
      memory_id: colString(row['memory_id']),
      task_family: colString(row['task_family']),
      environment_version: colString(row['environment_version']),
      feedback_count: count,
      utility_estimate: rawEst,
      policy_version: colString(row['policy_version']),
      updated_at: colString(row['updated_at']),
    }
  }

  /**
   * Save updated task-family utility state.
   * @param record - Utility state record.
   * @returns Resolves after durable commit.
   */
  async saveMemoryUtility(record: MemoryUtilityRecord): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      this.#db
        .prepare(
          `INSERT INTO memory_utility (
             tenant_id, memory_id, task_family, environment_version, feedback_count, utility_estimate, policy_version, version, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT (tenant_id, memory_id, task_family, environment_version)
           DO UPDATE SET feedback_count = excluded.feedback_count,
                         utility_estimate = excluded.utility_estimate,
                         policy_version = excluded.policy_version,
                         version = version + 1,
                         updated_at = excluded.updated_at`,
        )
        .run(
          record.tenant_id,
          record.memory_id,
          record.task_family,
          record.environment_version,
          record.feedback_count,
          record.feedback_count > 0 ? record.utility_estimate : null,
          record.policy_version,
          record.updated_at,
        )
    })
  }

  /**
   * Fetch immutable FSRS review history for one memory ordered chronologically.
   * @param tenantId - Tenant identifier.
   * @param memoryId - Memory identifier.
   * @returns Ordered review history entries.
   */
  async listReviewHistory(tenantId: string, memoryId: string): Promise<readonly ReviewHistoryEntry[]> {
    this.#assertOpen()
    const rows = queryAllRows(
      this.#db,
      `SELECT entry_json, superseded FROM review_history
       WHERE tenant_id = ? AND memory_id = ?
       ORDER BY reviewed_at ASC, review_id ASC, revision ASC`,
      tenantId,
      memoryId,
    )
    return rows.map((r) => {
      const parsed = parseJsonGuarded(r['entry_json'], 'review_history.entry_json', isReviewHistoryEntry)
      return { ...parsed, superseded: colNumber(r['superseded'], 0) === 1 }
    })
  }

  /**
   * Commit a logical FSRS review (or revision replacement + checkpoint replay) with strict CAS version check.
   * @param input - CAS version, updated FSRS state, audit entry, and optional superseded revisions.
   * @returns Resolves after durable commit.
   */
  async commitFsrsReview(input: {
    readonly tenant_id: string
    readonly memory_id: string
    readonly expected_state_version: number
    readonly new_state: FsrsMemoryState
    readonly entry: ReviewHistoryEntry
    readonly superseded_revisions?: readonly { readonly review_id: string; readonly revision: number }[] | undefined
  }): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      const existing = queryOneRow(
        this.#db,
        'SELECT state_version FROM fsrs_states WHERE tenant_id = ? AND memory_id = ?',
        input.tenant_id,
        input.memory_id,
      )
      const currentVersion = existing === undefined ? 0 : colNumber(existing['state_version'], 0)
      if (currentVersion !== input.expected_state_version) {
        throw new EmbeddedMemoryError(
          'VERSION_CONFLICT',
          `FSRS CAS conflict on "${input.memory_id}": expected version ${String(input.expected_state_version)}, got ${String(currentVersion)}`,
          { memory_id: input.memory_id, expected: input.expected_state_version, actual: currentVersion },
        )
      }

      this.#db
        .prepare(
          `INSERT INTO fsrs_states (tenant_id, memory_id, state_version, state_json, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, memory_id)
           DO UPDATE SET state_version = excluded.state_version, state_json = excluded.state_json, updated_at = excluded.updated_at`,
        )
        .run(
          input.tenant_id,
          input.memory_id,
          input.new_state.state_version,
          JSON.stringify(input.new_state),
          input.entry.reviewed_at,
        )

      if (input.superseded_revisions !== undefined) {
        const markSuperseded = this.#db.prepare(
          `UPDATE review_history SET superseded = 1
           WHERE tenant_id = ? AND review_id = ? AND revision = ?`,
        )
        for (const sup of input.superseded_revisions) {
          markSuperseded.run(input.tenant_id, sup.review_id, sup.revision)
        }
      }

      this.#db
        .prepare(
          `INSERT INTO review_history (
             tenant_id, review_id, revision, memory_id, superseded, reviewed_at, state_version_before, state_version_after, entry_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.tenant_id,
          input.entry.review_id,
          input.entry.revision,
          input.memory_id,
          input.entry.superseded ? 1 : 0,
          input.entry.reviewed_at,
          input.entry.state_version_before,
          input.entry.state_version_after,
          JSON.stringify(input.entry),
        )
    })
  }

  /**
   * Fetch current FSRS state for a memory object.
   * @param tenantId - Tenant identifier.
   * @param memoryId - Memory identifier.
   * @returns Current FSRS state or null.
   */
  async getFsrsState(tenantId: string, memoryId: string): Promise<FsrsMemoryState | null> {
    this.#assertOpen()
    const row = queryOneRow(
      this.#db,
      'SELECT state_json FROM fsrs_states WHERE tenant_id = ? AND memory_id = ?',
      tenantId,
      memoryId,
    )
    return row === undefined ? null : parseJsonGuarded(row['state_json'], 'fsrs_states.state_json', isFsrsMemoryState)
  }

  // ---------------------------------------------------------------------------
  // MemoryStoragePort: Jobs, Retention, Deletion Closure & Health
  // ---------------------------------------------------------------------------

  /**
   * Enqueue or return an existing durable job keyed by `(tenant_id, job_type, idempotency_key)`.
   * @param job - Job definition.
   * @returns Durable job record.
   */
  async enqueueJob(
    job: Omit<MemoryJobRecord, 'job_id' | 'attempts' | 'fence' | 'leased_until' | 'lease_owner' | 'result_ref'>,
  ): Promise<MemoryJobRecord> {
    this.#assertOpen()
    return this.runInTransaction(() => this.#enqueueJobInTx(job, new Date().toISOString()))
  }

  /**
   * Read a durable background job by ID.
   * @param tenantId - Tenant identifier.
   * @param jobId - Job identifier.
   * @returns Job record or null.
   */
  async getJob(tenantId: string, jobId: string): Promise<MemoryJobRecord | null> {
    this.#assertOpen()
    const row = queryOneRow(this.#db, 'SELECT * FROM jobs WHERE tenant_id = ? AND job_id = ?', tenantId, jobId)
    return row === undefined ? null : this.#mapJobRow(row)
  }

  /**
   * Update retention status (`active` | `archived`) on a fact, episode, or procedure.
   * @param tenantId - Tenant identifier.
   * @param memoryId - Target fact, episode, or procedure ID.
   * @param status - New retention status.
   * @returns Resolves after durable commit.
   */
  async setRetentionStatus(tenantId: string, memoryId: string, status: 'active' | 'archived'): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      const factRows = queryAllRows(
        this.#db,
        'SELECT revision, record_json FROM fact_versions WHERE tenant_id = ? AND fact_id = ?',
        tenantId,
        memoryId,
      )
      for (const r of factRows) {
        const parsed = parseJsonGuarded(r['record_json'], 'fact_versions.record_json', isFactVersionRecord)
        const updated: FactVersionRecord = { ...parsed, retention_status: status }
        this.#db
          .prepare('UPDATE fact_versions SET retention_status = ?, record_json = ? WHERE tenant_id = ? AND fact_id = ? AND revision = ?')
          .run(status, JSON.stringify(updated), tenantId, memoryId, parsed.revision)
      }

      const epRows = queryAllRows(
        this.#db,
        'SELECT revision, record_json FROM episodes WHERE tenant_id = ? AND episode_id = ?',
        tenantId,
        memoryId,
      )
      for (const r of epRows) {
        const parsed = parseJsonGuarded(r['record_json'], 'episodes.record_json', isEpisodeRecord)
        const updated: EpisodeRecord = { ...parsed, retention_status: status }
        this.#db
          .prepare('UPDATE episodes SET retention_status = ?, record_json = ? WHERE tenant_id = ? AND episode_id = ? AND revision = ?')
          .run(status, JSON.stringify(updated), tenantId, memoryId, parsed.revision)
      }

      const procRows = queryAllRows(
        this.#db,
        'SELECT revision, record_json FROM procedure_versions WHERE tenant_id = ? AND procedure_id = ?',
        tenantId,
        memoryId,
      )
      for (const r of procRows) {
        const parsed = parseJsonGuarded(r['record_json'], 'procedure_versions.record_json', isProceduralMemoryRecord)
        const updated: ProceduralMemoryRecord = { ...parsed, retention_status: status }
        this.#db
          .prepare(
            'UPDATE procedure_versions SET retention_status = ?, record_json = ? WHERE tenant_id = ? AND procedure_id = ? AND revision = ?',
          )
          .run(status, JSON.stringify(updated), tenantId, memoryId, parsed.revision)
      }
    })
  }

  /**
   * Execute atomic deletion tombstone + `deletion_epoch` increment + recursive `D_closure` purge
   * across observations, Layer 0 raw passages, trajectories, episodes, chunks, facts, procedures,
   * FTS5 indexes, all embedding spaces, relation edges, model-run cache entries, working states,
   * and in-flight jobs, while revalidating facts that retain independent surviving sources.
   * @param input - Deletion targets and request metadata.
   * @returns New deletion epoch, closure summary, cancelled jobs, and revalidated fact IDs.
   */
  async executeDeletionClosure(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly request_id: string
    readonly observation_ids: readonly string[]
    readonly episode_ids: readonly string[]
    readonly fact_ids: readonly string[]
    readonly delete_entire_namespace: boolean
    readonly now_iso: string
  }): Promise<{
    readonly deletion_epoch: number
    readonly closure: DeletionClosure
    readonly cancelled_job_ids: readonly string[]
    readonly revalidated_fact_ids: readonly string[]
  }> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const scope = this.#ensureScopeInTx(input.tenant_id, input.namespace, input.now_iso)
      const nextEpoch = scope.deletion_epoch + 1
      this.#db
        .prepare('UPDATE scope_state SET deletion_epoch = ?, updated_at = ? WHERE tenant_id = ? AND namespace = ?')
        .run(nextEpoch, input.now_iso, input.tenant_id, input.namespace)

      const delObs = new Set<string>(input.observation_ids)
      const delEps = new Set<string>(input.episode_ids)
      const delFacts = new Set<string>(input.fact_ids)
      const delProcs = new Set<string>()
      const delPassages = new Set<string>()
      const delTrajectories = new Set<string>()
      const delMemCells = new Set<string>()
      const delMentalModels = new Set<string>()
      const delChunks = new Set<string>()
      const revalFacts = new Set<string>()
      const delEdges = new Set<string>()

      if (input.delete_entire_namespace) {
        for (const r of queryAllRows(this.#db, 'SELECT observation_id FROM observations WHERE tenant_id = ? AND namespace = ?', input.tenant_id, input.namespace)) {
          delObs.add(colString(r['observation_id']))
        }
        for (const r of queryAllRows(this.#db, 'SELECT DISTINCT episode_id FROM episodes WHERE tenant_id = ? AND namespace = ?', input.tenant_id, input.namespace)) {
          delEps.add(colString(r['episode_id']))
        }
        for (const r of queryAllRows(this.#db, 'SELECT DISTINCT fact_id FROM fact_versions WHERE tenant_id = ? AND namespace = ?', input.tenant_id, input.namespace)) {
          delFacts.add(colString(r['fact_id']))
        }
        for (const r of queryAllRows(this.#db, 'SELECT DISTINCT procedure_id FROM procedure_versions WHERE tenant_id = ? AND namespace = ?', input.tenant_id, input.namespace)) {
          delProcs.add(colString(r['procedure_id']))
        }
        for (const r of queryAllRows(this.#db, 'SELECT passage_id FROM raw_passages WHERE tenant_id = ? AND namespace = ?', input.tenant_id, input.namespace)) {
          delPassages.add(colString(r['passage_id']))
        }
        for (const r of queryAllRows(this.#db, 'SELECT trajectory_id FROM trajectories WHERE tenant_id = ? AND namespace = ?', input.tenant_id, input.namespace)) {
          delTrajectories.add(colString(r['trajectory_id']))
        }
        for (const r of queryAllRows(this.#db, 'SELECT memcell_id FROM memcells WHERE tenant_id = ? AND namespace = ?', input.tenant_id, input.namespace)) {
          delMemCells.add(colString(r['memcell_id']))
        }
        for (const r of queryAllRows(this.#db, 'SELECT model_id FROM mental_models WHERE tenant_id = ? AND namespace = ?', input.tenant_id, input.namespace)) {
          delMentalModels.add(colString(r['model_id']))
        }
      }

      const allEpisodes = queryAllRows(
        this.#db,
        'SELECT record_json FROM episodes WHERE tenant_id = ? AND namespace = ?',
        input.tenant_id,
        input.namespace,
      ).map(r => parseJsonGuarded(r['record_json'], 'episodes.record_json', isEpisodeRecord))

      const allFacts = queryAllRows(
        this.#db,
        'SELECT record_json FROM fact_versions WHERE tenant_id = ? AND namespace = ?',
        input.tenant_id,
        input.namespace,
      ).map(r => parseJsonGuarded(r['record_json'], 'fact_versions.record_json', isFactVersionRecord))

      let changed = true
      while (changed) {
        changed = false
        for (const ep of allEpisodes) {
          if (!delEps.has(ep.episode_id) && ep.observation_ids.some(oid => delObs.has(oid))) {
            delEps.add(ep.episode_id)
            changed = true
          }
        }
        for (const f of allFacts) {
          if (delFacts.has(f.fact_id) || revalFacts.has(f.fact_id)) continue
          const affected = f.source_refs.filter(ref => delObs.has(ref.observation_id))
          if (affected.length === 0) continue
          const surviving = f.source_refs.filter(ref => !delObs.has(ref.observation_id))
          if (surviving.length === 0) {
            delFacts.add(f.fact_id)
            changed = true
          } else {
            revalFacts.add(f.fact_id)
          }
        }
      }

      // Collect Layer 0 passages and trajectories derived from any deleted observation or deleted episode.
      if (delObs.size > 0) {
        const obsArr = [...delObs]
        const obsPh = sqlPlaceholders(obsArr.length)
        for (const r of queryAllRows(
          this.#db,
          `SELECT passage_id FROM raw_passages WHERE tenant_id = ? AND namespace = ? AND observation_id IN (${obsPh})`,
          input.tenant_id,
          input.namespace,
          ...obsArr,
        )) {
          delPassages.add(colString(r['passage_id']))
        }
        for (const r of queryAllRows(
          this.#db,
          `SELECT trajectory_id FROM trajectories WHERE tenant_id = ? AND namespace = ? AND observation_id IN (${obsPh})`,
          input.tenant_id,
          input.namespace,
          ...obsArr,
        )) {
          delTrajectories.add(colString(r['trajectory_id']))
        }
      }
      if (delEps.size > 0) {
        const epArr = [...delEps]
        const epPh = sqlPlaceholders(epArr.length)
        for (const r of queryAllRows(
          this.#db,
          `SELECT trajectory_id FROM trajectories WHERE tenant_id = ? AND namespace = ? AND episode_id IN (${epPh})`,
          input.tenant_id,
          input.namespace,
          ...epArr,
        )) {
          delTrajectories.add(colString(r['trajectory_id']))
        }
      }

      const insertTombstone = this.#db.prepare(
        `INSERT INTO tombstones (
           tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      const insertL0Tombstone = this.#db.prepare(
        `INSERT INTO layer0_tombstones (
           tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      const insertV3Tombstone = this.#db.prepare(
        `INSERT INTO v3_tombstones (
           tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )

      const allMemCells = queryAllRows(
        this.#db,
        'SELECT record_json FROM memcells WHERE tenant_id = ? AND namespace = ?',
        input.tenant_id,
        input.namespace,
      ).map(r => parseJsonGuarded(r['record_json'], 'memcells.record_json', isMemCellRecord))
      for (const mc of allMemCells) {
        if (mc.observation_ids.some(oid => delObs.has(oid))) {
          delMemCells.add(mc.memcell_id)
        }
      }
      const allMentalModels = queryAllRows(
        this.#db,
        'SELECT record_json FROM mental_models WHERE tenant_id = ? AND namespace = ?',
        input.tenant_id,
        input.namespace,
      ).map(r => parseJsonGuarded(r['record_json'], 'mental_models.record_json', isMentalModelRecord))
      for (const mm of allMentalModels) {
        if (
          mm.source_observation_ids.some(oid => delObs.has(oid))
          || mm.source_fact_ids.some(fid => delFacts.has(fid))
          || mm.source_memcell_ids.some(mcid => delMemCells.has(mcid))
        ) {
          delMentalModels.add(mm.model_id)
        }
      }
      if (input.delete_entire_namespace) {
        insertTombstone.run(
          input.tenant_id,
          mintId('tmb'),
          input.namespace,
          'scope',
          input.namespace,
          nextEpoch,
          input.request_id,
          input.now_iso,
        )
      }

      for (const oid of delObs) {
        insertTombstone.run(input.tenant_id, mintId('tmb'), input.namespace, 'observation', oid, nextEpoch, input.request_id, input.now_iso)
        this.#db
          .prepare(
            `UPDATE observations
             SET retention_status = 'purged', content = NULL, object_uri = NULL
             WHERE tenant_id = ? AND observation_id = ?`,
          )
          .run(input.tenant_id, oid)
        this.#db
          .prepare("DELETE FROM evidence_edges WHERE tenant_id = ? AND parent_type = 'observation' AND parent_id = ?")
          .run(input.tenant_id, oid)
      }

      // Purge Layer 0 raw passages + passages_fts + passage_embeddings.
      for (const pid of delPassages) {
        insertL0Tombstone.run(input.tenant_id, mintId('tmb'), input.namespace, 'passage', pid, nextEpoch, input.request_id, input.now_iso)
        this.#db.prepare('DELETE FROM passages_fts WHERE tenant_id = ? AND passage_id = ?').run(input.tenant_id, pid)
        this.#db.prepare('DELETE FROM passage_embeddings WHERE tenant_id = ? AND passage_id = ?').run(input.tenant_id, pid)
        const existingP = queryOneRow(
          this.#db,
          'SELECT record_json FROM raw_passages WHERE tenant_id = ? AND passage_id = ?',
          input.tenant_id,
          pid,
        )
        if (existingP !== undefined) {
          const parsedP = parseJsonGuarded(existingP['record_json'], 'raw_passages.record_json', isRawPassageRecord)
          const purgedP: RawPassageRecord = {
            ...parsedP,
            text: '',
            indexed_text: '',
            retention_status: 'purged',
            embedding_vector: undefined,
          }
          this.#db
            .prepare(
              `UPDATE raw_passages
               SET retention_status = 'purged', text = '', indexed_text = '', record_json = ?
               WHERE tenant_id = ? AND passage_id = ?`,
            )
            .run(JSON.stringify(purgedP), input.tenant_id, pid)
        }
      }

      // Purge trajectories + trajectories_fts.
      for (const tid of delTrajectories) {
        insertL0Tombstone.run(input.tenant_id, mintId('tmb'), input.namespace, 'trajectory', tid, nextEpoch, input.request_id, input.now_iso)
        this.#db.prepare('DELETE FROM trajectories_fts WHERE tenant_id = ? AND trajectory_id = ?').run(input.tenant_id, tid)
        const existingT = queryOneRow(
          this.#db,
          'SELECT record_json FROM trajectories WHERE tenant_id = ? AND trajectory_id = ?',
          input.tenant_id,
          tid,
        )
        if (existingT !== undefined) {
          const parsedT = parseJsonGuarded(existingT['record_json'], 'trajectories.record_json', isTrajectoryRecord)
          const purgedT: TrajectoryRecord = {
            ...parsedT,
            goal: '',
            state_before: '',
            action_taken: '',
            state_after: '',
            pitfall_or_constraint: null,
            retention_status: 'purged',
          }
          this.#db
            .prepare(
              `UPDATE trajectories
               SET retention_status = 'purged', goal = '', record_json = ?
               WHERE tenant_id = ? AND trajectory_id = ?`,
            )
            .run(JSON.stringify(purgedT), input.tenant_id, tid)
        }
      }

      for (const eid of delEps) {
        insertTombstone.run(input.tenant_id, mintId('tmb'), input.namespace, 'episode', eid, nextEpoch, input.request_id, input.now_iso)
        for (const ch of queryAllRows(this.#db, 'SELECT chunk_id FROM episode_chunks WHERE tenant_id = ? AND parent_episode_id = ?', input.tenant_id, eid)) {
          delChunks.add(colString(ch['chunk_id']))
        }
        this.#db.prepare('DELETE FROM episode_chunks WHERE tenant_id = ? AND parent_episode_id = ?').run(input.tenant_id, eid)
        this.#db.prepare("DELETE FROM memory_fts WHERE tenant_id = ? AND object_kind = 'episode' AND object_id = ?").run(input.tenant_id, eid)
        this.#db
          .prepare("DELETE FROM embedding_records WHERE tenant_id = ? AND object_kind = 'episode' AND object_id = ?")
          .run(input.tenant_id, eid)
        for (const ep of allEpisodes.filter(e => e.episode_id === eid)) {
          const purged: EpisodeRecord = { ...ep, retention_status: 'purged', embedding_vector: undefined, chunks: [] }
          this.#db
            .prepare("UPDATE episodes SET retention_status = 'purged', record_json = ? WHERE tenant_id = ? AND episode_id = ? AND revision = ?")
            .run(JSON.stringify(purged), input.tenant_id, eid, ep.revision)
        }
      }

      for (const fid of delFacts) {
        insertTombstone.run(input.tenant_id, mintId('tmb'), input.namespace, 'fact', fid, nextEpoch, input.request_id, input.now_iso)
        this.#db.prepare("DELETE FROM memory_fts WHERE tenant_id = ? AND object_kind = 'fact' AND object_id = ?").run(input.tenant_id, fid)
        this.#db
          .prepare("DELETE FROM embedding_records WHERE tenant_id = ? AND object_kind = 'fact' AND object_id = ?")
          .run(input.tenant_id, fid)
        this.#db
          .prepare("DELETE FROM evidence_edges WHERE tenant_id = ? AND child_type = 'fact' AND child_id = ?")
          .run(input.tenant_id, fid)
        for (const f of allFacts.filter(row => row.fact_id === fid)) {
          const purged: FactVersionRecord = { ...f, retention_status: 'purged', embedding_vector: undefined }
          this.#db
            .prepare("UPDATE fact_versions SET retention_status = 'purged', record_json = ? WHERE tenant_id = ? AND fact_id = ? AND revision = ?")
            .run(JSON.stringify(purged), input.tenant_id, fid, f.revision)
        }
      }

      for (const fid of revalFacts) {
        for (const f of allFacts.filter(row => row.fact_id === fid && row.recorded_to === null)) {
          const survivingRefs = f.source_refs.filter(ref => !delObs.has(ref.observation_id))
          const survivingFamilies = [
            ...new Set(survivingRefs.map(ref => ref.evidence_family_id ?? ref.original_source_id ?? ref.observation_id)),
          ].sort()
          const revalidated: FactVersionRecord = {
            ...f,
            source_refs: survivingRefs,
            independent_evidence_families: survivingFamilies,
          }
          this.#db
            .prepare(
              `UPDATE fact_versions
               SET needs_revalidation = 1, record_json = ?
               WHERE tenant_id = ? AND fact_id = ? AND revision = ?`,
            )
            .run(JSON.stringify(revalidated), input.tenant_id, fid, f.revision)
        }
        this.#enqueueJobInTx(
          {
            tenant_id: input.tenant_id,
            job_type: 'revalidate',
            idempotency_key: `reval:${input.request_id}:${fid}`,
            payload: { namespace: input.namespace, fact_id: fid, deletion_epoch: nextEpoch },
            status: 'pending',
            available_at: input.now_iso,
          },
          input.now_iso,
        )
      }

      for (const pid of delProcs) {
        insertTombstone.run(input.tenant_id, mintId('tmb'), input.namespace, 'procedure', pid, nextEpoch, input.request_id, input.now_iso)
        this.#db
          .prepare("DELETE FROM memory_fts WHERE tenant_id = ? AND object_kind = 'procedure' AND object_id = ?")
          .run(input.tenant_id, pid)
        this.#db
          .prepare("DELETE FROM embedding_records WHERE tenant_id = ? AND object_kind = 'procedure' AND object_id = ?")
          .run(input.tenant_id, pid)
        this.#db
          .prepare("UPDATE procedure_versions SET retention_status = 'purged' WHERE tenant_id = ? AND procedure_id = ?")
          .run(input.tenant_id, pid)
      }

      // Purge v3 MemCells + memcells_fts + memcell_embeddings.
      for (const mcid of delMemCells) {
        insertV3Tombstone.run(input.tenant_id, mintId('tmb'), input.namespace, 'memcell', mcid, nextEpoch, input.request_id, input.now_iso)
        this.#db.prepare('DELETE FROM memcells_fts WHERE tenant_id = ? AND memcell_id = ?').run(input.tenant_id, mcid)
        this.#db.prepare('DELETE FROM memcell_embeddings WHERE tenant_id = ? AND memcell_id = ?').run(input.tenant_id, mcid)
        const existingMc = queryOneRow(
          this.#db,
          'SELECT record_json FROM memcells WHERE tenant_id = ? AND memcell_id = ?',
          input.tenant_id,
          mcid,
        )
        if (existingMc !== undefined) {
          const parsedMc = parseJsonGuarded(existingMc['record_json'], 'memcells.record_json', isMemCellRecord)
          const purgedMc: MemCellRecord = {
            ...parsedMc,
            text: '',
            retention_status: 'purged',
            embedding_vector: undefined,
          }
          this.#db
            .prepare(
              `UPDATE memcells
               SET retention_status = 'purged', text = '', record_json = ?
               WHERE tenant_id = ? AND memcell_id = ?`,
            )
            .run(JSON.stringify(purgedMc), input.tenant_id, mcid)
        }
      }

      // Purge v3 Mental Models + mental_models_fts + mental_model_embeddings.
      for (const mmid of delMentalModels) {
        insertV3Tombstone.run(input.tenant_id, mintId('tmb'), input.namespace, 'mental_model', mmid, nextEpoch, input.request_id, input.now_iso)
        this.#db.prepare('DELETE FROM mental_models_fts WHERE tenant_id = ? AND model_id = ?').run(input.tenant_id, mmid)
        this.#db.prepare('DELETE FROM mental_model_embeddings WHERE tenant_id = ? AND model_id = ?').run(input.tenant_id, mmid)
        const existingMm = queryOneRow(
          this.#db,
          'SELECT record_json FROM mental_models WHERE tenant_id = ? AND model_id = ?',
          input.tenant_id,
          mmid,
        )
        if (existingMm !== undefined) {
          const parsedMm = parseJsonGuarded(existingMm['record_json'], 'mental_models.record_json', isMentalModelRecord)
          const purgedMm: MentalModelRecord = {
            ...parsedMm,
            title: '[PURGED]',
            content: '',
            dirty: true,
            embedding_vector: undefined,
          }
          this.#db
            .prepare(
              `UPDATE mental_models
               SET retention_status = 'purged', title = '[PURGED]', content = '', dirty = 1, record_json = ?
               WHERE tenant_id = ? AND model_id = ?`,
            )
            .run(JSON.stringify(purgedMm), input.tenant_id, mmid)
        }
      }

      const purgedIds = new Set<string>([
        ...delObs,
        ...delPassages,
        ...delTrajectories,
        ...delMemCells,
        ...delMentalModels,
        ...delEps,
        ...delFacts,
        ...delProcs,
      ])
      if (purgedIds.size > 0) {
        for (const e of queryAllRows(this.#db, 'SELECT edge_id, source_id, target_id FROM relation_edges WHERE tenant_id = ?', input.tenant_id)) {
          const eid = colString(e['edge_id'])
          if (purgedIds.has(colString(e['source_id'])) || purgedIds.has(colString(e['target_id']))) {
            delEdges.add(eid)
            this.#db.prepare('DELETE FROM relation_edges WHERE tenant_id = ? AND edge_id = ?').run(input.tenant_id, eid)
          }
        }
      }

      let cacheKeysInvalidated = 0
      if (purgedIds.size > 0) {
        for (const r of queryAllRows(this.#db, 'SELECT run_id, input_source_ids_json FROM model_runs WHERE tenant_id = ?', input.tenant_id)) {
          const ids = parseJsonStringArray(r['input_source_ids_json'], 'model_runs.input_source_ids_json')
          if (ids.some(id => purgedIds.has(id))) {
            this.#db.prepare('DELETE FROM model_runs WHERE tenant_id = ? AND run_id = ?').run(input.tenant_id, colString(r['run_id']))
            cacheKeysInvalidated += 1
          }
        }
      }

      for (const r of queryAllRows(this.#db, 'SELECT session_id, state_json FROM working_state WHERE tenant_id = ? AND namespace = ?', input.tenant_id, input.namespace)) {
        const ws = parseJsonGuarded(r['state_json'], 'working_state.state_json', isWorkingState)
        const cleaned: WorkingState = {
          ...ws,
          recent_observations: ws.recent_observations.filter(o => !delObs.has(o.observation_id)),
          constraints: ws.constraints.filter(c => !delObs.has(c.observation_id)),
          updated_at: input.now_iso,
          version: ws.version + 1,
        }
        this.#db
          .prepare(
            `UPDATE working_state SET state_json = ?, version = ?, updated_at = ?
             WHERE tenant_id = ? AND namespace = ? AND session_id = ?`,
          )
          .run(JSON.stringify(cleaned), cleaned.version, input.now_iso, input.tenant_id, input.namespace, colString(r['session_id']))
      }

      const jobRows = queryAllRows(
        this.#db,
        `SELECT job_id, job_type, idempotency_key FROM jobs
         WHERE tenant_id = ? AND namespace = ? AND status IN ('pending', 'running', 'retry')`,
        input.tenant_id,
        input.namespace,
      )
      const cancelledJobIds: string[] = []
      for (const j of jobRows) {
        if (colString(j['job_type']) === 'revalidate' && colString(j['idempotency_key']).startsWith(`reval:${input.request_id}:`)) {
          continue
        }
        const jid = colString(j['job_id'])
        this.#db
          .prepare("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE tenant_id = ? AND job_id = ?")
          .run(input.now_iso, input.tenant_id, jid)
        cancelledJobIds.push(jid)
      }

      const closure: DeletionClosure = {
        root_ids: [...input.observation_ids, ...input.episode_ids, ...input.fact_ids],
        observation_ids: [...delObs],
        episode_ids: [...delEps],
        chunk_ids: [...delChunks],
        passage_ids: [...delPassages],
        trajectory_ids: [...delTrajectories],
        memcell_ids: [...delMemCells],
        mental_model_ids: [...delMentalModels],
        fact_ids_to_purge: [...delFacts],
        fact_ids_to_revalidate: [...revalFacts],
        relation_edge_ids: [...delEdges],
        cache_keys_invalidated: cacheKeysInvalidated,
      }

      this.#db
        .prepare(
          `INSERT INTO deletion_receipts (
             tenant_id, receipt_id, authorized_request_id, namespace, deletion_epoch,
             closure_json, cancelled_jobs_json, revalidated_json, completed_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, authorized_request_id)
           DO UPDATE SET deletion_epoch = excluded.deletion_epoch, closure_json = excluded.closure_json, completed_at = excluded.completed_at`,
        )
        .run(
          input.tenant_id,
          mintId('del'),
          input.request_id,
          input.namespace,
          nextEpoch,
          JSON.stringify(closure),
          JSON.stringify(cancelledJobIds),
          JSON.stringify([...revalFacts]),
          input.now_iso,
        )

      this.#appendNamespaceLogInTx({
        tenantId: input.tenant_id,
        namespace: input.namespace,
        eventType: 'deletion.closure_completed',
        objectType: 'scope',
        objectId: input.namespace,
        objectRevision: nextEpoch,
        payload: { request_id: input.request_id, deletion_epoch: nextEpoch },
        nowIso: input.now_iso,
      })

      return {
        deletion_epoch: nextEpoch,
        closure,
        cancelled_job_ids: cancelledJobIds,
        revalidated_fact_ids: [...revalFacts],
      }
    })
  }

  /**
   * Check whether any given object IDs are tombstoned across core or Layer 0 tombstones.
   * @param tenantId - Tenant identifier.
   * @param ids - Object or version IDs to check.
   * @returns True when at least one ID is tombstoned.
   */
  async areAnyTombstoned(tenantId: string, ids: readonly string[]): Promise<boolean> {
    this.#assertOpen()
    for (const id of ids) {
      if (this.#isTombstonedInTx(tenantId, id)) return true
    }
    return false
  }

  /**
   * Persist an audited ModelRun record (Section 20.3).
   * @param run - Model run record.
   * @returns Resolves after durable commit.
   */
  async recordModelRun(run: ModelRunRecord): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      this.#db
        .prepare(
          `INSERT INTO model_runs (tenant_id, run_id, task_type, input_source_ids_json, cache_key, record_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, run_id)
           DO UPDATE SET record_json = excluded.record_json`,
        )
        .run(
          run.tenant_id,
          run.run_id,
          run.task_type,
          JSON.stringify(run.input_source_ids),
          `${run.task_type}:${run.input_hash}`,
          JSON.stringify(run),
          run.created_at,
        )
    })
  }

  /**
   * Fetch current namespace watermark vector.
   * @param tenantId - Tenant identifier.
   * @param namespace - Qualified namespace.
   * @returns Watermark snapshot.
   */
  async getWatermarks(tenantId: string, namespace: QualifiedNamespace): Promise<WatermarkSnapshot> {
    this.#assertOpen()
    return this.runInTransaction(() => this.#getWatermarksInTx(tenantId, namespace, new Date().toISOString()))
  }

  /**
   * Check SQLite database and FTS5 index readiness without exposing sensitive paths or credentials.
   * @returns Readiness diagnostics.
   */
  async checkHealth(): Promise<{
    readonly ready: boolean
    readonly latency_ms: number
    readonly detail: string
    readonly index_ready: boolean
  }> {
    if (this.#closed) {
      return { ready: false, latency_ms: 0, detail: 'embedded_sqlite_closed', index_ready: false }
    }
    const start = performance.now()
    const okRow = queryOneRow(this.#db, 'SELECT schema_version FROM meta WHERE singleton = 1')
    const ftsRow = queryOneRow(this.#db, "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'memory_fts'")
    const passFtsRow = queryOneRow(this.#db, "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'passages_fts'")
    const latencyMs = Math.round((performance.now() - start) * 100) / 100
    const ready = okRow !== undefined
    const indexReady = ftsRow !== undefined && passFtsRow !== undefined
    return {
      ready,
      latency_ms: latencyMs,
      detail: ready ? `orsus_embedded_sqlite_v${String(colNumber(okRow['schema_version'], 0))}` : 'embedded_sqlite_not_initialized',
      index_ready: indexReady,
    }
  }

  // ---------------------------------------------------------------------------
  // Extended Concurrency, Dual-Index (Ch. 9.10), Projections & Backup/Restore
  // ---------------------------------------------------------------------------

  /**
   * Register a versioned embedding space enforcing strict isolation and pinned revisions (Section 9.10).
   * @param space - Embedding space metadata.
   * @returns Persisted embedding space record.
   */
  async registerEmbeddingSpace(space: EmbeddedEmbeddingSpace): Promise<EmbeddedEmbeddingSpace> {
    this.#assertOpen()
    if (
      space.model_revision.trim().length === 0
      || space.model_revision === 'RESOLVE_AND_PIN_BEFORE_DEPLOYMENT'
      || space.tokenizer_revision.trim().length === 0
      || space.tokenizer_revision === 'RESOLVE_AND_PIN_BEFORE_DEPLOYMENT'
    ) {
      throw new EmbeddedMemoryError(
        'EMBEDDING_SPACE_ERROR',
        'Embedding space must pin concrete non-placeholder model_revision and tokenizer_revision',
      )
    }
    this.runInTransaction(() => {
      this.#db
        .prepare(
          `INSERT INTO embedding_spaces (
             tenant_id, embedding_space_id, model_id, model_revision, tokenizer_revision, dimensions,
             pooling, normalize, query_template_version, document_template_version, status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, embedding_space_id)
           DO UPDATE SET status = excluded.status`,
        )
        .run(
          space.tenant_id,
          space.embedding_space_id,
          space.model_id,
          space.model_revision,
          space.tokenizer_revision,
          space.dimensions,
          space.pooling,
          space.normalize ? 1 : 0,
          space.query_template_version,
          space.document_template_version,
          space.status,
          space.created_at,
        )
    })
    return space
  }

  /**
   * List registered embedding spaces for a tenant.
   * @param tenantId - Tenant identifier.
   * @returns All registered embedding spaces.
   */
  async listEmbeddingSpaces(tenantId: string): Promise<readonly EmbeddedEmbeddingSpace[]> {
    this.#assertOpen()
    const rows = queryAllRows(this.#db, 'SELECT * FROM embedding_spaces WHERE tenant_id = ? ORDER BY created_at ASC', tenantId)
    return rows.map(r => ({
      tenant_id: colString(r['tenant_id']),
      embedding_space_id: colString(r['embedding_space_id']),
      model_id: colString(r['model_id']),
      model_revision: colString(r['model_revision']),
      tokenizer_revision: colString(r['tokenizer_revision']),
      dimensions: colNumber(r['dimensions'], 0),
      pooling: colString(r['pooling']),
      normalize: colNumber(r['normalize'], 1) === 1,
      query_template_version: colString(r['query_template_version']),
      document_template_version: colString(r['document_template_version']),
      status: parseEmbeddingSpaceStatus(r['status']),
      created_at: colString(r['created_at']),
    }))
  }

  /**
   * Upsert a vector for an object inside a specific `embedding_space_id` (used for Ch. 9.10 dual-index backfill).
   * @param input - Target object and vector coordinates.
   * @returns Resolves after durable commit.
   */
  async upsertEmbeddingRecord(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly object_kind: 'fact' | 'episode' | 'procedure'
    readonly object_id: string
    readonly revision: number
    readonly embedding_space_id: string
    readonly vector: readonly number[]
    readonly now_iso?: string | undefined
  }): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      this.#upsertEmbeddingInTx({
        tenantId: input.tenant_id,
        namespace: input.namespace,
        objectKind: input.object_kind,
        objectId: input.object_id,
        revision: input.revision,
        chunkIndex: 0,
        chunkStart: null,
        chunkEnd: null,
        embeddingSpaceId: input.embedding_space_id,
        vector: input.vector,
        nowIso: input.now_iso ?? new Date().toISOString(),
      })
    })
  }

  /**
   * Atomically switch the active embedding space (`old -> draining`, `target -> active`) with zero downtime
   * and instant reversible rollback (Section 9.10).
   * @param tenantId - Tenant identifier.
   * @param targetSpaceId - Embedding space ID to promote to `'active'`.
   * @returns Previous active space ID (if any) and newly active space ID.
   */
  async switchActiveEmbeddingSpace(
    tenantId: string,
    targetSpaceId: string,
  ): Promise<{ readonly previousActiveSpaceId: string | null; readonly activeSpaceId: string }> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const target = queryOneRow(
        this.#db,
        'SELECT embedding_space_id FROM embedding_spaces WHERE tenant_id = ? AND embedding_space_id = ?',
        tenantId,
        targetSpaceId,
      )
      if (target === undefined) {
        throw new EmbeddedMemoryError('NOT_FOUND', `Embedding space "${targetSpaceId}" is not registered`)
      }
      const prevRow = queryOneRow(
        this.#db,
        "SELECT embedding_space_id FROM embedding_spaces WHERE tenant_id = ? AND status = 'active' LIMIT 1",
        tenantId,
      )
      const previousActiveSpaceId = prevRow === undefined ? null : colString(prevRow['embedding_space_id'])
      if (previousActiveSpaceId !== null && previousActiveSpaceId !== targetSpaceId) {
        this.#db
          .prepare("UPDATE embedding_spaces SET status = 'draining' WHERE tenant_id = ? AND embedding_space_id = ?")
          .run(tenantId, previousActiveSpaceId)
      }
      this.#db
        .prepare("UPDATE embedding_spaces SET status = 'active' WHERE tenant_id = ? AND embedding_space_id = ?")
        .run(tenantId, targetSpaceId)
      return { previousActiveSpaceId, activeSpaceId: targetSpaceId }
    })
  }

  /**
   * Run a dual-index shadow read comparing top-K hits between an active space and a shadow space
   * without ever mixing their vector populations (Section 9.10).
   * @param input - Active/shadow space IDs, paired query vectors, and retrieval filters.
   * @returns Hits from both spaces and their top-K overlap ratio.
   */
  async shadowReadCompare(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly active_space_id: string
    readonly active_query_vector: readonly number[]
    readonly shadow_space_id: string
    readonly shadow_query_vector: readonly number[]
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly limit: number
  }): Promise<DualIndexShadowCompareResult> {
    const activeHits = await this.searchDense({
      tenant_id: input.tenant_id,
      namespaces: input.namespaces,
      query_vector: input.active_query_vector,
      embedding_space_id: input.active_space_id,
      valid_time: input.valid_time,
      recorded_time_cutoff: input.recorded_time_cutoff,
      limit: input.limit,
    })
    const shadowHits = await this.searchDense({
      tenant_id: input.tenant_id,
      namespaces: input.namespaces,
      query_vector: input.shadow_query_vector,
      embedding_space_id: input.shadow_space_id,
      valid_time: input.valid_time,
      recorded_time_cutoff: input.recorded_time_cutoff,
      limit: input.limit,
    })
    const activeIds = new Set(activeHits.map(h => h.memory_version_id))
    const overlapCount = shadowHits.filter(h => activeIds.has(h.memory_version_id)).length
    const denom = Math.max(1, Math.min(input.limit, Math.max(activeHits.length, shadowHits.length)))
    return {
      active_space_id: input.active_space_id,
      shadow_space_id: input.shadow_space_id,
      active_hits: activeHits,
      shadow_hits: shadowHits,
      top_k_overlap: overlapCount / denom,
    }
  }

  /**
   * Claim the next available job atomically via `BEGIN IMMEDIATE`, incrementing `fence` and `attempts`.
   * @param input - Tenant, optional job types filter, worker ID, lease duration, and current clock.
   * @returns Claimed job with newly minted fence token, or null when queue is empty.
   */
  async claimNextJob(input: {
    readonly tenant_id: string
    readonly worker_id: string
    readonly job_types?: readonly MemoryJobRecord['job_type'][] | undefined
    readonly lease_duration_ms: number
    readonly now_iso?: string | undefined
  }): Promise<MemoryJobRecord | null> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const nowIso = input.now_iso ?? new Date().toISOString()
      const leaseMs = Math.max(this.#spec.runtimePolicy.minLeaseDurationMs, input.lease_duration_ms)
      const leaseUntilIso = new Date(Date.parse(nowIso) + leaseMs).toISOString()
      const clauses = ['tenant_id = ?', "status IN ('pending', 'retry')", 'available_at <= ?']
      const params: SQLInputValue[] = [input.tenant_id, nowIso]
      if (input.job_types !== undefined && input.job_types.length > 0) {
        clauses.push(`job_type IN (${sqlPlaceholders(input.job_types.length)})`)
        params.push(...input.job_types)
      }
      const candidate = queryOneRow(
        this.#db,
        `SELECT * FROM jobs
         WHERE ${clauses.join(' AND ')}
         ORDER BY available_at ASC, created_at ASC, job_id ASC
         LIMIT 1`,
        ...params,
      )
      if (candidate === undefined) return null
      const jobId = colString(candidate['job_id'])
      this.#db
        .prepare(
          `UPDATE jobs
           SET status = 'running',
               lease_owner = ?,
               leased_until = ?,
               fence = fence + 1,
               attempts = attempts + 1,
               updated_at = ?
           WHERE tenant_id = ? AND job_id = ?`,
        )
        .run(input.worker_id, leaseUntilIso, nowIso, input.tenant_id, jobId)
      const updated = queryOneRow(this.#db, 'SELECT * FROM jobs WHERE tenant_id = ? AND job_id = ?', input.tenant_id, jobId)
      if (updated === undefined) return null
      return this.#mapJobRow(updated)
    })
  }

  /**
   * Reap expired running leases whose `leased_until <= now_iso`, moving them back to `'retry'` (or `'dead'`).
   * @param tenantId - Tenant identifier.
   * @param nowIso - Current clock ISO timestamp.
   * @returns Reaped job IDs.
   */
  async reapExpiredLeases(tenantId: string, nowIso: string = new Date().toISOString()): Promise<readonly string[]> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const expired = queryAllRows(
        this.#db,
        `SELECT job_id, attempts, max_attempts FROM jobs
         WHERE tenant_id = ? AND status = 'running' AND leased_until IS NOT NULL AND leased_until <= ?`,
        tenantId,
        nowIso,
      )
      const ids: string[] = []
      for (const r of expired) {
        const jobId = colString(r['job_id'])
        const attempts = colNumber(r['attempts'], 0)
        const maxAttempts = colNumber(r['max_attempts'], this.#spec.runtimePolicy.defaultMaxJobAttempts)
        const nextStatus = attempts >= maxAttempts ? 'dead' : 'retry'
        this.#db
          .prepare(
            `UPDATE jobs
             SET status = ?, lease_owner = NULL, leased_until = NULL, available_at = ?, last_error = 'lease_expired', updated_at = ?
             WHERE tenant_id = ? AND job_id = ?`,
          )
          .run(nextStatus, nowIso, nowIso, tenantId, jobId)
        ids.push(jobId)
      }
      return ids
    })
  }

  /**
   * Verify that a worker still holds a live, non-expired lease and exact fence token for a job.
   * Throws `STALE_LEASE` (409) when expired, stolen, cancelled, or fenced out (even by the same worker).
   * @param tenantId - Tenant identifier.
   * @param assertion - Job ID, worker ID, expected fence token, and current clock.
   * @returns Resolves when lease is valid.
   */
  async assertJobLeaseValid(tenantId: string, assertion: JobLeaseAssertion): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      this.#assertJobLeaseInTx(tenantId, assertion)
    })
  }

  /**
   * Mark a leased job as `'succeeded'` only if the caller still owns the active lease and fence token.
   * @param tenantId - Tenant identifier.
   * @param assertion - Lease ownership assertion.
   * @param resultRef - Optional structured result reference.
   * @returns Resolves after durable commit.
   */
  async completeJob(
    tenantId: string,
    assertion: JobLeaseAssertion,
    resultRef: Readonly<Record<string, unknown>> | null = null,
  ): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      const nowIso = assertion.now_iso ?? new Date().toISOString()
      this.#assertJobLeaseInTx(tenantId, { ...assertion, now_iso: nowIso })
      this.#db
        .prepare(
          `UPDATE jobs
           SET status = 'succeeded', leased_until = NULL, result_ref_json = ?, updated_at = ?
           WHERE tenant_id = ? AND job_id = ?`,
        )
        .run(resultRef === null ? null : JSON.stringify(resultRef), nowIso, tenantId, assertion.job_id)
    })
  }

  /**
   * Record one projection outcome and advance the contiguous completed prefix watermark
   * strictly without skipping failed or missing positions (Section 19.6).
   * @param input - Tenant, index name, namespace, log position, outcome, and optional error message.
   * @returns Updated contiguous projection offset state.
   */
  async recordProjectionOutcome(input: {
    readonly tenant_id: string
    readonly index_name: string
    readonly namespace: QualifiedNamespace
    readonly position: number
    readonly outcome: 'applied' | 'noop' | 'rejected_by_policy' | 'failed'
    readonly error_message?: string | undefined
    readonly now_iso?: string | undefined
  }): Promise<EmbeddedProjectionOffset> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const nowIso = input.now_iso ?? new Date().toISOString()
      this.#db
        .prepare(
          `INSERT INTO projection_log_status (tenant_id, index_name, namespace, position, outcome, attempts, error_message, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)
           ON CONFLICT (tenant_id, index_name, namespace, position)
           DO UPDATE SET outcome = excluded.outcome, attempts = attempts + 1, error_message = excluded.error_message, updated_at = excluded.updated_at`,
        )
        .run(
          input.tenant_id,
          input.index_name,
          input.namespace,
          input.position,
          input.outcome,
          input.error_message ?? null,
          nowIso,
        )

      const existing = queryOneRow(
        this.#db,
        `SELECT contiguous_position, completed_positions_json, failed_positions_json
         FROM projection_offsets
         WHERE tenant_id = ? AND index_name = ? AND namespace = ?`,
        input.tenant_id,
        input.index_name,
        input.namespace,
      )

      const current: {
        readonly contiguous_position: number
        readonly completed_positions: readonly number[]
        readonly failed_positions: readonly number[]
      } = existing === undefined
        ? { contiguous_position: 0, completed_positions: [], failed_positions: [] }
        : {
          contiguous_position: colNumber(existing['contiguous_position'], 0),
          completed_positions: parseJsonNumberArray(existing['completed_positions_json'], 'completed_positions_json'),
          failed_positions: parseJsonNumberArray(existing['failed_positions_json'], 'failed_positions_json'),
        }

      const next = advanceContiguousWatermark(current, input.position, input.outcome)
      this.#db
        .prepare(
          `INSERT INTO projection_offsets (
             tenant_id, index_name, namespace, contiguous_position, completed_positions_json, failed_positions_json, last_error, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, index_name, namespace)
           DO UPDATE SET contiguous_position = excluded.contiguous_position,
                         completed_positions_json = excluded.completed_positions_json,
                         failed_positions_json = excluded.failed_positions_json,
                         last_error = excluded.last_error,
                         updated_at = excluded.updated_at`,
        )
        .run(
          input.tenant_id,
          input.index_name,
          input.namespace,
          next.contiguous_position,
          JSON.stringify(next.completed_positions),
          JSON.stringify(next.failed_positions),
          input.outcome === 'failed' ? (input.error_message ?? 'projection_failed') : null,
          nowIso,
        )

      return {
        tenant_id: input.tenant_id,
        index_name: input.index_name,
        namespace: input.namespace,
        contiguous_position: next.contiguous_position,
        completed_positions: next.completed_positions,
        failed_positions: next.failed_positions,
        last_error: input.outcome === 'failed' ? (input.error_message ?? 'projection_failed') : null,
        updated_at: nowIso,
      }
    })
  }

  /**
   * Read the current contiguous projection offset state for an index and namespace.
   * @param tenantId - Tenant identifier.
   * @param indexName - Projection index name.
   * @param namespace - Qualified namespace.
   * @returns Projection offset record or null.
   */
  async getProjectionOffset(
    tenantId: string,
    indexName: string,
    namespace: QualifiedNamespace,
  ): Promise<EmbeddedProjectionOffset | null> {
    this.#assertOpen()
    const row = queryOneRow(
      this.#db,
      'SELECT * FROM projection_offsets WHERE tenant_id = ? AND index_name = ? AND namespace = ?',
      tenantId,
      indexName,
      namespace,
    )
    if (row === undefined) return null
    return {
      tenant_id: colString(row['tenant_id']),
      index_name: colString(row['index_name']),
      namespace: parseQualifiedNamespace(row['namespace']),
      contiguous_position: colNumber(row['contiguous_position'], 0),
      completed_positions: parseJsonNumberArray(row['completed_positions_json'], 'completed_positions_json'),
      failed_positions: parseJsonNumberArray(row['failed_positions_json'], 'failed_positions_json'),
      last_error: colNullableString(row['last_error']),
      updated_at: colString(row['updated_at']),
    }
  }

  /**
   * Set or clear a scope read barrier (`read_barrier_until`) enforced by `finalizeReadLinearization`.
   * @param tenantId - Tenant identifier.
   * @param namespace - Qualified namespace.
   * @param barrierUntilIso - Barrier expiration ISO timestamp, or null to lift the barrier.
   * @returns Resolves after durable commit.
   */
  async setReadBarrier(tenantId: string, namespace: QualifiedNamespace, barrierUntilIso: string | null): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      const nowIso = new Date().toISOString()
      this.#ensureScopeInTx(tenantId, namespace, nowIso)
      this.#db
        .prepare('UPDATE scope_state SET read_barrier_until = ?, updated_at = ? WHERE tenant_id = ? AND namespace = ?')
        .run(barrierUntilIso, nowIso, tenantId, namespace)
    })
  }

  /**
   * Export durable tombstones (both core and Layer 0) for external backup-retention non-resurrection storage.
   * @param tenantId - Optional tenant filter; exports all tenants when omitted.
   * @returns Immutable list of durable tombstones.
   */
  async exportTombstones(tenantId?: string): Promise<readonly DurableEmbeddedTombstone[]> {
    this.#assertOpen()
    const coreRows = tenantId === undefined
      ? queryAllRows(this.#db, 'SELECT * FROM tombstones ORDER BY deleted_at ASC, tombstone_id ASC')
      : queryAllRows(this.#db, 'SELECT * FROM tombstones WHERE tenant_id = ? ORDER BY deleted_at ASC, tombstone_id ASC', tenantId)
    const l0Rows = tenantId === undefined
      ? queryAllRows(this.#db, 'SELECT * FROM layer0_tombstones ORDER BY deleted_at ASC, tombstone_id ASC')
      : queryAllRows(this.#db, 'SELECT * FROM layer0_tombstones WHERE tenant_id = ? ORDER BY deleted_at ASC, tombstone_id ASC', tenantId)
    const v3Rows = tenantId === undefined
      ? queryAllRows(this.#db, 'SELECT * FROM v3_tombstones ORDER BY deleted_at ASC, tombstone_id ASC')
      : queryAllRows(this.#db, 'SELECT * FROM v3_tombstones WHERE tenant_id = ? ORDER BY deleted_at ASC, tombstone_id ASC', tenantId)
    const mapRow = (r: SqliteRowRecord): DurableEmbeddedTombstone => ({
      tenant_id: colString(r['tenant_id']),
      tombstone_id: colString(r['tombstone_id']),
      namespace: parseQualifiedNamespace(r['namespace']),
      target_type: parseTombstoneTargetType(r['target_type']),
      target_id: colString(r['target_id']),
      deletion_epoch: colNumber(r['deletion_epoch'], 1),
      authorized_request_id: colString(r['authorized_request_id']),
      deleted_at: colString(r['deleted_at']),
    })
    return [...coreRows.map(mapRow), ...l0Rows.map(mapRow), ...v3Rows.map(mapRow)].sort(
      (a, b) => a.deleted_at.localeCompare(b.deleted_at) || a.tombstone_id.localeCompare(b.tombstone_id),
    )
  }

  /**
   * Create a consistent standalone SQLite backup file using SQLite `VACUUM INTO` so WAL contents
   * are atomically compacted into a clean self-contained database image.
   * @param destPath - Destination filesystem path for the backup file.
   * @returns Destination backup path.
   */
  async backupToFile(destPath: string): Promise<string> {
    this.#assertOpen()
    mkdirSync(dirname(destPath), { recursive: true })
    if (existsSync(destPath)) rmSync(destPath, { force: true })
    const escaped = destPath.replaceAll("'", "''")
    this.#db.exec(`VACUUM INTO '${escaped}'`)
    return destPath
  }

  /**
   * Restore a SQLite backup image to `targetPath`, raise scope read barriers BEFORE allowing reads,
   * replay external tombstones and purge all derived records/passages/trajectories/FTS5/embeddings
   * so deleted memories NEVER resurrect from an older backup, then lift read barriers (Section 18.4).
   * @param input - Backup file path, target file path, and external tombstone ledger.
   * @returns Detailed restore and purge report.
   */
  static async restoreWithTombstoneReplay(
    input: RestoreWithTombstoneReplayInput,
  ): Promise<RestoreWithTombstoneReplayReport> {
    if (!existsSync(input.backupPath)) {
      throw new EmbeddedMemoryError('NOT_FOUND', `Backup file does not exist: ${input.backupPath}`)
    }
    mkdirSync(dirname(input.targetPath), { recursive: true })
    rmSync(`${input.targetPath}-wal`, { force: true })
    rmSync(`${input.targetPath}-shm`, { force: true })
    copyFileSync(input.backupPath, input.targetPath)

    const nowIso = input.nowIso ?? new Date().toISOString()
    const restored = new EmbeddedMemoryStorage({ dbPath: input.targetPath })
    const barrierMs = input.barrierDurationMs ?? restored.getResolvedSpec().runtimePolicy.restoreBarrierDurationMs
    const barrierUntilIso = new Date(Date.parse(nowIso) + barrierMs).toISOString()
    try {
      let observationsPurged = 0
      let episodesPurged = 0
      let passagesPurged = 0
      let trajectoriesPurged = 0
      let memcellsPurged = 0
      let mentalModelsPurged = 0
      let factsPurged = 0
      let proceduresPurged = 0
      let ftsRowsPurged = 0
      let embeddingsPurged = 0

      const scopes = new Map<string, { tenantId: string; namespace: QualifiedNamespace; items: DurableEmbeddedTombstone[] }>()
      for (const t of input.tombstones) {
        const key = `${t.tenant_id}|${t.namespace}`
        const bucket = scopes.get(key)
        if (bucket !== undefined) {
          bucket.items.push(t)
        } else {
          scopes.set(key, { tenantId: t.tenant_id, namespace: t.namespace, items: [t] })
        }
      }

      for (const bucket of scopes.values()) {
        await restored.setReadBarrier(bucket.tenantId, bucket.namespace, barrierUntilIso)
      }

      for (const bucket of scopes.values()) {
        const obsIds = bucket.items.filter(t => t.target_type === 'observation').map(t => t.target_id)
        const epIds = bucket.items.filter(t => t.target_type === 'episode').map(t => t.target_id)
        const factIds = bucket.items.filter(t => t.target_type === 'fact').map(t => t.target_id)
        const deleteEntireNamespace = bucket.items.some(t => t.target_type === 'scope')

        const replayResult = await restored.executeDeletionClosure({
          tenant_id: bucket.tenantId,
          namespace: bucket.namespace,
          request_id: `restore_replay:${bucket.tenantId}:${bucket.namespace}:${nowIso}`,
          observation_ids: obsIds,
          episode_ids: epIds,
          fact_ids: factIds,
          delete_entire_namespace: deleteEntireNamespace,
          now_iso: nowIso,
        })
        observationsPurged += replayResult.closure.observation_ids.length
        episodesPurged += replayResult.closure.episode_ids.length
        passagesPurged += replayResult.closure.passage_ids?.length ?? 0
        trajectoriesPurged += replayResult.closure.trajectory_ids?.length ?? 0
        memcellsPurged += replayResult.closure.memcell_ids?.length ?? 0
        mentalModelsPurged += replayResult.closure.mental_model_ids?.length ?? 0
        factsPurged += replayResult.closure.fact_ids_to_purge.length

        restored.runInTransaction((db) => {
          let maxEpoch = replayResult.deletion_epoch
          for (const t of bucket.items) {
            maxEpoch = Math.max(maxEpoch, t.deletion_epoch)
            if (t.target_type === 'passage' || t.target_type === 'trajectory') {
              db.prepare(
                `INSERT OR IGNORE INTO layer0_tombstones (
                   tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              ).run(
                t.tenant_id,
                t.tombstone_id,
                t.namespace,
                t.target_type,
                t.target_id,
                t.deletion_epoch,
                t.authorized_request_id,
                t.deleted_at,
              )
              if (t.target_type === 'passage') {
                const delP = db
                  .prepare("UPDATE raw_passages SET retention_status = 'purged', text = '', indexed_text = '' WHERE tenant_id = ? AND passage_id = ? AND retention_status <> 'purged'")
                  .run(t.tenant_id, t.target_id)
                if (Number(delP.changes) > 0) passagesPurged += 1
                ftsRowsPurged += Number(db.prepare('DELETE FROM passages_fts WHERE tenant_id = ? AND passage_id = ?').run(t.tenant_id, t.target_id).changes)
                embeddingsPurged += Number(db.prepare('DELETE FROM passage_embeddings WHERE tenant_id = ? AND passage_id = ?').run(t.tenant_id, t.target_id).changes)
              } else {
                const delT = db
                  .prepare("UPDATE trajectories SET retention_status = 'purged', goal = '' WHERE tenant_id = ? AND trajectory_id = ? AND retention_status <> 'purged'")
                  .run(t.tenant_id, t.target_id)
                if (Number(delT.changes) > 0) trajectoriesPurged += 1
                ftsRowsPurged += Number(db.prepare('DELETE FROM trajectories_fts WHERE tenant_id = ? AND trajectory_id = ?').run(t.tenant_id, t.target_id).changes)
              }
            } else if (t.target_type === 'memcell' || t.target_type === 'mental_model') {
              db.prepare(
                `INSERT OR IGNORE INTO v3_tombstones (
                   tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              ).run(
                t.tenant_id,
                t.tombstone_id,
                t.namespace,
                t.target_type,
                t.target_id,
                t.deletion_epoch,
                t.authorized_request_id,
                t.deleted_at,
              )
              if (t.target_type === 'memcell') {
                const delMc = db
                  .prepare("UPDATE memcells SET retention_status = 'purged', text = '' WHERE tenant_id = ? AND memcell_id = ? AND retention_status <> 'purged'")
                  .run(t.tenant_id, t.target_id)
                if (Number(delMc.changes) > 0) memcellsPurged += 1
                ftsRowsPurged += Number(db.prepare('DELETE FROM memcells_fts WHERE tenant_id = ? AND memcell_id = ?').run(t.tenant_id, t.target_id).changes)
                embeddingsPurged += Number(db.prepare('DELETE FROM memcell_embeddings WHERE tenant_id = ? AND memcell_id = ?').run(t.tenant_id, t.target_id).changes)
              } else {
                const delMm = db
                  .prepare("UPDATE mental_models SET retention_status = 'purged', title = '[PURGED]', content = '', dirty = 1 WHERE tenant_id = ? AND model_id = ? AND retention_status <> 'purged'")
                  .run(t.tenant_id, t.target_id)
                if (Number(delMm.changes) > 0) mentalModelsPurged += 1
                ftsRowsPurged += Number(db.prepare('DELETE FROM mental_models_fts WHERE tenant_id = ? AND model_id = ?').run(t.tenant_id, t.target_id).changes)
                embeddingsPurged += Number(db.prepare('DELETE FROM mental_model_embeddings WHERE tenant_id = ? AND model_id = ?').run(t.tenant_id, t.target_id).changes)
              }
            } else {
              db.prepare(
                `INSERT OR IGNORE INTO tombstones (
                   tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              ).run(
                t.tenant_id,
                t.tombstone_id,
                t.namespace,
                t.target_type,
                t.target_id,
                t.deletion_epoch,
                t.authorized_request_id,
                t.deleted_at,
              )
              if (t.target_type === 'procedure') {
                const delProc = db
                  .prepare("UPDATE procedure_versions SET retention_status = 'purged' WHERE tenant_id = ? AND procedure_id = ?")
                  .run(t.tenant_id, t.target_id)
                if (Number(delProc.changes) > 0) proceduresPurged += 1
                ftsRowsPurged += Number(
                  db.prepare("DELETE FROM memory_fts WHERE tenant_id = ? AND object_kind = 'procedure' AND object_id = ?").run(t.tenant_id, t.target_id).changes,
                )
                embeddingsPurged += Number(
                  db.prepare("DELETE FROM embedding_records WHERE tenant_id = ? AND object_kind = 'procedure' AND object_id = ?").run(t.tenant_id, t.target_id).changes,
                )
              }
            }
          }
          db.prepare('UPDATE scope_state SET deletion_epoch = MAX(deletion_epoch, ?), updated_at = ? WHERE tenant_id = ? AND namespace = ?').run(
            maxEpoch,
            nowIso,
            bucket.tenantId,
            bucket.namespace,
          )
          // Sweep any remaining FTS / embedding rows whose underlying objects are purged.
          ftsRowsPurged += Number(
            db
              .prepare(
                `DELETE FROM memory_fts
                 WHERE tenant_id = ? AND namespace = ?
                   AND (
                     (object_kind = 'fact' AND object_id IN (SELECT fact_id FROM fact_versions WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged')))
                     OR (object_kind = 'episode' AND object_id IN (SELECT episode_id FROM episodes WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged')))
                     OR (object_kind = 'procedure' AND object_id IN (SELECT procedure_id FROM procedure_versions WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged')))
                   )`,
              )
              .run(bucket.tenantId, bucket.namespace, bucket.tenantId, bucket.tenantId, bucket.tenantId).changes,
          )
          ftsRowsPurged += Number(
            db
              .prepare(
                `DELETE FROM passages_fts
                 WHERE tenant_id = ? AND namespace = ?
                   AND passage_id IN (SELECT passage_id FROM raw_passages WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged'))`,
              )
              .run(bucket.tenantId, bucket.namespace, bucket.tenantId).changes,
          )
          ftsRowsPurged += Number(
            db
              .prepare(
                `DELETE FROM trajectories_fts
                 WHERE tenant_id = ? AND namespace = ?
                   AND trajectory_id IN (SELECT trajectory_id FROM trajectories WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged'))`,
              )
              .run(bucket.tenantId, bucket.namespace, bucket.tenantId).changes,
          )
          embeddingsPurged += Number(
            db
              .prepare(
                `DELETE FROM embedding_records
                 WHERE tenant_id = ? AND namespace = ?
                   AND (
                     (object_kind = 'fact' AND object_id IN (SELECT fact_id FROM fact_versions WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged')))
                     OR (object_kind = 'episode' AND object_id IN (SELECT episode_id FROM episodes WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged')))
                     OR (object_kind = 'procedure' AND object_id IN (SELECT procedure_id FROM procedure_versions WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged')))
                   )`,
              )
              .run(bucket.tenantId, bucket.namespace, bucket.tenantId, bucket.tenantId, bucket.tenantId).changes,
          )
          embeddingsPurged += Number(
            db
              .prepare(
                `DELETE FROM passage_embeddings
                 WHERE tenant_id = ? AND namespace = ?
                   AND passage_id IN (SELECT passage_id FROM raw_passages WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged'))`,
              )
              .run(bucket.tenantId, bucket.namespace, bucket.tenantId).changes,
          )
          ftsRowsPurged += Number(
            db
              .prepare(
                `DELETE FROM memcells_fts
                 WHERE tenant_id = ? AND namespace = ?
                   AND memcell_id IN (SELECT memcell_id FROM memcells WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged'))`,
              )
              .run(bucket.tenantId, bucket.namespace, bucket.tenantId).changes,
          )
          ftsRowsPurged += Number(
            db
              .prepare(
                `DELETE FROM mental_models_fts
                 WHERE tenant_id = ? AND namespace = ?
                   AND model_id IN (SELECT model_id FROM mental_models WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged'))`,
              )
              .run(bucket.tenantId, bucket.namespace, bucket.tenantId).changes,
          )
          embeddingsPurged += Number(
            db
              .prepare(
                `DELETE FROM memcell_embeddings
                 WHERE tenant_id = ? AND namespace = ?
                   AND memcell_id IN (SELECT memcell_id FROM memcells WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged'))`,
              )
              .run(bucket.tenantId, bucket.namespace, bucket.tenantId).changes,
          )
          embeddingsPurged += Number(
            db
              .prepare(
                `DELETE FROM mental_model_embeddings
                 WHERE tenant_id = ? AND namespace = ?
                   AND model_id IN (SELECT model_id FROM mental_models WHERE tenant_id = ? AND retention_status IN ('tombstoned', 'purged'))`,
              )
              .run(bucket.tenantId, bucket.namespace, bucket.tenantId).changes,
          )
        })
      }

      for (const bucket of scopes.values()) {
        await restored.setReadBarrier(bucket.tenantId, bucket.namespace, null)
      }

      return {
        targetPath: input.targetPath,
        tombstonesReplayed: input.tombstones.length,
        observationsPurged,
        episodesPurged,
        passagesPurged,
        trajectoriesPurged,
        memcellsPurged,
        mentalModelsPurged,
        factsPurged,
        proceduresPurged,
        ftsRowsPurged,
        embeddingsPurged,
        readBarrierLifted: true,
      }
    } finally {
      restored.close()
    }
  }
}

/**
 * Create and initialize an {@link EmbeddedMemoryStorage} instance backed by Node's built-in `node:sqlite`.
 * @param options - Database file path (`':memory:'` allowed) and validated SQLite storage config.
 * @returns Initialized {@link EmbeddedMemoryStorage} instance.
 */
export function createEmbeddedMemoryStorage(options: EmbeddedMemoryStorageOptions): EmbeddedMemoryStorage {
  return new EmbeddedMemoryStorage(options)
}
