/**
 * Derives the workspace browser tree from caller-projected Workspace and
 * Session order. Unassigned Sessions trail under Ungrouped; a Session is listed
 * from its first message.
 */
import {
  type SessionListState, type SessionSearchResultItem, type SessionSummary,
} from '@moonweaveai/orsus-api-session-controller/client'
import type { WorkspaceId, WorkspaceLocation, WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/client'
import type {
  SessionStatusSnapshot,
} from '@moonweaveai/orsus-client-ui-session/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { workspaceTitleOf } from '@moonweaveai/orsus-util-workspace-path'
import type { SessionHierarchyState } from './session-hierarchy.ts'
import { isOpaqueWorkspaceOrSessionLabel } from './space-scope.ts'

const OPAQUE_STORED_TITLE_RE = new RegExp(
  '^(?:'
  + '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  + '|[0-9a-f]{32}'
  + '|(?:resident|local-owner|account)-.+'
  + '|chat:.+'
  + '|default-workspace'
  + '|(?:session|ses|sess)-(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8,})'
  + ')$',
  'iu',
)

type WorkList = SessionListState & { readonly hierarchy?: SessionHierarchyState }

/** Kind of work a Session carries, in the order the sidebar lists the kinds. */
export const WORK_KINDS = ['conversation', 'mention', 'task', 'project', 'goal', 'automation', 'computer', 'side-chat', 'worker'] as const

/** One of {@link WORK_KINDS}. */
export type WorkKind = typeof WORK_KINDS[number]

/**
 * Identify recorded work without inferring purpose from titles or paths.
 * @param list - authorized Session catalog and optional hierarchy.
 * @param id - Session being displayed.
 * @returns the primary work label, if one was recorded.
 */
export function workKind(list: WorkList, id: SessionId): WorkKind | undefined {
  const values: Readonly<Record<string, unknown>> | undefined = list.projectionsBySession[id]?.values
  // What the Session was opened for is recorded on it; older Sessions are read from their other facts below.
  const recorded = (values?.['sessionWork'] as { readonly kind?: unknown } | null | undefined)?.kind
  if (recorded === 'message') return 'mention'
  const known = WORK_KINDS.find(kind => kind === recorded)
  if (known !== undefined) return known
  if (values?.['automationWork'] === true) return 'automation'
  const path = list.hierarchy?.paths.get(id)
  const purpose = path?.find(group => group.kind === 'agent')?.purpose
  if (purpose === 'task' || purpose === 'mention') return purpose
  if (list.hierarchy?.executions.has(id) || path?.some(group => group.kind === 'directory')) return 'project'
  if (values?.['goal'] != null) return 'goal'
  if (computerPlaceOf(list, id) !== undefined) return 'computer'
  return purpose === 'conversation' ? purpose : undefined
}

/**
 * Whether a rule, or an agent working on its own, works in this Session. Such an agent thread is listed like other
 * work, under its own name.
 * @param list - sessions list snapshot carrying per-Session projection values.
 * @param sessionId - Session to classify.
 * @returns true when the Session records automation work or received a rule's trigger.
 */
export function isAutomationWork(list: SessionListState, sessionId: SessionId): boolean {
  const values: Readonly<Record<string, unknown>> | undefined = list.projectionsBySession[sessionId]?.values
  const recorded = (values?.['sessionWork'] as { readonly kind?: unknown } | null | undefined)?.kind
  return recorded === 'automation' || values?.['automationWork'] === true
}

/**
 * Whether the Session only drafts an automation for the editor. Its messages are the editor's requests, not a
 * conversation the member held, so navigation does not list it.
 * @param list - sessions list snapshot carrying per-Session projection values.
 * @param sessionId - Session to classify.
 * @returns true for a Session of the unlisted `automation-rule` preset.
 */
export function isDraftingSession(list: SessionListState, sessionId: SessionId): boolean {
  const values: Readonly<Record<string, unknown>> | undefined = list.projectionsBySession[sessionId]?.values
  return values?.['agentPreset'] === 'automation-rule'
}

/**
 * Whether two Session lists show the same in the Workspace browser. A Session's statistics change on every Step
 * of a running Agent; the browser must not render for them. Keep the compared projections in step with what this
 * module reads from `projectionsBySession`.
 * @param left - list on screen.
 * @param right - newer list.
 * @returns false when a fact the browser shows, orders, or groups by differs.
 */
export function sameBrowserList(left: SessionListState, right: SessionListState): boolean {
  if (left === right) return true
  if (left.phase !== right.phase || left.ids.length !== right.ids.length
    || left.ids.some((id, index) => id !== right.ids[index])) return false
  return sameRecords(left.byId, right.byId, sameSummary)
    && sameRecords(left.projectionsBySession, right.projectionsBySession, (a, b) => sameProjections(a.values, b.values))
}

function sameRecords<Row>(
  left: Readonly<Record<string, Row>>, right: Readonly<Record<string, Row>>, same: (a: Row, b: Row) => boolean,
): boolean {
  if (left === right) return true
  const keys = Object.keys(right)
  return keys.length === Object.keys(left).length && keys.every((key) => {
    const before = left[key]
    return before !== undefined && (before === right[key] || same(before, right[key] as Row))
  })
}

/** Every summary field except the projection values, which are compared by the facts read from them. */
function sameSummary(left: SessionSummary, right: SessionSummary): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)] as (keyof SessionSummary)[])
  keys.delete('projectionValues')
  return [...keys].every(key => Object.is(left[key], right[key]))
}

