/* oxlint-disable typescript/require-await -- node:sqlite runs synchronously while MemoryStoragePort methods return Promises. */
/**
 * Full `node:sqlite` implementation of Orsus `MemoryStoragePort` and `Layer0AndTrajectoryStoragePort`
 * with WAL + `BEGIN IMMEDIATE` serialization, SQLite FTS5 multilingual+code BM25, space-isolated
 * Float32 vector search, Layer 0 lossless passages & neighbor windows, structured trajectories,
 * Ch. 9.10 dual-index migration, lease/fence job locking, contiguous projection watermarks,
 * final read linearization gate, recursive `D_closure` deletion, and backup/restore non-resurrection.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/storage
 */

import { LOST_TO_QUALIFIER } from '@moonweaveai/orsus-experimental-memory-math'
import { retireDecidedPassagesInTx, reviveDecidedPassagesInTx } from './decided-passages.ts'
import { memcellCandidate, rawPassageCandidate, trajectoryCandidate, unrankedScores } from './source-candidates.ts'
import type { DeletionClosureOutcome, DeletionClosureRequest, MemoryHistoryRecord, ReadFinalizationInput } from './types.ts'
import { materializeSourcePassagesInTx, sourceMaterializationInTx } from './source-atoms.ts'
import {
  checkV9ReadVersionLiveInTx,
  commitV9ExtractionAndReconciliationInTx,
  getV9NodesByIdsInTx,
  listActiveGraphForConsolidationInTx,
  listEligibleIncidencesByEntitiesInTx,
  listV9SynthesesInTx,
  purgeV9ClosureInTx,
  searchUnifiedBm25InTx,
  searchUnifiedDenseInTx,
  searchUnifiedTemporalInTx,
  upsertV9SynthesisInTx,
  closeFactRevisionInTx,
  copyFactVectorsInTx,
} from './v9-unified-cls.ts'
import type {
  V9ActiveConsolidationGraph,
  V9CommitWindowInput,
  V9CommitWindowResult,
  V9EligibleIncidenceMatch,
  V9ListEligibleIncidencesInput,
  V9SynthesisRecord,
  V9TemporalWindow,
  V9UnifiedBm25SearchInput,
  V9UnifiedDenseSearchInput,
  V9UnifiedStorageHit,
  V9UnifiedTemporalSearchInput,
  V9UpsertSynthesisInput,
} from './v9-types.ts'
import { searchAngularCandidates, type AngularVectorKey } from './angular-index.ts'
import { classifyLegacyRetainOccurrence } from './retain-occurrence.ts'
import { createObservationCitationResolver } from './observation-citations.ts'
import { replayReaderUtility, type ReaderFeedbackEffects, type ReaderFeedbackTarget, type ReaderProbe } from './reader-feedback.ts'
import { timelineSourcesFit } from './timeline-source-time.ts'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  resolveEmbeddedMemoryConfig,
  type OpenEmbeddedDbOptions,
  type ResolvedEmbeddedMemorySpec,
} from './config.ts'
import type { EntityAliasResult, EntityAliasRow, FactControlRead, FactControlSnapshot, FactControlWrite } from './types.ts'
import {
  copyRetainWindowSourceReceipt,
  isRetainSessionSourceSummary,
  isRetainWindowSourceReceipt,
  summarizeRetainSources,
} from './retain-window-source-receipts.ts'
import { factClosureSources, factClosureSourceRevoked, purgeFactClosureRevision } from './fact-closures.ts'
import { mergeAssertionSourceRefs, selectSufficientAssertionRefs } from './assertion-source-groups.ts'
import { EmbeddedMemoryError } from './errors.ts'
import { commitWorkingState, pruneWorkingState } from './working-state.ts'
import {
  commitRawPassagesInTx,
  fetchPassageNeighborWindowInTx,
  getPassagesByIdsInTx,
  getSourcePassagesInTx,
  saveTrajectoryInTx,
  searchPassagesBm25InTx,
  readSourceEmbeddingPage,
  searchPassagesDenseInTx,
  searchTrajectoriesInTx,
  upsertPassageEmbeddingsInTx,
} from './layer0.ts'
import { claimApplicability, raisedTrustQualifiers, sharesClaimApplicability } from './claim-identity.ts'
import {
  advanceContiguousWatermark,
  buildCjkLexicalIndexText,
  buildCodeIdentifierIndexText,
  buildSafeFts5MatchQuery,
  canonicalJson,
  cosineSimilarityBlob,
  encodeVectorFloat32Blob,
  initialAuthoredFactStatus,
  isFactBitemporallyVisible,
  isPassageBitemporallyVisible,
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
  isModelRunRecord,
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
import { normalizeSubjectLookupKey, openEmbeddedDatabase, runImmediateTransaction } from './schema.ts'
import {
  commitMemCellInTx,
  getAdjacentMemCellsInTx,
  getMemCellsByIdsInTx,
  invalidateGraphEdgesInTx,
  listMentalModelsInTx,
  listRecentMemCellsInTx,
  markMemCellsSupersededByFactInTx,
  markMentalModelsDirtyForSourcesInTx,
  searchMemCellsBm25InTx,
  searchMemCellsByTimeRangeInTx,
  searchMemCellsDenseInTx,
  searchMentalModelsBm25InTx,
  searchMentalModelsDenseInTx,
  upsertMemCellEmbeddingsInTx,
  upsertMentalModelInTx,
} from './v3-memcells.ts'
import type {
  AdjacentMemCellsInput,
  AtomicConsolidationCommitInput,
  AtomicIngestCommitInput,
  ClaimRetainJobInput,
  ClaimedRetainJob,
  AtomicIngestCommitResult,
  CommitMemCellResult,
  CommitRawPassagesInput,
  CommitRawPassagesResult,
  ListActiveFactsBySubjectInput,
  ListFactsInput,
  MarkMemCellsSupersededInput,
  TimeRangeSearchInput,
  TimeRangeSearchResult,
  DeletionClosure,
  DurableEmbeddedTombstone,
  EmbeddedEmbeddingSpace,
  EmbeddedProjectionOffset,
  EpisodeChunk,
  EpisodeRecord,
  EpisodeSpan,
  ExposureReceipt,
  ExposureReceiptReader,
  FactClosureFence,
  FactVersionRecord,
  FeedbackEvent,
  FactByIdReadOptions,
  FactReadSnapshot,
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
  RejectedPiece,
  RejectedPieceInput,
  EnqueueMemoryJobInput,
  MemoryJobRecord,
  SettleRetainJobInput,
  MemoryUtilityRecord,
  MentalModelBm25SearchInput,
  MentalModelDenseSearchInput,
  MentalModelRecord,
  MentalModelWriteFence,
  MentalModelSearchHit,
  ModelRunRecord,
  ObservationRecord,
  RetainCheckpoint,
  RetainFallbackCommitResult,
  RetainFallbackDeferralReason,
  RetainWindowSourceReceipt,
  RetainMemCellFence,
  RetainScopeFence,
  PassageBm25SearchInput,
  PassageDenseSearchInput,
  PassageSearchHit,
  ProceduralMemoryRecord,
  QualifiedNamespace,
  RawPassageRecord,
  SourcePassageLookupInput,
  RetrievalCandidate,
  ReviewHistoryEntry,
  SourceRef,
  StorageBm25SearchInput,
  StorageSearchHit,
  TrajectoryRecord,
  TrajectorySearchInput,
  UpsertMemCellEmbeddingsInput,
  SourceEmbeddingPageInput,
  SourceEmbeddingPageRow,
  UpsertPassageEmbeddingsInput,
  ValidTimeFilter,
  StoredDeletionReceipt,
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

/** Scoped fact-control row retained across an embedded database replacement. */
export interface DurableEmbeddedFactControl {
  readonly tenantId: string
  readonly namespace: QualifiedNamespace
  readonly factId: string
  readonly paused: boolean
  readonly pinned: boolean | null
  readonly updatedAt: string
}

/** Input for restoring a SQLite backup file with mandatory external tombstone replay. */
export interface RestoreWithTombstoneReplayInput {
  /** Path to the backup SQLite file produced earlier (potentially before deletions). */
  readonly backupPath: string
  /** Destination path where the restored SQLite file will be written. */
  readonly targetPath: string
  /** Optional source span bound when a predecessor backup needs its first source projection. */
  readonly sourceSpanMaxCodePoints?: number | undefined
  /** External durable tombstones to replay BEFORE lifting the read barrier. */
  readonly tombstones: readonly DurableEmbeddedTombstone[]
  /** Fact controls captured before closing the live database being replaced. */
  readonly factControls?: readonly DurableEmbeddedFactControl[]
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

const readVersionIdPattern = /^(F|E|P|O|T|L0|MC|MM):(.+):v([1-9]\d*)$/u

function extractRawObjectId(versionOrId: string): string {
  return readVersionIdPattern.exec(versionOrId)?.[2] ?? versionOrId
}

function reviseFactEnd(row: FactVersionRecord, effectiveEnd: string | null) {
  if (effectiveEnd === null || Date.parse(effectiveEnd) <= Date.parse(row.valid_from)) {
    return { valid_to: row.valid_to, epistemic_status: 'invalidated' as const }
  }
  const end = row.valid_to !== null && Date.parse(row.valid_to) < Date.parse(effectiveEnd)
    ? row.valid_to
    : effectiveEnd
  return { valid_to: end, epistemic_status: row.epistemic_status }
}

/** First revision of a fact written by one consolidation action. */
function authoredFactRow(
  input: AtomicConsolidationCommitInput,
  entry: AtomicConsolidationCommitInput['actions'][number],
  proposition: AtomicConsolidationCommitInput['actions'][number]['action']['proposition'],
  version: {
    readonly factId: string
    readonly epistemicStatus: FactVersionRecord['epistemic_status']
    readonly validFrom: string
    readonly nowIso: string
    readonly supersedesFactId: string | null
    readonly changeType?: FactVersionRecord['change_type']
    readonly mandatoryConstraint: boolean
  },
): FactVersionRecord {
  const { action } = entry
  return {
    fact_id: version.factId,
    revision: 1,
    tenant_id: input.tenant_id,
    namespace: input.namespace,
    slot_key: entry.slot_key,
    proposition_key: entry.proposition_key,
    cardinality: proposition.cardinality,
    subject_id: proposition.subject_id,
    predicate: proposition.predicate,
    value: proposition.value,
    qualifiers: proposition.qualifiers,
    polarity: proposition.polarity,
    modality: proposition.modality,
    category: proposition.category,
    epistemic_kind: proposition.epistemic_kind,
    epistemic_status: version.epistemicStatus,
    retention_status: 'active',
    statement: proposition.statement,
    valid_from: version.validFrom,
    valid_to: action.valid_to,
    time_precision: action.time_precision,
    time_basis: action.time_basis,
    recorded_from: version.nowIso,
    recorded_to: null,
    source_refs: action.source_refs,
    independent_evidence_families: entry.independent_families,
    fact_confidence: null,
    confidence_kind: 'not_calibrated',
    supersedes_fact_id: version.supersedesFactId,
    ...(version.changeType === undefined ? {} : { change_type: version.changeType }),
    is_latest: true,
    ...(entry.source_memcell_id === undefined ? {} : { source_memcell_id: entry.source_memcell_id }),
    ...(entry.memory_kind === undefined ? {} : { memory_kind: entry.memory_kind }),
    ...(entry.relation_kind === undefined ? {} : { relation_kind: entry.relation_kind }),
    mandatory_constraint: version.mandatoryConstraint,
    model_run_id: entry.model_run_id,
    embedding_space_id: entry.embedding_space_id ?? null,
    ...(entry.embedding_vector === undefined ? {} : { embedding_vector: entry.embedding_vector }),
  }
}

/** Order search hits by descending score, ties by version ID. */
function byRawScore(
  a: { readonly raw_score: number; readonly memory_version_id: string },
  b: { readonly raw_score: number; readonly memory_version_id: string },
): number {
  return b.raw_score - a.raw_score || a.memory_version_id.localeCompare(b.memory_version_id)
}

/** The first `limit` hits, numbered from rank 1. */
function takeRanked<T>(hits: readonly T[], limit: number): (T & { rank: number })[] {
  return hits.slice(0, limit).map((hit, idx) => ({ ...hit, rank: idx + 1 }))
}

function retainClaimSlotKey(
  input: AtomicConsolidationCommitInput, entry: AtomicConsolidationCommitInput['actions'][number],
): string {
  const { subject_id: subject, predicate, qualifiers } = entry.action.proposition
  return sha256Hex(canonicalJson([
    'slot.v1', input.tenant_id, input.namespace, subject.trim().toLowerCase(), predicate.trim().toLowerCase(),
    entry.canonical_claim_qualifiers ?? claimApplicability(entry.action) ?? qualifiers,
  ]))
}

function hasGroupedAssertionRefs(refs: readonly SourceRef[]): boolean {
  return refs.some(ref => ref.derivation_groups !== undefined)
}

function withAssertionRefs(fact: FactVersionRecord, sourceRefs: readonly SourceRef[]): FactVersionRecord {
  const { source_memcell_id: _historicalCell, ...row } = fact
  return {
    ...row,
    source_refs: sourceRefs,
    independent_evidence_families: [...new Set(sourceRefs.map(ref =>
      ref.evidence_family_id ?? ref.original_source_id ?? ref.observation_id))].sort(),
  }
}

function appendFactListingSelectors(
  listing: NonNullable<ListFactsInput['listing']>, clauses: string[], params: SQLInputValue[],
): void {
  if (!listing.include_archived) clauses.push("f.retention_status = 'active'")
  if (listing.after !== undefined) {
    clauses.push(`unixepoch(f.valid_from, 'subsec') <= unixepoch(?, 'subsec') AND
      (unixepoch(f.valid_from, 'subsec') <> unixepoch(?, 'subsec') OR f.fact_id > ?)`)
    params.push(listing.after.valid_from, listing.after.valid_from, listing.after.fact_id)
  }
  const control = 'FROM fact_controls c WHERE c.tenant_id = f.tenant_id AND c.namespace = f.namespace AND c.fact_id = f.fact_id'
  if (listing.pinned_only) clauses.push(`COALESCE((SELECT c.pinned ${control}), f.mandatory_constraint) = 1`)
  if (listing.exclude_pinned) clauses.push(`COALESCE((SELECT c.pinned ${control}), f.mandatory_constraint) = 0`)
  if (listing.source_session !== undefined) {
    clauses.push("json_extract(f.record_json, '$.qualifiers.source_session') = ?")
    params.push(listing.source_session)
  }
  if (listing.client_id !== undefined) {
    clauses.push("COALESCE(json_extract(f.record_json, '$.qualifiers.client_id'), 'orsus') = ?")
    params.push(listing.client_id)
  }
  if (listing.paused !== undefined) {
    clauses.push(`COALESCE((SELECT c.paused ${control}), 0) = ?`)
    params.push(Number(listing.paused))
  }
  if (listing.trust !== undefined) {
    const trust = "json_extract(f.record_json, '$.qualifiers.trust')"
    clauses.push(`CASE WHEN ${trust} IN ('internal', 'verified', 'untrusted') THEN ${trust}
      WHEN f.epistemic_kind IN ('observed_fact', 'declared_policy') THEN 'verified'
      WHEN f.epistemic_kind = 'reported_fact' THEN 'internal' ELSE 'untrusted' END = ?`)
    params.push(listing.trust)
  }
  if (listing.kinds?.length) {
    const kind = "COALESCE(json_extract(f.record_json, '$.qualifiers.memory_kind'), json_extract(f.record_json, '$.memory_kind'))"
    clauses.push(`CASE WHEN ${kind} IN ('procedure', 'episode', 'preference') THEN ${kind} ELSE 'fact' END
      IN (SELECT value FROM json_each(?))`)
    params.push(JSON.stringify(listing.kinds))
  }
  const entities = "json_each(f.record_json, '$.qualifiers.entities')"
  if (listing.entity) {
    clauses.push(`(orsus_subject_key_v1(f.subject_id) = ? OR EXISTS (
      SELECT 1 FROM ${entities} WHERE type = 'text' AND orsus_subject_key_v1(value) = ?))`)
    params.push(listing.entity, listing.entity)
  }
  if (listing.tags?.length) {
    clauses.push(`EXISTS (SELECT 1 FROM json_each(f.record_json, '$.qualifiers.tags')
      WHERE type = 'text' AND orsus_subject_key_v1(value) IN (SELECT value FROM json_each(?)))`)
    params.push(JSON.stringify(listing.tags))
  }
}

const groupedAssertionPredicate = `EXISTS (
  SELECT 1 FROM json_each(f.record_json, '$.source_refs') src
  WHERE json_type(src.value, '$.derivation_groups') IS NOT NULL
)`

const groupedAssertionWithdrawalOrdinals = `(
  SELECT json_group_array(src.key) FROM json_each(f.record_json, '$.source_refs') src
  WHERE EXISTS (
    SELECT 1 FROM tombstones t WHERE t.tenant_id = f.tenant_id AND t.namespace = f.namespace AND t.target_id IN (
      src.value->>'observation_id', src.value->>'original_source_id', src.value->>'passage_id'
    )
  ) OR NOT EXISTS (
    SELECT 1 FROM observations o WHERE o.tenant_id = f.tenant_id AND o.namespace = f.namespace
      AND o.observation_id = src.value->>'observation_id' AND o.retention_status IN ('active', 'archived')
      AND o.content_sha256 = src.value->>'source_content_hash'
      AND (json_type(src.value, '$.derivation_groups') IS NULL OR (
        o.content IS NOT NULL
        AND json_type(src.value, '$.start') IN ('integer', 'real')
        AND json_type(src.value, '$.end') IN ('integer', 'real')
        AND (src.value->>'start') = CAST(src.value->>'start' AS INTEGER)
        AND (src.value->>'end') = CAST(src.value->>'end' AS INTEGER)
        AND (src.value->>'start') >= 0 AND (src.value->>'start') < (src.value->>'end')
        AND (src.value->>'end') <= length(o.content)
        AND ((src.value->>'source_coordinate_space') IS NULL OR (src.value->>'source_coordinate_space') =
          CASE WHEN o.canonical_content_sha256 IS NULL THEN 'canonical_v1' ELSE 'literal_v2' END)
      ))
      AND unixepoch(o.received_at, 'subsec') <= unixepoch(f.recorded_from, 'subsec')
      AND ((src.value->>'original_source_id') IS NULL OR o.original_source_id = src.value->>'original_source_id')
      AND EXISTS (
        WITH RECURSIVE lineage(observation_id, parent_id) AS (
          SELECT o.observation_id, o.parent_observation_id WHERE NOT EXISTS (
            SELECT 1 FROM tombstones t WHERE t.tenant_id = o.tenant_id AND t.namespace = o.namespace AND t.target_id = o.original_source_id
          )
          UNION
          SELECT a.observation_id, a.parent_observation_id
          FROM lineage l CROSS JOIN observations a
          WHERE a.tenant_id = o.tenant_id AND a.namespace = o.namespace AND a.observation_id = l.parent_id
            AND a.retention_status IN ('active', 'archived')
            AND unixepoch(a.received_at, 'subsec') <= unixepoch(f.recorded_from, 'subsec')
            AND NOT EXISTS (
              SELECT 1 FROM tombstones t WHERE t.tenant_id = a.tenant_id AND t.namespace = a.namespace
                AND t.target_id IN (a.observation_id, a.original_source_id)
            )
        )
        SELECT 1 FROM lineage WHERE parent_id IS NULL
      )
  ) OR ((src.value->>'passage_id') IS NOT NULL AND (
    NOT EXISTS (
      SELECT 1 FROM raw_passages p WHERE p.tenant_id = f.tenant_id AND p.namespace = f.namespace
        AND p.passage_id = src.value->>'passage_id' AND p.observation_id = src.value->>'observation_id'
        AND p.retention_status = 'active' AND p.start_code_point <= src.value->>'start'
        AND p.end_code_point >= src.value->>'end'
        AND unixepoch(p.recorded_at, 'subsec') <= unixepoch(f.recorded_from, 'subsec')
    ) OR EXISTS (
      SELECT 1 FROM layer0_tombstones t WHERE t.tenant_id = f.tenant_id AND t.namespace = f.namespace
        AND t.target_type = 'passage' AND t.target_id = src.value->>'passage_id'
    )
  ))
)`

const factClosureWitnessesVisible = `NOT EXISTS (
    SELECT 1 FROM fact_closure_witnesses w INDEXED BY fact_closure_witnesses_revision_idx
    WHERE w.tenant_id = f.tenant_id AND w.namespace = f.namespace AND w.fact_id = f.fact_id AND w.revision = f.revision
      AND ((w.source_type = 'observation' AND EXISTS (
        SELECT 1 FROM tombstones t WHERE t.tenant_id = w.tenant_id AND t.namespace = w.namespace AND t.target_id = w.source_id
      )) OR (w.source_type = 'passage' AND EXISTS (
        SELECT 1 FROM layer0_tombstones t
        WHERE t.tenant_id = w.tenant_id AND t.namespace = w.namespace AND t.target_type = 'passage' AND t.target_id = w.source_id
      )))
  )`

const groupedAssertionEligibleClause = `AND CASE WHEN ${groupedAssertionPredicate}
  THEN orsus_assertion_support_v1(f.record_json, ${groupedAssertionWithdrawalOrdinals})
    AND ${factClosureWitnessesVisible}
  ELSE 1 END`

const factReadWithdrawalClause = `
  AND NOT EXISTS (
    SELECT 1 FROM tombstones t
    WHERE t.tenant_id = f.tenant_id AND t.target_id IN (f.fact_id, f.namespace)
  )
  AND CASE WHEN ${groupedAssertionPredicate}
    THEN orsus_assertion_support_v1(f.record_json, ${groupedAssertionWithdrawalOrdinals})
    ELSE (NOT EXISTS (
    SELECT 1 FROM json_each(f.record_json, '$.source_refs') src
    CROSS JOIN tombstones t WHERE t.tenant_id = f.tenant_id
      AND t.target_id IN (json_extract(src.value, '$.observation_id'), json_extract(src.value, '$.original_source_id'))
  )
  AND NOT EXISTS (
    SELECT 1 FROM json_each(f.record_json, '$.source_refs') src
    CROSS JOIN layer0_tombstones t WHERE t.tenant_id = f.tenant_id AND t.target_type = 'passage'
      AND t.target_id = json_extract(src.value, '$.passage_id')
  ))
  END
  AND ${factClosureWitnessesVisible}`

/** Scopes that were deleted as a whole; the comparison evaluates this list once per statement. */
const DELETED_SCOPES = "SELECT tenant_id, namespace FROM tombstones WHERE target_type = 'scope'"

const searchIndexes = [
  'memory_fts', 'passages_fts', 'trajectories_fts', 'memcells_fts', 'mental_models_fts',
  'v9_episodes_fts', 'v9_syntheses_fts',
] as const

/** `jobs.last_error` of a dead job row that records an interval whose derivation was given up. */
const REJECTED_PIECE_ERROR = 'MODEL_OUTPUT_REJECTED'

/** Live observations of one tenant whose Retain job is still open, after the checkpoint of their Session. */
const PENDING_RETAIN_SOURCES = `FROM observations o
       JOIN jobs j ON j.tenant_id = o.tenant_id AND j.namespace = o.namespace
         AND j.job_type = 'segment' AND j.idempotency_key = 'retain:' || o.observation_id
         AND j.status IN ('pending', 'running', 'retry')
       LEFT JOIN retain_checkpoints c ON c.tenant_id = o.tenant_id AND c.namespace = o.namespace AND c.session_id = o.session_id
       WHERE o.tenant_id = ?
         AND o.retention_status = 'active'
         AND o.sequence >= CASE WHEN c.completed_memcell_ids_json IS NULL THEN COALESCE(c.seq_start, 1) ELSE c.seq_end + 1 END
         AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.tenant_id = o.tenant_id
           AND t.target_id = o.observation_id)`

/**
 * Production embedded SQLite storage engine backed by Node's built-in `node:sqlite` (`DatabaseSync`),
 * requiring zero Docker containers, zero native addons, and zero external runtime services.
 * Structurally implements the complete Orsus `MemoryStoragePort` and `Layer0AndTrajectoryStoragePort`.
 */
export class EmbeddedMemoryStorage {
  /** Fact and episode rows can be read at explicit valid and recorded times. */
  readonly supportsFactReadSnapshots: true = true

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
    this.#db.function('orsus_graph_lower_v1', { deterministic: true }, value => colString(value).toLowerCase())
    this.#db.function('orsus_assertion_support_v1', { deterministic: true }, (record, ordinals) => {
      const fact = parseJsonGuarded(record, 'fact_versions.record_json', isFactVersionRecord)
      const revokedOrdinals = new Set(parseJsonNumberArray(ordinals, 'withdrawn assertion source ordinals'))
      const revokedRefs = new Set(fact.source_refs.filter((_ref, index) => revokedOrdinals.has(index)))
      return Number(selectSufficientAssertionRefs(fact.source_refs, ref => revokedRefs.has(ref)).sourceRefs.length > 0)
    })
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
    job: EnqueueMemoryJobInput,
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
    const availableAt = job.available_at ?? nowIso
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
        availableAt,
        this.#spec.runtimePolicy.defaultMaxJobAttempts,
        job.last_error ?? null,
        nowIso,
        nowIso,
      )
    return {
      ...job,
      available_at: availableAt,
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
      schema_version: row['canonical_content_sha256'] == null ? 'observation.v1' : 'observation.v2',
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
   * Page through active original source spans and their existing encodings in one embedding space.
   * @param input - Tenant, namespace, optional observation and cursor, embedding space, and page limit.
   * @returns Source spans in cursor order with their current encoder fingerprints, if present.
   */
  async getSourceEmbeddingPage(input: SourceEmbeddingPageInput): Promise<readonly SourceEmbeddingPageRow[]> {
    this.#assertOpen()
    return readSourceEmbeddingPage(this.#db, input)
  }

  /**
   * Attach or update dense embeddings on active, non-tombstoned Layer 0 passages
   * bound strictly to `(embedding_space_id, model_fingerprint)`.
   * @param input - Passage embedding batch.
   * @returns Count of active passages updated.
   */
  async upsertPassageEmbeddings(input: UpsertPassageEmbeddingsInput): Promise<number> {
    this.#assertOpen()
    return this.runInTransaction((db) => {
      if (input.expected_scope_epoch !== undefined || input.expected_acl_version !== undefined) {
        const scope = this.#ensureScopeInTx(input.tenant_id, input.namespace, new Date().toISOString())
        if (input.expected_acl_version !== undefined && scope.acl_version !== input.expected_acl_version) {
          throw new EmbeddedMemoryError('FORBIDDEN', 'Source projection authorization changed')
        }
        if (input.expected_scope_epoch !== undefined && scope.deletion_epoch !== input.expected_scope_epoch
          || this.#isTombstonedInTx(input.tenant_id, input.namespace)) {
          throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Source scope changed before dense indexing')
        }
      }
      return upsertPassageEmbeddingsInTx(db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input)
    })
  }

  /**
   * Run synchronous SQLite FTS5 BM25 lexical search over active, non-tombstoned Layer 0 passages.
   * @param input - Passage BM25 search parameters.
   * @returns Ranked Layer 0 passage hits (`memory_version_id: 'L0:<passage_id>:v1'`).
   */
  async searchPassagesBm25(input: PassageBm25SearchInput): Promise<readonly PassageSearchHit[]> {
    this.#assertOpen()
    return searchPassagesBm25InTx(this.#db, this.#spec, input)
  }

  /**
   * Rank bounded, space-isolated dense candidates from active, non-tombstoned Layer 0 passages.
   * @param input - Passage dense search parameters.
   * @returns Ranked Layer 0 passage hits strictly within `input.embedding_space_id`.
   */
  async searchPassagesDense(input: PassageDenseSearchInput): Promise<readonly PassageSearchHit[]> {
    this.#assertOpen()
    return searchPassagesDenseInTx(this.#db, this.#spec, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  /**
   * Seek canonical atoms by scoped observation and Unicode coordinates.
   * @param input - Authorized locators and recorded or event cutoff.
   * @returns Unique live source atoms in locator order.
   */
  async getSourcePassages(input: SourcePassageLookupInput): Promise<readonly RawPassageRecord[]> {
    this.#assertOpen()
    return getSourcePassagesInTx(this.#db, input)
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
    return fetchPassageNeighborWindowInTx(this.#db, input)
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
   * Read the last retained or pending source interval for one session.
   * @param tenantId - owning tenant.
   * @param namespace - target namespace.
   * @param sessionId - target session.
   * @returns durable checkpoint, when an interval has been reserved.
   */
  async getRetainCheckpoint(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<RetainCheckpoint | null> {
    this.#assertOpen()
    return this.#readRetainCheckpoint(tenantId, namespace, sessionId)
  }

  #readRetainCheckpoint(tenantId: string, namespace: QualifiedNamespace, sessionId: string): RetainCheckpoint | null {
    const row = queryOneRow(this.#db,
      `SELECT c.*, r.receipt_json AS source_receipt_json,
              CASE WHEN c.source_summary_epoch = s.deletion_epoch THEN c.source_summary_json END AS visible_source_summary
       FROM retain_checkpoints c
       JOIN scope_state s ON s.tenant_id = c.tenant_id AND s.namespace = c.namespace
       LEFT JOIN retain_window_source_receipts r
         ON c.completed_memcell_ids_json IS NOT NULL AND r.tenant_id = c.tenant_id
         AND r.namespace = c.namespace AND r.session_id = c.session_id AND r.scope_epoch = s.deletion_epoch
         AND r.seq_start = c.seq_start AND r.seq_end = c.seq_end
       WHERE c.tenant_id = ? AND c.namespace = ? AND c.session_id = ?`,
      tenantId, namespace, sessionId)
    if (row === undefined) return null
    const completion = colNullableString(row['completed_memcell_ids_json'])
    const plan = colNullableString(row['prepared_plan'])
    const planEpoch = row['prepared_scope_epoch']
    const reservationOwner = colNullableString(row['reservation_owner'])
    const reservationExpiresAt = colNullableString(row['reservation_expires_at'])
    const sourceReceipt = colNullableString(row['source_receipt_json'])
    const summary = colNullableString(row['visible_source_summary'])
    return {
      tenant_id: tenantId,
      namespace,
      session_id: sessionId,
      seq_start: colNumber(row['seq_start']),
      seq_end: colNumber(row['seq_end']),
      passage_target_tokens: colNumber(row['passage_target_tokens']),
      passage_max_tokens: colNumber(row['passage_max_tokens']),
      ...(plan === null || typeof planEpoch !== 'number' ? {} : { prepared_plan: plan, prepared_scope_epoch: planEpoch }),
      ...(reservationOwner === null ? {} : { reservation_owner: reservationOwner }),
      ...(reservationExpiresAt === null ? {} : { reservation_expires_at: reservationExpiresAt }),
      ...(typeof row['unresolved_transition_count'] !== 'number' ? {}
        : { unresolved_transition_count: row['unresolved_transition_count'] }),
      ...(typeof row['window_unresolved_transition_count'] !== 'number' ? {}
        : { window_unresolved_transition_count: row['window_unresolved_transition_count'] }),
      ...(sourceReceipt === null ? {} : { completed_source_receipt: copyRetainWindowSourceReceipt(
        parseJsonGuarded(sourceReceipt, 'retain_window_source_receipts.receipt_json', isRetainWindowSourceReceipt),
      ) }),
      ...(summary === null ? {} : { completed_source_summary: parseJsonGuarded(
        summary, 'retain_checkpoints.source_summary_json', isRetainSessionSourceSummary,
      ) }),
      completed_memcell_ids: completion === null ? null : parseJsonGuarded(
        completion,
        'retain_checkpoints.completed_memcell_ids_json',
        (value): value is readonly string[] => Array.isArray(value) && value.every((id: unknown) => typeof id === 'string'),
      ),
    }
  }

  /**
   * Read authored outcomes for a completed window in the active scope epoch.
   * @param tenantId - owning tenant.
   * @param namespace - target namespace.
   * @param sessionId - target session.
   * @param sequenceOrStart - a source sequence, or the start of an exact window.
   * @param seqEnd - inclusive exact interval end, when supplied.
   * @returns Stored receipt or null.
   */
  async getRetainWindowSourceReceipt(
    tenantId: string, namespace: QualifiedNamespace, sessionId: string, sequenceOrStart: number, seqEnd?: number,
  ): Promise<RetainWindowSourceReceipt | null> {
    this.#assertOpen()
    const row = queryOneRow(this.#db, `SELECT r.receipt_json FROM retain_window_source_receipts r
      JOIN scope_state s ON s.tenant_id = r.tenant_id AND s.namespace = r.namespace AND s.deletion_epoch = r.scope_epoch
      WHERE r.tenant_id = ? AND r.namespace = ? AND r.session_id = ?
        AND r.seq_start <= ? AND r.seq_end >= ? AND (? IS NULL OR (r.seq_start = ? AND r.seq_end = ?))
      ORDER BY r.seq_start DESC LIMIT 1`,
    tenantId, namespace, sessionId, sequenceOrStart, sequenceOrStart, seqEnd ?? null, sequenceOrStart, seqEnd ?? null)
    if (row === undefined) return null
    const receipt = parseJsonGuarded(row['receipt_json'], 'retain_window_source_receipts.receipt_json', isRetainWindowSourceReceipt)
    return seqEnd !== undefined || receipt.source_dispositions.some(entry => entry.sequence === sequenceOrStart)
      ? copyRetainWindowSourceReceipt(receipt) : null
  }

  /**
   * Find active MemCells that cover a source sequence within the reserved Retain window.
   * @param tenantId - Source tenant.
   * @param namespace - Source namespace.
   * @param sessionId - Source session.
   * @param windowStart - Earliest eligible MemCell start sequence.
   * @param sequence - Source sequence the MemCell must cover.
   * @param limit - Maximum number of IDs.
   * @returns Matching IDs ordered by descending start and end sequences, then ascending ID.
   */
  async getRetainSourceMemCellIds(
    tenantId: string, namespace: QualifiedNamespace, sessionId: string, windowStart: number, sequence: number, limit: number,
  ): Promise<readonly string[]> {
    this.#assertOpen()
    return queryAllRows(this.#db, `SELECT memcell_id FROM memcells
      WHERE tenant_id = ? AND namespace = ? AND session_id = ? AND retention_status = 'active'
        AND seq_start >= ? AND seq_start <= ? AND seq_end >= ?
      ORDER BY seq_start DESC, seq_end DESC, memcell_id ASC LIMIT ?`,
    tenantId, namespace, sessionId, windowStart, sequence, sequence, limit)
      .map(row => colString(row['memcell_id']))
  }

  /**
   * Reserve or finish a source interval under the same write transaction as its deletion fence.
   * @param checkpoint - source interval and optional completion IDs.
   * @param fence - scope epoch and participating source observation IDs.
   * @returns authoritative checkpoint.
   */
  async saveRetainCheckpoint(
    checkpoint: RetainCheckpoint,
    fence: RetainMemCellFence,
  ): Promise<RetainCheckpoint> {
    this.#assertOpen()
    return this.runInTransaction(() => this.#saveRetainCheckpointInTx(checkpoint, fence))
  }

  #saveRetainCheckpointInTx(
    checkpoint: RetainCheckpoint,
    fence: RetainMemCellFence,
  ): RetainCheckpoint {
    const { tenant_id: tenantId, namespace, session_id: sessionId } = checkpoint
    const nowIso = new Date().toISOString()
    const scope = this.#ensureScopeInTx(tenantId, namespace, nowIso)
    const scopeTombstone = queryOneRow(
      this.#db,
      `SELECT 1 AS found FROM tombstones
       WHERE tenant_id = ? AND target_type = 'scope' AND target_id = ?
       LIMIT 1`,
      tenantId,
      namespace,
    )
    if (scope.deletion_epoch !== fence.expected_scope_epoch
      || (fence.expected_acl_version !== undefined && scope.acl_version !== fence.expected_acl_version)
      || scopeTombstone !== undefined
      || fence.observation_ids.some(id => this.#isTombstonedInTx(tenantId, id))) {
      throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Retain checkpoint sources changed')
    }
    const previous = this.#readRetainCheckpoint(tenantId, namespace, sessionId)
    const isInitialPlan = previous === null && checkpoint.completed_memcell_ids === null && checkpoint.prepared_plan !== undefined
    const updating = !isInitialPlan && (checkpoint.completed_memcell_ids !== null || checkpoint.prepared_plan !== undefined)
    const reservationExpired = (cp: RetainCheckpoint): boolean =>
      cp.reservation_expires_at !== undefined && Date.parse(cp.reservation_expires_at) <= Date.parse(nowIso)
    const hasUncancelledInRange = (rangeStart: number, rangeEnd: number, excludeStart?: number, excludeEnd?: number): boolean => {
      if (rangeStart > rangeEnd) return false
      return queryOneRow(
        this.#db,
        `SELECT 1 FROM observations o
         WHERE o.tenant_id = ? AND o.namespace = ? AND o.session_id = ?
           AND o.sequence BETWEEN ? AND ?
           AND (? IS NULL OR o.sequence < ? OR o.sequence > ?)
           AND o.retention_status IN ('active', 'archived')
           AND NOT EXISTS (
             SELECT 1 FROM jobs j
             WHERE j.tenant_id = o.tenant_id AND j.namespace = o.namespace
               AND j.job_type = 'segment' AND j.status = 'cancelled'
               AND j.idempotency_key = 'retain:' || o.observation_id
           )
         LIMIT 1`,
        tenantId,
        namespace,
        sessionId,
        rangeStart,
        rangeEnd,
        excludeStart ?? null,
        excludeStart ?? null,
        excludeEnd ?? null,
      ) !== undefined
    }
    const previousIntervalCancelled = previous !== null
      && previous.completed_memcell_ids === null
      && (previous.seq_start !== checkpoint.seq_start || previous.seq_end !== checkpoint.seq_end)
      && queryOneRow(
        this.#db,
        `SELECT 1 FROM observations o
         WHERE o.tenant_id = ? AND o.namespace = ? AND o.session_id = ?
           AND o.sequence BETWEEN ? AND ?
           AND (
             o.retention_status NOT IN ('active', 'archived')
             OR EXISTS (
               SELECT 1 FROM jobs j
               WHERE j.tenant_id = o.tenant_id AND j.namespace = o.namespace
                 AND j.job_type = 'segment' AND j.status = 'cancelled'
                 AND j.idempotency_key = 'retain:' || o.observation_id
             )
           )
         LIMIT 1`,
        tenantId,
        namespace,
        sessionId,
        previous.seq_start,
        previous.seq_end,
      ) !== undefined
    const validCancelledTransition = previous !== null && previousIntervalCancelled && (
      checkpoint.completed_memcell_ids !== null
        ? checkpoint.seq_start >= previous.seq_start
          && checkpoint.seq_end <= previous.seq_end
          && !hasUncancelledInRange(previous.seq_start, previous.seq_end, checkpoint.seq_start, checkpoint.seq_end)
        : checkpoint.seq_start >= previous.seq_start
          && !hasUncancelledInRange(previous.seq_start, checkpoint.seq_start - 1)
    )
    if (updating) {
      if ((previous?.seq_start !== checkpoint.seq_start || previous.seq_end !== checkpoint.seq_end)
        && !validCancelledTransition) {
        throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Retain checkpoint has advanced')
      }
      if (!validCancelledTransition
        && (previous.completed_memcell_ids !== null
          || (checkpoint.completed_memcell_ids === null && previous.prepared_scope_epoch === scope.deletion_epoch))) {
        if (checkpoint.completed_memcell_ids !== null && previous.completed_memcell_ids !== null) {
          const sameMemcells = checkpoint.completed_memcell_ids.length === previous.completed_memcell_ids.length
            && checkpoint.completed_memcell_ids.every((id, index) => id === previous.completed_memcell_ids?.[index])
          if (checkpoint.reservation_owner !== undefined || !sameMemcells) {
            throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Retain window was already completed by another writer')
          }
        }
        return previous
      }
      if (checkpoint.completed_memcell_ids !== null
        && previous.reservation_owner !== undefined
        && previous.reservation_owner !== checkpoint.reservation_owner) {
        throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Another writer owns this Retain window reservation')
      }
    } else if (previous !== null && !validCancelledTransition
      && (previous.completed_memcell_ids === null || checkpoint.seq_start <= previous.seq_end)) {
      if (previous.completed_memcell_ids === null && checkpoint.reservation_owner !== undefined) {
        const sameBounds = previous.seq_start === checkpoint.seq_start && previous.seq_end === checkpoint.seq_end
        if (sameBounds && previous.reservation_owner === checkpoint.reservation_owner) {
          if (!reservationExpired(checkpoint)) return previous
        } else if (!sameBounds || (previous.reservation_owner !== undefined && !reservationExpired(previous))) {
          throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Another writer holds this Retain window reservation')
        }
      } else {
        return previous
      }
    } else if (previous === null && checkpoint.seq_start > 1
      && hasUncancelledInRange(1, checkpoint.seq_start - 1)) {
      throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Retain checkpoint cannot skip live earlier observations')
    } else if (previous !== null && previous.completed_memcell_ids !== null
      && checkpoint.seq_start > previous.seq_end + 1
      && hasUncancelledInRange(previous.seq_end + 1, checkpoint.seq_start - 1)) {
      throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Retain checkpoint cannot skip live observations after the prior completed window')
    }
    const receipt = checkpoint.completed_memcell_ids === null ? undefined : checkpoint.completed_source_receipt
    if (receipt !== undefined) {
      if (!isRetainWindowSourceReceipt(receipt) || receipt.seq_start !== checkpoint.seq_start || receipt.seq_end !== checkpoint.seq_end) {
        throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Retain source receipt does not match the completed interval')
      }
      const rows = queryAllRows(this.#db, `SELECT o.observation_id, o.sequence FROM observations o
        WHERE o.tenant_id = ? AND o.namespace = ? AND o.session_id = ?
          AND o.sequence BETWEEN ? AND ? AND o.retention_status IN ('active', 'archived')
          AND NOT EXISTS (
            SELECT 1 FROM jobs j
            WHERE j.tenant_id = o.tenant_id AND j.namespace = o.namespace
              AND j.job_type = 'segment' AND j.status = 'cancelled'
              AND j.idempotency_key = 'retain:' || o.observation_id
          )
        ORDER BY o.sequence`,
      tenantId, namespace, sessionId, checkpoint.seq_start, checkpoint.seq_end)
      const fenced = new Set(fence.observation_ids)
      if (fenced.size !== fence.observation_ids.length || rows.length !== fenced.size
        || rows.length !== receipt.source_dispositions.length
        || rows.some((row, index) => !fenced.has(colString(row['observation_id']))
          || colNumber(row['sequence']) !== receipt.source_dispositions[index]?.sequence)) {
        throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Retain source receipt must cover exactly the fenced observations in the completed interval')
      }
      this.#db.prepare(`INSERT INTO retain_window_source_receipts
        (tenant_id, namespace, session_id, scope_epoch, seq_start, seq_end, receipt_json) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(tenantId, namespace, sessionId, scope.deletion_epoch, receipt.seq_start, receipt.seq_end,
          JSON.stringify(copyRetainWindowSourceReceipt(receipt)))
    }
    const summary = checkpoint.completed_memcell_ids === null ? previous?.completed_source_summary : summarizeRetainSources(
      previous?.completed_source_summary, receipt, checkpoint.seq_start, checkpoint.seq_end,
    )
    const plan = checkpoint.completed_memcell_ids === null ? checkpoint.prepared_plan : undefined
    const owner = checkpoint.completed_memcell_ids === null ? (checkpoint.reservation_owner ?? null) : null
    const ownerExpires = checkpoint.completed_memcell_ids === null ? (checkpoint.reservation_expires_at ?? null) : null
    const priorCount = previous?.unresolved_transition_count
    const completedCount = checkpoint.completed_memcell_ids === null ? undefined : checkpoint.unresolved_transition_count
    const count = completedCount === undefined ? priorCount : Math.max(priorCount ?? 0, completedCount)
    const windowCount = checkpoint.completed_memcell_ids === null ? undefined : checkpoint.window_unresolved_transition_count
    this.#db.prepare(
      `INSERT INTO retain_checkpoints (
         tenant_id, namespace, session_id, seq_start, seq_end, passage_target_tokens, passage_max_tokens, completed_memcell_ids_json, prepared_plan, prepared_scope_epoch, reservation_owner, reservation_expires_at, unresolved_transition_count,
         window_unresolved_transition_count, source_summary_json, source_summary_epoch
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, namespace, session_id) DO UPDATE SET
         seq_start = excluded.seq_start, seq_end = excluded.seq_end,
         passage_target_tokens = excluded.passage_target_tokens, passage_max_tokens = excluded.passage_max_tokens,
         completed_memcell_ids_json = excluded.completed_memcell_ids_json, prepared_plan = excluded.prepared_plan,
         prepared_scope_epoch = excluded.prepared_scope_epoch,
         reservation_owner = excluded.reservation_owner,
         reservation_expires_at = excluded.reservation_expires_at,
         unresolved_transition_count = excluded.unresolved_transition_count,
         window_unresolved_transition_count = excluded.window_unresolved_transition_count,
         source_summary_json = excluded.source_summary_json, source_summary_epoch = excluded.source_summary_epoch`,
    ).run(
      tenantId, namespace, sessionId, checkpoint.seq_start, checkpoint.seq_end,
      checkpoint.passage_target_tokens, checkpoint.passage_max_tokens,
      checkpoint.completed_memcell_ids === null ? null : JSON.stringify(checkpoint.completed_memcell_ids),
      plan ?? null, plan === undefined ? null : scope.deletion_epoch, owner, ownerExpires, count ?? null, windowCount ?? null,
      summary === undefined ? null : JSON.stringify(summary), summary === undefined ? null : scope.deletion_epoch,
    )
    return {
      ...checkpoint, prepared_plan: plan, prepared_scope_epoch: plan === undefined ? undefined : scope.deletion_epoch,
      reservation_owner: owner ?? undefined, reservation_expires_at: ownerExpires ?? undefined,
      unresolved_transition_count: count, window_unresolved_transition_count: windowCount,
      completed_source_summary: summary,
      completed_source_receipt: receipt === undefined ? undefined : copyRetainWindowSourceReceipt(receipt),
    }
  }

  /**
   * Commit one passage and its Retain completion metadata under the source deletion fence.
   * @param record - passage payload.
   * @param fence - optional expected scope epoch and batch sources.
   * @returns Committed MemCell and deduplication status.
   */
  async commitMemCell(
    record: MemCellRecord,
    fence?: RetainMemCellFence,
  ): Promise<CommitMemCellResult> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const scope = this.#ensureScopeInTx(record.tenant_id, record.namespace, record.created_at)
      if (
        (fence !== undefined && (scope.deletion_epoch !== fence.expected_scope_epoch
          || (fence.expected_acl_version !== undefined && scope.acl_version !== fence.expected_acl_version)))
        || [...record.observation_ids, ...(fence?.observation_ids ?? [])].some(
          id => this.#isTombstonedInTx(record.tenant_id, id),
        )
      ) {
        throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Passage sources changed during Retain')
      }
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
    return searchMemCellsBm25InTx(this.#db, this.#spec, input)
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
   * List live passages by newest recorded arrival within authorized scopes.
   * @param tenantId - owning tenant.
   * @param namespaces - authorized scopes.
   * @param limit - maximum matching passages.
   * @param recordedTimeCutoff - include passages recorded through this instant.
   * @param offset - number of live ordered matches to skip.
   * @returns live matching MemCells without hydrated embeddings.
   */
  async listRecentMemCells(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    limit: number,
    recordedTimeCutoff: string,
    offset = 0,
  ): Promise<readonly MemCellRecord[]> {
    this.#assertOpen()
    return listRecentMemCellsInTx(
      this.#db, (tid, id) => this.#isTombstonedInTx(tid, id), tenantId, namespaces, limit, recordedTimeCutoff, offset,
    )
  }

  /**
   * Upsert one evolving Mental Model keyed by `(tenant_id, namespace, model_key)`, monotonically
   * incrementing `version` on update.
   * @param record - Mental Model payload.
   * @param expectedScopeEpoch - when supplied, reject a changed epoch or tombstoned dependencies.
   * @param expectedAclVersion - when supplied, reject changed scope authorization.
   * @returns Persisted Mental Model.
   */
  async upsertMentalModel(record: MentalModelRecord, expectedScopeEpoch?: number, expectedAclVersion?: number): Promise<MentalModelRecord> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      this.#assertMentalModelSourcesLiveInTx(record, expectedScopeEpoch, expectedAclVersion)
      return upsertMentalModelInTx(this.#db, this.#spec, record)
    })
  }

  #assertMentalModelSourcesLiveInTx(record: MentalModelRecord, expectedScopeEpoch: number | undefined, expectedAclVersion?: number): void {
    const scope = this.#ensureScopeInTx(record.tenant_id, record.namespace, record.updated_at)
    if (expectedAclVersion !== undefined && scope.acl_version !== expectedAclVersion) {
      throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Mental model scope authorization changed before commit')
    }
    if (expectedScopeEpoch !== undefined && (
      scope.deletion_epoch !== expectedScopeEpoch
      || [
        record.model_id, ...record.source_observation_ids, ...record.source_memcell_ids, ...record.source_fact_ids,
      ].some(id => this.#isTombstonedInTx(record.tenant_id, id))
    )) {
      throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Mental model sources were revoked before commit')
    }
  }

  /**
   * Commit Reflect output while the target and source revisions still match.
   * @param record - derived model.
   * @param fence - expected scope epoch, target and evidence revisions.
   * @returns persisted model, or null if a same-epoch revision changed.
   */
  async upsertMentalModelIfCurrent(record: MentalModelRecord, fence: MentalModelWriteFence): Promise<MentalModelRecord | null> {
    this.#assertOpen()
    return this.runInTransaction(() => this.#writeReflectionInTx(record, fence))
  }

  /**
   * Commit all Scene Model changes in a single tenant and namespace transaction.
   * @param changes - Model payloads with their previous-state, dependency, and scope fences.
   * @returns Saved models in input order, or null if a model or its dependencies changed before commit.
   */
  async commitSceneModels(changes: readonly {
    readonly record: MentalModelRecord
    readonly fence: MentalModelWriteFence
  }[]): Promise<readonly MentalModelRecord[] | null> {
    this.#assertOpen()
    const first = changes[0]?.record
    if (first === undefined) return []
    if (changes.some(({ record }) => record.tenant_id !== first.tenant_id || record.namespace !== first.namespace)) {
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Scene changes require one tenant and namespace')
    }
    try {
      return this.runInTransaction(() => changes.map(({ record, fence }) => {
        const saved = this.#writeReflectionInTx(record, fence)
        if (saved === null) throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Scene models changed during reflection')
        return saved
      }))
    } catch (error: unknown) {
      if (error instanceof EmbeddedMemoryError && error.code === 'VERSION_CONFLICT') return null
      throw error
    }
  }

  #writeReflectionInTx(record: MentalModelRecord, fence: MentalModelWriteFence): MentalModelRecord | null {
    this.#assertMentalModelSourcesLiveInTx(record, fence.scope_epoch, fence.scope_acl_version)
    const current = queryOneRow(
      this.#db,
      `SELECT model_id, version, dirty FROM mental_models
       WHERE tenant_id = ? AND namespace = ? AND model_key = ? AND retention_status = 'active'`,
      record.tenant_id, record.namespace, record.model_key,
    )
    const expected = fence.previous_model
    if (expected === null && record.model_key.startsWith('topic:scene:') && queryOneRow(
      this.#db,
      'SELECT 1 FROM mental_models WHERE tenant_id = ? AND model_id = ?',
      record.tenant_id, record.model_id,
    ) !== undefined) return null
    if (expected === null ? current !== undefined : (
      current?.['model_id'] !== expected.model_id
      || current['version'] !== expected.version || current['dirty'] !== Number(expected.dirty)
    )) return null
    if (fence.source_models.length > 0 && queryOneRow(
      this.#db,
      `SELECT 1 FROM json_each(?) AS expected
       WHERE NOT EXISTS (
         SELECT 1 FROM mental_models mm
         WHERE mm.tenant_id = ? AND mm.namespace = ? AND mm.retention_status = 'active'
           AND mm.model_id = json_extract(expected.value, '$.model_id')
           AND mm.version = json_extract(expected.value, '$.version')
           AND mm.dirty = json_extract(expected.value, '$.dirty')
       ) LIMIT 1`,
      JSON.stringify(fence.source_models), record.tenant_id, record.namespace,
    ) !== undefined) return null
    if (fence.source_facts.length > 0 && queryOneRow(
      this.#db,
      `SELECT 1 FROM json_each(?) AS expected
       WHERE NOT EXISTS (
         SELECT 1 FROM fact_versions fv
         WHERE fv.tenant_id = ? AND fv.namespace = ? AND fv.retention_status = 'active'
           AND fv.fact_id = json_extract(expected.value, '$.fact_id')
           AND fv.revision = json_extract(expected.value, '$.revision')
           AND fv.recorded_to IS NULL AND fv.valid_to IS NULL AND fv.is_latest = 1
           AND fv.epistemic_status NOT IN ('superseded', 'invalidated')
       ) LIMIT 1`,
      JSON.stringify(fence.source_facts), record.tenant_id, record.namespace,
    ) !== undefined) return null
    return upsertMentalModelInTx(this.#db, this.#spec, record)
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
   * @param fence - Optional expected scope epoch and ACL version, checked before the update.
   * @returns Count of Mental Models marked dirty.
   */
  async markMentalModelsDirtyForSources(input: MarkMentalModelsDirtyInput, fence?: RetainScopeFence): Promise<number> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      this.#assertRetainScopeInTx(input.tenant_id, input.namespace, fence)
      return markMentalModelsDirtyForSourcesInTx(this.#db, input)
    })
  }

  /**
   * Read names or atomically retarget the edited aliases in one live namespace.
   * @param tenantId - owning tenant.
   * @param namespace - authorized namespace.
   * @param edit - optional synchronous mapping from current to changed aliases.
   * @returns the current directory on read, or edited aliases and their affected reference count.
   */
  async transactEntityAliases(
    tenantId: string,
    namespace: QualifiedNamespace,
    edit?: (rows: readonly EntityAliasRow[]) => readonly EntityAliasRow[],
  ): Promise<EntityAliasResult> {
    this.#assertOpen()
    const read = () => queryAllRows(this.#db,
      `SELECT normalized_alias, raw_alias, entity_id, created_at FROM entity_aliases a
       WHERE tenant_id = ? AND namespace = ? AND entity_type IN ('studio_entity', 'legacy_entity')
         AND (a.tenant_id, a.namespace) NOT IN (${DELETED_SCOPES})
       ORDER BY created_at DESC, entity_id`, tenantId, namespace,
    ).map(row => ({
      normalized_alias: colString(row['normalized_alias']), raw_alias: colString(row['raw_alias']),
      entity_id: colString(row['entity_id']), created_at: colString(row['created_at']),
    }))
    if (edit === undefined) return { rows: read(), affected: 0 }
    return this.runInTransaction((db) => {
      this.#ensureScopeInTx(tenantId, namespace, new Date().toISOString())
      if (this.#isTombstonedInTx(tenantId, namespace)) {
        throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Cannot merge entities in a deleted scope.')
      }
      const changes = edit(read())
      if (changes.length === 0) return { rows: changes, affected: 0 }
      const count = queryOneRow(db, `WITH aliases(name) AS MATERIALIZED (SELECT value FROM json_each(?))
        SELECT (
          SELECT count(*) FROM fact_versions f
          WHERE f.tenant_id = ? AND f.namespace = ? AND f.retention_status = 'active'
            AND f.recorded_to IS NULL AND f.valid_to IS NULL AND f.is_latest = 1 AND f.needs_revalidation = 0
            AND f.epistemic_status NOT IN ('superseded', 'invalidated')
            AND (orsus_subject_key_v1(f.subject_id) IN aliases OR EXISTS (
              SELECT 1 FROM json_each(f.record_json, '$.qualifiers.entities')
              WHERE type = 'text' AND orsus_subject_key_v1(value) IN aliases))
        ) + (
          SELECT count(*) FROM relation_edges
          WHERE tenant_id = ? AND namespace = ? AND retention_status = 'active'
            AND valid_to IS NULL AND recorded_to IS NULL AND epistemic_status NOT IN ('superseded', 'invalidated')
            AND json_extract(edge_json, '$.invalidation_recorded_at') IS NULL
            AND (orsus_subject_key_v1(source_id) IN aliases OR orsus_subject_key_v1(target_id) IN aliases)
        ) AS affected`, JSON.stringify(changes.map(row => row.normalized_alias)), tenantId, namespace, tenantId, namespace)
      const remove = db.prepare(`DELETE FROM entity_aliases WHERE tenant_id = ? AND namespace = ? AND normalized_alias = ?
        AND entity_type IN ('studio_entity', 'legacy_entity')`)
      const insert = db.prepare(`INSERT INTO entity_aliases
        (tenant_id, namespace, normalized_alias, raw_alias, entity_id, created_at, entity_type) VALUES (?, ?, ?, ?, ?, ?, 'studio_entity')`)
      for (const row of changes) {
        remove.run(tenantId, namespace, row.normalized_alias)
        insert.run(tenantId, namespace, row.normalized_alias, row.raw_alias, row.entity_id, row.created_at)
      }
      return { rows: changes, affected: colNumber(count?.['affected'], 0) }
    })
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

  /**
   * Query active, non-tombstoned MemCells and facts whose temporal spans overlap `[start_utc, end_utc]`
   * within authorized namespaces. Open states continue until closed. Open occurrences use their start as a point.
   * @param input - Authorized tenant/namespaces, inclusive UTC bounds, optional `activeOnly` and `limit`.
   * @returns Matching live MemCells and facts sorted chronologically ascending.
   */
  async searchByTimeRange(input: TimeRangeSearchInput): Promise<TimeRangeSearchResult> {
    this.#assertOpen()
    if (input.namespaces.length === 0) return { memcells: [], facts: [] }
    const startMs = Date.parse(input.start_utc)
    const endMs = Date.parse(input.end_utc)
    const cutoffMs = input.recorded_time_cutoff === undefined ? null : Date.parse(input.recorded_time_cutoff)
    if (!(startMs <= endMs) || (cutoffMs !== null && !Number.isFinite(cutoffMs))) return { memcells: [], facts: [] }
    const cutoff = cutoffMs === null ? null : new Date(cutoffMs).toISOString()
    const limit = Math.max(1, Math.floor(input.limit ?? 50))

    const memcells = searchMemCellsByTimeRangeInTx(
      this.#db,
      {
        tenant_id: input.tenant_id,
        namespaces: input.namespaces,
        start_utc: input.start_utc,
        end_utc: input.end_utc,
        recorded_time_cutoff: input.recorded_time_cutoff,
        limit,
      },
    )

    const nsPh = sqlPlaceholders(input.namespaces.length)
    const activeClause = input.activeOnly === true
      ? "AND f.valid_to IS NULL AND f.is_latest = 1 AND f.epistemic_status NOT IN ('superseded', 'invalidated')"
      : ''
    const facts = queryAllRows(
      this.#db,
      `WITH ranked AS (
         SELECT f.tenant_id, f.fact_id, f.revision, f.valid_from,
                row_number() OVER (PARTITION BY f.fact_id ORDER BY f.revision DESC) AS version_rank
         FROM fact_versions f
         WHERE f.tenant_id = ? AND f.namespace IN (${nsPh}) AND f.retention_status = 'active'
           AND f.epistemic_status <> 'invalidated' AND f.needs_revalidation = 0
           AND ((? IS NULL AND f.recorded_to IS NULL)
             OR (f.recorded_from <= ? AND (f.recorded_to IS NULL OR ? < f.recorded_to)))
           AND f.valid_from <= ?
           AND ((f.valid_from < f.valid_to AND f.valid_to > ?) OR (f.valid_to IS NULL
             AND (json_extract(f.record_json, '$.qualifiers.occurrence') IS NULL OR f.valid_from >= ?)))
           ${activeClause}
           ${factReadWithdrawalClause}
       ), selected AS MATERIALIZED (
         SELECT tenant_id, fact_id, revision, valid_from FROM ranked WHERE version_rank = 1
         ORDER BY valid_from ASC, fact_id ASC LIMIT ?
       )
       SELECT f.record_json FROM selected s CROSS JOIN fact_versions f
       WHERE f.tenant_id = s.tenant_id AND f.fact_id = s.fact_id AND f.revision = s.revision
       ORDER BY s.valid_from ASC, s.fact_id ASC`,
      input.tenant_id,
      ...input.namespaces,
      cutoff,
      cutoff,
      cutoff,
      new Date(endMs).toISOString(),
      new Date(startMs).toISOString(),
      new Date(startMs).toISOString(),
      limit,
    ).flatMap(row => this.#readFactAssertionInTx(row['record_json']))
    return { memcells, facts }
  }

  /**
   * Fetch up to `±radius` immediately preceding and following active, non-tombstoned MemCells
   * within the same `(tenant_id, namespace, session_id)` (v4 Phase D).
   * @param input - Anchor sequence range, session scope, radius, and optional limit.
   * @returns Adjacent live MemCells ordered by `seq_start ASC, seq_end ASC`.
   */
  async getAdjacentMemCells(input: AdjacentMemCellsInput): Promise<readonly MemCellRecord[]> {
    this.#assertOpen()
    return getAdjacentMemCellsInTx(this.#db, (tid, id) => this.#isTombstonedInTx(tid, id), input)
  }

  #queryFactSnapshot(input: {
    readonly tenantId: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly keys: readonly string[]
    readonly selector: 'fact_id' | 'subject' | 'exact_subject'
    readonly snapshot: FactReadSnapshot
    readonly limit?: number | undefined
  }): readonly FactVersionRecord[] {
    const validMs = Date.parse(input.snapshot.valid_at_utc)
    const recordedMs = Date.parse(input.snapshot.recorded_at_utc)
    if (!Number.isFinite(validMs) || !Number.isFinite(recordedMs)) return []
    const validAt = new Date(validMs).toISOString()
    const recordedAt = new Date(recordedMs).toISOString()
    const nsPh = sqlPlaceholders(input.namespaces.length)
    const keysPh = sqlPlaceholders(input.keys.length)
    const field = input.selector === 'fact_id' ? 'f.fact_id'
      : input.selector === 'exact_subject' ? 'f.subject_id' : 'orsus_subject_key_v1(f.subject_id)'
    const rows = queryAllRows(
      this.#db,
      `WITH visible AS (
         SELECT f.record_json, f.valid_from, f.fact_id,
           row_number() OVER (PARTITION BY f.fact_id ORDER BY f.revision DESC) AS version_rank
         FROM fact_versions f
         WHERE f.tenant_id = ? AND f.namespace IN (${nsPh}) AND ${field} IN (${keysPh})
           AND f.retention_status = 'active' AND f.epistemic_status <> 'invalidated'
           AND f.valid_from <= ? AND (f.valid_to IS NULL OR ? < f.valid_to)
           AND f.recorded_from <= ? AND (f.recorded_to IS NULL OR ? < f.recorded_to)
           ${factReadWithdrawalClause}
       )
       SELECT record_json FROM visible
       WHERE version_rank = 1
       ORDER BY valid_from DESC, fact_id ASC
       LIMIT ?`,
      input.tenantId,
      ...input.namespaces,
      ...input.keys,
      validAt,
      validAt,
      recordedAt,
      recordedAt,
      input.limit ?? -1,
    )
    return rows.flatMap(row => this.#readFactAssertionInTx(row['record_json']))
  }

  /**
   * List ALL currently active (`is_latest = true`, `valid_to IS NULL`, `recorded_to IS NULL`, non-tombstoned)
   * facts in authorized namespaces. Use verbatim subject identifiers for exact graph links.
   * @param input - Authorized tenant/namespaces, subject identifiers, optional read time and limit.
   * @returns Matching active fact versions ordered by `valid_from DESC`.
   */
  async listActiveFactsBySubject(input: ListActiveFactsBySubjectInput): Promise<readonly FactVersionRecord[]> {
    this.#assertOpen()
    if (input.namespaces.length === 0 || input.subject_ids.length === 0) return []
    const subjects = [...new Set(input.match_exact === true
      ? input.subject_ids
      : input.subject_ids.map(normalizeSubjectLookupKey).filter(Boolean))]
    if (subjects.length === 0) return []

    if (input.snapshot !== undefined) {
      return this.#queryFactSnapshot({
        tenantId: input.tenant_id,
        namespaces: input.namespaces,
        keys: subjects,
        selector: input.match_exact === true ? 'exact_subject' : 'subject',
        snapshot: input.snapshot,
        limit: input.limit === undefined ? undefined : Math.max(1, Math.floor(input.limit)),
      })
    }

    const nsPh = sqlPlaceholders(input.namespaces.length)
    const subjPh = sqlPlaceholders(subjects.length)
    const subjectExpr = input.match_exact === true ? 'f.subject_id' : 'orsus_subject_key_v1(f.subject_id)'
    const readAt = input.read_at_utc === undefined ? undefined : Date.parse(input.read_at_utc)
    if (readAt !== undefined && !Number.isFinite(readAt)) return []
    const cutoff = readAt === undefined ? [] : [new Date(readAt).toISOString(), new Date(readAt).toISOString()]
    const rows = queryAllRows(
      this.#db,
      `SELECT f.record_json
       FROM fact_versions f
       WHERE f.tenant_id = ? AND f.namespace IN (${nsPh}) AND ${subjectExpr} IN (${subjPh})
         AND f.retention_status = 'active' AND f.recorded_to IS NULL AND f.valid_to IS NULL AND f.is_latest = 1
         AND f.epistemic_status NOT IN ('superseded', 'invalidated')
         ${cutoff.length === 0 ? '' : 'AND f.valid_from <= ? AND f.recorded_from <= ?'}
         ${factReadWithdrawalClause}
       ORDER BY f.valid_from DESC, f.fact_id ASC, f.revision DESC
       LIMIT ?`,
      input.tenant_id,
      ...input.namespaces,
      ...subjects,
      ...cutoff,
      input.limit === undefined ? -1 : Math.max(1, Math.floor(input.limit)),
    )
    return rows.flatMap(row => this.#readFactAssertionInTx(row['record_json']))
  }

  /**
   * Idempotently append `superseded_fact_id` onto active MemCells in `(tenant_id, namespace)`
   * (v4 Phase A Superseded-MemCell Pollution Shield).
   * @param input - Target namespace, MemCell IDs, and superseded fact ID.
   * @param fence - Optional expected scope epoch and ACL version, checked before the update.
   * @returns Count of MemCells modified.
   */
  async markMemCellsSupersededByFact(input: MarkMemCellsSupersededInput, fence?: RetainScopeFence): Promise<number> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      this.#assertRetainScopeInTx(input.tenant_id, input.namespace, fence)
      return markMemCellsSupersededByFactInTx(this.#db, input)
    })
  }

  #assertRetainScopeInTx(tenantId: string, namespace: QualifiedNamespace, fence?: RetainScopeFence): void {
    if (fence === undefined) return
    const scope = this.#ensureScopeInTx(tenantId, namespace, new Date().toISOString())
    if (scope.deletion_epoch !== fence.expected_scope_epoch
      || (fence.expected_acl_version !== undefined && scope.acl_version !== fence.expected_acl_version)) {
      throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Retain scope changed before derived commit')
    }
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
   * Commit an observation and update its session sequence, change log, working state, and jobs atomically.
   * Source identity retries require matching namespace, session, and content hash.
   * @param input - Atomic ingest payload.
   * @returns Committed observation, dedup status, watermarks, and job IDs.
   */
  async commitObservation(input: AtomicIngestCommitInput): Promise<AtomicIngestCommitResult> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const { observation } = input
      const content = observation.content
      const rawIdentity = content ?? `object_uri:${observation.object_uri ?? ''}`
      const canonicalContent = content?.normalize('NFC').replace(/\r\n?/gu, '\n') ?? null
      const incomingCanonicalDigest = sha256Hex(JSON.stringify([canonicalContent, observation.object_uri]))
      const canonicalDigest = observation.schema_version === 'observation.v2' ? incomingCanonicalDigest : null
      if (canonicalDigest !== null && (observation.content_sha256 !== sha256Hex(rawIdentity)
        || content !== null && (!content.isWellFormed() || content.includes('\0')))) {
        throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Literal observation text or its hash is invalid')
      }
      const nowIso = observation.received_at
      const scope = this.#ensureScopeInTx(observation.tenant_id, observation.namespace, nowIso)
      const enqueueSourceEmbedding = (source: ObservationRecord): string => this.#enqueueJobInTx({
        tenant_id: source.tenant_id,
        job_type: 'encode',
        idempotency_key: `source-embedding:${source.observation_id}`,
        payload: {
          projection: 'retain.v8', stage: 'source_dense', namespace: source.namespace, session_id: source.session_id,
          target_seq: source.sequence, observation_id: source.observation_id, acl_version: scope.acl_version,
        },
        status: 'pending',
        available_at: new Date().toISOString(),
      }, nowIso).job_id
      if (input.expected_scope_epoch !== undefined && input.expected_scope_epoch !== scope.deletion_epoch) {
        throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Observation scope epoch changed before the authorized intake')
      }
      if (input.native_source_recorded_at !== undefined) {
        const recorded = input.native_source_recorded_at
        const namespaceRevoked = queryOneRow(this.#db, `SELECT deleted_at FROM tombstones
          WHERE tenant_id = ? AND namespace = ? AND target_type = 'scope' AND target_id = ?
          ORDER BY deleted_at DESC LIMIT 1`,
        observation.tenant_id, observation.namespace, observation.namespace)
        const floor = namespaceRevoked === undefined ? undefined : colString(namespaceRevoked['deleted_at'])
        const sourceWithdrawn = queryOneRow(this.#db, `SELECT 1 FROM tombstones
          WHERE tenant_id = ? AND namespace = ? AND target_type = 'observation'
            AND target_id IN (?, ?, ?, ?) LIMIT 1`,
        observation.tenant_id, observation.namespace, observation.observation_id, observation.dedup_key,
        observation.original_source_id, observation.source_event_id) !== undefined
        if (sourceWithdrawn || (floor !== undefined
          && (recorded === null || !(Date.parse(recorded) > Date.parse(floor))))) {
          throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Session source predates a withdrawal or lacks a trusted recording time')
        }
      } else {
        const observationRevoked = queryOneRow(this.#db, `SELECT 1 FROM tombstones
          WHERE tenant_id = ? AND namespace = ? AND target_type = 'observation'
            AND target_id IN (?, ?) LIMIT 1`,
        observation.tenant_id, observation.namespace, observation.observation_id, observation.dedup_key) !== undefined
        if (observationRevoked) {
          throw new EmbeddedMemoryError('SOURCE_REVOKED', 'The original Session observation has been withdrawn')
        }
      }


      const existingRows = queryAllRows(
        this.#db,
        `SELECT * FROM observations
         WHERE tenant_id = ?
           AND (dedup_key = ? OR (source_id = ? AND source_event_id = ?))`,
        observation.tenant_id,
        observation.dedup_key,
        observation.source_id,
        observation.source_event_id,
      )

      const existingRow = existingRows[0]
      if (existingRow !== undefined) {
        if (existingRows.length !== 1
          || existingRow['source_id'] !== observation.source_id
          || existingRow['source_event_id'] !== observation.source_event_id
          || existingRow['namespace'] !== observation.namespace
          || existingRow['session_id'] !== observation.session_id
          || (existingRow['canonical_content_sha256'] == null
            ? existingRow['content_sha256'] !== (canonicalDigest === null
              ? observation.content_sha256 : sha256Hex(canonicalContent ?? rawIdentity))
            : existingRow['canonical_content_sha256'] !== incomingCanonicalDigest)) {
          throw new EmbeddedMemoryError(
            'IDEMPOTENCY_CONTENT_CONFLICT',
            'Source event cannot be reused with different content, namespace, or session',
          )
        }
        const existingObs = this.#mapObservationRow(existingRow)
        if (colString(existingRow['retention_status']) !== 'active'
          || this.#isTombstonedInTx(existingObs.tenant_id, existingObs.observation_id)) {
          throw new EmbeddedMemoryError('SOURCE_REVOKED', 'The original Session observation has been withdrawn')
        }
        const wsRow = queryOneRow(
          this.#db,
          'SELECT version FROM working_state WHERE tenant_id = ? AND namespace = ? AND session_id = ?',
          observation.tenant_id,
          observation.namespace,
          observation.session_id,
        )
        const watermarks = this.#getWatermarksInTx(observation.tenant_id, observation.namespace, nowIso)
        const retainJob = queryOneRow(
          this.#db,
          "SELECT job_id FROM jobs WHERE tenant_id = ? AND job_type = 'segment' AND idempotency_key = ?",
          observation.tenant_id,
          `retain:${existingObs.observation_id}`,
        )
        const sourceMaterialization = colString(existingRow['retention_status']) === 'active'
          && !this.#hasRevokedReadObservationInTx(existingObs.tenant_id, existingObs.observation_id)
          ? sourceMaterializationInTx(this.#db, existingObs) : undefined
        return {
          observation: existingObs,
          source_materialization: sourceMaterialization,
          ...(input.retain_projection === true && sourceMaterialization === 'searchable_text'
            ? { source_embedding_job_id: enqueueSourceEmbedding(existingObs) } : {}),
          dedup_hit: true,
          watermarks: { ...watermarks, committed_sequence: existingObs.sequence },
          segmentation_job_id: typeof retainJob?.['job_id'] === 'string' ? retainJob['job_id'] : null,
          fast_path_job_id: null,
          working_state_version: colNumber(wsRow?.['version'], 0),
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
             content_sha256, canonical_content_sha256, parent_observation_id, original_source_id, evidence_family_id,
             tool_execution_id, tool_call_id, tool_phase, multimodal_refs_json,
             acl_version, retention_policy_id, idempotency_key, retention_status, namespace_log_position, metadata_json
           ) VALUES (
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?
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
          canonicalDigest,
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

      const sourceMaterialization = materializeSourcePassagesInTx(
        this.#db, this.#spec, committedObs, input.source_span_max_codepoints, input.source_discourse_spans,
      )
      const previous = this.#getWorkingStateInTx(observation.tenant_id, observation.namespace, observation.session_id)
      const wsUpdated = this.#pruneWorkingStateInTx(commitWorkingState(previous, committedObs, input))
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
            idempotency_key: input.retain_projection === true ? `retain:${committedObs.observation_id}`
              : `seg:${committedObs.namespace}:${committedObs.session_id}:seq:${String(nextSeq)}`,
            payload: {
              namespace: committedObs.namespace, session_id: committedObs.session_id, target_seq: nextSeq,
              ...(input.retain_projection === true ? {
                projection: 'retain.v8', observation_id: committedObs.observation_id, acl_version: scope.acl_version,
              } : {}),
            },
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
        source_materialization: sourceMaterialization,
        ...(input.retain_projection === true && sourceMaterialization === 'searchable_text'
          ? { source_embedding_job_id: enqueueSourceEmbedding(committedObs) } : {}),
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
    return this.runInTransaction(() => this.#getWorkingStateInTx(tenantId, namespace, sessionId))
  }

  #getWorkingStateInTx(tenantId: string, namespace: QualifiedNamespace, sessionId: string): WorkingState | null {
    const row = queryOneRow(
      this.#db,
      'SELECT state_json FROM working_state WHERE tenant_id = ? AND namespace = ? AND session_id = ?',
      tenantId,
      namespace,
      sessionId,
    )
    if (row === undefined) return null
    return this.#pruneWorkingStateInTx({
      ...parseJsonGuarded(row['state_json'], 'working_state.state_json', isWorkingState),
      tenant_id: tenantId,
      namespace,
      session_id: sessionId,
    })
  }

  #pruneWorkingStateInTx(state: WorkingState): WorkingState {
    const sources = new Map<string, ObservationRecord | undefined>()
    return pruneWorkingState(state, (id) => {
      if (sources.has(id)) return sources.get(id)
      const row = queryOneRow(
        this.#db,
        `SELECT * FROM observations
         WHERE tenant_id = ? AND namespace = ? AND session_id = ? AND observation_id = ? AND retention_status = 'active'`,
        state.tenant_id,
        state.namespace,
        state.session_id,
        id,
      )
      const source = row === undefined || this.#hasRevokedReadObservationInTx(state.tenant_id, id)
        ? undefined : this.#mapObservationRow(row)
      sources.set(id, source)
      return source
    })
  }

  /**
   * Upsert Working State for a session atomically.
   * @param state - Updated working state.
   * @returns Persisted working state.
   */
  async saveWorkingState(state: WorkingState): Promise<WorkingState> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const liveState = this.#pruneWorkingStateInTx(state)
      this.#db
        .prepare(
          `INSERT INTO working_state (tenant_id, namespace, session_id, state_json, version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, namespace, session_id)
           DO UPDATE SET state_json = excluded.state_json, version = excluded.version, updated_at = excluded.updated_at`,
        )
        .run(state.tenant_id, state.namespace, state.session_id, JSON.stringify(liveState), state.version, state.updated_at)
      return liveState
    })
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
   * Fetch live observations by explicit IDs.
   * @param tenantId - Tenant identifier.
   * @param observationIds - Requested observation IDs.
   * @param namespaces - restrict sources to these namespaces when supplied.
   * @returns Live observations in requested order.
   */
  async getObservationsByIds(
    tenantId: string,
    observationIds: readonly string[],
    namespaces?: readonly QualifiedNamespace[],
  ): Promise<readonly ObservationRecord[]> {
    this.#assertOpen()
    if (observationIds.length === 0 || namespaces?.length === 0) return []
    const allowed = namespaces === undefined ? null : JSON.stringify(namespaces)
    const rows = queryAllRows(
      this.#db,
      `SELECT * FROM observations
       WHERE tenant_id = ?
         AND retention_status NOT IN ('tombstoned', 'purged')
         AND observation_id IN (SELECT value FROM json_each(?))
         AND (? IS NULL OR namespace IN (SELECT value FROM json_each(?)))`,
      tenantId,
      JSON.stringify(observationIds),
      allowed,
      allowed,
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
   * Find live, queued observations after each scoped Retain checkpoint, without reading text.
   * @param tenantId - Owning tenant.
   * @param namespaces - Authorized namespaces.
   * @param sessionIds - Sessions the current caller may flush.
   * @returns Unique pending pairs ordered by Session and namespace.
   */
  async pendingRetainSessions(
    tenantId: string, namespaces: readonly QualifiedNamespace[], sessionIds: readonly string[],
  ): Promise<readonly { namespace: QualifiedNamespace; sessionId: string }[]> {
    this.#assertOpen()
    if (!namespaces.length || !sessionIds.length) return []
    const rows = queryAllRows(this.#db,
      `SELECT DISTINCT o.namespace, o.session_id ${PENDING_RETAIN_SOURCES}
         AND o.namespace IN (SELECT value FROM json_each(?)) AND o.session_id IN (SELECT value FROM json_each(?))
       ORDER BY o.session_id, o.namespace`,
      tenantId, JSON.stringify(namespaces), JSON.stringify(sessionIds))
    return rows.map(row => ({ namespace: parseQualifiedNamespace(row['namespace']), sessionId: colString(row['session_id']) }))
  }

  /**
   * Find the Sessions of every namespace that have live, queued observations of one source after their Retain
   * checkpoint, so that work which a closed process left behind can continue.
   * @param tenantId - Owning tenant.
   * @param sourceId - Source whose observations count.
   * @param limit - Most pairs to return.
   * @returns Unique pending pairs, the most recently observed first.
   */
  async recentPendingRetainSessions(
    tenantId: string, sourceId: string, limit: number,
  ): Promise<readonly { namespace: QualifiedNamespace; sessionId: string }[]> {
    this.#assertOpen()
    const rows = queryAllRows(this.#db,
      `SELECT o.namespace, o.session_id ${PENDING_RETAIN_SOURCES}
         AND o.source_id = ?
       GROUP BY o.namespace, o.session_id ORDER BY MAX(o.received_at) DESC, o.session_id, o.namespace LIMIT ?`,
      tenantId, sourceId, limit)
    return rows.map(row => ({ namespace: parseQualifiedNamespace(row['namespace']), sessionId: colString(row['session_id']) }))
  }

  /**
   * Return the subset of observation IDs whose Retain segmentation job was explicitly cancelled.
   * @param tenantId - Owning tenant.
   * @param namespace - Qualified namespace containing the observations.
   * @param observationIds - Observation IDs to inspect.
   * @returns Set of observation IDs whose `segment` job has status `'cancelled'`.
   */
  async listCancelledRetainObservationIds(
    tenantId: string,
    namespace: QualifiedNamespace,
    observationIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    this.#assertOpen()
    if (observationIds.length === 0) return new Set()
    const keys = observationIds.map(id => `retain:${id}`)
    const rows = queryAllRows(
      this.#db,
      `SELECT idempotency_key FROM jobs
       WHERE tenant_id = ? AND namespace = ? AND job_type = 'segment' AND status = 'cancelled'
         AND idempotency_key IN (SELECT value FROM json_each(?))`,
      tenantId,
      namespace,
      JSON.stringify(keys),
    )
    const cancelled = new Set<string>()
    for (const row of rows) {
      const key = colString(row['idempotency_key'])
      if (key.startsWith('retain:')) cancelled.add(key.slice('retain:'.length))
    }
    return cancelled
  }

  /**
   * Report whether a committed Retain window source receipt records a disposition for `sequence`.
   * @param tenantId - Owning tenant.
   * @param namespace - Qualified namespace containing the session.
   * @param sessionId - Session identifier.
   * @param sequence - Authored observation sequence.
   * @returns `true` when a stored receipt covers `sequence`.
   */
  #hasRetainSourceReceiptForSequenceInTx(
    tenantId: string,
    namespace: string,
    sessionId: string,
    sequence: number,
  ): boolean {
    return queryOneRow(
      this.#db,
      `SELECT 1 FROM retain_window_source_receipts r
       JOIN scope_state s ON s.tenant_id = r.tenant_id AND s.namespace = r.namespace AND r.scope_epoch = s.deletion_epoch
       WHERE r.tenant_id = ? AND r.namespace = ? AND r.session_id = ?
         AND r.seq_start <= ? AND r.seq_end >= ?
         AND EXISTS (
           SELECT 1 FROM json_each(json_extract(r.receipt_json, '$.source_dispositions')) d
           WHERE json_extract(d.value, '$.sequence') = ?
         )
       LIMIT 1`,
      tenantId,
      namespace,
      sessionId,
      sequence,
      sequence,
      sequence,
    ) !== undefined
  }

  /**
   * Check whether a current-epoch Retain source receipt covers `sequence` in `sessionId`.
   * @param tenantId - Owning tenant identifier.
   * @param namespace - Authorized namespace.
   * @param sessionId - Target session identifier.
   * @param sequence - Authored observation sequence.
   * @returns `true` when a current-epoch receipt covers `sequence`.
   */
  async hasRetainSourceReceiptForSequence(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
    sequence: number,
  ): Promise<boolean> {
    this.#assertOpen()
    return this.#hasRetainSourceReceiptForSequenceInTx(tenantId, namespace, sessionId, sequence)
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
         AND NOT EXISTS (
           SELECT 1 FROM tombstones t WHERE t.tenant_id = observations.tenant_id AND t.target_id = observations.observation_id
         )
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
           SET next_segment_start_seq = MAX(next_segment_start_seq, ?), provisional_span_json = ?, version = version + 1, updated_at = ?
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
      if (this.#isTombstonedInTx(episode.tenant_id, episode.episode_id)
        || episode.observation_ids.some(id => this.#isTombstonedInTx(episode.tenant_id, id))) {
        throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Episode or one of its sources has been withdrawn.')
      }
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
    const seenIds = new Set<string>()
    for (const r of rows) {
      const episodeId = colString(r['episode_id'])
      if (this.#isTombstonedInTx(tenantId, episodeId)) continue
      out.push(parseJsonGuarded(r['record_json'], 'episodes.record_json', isEpisodeRecord))
      seenIds.add(episodeId)
    }

    const nsMap = new Map<string, QualifiedNamespace>(namespaces.map(ns => [ns, ns]))
    const v9Rows = queryAllRows(
      this.#db,
      `SELECT episode_id, tenant_id, namespace, session_id, seq_start, seq_end,
              valid_from, valid_to, recorded_from, recorded_to, narrative_text,
              retention_status, content_sha256
       FROM v9_episodes
       WHERE tenant_id = ? AND namespace IN (${placeholders})
         AND retention_status = 'active'
         AND recorded_to IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM v9_tombstones vt
           WHERE vt.tenant_id = v9_episodes.tenant_id
             AND vt.target_type = 'v9_episode'
             AND vt.target_id = v9_episodes.episode_id
         )
       ORDER BY recorded_from DESC
       LIMIT ?`,
      tenantId,
      ...namespaces,
      limit,
    )
    for (const r of v9Rows) {
      const episodeId = colString(r['episode_id'])
      if (seenIds.has(episodeId) || this.#isTombstonedInTx(tenantId, episodeId)) continue
      const namespace = nsMap.get(colString(r['namespace']))
      if (namespace === undefined) continue
      const narrative = colString(r['narrative_text'])
      const firstLine = narrative.split(/\r?\n/u).map(line => line.trim()).find(line => line.length > 0) ?? episodeId
      const title = firstLine.length > 120 ? `${firstLine.slice(0, 117)}...` : firstLine
      out.push({
        episode_id: episodeId,
        revision: 1,
        tenant_id: colString(r['tenant_id']),
        namespace,
        session_id: colString(r['session_id']),
        span_id: episodeId,
        start_seq: colNumber(r['seq_start']),
        end_seq: colNumber(r['seq_end']),
        observation_ids: [],
        title,
        prediction_cue_title: title,
        summary: narrative,
        summary_claims: [],
        entities: [],
        key_identifiers: [],
        time_anchors: [],
        unresolved: [],
        search_text: narrative,
        content_hash: colString(r['content_sha256']),
        processing_status: 'active',
        retention_status: 'active',
        embedding_space_id: null,
        chunks: [],
        multimodal_refs: [],
        fsrs_state: null,
        model_run_ids: [],
        event_start_time: colNullableString(r['valid_from']),
        event_end_time: colNullableString(r['valid_to']),
        created_at: colString(r['recorded_from']),
      })
      seenIds.add(episodeId)
    }

    out.sort((a, b) => b.created_at.localeCompare(a.created_at))
    return out.slice(0, limit)
  }

  // ---------------------------------------------------------------------------
  // MemoryStoragePort: Bitemporal Facts & Consolidation
  // ---------------------------------------------------------------------------

  /**
   * List facts visible under authorized namespaces and optional bitemporal cutoffs (`DATA-01`).
   * @param input - Query filters.
   * @returns Matching fact version records.
   */
  async listFacts(input: ListFactsInput): Promise<readonly FactVersionRecord[]> {
    this.#assertOpen()
    if (input.namespaces.length === 0 || (input.limit !== undefined && input.limit <= 0)) return []
    const scopePredicate = input.namespaces.length === 1
      ? 'f.namespace = ?'
      : `f.namespace IN (${sqlPlaceholders(input.namespaces.length)})`
    // Unary + keeps the scope check but prevents SQLite choosing a whole-scope scan over the fact key.
    const exact = input.lineage_of !== undefined || input.fact_id !== undefined
    const clauses = ['f.tenant_id = ?', exact ? `+${scopePredicate}` : scopePredicate]
    const params: SQLInputValue[] = [input.tenant_id, ...input.namespaces]
    const search = input.listing?.search
    if (search) {
      // Test the indexed text before reading the full record to check time, controls and evidence.
      clauses.push('instr(orsus_fact_text_v1(f.statement, f.subject_id, f.predicate, f.record_json), ?) > 0')
      params.push(search)
    }
    if (input.subject_id !== undefined) {
      clauses.push('f.subject_id = ?')
      params.push(input.subject_id)
    }
    if (input.slot_key !== undefined) {
      clauses.push('f.slot_key = ?')
      params.push(input.slot_key)
    }
    if (input.fact_id !== undefined) {
      clauses.push('f.fact_id = ?')
      params.push(input.fact_id)
    }

    if (input.lineage_of !== undefined) {
      clauses.push(`f.fact_id IN (
        WITH RECURSIVE root AS (
          SELECT f.tenant_id, f.namespace, f.fact_id, f.supersedes_fact_id FROM fact_versions f
          WHERE f.tenant_id = ? AND +${scopePredicate} AND f.fact_id = ? AND f.recorded_to IS NULL
            AND f.retention_status IN ('active', 'archived')
        ), ancestors AS (
          SELECT * FROM root UNION
          SELECT p.tenant_id, p.namespace, p.fact_id, p.supersedes_fact_id FROM ancestors a
          JOIN fact_versions p ON p.tenant_id = a.tenant_id AND +p.namespace = a.namespace AND p.fact_id = a.supersedes_fact_id
          WHERE p.recorded_to IS NULL AND p.retention_status IN ('active', 'archived')
        ), descendants AS (
          SELECT * FROM root UNION
          SELECT c.tenant_id, c.namespace, c.fact_id, c.supersedes_fact_id FROM descendants d
          JOIN fact_versions c ON c.tenant_id = d.tenant_id AND c.namespace = d.namespace AND c.supersedes_fact_id = d.fact_id
          WHERE c.recorded_to IS NULL AND c.supersedes_fact_id IS NOT NULL AND c.retention_status IN ('active', 'archived')
        ) SELECT fact_id FROM ancestors UNION SELECT fact_id FROM descendants
      )`)
      params.push(input.tenant_id, ...input.namespaces, input.lineage_of)
    }
    if (input.conflict_candidates === true) {
      const peer = `SELECT 1 FROM fact_versions peer INDEXED BY fact_versions_slot_idx
          WHERE peer.tenant_id = f.tenant_id AND peer.namespace = f.namespace AND peer.slot_key = f.slot_key
            AND peer.fact_id <> f.fact_id AND peer.cardinality = 'single' AND peer.recorded_to IS NULL
            AND peer.valid_to IS NULL AND peer.retention_status = 'active'`
      // Values a person kept together are `multiple`; they are candidates again only beside a disputed claim.
      clauses.push(`((f.cardinality = 'single' AND f.epistemic_status = 'disputed')
        OR (f.cardinality = 'single' AND f.epistemic_status = 'supported'
          AND EXISTS (${peer} AND peer.epistemic_status IN ('supported', 'disputed')))
        OR (f.cardinality = 'multiple' AND f.epistemic_status = 'supported' AND EXISTS (${peer} AND peer.epistemic_status = 'disputed'))
        OR (f.cardinality = 'single' AND f.epistemic_status = 'hypothesis'
          AND NOT EXISTS (${peer} AND peer.epistemic_status IN ('supported', 'disputed'))
          AND EXISTS (${peer} AND peer.epistemic_status = 'hypothesis' AND peer.proposition_key <> f.proposition_key)))`)
    }
    if (input.activeOnly === true) {
      clauses.push("f.retention_status = 'active'", 'f.recorded_to IS NULL', 'f.valid_to IS NULL', 'f.is_latest = 1',
        "f.epistemic_status NOT IN ('superseded', 'invalidated')", 'f.needs_revalidation = 0')
    } else if (input.recorded_time_cutoff === undefined && input.include_superseded !== true) {
      clauses.push('f.recorded_to IS NULL')
    }

    if (input.recorded_time_cutoff !== undefined) {
      const cutoff = Date.parse(input.recorded_time_cutoff)
      if (!Number.isFinite(cutoff)) return []
      const iso = new Date(cutoff).toISOString()
      clauses.push("unixepoch(f.recorded_from, 'subsec') <= unixepoch(?, 'subsec')",
        "(f.recorded_to IS NULL OR unixepoch(?, 'subsec') < unixepoch(f.recorded_to, 'subsec'))")
      params.push(iso, iso)
    }
    const time = input.valid_time
    if (time !== undefined && time.relation !== 'any') {
      const now = input.recorded_time_cutoff ?? new Date().toISOString()
      if (time.relation === 'at') {
        const at = Date.parse(time.at_utc ?? now)
        if (!Number.isFinite(at)) return []
        const iso = new Date(at).toISOString()
        clauses.push("unixepoch(f.valid_from, 'subsec') <= unixepoch(?, 'subsec')",
          "(f.valid_to IS NULL OR unixepoch(?, 'subsec') < unixepoch(f.valid_to, 'subsec'))")
        params.push(iso, iso)
      } else {
        const before = time.relation === 'before' ? time.to_utc ?? time.at_utc ?? now : time.to_utc
        const after = time.relation === 'after' ? time.from_utc ?? time.at_utc ?? now : time.from_utc
        if (before !== undefined && time.relation !== 'after') {
          const end = Date.parse(before)
          if (!Number.isFinite(end)) return []
          clauses.push("unixepoch(f.valid_from, 'subsec') < unixepoch(?, 'subsec')")
          params.push(new Date(end).toISOString())
        }
        if (after !== undefined && time.relation !== 'before') {
          const start = Date.parse(after)
          if (!Number.isFinite(start)) return []
          clauses.push("(f.valid_to IS NULL OR unixepoch(?, 'subsec') < unixepoch(f.valid_to, 'subsec'))")
          params.push(new Date(start).toISOString())
        }
      }
    }

    if (input.predicate !== undefined) {
      clauses.push('f.predicate = ?')
      params.push(input.predicate)
    }
    if (input.listing !== undefined) {
      appendFactListingSelectors(input.listing, clauses, params)
      if (time?.relation === 'at') clauses.push("f.epistemic_status <> 'invalidated'")
    }

    if (input.include_tombstoned !== true) {
      if (input.activeOnly !== true) clauses.push("f.retention_status IN ('active', 'archived')")
      clauses.push(
        `NOT EXISTS (
           SELECT 1 FROM tombstones t
           WHERE t.tenant_id = f.tenant_id AND t.target_type = 'fact' AND t.target_id = f.fact_id
         )`,
        `(f.tenant_id, f.namespace) NOT IN (${DELETED_SCOPES})`,
        `CASE WHEN ${groupedAssertionPredicate}
          THEN orsus_assertion_support_v1(f.record_json, ${groupedAssertionWithdrawalOrdinals})
            AND ${factClosureWitnessesVisible}
          ELSE (NOT EXISTS (
            SELECT 1 FROM json_each(f.record_json, '$.source_refs') src
            CROSS JOIN tombstones t ON t.tenant_id = f.tenant_id AND t.target_type = 'observation'
              AND t.target_id IN (src.value->>'observation_id', src.value->>'original_source_id')
          ) AND NOT EXISTS (
            SELECT 1 FROM json_each(f.record_json, '$.source_refs') src
            CROSS JOIN layer0_tombstones t ON t.tenant_id = f.tenant_id AND t.target_type = 'passage'
              AND t.target_id = src.value->>'passage_id'
          ))
        END`,
      )
    }

    const order = input.listing === undefined
      ? "unixepoch(f.recorded_from, 'subsec') ASC, f.fact_id ASC, f.revision ASC"
      : "unixepoch(f.valid_from, 'subsec') DESC, f.fact_id ASC"
    const index = search && !exact ? 'INDEXED BY fact_versions_literal_page_idx' : ''
    const rows = queryAllRows(
      this.#db,
      `SELECT f.record_json FROM fact_versions f ${index}
       WHERE ${clauses.join(' AND ')}
       ORDER BY ${order}
       LIMIT ? OFFSET ?`,
      ...params,
      input.limit ?? -1,
      input.offset ?? 0,
    )
    return input.include_tombstoned === true
      ? rows.map(row => parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord))
      : rows.flatMap(row => this.#readFactAssertionInTx(row['record_json']))
  }

  /**
   * Fetch exact latest visible fact versions by `fact_id` in authorized namespaces without any recency cap.
   * Strictly tenant/namespace scoped, excludes tombstoned/non-active retention rows and closed `recorded_to`
   * rows for current reads. A snapshot uses the intervals visible at its two cutoffs. Preserves `factIds` order.
   * @param tenantId - Tenant identifier.
   * @param namespaces - Authorized namespaces.
   * @param factIds - Fact identifiers to fetch.
   * @param options - Select active current facts or a bitemporal snapshot.
   * @returns Matching latest visible fact version records ordered by `factIds`.
   */
  async getFactsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    factIds: readonly string[],
    options?: FactByIdReadOptions,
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
    if (options?.snapshot !== undefined) {
      const rows = this.#queryFactSnapshot({
        tenantId, namespaces, keys: uniqueIds, selector: 'fact_id', snapshot: options.snapshot,
      })
      const byId = new Map(rows.map(fact => [fact.fact_id, fact]))
      return uniqueIds.flatMap((id) => {
        const fact = byId.get(id)
        return fact === undefined ? [] : [fact]
      })
    }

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
        const projected = this.#projectFactAssertionInTx(fact)
        if (projected !== undefined) latestById.set(fid, projected)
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
  ): Promise<MemoryHistoryRecord | null> {
    this.#assertOpen()
    if (namespaces.length === 0) return null
    const placeholders = sqlPlaceholders(namespaces.length)
    const factRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM fact_versions
       WHERE tenant_id = ?
         AND +namespace IN (${placeholders})
         AND fact_id = ?
         AND retention_status <> 'purged'
       ORDER BY recorded_from ASC, revision ASC`,
      tenantId,
      ...namespaces,
      memoryId,
    )
    const facts = factRows.flatMap(row => this.#readFactAssertionInTx(row['record_json']))
      .filter(f => !this.#hasRevokedFactClosureInTx(f)
        && (asOfUtc === undefined || isFactBitemporallyVisible(f, { relation: 'at', at_utc: asOfUtc }, asOfUtc)))
    if (facts.length > 0) {
      const obsIds = [...new Set(facts.flatMap(v => [...v.source_refs, ...(v.closure_source_refs ?? [])].map(ref => ref.observation_id)))]
      const sources = await this.getObservationsByIds(tenantId, obsIds, namespaces)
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
      const sources = await this.getObservationsByIds(tenantId, obsIds, namespaces)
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
    return this.#commitConsolidation(input, false, leaseAssertion).facts
  }

  /**
   * Commit a sourced successor or record a deferral if an existing claim conflicts at commit time.
   * @param input - Reserved fact, evidence and idempotent Retain action.
   * @param evidence - The ordinary assertion path can cite a live observation without text.
   * @returns The committed fact or the recorded reason for deferral, including on replay.
   */
  async commitRetainFallback(
    input: AtomicConsolidationCommitInput, evidence?: 'assertion',
  ): Promise<RetainFallbackCommitResult> {
    const result = this.#commitConsolidation(input, evidence ?? true)
    if (result.reason !== undefined) return { status: 'deferred', reason: result.reason }
    const fact = result.facts[0]
    if (result.facts.length !== 1 || fact === undefined) {
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'A Retain fallback returned no committed revision')
    }
    return { status: 'committed', fact }
  }

  #findRetainFallbackDeferralInTx(
    input: AtomicConsolidationCommitInput, entry: AtomicConsolidationCommitInput['actions'][number], ordinaryAssertion: boolean,
  ): RetainFallbackDeferralReason | undefined {
    const { action } = entry
    const from = action.valid_from ?? input.now_iso
    const end = action.valid_to
    if (!Number.isFinite(Date.parse(from)) || (end !== null && !(Date.parse(from) < Date.parse(end)))) {
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'A Retain fallback requires a nonempty validity interval')
    }
    const common = `f.tenant_id = ? AND f.namespace = ? AND f.recorded_to IS NULL
      AND f.epistemic_status = 'supported' AND f.retention_status IN ('active', 'archived')
      AND (f.valid_to IS NULL OR julianday(?) < julianday(f.valid_to))
      ${end === null ? '' : 'AND julianday(f.valid_from) < julianday(?)'}
      AND (? = 'single' OR f.cardinality = 'single')`
    const values = [input.tenant_id, input.namespace, from, ...(end === null ? [] : [end]), action.proposition.cardinality]
    const proposition = action.proposition
    if (proposition.cardinality === 'single' && queryOneRow(this.#db,
      `SELECT 1 AS occupied FROM fact_versions f
       WHERE ${common} AND (? OR f.cardinality = 'single') AND f.slot_key = ? LIMIT 1`,
      ...values, Number(ordinaryAssertion), entry.slot_key) !== undefined) return 'slot_overlap'
    const expectedValue = canonicalJson(proposition.value)
    const isIncompatible = (fact: FactVersionRecord): boolean =>
      fact.polarity !== proposition.polarity || canonicalJson(fact.value) !== expectedValue
    const current = queryAllRows(
      this.#db,
      `SELECT f.record_json FROM fact_versions f WHERE ${common} AND f.canonical_claim_slot_key = ?`,
      ...values, retainClaimSlotKey(input, entry),
    )
    if (current.some(row => isIncompatible(parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)))) {
      return 'slot_overlap'
    }

    const legacy = queryAllRows(
      this.#db,
      `SELECT f.record_json, first.record_json AS first_json FROM fact_versions f
       LEFT JOIN fact_versions first ON first.tenant_id = f.tenant_id AND first.namespace = f.namespace
         AND first.fact_id = f.fact_id AND first.revision = 1 AND first.retention_status IN ('active', 'archived')
       WHERE ${common} AND f.canonical_claim_slot_key IS NULL
         AND lower(trim(f.subject_id)) = ? AND lower(trim(f.predicate)) = ?`,
      ...values, proposition.subject_id.trim().toLowerCase(), proposition.predicate.trim().toLowerCase(),
    )
    const authored = canonicalJson(entry.canonical_claim_qualifiers ?? proposition.qualifiers)
    let ambiguous = false
    for (const row of legacy) {
      const fact = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
      if (!isIncompatible(fact)) continue
      if (canonicalJson(fact.qualifiers) === authored) return 'slot_overlap'
      const { occurrence, ...qualifiers } = fact.qualifiers
      if (canonicalJson(qualifiers) !== authored) continue
      const first = row['first_json'] == null ? undefined
        : parseJsonGuarded(row['first_json'], 'fact_versions.record_json', isFactVersionRecord)
      const origin = classifyLegacyRetainOccurrence(occurrence, first === undefined ? undefined : {
        validFrom: first.valid_from, statement: first.statement, sourceIds: first.source_refs.map(ref => ref.observation_id),
      })
      if (origin === 'generated') return 'slot_overlap'
      if (origin === 'unknown') ambiguous = true
    }
    return ambiguous ? 'legacy_occurrence_unknown' : undefined
  }

  /**
   * Place a new single-valued claim in the slot of an earlier fact about the same claim, including a fact whose slot
   * key was computed from its write source. Returns the entry unchanged when its own slot applies.
   */
  #joinClaimSlotInTx(
    input: AtomicConsolidationCommitInput, entry: AtomicConsolidationCommitInput['actions'][number],
  ): AtomicConsolidationCommitInput['actions'][number] {
    const { action } = entry
    const applicability = claimApplicability(action)
    if (action.kind !== 'new' || applicability === undefined) return entry
    const { proposition } = action
    const normalized = (text: unknown): string => String(text).trim().toLowerCase()
    const subject = normalized(proposition.subject_id)
    const predicate = normalized(proposition.predicate)
    const sameValue = (fact: FactVersionRecord): boolean => fact.polarity === proposition.polarity
      && fact.modality === proposition.modality && canonicalJson(fact.value) === canonicalJson(proposition.value)
    const statusRank = { supported: 0, disputed: 1, hypothesis: 2, superseded: 3, invalidated: 3 } as const
    // SQLite lower() folds ASCII only, so names are compared here.
    const candidates = queryAllRows(this.#db,
      `SELECT fact_id, revision, subject_id, predicate FROM fact_versions
       WHERE tenant_id = ? AND namespace = ? AND cardinality = 'single' AND recorded_to IS NULL
         AND epistemic_status IN ('supported', 'disputed', 'hypothesis') AND retention_status IN ('active', 'archived')`,
      input.tenant_id, input.namespace)
      .filter(row => normalized(row['subject_id']) === subject && normalized(row['predicate']) === predicate)
      .map(row => parseJsonGuarded(queryOneRow(this.#db,
        'SELECT record_json FROM fact_versions WHERE tenant_id = ? AND fact_id = ? AND revision = ?',
        input.tenant_id, colString(row['fact_id']), Number(row['revision']))?.['record_json'],
      'fact_versions.record_json', isFactVersionRecord))
      .filter(fact => validIntervalsOverlap(fact.valid_from, fact.valid_to, action.valid_from ?? input.now_iso, action.valid_to)
        && (fact.slot_key === entry.slot_key || sharesClaimApplicability(fact.qualifiers, applicability)))
    const [joined] = candidates.toSorted((a, b) =>
      statusRank[a.epistemic_status] - statusRank[b.epistemic_status]
      || Number(b.slot_key === entry.slot_key) - Number(a.slot_key === entry.slot_key)
      || Number(sameValue(b)) - Number(sameValue(a))
      || Date.parse(b.recorded_from) - Date.parse(a.recorded_from))
    if (joined === undefined) return entry
    const equal = candidates.find(fact => fact.slot_key === joined.slot_key && sameValue(fact))
    return { ...entry, slot_key: joined.slot_key, proposition_key: equal?.proposition_key ?? entry.proposition_key }
  }

  #commitConsolidation(
    input: AtomicConsolidationCommitInput,
    guardFallback: boolean | 'assertion',
    leaseAssertion?: JobLeaseAssertion,
  ): { readonly facts: readonly FactVersionRecord[]; readonly reason?: RetainFallbackDeferralReason } {
    this.#assertOpen()
    const guarded = guardFallback ? input.actions[0] : undefined
    if (guardFallback && (input.actions.length !== 1 || guarded?.action.kind !== 'new'
      || !guarded.new_fact_id?.trim() || guarded.action.source_refs.length === 0
      || !input.retain_action_key || input.episode_id !== null)) {
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'A Retain fallback must be one keyed new fact with its sources and reserved ID')
    }
    return this.runInTransaction(() => {
      if (leaseAssertion !== undefined) {
        this.#assertJobLeaseInTx(input.tenant_id, {
          ...leaseAssertion,
          now_iso: leaseAssertion.now_iso ?? input.now_iso,
        })
      }

      const scope = this.#ensureScopeInTx(input.tenant_id, input.namespace, input.now_iso)
      if (input.expected_acl_version !== undefined && scope.acl_version !== input.expected_acl_version) {
        throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Retain scope authorization changed before consolidation')
      }
      if (scope.deletion_epoch !== input.expected_scope_epoch) {
        throw new EmbeddedMemoryError(
          'SOURCE_REVOKED',
          `Scope deletion_epoch advanced (${String(input.expected_scope_epoch)} -> ${String(scope.deletion_epoch)}); aborting stale consolidation`,
          { expected_scope_epoch: input.expected_scope_epoch, actual_scope_epoch: scope.deletion_epoch },
        )
      }

      for (const entry of input.actions) {
        const refs = entry.closure_source_refs
        if (refs === undefined) continue
        if ((entry.action.kind !== 'update' && entry.action.kind !== 'invalidate') || refs.length === 0) {
          throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Fact closure requires witnessed update or invalidation')
        }
        if (refs.some(ref => !this.#isClosureSourceLiveInTx(input.tenant_id, input.namespace, ref))) {
          throw new EmbeddedMemoryError('SOURCE_REVOKED', 'A closure witness is no longer available in the fact namespace')
        }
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

      const fallbackSourceIds = [...new Set(guarded?.action.source_refs.map(ref => ref.observation_id) ?? [])].sort()
      if (guarded?.action.source_refs.some(ref =>
        !this.#isFactSourceLiveInTx(input.tenant_id, input.namespace, ref, guardFallback === 'assertion')) === true) {
        throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Retain fallback evidence is unavailable in the fact namespace')
      }
      const actionKey = guarded === undefined ? input.retain_action_key
        : `retain-fallback.v1:${sha256Hex(JSON.stringify([
          input.retain_action_key, input.expected_scope_epoch, fallbackSourceIds,
          ...(guardFallback === 'assertion' ? ['assertion'] : []),
        ]))}`
      if (actionKey !== undefined) {
        if (actionKey.length === 0) throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Retain action key is empty')
        const receipt = queryOneRow(
          this.#db,
          `SELECT result_json, json_array_length(result_json) AS result_count, fallback_deferral
           FROM retain_action_receipts WHERE tenant_id = ? AND namespace = ? AND action_key = ?`,
          input.tenant_id,
          input.namespace,
          actionKey,
        )
        if (receipt !== undefined) {
          const reason = receipt['fallback_deferral']
          const count = colNumber(receipt['result_count'], -1)
          if (guarded !== undefined) {
            if ((reason === 'slot_overlap' || reason === 'legacy_occurrence_unknown') && count === 0) {
              return { facts: [], reason }
            }
            if (reason !== null || count !== 1) {
              throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Stored Retain fallback lacks a committed fact or deferral')
            }
          }
          const rows = queryAllRows(
            this.#db,
            `SELECT fv.record_json
             FROM json_each(?) r
             JOIN fact_versions fv ON fv.tenant_id = ? AND fv.namespace = ?
               AND fv.fact_id = json_extract(r.value, '$.fact_id')
               AND fv.revision = json_extract(r.value, '$.revision')
             WHERE fv.retention_status NOT IN ('tombstoned', 'purged')
             ORDER BY CAST(r.key AS INTEGER)`,
            colString(receipt['result_json']),
            input.tenant_id,
            input.namespace,
          )
          if (rows.length !== count) {
            throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Stored Retain result is no longer accessible')
          }
          return {
            facts: rows.map(row => parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)),
          }
        }
      }

      const reason = guarded === undefined
        ? undefined : this.#findRetainFallbackDeferralInTx(input, guarded, guardFallback === 'assertion')
      if (reason !== undefined && actionKey !== undefined) {
        this.#db.prepare(
          `INSERT INTO retain_action_receipts (tenant_id, namespace, action_key, result_json, fallback_deferral)
           VALUES (?, ?, ?, '[]', ?)`,
        ).run(input.tenant_id, input.namespace, actionKey, reason)
        return { facts: [], reason }
      }

      const insertFact = this.#db.prepare(
        `INSERT INTO fact_versions (
           tenant_id, fact_id, revision, namespace, slot_key, proposition_key, cardinality,
           subject_id, predicate, epistemic_kind, epistemic_status, retention_status, statement,
           valid_from, valid_to, recorded_from, recorded_to, supersedes_fact_id, mandatory_constraint,
           embedding_space_id, needs_revalidation, is_latest, relation_kind, polarity, record_json,
           canonical_claim_slot_key
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      )

      const insertEvidence = this.#db.prepare(
        `INSERT OR IGNORE INTO evidence_edges (
           tenant_id, edge_id, namespace, parent_type, parent_id, child_type, child_id,
           relation, original_source_id, evidence_family_id, created_at
         ) VALUES (?, ?, ?, 'observation', ?, 'fact', ?, 'supports', ?, ?, ?)`,
      )

      const existingClaimSlotKey = (factId: string): string | null => colNullableString(queryOneRow(
        this.#db,
        `SELECT canonical_claim_slot_key FROM fact_versions
         WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = 1`,
        input.tenant_id, input.namespace, factId,
      )?.['canonical_claim_slot_key'])

      const persistFactRow = (
        row: FactVersionRecord,
        embeddingVector: readonly number[] | undefined,
        canonicalClaimSlotKey: string | null = existingClaimSlotKey(row.fact_id),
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
          row.polarity,
          JSON.stringify(row),
          canonicalClaimSlotKey,
        )
        this.#indexFactClosureWitnessesInTx(row)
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

      const persistFactAlias = (
        row: FactVersionRecord,
        priorRevision: number,
        replacementVector?: readonly number[],
      ): void => {
        persistFactRow(row, replacementVector)
        copyFactVectorsInTx(this.#db, row, priorRevision)
      }

      const loadCurrentFact = (factId: string): FactVersionRecord => {
        const found = queryOneRow(
          this.#db,
          `SELECT record_json FROM fact_versions
           WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND recorded_to IS NULL AND retention_status IN ('active', 'archived')
           ORDER BY revision DESC LIMIT 1`,
          input.tenant_id,
          input.namespace,
          factId,
        )
        if (found === undefined) {
          throw new EmbeddedMemoryError('VERSION_CONFLICT', `Target fact "${factId}" is not current`, { fact_id: factId })
        }
        const fact = parseJsonGuarded(found['record_json'], 'fact_versions.record_json', isFactVersionRecord)
        if (this.#hasRevokedFactClosureInTx(fact)) throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Target fact closure is unavailable')
        return fact
      }

      const reinforceExistingFact = (
        existing: FactVersionRecord,
        entry: (typeof input.actions)[number],
        action: (typeof input.actions)[number]['action'],
        nowIso: string,
        raised?: Pick<FactVersionRecord, 'epistemic_status' | 'epistemic_kind' | 'qualifiers'>,
      ): void => {
        const mergedFamilies = [...new Set([...existing.independent_evidence_families, ...entry.independent_families])].sort()
        const grouped = hasGroupedAssertionRefs(existing.source_refs) || hasGroupedAssertionRefs(action.source_refs)
        let mergedRefs: readonly SourceRef[]
        if (grouped) {
          mergedRefs = mergeAssertionSourceRefs(existing.source_refs, action.source_refs)
        } else {
          const existingRefKeys = new Set(existing.source_refs.map(r => `${r.observation_id}:${String(r.start)}:${String(r.end)}`))
          const addedRefs = action.source_refs.flatMap((ref) => {
            const key = `${ref.observation_id}:${String(ref.start)}:${String(ref.end)}`
            if (existingRefKeys.has(key)) return []
            existingRefKeys.add(key)
            return [{ ...ref, required_for_derivation: undefined }]
          })
          mergedRefs = [...existing.source_refs, ...addedRefs]
        }
        if (raised === undefined && canonicalJson(mergedRefs) === canonicalJson(existing.source_refs)
          && mergedFamilies.length === existing.independent_evidence_families.length) {
          out.push(existing)
          return
        }
        const recordedAt = new Date(Math.max(Date.parse(nowIso), Date.parse(existing.recorded_from) + 1)).toISOString()
        closeFactRevisionInTx(this.#db, existing, recordedAt)
        const newEmbedding = entry.embedding_vector !== undefined && entry.embedding_space_id != null
          ? { embedding_space_id: entry.embedding_space_id, embedding_vector: entry.embedding_vector }
          : undefined
        const reinforced: FactVersionRecord = {
          ...existing,
          ...raised,
          ...newEmbedding,
          revision: existing.revision + 1,
          recorded_from: recordedAt,
          recorded_to: null,
          source_refs: mergedRefs,
          independent_evidence_families: mergedFamilies,
          model_run_id: entry.model_run_id,
        }
        persistFactAlias(reinforced, existing.revision, newEmbedding?.embedding_vector)
        out.push(reinforced)
        this.#appendNamespaceLogInTx({
          tenantId: input.tenant_id,
          namespace: input.namespace,
          eventType: 'fact.reinforced',
          objectType: 'fact',
          objectId: reinforced.fact_id,
          objectRevision: reinforced.revision,
          payload: { slot_key: reinforced.slot_key },
          nowIso: recordedAt,
        })
      }

      const out: FactVersionRecord[] = []
      for (const given of input.actions) {
        const entry = guardFallback ? given : this.#joinClaimSlotInTx(input, given)
        const { action } = entry
        if (entry.new_fact_id !== undefined && this.#isTombstonedInTx(input.tenant_id, entry.new_fact_id)) {
          throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Cannot reuse the ID of a withdrawn fact.')
        }
        const nowIso = input.now_iso
        const validFrom = action.valid_from ?? nowIso

        if (action.kind === 'new') {
          if (entry.on_equivalent_exists === 'create_distinct'
            && ((action.proposition.cardinality !== 'multiple' && entry.new_epistemic_status !== 'hypothesis')
              || entry.new_fact_id === undefined || entry.new_fact_id.trim().length === 0)) {
            throw new EmbeddedMemoryError(
              'VALIDATION_FAILED',
              'A distinct equivalent fact requires a supplied fact ID and multiple cardinality or hypothesis status',
            )
          }
          let initialStatus: FactVersionRecord['epistemic_status'] = entry.new_epistemic_status === 'hypothesis'
            ? 'hypothesis'
            : initialAuthoredFactStatus(action.proposition.epistemic_kind)

          // A claim that names its applicability competes with the current value whatever its trust.
          const competes = claimApplicability(action) !== undefined && entry.new_epistemic_status !== 'hypothesis'

          const findEquivalentFact = (
            statuses: readonly FactVersionRecord['epistemic_status'][],
          ): FactVersionRecord | undefined => {
            if (guardFallback || entry.on_equivalent_exists === 'create_distinct') return undefined
            const statusPh = statuses.map(() => '?').join(', ')
            const row = queryAllRows(
              this.#db,
              `SELECT record_json, valid_from, valid_to FROM fact_versions
               WHERE tenant_id = ? AND namespace = ? AND slot_key = ? AND proposition_key = ?
                 AND recorded_to IS NULL
                 AND epistemic_status IN (${statusPh})
                 AND retention_status IN ('active', 'archived')
               ORDER BY CASE epistemic_status WHEN 'supported' THEN 0 ELSE 1 END, fact_id ASC, revision DESC`,
              input.tenant_id,
              input.namespace,
              entry.slot_key,
              entry.proposition_key,
              ...statuses,
            ).find(r => validIntervalsOverlap(
              colString(r['valid_from']),
              colNullableString(r['valid_to']),
              validFrom,
              action.valid_to,
            ))
            if (row === undefined) return undefined
            const existing = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
            if (this.#hasRevokedFactClosureInTx(existing)) {
              throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Target fact closure is unavailable')
            }
            return existing
          }

          if (initialStatus === 'supported' || competes) {
            const existing = findEquivalentFact(['supported', 'disputed'])
            if (existing !== undefined) {
              if (entry.on_equivalent_exists === 'reject') {
                throw new EmbeddedMemoryError(
                  'SLOT_CONFLICT',
                  `Equivalent ${existing.epistemic_status} proposition already exists in slot "${entry.slot_key}"`,
                  { slot_key: entry.slot_key, existing_fact_id: existing.fact_id, existing_revision: existing.revision },
                )
              }
              reinforceExistingFact(existing, entry, action, nowIso)
              continue
            }
          }

          // A supported claim equal to a hypothesis of its slot raises that row instead of adding a second one.
          if (initialStatus === 'supported' && action.proposition.cardinality === 'single'
            && entry.on_equivalent_exists === undefined) {
            const guess = findEquivalentFact(['hypothesis'])
            if (guess !== undefined) {
              const contested = queryAllRows(
                this.#db,
                `SELECT valid_from, valid_to FROM fact_versions
                 WHERE tenant_id = ? AND namespace = ? AND slot_key = ? AND proposition_key <> ? AND recorded_to IS NULL
                   AND epistemic_status = 'supported' AND retention_status IN ('active', 'archived')`,
                input.tenant_id, input.namespace, entry.slot_key, entry.proposition_key,
              ).some(row => validIntervalsOverlap(
                colString(row['valid_from']), colNullableString(row['valid_to']), validFrom, action.valid_to))
              if (!contested || action.on_conflict === 'record_disputed') {
                reinforceExistingFact(guess, entry, action, nowIso, {
                  epistemic_status: contested ? 'disputed' : 'supported',
                  epistemic_kind: action.proposition.epistemic_kind,
                  qualifiers: raisedTrustQualifiers(guess.qualifiers, action.proposition.qualifiers),
                })
                continue
              }
            }
          }

          if (!guardFallback && action.proposition.cardinality === 'single'
            && (initialStatus === 'supported' || (competes && action.on_conflict === 'record_disputed'))) {
            const activeRows = queryAllRows(
              this.#db,
              `SELECT fact_id, proposition_key, valid_from, valid_to FROM fact_versions
               WHERE tenant_id = ? AND namespace = ? AND slot_key = ?
                 AND recorded_to IS NULL
                 AND epistemic_status = 'supported'
                 AND retention_status IN ('active', 'archived')`,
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

          if (initialStatus === 'hypothesis') {
            const existing = findEquivalentFact(['hypothesis'])
            if (existing !== undefined) {
              if (entry.on_equivalent_exists === 'reject') {
                throw new EmbeddedMemoryError(
                  'SLOT_CONFLICT',
                  `Equivalent ${initialStatus} proposition already exists in slot "${entry.slot_key}"`,
                  { slot_key: entry.slot_key, existing_fact_id: existing.fact_id, existing_revision: existing.revision },
                )
              }
              reinforceExistingFact(existing, entry, action, nowIso)
              continue
            }
          }

          const factId = entry.new_fact_id ?? mintId('fact')
          const row = authoredFactRow(input, entry, action.proposition, {
            factId,
            epistemicStatus: initialStatus,
            validFrom,
            nowIso,
            supersedesFactId: null,
            mandatoryConstraint: action.mandatory_constraint === true,
          })
          persistFactRow(row, entry.embedding_vector, retainClaimSlotKey(input, entry))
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
          reinforceExistingFact(existing, entry, action, nowIso)
        } else if (action.kind === 'update' && action.target_fact_id !== null) {
          const oldRow = loadCurrentFact(action.target_fact_id)
          if (action.expected_target_revision !== undefined && oldRow.revision !== action.expected_target_revision) {
            throw new EmbeddedMemoryError(
              'VERSION_CONFLICT',
              `Revision mismatch on "${oldRow.fact_id}": expected ${String(action.expected_target_revision)}, got ${String(oldRow.revision)}`,
            )
          }
          const enforceSuccessorSlot = entry.enforce_successor_slot === true || entry.closure_source_refs !== undefined
          if (enforceSuccessorSlot
            && (!Number.isFinite(Date.parse(nowIso)) || Date.parse(nowIso) <= Date.parse(oldRow.recorded_from))) {
            throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Update recording time must follow the prior revision')
          }
          closeFactRevisionInTx(this.#db, oldRow, nowIso)

          const revisedPrior = reviseFactEnd(oldRow, action.change_type === 'corrects' ? null : validFrom)
          const closedHistoricalRow: FactVersionRecord = {
            ...oldRow,
            ...revisedPrior,
            closure_source_refs: factClosureSources(oldRow, revisedPrior, entry.closure_source_refs),
            revision: oldRow.revision + 1,
            recorded_from: nowIso,
            recorded_to: null,
            is_latest: false,
            model_run_id: entry.model_run_id,
          }
          persistFactAlias(closedHistoricalRow, oldRow.revision)

          if (enforceSuccessorSlot && action.proposition.cardinality === 'single' && entry.new_epistemic_status !== 'disputed') {
            const conflicts = queryAllRows(
              this.#db,
              `SELECT valid_from, valid_to FROM fact_versions
               WHERE tenant_id = ? AND namespace = ? AND slot_key = ?
                 AND cardinality = 'single' AND recorded_to IS NULL
                 AND epistemic_status = 'supported' AND retention_status IN ('active', 'archived')`,
              input.tenant_id,
              input.namespace,
              entry.slot_key,
            ).some(row => validIntervalsOverlap(
              colString(row['valid_from']), colNullableString(row['valid_to']), validFrom, action.valid_to,
            ))
            if (conflicts) throw new EmbeddedMemoryError('SLOT_CONFLICT', 'Successor overlaps a supported single-value destination')
          }

          const newFactId = entry.new_fact_id ?? mintId('fact')
          const newRow = authoredFactRow(input, entry, action.proposition, {
            factId: newFactId,
            epistemicStatus: entry.new_epistemic_status ?? initialAuthoredFactStatus(action.proposition.epistemic_kind),
            validFrom,
            nowIso,
            supersedesFactId: oldRow.fact_id,
            changeType: action.change_type ?? 'supersedes',
            mandatoryConstraint: action.mandatory_constraint ?? oldRow.mandatory_constraint,
          })
          const canonicalClaimSlotKey = entry.inherit_canonical_claim_slot === true && oldRow.slot_key === entry.slot_key
            ? existingClaimSlotKey(oldRow.fact_id) : retainClaimSlotKey(input, entry)
          persistFactRow(newRow, entry.embedding_vector, canonicalClaimSlotKey)
          // Restoring a decided-against fact brings its sources back with it.
          if (oldRow.qualifiers[LOST_TO_QUALIFIER] !== undefined && newRow.qualifiers[LOST_TO_QUALIFIER] === undefined) {
            reviveDecidedPassagesInTx(this.#db, input.tenant_id, input.namespace, oldRow.source_refs)
          }
          const copied = this.#db.prepare(`
            INSERT INTO fact_controls (tenant_id, namespace, fact_id, paused, pinned, updated_at)
            SELECT tenant_id, namespace, ?, paused, pinned, ? FROM fact_controls
            WHERE tenant_id = ? AND namespace = ? AND fact_id = ?
          `).run(newFactId, nowIso, input.tenant_id, input.namespace, oldRow.fact_id)
          if (copied.changes !== 0) {
            // The same source must become readable again when the person resumes the successor.
            const inherited = new Set(newRow.source_refs.map(ref => ref.observation_id))
            if (oldRow.source_refs.every(ref => inherited.has(ref.observation_id))) {
              this.#db.prepare(`
                UPDATE fact_controls SET paused = 0, updated_at = ?
                WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND paused = 1
              `).run(nowIso, input.tenant_id, input.namespace, oldRow.fact_id)
            }
            this.#db.prepare(`
              UPDATE scope_state SET fact_control_epoch = fact_control_epoch + 1 WHERE tenant_id = ? AND namespace = ?
            `).run(input.tenant_id, input.namespace)
          }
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
          if (action.require_unpinned) {
            const control = queryOneRow(this.#db,
              'SELECT pinned FROM fact_controls WHERE tenant_id = ? AND namespace = ? AND fact_id = ?',
              input.tenant_id, input.namespace, oldRow.fact_id)
            if ((control?.['pinned'] ?? Number(oldRow.mandatory_constraint)) === 1) {
              throw new EmbeddedMemoryError('VERSION_CONFLICT', 'The fact was pinned before the archive committed')
            }
          }
          if (action.expected_target_revision !== undefined && oldRow.revision !== action.expected_target_revision) {
            throw new EmbeddedMemoryError(
              'VERSION_CONFLICT',
              `Revision mismatch on "${oldRow.fact_id}": expected ${String(action.expected_target_revision)}, got ${String(oldRow.revision)}`,
            )
          }
          if (entry.closure_source_refs !== undefined
            && (!Number.isFinite(Date.parse(nowIso)) || Date.parse(nowIso) <= Date.parse(oldRow.recorded_from))) {
            throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Closure recording time must follow the prior revision')
          }
          closeFactRevisionInTx(this.#db, oldRow, nowIso)
          const revised = reviseFactEnd(oldRow, action.valid_from)
          const invalidated: FactVersionRecord = {
            ...oldRow,
            ...revised,
            ...(action.lost_to === undefined ? {} : {
              epistemic_status: 'superseded' as const,
              qualifiers: { ...oldRow.qualifiers, [LOST_TO_QUALIFIER]: action.lost_to },
            }),
            closure_source_refs: factClosureSources(oldRow, revised, entry.closure_source_refs),
            revision: oldRow.revision + 1,
            recorded_from: nowIso,
            recorded_to: null,
            is_latest: false,
            model_run_id: entry.model_run_id,
          }
          persistFactAlias(invalidated, oldRow.revision)
          if (action.lost_to !== undefined) {
            retireDecidedPassagesInTx(this.#db, input.tenant_id, input.namespace, oldRow.source_refs, oldRow.fact_id,
              invalidated.valid_to ?? nowIso)
          }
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

      if (actionKey !== undefined) {
        this.#db.prepare(
          'INSERT INTO retain_action_receipts (tenant_id, namespace, action_key, result_json) VALUES (?, ?, ?, ?)',
        ).run(input.tenant_id, input.namespace, actionKey, JSON.stringify(out.map(({ fact_id, revision }) => ({ fact_id, revision }))))
      }
      return { facts: out }
    })
  }

  // ---------------------------------------------------------------------------
  // MemoryStoragePort: SQLite FTS5 BM25 & Space-Isolated Dense Search
  // ---------------------------------------------------------------------------

  #isCandidateVisibleInTx(
    tenantId: string,
    namespace: string,
    objectKind: 'fact' | 'episode' | 'procedure',
    objectId: string,
    revision: number,
    validTime: ValidTimeFilter,
    recordedCutoffIso: string,
    activeOnly = false,
  ): boolean {
    if (this.#isTombstonedInTx(tenantId, namespace)
      || this.#isTombstonedInTx(tenantId, objectId)
      || this.#isTombstonedInTx(tenantId, versionIdOf(objectKind, objectId, revision))) return false
    if (objectKind === 'fact') {
      const row = queryOneRow(
        this.#db,
        `SELECT retention_status, epistemic_status, valid_from, valid_to, recorded_from, recorded_to, is_latest, record_json
         FROM fact_versions
         WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
        tenantId,
        namespace,
        objectId,
        revision,
      )
      if (row === undefined || colString(row['retention_status']) !== 'active') return false
      const fact = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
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
        if (fact.is_latest === false) return false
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
      ) && this.#projectFactAssertionInTx(fact) !== undefined
    }
    if (objectKind === 'episode') {
      const row = queryOneRow(
        this.#db,
        `SELECT retention_status, created_at FROM episodes
         WHERE tenant_id = ? AND namespace = ? AND episode_id = ? AND revision = ?`,
        tenantId,
        namespace,
        objectId,
        revision,
      )
      if (row === undefined || colString(row['retention_status']) !== 'active') return false
      return Date.parse(colString(row['created_at'])) <= Date.parse(recordedCutoffIso)
    }
    const row = queryOneRow(
      this.#db,
      `SELECT retention_status FROM procedure_versions
       WHERE tenant_id = ? AND namespace = ? AND procedure_id = ? AND revision = ?`,
      tenantId,
      namespace,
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
  async searchBm25(input: StorageBm25SearchInput): Promise<readonly StorageSearchHit[]> {
    this.#assertOpen()
    if (input.namespaces.length === 0 || input.limit <= 0) return []
    const matchExpr = buildSafeFts5MatchQuery(input.query, this.#spec.ftsTokenizer)
    if (matchExpr === null) return []

    const recordedMs = Date.parse(input.recorded_time_cutoff)
    const validMs = input.valid_time.relation === 'at' ? Date.parse(input.valid_time.at_utc ?? input.recorded_time_cutoff) : null
    if (!Number.isFinite(recordedMs) || (validMs !== null && !Number.isFinite(validMs))) return []
    const recordedAt = new Date(recordedMs).toISOString()
    const validAt = validMs === null ? null : new Date(validMs).toISOString()
    const placeholders = sqlPlaceholders(input.namespaces.length)
    const factOnly = input.factCandidates !== undefined
    const valid = input.valid_time
    const rawUpper = valid.relation === 'before' ? valid.to_utc ?? valid.at_utc ?? recordedAt
      : valid.relation === 'between' ? valid.to_utc : undefined
    const rawLower = valid.relation === 'after' ? valid.from_utc ?? valid.at_utc ?? recordedAt
      : valid.relation === 'between' ? valid.from_utc : undefined
    const upperMs = rawUpper !== undefined ? Date.parse(rawUpper) : null
    const lowerMs = rawLower !== undefined ? Date.parse(rawLower) : null
    if ((upperMs !== null && !Number.isFinite(upperMs)) || (lowerMs !== null && !Number.isFinite(lowerMs))) return []
    const upper = upperMs === null ? null : new Date(upperMs).toISOString()
    const lower = lowerMs === null ? null : new Date(lowerMs).toISOString()
    const activeOnly = input.factCandidates === 'active' || input.activeOnly === true
    const activePredicate = activeOnly
      ? "AND f.valid_to IS NULL AND f.recorded_to IS NULL AND f.is_latest = 1 AND f.epistemic_status <> 'superseded'"
      : ''
    const withdrawalPredicate = factOnly
      ? `AND f.needs_revalidation = 0
        ${factReadWithdrawalClause}
        AND NOT EXISTS (
          SELECT 1 FROM tombstones t WHERE t.tenant_id = f.tenant_id
            AND t.target_id IN ('F:' || f.fact_id || ':v' || f.revision, json_extract(f.record_json, '$.source_memcell_id'))
            AND (t.target_id = 'F:' || f.fact_id || ':v' || f.revision OR (
              NOT ${groupedAssertionPredicate} AND t.target_id = json_extract(f.record_json, '$.source_memcell_id')
            ))
        )`
      : `AND NOT EXISTS (
          SELECT 1 FROM tombstones t WHERE t.tenant_id = f.tenant_id AND t.target_id IN (f.fact_id, f.namespace)
        )
        ${groupedAssertionEligibleClause}`
    const rawLimit = factOnly ? input.limit : Math.max(
      input.limit * this.#spec.ftsTokenizer.bm25CandidateMultiplier,
      this.#spec.ftsTokenizer.bm25CandidateFloor,
    )
    // Indexed withdrawals are excluded before the fact limit. Recheck exact source authority on returned rows.
    const rows = this.#db.prepare(
      `SELECT doc_key, namespace, object_kind, object_id, revision, chunk_start, chunk_end,
              -bm25(memory_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, ${String(this.#spec.ftsTokenizer.cjkColumnWeight)}, ${String(this.#spec.ftsTokenizer.codeColumnWeight)}) AS bm25_score
       FROM memory_fts
       WHERE memory_fts MATCH ?
         AND tenant_id = ?
         AND namespace IN (${placeholders})
         ${factOnly ? "AND memory_fts.object_kind = 'fact'" : ''}
         AND (memory_fts.object_kind <> 'fact' OR EXISTS (
           SELECT 1 FROM fact_versions f
           WHERE f.tenant_id = memory_fts.tenant_id AND f.namespace = memory_fts.namespace
             AND f.fact_id = memory_fts.object_id AND f.revision = CAST(memory_fts.revision AS INTEGER)
             AND f.retention_status = 'active' AND f.epistemic_status <> 'invalidated'
             AND f.recorded_from <= ? AND (f.recorded_to IS NULL OR ? < f.recorded_to)
             AND (? IS NULL OR (f.valid_from <= ? AND (f.valid_to IS NULL OR ? < f.valid_to)))
             AND (? IS NULL OR f.valid_from < ?)
             AND (? IS NULL OR f.valid_to IS NULL OR ? < f.valid_to)
             ${withdrawalPredicate}
             ${activePredicate}
         ))
       ORDER BY bm25_score DESC, doc_key ASC
       LIMIT ?`,
    ).iterate(
      matchExpr,
      input.tenant_id,
      ...input.namespaces,
      recordedAt,
      recordedAt,
      validAt,
      validAt,
      validAt,
      upper,
      upper,
      lower,
      lower,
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
    const namespaces = new Set(input.namespaces)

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
          namespace,
          objectKind,
          objectId,
          revision,
          input.valid_time,
          input.recorded_time_cutoff,
          activeOnly,
        )
      ) {
        continue
      }
      const chunkStartRaw = colString(r['chunk_start'])
      const chunkEndRaw = colString(r['chunk_end'])
      const hasChunk = chunkStartRaw.length > 0 && chunkEndRaw.length > 0
      const versionId = versionIdOf(objectKind, objectId, revision)
      if (factOnly && !this.#isReadVersionLiveInTx(
        input.tenant_id, namespaces, versionId, namespace, revision,
        id => this.#hasRevokedReadObservationInTx(input.tenant_id, id),
      )) continue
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

    return takeRanked(factOnly ? scored : scored.sort(byRawScore), input.limit)
  }

  #explicitFactVectorKeys(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    spaceId: string,
    factIds: readonly string[],
    candidateAllowed: (key: AngularVectorKey) => boolean,
  ): readonly AngularVectorKey[] {
    const limit = this.#spec.angularSearch.candidateLimit
    const select = this.#db.prepare(
      `SELECT revision, chunk_index FROM embedding_records INDEXED BY embedding_records_fact_seek_idx
       WHERE tenant_id = ? AND embedding_space_id = ? AND namespace = ? AND object_kind = 'fact' AND object_id = ?
       ORDER BY revision DESC, chunk_index LIMIT ?`,
    )
    const keys: AngularVectorKey[] = []
    const scopes = new Set(namespaces)
    let seeksRemaining = limit
    let keysRemaining = limit
    for (const objectId of new Set(factIds.slice(0, limit))) {
      for (const namespace of scopes) {
        if (seeksRemaining === 0 || keysRemaining === 0) return keys
        seeksRemaining -= 1
        const rows = select.all(tenantId, spaceId, namespace, objectId, keysRemaining)
        keysRemaining -= rows.length
        for (const row of rows) {
          const key: AngularVectorKey = {
            namespace, kind: 'fact', objectId, revision: colNumber(row['revision']), chunkIndex: colNumber(row['chunk_index']),
          }
          if (candidateAllowed(key)) keys.push(key)
        }
      }
    }
    return keys
  }

  /**
   * Rank a bounded authorized candidate pool using exact cosine scores in one embedding space.
   * Explicit fact IDs use bounded indexed key reads. Scope and time filters may leave fewer hits than requested.
   * @param input - Dense vector search parameters.
   * @returns Ranked hits from the candidate pool.
   */
  async searchDense(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query_vector: readonly number[]
    readonly embedding_space_id: string
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly limit: number
    readonly fact_ids?: readonly string[] | undefined
    readonly factCandidates?: 'active' | 'current_revision' | undefined
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly StorageSearchHit[]> {
    this.#assertOpen()
    if (input.namespaces.length === 0 || input.limit <= 0) return []
    if (input.fact_ids?.length === 0) return []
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
          `Query vector dimension ${String(input.query_vector.length)} does not match space `
          + `"${input.embedding_space_id}" (${String(expectedDim)})`,
          { embedding_space_id: input.embedding_space_id, expectedDim, actualDim: input.query_vector.length },
        )
      }
    }

    const activeOnly = input.activeOnly === true || input.factCandidates === 'active'
    const checkedVersions = new Map<string, boolean>()
    const namespaces = new Set(input.namespaces)
    const revokedObservation = (id: string) => this.#hasRevokedReadObservationInTx(input.tenant_id, id)
    const candidateAllowed = (key: AngularVectorKey): boolean => {
      const { kind, objectId, revision, namespace } = key
      if (kind !== 'fact' && kind !== 'episode' && kind !== 'procedure') return false
      const versionKey = JSON.stringify([namespace, kind, objectId, revision])
      const checked = checkedVersions.get(versionKey)
      if (checked !== undefined) return checked
      const visible = this.#isCandidateVisibleInTx(
        input.tenant_id, namespace, kind, objectId, revision, input.valid_time,
        input.recorded_time_cutoff, activeOnly,
      ) && (input.factCandidates === undefined || this.#isReadVersionLiveInTx(
        input.tenant_id, namespaces, versionIdOf(kind, objectId, revision), parseQualifiedNamespace(namespace),
        revision, revokedObservation,
      ))
      checkedVersions.set(versionKey, visible)
      return visible
    }
    const keys = input.fact_ids === undefined
      ? searchAngularCandidates(this.#db, {
        tenantId: input.tenant_id,
        namespaces: input.namespaces,
        spaceId: input.embedding_space_id,
        kinds: input.factCandidates === undefined ? ['fact', 'episode', 'procedure'] : ['fact'],
        queryVector: input.query_vector,
        effort: this.#spec.angularSearch,
        candidateAllowed,
      })
      : this.#explicitFactVectorKeys(input.tenant_id, input.namespaces, input.embedding_space_id, input.fact_ids, candidateAllowed)
    const readVector = this.#db.prepare(
      `SELECT vector_blob, chunk_start, chunk_end FROM embedding_records
       WHERE tenant_id = ? AND object_kind = ? AND object_id = ? AND revision = ? AND chunk_index = ?
         AND embedding_space_id = ? AND namespace = ?`,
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

    for (const key of keys) {
      const { kind: objectKind, objectId, revision } = key
      if (objectKind !== 'fact' && objectKind !== 'episode' && objectKind !== 'procedure') continue
      const row = readVector.get(
        input.tenant_id, objectKind, objectId, revision, key.chunkIndex, input.embedding_space_id, key.namespace,
      )
      if (row === undefined) continue
      const blob = colUint8Array(row['vector_blob'])
      if (blob === null) continue
      const sim = cosineSimilarityBlob(blob, input.query_vector, queryNorm, this.#spec.vectorGuard)
      if (sim === null || sim <= -1) continue
      const chunkStart = row['chunk_start']
      const chunkEnd = row['chunk_end']
      const hasChunk = typeof chunkStart === 'number' && typeof chunkEnd === 'number'
      scored.push({
        memory_version_id: versionIdOf(objectKind, objectId, revision),
        object_id: objectId,
        revision,
        object_kind: objectKind,
        namespace: parseQualifiedNamespace(key.namespace),
        raw_score: sim,
        ...(hasChunk ? { chunk_offset: { start: chunkStart, end: chunkEnd } } : {}),
      })
    }

    return takeRanked(scored.sort(byRawScore), input.limit)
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
      const candidate = parseJsonGuarded(r['record_json'], 'fact_versions.record_json', isFactVersionRecord)
      const vid = versionIdOf('fact', candidate.fact_id, candidate.revision)
      if (!wanted.has(vid) && !wanted.has(candidate.fact_id)) continue
      if (this.#isTombstonedInTx(tenantId, candidate.fact_id)) continue
      if (this.#hasRevokedFactClosureInTx(candidate) || !isFactBitemporallyVisible(candidate, validTime, recordedCutoffIso)) continue
      const f = this.#projectFactAssertionInTx(candidate)
      if (f === undefined) continue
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
    const mcRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM memcells
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND memcell_id IN (${idPh}) AND retention_status = 'active'`,
      tenantId,
      ...namespaces,
      ...rawIds,
    )
    const mmRows = queryAllRows(
      this.#db,
      `SELECT record_json FROM mental_models
       WHERE tenant_id = ? AND namespace IN (${nsPh}) AND model_id IN (${idPh}) AND retention_status = 'active'`,
      tenantId,
      ...namespaces,
      ...rawIds,
    )
    const mentalModels = mmRows.map(row => parseJsonGuarded(row['record_json'], 'mental_models.record_json', isMentalModelRecord))
    const temporalTimelines = mentalModels.filter(model => model.model_kind === 'timeline')
    const rawPassages = passageRows.map(row => parseJsonGuarded(row['record_json'], 'raw_passages.record_json', isRawPassageRecord))
    const memcells = mcRows.map(row => parseJsonGuarded(row['record_json'], 'memcells.record_json', isMemCellRecord))
    const requestedObservations = new Set(candidateVersionIds.flatMap((id) => {
      const [, prefix, observationId, revision] = readVersionIdPattern.exec(id) ?? []
      return prefix === 'O' && revision === '1' && observationId !== undefined ? [observationId] : []
    }))
    const observationIds = [...new Set([
      ...mentalModels.flatMap(model => model.source_observation_ids),
      ...memcells.flatMap(cell => cell.observation_ids),
      ...rawPassages.map(passage => passage.observation_id),
      ...requestedObservations,
    ])]
    const memcellIds = [...new Set(temporalTimelines.flatMap(model => model.source_memcell_ids))]
    const observationRows = observationIds.length === 0 ? [] : queryAllRows(
      this.#db,
      `WITH RECURSIVE roots AS (
         SELECT * FROM observations
         WHERE tenant_id = ? AND namespace IN (SELECT value FROM json_each(?))
           AND observation_id IN (SELECT value FROM json_each(?))
           AND retention_status NOT IN ('tombstoned', 'purged')
       ), lineage(root_id, tenant_id, namespace, observation_id) AS (
         SELECT observation_id, tenant_id, namespace, observation_id FROM roots
         UNION
         SELECT l.root_id, l.tenant_id, l.namespace, o.parent_observation_id
         FROM lineage l JOIN observations o
           ON o.tenant_id = l.tenant_id AND o.namespace = l.namespace AND o.observation_id = l.observation_id
         WHERE o.parent_observation_id IS NOT NULL
       )
       SELECT r.* FROM roots r WHERE r.observation_id NOT IN (
         SELECT l.root_id FROM lineage l
         LEFT JOIN observations o
           ON o.tenant_id = l.tenant_id AND o.namespace = l.namespace AND o.observation_id = l.observation_id
         WHERE (
           o.observation_id IS NULL OR o.retention_status IN ('tombstoned', 'purged')
           OR EXISTS (
             SELECT 1 FROM tombstones t WHERE t.tenant_id = l.tenant_id AND t.target_id IN (
               o.namespace, o.observation_id, 'O:' || o.observation_id || ':v1', o.original_source_id
             ) AND (
               (t.target_type = 'scope' AND t.target_id = o.namespace)
               OR (t.target_type = 'observation' AND t.target_id IN (
                 o.observation_id, 'O:' || o.observation_id || ':v1', o.original_source_id
               ))
             )
           )
         )
       )`,
      tenantId, JSON.stringify(namespaces), JSON.stringify(observationIds),
    )
    const observations = observationRows.map(row => ({ record: this.#mapObservationRow(row), active: row['retention_status'] === 'active' }))
    const passages = getMemCellsByIdsInTx(
      this.#db, (tid, id) => this.#isTombstonedInTx(tid, id), tenantId, namespaces, memcellIds, recordedCutoffIso, false,
    )
    const observationById = new Map(observations.map(({ record }) => [record.observation_id, record]))
    const passageById = new Map(passages.map(passage => [passage.memcell_id, passage]))
    const citations = createObservationCitationResolver(tenantId, recordedCutoffIso, id => observationById.get(id))
    for (const { record, active } of observations) {
      if (!active || !requestedObservations.has(record.observation_id)) continue
      const candidate = citations.observation(record.namespace, record.observation_id, validTime)
      if (candidate !== undefined) out.set(candidate.memory_version_id, candidate)
    }
    for (const p of rawPassages) {
      const vid = `L0:${p.passage_id}:v1`
      if (!wanted.has(vid) && !wanted.has(p.passage_id)) continue
      if (this.#isTombstonedInTx(tenantId, p.passage_id) || this.#isTombstonedInTx(tenantId, p.observation_id)) continue
      if (this.#isTombstonedInTx(tenantId, p.namespace)) continue
      const event = p.event_time ?? p.recorded_at
      if (!isPassageBitemporallyVisible(event, event, p.recorded_at, validTime, recordedCutoffIso)) continue
      const identity = observationById.get(p.observation_id)?.metadata['speaker_identity_kind']
      out.set(vid, {
        ...rawPassageCandidate(p, identity),
        ...citations.passage(p),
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
      out.set(vid, trajectoryCandidate(t, unrankedScores()))
    }

    // v3 MemCells (`MC:<memcell_id>:v1`).
    for (const mc of memcells) {
      const vid = `MC:${mc.memcell_id}:v1`
      if (!wanted.has(vid) && !wanted.has(mc.memcell_id)) continue
      if (this.#isTombstonedInTx(tenantId, mc.memcell_id)) continue
      if (mc.observation_ids.some(oid => this.#isTombstonedInTx(tenantId, oid))) continue
      if (this.#isTombstonedInTx(tenantId, mc.namespace)) continue
      const start = mc.time_start ?? mc.created_at
      if (!isPassageBitemporallyVisible(start, mc.time_end ?? start, mc.created_at, validTime, recordedCutoffIso)) continue
      out.set(vid, memcellCandidate(
        mc, citations.whole(mc.namespace, mc.observation_ids, mc.fragment_index === undefined), unrankedScores(),
      ))
    }

    // v3 Mental Models (`MM:<model_id>:v1`).
    for (const mm of mentalModels) {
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
      if (mm.model_kind === 'timeline' && !timelineSourcesFit(
        mm, observationById, passageById, validTime, recordedCutoffIso,
      )) continue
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
        ...citations.whole(mm.namespace, mm.source_observation_ids, false),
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
        source_fact_ids: mm.source_fact_ids,
        title: mm.title,
      })
    }

    return out
  }

  #readFactAssertionInTx(record: unknown): readonly FactVersionRecord[] {
    const fact = this.#projectFactAssertionInTx(parseJsonGuarded(record, 'fact_versions.record_json', isFactVersionRecord))
    return fact === undefined ? [] : [fact]
  }

  #projectFactAssertionInTx(fact: FactVersionRecord): FactVersionRecord | undefined {
    if (!hasGroupedAssertionRefs(fact.source_refs)) return fact
    if (this.#isTombstonedInTx(fact.tenant_id, fact.namespace) || this.#hasRevokedFactClosureInTx(fact)) return undefined
    const row = queryOneRow(this.#db, `
      SELECT ${groupedAssertionWithdrawalOrdinals} AS revoked FROM fact_versions f
      WHERE f.tenant_id = ? AND f.namespace = ? AND f.fact_id = ? AND f.revision = ?`,
    fact.tenant_id, fact.namespace, fact.fact_id, fact.revision)
    if (row === undefined) return undefined
    const ordinals = new Set(parseJsonNumberArray(row['revoked'], 'withdrawn assertion source ordinals'))
    const revokedRefs = new Set(fact.source_refs.filter((_ref, index) => ordinals.has(index)))
    const support = selectSufficientAssertionRefs(fact.source_refs, ref => revokedRefs.has(ref))
    return support.sourceRefs.length === 0 ? undefined : withAssertionRefs(fact, support.sourceRefs)
  }

  #hasRevokedFactClosureInTx(fact: FactVersionRecord): boolean {
    return fact.closure_source_refs?.some(ref => !this.#isClosureSourceLiveInTx(fact.tenant_id, fact.namespace, ref)) === true
  }

  #isClosureSourceLiveInTx(tenantId: string, namespace: QualifiedNamespace, ref: SourceRef): boolean {
    return this.#isFactSourceLiveInTx(tenantId, namespace, ref, false)
  }

  #isFactSourceLiveInTx(tenantId: string, namespace: QualifiedNamespace, ref: SourceRef, allowEmpty: boolean): boolean {
    if (factClosureSourceRevoked(ref, id => this.#isFactSourceTombstonedInTx(tenantId, namespace, id))
      || this.#closureObservationChainInTx(tenantId, namespace, ref.observation_id) === null) return false
    const observation = queryOneRow(
      this.#db,
      `SELECT content, content_sha256, original_source_id FROM observations WHERE tenant_id = ? AND namespace = ?
       AND observation_id = ? AND retention_status IN ('active', 'archived')`,
      tenantId, namespace, ref.observation_id,
    )
    if (observation?.['content_sha256'] !== ref.source_content_hash) return false
    const content = observation['content']
    const empty = allowEmpty && (content === null || content === '') && ref.start === 0 && ref.end === 0
    const textSpan = typeof content === 'string' && Number.isSafeInteger(ref.start) && Number.isSafeInteger(ref.end)
      && ref.start >= 0 && ref.end > ref.start && ref.end <= Array.from(content).length
    return (empty || textSpan)
      && (ref.original_source_id === undefined || observation['original_source_id'] === ref.original_source_id)
      && (ref.passage_id === undefined || queryOneRow(
        this.#db,
        `SELECT 1 AS found FROM raw_passages WHERE tenant_id = ? AND namespace = ?
         AND passage_id = ? AND observation_id = ? AND retention_status = 'active'
         AND start_code_point <= ? AND end_code_point >= ?`,
        tenantId, namespace, ref.passage_id, ref.observation_id, ref.start, ref.end,
      ) !== undefined)
  }

  #closureObservationChainInTx(tenantId: string, namespace: QualifiedNamespace, leaf: string): readonly string[] | null {
    const visited = new Set<string>()
    const sourceIds = new Set<string>()
    let observationId: string | null = leaf
    while (observationId !== null) {
      if (visited.has(observationId) || this.#isFactSourceTombstonedInTx(tenantId, namespace, observationId)) return null
      visited.add(observationId)
      const row = queryOneRow(this.#db,
        `SELECT parent_observation_id, original_source_id FROM observations
         WHERE tenant_id = ? AND namespace = ? AND observation_id = ? AND retention_status IN ('active', 'archived')`,
        tenantId, namespace, observationId)
      if (row === undefined || this.#isFactSourceTombstonedInTx(tenantId, namespace, colString(row['original_source_id']))) return null
      sourceIds.add(observationId)
      sourceIds.add(colString(row['original_source_id']))
      observationId = colNullableString(row['parent_observation_id'])
    }
    return this.#isFactSourceTombstonedInTx(tenantId, namespace, namespace) ? null : [...sourceIds]
  }

  #isFactSourceTombstonedInTx(tenantId: string, namespace: QualifiedNamespace, targetId: string): boolean {
    const rawId = extractRawObjectId(targetId)
    return queryOneRow(this.#db, `
      SELECT 1 FROM tombstones WHERE tenant_id = ? AND namespace = ? AND target_id IN (?, ?)
      UNION ALL SELECT 1 FROM layer0_tombstones WHERE tenant_id = ? AND namespace = ? AND target_id IN (?, ?)
      LIMIT 1`,
    tenantId, namespace, targetId, rawId, tenantId, namespace, targetId, rawId) !== undefined
  }

  #isReadVersionLiveInTx(
    tenantId: string,
    namespaces: ReadonlySet<string>,
    versionId: string,
    expectedNamespace: QualifiedNamespace | undefined,
    expectedRevision: number | undefined,
    revokedObservation: (id: string) => boolean,
  ): boolean {
    const v9Live = checkV9ReadVersionLiveInTx(this.#db, tenantId, namespaces, versionId, expectedNamespace)
    if (v9Live !== undefined) return v9Live
    const [, kind, objectId, revisionText] = readVersionIdPattern.exec(versionId) ?? []
    if (objectId === undefined) return false
    const revision = Number(revisionText)
    if (!Number.isSafeInteger(revision)) return false

    const tables = {
      F: { table: 'fact_versions', key: 'fact_id', revisioned: true, fields: ', epistemic_status, needs_revalidation, record_json' },
      E: { table: 'episodes', key: 'episode_id', revisioned: true, fields: ', record_json' },
      P: { table: 'procedure_versions', key: 'procedure_id', revisioned: true, fields: '' },
      O: { table: 'observations', key: 'observation_id', revisioned: false, fields: '' },
      L0: { table: 'raw_passages', key: 'passage_id', revisioned: false, fields: ', observation_id' },
      T: { table: 'trajectories', key: 'trajectory_id', revisioned: false, fields: ', record_json' },
      MC: { table: 'memcells', key: 'memcell_id', revisioned: false, fields: ', record_json' },
      MM: { table: 'mental_models', key: 'model_id', revisioned: false, fields: ', version, record_json' },
    } as const
    if (kind !== 'F' && kind !== 'E' && kind !== 'P' && kind !== 'O'
      && kind !== 'L0' && kind !== 'T' && kind !== 'MC' && kind !== 'MM') return false
    const { table, key, revisioned, fields } = tables[kind]
    if (!revisioned && revision !== 1) return false
    const row = queryOneRow(
      this.#db,
      `SELECT namespace, retention_status${fields} FROM ${table}
       WHERE tenant_id = ? AND ${key} = ?${revisioned ? ' AND revision = ?' : ''}`,
      tenantId,
      objectId,
      ...(revisioned ? [revision] : []),
    )
    if (row === undefined || row['retention_status'] !== 'active') return false
    const namespace = colString(row['namespace'])
    if (!namespaces.has(namespace) || (expectedNamespace !== undefined && expectedNamespace !== namespace)) return false
    if (expectedRevision !== undefined && expectedRevision !== (kind === 'MM' ? colNumber(row['version'], 0) : revision)) return false

    const revoked = (id: string) => this.#isTombstonedInTx(tenantId, id)
    if (revoked(versionId) || revoked(namespace)) return false
    const revokedRef = (ref: SourceRef) =>
      revokedObservation(ref.observation_id)
      || (ref.original_source_id !== undefined && revoked(ref.original_source_id))
      || (ref.passage_id !== undefined && revoked(ref.passage_id))

    const revokedCell = (id: string) => {
      if (revoked(id)) return true
      const source = queryOneRow(this.#db, 'SELECT record_json FROM memcells WHERE tenant_id = ? AND memcell_id = ?', tenantId, id)
      if (source === undefined) return false
      const cell = parseJsonGuarded(source['record_json'], 'memcells.record_json', isMemCellRecord)
      return cell.observation_ids.some(revokedObservation)
    }

    switch (kind) {
      case 'F': {
        if (row['epistemic_status'] === 'invalidated' || row['needs_revalidation'] === 1) return false
        const fact = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
        if (hasGroupedAssertionRefs(fact.source_refs)) return this.#projectFactAssertionInTx(fact) !== undefined
        return !fact.source_refs.some(revokedRef)
          && !this.#hasRevokedFactClosureInTx(fact)
          && (fact.source_memcell_id == null || !revokedCell(fact.source_memcell_id))
      }
      case 'E': {
        const episode = parseJsonGuarded(row['record_json'], 'episodes.record_json', isEpisodeRecord)
        return !episode.observation_ids.some(revokedObservation)
          && !episode.summary_claims.some(claim => claim.source_refs.some(revokedRef))
      }
      case 'O':
        return !revokedObservation(objectId)
      case 'L0':
        return !revokedObservation(colString(row['observation_id']))
      case 'T': {
        const trajectory = parseJsonGuarded(row['record_json'], 'trajectories.record_json', isTrajectoryRecord)
        return !revokedObservation(trajectory.observation_id)
          && (trajectory.episode_id === null || !revoked(trajectory.episode_id))
          && !trajectory.source_refs.some(revokedRef)
      }
      case 'MC': {
        const cell = parseJsonGuarded(row['record_json'], 'memcells.record_json', isMemCellRecord)
        return !cell.observation_ids.some(revokedObservation)
      }
      case 'MM': {
        const model = parseJsonGuarded(row['record_json'], 'mental_models.record_json', isMentalModelRecord)
        return !model.source_observation_ids.some(revokedObservation)
          && !model.source_fact_ids.some(revoked)
          && !model.source_memcell_ids.some(revokedCell)
      }
      case 'P':
        return true
    }
  }

  #hasRevokedReadObservationInTx(tenantId: string, observationId: string): boolean {
    const visited = new Set<string>()
    let id: string | null = observationId
    while (id !== null && !visited.has(id)) {
      visited.add(id)
      if (this.#isTombstonedInTx(tenantId, id)) return true
      const row = queryOneRow(
        this.#db,
        `SELECT parent_observation_id, original_source_id, namespace, retention_status
         FROM observations WHERE tenant_id = ? AND observation_id = ?`,
        tenantId,
        id,
      )
      if (row === undefined) return false
      if (row['retention_status'] === 'tombstoned' || row['retention_status'] === 'purged'
        || this.#isTombstonedInTx(tenantId, colString(row['original_source_id']))
        || this.#isTombstonedInTx(tenantId, colString(row['namespace']))) return true
      id = colNullableString(row['parent_observation_id'])
    }
    return false
  }

  /**
   * Check read barriers and validate the exact proposed versions, scopes, and source revocations in the receipt transaction.
   * @param input - Authorized scopes and proposed exposure.
   * @returns Durable receipt with presented versions and removals.
   */
  async finalizeReadLinearization(input: ReadFinalizationInput): Promise<ExposureReceipt> {
    this.#assertOpen()
    if (input.namespaces.length === 0) {
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Read finalization requires at least one authorized namespace')
    }
    if (!input.namespaces.includes(input.reader.namespace)) {
      throw new EmbeddedMemoryError('FORBIDDEN', 'Primary Context Pack namespace is outside the authorized scopes')
    }
    return this.runInTransaction(() => {
      const sortedNamespaces = [...new Set(input.namespaces)].sort()
      const nsSet = new Set<string>(sortedNamespaces)
      const scopeEpochs: Record<string, number> = {}
      const logPositions: Record<string, number> = {}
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
        logPositions[ns] = scope.next_log_position
      }

      const fallback = input.complete_presentation?.fallback_presented_ids ?? []
      const requiredRevisions = input.complete_presentation?.mental_model_revisions ?? {}
      const observationRevocations = new Map<string, boolean>()
      const revokedObservation = (id: string): boolean => {
        const cached = observationRevocations.get(id)
        if (cached !== undefined) return cached
        const revoked = this.#hasRevokedReadObservationInTx(input.tenant_id, id)
        observationRevocations.set(id, revoked)
        return revoked
      }
      const retrieved = new Set(input.retrieved_ids)
      const removed: string[] = []
      const liveIds = new Set<string>()
      for (const id of new Set([...input.presented_ids, ...fallback])) {
        const revision = input.candidate_revisions?.[id]
        const required = requiredRevisions[id]
        const namespace = input.candidate_namespaces?.[id]
        const expectedPosition = input.proof_candidate_log_positions?.[id]
        if (retrieved.has(id)
          && (required === undefined || revision === undefined || required === revision)
          && (expectedPosition === undefined || (namespace !== undefined && logPositions[namespace] === expectedPosition))
          && this.#isReadVersionLiveInTx(
            input.tenant_id,
            nsSet,
            id,
            namespace,
            required ?? revision,
            revokedObservation,
          )) {
          liveIds.add(id)
        } else {
          removed.push(id)
        }
      }

      const primaryLive = Object.keys(requiredRevisions).every(id => liveIds.has(id))
      const presented = (primaryLive ? input.presented_ids : fallback).filter(id => liveIds.has(id))
      const readerEvidence = input.resolve_reader_evidence?.(presented)
      const shown = readerEvidence?.reader_presented_ids ?? presented
      if (readerEvidence !== undefined && ![
        ...shown, ...readerEvidence.supporting_navigation_ids,
        ...readerEvidence.presented_source_groups.flatMap(group => [group.anchor_memory_version_id, ...group.member_memory_version_ids]),
      ].every(id => liveIds.has(id))) {
        throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Reader evidence must belong to the admitted versions')
      }

      const outReceipt: ExposureReceipt = {
        exposure_receipt_id: mintId('exp'),
        query_id: input.query_id,
        context_pack_id: input.context_pack_id,
        linearized_at: input.now_iso,
        scope_epochs: scopeEpochs,
        retrieved_ids: [...input.retrieved_ids],
        presented_ids: shown,
        reader_presented_ids: readerEvidence?.reader_presented_ids ?? input.resolve_reader_presented_ids?.(presented),
        reader_evidence: readerEvidence,
        removed_at_gate_ids: removed,
      }

      const inserted = this.#db
        .prepare(
          `INSERT INTO retrieval_runs (tenant_id, query_id, context_pack_id, linearized_at, scope_epochs_json, receipt_json)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, query_id, context_pack_id) DO NOTHING`,
        )
        .run(
          input.tenant_id,
          input.query_id,
          input.context_pack_id,
          input.now_iso,
          JSON.stringify(scopeEpochs),
          JSON.stringify({ ...outReceipt, reader: input.reader }),
        )
      if (Number(inserted.changes) === 0) {
        throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Context Pack ID is already in use for this query')
      }

      const keptSet = new Set(shown)
      const removedSet = new Set(removed)
      const insertExp = this.#db.prepare(
        `INSERT INTO memory_exposures (
           tenant_id, query_id, context_pack_id, memory_version_id, retrieved, presented, used, beneficial, removed_reason
         ) VALUES (?, ?, ?, ?, 1, ?, NULL, NULL, ?)
         ON CONFLICT (tenant_id, query_id, context_pack_id, memory_version_id)
         DO UPDATE SET presented = excluded.presented, removed_reason = excluded.removed_reason`,
      )
      for (const vid of retrieved) {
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
   * Retrieve a Context Pack receipt recorded for the authenticated reader and readable scopes.
   * @param input - Tenant, query and pack identifiers, reader identity, and currently readable namespaces.
   * @returns Exposure receipt or null when absent, unbound, or inaccessible.
   */
  async getExposureReceipt(input: {
    readonly tenant_id: string
    readonly query_id: string
    readonly context_pack_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly reader: ExposureReceiptReader
  }): Promise<ExposureReceipt | null> {
    this.#assertOpen()
    const row = queryOneRow(
      this.#db,
      `SELECT json_remove(receipt_json, '$.reader') AS receipt_json FROM retrieval_runs
       WHERE tenant_id = ? AND query_id = ? AND context_pack_id = ?
         AND json_extract(receipt_json, '$.reader.principal_id') = ?
         AND json_extract(receipt_json, '$.reader.actor_type') = ?
         AND json_extract(receipt_json, '$.reader.namespace') = ?
         AND NOT EXISTS (
           SELECT 1 FROM json_each(scope_epochs_json) scope
           WHERE scope.key NOT IN (SELECT value FROM json_each(?))
         )`,
      input.tenant_id,
      input.query_id,
      input.context_pack_id,
      input.reader.principal_id,
      input.reader.actor_type,
      input.reader.namespace,
      JSON.stringify(input.namespaces),
    )
    return row === undefined ? null : parseJsonGuarded(row['receipt_json'], 'retrieval_runs.receipt_json', isExposureReceipt)
  }

  // ---------------------------------------------------------------------------
  // MemoryStoragePort: Graph Relations & Procedures
  // ---------------------------------------------------------------------------

  #edgeHasTombstonedSource(
    edge: GraphRelationEdge,
    deleted = (id: string) => this.#isTombstonedInTx(edge.tenant_id, id),
  ): boolean {
    return deleted(edge.namespace) || deleted(edge.source_id) || deleted(edge.target_id)
      || (edge.fact_id !== undefined && deleted(edge.fact_id))
      || edge.source_refs.some(ref =>
        deleted(ref.observation_id)
        || (ref.original_source_id !== undefined && deleted(ref.original_source_id))
        || (ref.passage_id !== undefined && deleted(ref.passage_id)))
  }

  #edgeHasUnknownLegacySource(edge: GraphRelationEdge): boolean {
    return edge.label === undefined && edge.source_refs.length === 0 && /^edge_[0-9a-f]{18}$/u.test(edge.edge_id)
  }

  /**
   * Insert a knowledge-graph relation edge, preserving its existing validity when retried.
   * @param edge - Relation edge record.
   * @param fence - Optional expected scope epoch and ACL version, checked before insertion.
   * @returns Resolves after durable commit.
   */
  async saveGraphEdge(edge: GraphRelationEdge, fence?: RetainScopeFence): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      this.#assertRetainScopeInTx(edge.tenant_id, edge.namespace, fence)
      if (this.#edgeHasTombstonedSource(edge)) {
        throw new EmbeddedMemoryError('SOURCE_REVOKED', 'Graph edge refers to a deleted scope or source')
      }
      if (edge.fact_id !== undefined && queryOneRow(this.#db,
        `SELECT 1 FROM fact_versions WHERE tenant_id = ? AND namespace = ? AND fact_id = ?
           AND recorded_to IS NULL AND retention_status = 'active'`, edge.tenant_id, edge.namespace, edge.fact_id) === undefined) {
        throw new EmbeddedMemoryError('NOT_FOUND', 'The edge fact is absent from its scope')
      }
      this.#db
        .prepare(
          `INSERT INTO relation_edges (
             tenant_id, edge_id, namespace, source_id, target_id, relation, epistemic_status,
             retention_status, valid_from, valid_to, recorded_from, recorded_to, weight, edge_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, edge_id) DO NOTHING`,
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
   * Record the first invalidation of the exact edge while preserving its original validity interval.
   * @param input - Tenant, authorized namespaces, edge identifier, and both invalidation timestamps.
   * @returns Whether a live edge was found.
   */
  async invalidateGraphEdge(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly edge_id: string
    readonly invalidated_at: string
    readonly recorded_at: string
  }): Promise<boolean> {
    if (input.namespaces.length === 0) return false
    return this.runInTransaction(() => {
      const row = queryOneRow(
        this.#db,
        `SELECT edge_json FROM relation_edges
         WHERE tenant_id = ? AND edge_id = ? AND namespace IN (${sqlPlaceholders(input.namespaces.length)})
           AND retention_status = 'active'`,
        input.tenant_id,
        input.edge_id,
        ...input.namespaces,
      )
      if (row === undefined) return false
      const edge = parseJsonGuarded(row['edge_json'], 'relation_edges.edge_json', isGraphRelationEdge)
      if (this.#edgeHasTombstonedSource(edge) || this.#edgeHasUnknownLegacySource(edge)) return false
      if (edge.invalidation_recorded_at === undefined) {
        this.#db.prepare('UPDATE relation_edges SET edge_json = ? WHERE tenant_id = ? AND edge_id = ?').run(
          JSON.stringify({ ...edge, invalidated_at: input.invalidated_at, invalidation_recorded_at: input.recorded_at }),
          input.tenant_id,
          input.edge_id,
        )
      }
      return true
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
    readonly include_history?: boolean | undefined
  }): Promise<readonly GraphRelationEdge[]> {
    this.#assertOpen()
    if (input.namespaces.length === 0) return []
    if (input.valid_time.relation !== 'any' && input.valid_time.relation !== 'at') {
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Graph reads require the current time or a single as-of time')
    }
    const placeholders = sqlPlaceholders(input.namespaces.length)
    const rows = queryAllRows(
      this.#db,
      `SELECT edge_json FROM relation_edges
       WHERE tenant_id = ? AND namespace IN (${placeholders}) AND retention_status = 'active'`,
      input.tenant_id,
      ...input.namespaces,
    )
    const tauR = Date.parse(input.recorded_time_cutoff)
    const validAt = input.valid_time.relation === 'at' ? input.valid_time.at_utc : undefined
    const tauV = Date.parse(validAt ?? input.recorded_time_cutoff)
    if (!Number.isFinite(tauR) || !Number.isFinite(tauV)) return []
    const out: GraphRelationEdge[] = []
    for (const r of rows) {
      const edge = parseJsonGuarded(r['edge_json'], 'relation_edges.edge_json', isGraphRelationEdge)
      if (this.#edgeHasTombstonedSource(edge) || this.#edgeHasUnknownLegacySource(edge)) continue
      if (input.include_history !== true && !(
        (edge.valid_from === null || Date.parse(edge.valid_from) <= tauV) && (edge.valid_to === null || tauV < Date.parse(edge.valid_to))
      )) continue
      const invalidationKnown = edge.invalidation_recorded_at !== undefined && Date.parse(edge.invalidation_recorded_at) <= tauR
      if (input.include_history !== true && invalidationKnown) {
        if (input.activeOnly === true || (edge.invalidated_at !== undefined && Date.parse(edge.invalidated_at) <= tauV)) continue
      }
      if (
        input.include_history !== true && input.activeOnly === true
        && (edge.valid_to !== null
          || edge.epistemic_status === 'superseded'
          || edge.epistemic_status === 'invalidated')
      ) {
        continue
      }
      const rStart = Date.parse(edge.recorded_from)
      const rEnd = edge.recorded_to === null ? Number.POSITIVE_INFINITY : Date.parse(edge.recorded_to)
      if (!(rStart <= tauR && (input.include_history === true || tauR < rEnd))) continue
      out.push(edge)
    }
    return out
  }

  /**
   * Read one page of authorized authored edges or V9 endpoint pairs for the entity graph.
   * @param input - Scope, time, and paging parameters. Offsets count candidate rows, including withdrawals.
   * @returns Visible rows and the timestamp of the next candidate, for stable sorting of recording-time ties.
   */
  async listGraphEdgePage(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly source: 'authored' | 'incidence'
    readonly recorded_time_cutoff: string
    readonly valid_at: string | undefined
    readonly entity: string | undefined
    readonly limit: number
    readonly offset: number
  }): Promise<{
    readonly rows: readonly (GraphRelationEdge | {
      readonly namespace: QualifiedNamespace
      readonly fact_id: string
      readonly source_id: string
      readonly target_id: string
      readonly relation_label: string
      readonly valid_from: string
      readonly valid_to: string | null
      readonly recorded_from: string
    })[]
    readonly nextRecordedAt: string | undefined
  }> {
    this.#assertOpen()
    if (input.namespaces.length === 0 || input.limit <= 0) return { rows: [], nextRecordedAt: undefined }
    const scopes = sqlPlaceholders(input.namespaces.length)
    const lookahead = Math.min(Number.MAX_SAFE_INTEGER, input.limit + 1)
    if (input.source === 'authored') {
      const entity = input.entity || null
      const candidates = queryAllRows(
        this.#db,
        `WITH candidates AS MATERIALIZED (
           SELECT rowid AS edge_row, unixepoch(recorded_from, 'subsec') AS recorded_time, edge_id
           FROM relation_edges
           WHERE tenant_id = ? AND namespace IN (${scopes}) AND retention_status = 'active'
             AND unixepoch(recorded_from, 'subsec') <= unixepoch(?, 'subsec')
             AND (? IS NULL OR orsus_graph_lower_v1(source_id) = ? OR orsus_graph_lower_v1(target_id) = ?)
           ORDER BY recorded_time DESC, edge_id
           LIMIT ? OFFSET ?
         )
         SELECT e.edge_json, e.recorded_from FROM candidates c JOIN relation_edges e ON e.rowid = c.edge_row
         ORDER BY c.recorded_time DESC, c.edge_id`,
        input.tenant_id, ...input.namespaces, input.recorded_time_cutoff,
        entity, entity, entity, lookahead, input.offset,
      )
      const tombstone = this.#db.prepare(
        `SELECT 1 FROM tombstones WHERE tenant_id = ? AND target_id IN (?, ?)
         UNION ALL SELECT 1 FROM layer0_tombstones WHERE tenant_id = ? AND target_id IN (?, ?)
         UNION ALL SELECT 1 FROM v3_tombstones WHERE tenant_id = ? AND target_id IN (?, ?)
         LIMIT 1`,
      )
      const deleted = (id: string) => {
        const args = [input.tenant_id, id, extractRawObjectId(id)]
        return tombstone.get(...args, ...args, ...args) !== undefined
      }
      const rows: GraphRelationEdge[] = []
      for (const row of candidates.slice(0, input.limit)) {
        const edge = parseJsonGuarded(row['edge_json'], 'relation_edges.edge_json', isGraphRelationEdge)
        if (edge.tenant_id !== input.tenant_id || !input.namespaces.includes(edge.namespace)) continue
        if (this.#edgeHasUnknownLegacySource(edge) || this.#edgeHasTombstonedSource(edge, deleted)) continue
        rows.push(edge)
      }
      const next = candidates[input.limit]
      return { rows, nextRecordedAt: next && colString(next['recorded_from']) }
    }
    const entity = input.entity?.normalize('NFC').replace(/\s+/gu, ' ').trim() || null
    const candidates = queryAllRows(
      this.#db,
      `WITH bounds AS (SELECT unixepoch(?, 'subsec') AS cutoff, unixepoch(?, 'subsec') AS valid_at, ? AS entity),
       candidates AS MATERIALIZED (
         SELECT f.rowid AS fact_row, s.rowid AS source_row, d.rowid AS target_row,
                s.entity_display AS source_id, d.entity_display AS target_id, s.relation_label,
                unixepoch(f.recorded_from, 'subsec') AS recorded_time
         FROM fact_versions f
         JOIN memory_entity_incidences s ON s.tenant_id = f.tenant_id AND s.namespace = f.namespace
           AND s.fact_id = f.fact_id AND s.revision = f.revision AND s.endpoint_role = 'source'
         JOIN memory_entity_incidences d ON d.tenant_id = s.tenant_id AND d.namespace = s.namespace
           AND d.fact_version_id = s.fact_version_id AND d.fact_id = s.fact_id AND d.revision = s.revision
           AND d.relation_label = s.relation_label AND d.endpoint_role = 'target'
         CROSS JOIN bounds
         WHERE f.tenant_id = ? AND f.namespace IN (${scopes}) AND f.needs_revalidation = 0
           AND f.retention_status = 'active' AND s.retention_status = 'active' AND d.retention_status = 'active'
           AND (entity IS NULL OR s.entity_norm = entity OR d.entity_norm = entity)
           AND unixepoch(f.recorded_from, 'subsec') <= cutoff AND (f.recorded_to IS NULL OR cutoff < unixepoch(f.recorded_to, 'subsec'))
           AND unixepoch(s.recorded_from, 'subsec') <= cutoff AND (s.recorded_to IS NULL OR cutoff < unixepoch(s.recorded_to, 'subsec'))
           AND unixepoch(d.recorded_from, 'subsec') <= cutoff AND (d.recorded_to IS NULL OR cutoff < unixepoch(d.recorded_to, 'subsec'))
           AND CASE WHEN valid_at IS NULL THEN
             f.valid_to IS NULL AND s.valid_to IS NULL AND d.valid_to IS NULL
             AND f.epistemic_status NOT IN ('superseded', 'invalidated') AND f.is_latest = 1
           ELSE unixepoch(f.valid_from, 'subsec') <= valid_at AND (f.valid_to IS NULL OR valid_at < unixepoch(f.valid_to, 'subsec'))
             AND unixepoch(s.valid_from, 'subsec') <= valid_at AND (s.valid_to IS NULL OR valid_at < unixepoch(s.valid_to, 'subsec'))
             AND unixepoch(d.valid_from, 'subsec') <= valid_at AND (d.valid_to IS NULL OR valid_at < unixepoch(d.valid_to, 'subsec')) END
         ORDER BY recorded_time DESC, source_row, target_row
         LIMIT ? OFFSET ?
       )
       SELECT f.namespace, f.fact_id, f.valid_from, f.valid_to, f.recorded_from, c.source_id, c.target_id, c.relation_label,
              (1 ${factReadWithdrawalClause}) AS visible
       FROM candidates c JOIN fact_versions f ON f.rowid = c.fact_row
       ORDER BY c.recorded_time DESC, c.source_row, c.target_row`,
      input.recorded_time_cutoff, input.valid_at ?? null, entity, input.tenant_id, ...input.namespaces, lookahead, input.offset,
    )
    const next = candidates[input.limit]
    const rows = candidates.slice(0, input.limit).filter(r => colNumber(r['visible'], 0) === 1).map(r => ({
      namespace: parseQualifiedNamespace(r['namespace']),
      fact_id: colString(r['fact_id']),
      source_id: colString(r['source_id']),
      target_id: colString(r['target_id']),
      relation_label: colString(r['relation_label']),
      valid_from: colString(r['valid_from']),
      valid_to: colNullableString(r['valid_to']),
      recorded_from: colString(r['recorded_from']),
    }))
    return { rows, nextRecordedAt: next && colString(next['recorded_from']) }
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
      .filter(edge => !this.#edgeHasTombstonedSource(edge) && !this.#edgeHasUnknownLegacySource(edge)
        && edge.invalidated_at === undefined)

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

  #applyReaderFeedbackInTx(event: FeedbackEvent, current: readonly ReaderFeedbackTarget[], effects: ReaderFeedbackEffects): void {
    const touched = queryAllRows(this.#db, `
      SELECT DISTINCT json_extract(t.value, '$.memory_id') AS id, json_extract(t.value, '$.namespace') AS namespace
      FROM feedback_events f, json_each(f.event_json, '$.reader_targets') t
      WHERE f.tenant_id = ? AND f.feedback_event_id = ? AND json_extract(t.value, '$.reward') IS NOT NULL
    `, event.tenant_id, event.feedback_event_id)
    const eligible = effects.writable_namespaces.filter(namespace =>
      this.#ensureScopeInTx(event.tenant_id, namespace, event.observed_at).deletion_epoch === effects.scope_epochs[namespace])
    const writable = new Set<string>(eligible)
    for (const row of touched) {
      if (!writable.has(colString(row['namespace']))) continue
      const id = colString(row['id'])
      const rewards = queryAllRows(this.#db, `
        SELECT json_extract(t.value, '$.reward') AS reward
        FROM feedback_events f, json_each(f.event_json, '$.reader_targets') t
        WHERE f.tenant_id = ? AND f.is_active = 1
          AND json_extract(t.value, '$.memory_id') = ? AND json_extract(t.value, '$.reward') IS NOT NULL
          AND json_extract(f.event_json, '$.task_family') = ? AND json_extract(f.event_json, '$.environment_version') = ?
        ORDER BY f.feedback_event_id
      `, event.tenant_id, id, event.task_family, event.environment_version)
        .map(row => colNumber(row['reward'], 0))
      const utility = replayReaderUtility(rewards, this.#spec.runtimePolicy.defaultFeedbackLearningRate)
      this.#db.prepare(`
        INSERT INTO memory_utility (
          tenant_id, memory_id, task_family, environment_version, feedback_count, utility_estimate, policy_version, version, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT (tenant_id, memory_id, task_family, environment_version)
        DO UPDATE SET feedback_count = excluded.feedback_count, utility_estimate = excluded.utility_estimate,
                      version = version + 1, updated_at = excluded.updated_at
      `).run(event.tenant_id, id, event.task_family, event.environment_version, rewards.length, utility,
        this.#spec.runtimePolicy.defaultUtilityPolicyVersion, event.observed_at)
    }
    for (const item of current) {
      this.#db.prepare(`
        UPDATE memory_exposures SET used = 1, beneficial = ?
        WHERE tenant_id = ? AND query_id = ? AND context_pack_id = ? AND memory_version_id = ? AND presented = 1
      `).run(item.reward === null ? null : item.reward > 0 ? 1 : 0,
        event.tenant_id, event.query_id, event.context_pack_id, item.version_id)
    }
    const reviewed = queryAllRows(this.#db, `
      SELECT DISTINCT json_extract(t.value, '$.memory_id') AS id, json_extract(t.value, '$.namespace') AS namespace
      FROM feedback_events f, json_each(f.event_json, '$.reader_targets') t
      WHERE f.tenant_id = ? AND f.feedback_event_id = ? AND json_extract(t.value, '$.rating') IS NOT NULL
    `, event.tenant_id, event.feedback_event_id)
    for (const row of reviewed) {
      if (writable.has(colString(row['namespace']))) this.#replayReaderProbesInTx(event, colString(row['id']), effects)
    }
  }

  #replayReaderProbesInTx(event: FeedbackEvent, memoryId: string, effects: ReaderFeedbackEffects): void {
    const rows = queryAllRows(this.#db, `
      SELECT f.feedback_event_id, f.revision,
        (SELECT first.processed_at FROM feedback_events first
         WHERE first.tenant_id = f.tenant_id AND first.feedback_event_id = f.feedback_event_id ORDER BY first.revision LIMIT 1) AS reviewed_at,
        json_extract(t.value, '$.rating') AS rating
      FROM feedback_events f, json_each(f.event_json, '$.reader_targets') t
      WHERE f.tenant_id = ? AND f.is_active = 1 AND json_extract(t.value, '$.memory_id') = ?
        AND json_extract(t.value, '$.rating') IS NOT NULL
      ORDER BY reviewed_at, f.feedback_event_id
    `, event.tenant_id, memoryId)
    const probes: ReaderProbe[] = rows.flatMap((row) => {
      const rating = row['rating']
      if (rating !== 1 && rating !== 2 && rating !== 3 && rating !== 4) return []
      return [{ feedbackId: colString(row['feedback_event_id']), revision: colNumber(row['revision'], 0),
        occurredAt: colString(row['reviewed_at']), rating }]
    })
    const logicalId = (feedbackId: string) => `reader_${sha256Hex(JSON.stringify([event.tenant_id, feedbackId, 'fact', memoryId]))}`
    const prior = queryOneRow(this.#db, `
      SELECT entry_json FROM review_history WHERE tenant_id = ? AND memory_id = ? AND review_id LIKE 'reader_%'
      ORDER BY reviewed_at, review_id, revision LIMIT 1
    `, event.tenant_id, memoryId)
    let state = prior === undefined
      ? this.#readFsrsStateInTx(event.tenant_id, memoryId)
      : parseJsonGuarded(prior['entry_json'], 'review_history.entry_json', isReviewHistoryEntry).state_before
    if (state?.last_reviewed_at === null) state = null
    this.#db.prepare(`
      UPDATE review_history SET superseded = 1 WHERE tenant_id = ? AND memory_id = ? AND review_id LIKE 'reader_%'
    `).run(event.tenant_id, memoryId)
    for (const probe of probes.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)
      || logicalId(a.feedbackId).localeCompare(logicalId(b.feedbackId)))) {
      const next = effects.review(state, probe.rating, probe.occurredAt)
      const checkpoint = state ?? { ...next, state_version: 0, last_reviewed_at: null }
      const entry: ReviewHistoryEntry = {
        review_id: logicalId(probe.feedbackId), revision: probe.revision, superseded: false,
        tenant_id: event.tenant_id, memory_id: memoryId, reviewed_at: probe.occurredAt, rating: probe.rating,
        feedback_ref: probe.feedbackId, algorithm_fingerprint: next.parameter_hash,
        state_version_before: checkpoint.state_version, state_version_after: next.state_version,
        state_before: checkpoint, state_after: next,
      }
      this.#db.prepare(`
        INSERT INTO review_history (tenant_id, review_id, revision, memory_id, superseded, reviewed_at,
          state_version_before, state_version_after, entry_json)
        VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)
        ON CONFLICT (tenant_id, review_id, revision) DO UPDATE SET superseded = 0,
          state_version_before = excluded.state_version_before, state_version_after = excluded.state_version_after,
          entry_json = excluded.entry_json
      `).run(event.tenant_id, entry.review_id, entry.revision, memoryId, entry.reviewed_at,
        entry.state_version_before, entry.state_version_after, JSON.stringify(entry))
      state = next
    }
    if (state === null) {
      this.#db.prepare('DELETE FROM fsrs_states WHERE tenant_id = ? AND memory_id = ?').run(event.tenant_id, memoryId)
      return
    }
    this.#db.prepare(`
      INSERT INTO fsrs_states (tenant_id, memory_id, state_version, state_json, updated_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT (tenant_id, memory_id) DO UPDATE SET
        state_version = excluded.state_version, state_json = excluded.state_json, updated_at = excluded.updated_at
    `).run(event.tenant_id, memoryId, state.state_version, JSON.stringify(state), event.observed_at)
  }

  #readFsrsStateInTx(tenantId: string, memoryId: string): FsrsMemoryState | null {
    const row = queryOneRow(this.#db, 'SELECT state_json FROM fsrs_states WHERE tenant_id = ? AND memory_id = ?', tenantId, memoryId)
    return row === undefined ? null : parseJsonGuarded(row['state_json'], 'fsrs_states.state_json', isFsrsMemoryState)
  }

  /**
   * Persist a feedback event revision in its namespace and deactivate older revisions.
   * @param event - Feedback event payload.
   * @param effects - When supplied, project scoped reader effects in the same transaction.
   * @returns True for an existing revision or false after a new commit.
   * @throws {EmbeddedMemoryError} `VERSION_CONFLICT` for reused IDs outside the namespace or stale revisions.
   */
  async recordFeedbackEvent(event: FeedbackEvent, effects?: ReaderFeedbackEffects): Promise<boolean> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const elsewhere = queryOneRow(
        this.#db,
        `SELECT 1 FROM feedback_events WHERE tenant_id = ? AND feedback_event_id = ?
         AND (namespace <> ? OR json_extract(event_json, '$.query_id') IS NOT ?
           OR json_extract(event_json, '$.context_pack_id') IS NOT ?
           OR json_extract(event_json, '$.task_family') IS NOT ?
           OR json_extract(event_json, '$.environment_version') IS NOT ?) LIMIT 1`,
        event.tenant_id,
        event.feedback_event_id,
        event.namespace,
        event.query_id,
        event.context_pack_id,
        event.task_family,
        event.environment_version,
      )
      if (elsewhere !== undefined) throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Feedback ID is already in use')
      const exact = queryOneRow(
        this.#db,
        'SELECT processed_at FROM feedback_events WHERE tenant_id = ? AND feedback_event_id = ? AND revision = ?',
        event.tenant_id,
        event.feedback_event_id,
        event.revision,
      )
      if (exact !== undefined && colNullableString(exact['processed_at']) !== null) return true
      const newer = queryOneRow(
        this.#db,
        'SELECT 1 FROM feedback_events WHERE tenant_id = ? AND feedback_event_id = ? AND revision > ? AND is_active = 1 LIMIT 1',
        event.tenant_id,
        event.feedback_event_id,
        event.revision,
      )
      if (newer !== undefined) {
        throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Feedback revision must be newer than the active revision')
      }
      const authorized = new Set(Object.keys(effects?.scope_epochs ?? {}))
      const current = effects?.targets.filter((item) => {
        const scope = this.#ensureScopeInTx(event.tenant_id, item.namespace, event.observed_at)
        if (scope.deletion_epoch !== effects.scope_epochs[item.namespace]) return false
        const tables = {
          fact: ['fact_versions', 'fact_id'], episode: ['episodes', 'episode_id'], procedure: ['procedure_versions', 'procedure_id'],
        } as const
        const [table, key] = tables[item.memory_type]
        const latest = queryOneRow(this.#db, `SELECT MAX(revision) AS revision FROM ${table}
          WHERE tenant_id = ? AND namespace = ? AND ${key} = ?`, event.tenant_id, item.namespace, item.memory_id)
        return latest?.['revision'] === item.revision && this.#isReadVersionLiveInTx(
          event.tenant_id, authorized, item.version_id, item.namespace, item.revision,
          id => this.#hasRevokedReadObservationInTx(event.tenant_id, id),
        )
      })
      this.#db
        .prepare(
          `UPDATE feedback_events SET is_active = 0
           WHERE tenant_id = ? AND feedback_event_id = ? AND revision < ? AND namespace = ?`,
        )
        .run(event.tenant_id, event.feedback_event_id, event.revision, event.namespace)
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
          JSON.stringify(current === undefined ? event : { ...event, reader_targets: current }),
        )
      if (effects !== undefined && current !== undefined) this.#applyReaderFeedbackInTx(event, current, effects)
      return false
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
    job: EnqueueMemoryJobInput,
  ): Promise<MemoryJobRecord> {
    this.#assertOpen()
    return this.runInTransaction(() => this.#enqueueJobInTx(job, new Date().toISOString()))
  }

  /**
   * Record a source interval whose derivation was given up, as a job no worker claims.
   * @param piece - tenant, namespace, session and the inclusive sequence interval.
   */
  async recordRejectedPiece(piece: RejectedPieceInput): Promise<void> {
    await this.enqueueJob({
      tenant_id: piece.tenant_id,
      job_type: 'segment',
      idempotency_key: `rejected:${piece.namespace}:${piece.session_id}:${String(piece.seq_start)}-${String(piece.seq_end)}`,
      payload: {
        namespace: piece.namespace, session_id: piece.session_id, seq_start: piece.seq_start, seq_end: piece.seq_end,
      },
      status: 'dead',
      last_error: REJECTED_PIECE_ERROR,
    })
  }

  /**
   * List the recorded intervals that are still not organised, oldest first.
   * @param tenantId - authenticated tenant.
   * @param limit - largest number of intervals to return.
   * @returns recorded intervals across the tenant's namespaces.
   */
  async listRejectedPieces(tenantId: string, limit: number): Promise<readonly RejectedPiece[]> {
    this.#assertOpen()
    const rows = queryAllRows(
      this.#db,
      `SELECT job_id, namespace, payload_json FROM jobs
       WHERE tenant_id = ? AND job_type = 'segment' AND status = 'dead' AND last_error = ?
       ORDER BY created_at, job_id LIMIT ?`,
      tenantId,
      REJECTED_PIECE_ERROR,
      limit,
    )
    return rows.flatMap((row) => {
      const { session_id, seq_start, seq_end } = parseJsonObject(row['payload_json'], 'jobs.payload_json')
      return typeof session_id === 'string' && typeof seq_start === 'number' && typeof seq_end === 'number'
        ? [{
          tenant_id: tenantId, job_id: colString(row['job_id']), namespace: parseQualifiedNamespace(row['namespace']),
          session_id, seq_start, seq_end,
        }]
        : []
    })
  }

  /**
   * Stop listing an interval, after it was organised or its messages were deleted.
   * @param tenantId - authenticated tenant.
   * @param jobId - identifier from {@link listRejectedPieces}.
   */
  async closeRejectedPiece(tenantId: string, jobId: string): Promise<void> {
    this.#assertOpen()
    this.#db.prepare(
      `UPDATE jobs SET status = 'cancelled', fence = fence + 1, updated_at = ?
       WHERE tenant_id = ? AND job_id = ? AND status = 'dead' AND last_error = ?`,
    ).run(new Date().toISOString(), tenantId, jobId, REJECTED_PIECE_ERROR)
  }

  /**
   * Read a durable background job by ID.
   * @param input - Authenticated tenant, job identifier, and readable namespaces. An empty list grants no access.
   * @returns Job record or null when absent or inaccessible.
   */
  async getJob(input: {
    readonly tenant_id: string
    readonly job_id: string
    readonly namespaces: readonly QualifiedNamespace[]
  }): Promise<MemoryJobRecord | null> {
    this.#assertOpen()
    const row = queryOneRow(this.#db, 'SELECT * FROM jobs WHERE tenant_id = ? AND job_id = ?', input.tenant_id, input.job_id)
    if (row === undefined || !input.namespaces.some(namespace => namespace === row['namespace'])) return null
    return this.#mapJobRow(row)
  }

  /**
   * Count unfinished background derivation jobs (`pending`, `running`, or `retry`) in authorized namespaces.
   * @param input - Authenticated tenant and readable namespaces. An empty list returns `0`.
   * @returns Count of unfinished durable jobs visible to `input.namespaces`.
   */
  async countPendingJobs(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
  }): Promise<number> {
    this.#assertOpen()
    if (input.namespaces.length === 0) return 0
    const placeholders = sqlPlaceholders(input.namespaces.length)
    const row = queryOneRow(
      this.#db,
      `SELECT COUNT(*) AS count FROM jobs
       WHERE tenant_id = ? AND namespace IN (${placeholders}) AND status IN ('pending', 'running', 'retry')`,
      input.tenant_id,
      ...input.namespaces,
    )
    return colNumber(row?.['count'], 0)
  }

  /**
   * Atomically retry or cancel one durable job inside the single `jobs` queue, fencing out stale workers.
   * @param input - Tenant, job identifier, authorized namespaces, lifecycle action, and timestamp.
   * @returns Updated job record, or `null` when absent or outside `input.namespaces`.
   */
  async transitionJobStatus(input: {
    readonly tenant_id: string
    readonly job_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly action: 'retry' | 'cancel'
    readonly now_iso: string
  }): Promise<MemoryJobRecord | null> {
    this.#assertOpen()
    if (input.namespaces.length === 0) return null
    return this.runInTransaction(() => {
      const row = queryOneRow(this.#db, 'SELECT * FROM jobs WHERE tenant_id = ? AND job_id = ?', input.tenant_id, input.job_id)
      if (row === undefined || !input.namespaces.some(namespace => namespace === row['namespace'])) return null
      const current = this.#mapJobRow(row)
      if (input.action === 'cancel') {
        if (current.status === 'cancelled') return current
        if (current.status !== 'pending' && current.status !== 'retry' && current.status !== 'running') {
          throw new EmbeddedMemoryError(
            'VERSION_CONFLICT',
            `Cannot cancel job "${current.job_id}" in terminal status "${current.status}"`,
            { job_id: current.job_id, status: current.status },
          )
        }
        this.#db.prepare(
          `UPDATE jobs
           SET status = 'cancelled', leased_until = NULL, lease_owner = NULL, fence = fence + 1, updated_at = ?
           WHERE tenant_id = ? AND job_id = ?`,
        ).run(input.now_iso, input.tenant_id, input.job_id)
      } else {
        if (current.status !== 'retry' && current.status !== 'dead' && current.status !== 'cancelled') {
          throw new EmbeddedMemoryError(
            'VERSION_CONFLICT',
            `Cannot retry job "${current.job_id}" in status "${current.status}"`,
            { job_id: current.job_id, status: current.status },
          )
        }
        if (current.job_type === 'segment' && current.idempotency_key.startsWith('retain:')) {
          const obsId = current.idempotency_key.slice('retain:'.length)
          const obsRow = queryOneRow(
            this.#db,
            `SELECT o.session_id, o.sequence, c.seq_start, c.seq_end, c.completed_memcell_ids_json
             FROM observations o
             LEFT JOIN retain_checkpoints c
               ON c.tenant_id = o.tenant_id AND c.namespace = o.namespace AND c.session_id = o.session_id
             WHERE o.tenant_id = ? AND o.namespace = ? AND o.observation_id = ?`,
            input.tenant_id,
            typeof current.payload['namespace'] === 'string' ? current.payload['namespace'] : '',
            obsId,
          )
          if (obsRow !== undefined && typeof obsRow['seq_start'] === 'number') {
            const obsSeq = colNumber(obsRow['sequence'])
            const cpStart = colNumber(obsRow['seq_start'])
            const cpEnd = colNumber(obsRow['seq_end'])
            const cpDone = obsRow['completed_memcell_ids_json'] !== null
            if ((obsSeq < cpStart || (cpDone && obsSeq <= cpEnd))
              && !this.#hasRetainSourceReceiptForSequenceInTx(
                input.tenant_id,
                typeof current.payload['namespace'] === 'string' ? current.payload['namespace'] : '',
                colString(obsRow['session_id']),
                obsSeq,
              )) {
              throw new EmbeddedMemoryError(
                'VERSION_CONFLICT',
                `Cannot retry retain job "${current.job_id}": checkpoint already passed sequence ${String(obsSeq)}`,
                { job_id: current.job_id, sequence: obsSeq, seq_start: cpStart, seq_end: cpEnd },
              )
            }
          }
        }
        this.#db.prepare(
          `UPDATE jobs
           SET status = 'pending', available_at = ?, attempts = 0, leased_until = NULL, lease_owner = NULL,
               last_error = NULL, fence = fence + 1, updated_at = ?
           WHERE tenant_id = ? AND job_id = ?`,
        ).run(input.now_iso, input.now_iso, input.tenant_id, input.job_id)
      }
      const updated = queryOneRow(this.#db, 'SELECT * FROM jobs WHERE tenant_id = ? AND job_id = ?', input.tenant_id, input.job_id)
      return updated === undefined ? null : this.#mapJobRow(updated)
    })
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
        `SELECT revision, record_json FROM fact_versions WHERE tenant_id = ? AND fact_id = ?
         AND retention_status IN ('active', 'archived')`,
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
  async executeDeletionClosure(input: DeletionClosureRequest): Promise<DeletionClosureOutcome> {
    return this.#executeDeletionClosure(input)
  }

  #writeClosureFencesInTx(
    tenantId: string,
    namespace: QualifiedNamespace,
    tombstoneId: string,
    fences: readonly FactClosureFence[],
  ): void {
    if (fences.length === 0) return
    const insert = this.#db.prepare(
      `INSERT OR IGNORE INTO fact_closure_fences
       (tenant_id, namespace, tombstone_id, fact_id, prior_revision, revised_revision, recorded_cutoff)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const fence of fences) {
      insert.run(tenantId, namespace, tombstoneId, fence.fact_id, fence.prior_revision, fence.revised_revision, fence.recorded_cutoff)
    }
  }

  #boundPriorFactRevisionInTx(tenantId: string, namespace: QualifiedNamespace, fence: FactClosureFence): void {
    if (!Number.isSafeInteger(fence.prior_revision) || fence.prior_revision < 1
      || fence.revised_revision !== fence.prior_revision + 1 || !Number.isFinite(Date.parse(fence.recorded_cutoff))) {
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Invalid fact closure fence')
    }
    const row = queryOneRow(
      this.#db,
      `SELECT record_json FROM fact_versions
       WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
      tenantId, namespace, fence.fact_id, fence.prior_revision,
    )
    if (row === undefined) return
    const prior = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
    const cutoff = Date.parse(fence.recorded_cutoff)
    if (Date.parse(prior.recorded_from) >= cutoff
      || (prior.recorded_to !== null && Date.parse(prior.recorded_to) <= cutoff)) return
    const recordedTo = new Date(cutoff).toISOString()
    const bounded: FactVersionRecord = { ...prior, recorded_to: recordedTo, is_latest: false }
    this.#db.prepare(
      `UPDATE fact_versions SET recorded_to = ?, is_latest = 0, record_json = ?
       WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
    ).run(recordedTo, JSON.stringify(bounded), tenantId, namespace, fence.fact_id, fence.prior_revision)
  }

  #indexFactClosureWitnessesInTx(fact: FactVersionRecord): void {
    if (fact.closure_source_refs === undefined || fact.closure_source_refs.length === 0) return
    const observations = new Set<string>()
    const passages = new Set<string>()
    for (const ref of fact.closure_source_refs) {
      if (ref.original_source_id !== undefined) observations.add(ref.original_source_id)
      if (ref.passage_id !== undefined) passages.add(ref.passage_id)
      const chain = this.#closureObservationChainInTx(fact.tenant_id, fact.namespace, ref.observation_id)
      if (chain === null) throw new EmbeddedMemoryError('SOURCE_REVOKED', 'A closure witness ancestor is no longer available')
      for (const id of chain) observations.add(id)
    }
    const insert = this.#db.prepare(
      `INSERT OR IGNORE INTO fact_closure_witnesses
       (tenant_id, namespace, source_type, source_id, fact_id, revision)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    for (const id of observations) insert.run(fact.tenant_id, fact.namespace, 'observation', id, fact.fact_id, fact.revision)
    for (const id of passages) insert.run(fact.tenant_id, fact.namespace, 'passage', id, fact.fact_id, fact.revision)
  }

  #executeDeletionClosure(
    input: Parameters<EmbeddedMemoryStorage['executeDeletionClosure']>[0],
    replay?: { readonly tombstones: readonly DurableEmbeddedTombstone[]; ftsRowsPurged: number; embeddingsPurged: number },
  ) {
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
      // Legacy imports and structured bridge writes keep dedicated backing observations.
      // Revoke them with their fact only when no surviving non-purged fact still cites them.
      if (delFacts.size > 0) {
        const delFactsJson = JSON.stringify([...delFacts])
        for (const row of this.#db.prepare(`
          WITH deleted_facts(fact_id) AS (SELECT value FROM json_each(?))
          SELECT o.observation_id
          FROM deleted_facts f
          CROSS JOIN observations o
          WHERE o.tenant_id = ? AND o.namespace = ? AND o.source_id = 'orsus-bridge'
            AND o.source_event_id = 'legacy:fact:' || f.fact_id
            AND json_extract(o.metadata_json, '$.orsus_write_origin') = 'legacy_memory_sqlite'
          UNION
          SELECT o.observation_id
          FROM observations o
          WHERE o.tenant_id = ? AND o.namespace = ? AND o.source_id = 'orsus-bridge'
            AND json_extract(o.metadata_json, '$.orsus_write_origin') IN ('declared_write', 'derived_receipt')
            AND (
              EXISTS (
                SELECT 1 FROM evidence_edges e
                WHERE e.tenant_id = o.tenant_id AND e.namespace = o.namespace
                  AND e.parent_type = 'observation' AND e.parent_id = o.observation_id
                  AND e.child_type = 'fact' AND e.child_id IN (SELECT fact_id FROM deleted_facts)
              )
              OR EXISTS (
                SELECT 1 FROM fact_versions fv, json_each(json_extract(fv.record_json, '$.source_refs')) r
                WHERE fv.tenant_id = o.tenant_id AND fv.namespace = o.namespace
                  AND fv.fact_id IN (SELECT fact_id FROM deleted_facts)
                  AND json_extract(r.value, '$.observation_id') = o.observation_id
              )
            )
            AND NOT EXISTS (
              SELECT 1 FROM evidence_edges e
              JOIN fact_versions fv ON fv.tenant_id = e.tenant_id AND fv.namespace = e.namespace
                AND fv.fact_id = e.child_id AND fv.retention_status <> 'purged'
              WHERE e.tenant_id = o.tenant_id AND e.namespace = o.namespace
                AND e.parent_type = 'observation'
                AND (e.parent_id = o.observation_id OR e.original_source_id = o.observation_id)
                AND e.child_type = 'fact' AND e.child_id NOT IN (SELECT fact_id FROM deleted_facts)
            )
            AND NOT EXISTS (
              SELECT 1 FROM fact_versions fv, json_each(json_extract(fv.record_json, '$.source_refs')) r
              WHERE fv.tenant_id = o.tenant_id AND fv.namespace = o.namespace
                AND fv.retention_status <> 'purged'
                AND fv.fact_id NOT IN (SELECT fact_id FROM deleted_facts)
                AND json_extract(r.value, '$.observation_id') = o.observation_id
            )`,
        ).iterate(delFactsJson, input.tenant_id, input.namespace, input.tenant_id, input.namespace)) {
          delObs.add(colString(row['observation_id']))
        }
      }
      const delProcs = new Set<string>()
      const delPassages = new Set<string>()
      const delTrajectories = new Set<string>()
      const delMemCells = new Set<string>()
      const delMentalModels = new Set<string>()
      const delChunks = new Set<string>()
      const revalFacts = new Set<string>()
      const delEdges = new Set<string>()

      const retiredRevisions = new Map<string, { readonly fact_id: string; readonly revision: number; readonly recorded_cutoff: string }>()
      for (const tombstone of replay?.tombstones ?? []) {
        if (tombstone.target_type !== 'observation' && tombstone.target_type !== 'passage') continue
        for (const fence of tombstone.closure_fences ?? []) {
          const revised = queryOneRow(this.#db,
            `SELECT recorded_from FROM fact_versions
             WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
            input.tenant_id, input.namespace, fence.fact_id, fence.revised_revision)
          if (revised !== undefined && Date.parse(colString(revised['recorded_from'])) !== Date.parse(fence.recorded_cutoff)) continue
          this.#boundPriorFactRevisionInTx(input.tenant_id, input.namespace, fence)
          retiredRevisions.set(versionIdOf('fact', fence.fact_id, fence.revised_revision), {
            fact_id: fence.fact_id, revision: fence.revised_revision, recorded_cutoff: fence.recorded_cutoff,
          })
        }
      }

      for (const tombstone of replay?.tombstones ?? []) {
        switch (tombstone.target_type) {
          case 'passage': delPassages.add(tombstone.target_id); break
          case 'trajectory': delTrajectories.add(tombstone.target_id); break
          case 'memcell': delMemCells.add(tombstone.target_id); break
          case 'mental_model': delMentalModels.add(tombstone.target_id); break
          default: break // Core tombstones are seeded by the request.
        }
      }

      this.#db.prepare(
        `UPDATE retain_checkpoints SET prepared_plan = NULL, prepared_scope_epoch = NULL,
             unresolved_transition_count = NULL, window_unresolved_transition_count = NULL,
             source_summary_json = NULL, source_summary_epoch = NULL
         WHERE tenant_id = ? AND namespace = ?`,
      ).run(input.tenant_id, input.namespace)
      this.#db.prepare('DELETE FROM retain_action_receipts WHERE tenant_id = ? AND namespace = ?')
        .run(input.tenant_id, input.namespace)
      this.#db.prepare('DELETE FROM retain_window_source_receipts WHERE tenant_id = ? AND namespace = ?')
        .run(input.tenant_id, input.namespace)
      if (input.delete_entire_namespace) {
        this.#db.prepare('DELETE FROM entity_aliases WHERE tenant_id = ? AND namespace = ?')
          .run(input.tenant_id, input.namespace)
        this.#db.prepare('DELETE FROM retain_checkpoints WHERE tenant_id = ? AND namespace = ?')
          .run(input.tenant_id, input.namespace)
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
        `WITH removed_sources(id) AS (
           SELECT value FROM json_each(?)
           UNION
           SELECT p.observation_id FROM json_each(?) removed
           CROSS JOIN raw_passages p WHERE p.tenant_id = ? AND p.namespace = ? AND p.passage_id = removed.value
         ), affected_facts(fact_id) AS (
           SELECT value FROM json_each(?)
           UNION
           SELECT e.child_id FROM removed_sources source
           CROSS JOIN evidence_edges e WHERE e.tenant_id = ? AND e.namespace = ?
             AND e.parent_type = 'observation' AND e.parent_id = source.id AND e.child_type = 'fact'
           UNION
           SELECT e.child_id FROM json_each(?) source
           CROSS JOIN evidence_edges e WHERE e.tenant_id = ? AND e.namespace = ?
             AND e.parent_type = 'observation' AND e.original_source_id = source.value AND e.child_type = 'fact'
         )
         SELECT f.record_json FROM affected_facts a CROSS JOIN fact_versions f
         WHERE f.tenant_id = ? AND f.namespace = ? AND f.fact_id = a.fact_id`,
        JSON.stringify([...delObs]), JSON.stringify([...delPassages]), input.tenant_id, input.namespace,
        JSON.stringify([...delFacts]), input.tenant_id, input.namespace,
        JSON.stringify([...delObs]), input.tenant_id, input.namespace, input.tenant_id, input.namespace,
      ).map(r => parseJsonGuarded(r['record_json'], 'fact_versions.record_json', isFactVersionRecord))

      for (const ep of allEpisodes) {
        if (ep.observation_ids.some(oid => delObs.has(oid))) delEps.add(ep.episode_id)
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

      const assertionsByFact = new Map<string, FactVersionRecord[]>()
      for (const fact of allFacts) {
        if (delFacts.has(fact.fact_id) || fact.retention_status === 'purged') continue
        const versions = assertionsByFact.get(fact.fact_id)
        if (versions === undefined) assertionsByFact.set(fact.fact_id, [fact])
        else versions.push(fact)
      }
      const affectedSource = (ref: SourceRef) =>
        delObs.has(ref.observation_id) || (ref.original_source_id !== undefined && delObs.has(ref.original_source_id))
        || (ref.passage_id !== undefined && delPassages.has(ref.passage_id))
      const prunedAssertions = new Map<string, FactVersionRecord>()
      const groupedAssertionsTouched: FactVersionRecord[][] = []
      for (const [factId, versions] of assertionsByFact) {
        if (versions.some(fact => hasGroupedAssertionRefs(fact.source_refs))) {
          let affected = false
          let survivorCount = 0
          for (const fact of versions) {
            const support = selectSufficientAssertionRefs(fact.source_refs, affectedSource)
            if (support.affected) {
              affected = true
              const versionId = versionIdOf('fact', factId, fact.revision)
              if (support.sourceRefs.length === 0) {
                retiredRevisions.set(versionId, {
                  fact_id: factId, revision: fact.revision, recorded_cutoff: fact.recorded_from,
                })
                continue
              }
              const projected = support.grouped
                ? withAssertionRefs(fact, support.sourceRefs)
                : { ...withAssertionRefs(fact, support.sourceRefs), source_memcell_id: fact.source_memcell_id }
              prunedAssertions.set(versionId, projected)
            }
            survivorCount++
          }
          if (affected && survivorCount === 0) delFacts.add(factId)
          if (affected) groupedAssertionsTouched.push(versions)
          continue
        }
        for (const fact of versions) {
          const affected = fact.source_refs.filter(affectedSource)
          if (affected.length === 0) continue
          if (affected.length === fact.source_refs.length || affected.some(ref => ref.required_for_derivation === true)) {
            delFacts.add(factId)
            revalFacts.delete(factId)
            break
          }
          revalFacts.add(factId)
        }
      }

      const observationFences = new Map<string, FactClosureFence[]>()
      const passageFences = new Map<string, FactClosureFence[]>()
      const attach = (map: Map<string, FactClosureFence[]>, id: string, fence: FactClosureFence): void => {
        const entries = map.get(id)
        if (entries === undefined) map.set(id, [fence])
        else entries.push(fence)
      }
      const witnesses = queryAllRows(this.#db,
        `WITH removed(source_type, source_id) AS (
           SELECT 'observation', value FROM json_each(?)
           UNION ALL SELECT 'passage', value FROM json_each(?)
         )
         SELECT w.source_type, w.source_id, w.fact_id, w.revision, f.recorded_from
         FROM removed r CROSS JOIN fact_closure_witnesses w CROSS JOIN fact_versions f
         WHERE w.tenant_id = ? AND w.namespace = ?
           AND w.source_type = r.source_type AND w.source_id = r.source_id
           AND f.tenant_id = w.tenant_id AND f.namespace = w.namespace
           AND f.fact_id = w.fact_id AND f.revision = w.revision
           AND f.retention_status <> 'purged'`,
        JSON.stringify([...delObs]), JSON.stringify([...delPassages]), input.tenant_id, input.namespace)
      for (const witness of witnesses) {
        const factId = colString(witness['fact_id'])
        if (delFacts.has(factId)) continue
        const revision = colNumber(witness['revision'])
        const fence: FactClosureFence = {
          fact_id: factId,
          prior_revision: revision - 1,
          revised_revision: revision,
          recorded_cutoff: colString(witness['recorded_from']),
        }
        retiredRevisions.set(versionIdOf('fact', factId, revision), {
          fact_id: factId, revision, recorded_cutoff: fence.recorded_cutoff,
        })
        const fences = witness['source_type'] === 'passage' ? passageFences : observationFences
        attach(fences, colString(witness['source_id']), fence)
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
        const obsRow = queryOneRow(
          this.#db,
          'SELECT dedup_key FROM observations WHERE tenant_id = ? AND namespace = ? AND observation_id = ?',
          input.tenant_id,
          input.namespace,
          oid,
        )
        const tombstoneId = mintId('tmb')
        insertTombstone.run(input.tenant_id, tombstoneId, input.namespace, 'observation', oid, nextEpoch, input.request_id, input.now_iso)
        // Record the deterministic dedup key so replay onto older backups lacking this row still blocks re-ingest.
        const dedupKey = obsRow === undefined ? undefined : colString(obsRow['dedup_key'])
        if (dedupKey !== undefined && dedupKey.length > 0 && dedupKey !== oid) {
          insertTombstone.run(
            input.tenant_id,
            mintId('tmb'),
            input.namespace,
            'observation',
            dedupKey,
            nextEpoch,
            input.request_id,
            input.now_iso,
          )
        }
        this.#writeClosureFencesInTx(input.tenant_id, input.namespace, tombstoneId, observationFences.get(oid) ?? [])
        this.#db
          .prepare(
            `UPDATE observations
             SET retention_status = 'purged', content = NULL, object_uri = NULL
             WHERE tenant_id = ? AND namespace = ? AND observation_id = ?`,
          )
          .run(input.tenant_id, input.namespace, oid)
        this.#db.prepare(
          "DELETE FROM evidence_edges WHERE tenant_id = ? AND namespace = ? AND parent_type = 'observation' AND parent_id = ?",
        ).run(input.tenant_id, input.namespace, oid)
      }

      // Purge Layer 0 raw passages + passages_fts + passage_embeddings.
      for (const pid of delPassages) {
        const tombstoneId = mintId('tmb')
        insertL0Tombstone.run(input.tenant_id, tombstoneId, input.namespace, 'passage', pid, nextEpoch, input.request_id, input.now_iso)
        this.#writeClosureFencesInTx(input.tenant_id, input.namespace, tombstoneId, passageFences.get(pid) ?? [])
        const fts = this.#db.prepare('DELETE FROM passages_fts WHERE tenant_id = ? AND passage_id = ?').run(input.tenant_id, pid)
        const vectors = this.#db.prepare('DELETE FROM passage_embeddings WHERE tenant_id = ? AND passage_id = ?').run(input.tenant_id, pid)
        if (replay !== undefined) {
          replay.ftsRowsPurged += Number(fts.changes)
          replay.embeddingsPurged += Number(vectors.changes)
        }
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
            resolved_time_anchors: [],
            retention_status: 'purged',
            embedding_vector: undefined,
          }
          this.#db
            .prepare(
              `UPDATE raw_passages
               SET retention_status = 'purged', text = '', indexed_text = '',
                   resolved_time_anchors_json = '[]', record_json = ?
               WHERE tenant_id = ? AND passage_id = ?`,
            )
            .run(JSON.stringify(purgedP), input.tenant_id, pid)
        }
      }

      // Purge trajectories + trajectories_fts.
      for (const tid of delTrajectories) {
        insertL0Tombstone.run(input.tenant_id, mintId('tmb'), input.namespace, 'trajectory', tid, nextEpoch, input.request_id, input.now_iso)
        const fts = this.#db.prepare('DELETE FROM trajectories_fts WHERE tenant_id = ? AND trajectory_id = ?').run(input.tenant_id, tid)
        if (replay !== undefined) replay.ftsRowsPurged += Number(fts.changes)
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
            preconditions: [],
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
        this.#db.prepare('DELETE FROM fact_closure_witnesses WHERE tenant_id = ? AND namespace = ? AND fact_id = ?')
          .run(input.tenant_id, input.namespace, fid)
        this.#db.prepare('DELETE FROM fact_controls WHERE tenant_id = ? AND namespace = ? AND fact_id = ?')
          .run(input.tenant_id, input.namespace, fid)
        insertTombstone.run(input.tenant_id, mintId('tmb'), input.namespace, 'fact', fid, nextEpoch, input.request_id, input.now_iso)
        this.#db.prepare("DELETE FROM memory_fts WHERE tenant_id = ? AND object_kind = 'fact' AND object_id = ?").run(input.tenant_id, fid)
        this.#db
          .prepare("DELETE FROM embedding_records WHERE tenant_id = ? AND object_kind = 'fact' AND object_id = ?")
          .run(input.tenant_id, fid)
        this.#db
          .prepare("DELETE FROM evidence_edges WHERE tenant_id = ? AND child_type = 'fact' AND child_id = ?")
          .run(input.tenant_id, fid)
        for (const f of allFacts.filter(row => row.fact_id === fid)) {
          const purged: FactVersionRecord = {
            ...f,
            retention_status: 'purged',
            epistemic_status: 'invalidated',
            is_latest: false,
            statement: '[PURGED]',
            value: null,
            qualifiers: {},
            source_refs: [],
            closure_source_refs: undefined,
            independent_evidence_families: [],
            embedding_vector: undefined,
          }
          this.#db
            .prepare(`UPDATE fact_versions SET retention_status = 'purged', epistemic_status = 'invalidated',
              statement = '[PURGED]', record_json = ? WHERE tenant_id = ? AND fact_id = ? AND revision = ?`)
            .run(JSON.stringify(purged), input.tenant_id, fid, f.revision)
        }
      }

      const physicallyRetiredRevisions = new Set<string>()
      for (const { fact_id: factId, revision, recorded_cutoff: recordedCutoff } of retiredRevisions.values()) {
        if (delFacts.has(factId)) continue
        const row = queryOneRow(this.#db,
          `SELECT record_json FROM fact_versions WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?
           AND retention_status <> 'purged' AND unixepoch(recorded_from, 'subsec') = unixepoch(?, 'subsec')`,
          input.tenant_id, input.namespace, factId, revision, recordedCutoff)
        if (row === undefined) continue
        const fact = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
        this.#db.prepare('DELETE FROM fact_closure_witnesses WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?')
          .run(input.tenant_id, input.namespace, factId, revision)
        physicallyRetiredRevisions.add(versionIdOf('fact', factId, revision))
        const purged = purgeFactClosureRevision(fact)
        this.#db.prepare(
          `UPDATE fact_versions SET retention_status = 'purged', epistemic_status = 'invalidated',
             statement = '[PURGED]', valid_to = NULL, is_latest = 0, needs_revalidation = 0, record_json = ?
           WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
        ).run(JSON.stringify(purged), fact.tenant_id, fact.namespace, fact.fact_id, fact.revision)
        const fts = this.#db.prepare(
          "DELETE FROM memory_fts WHERE tenant_id = ? AND namespace = ? AND object_kind = 'fact' AND object_id = ? AND revision = ?",
        ).run(fact.tenant_id, fact.namespace, fact.fact_id, fact.revision)
        const vectors = this.#db.prepare(
          "DELETE FROM embedding_records WHERE tenant_id = ? AND namespace = ? AND object_kind = 'fact' AND object_id = ? AND revision = ?",
        ).run(fact.tenant_id, fact.namespace, fact.fact_id, fact.revision)
        if (replay !== undefined) {
          replay.ftsRowsPurged += Number(fts.changes)
          replay.embeddingsPurged += Number(vectors.changes)
        }
      }

      for (const [versionId, fact] of prunedAssertions) {
        if (delFacts.has(fact.fact_id) || physicallyRetiredRevisions.has(versionId)) continue
        this.#db.prepare(
          `UPDATE fact_versions SET record_json = ?
           WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND revision = ?`,
        ).run(JSON.stringify(fact), fact.tenant_id, fact.namespace, fact.fact_id, fact.revision)
      }
      for (const versions of groupedAssertionsTouched) {
        const first = versions[0]
        if (first === undefined || delFacts.has(first.fact_id)) continue
        const before = new Set(versions.flatMap(fact => fact.source_refs.map(ref => ref.observation_id)))
        const after = new Set(versions.flatMap((fact) => {
          const versionId = versionIdOf('fact', fact.fact_id, fact.revision)
          if (physicallyRetiredRevisions.has(versionId)) return []
          return (prunedAssertions.get(versionId) ?? fact).source_refs.map(ref => ref.observation_id)
        }))
        for (const id of before) {
          if (after.has(id)) continue
          this.#db.prepare(`
            DELETE FROM evidence_edges WHERE tenant_id = ? AND namespace = ? AND parent_type = 'observation'
              AND parent_id = ? AND child_type = 'fact' AND child_id = ?`,
          ).run(first.tenant_id, first.namespace, id, first.fact_id)
        }
      }

      for (const fid of revalFacts) {
        for (const f of allFacts.filter(row => row.fact_id === fid && row.recorded_to === null && row.retention_status !== 'purged'
          && !physicallyRetiredRevisions.has(versionIdOf('fact', row.fact_id, row.revision)))) {
          const survivingRefs = f.source_refs.filter(ref => !affectedSource(ref))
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

      // A fact that lost to a purged one repeats its statement. The empty mark stays, so restoring the fact still brings
      // its sources back.
      const purgedStatements = new Set(allFacts.filter(fact => fact.retention_status !== 'purged'
        && (delFacts.has(fact.fact_id) || physicallyRetiredRevisions.has(versionIdOf('fact', fact.fact_id, fact.revision))))
        .map(fact => fact.statement))
      if (purgedStatements.size > 0) {
        this.#db.prepare(
          `UPDATE fact_versions SET record_json = json_set(record_json, '$.qualifiers.${LOST_TO_QUALIFIER}', '')
           WHERE tenant_id = ? AND namespace = ?
             AND json_extract(record_json, '$.qualifiers.${LOST_TO_QUALIFIER}') IN (SELECT value FROM json_each(?))
             AND NOT EXISTS (SELECT 1 FROM fact_versions kept WHERE kept.tenant_id = fact_versions.tenant_id
               AND kept.namespace = fact_versions.namespace AND kept.retention_status <> 'purged'
               AND kept.statement = json_extract(fact_versions.record_json, '$.qualifiers.${LOST_TO_QUALIFIER}'))`,
        ).run(input.tenant_id, input.namespace, JSON.stringify([...purgedStatements]))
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
        const fts = this.#db.prepare('DELETE FROM memcells_fts WHERE tenant_id = ? AND memcell_id = ?').run(input.tenant_id, mcid)
        const vectors = this.#db.prepare('DELETE FROM memcell_embeddings WHERE tenant_id = ? AND memcell_id = ?').run(input.tenant_id, mcid)
        if (replay !== undefined) {
          replay.ftsRowsPurged += Number(fts.changes)
          replay.embeddingsPurged += Number(vectors.changes)
        }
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
        const fts = this.#db.prepare('DELETE FROM mental_models_fts WHERE tenant_id = ? AND model_id = ?').run(input.tenant_id, mmid)
        const vectors = this.#db.prepare('DELETE FROM mental_model_embeddings WHERE tenant_id = ? AND model_id = ?').run(input.tenant_id, mmid)
        if (replay !== undefined) {
          replay.ftsRowsPurged += Number(fts.changes)
          replay.embeddingsPurged += Number(vectors.changes)
        }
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
            centroid_vector: undefined,
            cluster_count: 1,
          }
          this.#db
            .prepare(
              `UPDATE mental_models
               SET retention_status = 'purged', title = '[PURGED]', content = '', dirty = 1,
                   centroid_vector_blob = NULL, cluster_count = 1, record_json = ?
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
        ...physicallyRetiredRevisions,
        ...delProcs,
      ])
      if (input.delete_entire_namespace || purgedIds.size > 0) {
        const rows = queryAllRows(
          this.#db,
          'SELECT edge_json FROM relation_edges WHERE tenant_id = ? AND namespace = ?',
          input.tenant_id,
          input.namespace,
        )
        const removeEdge = this.#db.prepare('DELETE FROM relation_edges WHERE tenant_id = ? AND edge_id = ?')
        for (const row of rows) {
          const edge = parseJsonGuarded(row['edge_json'], 'relation_edges.edge_json', isGraphRelationEdge)
          if (
            input.delete_entire_namespace
            || purgedIds.has(edge.source_id)
            || purgedIds.has(edge.target_id)
            || (edge.fact_id !== undefined && (delFacts.has(edge.fact_id) || revalFacts.has(edge.fact_id)))
            || edge.source_refs.some(ref =>
              delObs.has(ref.observation_id)
              || (ref.original_source_id !== undefined && purgedIds.has(ref.original_source_id))
              || (ref.passage_id !== undefined && delPassages.has(ref.passage_id)))
          ) {
            delEdges.add(edge.edge_id)
            removeEdge.run(input.tenant_id, edge.edge_id)
          }
        }
      }

      purgeV9ClosureInTx(this.#db, {
        tenant_id: input.tenant_id,
        namespace: input.namespace,
        deletion_epoch: nextEpoch,
        purged_fact_ids: delFacts,
        delete_entire_namespace: input.delete_entire_namespace,
        now_iso: input.now_iso,
      })

      let cacheKeysInvalidated = 0
      if (purgedIds.size > 0) {
        for (const r of queryAllRows(this.#db, 'SELECT run_id, input_source_ids_json FROM model_runs WHERE tenant_id = ?', input.tenant_id)) {
          const ids = parseJsonStringArray(r['input_source_ids_json'], 'model_runs.input_source_ids_json')
          if (ids.some(id => purgedIds.has(id) || purgedIds.has(extractRawObjectId(id)))) {
            this.#db.prepare('DELETE FROM model_runs WHERE tenant_id = ? AND run_id = ?').run(input.tenant_id, colString(r['run_id']))
            cacheKeysInvalidated += 1
          }
        }
      }

      for (const r of queryAllRows(this.#db, 'SELECT session_id, state_json FROM working_state WHERE tenant_id = ? AND namespace = ?', input.tenant_id, input.namespace)) {
        const ws = parseJsonGuarded(r['state_json'], 'working_state.state_json', isWorkingState)
        const cleaned = this.#pruneWorkingStateInTx({
          ...ws,
          tenant_id: input.tenant_id,
          namespace: input.namespace,
          session_id: colString(r['session_id']),
        })
        if (JSON.stringify(ws) === JSON.stringify(cleaned)) continue
        const settled: WorkingState = { ...cleaned, updated_at: input.now_iso, version: ws.version + 1 }
        this.#db
          .prepare(
            `UPDATE working_state SET state_json = ?, version = ?, updated_at = ?
             WHERE tenant_id = ? AND namespace = ? AND session_id = ?`,
          )
          .run(JSON.stringify(settled), settled.version, input.now_iso, input.tenant_id, input.namespace, colString(r['session_id']))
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
   * List recorded deletions in the given namespaces, newest first.
   * @param tenantId - Tenant identifier.
   * @param namespaces - namespaces the caller may read.
   * @param limit - most receipts to return.
   * @returns ids and counts from each stored closure.
   */
  async listDeletionReceipts(
    tenantId: string, namespaces: readonly QualifiedNamespace[], limit: number,
  ): Promise<readonly StoredDeletionReceipt[]> {
    if (namespaces.length === 0) return []
    return queryAllRows(
      this.#db,
      `SELECT receipt_id, deletion_epoch, closure_json, completed_at FROM deletion_receipts
       WHERE tenant_id = ? AND namespace IN (${namespaces.map(() => '?').join(', ')})
       ORDER BY completed_at DESC LIMIT ?`,
      tenantId,
      ...namespaces,
      limit,
    ).map((row) => {
      const closure = parseJsonObject(row['closure_json'], 'deletion_receipts.closure_json')
      const ids = (key: string): readonly string[] => {
        const value = closure[key]
        return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []
      }
      return {
        receipt_id: colString(row['receipt_id']),
        deletion_epoch: Number(row['deletion_epoch']),
        completed_at: colString(row['completed_at']),
        fact_ids: ids('fact_ids_to_purge'),
        episodes_count: ids('episode_ids').length,
        chunks_count: ids('chunk_ids').length,
        edges_count: ids('relation_edge_ids').length,
        observations_count: ids('observation_ids').length,
        revalidated_count: ids('fact_ids_to_revalidate').length,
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
           DO UPDATE SET task_type = excluded.task_type, input_source_ids_json = excluded.input_source_ids_json,
             cache_key = excluded.cache_key, record_json = excluded.record_json, created_at = excluded.created_at`,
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
   * List the tenant's most recently inserted model runs in insertion order.
   * @param tenantId - Tenant whose runs may be returned.
   * @param limit - Number of recent runs, default 500 and minimum 1.
   * @returns Recent runs from oldest to newest.
   */
  async listModelRuns(tenantId: string, limit = 500): Promise<readonly ModelRunRecord[]> {
    this.#assertOpen()
    const rowLimit = Number.isNaN(limit) ? Number.MAX_SAFE_INTEGER
      : Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.trunc(limit)))
    const rows = queryAllRows(
      this.#db,
      'SELECT run_id, record_json FROM model_runs WHERE tenant_id = ? ORDER BY rowid DESC LIMIT ?',
      tenantId,
      rowLimit,
    )
    return rows.map((row) => {
      const run = parseJsonGuarded(row['record_json'], 'model_runs.record_json', isModelRunRecord)
      if (run.tenant_id !== tenantId || run.run_id !== row['run_id']) {
        throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Stored model run identity does not match its record')
      }
      return run
    }).reverse()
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

  /** Rebuild every FTS5 posting list atomically from its retained text and verify the resulting indexes. */
  rebuildSearchIndexes(): void {
    this.runInTransaction((db) => {
      for (const table of searchIndexes) {
        db.exec(`INSERT INTO ${table}(${table}) VALUES ('rebuild')`)
        db.exec(`INSERT INTO ${table}(${table}) VALUES ('integrity-check')`)
      }
    })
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
    const indexes = queryOneRow(this.#db,
      `SELECT COUNT(*) AS present FROM sqlite_schema WHERE type = 'table' AND name IN (${searchIndexes.map(() => '?').join(',')})`,
      ...searchIndexes)
    const latencyMs = Math.round((performance.now() - start) * 100) / 100
    const ready = okRow !== undefined
    const indexReady = indexes?.['present'] === searchIndexes.length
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
      const existing = queryOneRow(
        this.#db,
        'SELECT * FROM embedding_spaces WHERE tenant_id = ? AND embedding_space_id = ?',
        space.tenant_id,
        space.embedding_space_id,
      )
      if (existing !== undefined) {
        const mismatches: string[] = []
        if (colString(existing['model_id']) !== space.model_id) mismatches.push('model_id')
        if (colString(existing['model_revision']) !== space.model_revision) mismatches.push('model_revision')
        if (colString(existing['tokenizer_revision']) !== space.tokenizer_revision) mismatches.push('tokenizer_revision')
        if (colNumber(existing['dimensions'], -1) !== space.dimensions) mismatches.push('dimensions')
        if (colString(existing['pooling']) !== space.pooling) mismatches.push('pooling')
        if ((colNumber(existing['normalize'], -1) === 1) !== space.normalize) mismatches.push('normalize')
        if (colString(existing['query_template_version']) !== space.query_template_version) {
          mismatches.push('query_template_version')
        }
        if (colString(existing['document_template_version']) !== space.document_template_version) {
          mismatches.push('document_template_version')
        }
        if (mismatches.length > 0) {
          throw new EmbeddedMemoryError(
            'EMBEDDING_SPACE_ERROR',
            `Embedding space "${space.embedding_space_id}" already exists with incompatible fields (${mismatches.join(', ')}); register a new versioned embedding_space_id`,
            { embedding_space_id: space.embedding_space_id, mismatches },
          )
        }
        this.#db
          .prepare('UPDATE embedding_spaces SET status = ? WHERE tenant_id = ? AND embedding_space_id = ?')
          .run(space.status, space.tenant_id, space.embedding_space_id)
        return
      }
      this.#db
        .prepare(
          `INSERT INTO embedding_spaces (
             tenant_id, embedding_space_id, model_id, model_revision, tokenizer_revision, dimensions,
             pooling, normalize, query_template_version, document_template_version, status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    readonly retain_namespaces?: readonly QualifiedNamespace[] | undefined
    readonly retain_session_id?: string | undefined
  }): Promise<MemoryJobRecord | null> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const nowIso = input.now_iso ?? new Date().toISOString()
      const leaseMs = Math.max(this.#spec.runtimePolicy.minLeaseDurationMs, input.lease_duration_ms)
      const leaseUntilIso = new Date(Date.parse(nowIso) + leaseMs).toISOString()
      const namespaces = input.retain_namespaces
      if (namespaces?.length === 0) return null
      const clauses = ['tenant_id = ?']
      const params: SQLInputValue[] = [input.tenant_id]
      if (namespaces === undefined) {
        clauses.push("status IN ('pending', 'retry')", 'available_at <= ?')
        params.push(nowIso)
      } else {
        clauses.push(
          "((status IN ('pending', 'retry') AND available_at <= ?) OR (status = 'running' AND leased_until <= ?))",
          "json_extract(payload_json, '$.projection') = 'retain.v8'",
          `namespace IN (${sqlPlaceholders(namespaces.length)})`,
          `(job_type <> 'segment' OR NOT EXISTS (
             SELECT 1 FROM jobs AS earlier
             WHERE earlier.tenant_id = jobs.tenant_id AND earlier.namespace = jobs.namespace
               AND earlier.job_type = 'segment' AND earlier.status IN ('pending', 'running', 'retry')
               AND json_extract(earlier.payload_json, '$.projection') = 'retain.v8'
               AND json_extract(earlier.payload_json, '$.session_id') = json_extract(jobs.payload_json, '$.session_id')
               AND json_extract(earlier.payload_json, '$.target_seq') < json_extract(jobs.payload_json, '$.target_seq')
           ))`,
        )
        params.push(nowIso, nowIso, ...namespaces)
        if (input.retain_session_id !== undefined) {
          clauses.push("json_extract(payload_json, '$.session_id') = ?")
          params.push(input.retain_session_id)
        }
      }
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
      if (namespaces !== undefined && colNumber(candidate['attempts'], 0) >= colNumber(candidate['max_attempts'], 1)) {
        this.#db.prepare(
          `UPDATE jobs SET status = 'dead', leased_until = NULL, lease_owner = NULL,
             last_error = 'lease_expired', fence = fence + 1, updated_at = ?
           WHERE tenant_id = ? AND job_id = ?`,
        ).run(nowIso, input.tenant_id, jobId)
        const expired = queryOneRow(this.#db, 'SELECT * FROM jobs WHERE tenant_id = ? AND job_id = ?', input.tenant_id, jobId)
        return expired === undefined ? null : this.#mapJobRow(expired)
      }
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
   * Claim a normal Retain trigger within the worker's current writable scopes.
   * @param input - Tenant, scopes, worker identity and lease duration.
   * @returns The scoped claim or null when no work is ready.
   */
  async claimRetainJob(input: ClaimRetainJobInput): Promise<ClaimedRetainJob | null> {
    const jobTypes = input.job_types ?? ['segment', 'encode']
    if (jobTypes.length === 0) return null
    const job = await this.claimNextJob({
      ...input, job_types: jobTypes, retain_namespaces: input.namespaces, retain_session_id: input.session_id,
    })
    if (job === null) return null
    const row = queryOneRow(this.#db, 'SELECT namespace FROM jobs WHERE tenant_id = ? AND job_id = ?', input.tenant_id, job.job_id)
    const namespace = input.namespaces.find(scope => scope === row?.['namespace'])
    if (namespace === undefined) throw new EmbeddedMemoryError('STALE_LEASE', 'Retain claim is no longer visible in its scope')
    return { ...job, namespace }
  }

  /**
   * Settle a Retain trigger under its exact active lease and namespace.
   * @param input - Scoped lease and bounded processing outcome.
   */
  async settleRetainJob(input: SettleRetainJobInput): Promise<void> {
    this.#assertOpen()
    this.runInTransaction(() => {
      const now = new Date()
      const nowIso = now.toISOString()
      this.#assertJobLeaseInTx(input.tenant_id, { ...input, now_iso: nowIso })
      const outcome = input.outcome
      const status = outcome.status === 'complete' ? 'succeeded' : outcome.status === 'revoked' ? 'cancelled'
        : outcome.status === 'partial' || outcome.status === 'invalid' ? 'dead' : 'retry'
      const failed = outcome.status === 'failed'
      const changed = this.#db.prepare(
        `UPDATE jobs SET status = CASE WHEN ? AND attempts >= max_attempts THEN 'dead' ELSE ? END,
           last_error = ?, available_at = ?, leased_until = NULL, lease_owner = NULL, fence = fence + 1,
           attempts = CASE WHEN ? THEN 0 ELSE attempts END, updated_at = ?,
           result_ref_json = CASE WHEN ? IS NULL THEN result_ref_json ELSE ? END
         WHERE tenant_id = ? AND namespace = ? AND job_id = ? AND job_type IN ('segment', 'encode')
           AND json_extract(payload_json, '$.projection') = 'retain.v8'`,
      )
      const progress = 'progress' in outcome ? JSON.stringify(outcome.progress) : null
      const written = changed.run(
        failed ? 1 : 0, status, failed ? outcome.code : outcome.status === 'partial' ? 'SOURCE_ENCODER_LIMIT'
          : outcome.status === 'invalid' ? 'INVALID_RETAIN_JOB' : null,
        failed ? new Date(now.getTime() + outcome.retry_delay_ms).toISOString() : nowIso,
        outcome.status === 'continue' ? 1 : 0, nowIso, progress, progress, input.tenant_id, input.namespace, input.job_id,
      )
      if (written.changes !== 1) throw new EmbeddedMemoryError('STALE_LEASE', 'Retain job lease is outside the current scope')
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
   * Commit one V9 Phase 1-2 extraction and reconciliation window atomically with scope epoch fencing.
   * @param input - Episodes, reconciliation actions, embeddings, and fence metadata.
   * @returns Committed episodes, reconciled facts, incidence/supersession counts, and dirty syntheses.
   */
  async commitV9ExtractionAndReconciliation(input: V9CommitWindowInput): Promise<V9CommitWindowResult> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const completion = input.checkpoint_completion
      if (completion !== undefined) {
        const previous = this.#readRetainCheckpoint(input.tenant_id, input.namespace, completion.session_id)
        if (previous !== null && previous.completed_memcell_ids !== null && completion.seq_start <= previous.seq_end) {
          throw new EmbeddedMemoryError('VERSION_CONFLICT', 'Retain window was already completed by another writer')
        }
      }
      const res = commitV9ExtractionAndReconciliationInTx(this.#db, this.#spec, input)
      if (completion === undefined) return res
      const saved = this.#saveRetainCheckpointInTx(
        {
          tenant_id: input.tenant_id,
          namespace: input.namespace,
          session_id: completion.session_id,
          seq_start: completion.seq_start,
          seq_end: completion.seq_end,
          passage_target_tokens: completion.passage_target_tokens,
          passage_max_tokens: completion.passage_max_tokens,
          reservation_owner: completion.reservation_token,
          completed_memcell_ids: res.episodes.map(e => e.episode_id),
          completed_source_receipt: completion.source_receipt,
          unresolved_transition_count: completion.unresolved_transition_count,
          window_unresolved_transition_count: completion.window_unresolved_transition_count,
        },
        {
          expected_scope_epoch: input.expected_scope_epoch,
          expected_acl_version: input.expected_acl_version,
          observation_ids: input.source_observation_ids,
        },
      )
      return {
        ...res,
        ...(saved.completed_source_summary === undefined ? {} : { completed_source_summary: saved.completed_source_summary }),
      }
    })
  }

  /**
   * Execute space-isolated dense vector search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records.
   * @param input - Query vector, embedding space, authorized scopes, temporal window, and limit.
   * @returns Ranked homogeneous multi-scale hits.
   */
  async searchUnifiedDense(input: V9UnifiedDenseSearchInput): Promise<readonly V9UnifiedStorageHit[]> {
    this.#assertOpen()
    return searchUnifiedDenseInTx(this.#db, this.#spec, input)
  }

  /**
   * Execute multilingual CJK + code FTS5 BM25 search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records.
   * @param input - Query text, authorized scopes, temporal window, and limit.
   * @returns Ranked homogeneous multi-scale hits.
   */
  async searchUnifiedBm25(input: V9UnifiedBm25SearchInput): Promise<readonly V9UnifiedStorageHit[]> {
    this.#assertOpen()
    return searchUnifiedBm25InTx(this.#db, this.#spec, input)
  }

  /**
   * Execute first-class temporal interval overlap search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records.
   * @param input - Authorized scopes, temporal window, cutoff, and limit.
   * @returns Homogeneous hits overlapping `temporal_window`.
   */
  async searchUnifiedTemporal(input: V9UnifiedTemporalSearchInput): Promise<readonly V9UnifiedStorageHit[]> {
    this.#assertOpen()
    return searchUnifiedTemporalInTx(this.#db, input)
  }

  /**
   * Hydrate homogeneous V9 records by canonical `node_id` (`L0:`, `L1:`, `L2:`, `L3:`).
   * @param input - Tenant, authorized scopes, requested IDs, temporal window, and optional space ID.
   * @returns Map of eligible hydrated records keyed by `node_id`.
   */
  async getV9NodesByIds(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly node_ids: readonly string[]
    readonly temporal_window: V9TemporalWindow
    readonly recorded_time_cutoff: string
    readonly embedding_space_id?: string | undefined
  }): Promise<ReadonlyMap<string, V9UnifiedStorageHit>> {
    this.#assertOpen()
    return getV9NodesByIdsInTx(this.#db, input)
  }

  /**
   * Query symmetric forward and reverse entity incidences satisfying bitemporal eligibility `E`.
   * @param input - Tenant, scopes, normalized entity keys, temporal window, and limit.
   * @returns Eligible incidence matches paired with assertions and peer entities.
   */
  async listEligibleIncidencesByEntities(
    input: V9ListEligibleIncidencesInput,
  ): Promise<readonly V9EligibleIncidenceMatch[]> {
    this.#assertOpen()
    return listEligibleIncidencesByEntitiesInTx(this.#db, input)
  }

  /**
   * Load the active scope graph (`L1`, `L2`, incidences, and existing syntheses) for Phase 3 consolidation.
   * @param tenantId - Tenant identifier.
   * @param namespace - Target qualified namespace.
   * @returns Active consolidation graph snapshot.
   */
  async listActiveGraphForConsolidation(
    tenantId: string,
    namespace: QualifiedNamespace,
  ): Promise<V9ActiveConsolidationGraph> {
    this.#assertOpen()
    return listActiveGraphForConsolidationInTx(this.#db, tenantId, namespace)
  }

  /**
   * List active latest L3 `v9_syntheses` across authorized namespaces.
   * @param tenantId - Tenant identifier.
   * @param namespaces - Authorized namespaces.
   * @param communityKey - Optional community key filter.
   * @param dirtyOnly - When true, return only syntheses flagged dirty.
   * @returns Matching active L3 synthesis records.
   */
  async listV9Syntheses(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    communityKey?: string,
    dirtyOnly?: boolean,
  ): Promise<readonly V9SynthesisRecord[]> {
    this.#assertOpen()
    return listV9SynthesesInTx(this.#db, tenantId, namespaces, communityKey, dirtyOnly)
  }

  /**
   * Commit a new revision of an L3 community synthesis or scope rolling summary atomically.
   * @param input - Synthesis text, support groups, optional embedding, and scope fence.
   * @returns Committed latest L3 synthesis record.
   */
  async upsertV9Synthesis(input: V9UpsertSynthesisInput): Promise<V9SynthesisRecord> {
    this.#assertOpen()
    return this.runInTransaction(() => upsertV9SynthesisInTx(this.#db, this.#spec, input))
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
   * Export durable core, Layer 0, and derived-object tombstones for external backup-retention non-resurrection storage.
   * @param tenantId - Optional tenant filter; exports all tenants when omitted.
   * @returns Immutable list of durable tombstones.
   */
  async exportTombstones(tenantId?: string): Promise<readonly DurableEmbeddedTombstone[]> {
    return this.#readTombstones(tenantId)
  }

  /**
   * Capture tombstones and current fact controls before closing for backup replacement.
   * @returns The latest tombstones and controls. A failed export leaves the handle open.
   */
  closeForRestore(): {
    readonly tombstones: readonly DurableEmbeddedTombstone[]
    readonly factControls: readonly DurableEmbeddedFactControl[]
  } {
    const tombstones = this.#readTombstones()
    const factControls = queryAllRows(this.#db, 'SELECT * FROM fact_controls').map(row => ({
      tenantId: colString(row['tenant_id']),
      namespace: parseQualifiedNamespace(row['namespace']),
      factId: colString(row['fact_id']),
      paused: row['paused'] === 1,
      pinned: row['pinned'] === null ? null : row['pinned'] === 1,
      updatedAt: colString(row['updated_at']),
    }))
    this.close()
    return { tombstones, factControls }
  }

  #readTombstones(tenantId?: string): readonly DurableEmbeddedTombstone[] {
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
    const v9Rows = tenantId === undefined
      ? queryAllRows(this.#db, 'SELECT * FROM v9_tombstones ORDER BY deleted_at ASC, tombstone_id ASC')
      : queryAllRows(this.#db, 'SELECT * FROM v9_tombstones WHERE tenant_id = ? ORDER BY deleted_at ASC, tombstone_id ASC', tenantId)
    const fencesByTombstone = new Map<string, FactClosureFence[]>()
    const fenceRows = tenantId === undefined
      ? queryAllRows(this.#db, 'SELECT * FROM fact_closure_fences ORDER BY fact_id, revised_revision')
      : queryAllRows(this.#db, 'SELECT * FROM fact_closure_fences WHERE tenant_id = ? ORDER BY fact_id, revised_revision', tenantId)
    for (const row of fenceRows) {
      const key = JSON.stringify([row['tenant_id'], row['namespace'], row['tombstone_id']])
      const fences = fencesByTombstone.get(key) ?? []
      fences.push({
        fact_id: colString(row['fact_id']),
        prior_revision: colNumber(row['prior_revision']),
        revised_revision: colNumber(row['revised_revision']),
        recorded_cutoff: colString(row['recorded_cutoff']),
      })
      fencesByTombstone.set(key, fences)
    }
    const mapRow = (r: SqliteRowRecord): DurableEmbeddedTombstone => ({
      tenant_id: colString(r['tenant_id']),
      tombstone_id: colString(r['tombstone_id']),
      namespace: parseQualifiedNamespace(r['namespace']),
      target_type: parseTombstoneTargetType(r['target_type']),
      target_id: colString(r['target_id']),
      ...(typeof r['target_revision'] === 'number' ? { target_revision: r['target_revision'] } : {}),
      deletion_epoch: colNumber(r['deletion_epoch'], 1),
      authorized_request_id: typeof r['authorized_request_id'] === 'string' ? r['authorized_request_id'] : 'v9_closure',
      deleted_at: colString(r['deleted_at']),
      closure_fences: fencesByTombstone.get(JSON.stringify([r['tenant_id'], r['namespace'], r['tombstone_id']])),
    })
    return [...coreRows.map(mapRow), ...l0Rows.map(mapRow), ...v3Rows.map(mapRow), ...v9Rows.map(mapRow)].sort(
      (a, b) => (a.deleted_at < b.deleted_at ? -1 : a.deleted_at > b.deleted_at ? 1 : 0)
        || (a.tombstone_id < b.tombstone_id ? -1 : a.tombstone_id > b.tombstone_id ? 1 : 0),
    )
  }

  /**
   * Read authoritative flag and evidence matches in one SQLite statement.
   * @param input - authorized scopes and candidate fact and observation identifiers.
   * @returns the candidate policy and monotonic revisions of its scopes.
   */
  async readFactControls(input: FactControlRead): Promise<FactControlSnapshot> {
    this.#assertOpen()
    const rows = queryAllRows(this.#db, `
      WITH scopes AS (SELECT DISTINCT value AS namespace FROM json_each(?)),
      ids AS (SELECT value AS fact_id FROM json_each(?)),
      sources AS (SELECT value AS observation_id FROM json_each(?))
      SELECT 'revision' AS kind, s.namespace AS id, NULL AS paused, NULL AS pinned,
             COALESCE(c.fact_control_epoch, 0) AS epoch, COALESCE(c.deletion_epoch, 0) AS deletion_epoch,
             COALESCE(c.acl_version, 1) AS acl_version,
             CASE WHEN EXISTS (SELECT 1 FROM fact_controls p WHERE p.tenant_id = c.tenant_id
               AND p.namespace = s.namespace AND p.paused = 1) THEN c.next_log_position ELSE 0 END AS lineage_epoch
      FROM scopes s LEFT JOIN scope_state c ON c.namespace = s.namespace AND c.tenant_id = ?
      UNION ALL
      SELECT 'fact', c.fact_id, c.paused, c.pinned, NULL, NULL, NULL, NULL
      FROM fact_controls c JOIN ids USING (fact_id) JOIN scopes USING (namespace)
      WHERE c.tenant_id = ?
      UNION ALL
      SELECT DISTINCT 'observation', e.parent_id, NULL, NULL, NULL, NULL, NULL, NULL
      FROM sources o JOIN evidence_edges e ON e.parent_id = o.observation_id
      JOIN fact_controls c ON c.tenant_id = e.tenant_id AND c.namespace = e.namespace AND c.fact_id = e.child_id
      JOIN scopes s ON s.namespace = e.namespace
      WHERE e.tenant_id = ? AND e.parent_type = 'observation' AND e.child_type = 'fact' AND c.paused = 1
      ORDER BY kind, id
    `, JSON.stringify(input.namespaces), JSON.stringify(input.fact_ids), JSON.stringify(input.observation_ids),
    input.tenant_id, input.tenant_id, input.tenant_id)
    return {
      revision: JSON.stringify(rows.filter(row => row['kind'] === 'revision').map(row =>
        [row['id'], row['epoch'], row['lineage_epoch']])),
      scope_revision: JSON.stringify(rows.filter(row => row['kind'] === 'revision').map(row =>
        [row['id'], row['deletion_epoch'], row['acl_version']])),
      acl_revision: JSON.stringify(rows.filter(row => row['kind'] === 'revision').map(row => [row['id'], row['acl_version']])),
      facts: rows.filter(row => row['kind'] === 'fact').map(row => ({
        fact_id: colString(row['id']),
        paused: row['paused'] === 1,
        pinned: row['pinned'] === null ? null : row['pinned'] === 1,
      })),
      blocked_observation_ids: rows.filter(row => row['kind'] === 'observation').map(row => colString(row['id'])),
    }
  }

  /**
   * Set a flag only while the fact and its current evidence remain in an authorized scope.
   * @param input - scoped edit, actor and client.
   * @returns whether the target fact is still eligible for the edit.
   */
  async writeFactControl(input: FactControlWrite): Promise<boolean> {
    this.#assertOpen()
    return this.runInTransaction(() => {
      const row = queryOneRow(this.#db, `
        SELECT record_json FROM fact_versions
        WHERE tenant_id = ? AND fact_id = ? AND namespace IN (SELECT value FROM json_each(?))
          AND retention_status IN ('active', 'archived')
        ORDER BY revision DESC LIMIT 1
      `, input.tenant_id, input.fact_id, JSON.stringify(input.namespaces))
      if (row === undefined || this.#isTombstonedInTx(input.tenant_id, input.fact_id)) return false
      const fact = parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isFactVersionRecord)
      if (this.#isTombstonedInTx(input.tenant_id, fact.namespace) || fact.source_refs.length === 0) return false
      const sourceUnavailable = hasGroupedAssertionRefs(fact.source_refs)
        ? this.#projectFactAssertionInTx(fact) === undefined
        : fact.source_refs.some((ref) => {
          if (this.#isTombstonedInTx(input.tenant_id, ref.observation_id)) return true
          return queryOneRow(this.#db, `
            SELECT 1 FROM observations WHERE tenant_id = ? AND namespace = ? AND observation_id = ?
              AND retention_status IN ('active', 'archived')
          `, input.tenant_id, fact.namespace, ref.observation_id) === undefined
        })
      if (sourceUnavailable) return false
      const nowIso = new Date().toISOString()
      const column = input.control === 'paused' ? 'paused' : 'pinned'
      const result = this.#db.prepare(`
        INSERT INTO fact_controls (tenant_id, namespace, fact_id, ${column}, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (tenant_id, namespace, fact_id) DO UPDATE SET
          ${column} = excluded.${column}, updated_at = excluded.updated_at
        WHERE fact_controls.${column} IS NOT excluded.${column}
      `).run(input.tenant_id, fact.namespace, input.fact_id, Number(input.enabled), nowIso)
      if (result.changes === 0) return true
      this.#db.prepare(`
        UPDATE scope_state SET fact_control_epoch = fact_control_epoch + 1
        WHERE tenant_id = ? AND namespace = ?
      `).run(input.tenant_id, fact.namespace)
      this.#db.prepare(`
        INSERT INTO audit_log (tenant_id, audit_id, namespace, actor_id, action_type, target_id, detail_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(input.tenant_id, mintId('audit'), fact.namespace, input.actor_id, `fact.${column}`, input.fact_id,
        JSON.stringify({ enabled: input.enabled, client_id: input.client_id }), nowIso)
      return true
    })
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
    const backup = new DatabaseSync(input.backupPath, { readOnly: true })
    try {
      const identity = queryOneRow(backup, `SELECT COUNT(*) AS tables FROM sqlite_schema
        WHERE type = 'table' AND name IN ('meta', 'scope_state', 'observations')
        HAVING COUNT(*) = 3`)
      if (identity === undefined) {
        throw new EmbeddedMemoryError('VALIDATION_FAILED', 'The backup is missing the Orsus memory database tables')
      }
    } finally {
      backup.close()
    }
    mkdirSync(dirname(input.targetPath), { recursive: true })
    rmSync(`${input.targetPath}-wal`, { force: true })
    rmSync(`${input.targetPath}-shm`, { force: true })
    copyFileSync(input.backupPath, input.targetPath)

    const nowIso = input.nowIso ?? new Date().toISOString()
    const restored = new EmbeddedMemoryStorage({ dbPath: input.targetPath, sourceSpanMaxCodePoints: input.sourceSpanMaxCodePoints })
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

      const ledger = new Map<string, DurableEmbeddedTombstone>()
      for (const item of [...restored.#readTombstones(), ...input.tombstones]) {
        const key = JSON.stringify([item.tenant_id, item.tombstone_id])
        const existing = ledger.get(key)
        const closureFences = item.closure_fences ?? (existing?.namespace === item.namespace
          && existing.target_type === item.target_type && existing.target_id === item.target_id
          && existing.deletion_epoch === item.deletion_epoch ? existing.closure_fences : undefined)
        ledger.set(key, { ...item, ...(closureFences === undefined ? {} : { closure_fences: closureFences }) })
      }
      const scopes = new Map<string, { tenantId: string; namespace: QualifiedNamespace; items: DurableEmbeddedTombstone[] }>()
      for (const t of ledger.values()) {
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

        const replay = { tombstones: bucket.items, ftsRowsPurged: 0, embeddingsPurged: 0 }
        const replayResult = restored.#executeDeletionClosure({
          tenant_id: bucket.tenantId,
          namespace: bucket.namespace,
          request_id: `restore_replay:${bucket.tenantId}:${bucket.namespace}:${nowIso}`,
          observation_ids: obsIds,
          episode_ids: epIds,
          fact_ids: factIds,
          delete_entire_namespace: deleteEntireNamespace,
          now_iso: nowIso,
        }, replay)
        ftsRowsPurged += replay.ftsRowsPurged
        embeddingsPurged += replay.embeddingsPurged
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
            if (t.target_type === 'observation' || t.target_type === 'passage') {
              restored.#writeClosureFencesInTx(t.tenant_id, t.namespace, t.tombstone_id, t.closure_fences ?? [])
            }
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
            } else if (t.target_type === 'v9_episode' || t.target_type === 'v9_synthesis') {
              const targetRevision = typeof t.target_revision === 'number' ? t.target_revision : null
              db.prepare(
                `INSERT OR IGNORE INTO v9_tombstones (
                   tenant_id, tombstone_id, namespace, target_type, target_id, target_revision, deletion_epoch, deleted_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              ).run(
                t.tenant_id,
                t.tombstone_id,
                t.namespace,
                t.target_type,
                t.target_id,
                targetRevision,
                t.deletion_epoch,
                t.deleted_at,
              )
              if (t.target_type === 'v9_episode') {
                db.prepare(
                  `UPDATE v9_episodes
                   SET narrative_text = '[PURGED]', support_groups_json = '[]', retention_status = 'purged',
                       recorded_to = COALESCE(recorded_to, ?)
                   WHERE tenant_id = ? AND episode_id = ?`,
                ).run(nowIso, t.tenant_id, t.target_id)
                ftsRowsPurged += Number(
                  db.prepare('DELETE FROM v9_episodes_fts WHERE tenant_id = ? AND episode_id = ?').run(t.tenant_id, t.target_id).changes,
                )
                embeddingsPurged += Number(
                  db.prepare('DELETE FROM v9_episode_embeddings WHERE tenant_id = ? AND episode_id = ?').run(t.tenant_id, t.target_id).changes,
                )
              } else {
                db.prepare(
                  `UPDATE v9_syntheses
                   SET summary_text = '[PURGED]', support_groups_json = '[]', dirty = 1, is_latest = 0,
                       retention_status = 'purged', recorded_to = COALESCE(recorded_to, ?)
                   WHERE tenant_id = ? AND synthesis_id = ? AND (? IS NULL OR revision = ?)`,
                ).run(nowIso, t.tenant_id, t.target_id, targetRevision, targetRevision)
                ftsRowsPurged += Number(
                  db.prepare('DELETE FROM v9_syntheses_fts WHERE tenant_id = ? AND synthesis_id = ? AND (? IS NULL OR revision = ?)')
                    .run(t.tenant_id, t.target_id, targetRevision, targetRevision).changes,
                )
                embeddingsPurged += Number(
                  db.prepare('DELETE FROM v9_synthesis_embeddings WHERE tenant_id = ? AND synthesis_id = ? AND (? IS NULL OR revision = ?)')
                    .run(t.tenant_id, t.target_id, targetRevision, targetRevision).changes,
                )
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
                     (object_kind = 'fact' AND EXISTS (SELECT 1 FROM fact_versions f
                       WHERE f.tenant_id = ? AND f.namespace = memory_fts.namespace AND f.fact_id = memory_fts.object_id
                         AND f.revision = memory_fts.revision AND f.retention_status IN ('tombstoned', 'purged')))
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
                     (object_kind = 'fact' AND EXISTS (SELECT 1 FROM fact_versions f
                       WHERE f.tenant_id = ? AND f.namespace = embedding_records.namespace AND f.fact_id = embedding_records.object_id
                         AND f.revision = embedding_records.revision AND f.retention_status IN ('tombstoned', 'purged')))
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

      if (input.factControls !== undefined && input.factControls.length > 0) {
        restored.runInTransaction((db) => {
          const apply = db.prepare(`
            INSERT INTO fact_controls (tenant_id, namespace, fact_id, paused, pinned, updated_at)
            SELECT ?, ?, ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM fact_versions
              WHERE tenant_id = ? AND namespace = ? AND fact_id = ? AND retention_status IN ('active', 'archived'))
            ON CONFLICT (tenant_id, namespace, fact_id) DO UPDATE SET
              paused = excluded.paused, pinned = excluded.pinned, updated_at = excluded.updated_at
            WHERE excluded.updated_at >= fact_controls.updated_at
          `)
          for (const flag of input.factControls ?? []) {
            apply.run(flag.tenantId, flag.namespace, flag.factId, Number(flag.paused),
              flag.pinned === null ? null : Number(flag.pinned), flag.updatedAt, flag.tenantId, flag.namespace, flag.factId)
          }
        })
      }

      for (const bucket of scopes.values()) {
        await restored.setReadBarrier(bucket.tenantId, bucket.namespace, null)
      }

      return {
        targetPath: input.targetPath,
        tombstonesReplayed: ledger.size,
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
