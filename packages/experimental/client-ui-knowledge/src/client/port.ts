/** Remote methods used by the knowledge question panel and Memory Explorer. */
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

/** Generated browser calls for the verified Space member. */
export type KnowledgePort = TypertRemoteNamespaceMap['knowledgePage'] & {
  /** Optional Retrieval & Scoring Trace sandbox RPC (emitted by `knowledgePage/traceRecall`). */
  readonly traceRecall?: (
    request: MemoryExplorerTraceRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerTraceResult>>
  /** Optional OpenMemory pause/resume RPC (emitted by `knowledgePage/pauseMemory`). */
  readonly pauseMemory?: (
    request: MemoryExplorerPauseRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Optional Mnemosyne governance resolution RPC (emitted by `knowledgePage/resolveGovernance`). */
  readonly resolveGovernance?: (
    request: MemoryExplorerResolveGovernanceRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Exact bi-temporal supersession history and lifecycle audit trail for one fact. */
  readonly getFactHistory?: (
    request: MemoryExplorerFactRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerFactHistoryResult>>
  /** Server-side bi-temporal `asOf` graph query. */
  readonly queryGraph?: (
    request: MemoryExplorerGraphQueryRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerGraphQueryResult>>
  /** Bulk lifecycle mutation across selected fact ids. */
  readonly batchMutateMemories?: (
    request: MemoryExplorerBatchRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerBatchResult>>
  /** Create a direct knowledge graph edge. */
  readonly createEdge?: (
    request: MemoryExplorerCreateEdgeRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Non-destructively invalidate a knowledge graph edge. */
  readonly invalidateEdge?: (
    request: MemoryExplorerInvalidateEdgeRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Edit an entity's Zep narrative summary and type. */
  readonly updateEntityProfile?: (
    request: MemoryExplorerUpdateEntityRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEntitySummary>>
  /** Merge duplicate entity aliases into a canonical entity name. */
  readonly mergeEntities?: (
    request: MemoryExplorerMergeEntitiesRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMergeEntitiesResult>>
  /** Trigger manual incremental or full workspace memory backfill. */
  readonly triggerBackfill?: (
    request: MemoryExplorerBackfillRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerBackfillResult>>
  /** Export workspace memories as portable JSON or Markdown. */
  readonly exportMemories?: (
    request: MemoryExplorerExportRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerExportResult>>
  /** Update one OpenMemory per-client access control policy. */
  readonly setClientAcl?: (
    request: MemoryExplorerSetClientAclRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerClientAcl>>
  /** Forget an ingested source episode with recursive `D_closure` cleanup summary. */
  readonly forgetSource?: (
    request: MemoryExplorerForgetSourceRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerMutationResult>>
  /** Read active Orsus memory engine status, configured LLM bindings, local model tier, and doctor report. */
  readonly getEngineStatus?: (
    request: MemoryExplorerEmptyRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEngineStatus>>
  /** Update non-secret Orsus memory engine settings (storage mode, role overrides, experimental switches). */
  readonly updateEngineSettings?: (
    request: MemoryExplorerUpdateEngineSettingsRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEngineStatus>>
  /** Test connectivity to an optional PostgreSQL + ParadeDB backend. */
  readonly testPostgresConnection?: (
    request: MemoryExplorerTestPostgresRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerTestPostgresResult>>
  /** Download, cancel, unload, or clear the optional compact Tier 1 local retrieval pack. */
  readonly manageLocalModel?: (
    request: MemoryExplorerLocalModelActionRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEngineStatus>>
  /** Run a live readiness (`doctor`) probe across storage, models, and indexes. */
  readonly runEngineDoctor?: (
    request: MemoryExplorerEmptyRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerDoctorReport>>
  /** Create a consistent local backup snapshot of the embedded memory store. */
  readonly createBackup?: (
    request: MemoryExplorerBackupRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerBackupResult>>
  /** Restore a local backup snapshot with durable tombstone replay so forgotten memories never resurrect. */
  readonly restoreBackup?: (
    request: MemoryExplorerRestoreRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerRestoreResult>>
  /** Execute one self-healing remediation action recommended by `doctor`. */
  readonly repairEngine?: (
    request: MemoryExplorerRepairEngineRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerEngineStatus>>
  /**
   * List consolidated memory summaries across all five Mental Model kinds
   * (`profile`, `entity`, `topic`, `timeline`, `environment`) in authorized scopes.
   */
  readonly listMentalModels?: (
    request: MemoryExplorerListMentalModelsRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerListMentalModelsResult>>
  /** Trigger LLM-native Reflect consolidation to refresh summaries across authorized Mental Model kinds. */
  readonly triggerReflect?: (
    request: MemoryExplorerTriggerReflectRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<MemoryExplorerTriggerReflectResult>>
}
