/** Remote methods used by the knowledge question panel, Memory Explorer, and Settings -> Memory. */
import type {} from '@moonweaveai/orsus-experimental-client-ui-knowledge/remote'
import type { RemoteResult, TypertRemoteNamespaceMap } from '@moonweaveai/orsus-typert-protocol'
import type {
  MemoryExplorerBackfillRequest,
  MemoryExplorerBackfillResult,
  MemoryExplorerBackupRequest,
  MemoryExplorerBackupResult,
  MemoryExplorerBatchRequest,
  MemoryExplorerBatchResult,
  MemoryExplorerClientAcl,
  MemoryExplorerCreateEdgeRequest,
  MemoryExplorerDoctorReport,
  MemoryExplorerEmptyRequest,
  MemoryExplorerEngineStatus,
  MemoryExplorerEntitySummary,
  MemoryExplorerExportRequest,
  MemoryExplorerExportResult,
  MemoryExplorerFactHistoryResult,
  MemoryExplorerFactRequest,
  MemoryExplorerFlushSessionRequest,
  MemoryExplorerFlushSessionResult,
  MemoryExplorerForgetSourceRequest,
  MemoryExplorerGraphQueryRequest,
  MemoryExplorerGraphQueryResult,
  MemoryExplorerInvalidateEdgeRequest,
  MemoryExplorerListMentalModelsRequest,
  MemoryExplorerListMentalModelsResult,
  MemoryExplorerLocalModelActionRequest,
  MemoryExplorerMergeEntitiesRequest,
  MemoryExplorerMergeEntitiesResult,
  MemoryExplorerMutationResult,
  MemoryExplorerPauseRequest,
  MemoryExplorerRepairEngineRequest,
  MemoryExplorerResolveGovernanceRequest,
  MemoryExplorerRestoreRequest,
  MemoryExplorerRestoreResult,
  MemoryExplorerReviewProcedureRequest,
  MemoryExplorerSetClientAclRequest,
  MemoryExplorerTestPostgresRequest,
  MemoryExplorerTestPostgresResult,
  MemoryExplorerTraceRequest,
  MemoryExplorerTraceResult,
  MemoryExplorerTriggerReflectRequest,
  MemoryExplorerTriggerReflectResult,
  MemoryExplorerUpdateEngineSettingsRequest,
  MemoryExplorerUpdateEntityRequest,
} from '../types.ts'

/** Required browser RPC calls for the verified Space member across all `orsusMem` capabilities. */
export type KnowledgePort = TypertRemoteNamespaceMap['knowledgePage'] & {
  /** Retrieval & Scoring Trace and `searchWithEvidenceGaps` RPC (`knowledgePage/traceRecall`). */
  readonly traceRecall: (
    request: MemoryExplorerTraceRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerTraceResult>>
  /** OpenMemory pause/resume RPC (`knowledgePage/pauseMemory`). */
  readonly pauseMemory: (
    request: MemoryExplorerPauseRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Governance resolution RPC (`knowledgePage/resolveGovernance`). */
  readonly resolveGovernance: (
    request: MemoryExplorerResolveGovernanceRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Review, deprecate, supersede, or delete one CUA learned procedural skill (`knowledgePage/reviewProcedure`). */
  readonly reviewProcedure: (
    request: MemoryExplorerReviewProcedureRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Flush active or named conversations into durable memory (`knowledgePage/flushSession`). */
  readonly flushSession: (
    request: MemoryExplorerFlushSessionRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerFlushSessionResult>>
  /** Exact bi-temporal supersession history and lifecycle audit trail for one fact. */
  readonly getFactHistory: (
    request: MemoryExplorerFactRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerFactHistoryResult>>
  /** Server-side bi-temporal `asOf` graph query. */
  readonly queryGraph: (
    request: MemoryExplorerGraphQueryRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerGraphQueryResult>>
  /** Bulk lifecycle mutation across selected fact ids. */
  readonly batchMutateMemories: (
    request: MemoryExplorerBatchRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerBatchResult>>
  /** Create a direct knowledge graph edge. */
  readonly createEdge: (
    request: MemoryExplorerCreateEdgeRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Non-destructively invalidate a knowledge graph edge. */
  readonly invalidateEdge: (
    request: MemoryExplorerInvalidateEdgeRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Edit an entity's narrative summary and type. */
  readonly updateEntityProfile: (
    request: MemoryExplorerUpdateEntityRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEntitySummary>>
  /** Merge duplicate entity aliases into a canonical entity name. */
  readonly mergeEntities: (
    request: MemoryExplorerMergeEntitiesRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMergeEntitiesResult>>
  /** Trigger manual incremental or full workspace memory backfill. */
  readonly triggerBackfill: (
    request: MemoryExplorerBackfillRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerBackfillResult>>
  /** Export workspace memories as portable JSON or Markdown. */
  readonly exportMemories: (
    request: MemoryExplorerExportRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerExportResult>>
  /** Update one per-client access control policy. */
  readonly setClientAcl: (
    request: MemoryExplorerSetClientAclRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerClientAcl>>
  /** Forget an ingested source episode with recursive `D_closure` cleanup summary. */
  readonly forgetSource: (
    request: MemoryExplorerForgetSourceRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Read active Orsus memory engine status, configured LLM bindings, local model tier, and doctor report. */
  readonly getEngineStatus: (
    request: MemoryExplorerEmptyRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEngineStatus>>
  /** Read local pack progress without a storage health check or model-usage query. */
  readonly getLocalModelStatus: (
    request: MemoryExplorerEmptyRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEngineStatus['localModel']>>
  /** Update non-secret Orsus memory engine settings (storage mode, SSL/pool options, role overrides). */
  readonly updateEngineSettings: (
    request: MemoryExplorerUpdateEngineSettingsRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEngineStatus>>
  /** Test connectivity to an optional PostgreSQL + ParadeDB backend (credentials always redacted). */
  readonly testPostgresConnection: (
    request: MemoryExplorerTestPostgresRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerTestPostgresResult>>
  /** Download, verify, cancel, unload, remove, or cancel reindex for local model packs. */
  readonly manageLocalModel: (
    request: MemoryExplorerLocalModelActionRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEngineStatus>>
  /** Run a live readiness (`doctor`) probe across storage, models, indexes, and retain flush. */
  readonly runEngineDoctor: (
    request: MemoryExplorerEmptyRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerDoctorReport>>
  /** Create a consistent local backup snapshot of the embedded memory store. */
  readonly createBackup: (
    request: MemoryExplorerBackupRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerBackupResult>>
  /** Restore a local backup snapshot with durable tombstone replay so forgotten memories never resurrect. */
  readonly restoreBackup: (
    request: MemoryExplorerRestoreRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerRestoreResult>>
  /** Execute one self-healing remediation action recommended by `doctor`. */
  readonly repairEngine: (
    request: MemoryExplorerRepairEngineRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEngineStatus>>
  /**
   * List consolidated memory summaries across all five Mental Model kinds
   * (`profile`, `entity`, `topic`, `timeline`, `environment`) in authorized scopes.
   */
  readonly listMentalModels: (
    request: MemoryExplorerListMentalModelsRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerListMentalModelsResult>>
  /** Trigger LLM-native Reflect consolidation to refresh summaries across authorized Mental Model kinds. */
  readonly triggerReflect: (
    request: MemoryExplorerTriggerReflectRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerTriggerReflectResult>>
}
