/** Host plugin for knowledge questions. */

import type { Context } from '@moonweaveai/cordis'
import { Config, inject, KnowledgeController } from './controller.ts'
import { knowledgeDomain } from './storage.ts'
import type { KnowledgeConfig } from './types.ts'

export type {
  KnowledgeAnswer, KnowledgeAskRequest, KnowledgeCitation, KnowledgeConfig,
  KnowledgeTaskRequest, KnowledgeThreadRequest, KnowledgeWriteResult,
  MemoryExplorerBackfillRequest, MemoryExplorerBackfillResult, MemoryExplorerBackupRequest,
  MemoryExplorerBackupResult, MemoryExplorerBatchAction, MemoryExplorerBatchRequest, MemoryExplorerBatchResult,
  MemoryExplorerClientAcl, MemoryExplorerClientAnalytics, MemoryExplorerCommunity,
  MemoryExplorerConfiguredModelOption, MemoryExplorerConsolidateRequest, MemoryExplorerConsolidateResult,
  MemoryExplorerConsolidationRun, MemoryExplorerContradiction, MemoryExplorerCreateEdgeRequest,
  MemoryExplorerCreateRequest, MemoryExplorerDeletionReceipt, MemoryExplorerDoctorComponent,
  MemoryExplorerDoctorRemediationAction, MemoryExplorerDoctorReport, MemoryExplorerEdge, MemoryExplorerEmptyRequest,
  MemoryExplorerEngineStatus, MemoryExplorerEntityAlias, MemoryExplorerEntitySummary,
  MemoryExplorerEnvironmentFingerprint, MemoryExplorerEpisode, MemoryExplorerEpistemicStatus, MemoryExplorerExportRequest,
  MemoryExplorerExportResult, MemoryExplorerFact, MemoryExplorerFactHistoryResult,
  MemoryExplorerFactRequest, MemoryExplorerFlushSessionRequest, MemoryExplorerFlushSessionResult,
  MemoryExplorerForgetRequest, MemoryExplorerForgetSourceRequest,
  MemoryExplorerGovernanceItem, MemoryExplorerGraphQueryRequest, MemoryExplorerGraphQueryResult,
  MemoryExplorerHardwareTierId, MemoryExplorerInvalidateEdgeRequest, MemoryExplorerKind, MemoryExplorerLayer,
  MemoryExplorerLayerFilter, MemoryExplorerLifecycleEvent, MemoryExplorerLifecycleOperation,
  MemoryExplorerListMentalModelsRequest, MemoryExplorerListMentalModelsResult,
  MemoryExplorerListRequest, MemoryExplorerLlmRoleOverrides, MemoryExplorerLocalModelActionRequest,
  MemoryExplorerLocalTierOption, MemoryExplorerMentalModel, MemoryExplorerMentalModelKind,
  MemoryExplorerMergeEntitiesRequest, MemoryExplorerMergeEntitiesResult,
  MemoryExplorerMutationResult, MemoryExplorerPauseRequest, MemoryExplorerPinRequest,
  MemoryExplorerPostgresSslMode, MemoryExplorerPprPath, MemoryExplorerProceduralSkill,
  MemoryExplorerProcedure, MemoryExplorerProcedureReviewDecision, MemoryExplorerProcedureValidationStatus,
  MemoryExplorerReindexStatus, MemoryExplorerRepairEngineRequest,
  MemoryExplorerResolveConflictRequest, MemoryExplorerResolveGovernanceRequest, MemoryExplorerRestoreRequest,
  MemoryExplorerRestoreResult, MemoryExplorerReviewProcedureRequest, MemoryExplorerScoreBreakdown,
  MemoryExplorerSetClientAclRequest,
  MemoryExplorerSkillContract, MemoryExplorerSnapshot, MemoryExplorerSourceCitation,
  MemoryExplorerSourceObservation, MemoryExplorerTestPostgresRequest, MemoryExplorerTestPostgresResult,
  MemoryExplorerTokenUsageStats, MemoryExplorerTraceRequest, MemoryExplorerTraceResult,
  MemoryExplorerTriggerReflectRequest, MemoryExplorerTriggerReflectResult, MemoryExplorerTrust,
  MemoryExplorerUpdateEngineSettingsRequest, MemoryExplorerUpdateEntityRequest, MemoryExplorerUpdateRequest,
  MemoryExplorerVault, MemoryExplorerVaultIsolationMode,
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