function sameProjections(left: Readonly<Record<string, unknown>>, right: Readonly<Record<string, unknown>>): boolean {
  const kind = (value: unknown): unknown => (value as { readonly kind?: unknown } | null | undefined)?.kind
  return left === right || (kind(left['sessionWork']) === kind(right['sessionWork'])
    && (left['goal'] == null) === (right['goal'] == null)
    && [
      'automationWork', 'computerUse', 'agentPreset', 'subagentCatalog',
      'workspaceLocation', 'workingDirectory', 'environmentBinding',
    ].every(key => Object.is(left[key], right[key])))
}

/** Group key for Sessions outside every Workspace. */
export const UNGROUPED_KEY = ''

/**
 * Resolve the Workspace browser group that owns one Session.
 * @param workspaces - authoritative Workspace membership.
 * @param sessionId - Session whose browser group is required.
 * @returns owning Workspace id, or {@link UNGROUPED_KEY} when no Workspace accounts for it.
 */
export function owningGroupKey(
  workspaces: readonly WorkspaceView[],
  sessionId: SessionId,
): string {
  return (workspaces.find(workspace => workspace.sessionIds.includes(sessionId))
    ?.workspaceId as string | undefined) ?? UNGROUPED_KEY
}

/** Group key for Sessions in which an Agent operates a computer. */
export const COMPUTER_GROUP_KEY = 'computer'

/** Where a Session's Agent operates a computer: its browser tab, this computer, or its own computer. */
export type ComputerPlace = 'tab' | 'mine' | 'own'

/**
 * Read the computer a Session's Agent operates from the Session's `computerUse` projection.
 * @param list - sessions list snapshot carrying per-Session projection values.
 * @param sessionId - Session to classify.
 * @returns the place, or undefined when the Session's log records no computer operation.
 */
export function computerPlaceOf(list: WorkList, sessionId: SessionId): ComputerPlace | undefined {
  // The projection belongs to an optional plugin, so its wire value is read untyped and checked here.
  const values: Readonly<Record<string, unknown>> | undefined = list.projectionsBySession[sessionId]?.values
  const value = values?.['computerUse']
  return value === 'tab' || value === 'mine' || value === 'own' ? value : undefined
}

/**
 * Resolve the browser group that lists one Session.
 * @param list - sessions list snapshot carrying per-Session projection values.
 * @param workspaces - authoritative Workspace membership.
 * @param sessionId - Session whose listing group is required.
 * @returns {@link COMPUTER_GROUP_KEY} for a Session operating a computer, otherwise its {@link owningGroupKey}.
 */
export function listedGroupKey(
  list: WorkList,
  workspaces: readonly WorkspaceView[],
  sessionId: SessionId,
): string {
  return computerPlaceOf(list, sessionId) === undefined ? owningGroupKey(workspaces, sessionId) : COMPUTER_GROUP_KEY
}

/** Pending interaction kinds with dedicated Workspace-row presentation. */
export type SessionPendingInteractionStatus = 'approval' | 'plan-review' | 'question'
type SessionStatuses = SessionStatusSnapshot

function mainSessionId(list: WorkList): SessionId | undefined {
  return Object.values(list.byId)
    .find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
}

