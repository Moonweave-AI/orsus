/** Current Session authority for source-neutral data tools. */
import { realpath } from 'node:fs/promises'
import { relative, isAbsolute } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type { Session } from '@moonweaveai/cantilune-session'
import { WorkspaceId } from '@moonweaveai/cantilune-workspace'
import type { CantiluneExecution, NativeReadObserver } from '@moonweaveai/cantilune-cantilune-tools'
import { createNativeDataExecution } from '@moonweaveai/cantilune-cantilune-tools'
import type { DataAccess, DataReference, DataTarget } from '@moonweaveai/cantilune-data-tree'
import type {} from '@moonweaveai/cantilune-data-tree'
import { SpaceStateError } from '@moonweaveai/cantilune-space'

/** Fresh Host authority; this value never comes from tool arguments. */
export interface NativeDataAuthority {
  readonly spaceId: string
  readonly actorId: string
  readonly workSetId: string
  readonly assertRead: (pageId: string, revisionId?: string) => void
  readonly selectVersion?: (pageId: string, versionId?: string) => string | undefined
  readonly assertWrite: (pageId: string) => void
  readonly assertMutation: () => void
  readonly assertCurrent: () => void
  readonly onOutput?: (pageId: string, revisionId: string) => Promise<void>
  /** Trusted actual-read evidence callback; independent of declared inputs and outputs. */
  readonly onRead?: NativeReadObserver
}

/**
 * Construct live access intersecting native work sets, mounted directories, and the Session sandbox.
 * @param ctx - Authoritative Host services.
 * @param session - Calling Session, including its actual sandbox mode.
 * @param authority - Revalidated native execution scope.
 * @returns a new capability object for one operation.
 */
export function nativeDataAccess(ctx: Context, session: Session, authority: NativeDataAuthority): DataAccess {
  authority.assertCurrent()
  const registry = ctx.spaceRegistry
  const sessionId = String(session.id)
  const mounts = registry.listMounts(authority.spaceId, authority.actorId).filter(item => item.status === 'active')
  const reviewFiles = (target: DataTarget) => {
    const reviews = ctx.get('nativeReviews'), review = reviews?.forSession(sessionId)
    if (review === undefined || reviews === undefined) return undefined
    const source = registry.getRun(review.sourceRunId), work = registry.getRunWorkSet(source.id)
    if (work.authorizedBy !== authority.actorId || source.executionResource?.mountId !== target.scopeId) {
      throw new SpaceStateError('page/forbidden', 'The file is outside the independently reviewed producer resource')
    }
    return reviews.producerEvidenceReads(sessionId).filter(read => read.reference.target.sourceKind === target.sourceKind
      && read.reference.target.scopeId === target.scopeId && read.reference.target.objectId === target.objectId)
  }
  const assert = (target: DataTarget, action: 'read' | 'write'): void => {
    authority.assertCurrent()
    const run = registry.getSessionRun(sessionId)
    const liveSet = run === undefined ? registry.getSessionWorkSet(sessionId) : registry.getRunWorkSet(run.id)
    if (liveSet?.id !== authority.workSetId) throw new SpaceStateError('page/forbidden', 'The Session data scope changed')
    if (action === 'write') authority.assertMutation()
    if (target.sourceKind === 'space') {
      if (target.scopeId !== authority.spaceId) throw new SpaceStateError('page/forbidden', 'The data belongs to another logical space')
      if (target.objectId !== 'root') (action === 'write' ? authority.assertWrite : authority.assertRead)(target.objectId)
      return
    }
    if (target.sourceKind === 'files') {
      const mount = registry.authorizeMount(target.scopeId, authority.actorId)
      if (mount.spaceId !== authority.spaceId) throw new SpaceStateError('page/forbidden', 'The mount belongs to another logical space')
      const run = registry.getSessionRun(sessionId)
      const set = liveSet
      const admitted = reviewFiles(target)
      if (admitted !== undefined && (action !== 'read' || admitted.length === 0)) {
        throw new SpaceStateError('page/forbidden', 'Independent review permits only its exact admitted file evidence')
      }
      if (admitted === undefined && set.aiMemberId !== null && (run?.executionResource?.mountId !== mount.id)) {
        throw new SpaceStateError('page/forbidden', 'This mount is outside the execution resource')
      }
      return
    }
    if (target.sourceKind === 'session' && target.scopeId === authority.spaceId && action === 'read') return
    throw new SpaceStateError('page/forbidden', 'This data source is outside the Session scope')
  }
  const run = registry.getSessionRun(sessionId)
  const selectVersion = authority.selectVersion
  return { actorId: authority.actorId, workSetId: authority.workSetId, sessionId,
    ...(run === undefined ? {} : { runId: run.id }),
    scopes: [{ sourceKind: 'space', scopeId: authority.spaceId }, { sourceKind: 'session', scopeId: authority.spaceId },
      ...mounts.map(mount => ({ sourceKind: 'files', scopeId: mount.id }))],
    selectVersion: (target: DataTarget, versionId?: string) => {
      if (target.sourceKind === 'space') return selectVersion?.(target.objectId, versionId)
      if (target.sourceKind !== 'files') return versionId
      const admitted = reviewFiles(target)
      if (admitted === undefined) return versionId
      const versions = [...new Set(admitted.map(read => read.reference.selection.versionId))]
      if (versionId !== undefined && versions.includes(versionId)) return versionId
      if (versionId === undefined && versions.length === 1) return versions[0]
      throw new SpaceStateError('page/forbidden', 'Select an exact file version from this independent review’s admitted evidence')
    },
    authorizeSync: assert,
    authorize: async (target, action) => {
      assert(target, action)
      if (target.sourceKind !== 'files') return true
      const policy = ctx.get('sandboxPolicy')?.resolve({ session })
      if (policy === undefined || action === 'write' && policy.mode === 'read-only') return false
      const mount = registry.authorizeMount(target.scopeId, authority.actorId)
      const workspace = ctx.workspaceRegistry.get(WorkspaceId(mount.directoryWorkspaceId))
      if (workspace === undefined) return false
      const root = await realpath(workspace.path)
      if (action === 'write' && policy.mode !== 'danger-full-access') {
        const allowedRoot = await realpath(policy.workspaceRoot)
        const part = relative(allowedRoot, root)
        if (part === '..' || part.startsWith('../') || isAbsolute(part)) return false
      }
      assert(target, action)
      return true
    },
  }
}

