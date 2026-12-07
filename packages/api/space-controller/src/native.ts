import { nativeGraphCapabilities } from './native-graph.ts'
/** Current work-set authority for semantic Cantilune tools. @module dsh-api-space-controller/native */
import type { Context } from '@moonweaveai/cordis'
import { ContentCapabilityError, createContentCapabilities, createNativeProjectExecution, createNativeWorkExecution } from '@moonweaveai/cantilune-cantilune-tools'
import type { CantiluneExecution, ContentCapabilityContext, NativeWorkContext } from '@moonweaveai/cantilune-cantilune-tools'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/cantilune-space'
import type { WorkSetRecord } from '@moonweaveai/cantilune-space/types'
import type { Session } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-sandbox-policy'
import { intersectPreset } from './gates.ts'
import { nativeReadObserver } from './native-read-observation.ts'
import { nativeDataAccess, nativeDataCapabilities, nativeDataReferenceReadable, type NativeDataAuthority } from './native-data.ts'
import { nativeReviewObservation } from './native-review-observation.ts'
import type {} from './native-review.ts'

/** Authenticated Session scope; resolved again for each operation and queued write. */
export interface NativeSessionScope {
  readonly set: WorkSetRecord & { id: string }
  readonly principalId: string
  readonly authorizedBy: string
}

/**
 * Bind application operations to live permissions without accepting model-supplied identity.
 * @param ctx - Host permission services.
 * @param registry - authoritative workspace ledger.
 * @param current - current Session authorization, including revocation checks.
 * @param submitCurrentAttempt - submit only the running Session attempt under queued authorization.
 * @param onOutput - retain a successful output revision in the current attempt.
 * @param session - exact calling Agent Session whose current sandbox override also restricts writes.
 * @returns semantic operations and authority shared with native execution admission.
 */
