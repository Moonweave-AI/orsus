/** Host plugin for knowledge questions. */

import type { Context } from '@moonweaveai/cordis'
import { Config, KnowledgeController } from './controller.ts'
import type { KnowledgeConfig } from './types.ts'

export type {
  KnowledgeAnswer, KnowledgeAskRequest, KnowledgeCitation, KnowledgeConfig, KnowledgeContextRecord,
  KnowledgeThreadRequest, KnowledgeWriteResult,
} from './types.ts'
export { Config, KnowledgeController }

/** Cordis plugin name. */
export const name = 'client-ui-knowledge'

/** Residents, Space, peer authentication, session query, memory, and sessions. */
export const inject = ['residents', 'spaceRegistry', 'verifiedSpaceMember', 'sessionQuery', 'memory', 'sessions']

/**
 * Mount the knowledge controller under `knowledgePage`.
 * @param ctx - Host context.
 * @param config - validated question limits.
 */
export function apply(ctx: Context, config: KnowledgeConfig): void {
  ctx.plugin(KnowledgeController, config)
}
