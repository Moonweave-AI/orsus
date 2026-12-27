/**
 * Public entry point for `@moonweaveai/orsus-experimental-memory-embedded`.
 * Zero-Docker, zero-native-addon embedded memory storage backed by Node's built-in
 * `node:sqlite` (`DatabaseSync`), SQLite FTS5 multilingual+code BM25, Layer 0 lossless passages,
 * structured trajectories, space-isolated vector search, full bitemporal/concurrency/deletion
 * guarantees, and backup-first legacy `memory.sqlite` migration.
 * @module @moonweaveai/orsus-experimental-memory-embedded
 */

export {
  DEFAULT_FTS_TOKENIZER_SPEC,
  DEFAULT_VECTOR_GUARD_SPEC,
  resolveEmbeddedMemoryConfig,
} from './config.ts'
export type {
  EmbeddedAngularSearchConfig,
  EmbeddedFtsTokenizerConfig,
  EmbeddedJournalMode,
  EmbeddedRuntimePolicyConfig,
  EmbeddedVectorGuardConfig,
  OpenEmbeddedDbOptions,
  ResolvedEmbeddedAngularSearchSpec,
  ResolvedEmbeddedFtsTokenizerSpec,
  ResolvedEmbeddedMemorySpec,
  ResolvedEmbeddedRuntimePolicySpec,
  ResolvedEmbeddedVectorGuardSpec,
} from './config.ts'
export { classifyLegacyRetainOccurrence } from './retain-occurrence.ts'
export {
  applicabilityQualifierNames, claimApplicability, CLAIM_SOURCE_QUALIFIERS, sharesClaimApplicability,
} from './claim-identity.ts'
export { EmbeddedMemoryError } from './errors.ts'
export {
  groupAssertionSourceRefs, mergeAssertionSourceRefs, selectSufficientAssertionRefs,
} from './assertion-source-groups.ts'
export {
  isMultimodalRefArray, isQualifiedNamespace, isReaderEvidenceReceipt, isSceneCueProjection, isSourceDerivationGroup,
} from './row-parsers.ts'
export type { EmbeddedMemoryErrorCode } from './errors.ts'
export {
  advanceContiguousWatermark,
  buildCjkLexicalIndexText,
  buildCodeIdentifierIndexText,
  buildSafeFts5MatchQuery,
  canonicalJson,
  cosineSimilarityBlob,
  decodeVectorFloat32Blob,
  encodeVectorFloat32Blob,
  initialAuthoredFactStatus,
  isFactBitemporallyVisible,
  isPassageBitemporallyVisible,
  mintId,
  passageEventBounds,
  sha256Hex,
  validIntervalsOverlap,
  validateAndNormVector,
} from './lexical.ts'
export {
  isOpaqueLegacyIdentifier,
  migrateLegacyMemorySqlite,
  sanitizeLegacyMemoryText,
} from './legacy-migration.ts'
export type { LegacyMigrationOptions, LegacyMigrationReport } from './legacy-migration.ts'
export { EMBEDDED_SCHEMA_VERSION, openEmbeddedDatabase, runImmediateTransaction } from './schema.ts'
export { createEmbeddedMemoryStorage, EmbeddedMemoryStorage } from './storage.ts'
export type { DurableEmbeddedFactControl } from './storage.ts'
export { WorkerEmbeddedStorage } from './worker-client.ts'
export type { EmbeddedStorageThreadLimits } from './worker-client.ts'
export type {
  ApplyFeedbackAtomicInput,
  ApplyFeedbackAtomicResult,
  DualIndexShadowCompareResult,
  EmbeddedMemoryStorageOptions,
  JobLeaseAssertion,
  RestoreWithTombstoneReplayInput,
  RestoreWithTombstoneReplayReport,
} from './storage.ts'
export type {
  ActionOutcomePredicate,
  AdjacentMemCellsInput,
  AtomicConsolidationCommitInput,
  AtomicIngestCommitInput,
  AtomicIngestCommitResult,
  AuthorizedScope,
  ClaimRetainJobInput,
  ClaimedRetainJob,
  CommitMemCellResult,
  CommitRawPassagesInput,
  CommitRawPassagesResult,
  DeletionClosure,
  DurableEmbeddedTombstone,
  EmbeddedEmbeddingSpace,
  EmbeddedProjectionOffset,
  EntityAliasResult,
  EntityAliasRow,
  EpisodeChunk,
  EpisodeRecord,
  EpisodeSpan,
  EpistemicKind,
  EpistemicSpeakerRole,
  EpistemicStatus,
  ExposureReceipt,
  ExposureReceiptReader,
  ExtractionMode,
  FactClosureFence,
  RetainFallbackCommitResult,
  RetainFallbackDeferralReason,
  FactVersionRecord,
  FeedbackEvent,
  FeedbackItemVector,
  FetchPassageWindowInput,
  FsrsMemoryState,
  GraphProjectionResult,
  GraphRelationEdge,
  InvalidateGraphEdgesInput,
  KnowledgeActionKind,
  FactByIdReadOptions,
  FactReadSnapshot,
  ListActiveFactsBySubjectInput,
  ListFactsInput,
  ListMentalModelsInput,
  MarkMemCellsSupersededInput,
  MarkMentalModelsDirtyInput,
  MemCellBm25SearchInput,
  MemCellDenseSearchInput,
  MemCellRecord,
  MemCellSearchHit,
  EnqueueMemoryJobInput,
  MemoryJobRecord,
  RejectedPiece,
  RejectedPieceInput,
  MemoryNamespaceKind,
  MemoryRelationKind,
  MemoryUtilityRecord,
  MentalModelBm25SearchInput,
  MentalModelDenseSearchInput,
  MentalModelKind,
  MentalModelRecord,
  SceneCue,
  SceneCueProjection,
  MentalModelSearchHit,
  ModelRunRecord,
  MultimodalEvidenceRef,
  NormalizedProposition,
  NormalizedTimestamp,
  ObservationRecord,
  PassageBm25SearchInput,
  PassageDenseSearchInput,
  PassageSearchHit,
  PresentedSourceGroup,
  PresentedSourceSpan,
  ProceduralMemoryRecord,
  ProcedureValidationStatus,
  ProcessingStatus,
  PropositionPolarity,
  PropositionRelation,
  ProposedKnowledgeAction,
  QualifiedNamespace,
  RawPassageRecord,
  ReaderEvidenceReceipt,
  ResolvedTimeAnchor,
  RetentionStatus,
  RetrievalCandidate,
  MentalModelRevisionMatch,
  MentalModelWriteFence,
  RetainCheckpoint,
  RetainSessionSourceSummary,
  RetainSourceDisposition,
  RetainWindowSourceReceipt,
  RetainMemCellFence,
  RetainScopeFence,
  ReviewHistoryEntry,
  SettleRetainJobInput,
  SlotCardinality,
  SourceKind,
  SourceDerivationGroup,
  SourceRef,
  SpanInformationClass,
  StorageBm25SearchInput,
  StorageDenseSearchInput,
  StorageSearchHit,
  SummaryClaim,
  TimeBasis,
  TimePrecision,
  TimeQuality,
  TimeRangeSearchInput,
  TimeRangeSearchResult,
  TrajectoryOutcome,
  TrajectoryRecord,
  TrajectorySearchInput,
  UpsertMemCellEmbeddingsInput,
  SourceEmbeddingCursor,
  SourceEmbeddingPageInput,
  SourceEmbeddingPageRow,
  SourcePassageLookupInput,
  UpsertPassageEmbeddingsInput,
  ValidTimeFilter,
  WatermarkSnapshot,
  WorkingConstraint,
  WorkingPendingAction,
  WorkingState,
  WritePolicyRecord,
} from './types.ts'
export { commitWorkingState, pruneWorkingState } from './working-state.ts'

