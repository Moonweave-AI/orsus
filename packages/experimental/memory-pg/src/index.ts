/** PostgreSQL + pgvector + ParadeDB BM25 storage, transactions, RLS, and deletion closure for the Agent Memory System. */

export {
  PgConnectionManager,
  appendNamespaceChangeLog,
  asPgDatabaseError,
  lockAdvisoryKeys,
  lockScopeStates,
  mapScopeStateRow,
  parseNullablePgInt,
  parsePgInt,
  registerMemoryObjectVersion,
  sortUniqueIds,
  toUtcDate,
  validateTenantContext,
} from './connection.ts'
export type { PgDatabaseErrorLike } from './connection.ts'

export { partitionPgDiscourseUnits, type PgAtomicDiscourseSpan } from './discourse.ts'
export {
  V9UnifiedClsRepository,
  type PgV9CheckpointCompletionInput,
  type PgV9CommitEpisodeInput,
  type PgV9CommitWindowInput,
  type PgV9CommitWindowResult,
  type PgV9EntityIncidenceRow,
  type PgV9EpisodeRow,
  type PgV9Granularity,
  type PgV9IncidenceMatch,
  type PgV9ReconcileActionInput,
  type PgV9RelationTriple,
  type PgV9SourceRef,
  type PgV9SynthesisRow,
  type PgV9TemporalWindow,
  type PgV9UnifiedHit,
  type PgV9UpsertSynthesisInput,
} from './repos/v9-unified-cls.ts'
export { PgMemoryEngine, createPgMemoryEngine } from './engine.ts'
export { resolveDenseSearchPolicy } from './dense-search.ts'
export type { PgHealthReport } from './engine.ts'

export {
  AuthorizationError,
  ConflictError,
  DeletionEpochConflictError,
  EmbeddingSpaceError,
  MemoryPgError,
  NotFoundError,
  ObservationIdentityConflictError,
  ReadBarrierActiveError,
  StaleLeaseError,
  ValidationError,
} from './errors.ts'

export {
  advisoryLockKeyInt64,
  canonicalJson,
  canonicalizeContent,
  computeContentSha256,
  computeDedupKey,
  computePropositionKey,
  computeSegmentationJobKey,
  computeSlotKey,
  computeVectorL2Norm,
  formatPgVectorLiteral,
  mintId,
  sha256Hex,
} from './hashing.ts'

export {
  MEMORY_PG_MIGRATIONS,
  MIGRATION_001_SQL,
  MIGRATION_002_RLS_SQL,
  MIGRATION_003_LAYER0_SQL,
  MIGRATION_004_V3_SQL,
  runMigrations,
} from './migrations/index.ts'
export type { MigrationRunSummary, SqlMigration } from './migrations/index.ts'

export { DeletionRepository } from './repos/deletion.ts'
export type { DurableTombstoneEntry, ExecuteDeletionInput, FactClosureFence } from './repos/deletion.ts'

export { EpisodeRepository } from './repos/episodes.ts'
export type {
  CreateEpisodeInput,
  CreateEpisodeSpanInput,
  EpisodeRecord,
  EpisodeSpanRecord,
} from './repos/episodes.ts'

export { FactRepository, requireCurrentFactInTx } from './repos/facts.ts'

export {
  FeedbackRepository,
  resolveFeedbackRepositoryConfig,
} from './repos/feedback.ts'
export type {
  ApplyFeedbackInput,
  ApplyFeedbackResult,
  FeedbackRepositoryConfig,
  MemoryUtilityRecord,
  ResolvedFeedbackRepositorySpec,
  ReviewFeedbackItem,
  ReviewHistoryRecord,
  UtilityFeedbackItem,
} from './repos/feedback.ts'

export {
  JobRepository,
  enqueueJobInTx,
  lockAndAssertJobLeaseInTx,
  markJobSucceededInTx,
} from './repos/jobs.ts'
export type { ClaimedJobLease, EnqueueJobInput, LeaseReapSummary } from './repos/jobs.ts'

export { ObservationRepository } from './repos/observations.ts'
export type { SessionStateRecord, WorkingStateRecord } from './repos/observations.ts'

export {
  PassageAndTrajectoryRepository,
  resolvePassageRepositoryConfig,
} from './repos/passages.ts'
export type {
  PassageRepositoryConfig,
  PgCommitPassagesInput,
  PgRawPassageRow,
  PgSaveTrajectoryInput,
  PgTrajectoryRow,
  ResolvedPassageRepositorySpec,
} from './repos/passages.ts'

export { AuxiliaryRepository } from './repos/procedures.ts'
export type {
  AuthorizedGraphEdge,
  CreateProcedureInput,
  CreateRelationEdgeInput,
  RecordModelRunInput,
} from './repos/procedures.ts'

export { ProjectionRepository, advanceContiguousWatermark } from './repos/projections.ts'
export type {
  NamespaceChangeLogEntry,
  OutboxEventRecord,
  ProjectionPositionOutcome,
} from './repos/projections.ts'

export { ReadGateRepository } from './repos/read-gate.ts'

export { OpenSearchBm25Adapter, SearchRepository } from './repos/search.ts'
export type {
  Bm25SearchQuery,
  DenseSearchQuery,
  OpenSearchBm25Config,
  RegisterEmbeddingSpaceInput,
  ShadowReadComparisonResult,
  SwitchEmbeddingSpaceResult,
  UpsertEmbeddingInput,
  UpsertSearchDocumentInput,
} from './repos/search.ts'

export { ScopeRepository } from './repos/scopes.ts'
export type { EnsureScopeInput } from './repos/scopes.ts'

export {
  MemCellAndMentalModelRepository,
  resolveMemCellRepositoryConfig,
} from './repos/v3-memcells.ts'
export type {
  MemCellRepositoryConfig,
  PgCommitMemCellInput,
  PgMemCellRow,
  PgMentalModelKind,
  PgMentalModelRow,
  PgUpsertMentalModelInput,
  ResolvedMemCellRepositorySpec,
} from './repos/v3-memcells.ts'

export type {
  AppliedFactActionResult,
  ConsolidationCommitRequest,
  ConsolidationCommitResult,
  ConsolidationFactAction,
  DeletionReceiptRecord,
  DeletionTarget,
  EmbeddingSpaceRecord,
  EmbeddingStorageType,
  EpistemicKind,
  EpistemicStatus,
  FactCardinality,
  FactEvidenceLink,
  FactVersionRecord,
  GraphRelationType,
  IngestObservationInput,
  IngestObservationReceipt,
  IngestionWatermarks,
  InvalidateFactAction,
  JobRecord,
  JobStatus,
  MemoryObjectType,
  Modality,
  NamespaceKind,
  NewFactAction,
  ObservationProcessingStatus,
  ObservationRecord,
  PgConnectionConfig,
  PgDenseSearchConfig,
  Polarity,
  ProjectionOffsetRecord,
  ContextPackExposureReceipt,
  ContextPackReader,
  ReadGateCandidate,
  ReadLinearizationReceipt,
  ReadLinearizationRequest,
  ReinforceFactAction,
  RetentionStatus,
  ScopeStateRecord,
  SearchCandidateHit,
  SourceKind,
  SourceOffsetRef,
  SpeakerRole,
  TenantContext,
  TimePrecision,
  TimeQuality,
  TransactionBarrierHooks,
  UpdateFactAction,
} from './types.ts'
