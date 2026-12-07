/** Authorized model observations of actual independent review receipts. @module dsh-api-space-controller/native-review-observation */
import type { Context } from '@moonweaveai/cordis'
import type { DataReference } from '@moonweaveai/cantilune-data-tree'
import type { NativeReviewObservation } from '@moonweaveai/cantilune-cantilune-tools'
import type {} from './native-review.ts'

/**
 * Read the latest receipt for one authorized task attempt without starting work.
 * @param ctx - Native review and page permission services.
 * @param actorId - Trusted task reader and review authorizer.
 * @param taskId - Task already admitted by the calling work set.
 * @param sourceRunId - Current attempt, or null before execution.
 * @param canReadReference - Current delegated exact-version visibility; omission adds no scope beyond current owner grants.
 * @returns Its latest owned review receipt, or null when none exists.
 */
export function nativeReviewObservation(ctx: Context, actorId: string, taskId: string,
  sourceRunId: string | null, canReadReference?: (reference: DataReference) => boolean): NativeReviewObservation | null {
  ctx.spaceRegistry.assertPageAction(taskId, actorId, 'read')
  if (sourceRunId === null) return null
  const reviews = ctx.get('nativeReviews')
  if (reviews === undefined) throw new Error('Native review status service is unavailable')
  const review = reviews.list(taskId).filter(item => item.authorizer === actorId && item.sourceRunId === sourceRunId)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]
  if (review === undefined) return null
  const reads = reviews.observedReads(review.id, actorId).filter(read => canReadReference?.(read.reference) !== false)
  const spaceId = ctx.spaceRegistry.getRun(review.sourceRunId).spaceId
  return { reviewId: review.id, sourceRunId: review.sourceRunId, candidateId: review.candidateId,
    decisionProtocolVersion: review.decisionProtocolVersion, observedReadCount: reads.length, observedReads: reads.slice(0, 100),
    criterionRequirementCount: review.criterionRequirements.length, criterionRequirements: review.criterionRequirements.slice(0, 100),
    criterionResultCount: review.criterionResults.length,
    criterionResults: review.criterionResults.slice(0, 100).map((result) => {
      const evidence = result.evidence.filter(pin =>
        ctx.spaceRegistry.resolveReadableRevision(pin.pageId, actorId, pin.revisionId) !== undefined
        && canReadReference?.({ target: { sourceKind: 'space', scopeId: spaceId, objectId: pin.pageId },
          selection: { mode: 'pinned', versionId: pin.revisionId } }) !== false)
      return { ...result, evidence: evidence.slice(0, 100), evidenceCount: evidence.length, evidenceTruncated: evidence.length > 100 }
    }),
    phase: review.phase,
    reviewerAgentId: review.reviewerAgentId, reviewerSessionId: review.reviewerSessionId,
    basis: review.basis, findings: review.findings, error: review.error, failureCode: review.failureCode,
    failureDetail: review.failureDetail, continuationCount: review.continuationCount,
    recoveryPending: review.pendingRecovery !== null, updatedAt: review.updatedAt }
}
