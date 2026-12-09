/** Host plugin for knowledge questions. */

import type { Context } from '@moonweaveai/cordis'
import { Config, inject, KnowledgeController } from './controller.ts'
import { knowledgeDomain } from './storage.ts'
import type { KnowledgeConfig } from './types.ts'

export type {
  KnowledgeAnswer, KnowledgeAskRequest, KnowledgeCitation, KnowledgeConfig,
  KnowledgeTaskRequest, KnowledgeThreadRequest, KnowledgeWriteResult,
  MemoryExplorerBackfillRequest, MemoryExplorerBackfillResult,
  MemoryExplorerBatchAction, MemoryExplorerBatchRequest, MemoryExplorerBatchResult,
  MemoryExplorerClientAcl, MemoryExplorerClientAnalytics, MemoryExplorerCommunity,
  MemoryExplorerConsolidateRequest, MemoryExplorerConsolidateResult, MemoryExplorerConsolidationRun,
  MemoryExplorerContradiction, MemoryExplorerCreateEdgeRequest, MemoryExplorerCreateRequest,
  MemoryExplorerEdge, MemoryExplorerEntityAlias, MemoryExplorerEntitySummary, MemoryExplorerEpisode,
  MemoryExplorerExportRequest, MemoryExplorerExportResult, MemoryExplorerFact, MemoryExplorerFactHistoryResult,
  MemoryExplorerFactRequest, MemoryExplorerForgetRequest, MemoryExplorerGovernanceItem,
  MemoryExplorerGraphQueryRequest, MemoryExplorerGraphQueryResult, MemoryExplorerInvalidateEdgeRequest,
  MemoryExplorerKind, MemoryExplorerLayer, MemoryExplorerLayerFilter, MemoryExplorerLifecycleEvent,
  MemoryExplorerLifecycleOperation, MemoryExplorerListRequest, MemoryExplorerMergeEntitiesRequest,
  MemoryExplorerMergeEntitiesResult, MemoryExplorerMutationResult, MemoryExplorerPauseRequest,
  MemoryExplorerPinRequest, MemoryExplorerPprPath, MemoryExplorerProcedure,
  MemoryExplorerResolveConflictRequest, MemoryExplorerResolveGovernanceRequest,
  MemoryExplorerScoreBreakdown, MemoryExplorerSetClientAclRequest, MemoryExplorerSnapshot,
  MemoryExplorerTraceRequest, MemoryExplorerTraceResult, MemoryExplorerTrust,
  MemoryExplorerUpdateEntityRequest, MemoryExplorerUpdateRequest, MemoryExplorerVault,
  MemoryExplorerVaultIsolationMode,
} from './types.ts'
export { Config, inject, KnowledgeController }

/** Cordis plugin name. */
export const name = 'client-ui-knowledge'

/**
 * Mount the knowledge controller under `knowledgePage`.
 * @param ctx - Host context.
 * @param config - validated question limits.
 */
export async function apply(ctx: Context, config: KnowledgeConfig): Promise<void> {
  const domain = await ctx.storageDomain.open(knowledgeDomain)
  try {
    await domain.transaction(() => undefined)
    ctx.effect(() => () => domain.close(), 'client-ui-knowledge: durable evidence')
    new KnowledgeController(ctx, config, domain)
  } catch (error) {
    await domain.close()
    throw error
  }
}
