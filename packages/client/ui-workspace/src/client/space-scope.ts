/** Domain-agnostic Space isolation scope seam and pure Workspace/Session filters for `ui-workspace`. */

import type { SessionListState } from '@moonweaveai/cantilune-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@moonweaveai/cantilune-api-workspace-controller/client'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import type { HostObservable } from '@moonweaveai/cantilune-client-ui-slots'
import type { SessionId } from '@moonweaveai/cantilune-session/types'

/** Active Space isolation projection contributed by a domain plugin without coupling `ui-workspace` to `ui-space`. */
export interface WorkspaceSpaceScope {
  /** Active Space identifier, or null when Space isolation is inactive. */
  readonly activeSpaceId: string | null
  /** Primary/first Space id (legacy unowned sessions outside any Space workspace only appear here). */
  readonly primarySpaceId?: string | null
  /** Workspace IDs mounted to the active Space. */
  readonly allowedWorkspaceIds: ReadonlySet<WorkspaceId>
  /** Workspace IDs mounted to OTHER Spaces (strictly hidden). */
  readonly foreignWorkspaceIds: ReadonlySet<WorkspaceId>
  /** Session IDs explicitly bound to the active Space. */
  readonly boundSessionIds: ReadonlySet<SessionId>
  /** Session IDs explicitly bound to OTHER Spaces (strictly hidden). */
  readonly foreignSessionIds: ReadonlySet<SessionId>
  /** Default Workspace ID for starting a new session in the active Space. */
  readonly defaultWorkspaceId: WorkspaceId | null
}

/** Default unscoped projection active when no Space scope provider is registered or no Space is selected. */
export const UNSCOPED_WORKSPACE_SPACE_SCOPE: WorkspaceSpaceScope = Object.freeze({
  activeSpaceId: null,
  primarySpaceId: null,
  allowedWorkspaceIds: new Set<WorkspaceId>(),
  foreignWorkspaceIds: new Set<WorkspaceId>(),
  boundSessionIds: new Set<SessionId>(),
  foreignSessionIds: new Set<SessionId>(),
  defaultWorkspaceId: null,
})

/** Reactive registry holding the active {@link WorkspaceSpaceScope} contribution for the contributing plugin's lifetime. */
export class WorkspaceSpaceScopeRegistry {
  private readonly sources = new Map<string, HostObservable<WorkspaceSpaceScope>>()
  private readonly state = createSnapshotStore<WorkspaceSpaceScope>(UNSCOPED_WORKSPACE_SPACE_SCOPE)

  /**
   * Read the current Space isolation scope snapshot.
   * @returns current {@link WorkspaceSpaceScope}.
   */
  getSnapshot: () => WorkspaceSpaceScope = () => this.state.getSnapshot()

  /**
   * Subscribe to Space isolation scope updates.
   * @param listener - invoked after the active scope changes.
   * @returns subscription disposer.
   */
  subscribe: (listener: () => void) => () => void = listener => this.state.subscribe(listener)

  /**
   * Register a namespaced Space scope provider.
   * @param id - unique plugin contribution identity.
   * @param source - live observable producing {@link WorkspaceSpaceScope}.
   * @returns disposer removing the provider and its subscription.
   */
  register(id: string, source: HostObservable<WorkspaceSpaceScope>): () => void {
    if (this.sources.has(id)) throw new Error(`Workspace space scope provider already registered: ${id}`)
    this.sources.set(id, source)
    const stop = source.subscribe(() => { this.publish() })
    this.publish()
    return () => {
      stop()
      this.sources.delete(id)
      this.publish()
    }
  }

