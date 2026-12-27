/**
 * Lasting answers of a person: "for this session" and "from now on" on an approval card.
 * @module @moonweaveai/orsus-experimental-autonomy/standing-answers
 */

import type { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { ApprovalRequestId } from '@moonweaveai/orsus-user-approval'
import type { PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { AutonomyAllowanceService } from './allowance-types.ts'
import type { StandingAnswer } from './risk-policy.ts'
import type { AutonomyServiceImpl } from './service.ts'
import { similarKeysCover, type SimilarScope } from './similar.ts'
import type { WorkAllowanceStore } from './smart-policy-storage.ts'

/** Whose answers cover a call: those of a resident Agent, or those of an ordinary Session and its folder. */
export type AnswerOwner =
  | { readonly kind: 'resident'; readonly residentId: ResidentId }
  | { readonly kind: 'work'; readonly scopeKey: string }

/** A lasting answer to store. */
export interface LastingAnswer {
  readonly owner: AnswerOwner
  readonly sessionId: SessionId
  readonly toolName: string
  readonly similar: SimilarScope
  readonly scope: 'session' | 'always'
  readonly grantedBy: PrincipalId | undefined
  /** Id of the approval request that the person answered. */
  readonly approvalRef: string
}

/** Finds, stores, and applies lasting answers. */
export interface StandingAnswers {
  /**
   * Find a stored answer that covers a call. The `never` approval policy accepts none.
   * @param owner - whose answers apply.
   * @param sessionId - Session of the call.
   * @param similar - keys of the call.
   * @returns the answer, or undefined.
   */
  find(owner: AnswerOwner, sessionId: SessionId, similar: SimilarScope): Promise<StandingAnswer | undefined>
  /**
   * Store an answer and answer the similar questions that already wait in the Session. A failed write is logged; the
   * answer then covers this Session only.
   * @param answer - the answer to store.
   */
  remember(answer: LastingAnswer): Promise<void>
  /**
   * Announce a question, so that a lasting answer to a similar one settles it too.
   * @param requestId - id of the approval request.
   * @param sessionId - Session that asks.
   * @param similar - keys of the call; without them the question is only answered on its own.
   * @returns a function that ends the announcement and reports whether a similar answer settled the question.
   */
  waiting(requestId: ApprovalRequestId, sessionId: SessionId, similar: SimilarScope | undefined): () => boolean
}

/**
 * Create the store access used by the tool gate and by external agents.
 * @param ctx - Host context.
 * @param service - autonomy service that keeps the answers of the running Session.
 * @param stores - durable stores; without them an answer lasts for the Session.
 * @returns the lasting answers.
 */
export function createStandingAnswers(ctx: Context, service: AutonomyServiceImpl, stores: {
  readonly allowances?: AutonomyAllowanceService | undefined
  readonly workAllowances?: WorkAllowanceStore | undefined
}): StandingAnswers {
  const open = new Map<ApprovalRequestId, { readonly sessionId: SessionId; readonly keys: readonly string[] }>()
  const settled = new Set<ApprovalRequestId>()

  return {
    async find(owner, sessionId, similar) {
      const session = ctx.get('sessions')?.get(sessionId)
      if (session !== undefined && ctx.get('approval')?.effectivePolicy(session) === 'never') return undefined
      if (owner.kind === 'work') {
        return stores.workAllowances?.findSimilar({ scopeKey: owner.scopeKey, sessionId, keys: similar.keys })
      }
      try {
        return await stores.allowances?.useSimilar({ residentId: owner.residentId, sessionId, keys: similar.keys })
      } catch (error: unknown) {
        // An unreadable store falls back to the reviewer or a person, which stays within the Agent's authority.
        ctx.logger.warn(`autonomy: lookup of lasting answers failed: ${String(error)}`)
        return undefined
      }
    },

    async remember({ owner, sessionId, toolName, similar, scope, grantedBy, approvalRef }) {
      let stored = false
      try {
        if (owner.kind === 'work' && stores.workAllowances !== undefined) {
          await stores.workAllowances.grantSimilar({ scopeKey: owner.scopeKey, sessionId, toolName, keys: similar.keys, scope, grantedBy })
          stored = true
        } else if (owner.kind === 'resident' && stores.allowances !== undefined) {
          await stores.allowances.grant({
            scope,
            residentId: owner.residentId,
            ...(scope === 'session' ? { sessionId } : {}),
            toolName,
            matcher: { kind: 'similar', keys: similar.keys },
            ...(grantedBy === undefined ? {} : { grantedBy }),
            approvalRef,
          })
          stored = true
        }
      } catch (error: unknown) {
        ctx.logger.warn(`autonomy: storing the '${scope}' answer for '${toolName}' failed: ${String(error)}`)
      }
      // Kept apart from the store, because a stored answer must stop covering calls once a person takes it back.
      if (!stored) for (const key of similar.keys) service.rememberSessionPattern(sessionId, key, grantedBy)
      const answered = [...similar.keys, ...service.rememberedPatterns(sessionId)]
      for (const [requestId, question] of open) {
        if (question.sessionId !== sessionId || !similarKeysCover(answered, question.keys)) continue
        settled.add(requestId)
        const done = ctx.get('approval')?.resolvePending(requestId, 'allowed-once', {
          source: 'allowance', ...(grantedBy === undefined ? {} : { by: grantedBy }),
        })
        if (done !== true) settled.delete(requestId)
      }
    },

    waiting(requestId, sessionId, similar) {
      if (similar !== undefined) open.set(requestId, { sessionId, keys: similar.keys })
      return () => {
        open.delete(requestId)
        return settled.delete(requestId)
      }
    },
  }
}