/** One top-level session row in a group or the flat list. */
export interface SessionNode {
  kind?: WorkKind | undefined
  id: SessionId
  /** Stored title, or empty; the renderer localizes unnamed row labels. */
  title: string
  /** A Session-scoped UI consumer is awaiting this user. */
  pendingInteraction?: SessionPendingInteractionStatus
  running: boolean
  /** Running direct children in the loaded subagent catalog. */
  runningSubagentCount: number
  /** Finished running while not selected and not yet opened (the green "done" reminder dot). */
  completed: boolean
  /** In the registry-global pin set: leads its section, reorderable only among pinned rows. */
  pinned: boolean
  /** In the registry-global archive set: shown grayed in place and not openable. */
  archived: boolean
  updatedAt: number
  /** Child sessions are indented under their parent. */
  depth?: number
  /** Present on Sessions of the computer group. */
  computer?: ComputerPlace
}

/** Session order selected by the Workspace browser. */
export type SessionOrderBy = 'manual' | 'updated'

/** One workspace group section: header row facts + visible top-level session rows. */
export interface GroupNode {
  /** Group key: the workspace id, {@link UNGROUPED_KEY}, or {@link COMPUTER_GROUP_KEY}. */
  key: string
  /** Backing Workspace id; absent only for the ungrouped bucket. */
  workspaceId: WorkspaceId | undefined
  /** Execution location backing this Workspace; absent for ungrouped or host-default groups. */
  location?: WorkspaceLocation | undefined
  cwd: string | undefined
  /** Workspace creation time (epoch ms); absent only for the ungrouped bucket. */
  createdAt: number | undefined
  label: string
  /** Total visible sessions in the group. */
  sessionCount: number
  expanded: boolean
  /** The group contains the selected session. */
  containsCurrent: boolean
  /** Visible session rows (empty while the group is folded). */
  sessions: readonly SessionNode[]
}

/** One flat search row combining list metadata with an optional content match. */
export interface SearchResultNode {
  kind?: WorkKind | undefined
  id: SessionId
  title: string
  workspace: string
  /** A Session-scoped UI consumer is awaiting this user. */
  pendingInteraction?: SessionPendingInteractionStatus
  running: boolean
  /** Running direct children in the loaded subagent catalog. */
  runningSubagentCount: number
  /** Finished running while not selected and not yet opened (the green "done" reminder dot). */
  completed: boolean
  /** In the registry-global archive set: shown grayed and not openable. */
  archived: boolean
  snippet?: string
}

/** Bounded merged search projection plus the refine-query hint bit. */
export interface SearchResultSet {
  items: readonly SearchResultNode[]
  hasMore: boolean
}

/** Viewing state consumed by the derivation. */
export interface TreeView {
  expandedGroups: readonly string[]
  /** Browser-local order for Sessions without a backing Workspace account. */
  ungroupedOrder?: readonly string[]
}

interface Group {
  key: string
  workspaceId: WorkspaceId | undefined
  location?: WorkspaceLocation | undefined
  cwd: string | undefined
  createdAt: number | undefined
  label: string
  sessions: SessionSummary[]
}

/**
 * Directory display label: basename of the path (both separators accepted).
 * Ungrouped-bucket fallback for surfaces without a workspace title.
 * @param cwd - directory path, or undefined for the ungrouped bucket.
 * @returns basename, the raw cwd when it has no basename, or an empty ungrouped marker.
 */
export function workspaceLabel(cwd: string | undefined): string {
  if (cwd === undefined || cwd === '') return ''
  const base = workspaceTitleOf(cwd)
  const candidate = base !== '' ? base : cwd
  return isOpaqueWorkspaceOrSessionLabel(candidate) ? '' : candidate
}

/**
 * Project known account members by current Session recency.
 * @param sessionIds - authoritative account membership.
 * @param summaries - current Session summaries; members without a summary are omitted until it arrives.
 * @returns known members newest first, with Session identity as the deterministic tie-break.
 */
export function orderByRecency(
  sessionIds: readonly SessionId[],
  summaries: SessionListState['byId'],
): SessionId[] {
  return sessionIds.flatMap((id) => {
    const summary = summaries[id]
    if (summary === undefined) return []
    return [{ id, rank: summary.updatedAt }]
  })
    .sort((a, b) => {
      if (a.rank !== b.rank) return b.rank - a.rank
      return a.id < b.id ? -1 : 1
    })
    .map(member => member.id)
}

