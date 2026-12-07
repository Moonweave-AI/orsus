/** Derive the domain-agnostic {@link WorkspaceSpaceScope} from the Space screen state and Host Workspaces. */

import type { WorkspaceId, WorkspaceView } from '@moonweaveai/cantilune-api-workspace-controller/client'
import type { WorkspaceSpaceScope } from '@moonweaveai/cantilune-client-ui-workspace/client'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { SpaceScreen } from './store-types.ts'

const UNSCOPED_SPACE_SCOPE: WorkspaceSpaceScope = Object.freeze({
  activeSpaceId: null,
  primarySpaceId: null,
  allowedWorkspaceIds: new Set<WorkspaceId>(),
  foreignWorkspaceIds: new Set<WorkspaceId>(),
  boundSessionIds: new Set<SessionId>(),
  foreignSessionIds: new Set<SessionId>(),
  defaultWorkspaceId: null,
})

function sameStringSet<T extends string>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean {
  if (left.size !== right.size) return false
  for (const item of left) {
    if (!right.has(item)) return false
  }
  return true
}

/**
 * Structural equality comparison for two {@link WorkspaceSpaceScope} projections.
 * @param prev - previously published scope.
 * @param next - newly derived scope.
 * @returns true when both scopes carry identical Space, Workspace, and Session sets.
 */
export function sameWorkspaceSpaceScope(prev: WorkspaceSpaceScope, next: WorkspaceSpaceScope): boolean {
  if (prev === next) return true
  return prev.activeSpaceId === next.activeSpaceId
    && (prev.primarySpaceId ?? null) === (next.primarySpaceId ?? null)
    && prev.defaultWorkspaceId === next.defaultWorkspaceId
    && sameStringSet(prev.allowedWorkspaceIds, next.allowedWorkspaceIds)
    && sameStringSet(prev.foreignWorkspaceIds, next.foreignWorkspaceIds)
    && sameStringSet(prev.boundSessionIds, next.boundSessionIds)
    && sameStringSet(prev.foreignSessionIds, next.foreignSessionIds)
}

/**
 * Project the active Space's allowed/foreign Workspaces and Sessions onto {@link WorkspaceSpaceScope}.
 * @param screen - Space screen store snapshot carrying spaces, active snapshot, bindings, and Space maps.
 * @param workspaces - current Host Workspaces list for resolving default Workspace presence.
 * @returns immutable {@link WorkspaceSpaceScope} for `ctx.uiWorkspace.spaceScope`.
 */
export function deriveWorkspaceSpaceScope(
  screen: Pick<SpaceScreen, 'spaceId' | 'spaces' | 'snapshot' | 'bindings' | 'spaceWorkspaces' | 'spaceSessions'>,
  workspaces: readonly WorkspaceView[],
): WorkspaceSpaceScope {
  const activeSpaceId = screen.spaceId
  if (activeSpaceId === null) return UNSCOPED_SPACE_SCOPE

  const activeSpaces = screen.spaces.filter(space => !space.archived && !space.deleted)
  const primarySpaceId = activeSpaces.find(space => space.titleSource === 'automatic')?.id
    ?? activeSpaces[0]?.id
    ?? screen.spaces[0]?.id
    ?? null

  const workspacesBySpace = new Map<string, Set<WorkspaceId>>()
  const addWorkspace = (spaceId: string, rawWorkspaceId: string | null | undefined): void => {
    if (rawWorkspaceId == null || rawWorkspaceId.trim() === '') return
    let bucket = workspacesBySpace.get(spaceId)
    if (bucket === undefined) {
      bucket = new Set<WorkspaceId>()
      workspacesBySpace.set(spaceId, bucket)
    }
    bucket.add(rawWorkspaceId as WorkspaceId)
  }

  for (const [spaceId, wsIds] of Object.entries(screen.spaceWorkspaces ?? {})) {
    for (const wsId of wsIds) addWorkspace(spaceId, wsId)
  }
  for (const space of screen.spaces) {
    addWorkspace(space.id, space.mountWorkspaceId)
  }
  if (screen.snapshot !== null) {
    const snapSpaceId = screen.snapshot.space.id
    addWorkspace(snapSpaceId, screen.snapshot.space.mountWorkspaceId)
    for (const mount of screen.snapshot.mounts) {
      if (mount.status === 'active') addWorkspace(snapSpaceId, mount.directoryWorkspaceId)
    }
  }

  const allowedWorkspaceIds = new Set<WorkspaceId>(workspacesBySpace.get(activeSpaceId) ?? [])
  const foreignWorkspaceIds = new Set<WorkspaceId>()
  for (const [spaceId, wsIds] of workspacesBySpace.entries()) {
    if (spaceId === activeSpaceId) continue
    for (const wsId of wsIds) {
      if (!allowedWorkspaceIds.has(wsId)) foreignWorkspaceIds.add(wsId)
    }
  }

  const sessionsBySpace = new Map<string, Set<SessionId>>()
  const addSession = (spaceId: string, rawSessionId: string | null | undefined): void => {
    if (rawSessionId == null || rawSessionId.trim() === '') return
    let bucket = sessionsBySpace.get(spaceId)
    if (bucket === undefined) {
      bucket = new Set<SessionId>()
      sessionsBySpace.set(spaceId, bucket)
    }
    bucket.add(rawSessionId as SessionId)
  }

  for (const [spaceId, sessionIds] of Object.entries(screen.spaceSessions ?? {})) {
    for (const sessionId of sessionIds) addSession(spaceId, sessionId)
  }
  for (const binding of screen.bindings) {
    addSession(binding.spaceId, binding.sessionId)
  }

  const boundSessionIds = new Set<SessionId>(sessionsBySpace.get(activeSpaceId) ?? [])
  const foreignSessionIds = new Set<SessionId>()
  for (const [spaceId, sessionIds] of sessionsBySpace.entries()) {
    if (spaceId === activeSpaceId) continue
    for (const sessionId of sessionIds) {
      if (!boundSessionIds.has(sessionId)) foreignSessionIds.add(sessionId)
    }
  }

  const snapshotMount = screen.snapshot?.space.id === activeSpaceId
    ? screen.snapshot.space.mountWorkspaceId
    : null
  const listedMount = screen.spaces.find(space => space.id === activeSpaceId)?.mountWorkspaceId ?? null
  const existingWorkspaceIds = new Set(workspaces.map(workspace => workspace.workspaceId))
  const firstKnownAllowed = [...allowedWorkspaceIds].find(id => existingWorkspaceIds.has(id)) ?? null
  const firstAllowed = [...allowedWorkspaceIds][0] ?? null
  const defaultWorkspaceId = (snapshotMount !== null && snapshotMount.trim() !== ''
    ? snapshotMount as WorkspaceId
    : listedMount !== null && listedMount.trim() !== ''
      ? listedMount as WorkspaceId
      : firstKnownAllowed ?? firstAllowed)

  return {
    activeSpaceId,
    primarySpaceId,
    allowedWorkspaceIds,
    foreignWorkspaceIds,
    boundSessionIds,
    foreignSessionIds,
    defaultWorkspaceId,
  }
}