export function nativeSessionCapabilities(ctx: Context, registry: SpaceRegistry, current: () => NativeSessionScope,
  submitCurrentAttempt: NonNullable<NativeWorkContext['submitCurrentAttempt']>,
  onOutput: NonNullable<ContentCapabilityContext['onOutput']>, session: Session): {
  execution: Omit<CantiluneExecution, 'agentDispatch' | 'agentObserve' | 'agentControl' | 'artifactSubmit' | 'teamQuery' | 'teamApply' | 'activityUndo' | 'reviewRequest' | 'projectRun'>
  authority: ContentCapabilityContext
  assertMutation: () => void
  verifyDataEvidence: NonNullable<NativeWorkContext['verifyDataEvidence']>
} {
  const initial = current()
  const scope = () => {
    const value = current()
    if (value.set.id !== initial.set.id || value.principalId !== initial.principalId
      || value.authorizedBy !== initial.authorizedBy) throw new SpaceStateError('page/forbidden', 'the execution authorization changed; retry with its current scope')
    return value
  }
  const assertMutation = () => {
    const { set, principalId } = scope()
    const member = registry.getAgent(principalId)
    const permissions = ctx.get('permissionPresets')
    const sandbox = ctx.get('sandboxPolicy')
    if (permissions === undefined || member === undefined || sandbox === undefined || sandbox.resolve({ session }).mode === 'read-only'
      || permissions.resolve(intersectPreset(permissions,
        set.toolPreset, member.toolPreset)).sandbox === 'read-only') {
      throw new SpaceStateError('page/forbidden', 'the current tool preset permits reading only')
    }
  }
  const assertRead = (pageId: string, revisionId?: string) => {
    const { set, authorizedBy } = scope()
    const reviews = ctx.get('nativeReviews')
    if (reviews?.forSession(String(session.id)) !== undefined) { reviews.readRevision(String(session.id), pageId, revisionId); return }
    registry.assertWorkSetPage(set.id, pageId, 'read')
    registry.assertPageAction(pageId, authorizedBy, 'read', revisionId)
    const revision = registry.resolveWorkSetRevision(set.id, pageId, revisionId)
    if (revision === undefined || revisionId !== undefined && revision.id !== revisionId) {
      throw new SpaceStateError('page/forbidden', 'the requested revision is outside the delegated input snapshot')
    }
  }
  const assertWrite = (pageId: string) => {
    assertMutation()
    const { set, authorizedBy } = scope()
    registry.assertWorkSetPage(set.id, pageId, 'write')
    registry.assertPageAction(pageId, authorizedBy, 'write')
  }
  const assertSpace: ContentCapabilityContext['assertSpace'] = (spaceId, action) => {
    const { set, authorizedBy } = scope()
    if (spaceId !== null && spaceId !== set.spaceId) throw new SpaceStateError('page/forbidden', 'the Session is authorized for another logical space')
    if (action === 'read') return
    if (action === 'create') throw new SpaceStateError('page/forbidden', 'this Session has no authority to create unrelated logical spaces')
    assertMutation()
    const snapshot = registry.snapshot(set.spaceId, authorizedBy)
    const member = snapshot.members.find(item => item.principalId === authorizedBy)
    if (!set.spaceWritable || authorizedBy !== 'owner' && !(member?.status === 'active'
      && (member.role === 'owner' || member.role === 'admin'))) {
      throw new SpaceStateError('page/forbidden', 'space management requires delegated space-wide write access and current administrator authority')
    }
  }
  const assertDestination = (spaceId: string, parentId: string | null) => {
    const { set, authorizedBy } = scope()
    if (spaceId !== set.spaceId) throw new SpaceStateError('page/forbidden', 'the destination belongs to another space')
    if (parentId !== null) { assertWrite(parentId); return }
    assertMutation()
    if (!set.spaceWritable || !registry.snapshot(spaceId, authorizedBy).canCreateRoot) {
      throw new SpaceStateError('page/forbidden', 'root creation requires delegated space-wide write access')
    }
  }
  const authority: ContentCapabilityContext = {
    spaceId: initial.set.spaceId, actorId: initial.authorizedBy, assertRead, assertWrite, assertSpace, assertDestination,
    assertRestore(pageId) {
      assertMutation()
      registry.assertWorkSetRestorablePage(scope().set.id, pageId)
    },
    onOutput: async (pageId, revisionId) => { assertMutation(); await onOutput(pageId, revisionId) },
    readRevision(pageId, revisionId) {
      assertRead(pageId, revisionId)
      const reviews = ctx.get('nativeReviews')
      if (reviews?.forSession(String(session.id)) !== undefined) return reviews.readRevision(String(session.id), pageId, revisionId)
      const revision = registry.resolveWorkSetRevision(scope().set.id, pageId, revisionId)
      if (revision === undefined) throw new SpaceStateError('page/not-found', 'the delegated input revision is unavailable')
      return revision
    },
  }
  const assertEditPolicy = () => {
    if (registry.getSpace(scope().set.spaceId)?.settings.confirm.edit === 'confirm') {
      throw new ContentCapabilityError('APPROVAL_REQUIRED', 'this space requires human confirmation before editing projects, tasks, or formal plans')
    }
  }
  const assertPageEdit = (pageId: string) => { assertWrite(pageId); assertEditPolicy() }
  const assertEditDestination = (spaceId: string, parentId: string | null) => { assertDestination(spaceId, parentId); assertEditPolicy() }
  const reviews = ctx.get('nativeReviews')
  const review = reviews?.forSession(String(session.id))
  const dataAuthority: NativeDataAuthority = { spaceId: initial.set.spaceId, actorId: initial.authorizedBy,
    workSetId: initial.set.id, assertRead, assertWrite: assertPageEdit, assertMutation, assertCurrent: () => { scope() },
    selectVersion: (pageId, versionId) => authority.readRevision(pageId, versionId).id, onOutput }
  const observedRead = nativeReadObserver(ctx, session, () => nativeDataAccess(ctx, session, dataAuthority))
  const data = nativeDataCapabilities(ctx, session, { ...dataAuthority, onRead: observedRead })
  const graphVersion = (pageId: string, revisionId?: string): string | undefined => {
    try { return authority.readRevision(pageId, revisionId).id } catch (error) {
      if (error instanceof SpaceStateError && (error.code === 'page/forbidden' || error.code === 'page/not-found')) return undefined
      throw error
    }
  }
  const graph = nativeGraphCapabilities(ctx, { spaceId: initial.set.spaceId, actorId: initial.authorizedBy,
    scopeKey: `${session.id}:${initial.set.id}`,
    ...(review === undefined || reviews === undefined ? {} : {
      withObservation: <T>(read: () => T): T => reviews.withReadObservation(String(session.id), read),
    }), selectVersion: id => graphVersion(id), canReadVersion: (id, revision) => graphVersion(id, revision) !== undefined,
    assertCurrent: () => { scope() }, assertRead, assertWrite: assertPageEdit })
  const work: NativeWorkContext = { registry, spaceId: initial.set.spaceId, actorId: initial.authorizedBy,
    workSetId: initial.set.id, executingAgentId: initial.principalId, reviewAuthority: 'none',
    ...(review === undefined || reviews === undefined ? {} : {
      withReadObservation: <T>(read: () => T): T => reviews.withReadObservation(String(session.id), read),
    }),
    assertDestination, assertWrite, submitCurrentAttempt, verifyDataEvidence: data.verifyDataEvidence,
    reviewStatus: (taskId, sourceRunId) => nativeReviewObservation(ctx, initial.authorizedBy, taskId, sourceRunId,
      reference => nativeDataReferenceReadable(ctx, session, dataAuthority, reference)),
    ...(review === undefined || reviews === undefined ? {} : {
      reviewDecision: (args, signal) => reviews.decideForSession(String(session.id), args, signal),
    }) }
  const workEdits = createNativeWorkExecution({ ...work, assertWrite: assertPageEdit, assertDestination: assertEditDestination })
  const content = createContentCapabilities(registry, { ...authority, onRead: observedRead,
    ...(work.withReadObservation === undefined ? {} : { withObservation: work.withReadObservation }) })
  return { authority: { ...authority, onRead: observedRead }, assertMutation, verifyDataEvidence: data.verifyDataEvidence, execution: {
    ...data.execution, ...graph.execution,
    ...content,
    spaceQuery: async (args, signal) => {
      const value = await content.spaceQuery(args, signal)
      const { set } = scope()
      if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Space discovery returned no metadata')
      const run = set.runId === null ? undefined : registry.getRun(set.runId)
      const mountId = run?.executionResource?.mountId
      const dataRoots = [{ sourceKind: 'space', scopeId: set.spaceId, objectId: 'root' },
        { sourceKind: 'session', scopeId: set.spaceId, objectId: 'root' },
        ...(mountId == null ? [] : [{ sourceKind: 'files', scopeId: mountId, objectId: 'root' }])]
      return { ...value, dataRoots }
    },
    ...createNativeProjectExecution({ registry, graph: ctx.projectGraph, graphAccess: graph.access,
      ...(work.withReadObservation === undefined ? {} : { withReadObservation: work.withReadObservation }), graphScopeKey: `${session.id}:${initial.set.id}`, graphSelectVersion: id => graphVersion(id), graphCanReadVersion: (id, revision) => graphVersion(id, revision) !== undefined, spaceId: initial.set.spaceId, actorId: initial.authorizedBy,
      assertRead, assertWrite: assertPageEdit, assertDestination: assertEditDestination,
      assertManageSpace: (id) => { assertSpace(id, 'manage'); assertEditPolicy() } }),
    ...createNativeWorkExecution(work),
    taskApply: workEdits.taskApply, taskPlan: workEdits.taskPlan,
  } }
}