/**
 * Reconcile a browser-local manual order with current account membership.
 * New ordinary forks precede their sources without changing saved entries' relative order.
 * @param memberIds - authoritative account membership.
 * @param savedOrder - previously saved browser-local order.
 * @param summaries - current Session metadata; unknown new members wait for their summaries.
 * @param rowState - global pin and archive membership; only account members can supplement the order.
 * @returns saved relative positions plus missing members ordered by pin, fork source, recency, and archive status.
 */
export function reconcileManualOrder(
  memberIds: readonly SessionId[],
  savedOrder: readonly string[] | undefined,
  summaries: SessionListState['byId'],
  rowState?: Pick<SessionRowState, 'pinnedSessionIds' | 'archivedSessionIds'>,
): SessionId[] {
  const members = new Map(memberIds.map(id => [id as string, id]))
  const included = new Set<string>()
  const ordered: SessionId[] = []
  for (const key of savedOrder ?? []) {
    const id = members.get(key)
    if (id === undefined || included.has(key)) continue
    ordered.push(id)
    included.add(key)
  }
  const archived = new Set(rowState?.archivedSessionIds)
  const pins: SessionId[] = []
  for (const sessionId of rowState?.pinnedSessionIds ?? []) {
    const id = members.get(sessionId)
    if (id === undefined || included.has(id) || archived.has(id) || summaries[id] === undefined) continue
    pins.push(id)
    included.add(id)
  }
  const ordinary: SessionId[] = []
  const archives: SessionId[] = []
  for (const id of orderByRecency([...members.values()].filter(id => !included.has(id)), summaries)) {
    if (archived.has(id)) archives.push(id)
    else ordinary.push(id)
  }
  const result = [...pins, ...ordered, ...ordinary, ...archives]
  const pending = new Set(ordinary)
  const placeFork = (id: SessionId): void => {
    if (!pending.delete(id)) return
    const parentId = summaries[id]?.parentId
    if (parentId === undefined || parentId === id || !result.includes(parentId)) return
    placeFork(parentId)
    result.splice(result.indexOf(id), 1)
    result.splice(result.indexOf(parentId), 0, id)
  }
  for (const id of [...ordinary].reverse()) placeFork(id)
  return result
}

/**
 * Archived-row visibility choice: the default hides archived rows, `show`
 * mixes them into their kept slots, and `only` restricts the view (and
 * search) to archived rows.
 */
export type ArchivedFilter = 'default' | 'show' | 'only' | 'pinned'

/**
 * Ordinary sessions are visible; a session without its first message is not
 * listed. Subagent children without an authorized execution use their parent header catalog. Archived
 * sessions follow the archived filter, while their accounting slots remain
 * either way so unarchiving restores position.
 */
function sessionVisible(
  list: WorkList,
  session: SessionSummary,
  archived: ReadonlySet<SessionId>,
  archivedFilter: ArchivedFilter,
  pinned?: ReadonlySet<SessionId>,
): boolean {
  if (session.origin === 'subagent' && !list.hierarchy?.executions.has(session.id)) return false
  if (session.id.startsWith('resident-') && !isAutomationWork(list, session.id)) return false
  if (session.blank || isDraftingSession(list, session.id)) return false
  switch (archivedFilter) {
    case 'default':
      return !archived.has(session.id)
    case 'show':
      return true
    case 'only':
      return archived.has(session.id)
    case 'pinned':
      return !archived.has(session.id) && pinned?.has(session.id) === true
    /* v8 ignore next 2 -- closed-union backstop; only reached if the filter is forged */
    default:
      return assertNever(archivedFilter)
  }
}

/** Registry-global row state consumed by every tree derivation. */
export interface SessionRowState {
  /** Registry-global pin ids; pinned rows lead their section in the local order. */
  pinnedSessionIds: readonly SessionId[]
  /** Archive set; members keep their slots and show grayed while visible. */
  archivedSessionIds: readonly SessionId[]
  /** Archived-row visibility choice applied to lists and search alike. */
  archivedFilter: ArchivedFilter
}

/** Pinned rows lead; both partitions keep the caller's order. */
function sectionMembers(
  members: readonly SessionSummary[],
  pinned: ReadonlySet<SessionId>,
  archived: ReadonlySet<SessionId>,
): SessionSummary[] {
  const leading: SessionSummary[] = []
  const rest: SessionSummary[] = []
  for (const member of members) {
    if (!archived.has(member.id) && pinned.has(member.id)) leading.push(member)
    else rest.push(member)
  }
  return [...leading, ...rest]
}

