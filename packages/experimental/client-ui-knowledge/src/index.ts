/** Host plugin for knowledge questions. */

import type { Context } from '@moonweaveai/cordis'
import { Config, inject, KnowledgeController } from './controller.ts'
import { knowledgeDomain } from './storage.ts'
import type { KnowledgeConfig } from './types.ts'

export type {
  KnowledgeAnswer, KnowledgeAskRequest, KnowledgeCitation, KnowledgeConfig,
  KnowledgeTaskRequest, KnowledgeThreadRequest, KnowledgeWriteResult,
  MemoryExplorerConsolidateRequest, MemoryExplorerConsolidateResult, MemoryExplorerConsolidationRun,
  MemoryExplorerContradiction, MemoryExplorerCreateRequest, MemoryExplorerEdge, MemoryExplorerEpisode,
  MemoryExplorerFact, MemoryExplorerFactRequest, MemoryExplorerForgetRequest, MemoryExplorerKind,
  MemoryExplorerLayer, MemoryExplorerLayerFilter, MemoryExplorerListRequest, MemoryExplorerMutationResult,
  MemoryExplorerPinRequest, MemoryExplorerProcedure, MemoryExplorerResolveConflictRequest,
  MemoryExplorerSnapshot, MemoryExplorerTrust, MemoryExplorerUpdateRequest,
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
