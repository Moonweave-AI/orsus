/**
 * The reviewer that decides in `auto` mode every action that is not plainly harmless.
 * @module @moonweaveai/orsus-experimental-autonomy/reviewer
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import type { ContextualReviewRequest, ContextualRiskReviewer } from './risk-policy.ts'
import type { AutonomyServiceImpl } from './service.ts'

/** Whose instructions the reviewer reads: a Session's, or what a person wrote to a worker that has none. */
type Instructed =
  | { readonly agent: Agent; readonly pendingInput?: readonly UserMessage[] }
  | { readonly task: readonly string[] }

/** The part of `ctx.autoReview` used here; the package is optional and is not a dependency. */
interface OptionalAutoReviewFace {
  reviewContextualAction?(request: Instructed & Pick<ContextualReviewRequest, 'exec' | 'externalAction' | 'outsideContentRead' | 'signal'> & {
    readonly riskHint?: {
      readonly tier?: number
      readonly impactScope?: string
      readonly reason?: string
      readonly facts?: readonly string[]
    }
  }): Promise<{
    readonly decision: 'allow' | 'ask' | 'uncertain'
    readonly risk: 'low' | 'medium' | 'high'
    readonly reason?: string
  }>
}

/**
 * Find the active reviewer: the one registered on `ctx.autonomy`, else the mounted `ctx.autoReview`.
 * @param ctx - Host context.
 * @param service - the autonomy service.
 * @param pendingInput - input of the running turn that the Session log does not hold yet; only `ctx.autoReview` reads it.
 * @returns the reviewer, or undefined when none is mounted.
 */
export function contextualReviewerOf(
  ctx: Context, service: AutonomyServiceImpl, pendingInput?: readonly UserMessage[],
): ContextualRiskReviewer | undefined {
  return service.contextualReviewer()
    ?? autoReviewerOf(ctx, request => ({ agent: request.agent, ...pendingInput === undefined ? {} : { pendingInput } }))
}

/**
 * The reviewer for a worker that no Session started. A registered reviewer reads a Session, so only `ctx.autoReview`
 * can review it; the Agent that the request names is not read.
 * @param ctx - Host context.
 * @param task - what a person wrote to the worker.
 * @returns the reviewer, or undefined when `ctx.autoReview` is not mounted.
 */
export function workerReviewerOf(ctx: Context, task: readonly string[]): ContextualRiskReviewer | undefined {
  return autoReviewerOf(ctx, () => ({ task }))
}

function autoReviewerOf(
  ctx: Context, instructed: (request: ContextualReviewRequest) => Instructed,
): ContextualRiskReviewer | undefined {
  const autoReview = (ctx as { get?: (key: string) => OptionalAutoReviewFace | undefined }).get?.('autoReview')
  if (autoReview?.reviewContextualAction === undefined) return undefined
  const reviewFn = autoReview.reviewContextualAction.bind(autoReview)
  return {
    async review(request) {
      const { tier, impactScope, reason } = request.assessment
      const result = await reviewFn({
        ...instructed(request),
        exec: request.exec,
        externalAction: request.externalAction,
        outsideContentRead: request.outsideContentRead,
        riskHint: { tier, impactScope, reason, ...request.facts === undefined ? {} : { facts: request.facts } },
        signal: request.signal,
      })
      if (result.decision === 'allow') {
        return {
          decision: 'allow',
          risk: result.risk === 'low' ? 'low' : 'medium',
          ...(result.reason === undefined ? {} : { reason: result.reason }),
        }
      }
      return {
        decision: result.decision,
        risk: result.risk,
        reason: result.reason ?? 'Contextual auto-review requested human confirmation.',
      }
    },
  }
}