/** Stored title of a session; unnamed history yields an empty title, which the renderer localizes and search skips. */
function sessionTitle(session: SessionSummary): string {
  const trimmed = session.title?.trim() ?? ''
  return trimmed === '' || OPAQUE_STORED_TITLE_RE.test(trimmed) ? '' : trimmed
}

/** Build one group without projecting session lineage into presentation. */
function buildGroup(
  key: string,
  workspaceId: WorkspaceId | undefined,
  cwd: string | undefined,
  createdAt: number | undefined,
  label: string,
  members: readonly SessionSummary[],
  location?: WorkspaceLocation,
): Group {
  return { key, workspaceId, ...(location === undefined ? {} : { location }), cwd, createdAt, label, sessions: [...members] }
}

/** Apply a stored Ungrouped order and append newly loose Sessions by recency. */
function orderedUngrouped(
  members: readonly SessionSummary[],
  stored: readonly string[] | undefined,
  summaries: SessionListState['byId'],
): SessionSummary[] {
  const byId = new Map(members.map(session => [session.id as string, session]))
  const ids = stored === undefined
    ? orderByRecency(members.map(session => session.id), summaries)
    : reconcileManualOrder(members.map(session => session.id), stored, summaries)
  return ids.flatMap((id) => {
    const session = byId.get(id)
    /* v8 ignore next -- ids are projected exclusively from the members used to build byId. */
    return session === undefined ? [] : [session]
  })
}

/** Visible Sessions of the computer group, newest first. */
function computerMembers(
  list: WorkList,
  archived: ReadonlySet<SessionId>,
  archivedFilter: ArchivedFilter,
  pinned: ReadonlySet<SessionId>,
): SessionSummary[] {
  const operating = list.ids.filter((id) => {
    const session = list.byId[id]
    return session !== undefined && computerPlaceOf(list, id) !== undefined
      && sessionVisible(list, session, archived, archivedFilter, pinned)
  })
  return orderByRecency(operating, list.byId).map(id => list.byId[id] as SessionSummary)
}

/**
 * Group Sessions by Workspace: one group per caller-ordered entity, with
 * members resolved from caller-ordered sessionIds. Sessions outside every
 * Workspace trail in the browser-local Ungrouped order, which falls back to
 * recency before that order is initialized. Sessions operating a computer
 * form one last group instead.
 */
function groupByWorkspace(
  list: WorkList,
  workspaces: readonly WorkspaceView[],
  archived: ReadonlySet<SessionId>,
  archivedFilter: ArchivedFilter,
  ungroupedOrder: readonly string[] | undefined,
  pinned: ReadonlySet<SessionId>,
): Group[] {
  const groups: Group[] = []
  const accounted = new Set<SessionId>()
  for (const workspace of workspaces) {
    const members: SessionSummary[] = []
    for (const id of workspace.sessionIds) {
      const summary = list.byId[id]
      if (summary === undefined) continue // account may lead the list pull; the row appears when the summary lands
      accounted.add(id)
      if (!sessionVisible(list, summary, archived, archivedFilter, pinned)) continue
      if (computerPlaceOf(list, id) !== undefined) continue
      members.push(summary)
    }
    // The archived-only view lists archives, not the Workspace inventory, so
    // a Workspace without archived Sessions contributes no group.
    if ((archivedFilter === 'only' || archivedFilter === 'pinned') && members.length === 0) continue
    groups.push(buildGroup(
      workspace.workspaceId, workspace.workspaceId, workspace.path,
      Date.parse(workspace.createdAt), workspace.title, members, workspace.location,
    ))
  }
  const stray = list.ids
    .map(id => list.byId[id])
    .filter((s): s is SessionSummary =>
      s !== undefined && !accounted.has(s.id) && computerPlaceOf(list, s.id) === undefined
      && sessionVisible(list, s, archived, archivedFilter, pinned))
  if (stray.length > 0) {
    groups.push(buildGroup(
      UNGROUPED_KEY,
      undefined,
      undefined,
      undefined,
      '',
      orderedUngrouped(stray, ungroupedOrder, list.byId),
    ))
  }
  const operating = computerMembers(list, archived, archivedFilter, pinned)
  if (operating.length > 0) {
    groups.push(buildGroup(COMPUTER_GROUP_KEY, undefined, undefined, undefined, '', operating))
  }
  return groups
}

/** Keep navigation presentation independent from domain-owned interaction objects. */
function visiblePendingKind(kind: string | undefined): SessionPendingInteractionStatus | undefined {
  switch (kind) {
    case 'approval':
    case 'plan-review':
    case 'question':
      return kind
    // An approval kept in the Inbox waits for the same decision as a live one.
    case 'stored-approval':
      return 'approval'
    default:
      return undefined
  }
}

