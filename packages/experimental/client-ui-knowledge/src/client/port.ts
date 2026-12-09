/** Remote methods used by the knowledge question panel and Memory Explorer. */
import type {} from '@moonweaveai/orsus-experimental-client-ui-knowledge/remote'
import type { RemoteResult, TypertRemoteNamespaceMap } from '@moonweaveai/orsus-typert-protocol'
import type {
  MemoryExplorerBackfillRequest,
  MemoryExplorerBackfillResult,
  MemoryExplorerBatchRequest,
  MemoryExplorerBatchResult,
  MemoryExplorerClientAcl,
  MemoryExplorerCreateEdgeRequest,
  MemoryExplorerEntitySummary,
  MemoryExplorerExportRequest,
  MemoryExplorerExportResult,
  MemoryExplorerFactHistoryResult,
  MemoryExplorerFactRequest,
  MemoryExplorerGraphQueryRequest,
  MemoryExplorerGraphQueryResult,
  MemoryExplorerInvalidateEdgeRequest,
  MemoryExplorerMergeEntitiesRequest,
  MemoryExplorerMergeEntitiesResult,
  MemoryExplorerMutationResult,
  MemoryExplorerPauseRequest,
  MemoryExplorerResolveGovernanceRequest,
  MemoryExplorerSetClientAclRequest,
  MemoryExplorerTraceRequest,
  MemoryExplorerTraceResult,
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
}
