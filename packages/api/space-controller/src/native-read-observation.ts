/** Actual producer reads over exact source versions. @module dsh-api-space-controller/native-read-observation */
import type { Context } from '@moonweaveai/cordis'
import type { DataAccess } from '@moonweaveai/cantilune-data-tree'
import type { NativeReadObserver } from '@moonweaveai/cantilune-cantilune-tools'
import type { Session } from '@moonweaveai/cantilune-session'
import { SpaceStateError } from '@moonweaveai/cantilune-space'

/**
 * Record exact returned references without retargeting declared inputs or selected candidates.
 * Reviewer Sessions use their independent read ledger and never append to an ended producer.
 * Synchronous authorization is released before capture or ledger awaits; fresh exact checks precede acknowledgement.
 * @param ctx - Owning evidence ledger and source-neutral retention service.
 * @param session - Actual logged tool caller.
 * @param access - Fresh execution authority, rechecked before retention and publication.
 * @returns After-success observer, invoked before tool acknowledgement.
 */
export function nativeReadObserver(ctx: Context, session: Session, access: () => DataAccess): NativeReadObserver {
  const prepare = (observation: Parameters<NativeReadObserver>[0]): DataAccess => {
    const read = () => {
      const authority = access(), { target, selection } = observation.reference
      if (selection.mode !== 'pinned') throw new SpaceStateError('page/revision-conflict', 'Read evidence requires an exact returned version.')
      authority.authorizeSync?.(target, 'read')
      if (authority.selectVersion !== undefined && authority.selectVersion(target, selection.versionId) !== selection.versionId) {
        throw new SpaceStateError('page/forbidden', 'The exact returned source is no longer readable in this execution scope.')
      }
      return authority
    }
    const reviews = ctx.get('nativeReviews')
    return reviews?.forSession(String(session.id)) === undefined ? read() : reviews.withReadObservation(String(session.id), read)
  }
  return async (observation, call, readIndex) => {
    const reviews = ctx.get('nativeReviews'), review = reviews?.forSession(String(session.id))
    const run = review === undefined ? ctx.spaceRegistry.getSessionRun(String(session.id)) : undefined
    if (run === undefined && review === undefined) return
    const authority = prepare(observation)
    let evidence = observation, retentionFailure: string | null = null
    let captureError: { error: unknown } | undefined
    if (observation.retention === 'observed') {
      const retained = await ctx.dataTree.retain(authority, observation.reference)
        .catch((error: unknown) => ({ status: 'capture_rejected' as const, error }))
      if (retained.status === 'capture_rejected') captureError = { error: retained.error }
      else if (retained.status === 'resolved' && (observation.digest === null || retained.value.version.digest === observation.digest)) {
        evidence = { ...observation, capture: { versionId: retained.value.version.versionId, availability: 'readable',
          retention: retained.value.version.retention === 'source' ? 'source' : 'retained' } }
      } else retentionFailure = retained.status === 'resolved' ? 'conflict: The retained source digest differs from the actual read'
        : `${retained.status}: ${retained.message}`
      prepare(evidence)
    }
    if (review !== undefined && reviews !== undefined) {
      await reviews.recordEvidenceRead(String(session.id), evidence, call, readIndex)
    } else if (run !== undefined) {
      await ctx.spaceRegistry.recordTaskEvidenceRead({ ...evidence, runId: run.id, sessionId: String(session.id),
        toolCallId: String(call.callId), toolName: call.name, readIndex })
    }
    prepare(evidence)
    if (captureError !== undefined) throw captureError.error
    if (retentionFailure !== null) {
      throw new SpaceStateError('page/not-found', `The source was read but its exact evidence could not be retained: ${retentionFailure}`)
    }
  }
}