function sessionDepth(list: WorkList, id: SessionId, seen = new Set<string>()): number {
  const parent = list.byId[id]?.parentId
  if (parent === undefined || seen.has(id)) return 0
  seen.add(id)
  return 1 + sessionDepth(list, parent, seen)
}

function runningChildCount(list: WorkList, parentId: SessionId, statuses: SessionStatuses): number {
  return list.projectionsBySession[parentId]?.values.subagentCatalog?.reduce(
    (count, child) => count + ((statuses.get(child.id)?.running ?? list.byId[child.id]?.running) === true ? 1 : 0),
    0,
  ) ?? 0
}

function sessionNode(
  s: SessionSummary,
  list: WorkList,
  statuses: SessionStatuses,
  pinned: ReadonlySet<SessionId>,
  archived: ReadonlySet<SessionId>,
): SessionNode {
  const status = statuses.get(s.id)
  const pendingInteraction = visiblePendingKind(status?.pendingInteraction?.kind)
  const computer = computerPlaceOf(list, s.id)
  return {
    ...(computer === undefined ? {} : { computer }),
    id: s.id,
    title: sessionTitle(s),
    kind: workKind(list, s.id),
    running: status?.running ?? s.running,
    runningSubagentCount: runningChildCount(list, s.id, statuses),
    completed: status?.completionUnread === true,
    pinned: !archived.has(s.id) && pinned.has(s.id),
    archived: archived.has(s.id),
    updatedAt: s.updatedAt,
    depth: sessionDepth(list, s.id),
    ...(pendingInteraction === undefined ? {} : { pendingInteraction }),
  }
}

/**
 * Derive the workspace browser groups with every session as a top-level row.
 *
 * Every group shows, except that the archived-only filter drops groups
 * without visible members; sessions populate under expanded groups with
 * pinned rows leading in the selected local order. Sessions without a first
 * message are excluded; archived sessions keep their slots and appear per the archived filter. Content
 * search lives outside this derivation (see {@link deriveSearchResults}).
 * @param list - sessions list snapshot (`mainView` retention feeds containsCurrent).
 * @param workspaces - real Workspaces in Host group order with caller-projected Session order.
 * @param rowState - registry-global pin and archive sets plus the archived filter.
 * @param statuses - unified UI status by Session.
 * @param view - local expansion arrays.
 * @returns group sections in render order.
 */
export function deriveGroups(
  list: WorkList,
  workspaces: readonly WorkspaceView[],
  rowState: SessionRowState,
  statuses: SessionStatuses,
  view: TreeView,
): GroupNode[] {
  const archived = new Set(rowState.archivedSessionIds)
  const pinned = new Set(rowState.pinnedSessionIds)
  const expandedGroups = new Set(view.expandedGroups)
  const current = mainSessionId(list)
  const currentGroup = current === undefined
    ? undefined
    : listedGroupKey(list, workspaces, current)
  const groups: GroupNode[] = []
  for (const g of groupByWorkspace(list, workspaces, archived, rowState.archivedFilter, view.ungroupedOrder, pinned)) {
    const expanded = expandedGroups.has(g.key)
    groups.push({
      key: g.key,
      workspaceId: g.workspaceId,
      ...(g.location === undefined ? {} : { location: g.location }),
      cwd: g.cwd,
      createdAt: g.createdAt,
      label: g.label,
      sessionCount: g.sessions.length,
      expanded,
      containsCurrent: g.key === currentGroup,
      sessions: expanded
        ? sectionMembers(g.sessions, pinned, archived)
          .map(session => sessionNode(session, list, statuses, pinned, archived))
        : [],
    })
  }
  return groups
}

/**
 * Select complete flat-list membership, independently of archive visibility.
 * @param list - sessions list snapshot.
 * @returns known ordinary Session ids, including archives.
 */
export function sessionMemberIds(list: WorkList): SessionId[] {
  return visibleSessionIds(list, [], 'show')
}

/**
 * Select visible flat-list members without deriving row presentation or ordering.
 * @param list - sessions list snapshot.
 * @param archivedSessionIds - registry-global archive set.
 * @param archivedFilter - archived-row visibility choice.
 * @param pinnedSessionIds - registry-global pin set for the pinned filter.
 * @returns known visible Session ids in list order, including ordinary forks.
 */
