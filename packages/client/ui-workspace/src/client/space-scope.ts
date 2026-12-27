/** Domain-agnostic Space isolation scope seam and pure Workspace/Session filters for `ui-workspace`. */

import type { SessionListState, SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@moonweaveai/orsus-api-workspace-controller/default-workspace'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { isAutomationWork } from './tree.ts'

const OPAQUE_ID_RE = new RegExp(
  '^(?:'
  + '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  + '|[0-9a-f]{32}'
  + '|(?:resident|session|ses|sess|local-owner|account)-.+'
  + '|chat:.+'
  + '|default-workspace|default|workspace'
  + ')$',
  'iu',
)

const SPACE_SCOPED_CWD_RE = new RegExp(
  '(?:^|[/\\\\])(?:workspaces|spaces)[/\\\\]('
  + '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  + '|[0-9a-f]{32}'
  + ')(?:[/\\\\]|$)',
  'iu',
)

const LEGACY_DEFAULT_WORKSPACE_CWD_RE = new RegExp(
  '(?:^|[/\\\\])(?:'
  + 'Documents[/\\\\](?:cantilune|deepseek-harness|orsus|dsh)[/\\\\]default-workspace'
  + '|workspaces[/\\\\](?:default|default-workspace)'
  + ')(?:[/\\\\]|$)',
  'iu',
)

/**
 * Check whether a display candidate is a raw internal identifier (UUID,
 * resident/session/account/chat prefix, or `default-workspace`).
 * @param value - raw title or directory segment.
 * @returns true when `value` should be replaced with a readable fallback.
 */
export function isOpaqueWorkspaceOrSessionLabel(value: string): boolean {
  const trimmed = value.trim()
  return trimmed !== '' && OPAQUE_ID_RE.test(trimmed)
}

/**
 * Sanitize a raw session title so opaque identifiers never render in workspace UI.
 * @param title - stored or projected session title.
 * @returns trimmed human-readable title, or empty string for localization.
 */
export function formatSessionDisplayLabel(title: string | undefined): string {
  if (title === undefined) return ''
  const trimmed = title.trim()
  return trimmed === '' || isOpaqueWorkspaceOrSessionLabel(trimmed) ? '' : trimmed
}

/**
 * Format a Workspace title for UI presentation, mapping `default-workspace` and
 * opaque Space workspace UUIDs to the owning Space title or localized fallback.
 * @param title - stored Workspace title or leaf directory name.
 * @param defaultName - localized default Workspace label.
 * @param spaceTitle - optional active Space title.
 * @returns human-readable Workspace label.
 */
export function formatWorkspaceDisplayLabel(
  title: string | undefined,
  defaultName: string,
  spaceTitle?: string | null,
): string {
  const cleanSpace = formatSessionDisplayLabel(spaceTitle ?? undefined)
  const fallback = cleanSpace || defaultName
  if (title === undefined) return fallback
  const trimmed = title.trim()
  if (trimmed === '') return fallback
  const mapped = workspaceDisplayTitle(trimmed, fallback)
  return isOpaqueWorkspaceOrSessionLabel(mapped) ? fallback : mapped
}

/** Active Space isolation projection contributed by a domain plugin without coupling `ui-workspace` to `ui-space`. */
export interface WorkspaceSpaceScope {
  /** Active Space identifier, or null when Space isolation is inactive. */
  readonly activeSpaceId: string | null
  /** Optional display title of the active Space for internal workspace labeling. */
  readonly activeSpaceTitle?: string | null
  /** Map of known Space identifiers to their readable display titles. */
  readonly spaceTitlesById?: Readonly<Record<string, string>>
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
  activeSpaceTitle: null,
  spaceTitlesById: Object.freeze({}),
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

  /**
   * Filter Host Workspaces using the registry's active Space scope.
   * @param workspaces - unfiltered Host Workspaces.
   * @returns Workspaces admitted in the active Space.
   */
  filterWorkspaces(workspaces: readonly WorkspaceView[]): readonly WorkspaceView[] {
    return filterWorkspacesForSpace(workspaces, this.state.getSnapshot())
  }

  /**
   * Filter a Session catalog snapshot using the registry's active Space scope.
   * @param list - unfiltered Session catalog snapshot.
   * @param allWorkspaces - unfiltered Host Workspaces.
   * @returns Space-scoped Session catalog snapshot.
   */
  filterSessions(list: SessionListState, allWorkspaces: readonly WorkspaceView[]): SessionListState {
    return filterSessionsForSpace(list, allWorkspaces, this.state.getSnapshot())
  }

  /**
   * Check whether a Session is admitted under the registry's active Space scope.
   * @param sessionId - Session identifier to test.
   * @param list - unfiltered Session catalog snapshot.
   * @param allWorkspaces - unfiltered Host Workspaces.
   * @param includeResident - admit an internal resident Session with explicit Space ownership for a tool view.
   * @returns true when the Session is visible in the active Space.
   */
  isSessionAdmitted(
    sessionId: SessionId,
    list: SessionListState,
    allWorkspaces: readonly WorkspaceView[],
    includeResident: boolean = false,
  ): boolean {
    return isSessionAdmittedInSpace(sessionId, list, allWorkspaces, this.state.getSnapshot(), includeResident)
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
    let activeSpaceTitle: string | null = null
    let primarySpaceId: string | null = null
    let defaultWorkspaceId: WorkspaceId | null = null
    const spaceTitlesById: Record<string, string> = {}
    const allowedWorkspaceIds = new Set<WorkspaceId>()
    const foreignWorkspaceIds = new Set<WorkspaceId>()
    const boundSessionIds = new Set<SessionId>()
    const foreignSessionIds = new Set<SessionId>()
    for (const source of this.sources.values()) {
      const value = source.getSnapshot()
      activeSpaceId ??= value.activeSpaceId
      activeSpaceTitle ??= value.activeSpaceTitle ?? null
      primarySpaceId ??= value.primarySpaceId ?? null
      defaultWorkspaceId ??= value.defaultWorkspaceId
      if (value.spaceTitlesById !== undefined) {
        for (const [id, title] of Object.entries(value.spaceTitlesById)) {
          if (title.trim() !== '') spaceTitlesById[id] = title
        }
      }
      for (const wsId of value.allowedWorkspaceIds) allowedWorkspaceIds.add(wsId)
      for (const wsId of value.foreignWorkspaceIds) foreignWorkspaceIds.add(wsId)
      for (const sid of value.boundSessionIds) boundSessionIds.add(sid)
      for (const sid of value.foreignSessionIds) foreignSessionIds.add(sid)
    }
    for (const wsId of allowedWorkspaceIds) foreignWorkspaceIds.delete(wsId)
    for (const sid of boundSessionIds) foreignSessionIds.delete(sid)
    this.state.set({
      activeSpaceId,
      activeSpaceTitle,
      spaceTitlesById,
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

/** Indexes by their two inputs: every Session of a list is classified against the same pair. */
const spaceScopeIndexes = new WeakMap<readonly WorkspaceView[], WeakMap<WorkspaceSpaceScope, SpaceScopeIndex>>()

function spaceScopeIndex(allWorkspaces: readonly WorkspaceView[], scope: WorkspaceSpaceScope): SpaceScopeIndex {
  let byScope = spaceScopeIndexes.get(allWorkspaces)
  if (byScope === undefined) {
    byScope = new WeakMap()
    spaceScopeIndexes.set(allWorkspaces, byScope)
  }
  let index = byScope.get(scope)
  if (index === undefined) {
    index = buildSpaceScopeIndex(allWorkspaces, scope)
    byScope.set(scope, index)
  }
  return index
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

/**
 * Whether a Session without a Workspace stays visible in this scope: unscoped, or the primary Space,
 * which is the only Space that lists unbound Sessions.
 * @param scope - active Space isolation scope.
 * @returns true when starting such a Session can be offered.
 */
export function canStartUnfiled(scope: WorkspaceSpaceScope): boolean {
  return scope.activeSpaceId === null || scope.activeSpaceId === scope.primarySpaceId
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

  if (cwd !== undefined && cwd.trim() !== '') {
    const cwdSpaceMatch = SPACE_SCOPED_CWD_RE.exec(cwd)
    if (cwdSpaceMatch?.[1] !== undefined && scope.activeSpaceId !== null) {
      if (cwdSpaceMatch[1].toLowerCase() === scope.activeSpaceId.toLowerCase()) {
        return 'admitted'
      }
      return 'foreign'
    }
    if (
      scope.primarySpaceId != null
      && scope.primarySpaceId === scope.activeSpaceId
      && LEGACY_DEFAULT_WORKSPACE_CWD_RE.test(cwd)
    ) {
      return 'admitted'
    }
  }

  if (summary?.parentId !== undefined) {
    const parentStatus = classifySessionForSpace(summary.parentId, list, index, scope, visited)
    if (parentStatus !== 'legacy') return parentStatus
  }

  return 'legacy'
}

function isZeroTurnBlankStub(summary: SessionSummary | undefined): boolean {
  if (summary === undefined) return false
  if ((summary.retainedBy.mainView ?? 0) > 0) return false
  if (summary.running) return false
  return summary.blank
}

function isLegacyStubSession(summary: SessionSummary | undefined): boolean {
  if (summary === undefined) return false
  if ((summary.retainedBy.mainView ?? 0) > 0) return false
  return summary.blank
}

/**
 * Determine whether one Session is admitted in the active Space.
 * Internal `resident-*` sessions require tool-view admission and explicit Space ownership; unowned legacy blank stubs are excluded.
 * Space-owned blank sessions remain admitted for direct open/reuse while
 * {@link filterSessionsForSpace} suppresses zero-turn blank stubs from listings.
 * @param sessionId - Session identifier to test.
 * @param list - complete Session catalog snapshot.
 * @param allWorkspaces - unfiltered Host Workspaces (needed to match foreign and allowed root paths).
 * @param scope - active Space isolation scope.
 * @param includeResident - allow an internal resident Session with explicit ownership; it never uses legacy admission.
 * @returns true when the Session is admitted in the active Space.
 */
export function isSessionAdmittedInSpace(
  sessionId: SessionId,
  list: SessionListState,
  allWorkspaces: readonly WorkspaceView[],
  scope: WorkspaceSpaceScope,
  includeResident: boolean = false,
): boolean {
  const resident = sessionId.startsWith('resident-')
  if (resident && (!includeResident || scope.activeSpaceId === null)) return false
  if (scope.activeSpaceId === null) return true
  const summary = list.byId[sessionId]
  const index = spaceScopeIndex(allWorkspaces, scope)
  const classification = classifySessionForSpace(sessionId, list, index, scope, new Set())
  if (classification === 'admitted') return true
  if (classification === 'foreign') return false
  if (resident) return false
  if (scope.primarySpaceId == null || scope.primarySpaceId !== scope.activeSpaceId) return false
  return !isLegacyStubSession(summary)
}

/**
 * Filter a {@link SessionListState} to Sessions admitted in the active Space.
 * Excludes internal `resident-*` sessions and zero-turn blank stubs across both
 * admitted and legacy scopes.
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
  if (scope.activeSpaceId === null) {
    const internal = (id: string): boolean => id.startsWith('resident-') && !isAutomationWork(list, id as SessionId)
    const hasResident = list.ids.some(internal) || Object.keys(list.byId).some(internal)
    if (!hasResident) return list
    const ids = list.ids.filter(id => !internal(id))
    const byId = Object.fromEntries(
      Object.entries(list.byId).filter(([id]) => !internal(id)),
    )
    return { ...list, ids, byId }
  }
  const index = spaceScopeIndex(allWorkspaces, scope)
  const allowLegacy = scope.primarySpaceId != null && scope.primarySpaceId === scope.activeSpaceId
  const cache = new Map<SessionId, boolean>()
  const admitted = (id: SessionId): boolean => {
    const cached = cache.get(id)
    if (cached !== undefined) return cached
    const automation = id.startsWith('resident-') && isAutomationWork(list, id)
    if (id.startsWith('resident-') && !automation) {
      cache.set(id, false)
      return false
    }
    const summary = list.byId[id]
    if (isZeroTurnBlankStub(summary)) {
      cache.set(id, false)
      return false
    }
    const classification = classifySessionForSpace(id, list, index, scope, new Set())
    const ok = classification === 'admitted'
      || (automation && classification !== 'foreign')
      || (classification === 'legacy' && allowLegacy && !isLegacyStubSession(summary))
    cache.set(id, ok)
    return ok
  }
  const ids = list.ids.filter(admitted)
  const byId = Object.fromEntries(
    Object.entries(list.byId).filter(([id]) => admitted(id as SessionId)),
  )
  return { ...list, ids, byId }
}