  private publish(): void {
    if (this.sources.size === 0) {
      this.state.set(UNSCOPED_WORKSPACE_SPACE_SCOPE)
      return
    }
    if (this.sources.size === 1) {
      const [only] = this.sources.values()
      this.state.set(only === undefined ? UNSCOPED_WORKSPACE_SPACE_SCOPE : only.getSnapshot())
      return
    }
    let activeSpaceId: string | null = null
    let primarySpaceId: string | null = null
    let defaultWorkspaceId: WorkspaceId | null = null
    const allowedWorkspaceIds = new Set<WorkspaceId>()
    const foreignWorkspaceIds = new Set<WorkspaceId>()
    const boundSessionIds = new Set<SessionId>()
    const foreignSessionIds = new Set<SessionId>()
    for (const source of this.sources.values()) {
      const value = source.getSnapshot()
      activeSpaceId ??= value.activeSpaceId
      primarySpaceId ??= value.primarySpaceId ?? null
      defaultWorkspaceId ??= value.defaultWorkspaceId
      for (const wsId of value.allowedWorkspaceIds) allowedWorkspaceIds.add(wsId)
      for (const wsId of value.foreignWorkspaceIds) foreignWorkspaceIds.add(wsId)
      for (const sid of value.boundSessionIds) boundSessionIds.add(sid)
      for (const sid of value.foreignSessionIds) foreignSessionIds.add(sid)
    }
    for (const wsId of allowedWorkspaceIds) foreignWorkspaceIds.delete(wsId)
    for (const sid of boundSessionIds) foreignSessionIds.delete(sid)
    this.state.set({
      activeSpaceId,
      primarySpaceId,
      allowedWorkspaceIds,
      foreignWorkspaceIds,
      boundSessionIds,
      foreignSessionIds,
      defaultWorkspaceId,
    })
  }
}

function normalizeTrailingSeparators(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (trimmed.length <= 1) return trimmed
  const stripped = trimmed.replace(/[/\\]+$/u, '')
  return stripped.length > 0 ? stripped : trimmed
}

/**
 * Check whether a Session `cwd` equals or sits inside one Workspace root directory path.
 * Normalizes trailing path separators on both sides.
 * @param candidatePath - Session working directory path.
 * @param workspacePath - Workspace root directory path.
 * @returns true when `candidatePath` is `workspacePath` or a descendant directory.
 */
export function pathMatchesWorkspaceRoot(candidatePath: string, workspacePath: string): boolean {
  const target = normalizeTrailingSeparators(candidatePath)
  const root = normalizeTrailingSeparators(workspacePath)
  if (target === '' || root === '') return false
  if (target === root) return true
  if (root === '/' || root === '\\') return target.startsWith(root)
  return target.startsWith(`${root}/`) || target.startsWith(`${root}\\`)
}

/**
 * Filter Host Workspaces to those mounted to the active Space.
 * Returns `workspaces` unchanged when `scope.activeSpaceId === null`.
 * @param workspaces - complete list of Host Workspaces.
 * @param scope - active Space isolation scope.
 * @returns Workspaces visible in the active Space.
 */
export function filterWorkspacesForSpace(
  workspaces: readonly WorkspaceView[],
  scope: WorkspaceSpaceScope,
): readonly WorkspaceView[] {
  if (scope.activeSpaceId === null) return workspaces
  return workspaces.filter(
    workspace => scope.allowedWorkspaceIds.has(workspace.workspaceId)
      && !scope.foreignWorkspaceIds.has(workspace.workspaceId),
  )
}

interface SpaceScopeIndex {
  readonly allowedPaths: readonly string[]
  readonly foreignPaths: readonly string[]
  readonly allowedWorkspaceSessionIds: ReadonlySet<SessionId>
  readonly foreignWorkspaceSessionIds: ReadonlySet<SessionId>
}

function buildSpaceScopeIndex(
  allWorkspaces: readonly WorkspaceView[],
  scope: WorkspaceSpaceScope,
): SpaceScopeIndex {
  const allowedPaths: string[] = []
  const foreignPaths: string[] = []
  const allowedWorkspaceSessionIds = new Set<SessionId>()
  const foreignWorkspaceSessionIds = new Set<SessionId>()
  for (const workspace of allWorkspaces) {
    const isAllowed = scope.allowedWorkspaceIds.has(workspace.workspaceId)
      && !scope.foreignWorkspaceIds.has(workspace.workspaceId)
    const isForeign = scope.foreignWorkspaceIds.has(workspace.workspaceId)
    if (isAllowed) {
      if (workspace.path.trim() !== '') allowedPaths.push(normalizeTrailingSeparators(workspace.path))
      for (const sid of workspace.sessionIds) allowedWorkspaceSessionIds.add(sid)
    } else if (isForeign) {
      if (workspace.path.trim() !== '') foreignPaths.push(normalizeTrailingSeparators(workspace.path))
      for (const sid of workspace.sessionIds) foreignWorkspaceSessionIds.add(sid)
    }
  }
  return { allowedPaths, foreignPaths, allowedWorkspaceSessionIds, foreignWorkspaceSessionIds }
}