export function visibleSessionIds(
  list: WorkList,
  archivedSessionIds: readonly SessionId[],
  archivedFilter: ArchivedFilter,
  pinnedSessionIds: readonly SessionId[] = [],
): SessionId[] {
  const archived = new Set(archivedSessionIds)
  const pinned = new Set(pinnedSessionIds)
  return list.ids.filter((id) => {
    const s = list.byId[id]
    return s !== undefined && sessionVisible(list, s, archived, archivedFilter, pinned)
  })
}

/**
 * Derive flat rows from the browser's complete ordered Session ids, with
 * pinned rows fronted ahead of the supplied order.
 * @param list - sessions list snapshot used to select the ids.
 * @param sessionIds - complete account members in the selected order, including hidden archives.
 * @param rowState - registry-global pin and archive sets plus the archived filter.
 * @param statuses - unified UI status by Session.
 * @returns flat rows in sectioned order with current status indicators, without the computer group's Sessions.
 */
export function deriveFlat(
  list: WorkList,
  sessionIds: readonly SessionId[],
  rowState: SessionRowState,
  statuses: SessionStatuses,
): SessionNode[] {
  const archived = new Set(rowState.archivedSessionIds)
  const pinned = new Set(rowState.pinnedSessionIds)
  const members = sessionIds.flatMap((id) => {
    const session = list.byId[id]
    return session !== undefined && computerPlaceOf(list, id) === undefined
      && sessionVisible(list, session, archived, rowState.archivedFilter, pinned)
      ? [session]
      : []
  })
  return sectionMembers(members, pinned, archived)
    .map(session => sessionNode(session, list, statuses, pinned, archived))
}

/** Prefix of the group keys the kind arrangement uses. */
export const KIND_GROUP_PREFIX = 'kind:'

/**
 * Split flat rows into one section for each kind of work present, in the fixed kind order.
 * @param rows - flat rows in their listed order; a row without a recorded kind counts as a conversation.
 * @param current - selected Session.
 * @param expanded - whether the group of one key is unfolded.
 * @returns the sections; folded ones keep their count and carry no rows.
 */
export function groupByKind(
  rows: readonly SessionNode[], current: string | undefined, expanded: (key: string) => boolean,
): (GroupNode & { readonly kind: WorkKind })[] {
  return WORK_KINDS.flatMap((kind) => {
    const members = rows.filter(row => (row.kind ?? 'conversation') === kind)
    if (members.length === 0) return []
    const key = `${KIND_GROUP_PREFIX}${kind}`
    const open = expanded(key)
    return [{
      kind, key, workspaceId: undefined, cwd: undefined, createdAt: undefined, label: '', sessionCount: members.length,
      expanded: open, containsCurrent: members.some(row => row.id === current), sessions: open ? members : [],
    }]
  })
}

/**
 * Derive the computer group listed under the flat list.
 * @param list - sessions list snapshot.
 * @param rowState - registry-global pin and archive sets plus the archived filter.
 * @param statuses - unified UI status by Session.
 * @param expanded - whether the group is unfolded.
 * @returns the group, or undefined when no visible Session operates a computer.
 */
export function deriveComputerGroup(
  list: WorkList,
  rowState: SessionRowState,
  statuses: SessionStatuses,
  expanded: boolean,
): GroupNode | undefined {
  const archived = new Set(rowState.archivedSessionIds)
  const pinned = new Set(rowState.pinnedSessionIds)
  const members = computerMembers(list, archived, rowState.archivedFilter, pinned)
  if (members.length === 0) return undefined
  const current = mainSessionId(list)
  return {
    key: COMPUTER_GROUP_KEY,
    workspaceId: undefined,
    cwd: undefined,
    createdAt: undefined,
    label: '',
    sessionCount: members.length,
    expanded,
    containsCurrent: current !== undefined && members.some(session => session.id === current),
    sessions: expanded
      ? sectionMembers(members, pinned, archived).map(session => sessionNode(session, list, statuses, pinned, archived))
      : [],
  }
}

/**
 * Merge immediate title/Workspace substring matches with ranked Host content
 * matches. Local rows lead newest-first, content-only rows retain backend
 * order, and duplicate sessions receive the backend snippet in place.
 * @param list - session metadata authority.
 * @param workspaces - Workspace membership and display labels.
 * @param query - caller text; surrounding whitespace is ignored.
 * @param archivedSessionIds - registry-global archive set (members match per the archived filter).
 * @param archivedFilter - archived-row visibility choice; search follows it.
 * @param statuses - unified UI status by Session.
 * @param content - ranked Host content-search page.
 * @param limit - protocol-owned maximum merged row count.
 * @param pinnedSessionIds - registry-global pin set for the pinned filter.
 * @returns bounded deduplicated flat rows and a refine-query hint bit.
 */