export { timelineSourcesFit } from './timeline-source-time.ts'
export type { FactControls, FactControlRead, FactControlSnapshot, FactControlWrite } from './types.ts'

export { createObservationCitationResolver } from './observation-citations.ts'

export type { ReaderFeedbackEffects, ReaderFeedbackTarget } from './reader-feedback.ts'
export { replayReaderUtility } from './reader-feedback.ts'
export type { ReaderProbe } from './reader-feedback.ts'
export { factClosureSources, factClosureSourceRevoked, purgeFactClosureRevision } from './fact-closures.ts'

export {
  copyRetainWindowSourceReceipt,
  isRetainSessionSourceSummary,
  isRetainWindowSourceReceipt,
  summarizeRetainSources,
} from './retain-window-source-receipts.ts'

export { partitionDiscourseUnits, type AtomicDiscourseSpan } from './discourse.ts'
export {
  isV9BitemporallyEligible,
  normalizeV9EntityKey,
  resolveWorstV9Trust,
  type V9TrustLevel,
} from './v9-types.ts'
export type {
  V9ActiveConsolidationGraph,
  V9CheckpointCompletionInput,
  V9CommitEpisodeInput,
  V9CommitWindowInput,
  V9CommitWindowResult,
  V9EligibleIncidenceMatch,
  V9EntityIncidenceRecord,
  V9EpisodeRecord,
  V9ListEligibleIncidencesInput,
  V9MemoryGranularity,
  V9ReconcileCommitAction,
  V9RelationTriple,
  V9SynthesisRecord,
  V9TemporalWindow,
  V9UnifiedBm25SearchInput,
  V9UnifiedDenseSearchInput,
  V9UnifiedSearchBaseInput,
  V9UnifiedStorageHit,
  V9UnifiedTemporalSearchInput,
  V9UpsertSynthesisInput,
} from './v9-types.ts'
export type { DeletionClosureOutcome, DeletionClosureRequest, MemoryHistoryRecord, ReadFinalizationInput } from './types.ts'
export { memcellCandidate, rawPassageCandidate, trajectoryCandidate } from './source-candidates.ts'