function longestMatchingRootLength(candidatePath: string, roots: readonly string[]): number {
  let best = 0
  for (const root of roots) {
    if (pathMatchesWorkspaceRoot(candidatePath, root) && root.length > best) {
      best = root.length
    }
  }
  return best
}

function classifySessionForSpace(
  sessionId: SessionId,
  list: SessionListState,
  index: SpaceScopeIndex,
  scope: WorkspaceSpaceScope,
  visited: Set<SessionId>,
): 'admitted' | 'foreign' | 'legacy' {
  if (visited.has(sessionId)) return 'legacy'
  visited.add(sessionId)

  if (scope.foreignSessionIds.has(sessionId)) return 'foreign'

  const summary = list.byId[sessionId]
  const cwd = summary?.cwd
  if (cwd !== undefined && cwd.trim() !== '') {
    const foreignMatch = longestMatchingRootLength(cwd, index.foreignPaths)
    const allowedMatch = longestMatchingRootLength(cwd, index.allowedPaths)
    if (foreignMatch > 0 && foreignMatch >= allowedMatch) return 'foreign'
    if (allowedMatch > 0) return 'admitted'
  }

  if (scope.boundSessionIds.has(sessionId)) return 'admitted'
  if (index.allowedWorkspaceSessionIds.has(sessionId)) return 'admitted'
  if (index.foreignWorkspaceSessionIds.has(sessionId)) return 'foreign'

  if (summary?.parentId !== undefined) {
    const parentStatus = classifySessionForSpace(summary.parentId, list, index, scope, visited)
    if (parentStatus !== 'legacy') return parentStatus
  }

  return 'legacy'
}

/**
 * Determine whether one Session is visible in the active Space.
 * When `scope.activeSpaceId === null`, every Session is admitted.
 * @param sessionId - Session identifier to test.
 * @param list - complete Session catalog snapshot.
 * @param allWorkspaces - unfiltered Host Workspaces (needed to match foreign and allowed root paths).
 * @param scope - active Space isolation scope.
 * @returns true when the Session may appear in the active Space.
 */
export function isSessionAdmittedInSpace(
  sessionId: SessionId,
  list: SessionListState,
  allWorkspaces: readonly WorkspaceView[],
  scope: WorkspaceSpaceScope,
): boolean {
  if (scope.activeSpaceId === null) return true
  const index = buildSpaceScopeIndex(allWorkspaces, scope)
  const classification = classifySessionForSpace(sessionId, list, index, scope, new Set())
  if (classification === 'admitted') return true
  if (classification === 'foreign') return false
  return scope.primarySpaceId != null && scope.primarySpaceId === scope.activeSpaceId
}

/**
 * Filter a {@link SessionListState} to Sessions admitted in the active Space.
 * Returns `list` unchanged when `scope.activeSpaceId === null`.
 * @param list - Session catalog snapshot to filter.
 * @param allWorkspaces - unfiltered Host Workspaces (needed to match foreign and allowed root paths).
 * @param scope - active Space isolation scope.
 * @returns Space-scoped {@link SessionListState}.
 */
export function filterSessionsForSpace(
  list: SessionListState,
  allWorkspaces: readonly WorkspaceView[],
  scope: WorkspaceSpaceScope,
): SessionListState {
  if (scope.activeSpaceId === null) return list
  const index = buildSpaceScopeIndex(allWorkspaces, scope)
  const allowLegacy = scope.primarySpaceId != null && scope.primarySpaceId === scope.activeSpaceId
  const cache = new Map<SessionId, boolean>()
  const admitted = (id: SessionId): boolean => {
    const cached = cache.get(id)
    if (cached !== undefined) return cached
    const classification = classifySessionForSpace(id, list, index, scope, new Set())
    const ok = classification === 'admitted' || (classification === 'legacy' && allowLegacy)
    cache.set(id, ok)
    return ok
  }
  const ids = list.ids.filter(admitted)
  const byId = Object.fromEntries(
    Object.entries(list.byId).filter(([id]) => admitted(id as SessionId)),
  )
  return { ...list, ids, byId }
}