export function deriveSearchResults(
  list: WorkList,
  workspaces: readonly WorkspaceView[],
  query: string,
  archivedSessionIds: readonly SessionId[],
  archivedFilter: ArchivedFilter,
  statuses: SessionStatuses,
  content: { items: readonly SessionSearchResultItem[]; hasMore: boolean },
  limit: number,
  pinnedSessionIds: readonly SessionId[] = [],
): SearchResultSet {
  const q = query.trim().toLowerCase()
  if (q === '') return { items: [], hasMore: false }
  const archived = new Set(archivedSessionIds)
  const pinned = new Set(pinnedSessionIds)

  const workspaceBySession = new Map<SessionId, string>()
  for (const workspace of workspaces) {
    for (const sessionId of workspace.sessionIds) {
      if (!workspaceBySession.has(sessionId)) workspaceBySession.set(sessionId, workspace.title)
    }
  }
  const labelOf = (summary: SessionSummary): string =>
    workspaceBySession.get(summary.id) ?? workspaceLabel(summary.cwd)
  const contentBySession = new Map<SessionId, SessionSearchResultItem>()
  for (const item of content.items) {
    if (!contentBySession.has(item.sessionId)) contentBySession.set(item.sessionId, item)
  }

  const local: SessionSummary[] = []
  for (const id of list.ids) {
    const summary = list.byId[id]
    if (summary === undefined || !sessionVisible(list, summary, archived, archivedFilter, pinned)) continue
    if (
      sessionTitle(summary).toLowerCase().includes(q)
      || labelOf(summary).toLowerCase().includes(q)
    ) {
      local.push(summary)
    }
  }
  const localById = new Map(local.map(summary => [summary.id, summary]))
  const orderedLocal = orderByRecency(local.map(summary => summary.id), list.byId)
    .map(id => localById.get(id) as SessionSummary)

  const ordered: SessionSummary[] = []
  const included = new Set<SessionId>()
  const include = (summary: SessionSummary): void => {
    if (included.has(summary.id)) return
    included.add(summary.id)
    ordered.push(summary)
  }
  for (const summary of orderedLocal) include(summary)
  for (const item of content.items) {
    const summary = list.byId[item.sessionId]
    if (summary !== undefined && sessionVisible(list, summary, archived, archivedFilter, pinned)) include(summary)
  }

  return {
    items: ordered.slice(0, limit).map((summary) => {
      const match = contentBySession.get(summary.id)
      const status = statuses.get(summary.id)
      const pendingInteraction = visiblePendingKind(status?.pendingInteraction?.kind)
      return {
        id: summary.id,
        title: sessionTitle(summary),
        kind: workKind(list, summary.id),
        workspace: labelOf(summary),
        running: status?.running ?? summary.running,
        runningSubagentCount: runningChildCount(list, summary.id, statuses),
        ...(pendingInteraction === undefined
          ? {}
          : { pendingInteraction }),
        completed: status?.completionUnread === true,
        archived: archived.has(summary.id),
        ...match === undefined ? {} : { snippet: match.snippet },
      }
    }),
    hasMore: content.hasMore || ordered.length > limit,
  }
}

/** Normalize separators for comparison without interpreting POSIX backslashes as separators. */
function folderPath(path: string): string {
  const windows = /^[A-Za-z]:[/\\]/.test(path) || path.startsWith('\\\\')
  return (windows ? path.replaceAll('\\', '/') : path).replace(/\/+$/, '')
}

/**
 * Find the nearest registered ancestor, excluding the Workspace directory itself.
 * Paths use Host spelling; matching is case-sensitive, like Workspace identity.
 * @param path - Workspace directory.
 * @param parents - registered Workspace directory paths.
 * @returns the owning parent path, or undefined when no parent contains the Workspace.
 */
export function owningParentFolder(path: string, parents: readonly string[]): string | undefined {
  const child = folderPath(path)
  let owner: string | undefined
  let length = -1
  for (const parent of parents) {
    const root = folderPath(parent)
    if (root.length > length && child !== root && child.startsWith(`${root}/`)) {
      owner = parent
      length = root.length
    }
  }
  return owner
}
