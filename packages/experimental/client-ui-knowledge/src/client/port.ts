/** Remote methods used by the knowledge question panel. */
import type {} from '@moonweaveai/orsus-experimental-client-ui-knowledge/remote'
import type { RemoteResult, TypertRemoteNamespaceMap } from '@moonweaveai/orsus-typert-protocol'
import type {
  MemoryExplorerMutationResult,
  MemoryExplorerPauseRequest,
  MemoryExplorerResolveGovernanceRequest,
  MemoryExplorerTraceRequest,
  MemoryExplorerTraceResult,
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
}