/**
 * Filter exact review evidence metadata through the caller's current delegated source scope.
 * @param ctx - Current source and work-set owners.
 * @param session - Actual observing Session.
 * @param authority - Fresh caller permissions.
 * @param reference - Exact evidence reference, never a working-head selector.
 * @returns whether synchronous target and version authorization both permit this reference.
 */
export function nativeDataReferenceReadable(ctx: Context, session: Session, authority: NativeDataAuthority,
  reference: DataReference): boolean {
  if (reference.selection.mode !== 'pinned') return false
  try {
    const access = nativeDataAccess(ctx, session, authority)
    access.authorizeSync?.(reference.target, 'read')
    return access.selectVersion?.(reference.target, reference.selection.versionId) === reference.selection.versionId
  } catch (error) {
    if (error instanceof SpaceStateError) return false
    throw error
  }
}

/**
 * Bind data tools and exact Team evidence checks to one native execution.
 * @param ctx - Data Tree and source services.
 * @param session - Actual calling Session.
 * @param authority - Live native permissions and output registration.
 * @returns operations and a pinned-evidence verifier shared by dispatch and artifact submission.
 */
export function nativeDataCapabilities(ctx: Context, session: Session, authority: NativeDataAuthority): {
  execution: Pick<CantiluneExecution, 'dataTreeQuery' | 'dataObjectRead' | 'dataReferenceResolve' | 'dataChangeApply' | 'dataHistoryQuery' | 'dataSnapshotCreate' | 'dataChangeObserve'>
  verifyDataEvidence: (reference: DataReference) => Promise<void>
} {
  const access = () => nativeDataAccess(ctx, session, authority)
  const data = createNativeDataExecution({ dataTree: ctx.dataTree, access,
    ...(authority.onRead === undefined ? {} : { onRead: authority.onRead }) })
  const rejectReviewFileEnumeration = (targets: readonly DataTarget[]): void => {
    if (ctx.get('nativeReviews')?.forSession(String(session.id)) !== undefined && targets.some(target => target.sourceKind === 'files')) {
      throw new SpaceStateError('page/forbidden', 'Independent file evidence permits exact reads without source listings, history, or new snapshots')
    }
  }
  return {
    execution: { ...data,
      dataTreeQuery: (args, signal) => { rejectReviewFileEnumeration([args.target]); return data.dataTreeQuery(args, signal) },
      dataHistoryQuery: (args, signal) => { rejectReviewFileEnumeration([args.target]); return data.dataHistoryQuery(args, signal) },
      dataSnapshotCreate: (args, signal) => { rejectReviewFileEnumeration(args.roots); return data.dataSnapshotCreate(args, signal) },
      dataChangeObserve: (args, signal) => { rejectReviewFileEnumeration([args.target]); return data.dataChangeObserve(args, signal) },
      dataChangeApply: async (...args: Parameters<typeof data.dataChangeApply>) => {
        const result = await data.dataChangeApply(...args)
        if (authority.onOutput !== undefined && result !== null && typeof result === 'object' && !Array.isArray(result)
          && result['status'] === 'resolved') {
          const value = result['value']
          const rows = value !== null && typeof value === 'object' && !Array.isArray(value) ? value['operations'] : undefined
          if (Array.isArray(rows)) for (const row of rows) {
            if (row === null || typeof row !== 'object' || Array.isArray(row) || row['status'] !== 'complete') continue
            const exact = row['resultReference']
            if (exact !== null && typeof exact === 'object' && !Array.isArray(exact)) {
              const target = exact['target'], selected = exact['selection']
              if (target !== null && typeof target === 'object' && !Array.isArray(target) && target['sourceKind'] === 'space'
                && typeof target['objectId'] === 'string' && selected !== null && typeof selected === 'object' && !Array.isArray(selected)
                && selected['mode'] === 'pinned' && typeof selected['versionId'] === 'string') {
                await authority.onOutput(target['objectId'], selected['versionId'])
                continue
              }
            }
            const object = row['object']
            if (object === null || typeof object !== 'object' || Array.isArray(object)) continue
            const target = object['target'], version = object['version']
            if (target !== null && typeof target === 'object' && !Array.isArray(target) && target['sourceKind'] === 'space'
              && typeof target['objectId'] === 'string' && version !== null && typeof version === 'object' && !Array.isArray(version)
              && typeof version['versionId'] === 'string') await authority.onOutput(target['objectId'], version['versionId'])
          }
        }
        return result
      },
    },
    verifyDataEvidence: async (reference: DataReference): Promise<void> => {
      authority.assertRead(reference.target.objectId, reference.selection.mode === 'pinned' ? reference.selection.versionId : undefined)
      const result = await ctx.dataTree.resolve(access(), reference)
      if (result.status !== 'resolved') throw new SpaceStateError('page/forbidden', result.message)
      if (result.value.version.availability !== 'readable') throw new SpaceStateError('page/not-found', 'The exact evidence content is not retained')
    },
  }
}
