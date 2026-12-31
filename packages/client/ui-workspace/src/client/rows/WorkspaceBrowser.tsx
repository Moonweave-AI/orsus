/**
 * The workspace/session browsing region filling the sidebar shell's
 * `sidebar.workspaces` hole: section header (title + view options + add
 * workspace), search, the grouped tree or flat list, and the workspace
 * dialogs. Wide state renders the full browser; rail state renders the two
 * region icons (search / add workspace) as 36px controls on the shell's shared
 * rail entry path, each requesting expansion through the owner share. Adding
 * is the header button's one action, so it raises the directory flow with no
 * menu in between; the flow and its error dialog live in WorkspacePicker
 * (same package — direct composition, no slot between them). A Session row's
 * "..." menu and hover buttons are the `sidebar.workspaces.session.menu.item`
 * and `sidebar.workspaces.session.row.action` lists rendered through this
 * entry's `renderSlot`; the actions in them, this package's own included,
 * are slot entries with their own behavior, so this component threads no
 * action callbacks and hosts no action surface.
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  Button,
  HoverCardGroup,
  IconChevronDownOutlineMedium,
  IconCloseOutlineRegular,
  IconListFilterOutlineRegular,
  IconPlusOutlineRegular,
  IconProjectAddOutlineRegular,
  IconSearchOutlineRegular,
  kit,
  Menu,
  Modal,
  Tooltip,
  isComposingKey,
  SkeletonRows,
} from '@moonweaveai/orsus-client-ui-primitives'
import type {
  SessionListState, SessionSearchResultItem,
} from '@moonweaveai/orsus-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import type { ArchivedFilter, GroupNode, SessionNode, SessionOrderBy, SessionRowState } from '../tree.ts'
import {
  COMPUTER_GROUP_KEY, computerPlaceOf, deriveComputerGroup, deriveFlat, deriveGroups, deriveSearchResults, groupByKind,
  KIND_GROUP_PREFIX, listedGroupKey, orderByRecency, owningParentFolder, reconcileManualOrder, sessionMemberIds, UNGROUPED_KEY,
  sameBrowserList, WORK_KINDS, workKind, type WorkKind,
} from '../tree.ts'
import { ProjectRowItem, SearchResultItem, SessionNodeItem } from './Rows.tsx'
import { SessionProblems } from './SessionProblems.tsx'
import { AnimatedRows } from './AnimatedRows.tsx'
import { WorkKindIcon } from './WorkKindIcon.tsx'
import { FLAT_SESSION_ORDER_KEY, followsManualOrder, type SessionGroupBy } from '../stores.ts'
import {
  canStartUnfiled, filterSessionsForSpace, filterWorkspacesForSpace, formatWorkspaceDisplayLabel, isSessionAdmittedInSpace,
} from '../space-scope.ts'
import { RenameInput } from '../session-actions/RenameSession.tsx'
import { WorkspacePickFlow } from '../WorkspacePicker.tsx'
import css from './WorkspaceBrowser.module.css'

/**
 * Column slide length (--dsw-dur-md) plus a margin: rail-search focus waits it out —
 * focus() forces a synchronous layout and would jank the slide.
 */
const EXPAND_SLIDE_MS = 300
/** Pause between the latest keystroke and a Host content-search request. */
const SEARCH_DEBOUNCE_MS = 250
/** `session.search` wire bound, measured in JavaScript UTF-16 code units. */
const SEARCH_QUERY_MAX_CODE_UNITS = 500
/** Session rows visible per Workspace while no Session raises its watermark. */
const SESSION_WATERMARK_BASE = 5
/** Highest watermark that attention-bearing Sessions raise automatically; Show more and search reveals may exceed it. */
const SESSION_WATERMARK_AUTO_MAX = 50

/** Saved folding of one group; the computer group starts folded and every other group unfolded. */
function isGroupExpanded(expansion: Readonly<Record<string, boolean>>, key: string): boolean {
  return expansion[key] ?? key !== COMPUTER_GROUP_KEY
}

/** Hide domain-owned Sessions from the ordinary list without changing its durable membership. */
function withoutSessions(list: SessionListState, excluded: ReadonlySet<SessionId> | ReadonlyMap<SessionId, unknown>): SessionListState {
  if (excluded.size === 0) return list
  return { ...list, ids: list.ids.filter(id => !excluded.has(id)),
    byId: Object.fromEntries(Object.entries(list.byId).filter(([id]) => !excluded.has(id as SessionId))) }
}

/** The first `watermark` rows, in list order. */
function watermarkRows(sessions: readonly SessionNode[], watermark: number): {
  rows: readonly SessionNode[]
  hiddenCount: number
} {
  const rows = sessions.slice(0, watermark)
  return { rows, hiddenCount: sessions.length - rows.length }
}

/**
 * Smallest watermark that covers every row within the automatic maximum that is running, has a running
 * child, awaits the user, carries an unread completion, or is current, and the reveal target at any position.
 */
function requiredWatermark(
  sessions: readonly SessionNode[],
  current: SessionId | undefined,
  revealSessionId: SessionId | undefined,
): number {
  let index = 0
  let required = 0
  for (const session of sessions) {
    index += 1
    const attention = index <= SESSION_WATERMARK_AUTO_MAX && (
      session.running || session.runningSubagentCount > 0 || session.pendingInteraction !== undefined
      || session.completed || session.id === current
    )
    if (attention || session.id === revealSessionId) required = index
  }
  return required
}

/** Raise each listed group's watermark to its requirement; returns `marks` itself when nothing rises. */
function raiseWatermarks(
  marks: Readonly<Record<string, number>>,
  required: ReadonlyMap<string, number>,
): Readonly<Record<string, number>> {
  let raised = marks
  for (const [key, watermark] of required) {
    if (watermark > (raised[key] ?? SESSION_WATERMARK_BASE)) raised = { ...raised, [key]: watermark }
  }
  return raised
}

/** Keep controlled input and RPC payload inside the session.search wire contract. */
function sanitizeSearchQuery(value: string): string {
  const withoutNul = value.replaceAll('\0', '')
  if (withoutNul.length <= SEARCH_QUERY_MAX_CODE_UNITS) return withoutNul
  let end = SEARCH_QUERY_MAX_CODE_UNITS
  const last = withoutNul.charCodeAt(end - 1)
  const next = withoutNul.charCodeAt(end)
  if (last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end--
  return withoutNul.slice(0, end)
}

/**
 * Accept the native drag at document level while a row drag is active: row
 * hover still owns the insertion marker, and releasing outside the list must
 * not be rendered as a rejected drop before dragend commits that last marker.
 */
function useNativeDragAcceptance(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const acceptDrag = (event: DragEvent): void => {
      event.preventDefault()
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
    }
    const acceptDrop = (event: DragEvent): void => { event.preventDefault() }
    document.addEventListener('dragover', acceptDrag)
    document.addEventListener('drop', acceptDrop)
    return () => {
      document.removeEventListener('dragover', acceptDrag)
      document.removeEventListener('drop', acceptDrop)
    }
  }, [active])
}

/** Live-activity choice of the filter menu; held by the browser so it resets with the page. */
type ActivityFilter = 'all' | 'running' | 'waiting'

/** One row of the filter menu: a live-activity choice or an archive/pin visibility choice. */
type SessionFilter = 'all' | 'running' | 'waiting' | 'pinned' | 'archived' | 'with-archived' | `kind:${WorkKind}`

/** Text of one filter choice. */
function filterLabel(id: SessionFilter, t: WorkspaceBrowserProps['t']): string {
  const kind = WORK_KINDS.find(value => `kind:${value}` === id)
  return kind === undefined ? t(`filter.${id as Exclude<SessionFilter, `kind:${WorkKind}`>}`) : t('filter.kind', { name: t(`work.${kind}`) })
}

/** The filter choice shown as selected for the filter dimensions. */
function currentFilter(activity: ActivityFilter, archived: ArchivedFilter, kind: WorkKind | undefined): SessionFilter {
  if (kind !== undefined) return `kind:${kind}`
  if (activity !== 'all') return activity
  return ({ default: 'all', show: 'with-archived', only: 'archived', pinned: 'pinned' } as const)[archived]
}

/** List heading that names the arrangement and opens the arrangement choices; owns its open state so it resets with the wide chrome. */
function ArrangeMenu({ groupBy, manual, onGroupPick, onOrderPick, onManageSessions, t }: {
  groupBy: SessionGroupBy
  manual: boolean
  onGroupPick: (mode: SessionGroupBy) => void
  onOrderPick: (mode: SessionOrderBy) => void
  onManageSessions: () => void
  t: WorkspaceBrowserProps['t']
}) {
  const [open, setOpen] = useState(false)
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      items={[
        { id: 'workspace', label: t('groupBy.workspace'), role: 'menuitemradio' },
        { id: 'flat', label: t('groupBy.flat'), role: 'menuitemradio' },
        { id: 'kind', label: t('groupBy.kind'), role: 'menuitemradio' },
        { type: 'separator' as const, id: 'arrange-separator' },
        { id: 'workspace-tree', label: t('groupBy.workspaceTree'), role: 'menuitemradio' },
        { id: 'manual', label: t('orderBy.manual'), role: 'menuitemcheckbox' },
        { type: 'separator' as const, id: 'manage-separator' },
        { id: 'manage-sessions', label: t('manager.open'), role: 'menuitem' },
      ]}
      selectedIds={[groupBy, ...(manual ? ['manual'] : [])]}
      onSelect={(id) => {
        if (id === 'workspace' || id === 'workspace-tree' || id === 'flat' || id === 'kind') onGroupPick(id)
        else if (id === 'manual') onOrderPick(manual ? 'updated' : 'manual')
        else if (id === 'manage-sessions') onManageSessions()
        setOpen(false)
      }}
      dense
      listClassName={css.arrangeMenu}
      // Portal: the section header clips overflow, so an in-place list would
      // be cut off at the header's bounds.
      portal
      anchor={(
        <Button size="xs" className={clsx(css.sectionLabel, css.wide)} aria-haspopup="menu" aria-expanded={open}
          onClick={() => { setOpen(value => !value) }}>
          {t(groupBy === 'flat' ? 'groupBy.flat' : groupBy === 'kind' ? 'groupBy.kind'
            : groupBy === 'workspace-tree' ? 'groupBy.workspaceTree' : 'groupBy.workspace')}
          <IconChevronDownOutlineMedium size={14} />
        </Button>
      )}
    />
  )
}

/** Session filter menu; owns its open state so it resets with the wide chrome. */
function FilterMenu({ value, kinds, onPick, t }: {
  value: SessionFilter
  /** Kinds of work the listed Sessions carry. */
  kinds: readonly WorkKind[]
  onPick: (filter: SessionFilter) => void
  t: WorkspaceBrowserProps['t']
}) {
  const [open, setOpen] = useState(false)
  const label = (id: SessionFilter): string => filterLabel(id, t)
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      items={[
        ...(['all', 'running', 'waiting', 'pinned', 'archived'] as const).map(id => ({ id, label: label(id) })),
        { type: 'separator' as const, id: 'filter-separator' },
        { id: 'with-archived', label: label('with-archived') },
        ...kinds.length < 2 ? [] : [
          { type: 'separator' as const, id: 'kind-separator' },
          ...kinds.map(kind => ({ id: `kind:${kind}`, label: t(`work.${kind}`), icon: <WorkKindIcon kind={kind} /> })),
        ],
      ]}
      selectedId={value}
      onSelect={(id) => {
        onPick(id as SessionFilter)
        setOpen(false)
      }}
      align="end"
      dense
      listClassName={css.filterMenu}
      portal
      anchor={(
        <kit.IconButton icon={IconListFilterOutlineRegular} size="xs" label={t('filterBy.label')} pressed={value !== 'all'}
          aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(current => !current) }} />
      )}
    />
  )
}

/** In-flight root-row drag: source identity plus the current insert marker. */
interface DragState {
  /** Workspace id, or {@link UNGROUPED_KEY} for the browser-local loose-session account. */
  accountKey: string
  sessionId: SessionNode['id']
  /** Source row was pinned at drag start; drop targets share the pinned block. */
  pinned: boolean
  /** Row the marker sits on and which half (insert above/below it). */
  over: { id: SessionNode['id']; half: 'before' | 'after' } | null
}

/** Apply a visible drop to the complete account without removing hidden members. */
function sessionDragOrder(
  order: readonly SessionId[],
  rows: readonly SessionNode[],
  drag: DragState,
  over: NonNullable<DragState['over']>,
): SessionId[] | undefined {
  const source = rows.find(row => row.id === drag.sessionId)
  const target = rows.find(row => row.id === over.id)
  if (source === undefined || target === undefined
    || source.pinned !== drag.pinned || target.pinned !== drag.pinned
    || source.id === target.id || !order.includes(source.id)) return
  const section = rows.filter(row => row.pinned === drag.pinned)
  const sourceIndex = section.findIndex(row => row.id === source.id)
  const withoutSource = section.filter(row => row.id !== source.id)
  const insertAt = withoutSource.findIndex(row => row.id === target.id) + (over.half === 'after' ? 1 : 0)
  if (insertAt === sourceIndex) return
  const next = order.filter(id => id !== source.id)
  const targetIndex = next.indexOf(target.id)
  if (targetIndex === -1) return
  next.splice(targetIndex + (over.half === 'after' ? 1 : 0), 0, source.id)
  return next
}

/** In-flight Workspace-row drag: source identity plus the current marker. */
interface WorkspaceDragState {
  workspaceId: WorkspaceId
  over: { id: WorkspaceId; half: 'before' | 'after' } | null
}

/** Resolve an insertion side across the Workspace header, descendants, and Sessions. */
function workspaceGroupHalf(e: { clientY: number; currentTarget: HTMLElement }): 'before' | 'after' {
  const rect = e.currentTarget.getBoundingClientRect()
  return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

type SessionTreeProps = Pick<
  WorkspaceBrowserProps,
  'useSessionStatus' | 'startSession' | 'open'
  | 'insertWorkspaceBefore' | 't' | 'usePanelInfo'
> & {
  /** The ungrouped header's new-Session action; absent where such a Session would not be listed. */
  startUnfiledSession: (() => void) | undefined
} & PropsRenderSlots<
  | 'sidebar.workspaces.session.menu.item'
  | 'sidebar.workspaces.session.row.action'
  | 'sidebar.session.row.identity'
  | 'sidebar.session.row.badge'
  | 'sidebar.session.row.leading'
  | 'sidebar.session.row.hover'
> & {
  shortcuts: readonly import('@moonweaveai/orsus-client-shortcuts/client').ShortcutCatalogEntry[]
  /** Always-mounted Session list snapshot. */
  list: SessionListState
  /** Host account home for POSIX hover-path abbreviation. */
  home?: string | undefined
  /** Workspaces in Host group order with browser-projected Session order. */
  workspaces: readonly WorkspaceView[]
  /** Browser-projected order for Sessions outside every Workspace. */
  ungroupedSessionIds: readonly SessionId[]
  /** Whether the current Workspace stream has a complete Host baseline. */
  workspaceReady: boolean
  /** Whether the Sessions or Workspaces of this window are still to arrive. */
  listLoading: boolean
  /** Grouping, ordering, and filter changes replace the view without row motion. */
  animationResetKey: string
  /** Nest Workspaces under their nearest registered ancestors. */
  nestWorkspaces: boolean
  /** Temporarily reveal only workspaces containing attention-bearing Sessions. */
  activityOnly: boolean
  /** Explicit persisted group expansion, including descendants in tree mode. */
  groupExpansion: Readonly<Record<string, boolean>>
  /** Persist one Workspace group's expansion. */
  setGroupExpanded: (key: string, expanded: boolean) => void
  /** Save a drag order and select Manual. */
  setSessionOrder: (accountKey: string, order: readonly string[]) => void
  /** Registry-global pin and archive sets plus the archived-visibility choice. */
  rowState: SessionRowState
  /** Switch the archived filter back to the default hide-archived view. */
  onLeaveArchivedOnly: () => void
  /** Open the browser-owned rename dialog for a real Workspace group. */
  onRenameRequest: (workspaceId: WorkspaceId, currentTitle: string) => void
  /** Open the browser-owned delete-confirmation dialog for a real Workspace group. */
  onDeleteRequest: (workspaceId: WorkspaceId, currentTitle: string) => void
  /** Open the rename dialog from a row title double-click. */
  onSessionRenameRequest: (sessionId: SessionNode['id'], currentTitle: string) => void
  /** One Session chosen from search that must be exposed and scrolled into view. */
  revealSessionId?: SessionId | undefined
  /** Acknowledge that the chosen Session row has been revealed. */
  onSessionRevealed: (sessionId: SessionId) => void
}

/** The list-empty sentence; the archived-only and pinned-only views name their filter and offer the way back. */
function EmptySessions({ rowState, loading, onLeaveArchivedOnly, t }: Pick<SessionTreeProps, 'rowState' | 'onLeaveArchivedOnly' | 't'> & {
  readonly loading: boolean
}) {
  // Before the first complete list an empty tree says nothing about the person's sessions.
  if (loading) return <div className={`${css.hierarchyFeedback} ${css.loadingRows}`} data-row-key="empty">
    <SkeletonRows rows={3} label={t('manager.loading')} />
  </div>
  const archivedOnly = rowState.archivedFilter === 'only'
  const pinnedOnly = rowState.archivedFilter === 'pinned'
  return (
    <div className={css.emptyState} data-row-key="empty">
      <div>{t(archivedOnly ? 'empty.noneArchived' : pinnedOnly ? 'empty.nonePinned' : 'empty.none')}</div>
      {(archivedOnly || pinnedOnly) && (
        <Button variant="secondary" size="sm" className={css.emptyAction} onClick={onLeaveArchivedOnly}>
          {t('empty.viewOthers')}
        </Button>
      )}
    </div>
  )
}

/**
 * Unfold the group that lists a Session when it is opened elsewhere; folding it afterwards stays the person's choice.
 * For the Session restored at startup a saved folding wins; a group with none unfolds.
 * @param panelActive - whether a page covers the Conversation.
 * @param current - Session on screen.
 * @param group - key of the group listing it, `null` when no group does, `undefined` while unknown.
 * @param groupExpansion - saved folding.
 * @param setGroupExpanded - folding writer.
 */
function useUnfoldOnOpen(
  panelActive: boolean,
  current: SessionId | undefined,
  group: string | null | undefined,
  groupExpansion: SessionTreeProps['groupExpansion'],
  setGroupExpanded: SessionTreeProps['setGroupExpanded'],
): void {
  // `undefined` until a page or a Session is on screen.
  const unfolded = useRef<{ session: SessionId; group: string | null } | null | undefined>(undefined)
  useEffect(() => {
    if (panelActive) { unfolded.current ??= null; return }
    if (current === undefined || group === undefined) return
    if (unfolded.current?.session === current && unfolded.current.group === group) return
    const restored = unfolded.current === undefined
    unfolded.current = { session: current, group }
    if (group === null || isGroupExpanded(groupExpansion, group)) return
    if (!restored || groupExpansion[group] === undefined) setGroupExpanded(group, true)
  }, [panelActive, current, group, setGroupExpanded, groupExpansion])
}

/** The scrolling session tree; unmounting drops the sessions subscription and the session watermarks. */
function SessionTree({
  list, useSessionStatus, startSession, startUnfiledSession, open, workspaces, ungroupedSessionIds,
  rowState, onLeaveArchivedOnly,
  workspaceReady, listLoading, animationResetKey, usePanelInfo,
  onRenameRequest, onDeleteRequest, onSessionRenameRequest,
  renderSlot,
  insertWorkspaceBefore,
  nestWorkspaces, activityOnly, groupExpansion, setGroupExpanded,
  setSessionOrder, home, t,
  revealSessionId, onSessionRevealed, shortcuts,
}: SessionTreeProps) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const current = panelActive
    ? undefined
    : Object.values(list.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
  const revealGroup = revealSessionId === undefined || !workspaceReady
    ? undefined
    : listedGroupKey(list, workspaces, revealSessionId)
  // Per-group raised watermarks; an absent key means the base watermark.
  const [storedWatermarks, setStoredWatermarks] = useState<Readonly<Record<string, number>>>({})
  // Advances on user-driven watermark changes so AnimatedRows settles them; automatic raises animate.
  const [watermarkMotionKey, setWatermarkMotionKey] = useState(0)
  // Transient drag marker state; the selected mode owns the resulting order.
  const [drag, setDrag] = useState<DragState | null>(null)
  const sessionDropCommitted = useRef(false)
  const [workspaceDrag, setWorkspaceDrag] = useState<WorkspaceDragState | null>(null)
  const workspaceDropCommitted = useRef(false)
  const nativeDragActive = drag !== null || workspaceDrag !== null
  useNativeDragAcceptance(nativeDragActive)
  const currentGroup = current === undefined || !workspaceReady
    ? undefined
    : listedGroupKey(list, workspaces, current)
  useUnfoldOnOpen(panelActive, current, currentGroup, groupExpansion, setGroupExpanded)
  const parents = useMemo(() => {
    if (!nestWorkspaces) return new Map<string, WorkspaceId | undefined>()
    const keysByPath = new Map(workspaces.map(workspace => [workspace.path, workspace.workspaceId]))
    const paths = [...keysByPath.keys()]
    return new Map<string, WorkspaceId | undefined>(workspaces.map((workspace) => {
      const path = owningParentFolder(workspace.path, paths)
      return [workspace.workspaceId, path === undefined ? undefined : keysByPath.get(path)]
    }))
  }, [nestWorkspaces, workspaces])
  // A Session without its first message has no row, so its own group carries the mark along with the ancestors.
  const currentUnlisted = current !== undefined && list.byId[current]?.blank === true
  const currentMarks = useMemo(() => {
    const keys = new Set<string>()
    const nearest = currentGroup === undefined || currentUnlisted ? currentGroup : parents.get(currentGroup)
    for (let key = nearest; key !== undefined; key = parents.get(key)) {
      keys.add(key)
    }
    return keys
  }, [currentGroup, currentUnlisted, parents])
  const expandedGroups = useMemo(
    () => [...workspaces.map(workspace => workspace.workspaceId), UNGROUPED_KEY, COMPUTER_GROUP_KEY]
      .filter(key => activityOnly || isGroupExpanded(groupExpansion, key)),
    [activityOnly, groupExpansion, workspaces],
  )
  const groups = useMemo(
    () => deriveGroups(list, workspaces, rowState, statuses, {
      expandedGroups,
      ungroupedOrder: ungroupedSessionIds,
    }).filter(group => !activityOnly || group.sessionCount > 0),
    [list, workspaces, rowState, statuses, expandedGroups, ungroupedSessionIds, activityOnly],
  )
  useEffect(() => {
    for (let key = revealGroup; key !== undefined; key = parents.get(key)) {
      if (!isGroupExpanded(groupExpansion, key)) {
        setGroupExpanded(key, true)
      }
    }
  }, [groupExpansion, parents, revealGroup, setGroupExpanded])
  const baselines = new Map(groups.map(group => [group.key, Math.max(SESSION_WATERMARK_BASE, requiredWatermark(
    group.sessions,
    current,
    group.key === revealGroup ? revealSessionId : undefined,
  ))]))
  const foldedKeys = new Set(groups.filter(group => !group.expanded).map(group => group.key))
  const underFoldedAncestor = (key: string): boolean => {
    for (let owner = parents.get(key); owner !== undefined; owner = parents.get(owner)) {
      if (foldedKeys.has(owner)) return true
    }
    return false
  }
  // A group hidden by a folded ancestor keeps its own expansion and rows but must not raise its watermark.
  const requiredWatermarks = new Map([...baselines].filter(([key]) => !underFoldedAncestor(key)))
  const sessionWatermarks = raiseWatermarks(storedWatermarks, requiredWatermarks)
  // Raising during render keeps the watermark monotonic without committing a lower frame first.
  if (sessionWatermarks !== storedWatermarks) setStoredWatermarks(marks => raiseWatermarks(marks, requiredWatermarks))
  const dropWatermarks = (drop: (key: string) => boolean): void => {
    if (!Object.keys(storedWatermarks).some(drop)) return
    setStoredWatermarks(marks => Object.fromEntries(Object.entries(marks).filter(([key]) => !drop(key))))
    setWatermarkMotionKey(key => key + 1)
  }
  const withinGroup = (key: string, root: string): boolean => {
    for (let owner: string | undefined = key; owner !== undefined; owner = parents.get(owner)) {
      if (owner === root) return true
    }
    return false
  }
  const now = Date.now()
  const commitSessionDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (sessionDropCommitted.current) return
    sessionDropCommitted.current = true
    setDrag(null)
    const group = groups.find(candidate => candidate.key === activeDrag.accountKey)
    if (group === undefined) return
    if (over.id === activeDrag.sessionId) return
    const accountSessionIds = activeDrag.accountKey === UNGROUPED_KEY
      ? ungroupedSessionIds
      : workspaces.find(workspace => workspace.workspaceId === activeDrag.accountKey)?.sessionIds
    if (accountSessionIds === undefined) return
    const renderedSessions = watermarkRows(group.sessions, sessionWatermarks[group.key] ?? SESSION_WATERMARK_BASE).rows
    const nextOrder = sessionDragOrder(accountSessionIds, renderedSessions, activeDrag, over)
    if (nextOrder !== undefined) setSessionOrder(activeDrag.accountKey, nextOrder)
  }
  const commitWorkspaceDrag = (
    activeDrag: WorkspaceDragState,
    over: NonNullable<WorkspaceDragState['over']>,
  ): void => {
    if (workspaceDropCommitted.current) return
    workspaceDropCommitted.current = true
    setWorkspaceDrag(null)
    const owner = parents.get(activeDrag.workspaceId)
    const siblings = workspaces.filter(workspace => parents.get(workspace.workspaceId) === owner)
    const rowIndex = siblings.findIndex(workspace => workspace.workspaceId === over.id)
    if (rowIndex === -1) return
    const anchor = over.half === 'before' ? over.id : siblings[rowIndex + 1]?.workspaceId
    if (anchor === activeDrag.workspaceId) return
    const sourceIndex = siblings.findIndex(workspace => workspace.workspaceId === activeDrag.workspaceId)
    const anchorIndex = anchor === undefined
      ? siblings.length
      : siblings.findIndex(workspace => workspace.workspaceId === anchor)
    if (sourceIndex !== -1 && (anchorIndex === sourceIndex || anchorIndex === sourceIndex + 1)) return
    insertWorkspaceBefore(activeDrag.workspaceId, anchor).catch((reason: unknown) => {
      console.warn('workspace reorder rejected:', reason)
    })
  }
  const childrenByParent = useMemo(() => {
    const rendered = new Set(groups.map(group => group.key))
    const children = new Map<string | undefined, GroupNode[]>()
    for (const group of groups) {
      // The archived-only view drops empty groups, so an ancestor may be
      // absent; nest under the nearest rendered one.
      let parent = parents.get(group.key)
      while (parent !== undefined && !rendered.has(parent)) parent = parents.get(parent)
      const siblings = children.get(parent)
      if (siblings === undefined) children.set(parent, [group])
      else siblings.push(group)
    }
    return children
  }, [groups, parents])
  const rootGroups = childrenByParent.get(undefined) ?? []
  const workspaceDropAtListStart = rootGroups[0]?.workspaceId !== undefined
    && workspaceDrag?.over?.id === rootGroups[0].workspaceId
    && workspaceDrag.over.half === 'before'

  const rowKeys: string[] = groups.length === 0 ? ['empty'] : []
  const renderGroup = (group: GroupNode): ReactNode => {
    const workspaceId = group.workspaceId
    const children = childrenByParent.get(group.key) ?? []
    const compatibleDrag = workspaceDrag !== null && parents.get(workspaceDrag.workspaceId) === parents.get(group.key)
    const watermark = sessionWatermarks[group.key] ?? SESSION_WATERMARK_BASE
    const collapsed = watermarkRows(group.sessions, baselines.get(group.key) ?? SESSION_WATERMARK_BASE)
    const visible = watermarkRows(group.sessions, watermark)
    const sessionsExpanded = visible.hiddenCount === 0
    rowKeys.push(`workspace:${group.key}`)
    const childRows = group.expanded ? children.map(renderGroup) : []
    const sessions = visible.rows
    if (group.expanded && sessions.length === 0 && childRows.length === 0 && workspaceId !== undefined && !activityOnly
      && rowState.archivedFilter === 'default') rowKeys.push(`create:${group.key}`)
    for (const node of sessions) rowKeys.push(`session:${node.id}`)
    if (collapsed.hiddenCount > 0) rowKeys.push(`overflow:${group.key}`)
    const workspaceMarker = workspaceId !== undefined && workspaceDrag?.over?.id === workspaceId
      ? workspaceDrag.over.half
      : null
    const workspaceDragProps = workspaceId === undefined || activityOnly ? undefined : {
      start: () => {
        workspaceDropCommitted.current = false
        setWorkspaceDrag({ workspaceId, over: null })
      },
      end: () => {
        if (workspaceDrag?.over !== null && workspaceDrag?.over !== undefined) {
          commitWorkspaceDrag(workspaceDrag, workspaceDrag.over)
        } else {
          setWorkspaceDrag(null)
        }
        workspaceDropCommitted.current = false
      },
    }
    const hoverWorkspace = workspaceId === undefined || !compatibleDrag
      ? undefined
      : (half: 'before' | 'after') => {
        setWorkspaceDrag(active => active === null
          ? active
          : { ...active, over: { id: workspaceId, half } })
      }
    const dropWorkspace = workspaceId === undefined || !compatibleDrag
      ? undefined
      : (half: 'before' | 'after') => {
        commitWorkspaceDrag(workspaceDrag, { id: workspaceId, half })
      }
    return (
    // Group section: header, descendant Workspaces, and own Session rows. The
    // inter-group breathing room is the section's own margin
    // (WorkspaceBrowser.module.css).
      <div
        key={group.key}
        className={clsx(
          css.groupSection,
          workspaceMarker === 'before' && css.workspaceDropBefore,
          workspaceMarker === 'after' && css.workspaceDropAfter,
        )}
        onDragOver={workspaceDrag === null
          ? undefined
          : (e) => {
            e.preventDefault()
            if (hoverWorkspace === undefined && parents.get(group.key) !== undefined) return
            e.stopPropagation()
            if (hoverWorkspace === undefined) {
              e.dataTransfer.dropEffect = 'none'
              if (workspaceDrag.over !== null) setWorkspaceDrag({ ...workspaceDrag, over: null })
            } else {
              e.dataTransfer.dropEffect = 'move'
              hoverWorkspace(workspaceGroupHalf(e))
            }
          }}
        onDrop={workspaceDrag === null
          ? undefined
          : (e) => {
            e.preventDefault()
            if (dropWorkspace === undefined && parents.get(group.key) !== undefined) return
            e.stopPropagation()
            if (dropWorkspace === undefined) {
              workspaceDropCommitted.current = true
              setWorkspaceDrag(null)
            } else {
              dropWorkspace(workspaceGroupHalf(e))
            }
          }}
      >
        <ProjectRowItem
          newShortcut={shortcuts.find(row => row.id === 'session.new')}
          group={group}
          marksCurrent={!panelActive && currentMarks.has(group.key)}
          home={home}
          t={t}
          onToggle={() => {
            if (group.expanded) dropWatermarks(key => withinGroup(key, group.key))
            setGroupExpanded(group.key, !group.expanded)
          }}
          onCreate={group.key === COMPUTER_GROUP_KEY ? undefined
            : group.workspaceId === undefined ? startUnfiledSession : () => {
              setGroupExpanded(group.key, true)
              startSession(group.workspaceId)
            }}
          drag={workspaceDragProps}
          actions={group.workspaceId === undefined
            ? undefined
            : {
              rename: () => {
              /* v8 ignore next -- narrowing guard: the actions object exists only for real-workspace groups. */
                if (group.workspaceId !== undefined) onRenameRequest(group.workspaceId, group.label)
              },
              delete: () => {
              /* v8 ignore next -- narrowing guard: the actions object exists only for real-workspace groups. */
                if (group.workspaceId !== undefined) onDeleteRequest(group.workspaceId, group.label)
              },
            }}
        />
        {group.expanded && <div className={css.branch} role="group">
          {childRows}
          {sessions.length === 0 && childRows.length === 0 && group.workspaceId !== undefined && !activityOnly
          && rowState.archivedFilter === 'default' && (
            <button type="button" className={css.branchAction} data-row-key={`create:${group.key}`} onClick={() => { startSession(group.workspaceId) }}>
              <IconPlusOutlineRegular size={14} />
              {t('actions.newSession')}
            </button>
          )}
          {sessions.map((node) => {
            // Session drag never leaves its browser-local account, and pinned
            // rows reorder only within their leading pinned block.
            const sameGroupDrag = drag !== null && drag.accountKey === group.key
            const compatibleTarget = sameGroupDrag && drag.pinned === node.pinned
            const dragProps = {
              start: () => {
                sessionDropCommitted.current = false
                setDrag({ accountKey: group.key, sessionId: node.id, pinned: node.pinned, over: null })
              },
              active: compatibleTarget,
              marker: sameGroupDrag && drag.over?.id === node.id ? drag.over.half : null,
              hover: (half: 'before' | 'after') => {
                setDrag(current => current && { ...current, over: { id: node.id, half } })
              },
              drop: (half: 'before' | 'after') => {
                if (drag !== null) commitSessionDrag(drag, { id: node.id, half })
              },
              end: () => {
                if (drag?.over !== null && drag?.over !== undefined) commitSessionDrag(drag, drag.over)
                else setDrag(null)
                sessionDropCommitted.current = false
              },
            }
            return (
              <SessionNodeItem
                key={node.id}
                node={node}
                currentId={current}
                now={now}
                onOpen={open}
                onRenameRequest={onSessionRenameRequest}
                renderSlot={renderSlot}
                onReveal={node.id === revealSessionId && group.key === revealGroup
                  ? () => { onSessionRevealed(node.id) }
                  : undefined}
                drag={activityOnly || group.key === COMPUTER_GROUP_KEY ? undefined : dragProps}
                t={t}
              />
            )
          })}
          {collapsed.hiddenCount > 0 && (
            <button
              type="button"
              className={css.sessionOverflowButton}
              data-row-key={`overflow:${group.key}`}
              aria-expanded={sessionsExpanded}
              onClick={() => {
                if (sessionsExpanded) {
                  dropWatermarks(key => key === group.key)
                  return
                }
                setStoredWatermarks(marks => ({
                  ...marks,
                  [group.key]: visible.hiddenCount <= SESSION_WATERMARK_BASE ? Infinity : watermark + SESSION_WATERMARK_BASE,
                }))
                setWatermarkMotionKey(key => key + 1)
              }}
            >
              {sessionsExpanded
                ? t('sessions.collapse')
                : t('sessions.expand', { n: visible.hiddenCount })}
            </button>
          )}
        </div>}
      </div>
    )
  }

  const groupRows = rootGroups.map(renderGroup)
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      {workspaceDropAtListStart && <span className={css.listTopDropIndicator} aria-hidden="true" />}
      <AnimatedRows
        className={clsx(css.list, workspaceDropAtListStart && css.listTopDropActive)}
        label={t('section.sessions')}
        rowKeys={rowKeys}
        ready={list.phase === 'ready' && workspaceReady && !nativeDragActive}
        resetKey={JSON.stringify([animationResetKey, watermarkMotionKey])}
      >
        {groups.length === 0 && (
          <EmptySessions
            rowState={rowState} loading={listLoading} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t}
          />
        )}
        {groupRows}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

/** The flat "In one list" body: every session is one draggable top-level row. */
function FlatList({
  list, sessionIds, rowState, onLeaveArchivedOnly, useSessionStatus, open, onSessionRenameRequest,
  usePanelInfo, setSessionOrder, workspaceReady, listLoading, animationResetKey, activityOnly,
  revealSessionId, onSessionRevealed, renderSlot, t, groupExpansion, setGroupExpanded, byKind,
}: Pick<
  SessionTreeProps,
  | 'useSessionStatus'
  | 'open'
  | 'onSessionRenameRequest'
  | 'renderSlot'
  | 'usePanelInfo'
  | 'setSessionOrder'
  | 'workspaceReady'
  | 'listLoading'
  | 'activityOnly'
  | 'animationResetKey'
  | 'revealSessionId'
  | 'onSessionRevealed'
  | 'rowState'
  | 'onLeaveArchivedOnly'
  | 't'
  | 'groupExpansion'
  | 'setGroupExpanded'
> & {
  list: SessionListState
  sessionIds: readonly SessionId[]
  /** Split the list into one section for each kind of work. */
  byKind: boolean
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const rows = useMemo(
    () => deriveFlat(list, sessionIds, rowState, statuses),
    [list, sessionIds, rowState, statuses],
  )
  const [drag, setDrag] = useState<DragState | null>(null)
  const dropCommitted = useRef(false)
  useNativeDragAcceptance(drag !== null)
  const currentId = panelActive
    ? undefined
    : Object.values(list.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
  useUnfoldOnOpen(
    panelActive, currentId,
    currentId === undefined ? undefined : computerPlaceOf(list, currentId) === undefined ? null : COMPUTER_GROUP_KEY,
    groupExpansion, setGroupExpanded,
  )
  const computer = deriveComputerGroup(
    list, rowState, statuses, activityOnly || isGroupExpanded(groupExpansion, COMPUTER_GROUP_KEY),
  )
  const kindGroups = byKind
    ? groupByKind(rows, currentId, key => activityOnly || isGroupExpanded(groupExpansion, key))
    : []
  const computerRevealed = revealSessionId !== undefined && computerPlaceOf(list, revealSessionId) !== undefined
  useEffect(() => {
    if (computerRevealed) setGroupExpanded(COMPUTER_GROUP_KEY, true)
  }, [computerRevealed, setGroupExpanded])
  const commitDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (dropCommitted.current) return
    dropCommitted.current = true
    setDrag(null)
    const nextOrder = sessionDragOrder(sessionIds, rows, activeDrag, over)
    if (nextOrder !== undefined) setSessionOrder(FLAT_SESSION_ORDER_KEY, nextOrder)
  }
  const now = Date.now()
  // Props every Session row of this list takes, whether or not it can be dragged.
  const sessionRowProps = (node: (typeof rows)[number]) => ({
    node,
    currentId,
    now,
    onOpen: open,
    onRenameRequest: onSessionRenameRequest,
    renderSlot,
    onReveal: node.id === revealSessionId ? () => { onSessionRevealed(node.id) } : undefined,
    t,
  })

  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      <AnimatedRows
        className={clsx(css.list, css.flatList)}
        label={t('section.sessions')}
        rowKeys={[
          ...rows.length === 0 && computer === undefined ? ['empty']
            : byKind ? kindGroups.flatMap(group => [`workspace:${group.key}`, ...group.sessions.map(row => `session:${row.id}`)])
              : rows.map(row => `session:${row.id}`),
          ...computer === undefined ? [] : [`workspace:${computer.key}`, ...computer.sessions.map(row => `session:${row.id}`)],
        ]}
        ready={list.phase === 'ready' && workspaceReady && drag === null}
        resetKey={animationResetKey}
      >
        {rows.length === 0 && computer === undefined && (
          <EmptySessions
            rowState={rowState} loading={listLoading} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t}
          />
        )}
        {kindGroups.map(group => (
          <div key={group.key} className={css.groupSection}>
            <ProjectRowItem group={group} t={t} onToggle={() => { setGroupExpanded(group.key, !group.expanded) }} />
            {group.expanded && (
              <div className={css.branch} role="group">
                {group.sessions.map(node => <SessionNodeItem key={node.id} {...sessionRowProps(node)} />)}
              </div>
            )}
          </div>
        ))}
        {!byKind && rows.map((node) => {
          const active = drag !== null && drag.pinned === node.pinned
          return (
            <SessionNodeItem
              key={node.id}
              {...sessionRowProps(node)}
              drag={activityOnly ? undefined : {
                start: () => {
                  dropCommitted.current = false
                  setDrag({ accountKey: FLAT_SESSION_ORDER_KEY, sessionId: node.id, pinned: node.pinned, over: null })
                },
                active,
                marker: active && drag.over?.id === node.id ? drag.over.half : null,
                hover: (half) => {
                  setDrag(current => current && { ...current, over: { id: node.id, half } })
                },
                drop: (half) => {
                  if (drag !== null) commitDrag(drag, { id: node.id, half })
                },
                end: () => {
                  if (drag?.over !== null && drag?.over !== undefined) commitDrag(drag, drag.over)
                  else setDrag(null)
                  dropCommitted.current = false
                },
              }}
            />
          )
        })}
        {computer !== undefined && (
          <div key={computer.key} className={css.groupSection}>
            <ProjectRowItem
              group={computer}
              t={t}
              onToggle={() => { setGroupExpanded(COMPUTER_GROUP_KEY, !computer.expanded) }}
            />
            {computer.expanded && (
              <div className={css.branch} role="group">
                {computer.sessions.map(node => (
                  <SessionNodeItem
                    key={node.id}
                    {...sessionRowProps(node)}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

interface RemoteSearchState {
  query: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  items: readonly SessionSearchResultItem[]
  hasMore: boolean
  incomplete?: true
}

/** Flat search body: local metadata matches plus the current Host result page. */
function SearchResults({
  useSessions,
  useSessionStatus,
  open,
  onUnarchive,
  workspaces,
  archivedSessionIds,
  archivedFilter,
  pinnedSessionIds,
  retrySearch,
  query,
  remote,
  resultLimit,
  usePanelInfo,
  t,
  renderSlot,
}: Pick<WorkspaceBrowserProps, 'useSessions' | 'useSessionStatus' | 'open' | 't' | 'usePanelInfo' | 'renderSlot'> & {
  workspaces: readonly WorkspaceView[]
  archivedSessionIds: readonly SessionNode['id'][]
  /** Search matches follow the archived filter selected for the list. */
  archivedFilter: ArchivedFilter
  pinnedSessionIds: readonly SessionId[]
  retrySearch: () => void
  /** Unarchive an archived result row in place. */
  onUnarchive: (id: SessionNode['id']) => void
  query: string
  remote: RemoteSearchState
  resultLimit: number
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const list = useSessions(s => s)
  const statuses = useSessionStatus(s => s)
  const currentRemote = remote.query === query
    ? remote
    : { query, status: 'loading' as const, items: [], hasMore: false }
  const results = useMemo(
    () => deriveSearchResults(
      list,
      workspaces,
      query,
      archivedSessionIds,
      archivedFilter,
      statuses,
      currentRemote,
      resultLimit,
      pinnedSessionIds,
    ),
    [list, workspaces, query, archivedSessionIds, archivedFilter, statuses, currentRemote, resultLimit, pinnedSessionIds],
  )
  const pending = currentRemote.status === 'loading'
  const currentId = panelActive
    ? undefined
    : Object.values(list.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id

  return (
    <div className={clsx(css.treeBody, css.wide)}>
      <div className={css.list}>
        <div className={css.searchTree} role="group" aria-label={t('search.results.aria')}>
          {results.items.map(result => (
            <SearchResultItem
              key={result.id}
              result={result}
              renderSlot={renderSlot}
              currentId={currentId}
              onOpen={open}
              onUnarchive={onUnarchive}
              t={t}
            />
          ))}
        </div>
        {pending && (
          /* Two skeleton rows on an empty list, one when local matches already
             show and only the content hits are outstanding. */
          <div role="status" aria-label={t('search.pending')}>
            {(results.items.length === 0 ? [0, 1] : [0]).map(i => (
              <div key={i} className={css.skeletonRow} aria-hidden="true">
                <span className={css.skeletonDot} />
                <span className={css.skeletonBars}>
                  <span className={css.skeletonBar} />
                  <span className={clsx(css.skeletonBar, css.skeletonBarWide)} />
                </span>
              </div>
            ))}
          </div>
        )}
        {currentRemote.status === 'error' && (
          <div className={css.searchStatus} role="alert">
            {t('search.failed')}{' '}
            <Button variant="secondary" size="sm" className={css.emptyAction} onClick={retrySearch}>{t('hierarchy.retry')}</Button>
          </div>
        )}
        {currentRemote.status === 'ready' && results.items.length === 0 && (
          <div className={css.empty}>{t('search.noMatches')}</div>
        )}
        {currentRemote.incomplete && (
          <div className={css.searchStatus} role="status">{t('search.incomplete')}</div>
        )}
        {results.hasMore && (
          <div className={css.searchStatus}>
            {t('search.hasMore', { n: resultLimit })}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Render the browsing region.
 * @param props - composed slot props (shell owner share + store + injected actions).
 * @returns the region element tree.
 */
export function WorkspaceBrowser({
  wide,
  usePanelInfo,
  expandSidebar,
  dismissDrawer,
  useSessions,
  useSessionStatus,
  useWorkspaces,
  useStore,
  actions,
  startSession: startSessionIn,
  startUnfiledSession: startUnfiledSessionIn,
  open: openSession,
  openSessionManager,
  requestSessionRename,
  renameWorkspace,
  deleteWorkspace,
  insertWorkspaceBefore,
  unarchiveSession,
  createWorkspace,
  searchSessions,
  searchResultLimit,
  useDirectoryFlow,
  useHostInfo,
  useSessionHierarchy,
  useSpaceScope,
  useUnbound,
  retrySessionHierarchy,
  sessionProblems,
  useShortcuts,
  useWorkspaceShortcuts,
  requestSearch,
  searchOpened,
  requestAddWorkspace,
  closeAddWorkspace,
  setDirectoryBusy,
  renderSlot,
  t,
}: WorkspaceBrowserProps) {
  // Opening the destination already on screen changes nothing the shell could react to.
  const open = useCallback<typeof openSession>((...args) => {
    openSession(...args)
    dismissDrawer?.()
  }, [dismissDrawer, openSession])
  const startSession = useCallback<typeof startSessionIn>((...args) => {
    startSessionIn(...args)
    dismissDrawer?.()
  }, [dismissDrawer, startSessionIn])
  const startUnfiledSession = useCallback(() => {
    startUnfiledSessionIn()
    dismissDrawer?.()
  }, [dismissDrawer, startUnfiledSessionIn])
  const [activity, setActivity] = useState<ActivityFilter>('all')
  const [kindFilter, setKindFilter] = useState<WorkKind | undefined>(undefined)
  const activityOnly = activity !== 'all' || kindFilter !== undefined
  const statuses = useSessionStatus(state => state)
  const home = useHostInfo(info => info.home)
  const shortcuts = useShortcuts(rows => rows)
  const addShortcut = shortcuts.find(row => row.id === 'workspace.add')
  const shortcutState = useWorkspaceShortcuts(state => state)
  const searchShortcut = shortcutState.delegatedSearch ? undefined : shortcuts.find(row => row.id === 'session.search')
  // Ordering remains live while the rail or search replaces the list body.
  const rawList = useSessions(state => state, sameBrowserList)
  const hierarchy = useSessionHierarchy(state => state)
  const spaceScope = useSpaceScope(state => state)
  const storedWorkspaces = useWorkspaces(state => state.items)
  const hierarchyAccessibleList = useMemo(() => withoutSessions(rawList, hierarchy.hidden), [rawList, hierarchy.hidden])
  const list = useMemo(
    () => ({ ...filterSessionsForSpace(hierarchyAccessibleList, storedWorkspaces, spaceScope), hierarchy }),
    [hierarchyAccessibleList, storedWorkspaces, spaceScope, hierarchy],
  )
  const scopedStoredWorkspaces = useMemo(
    () => filterWorkspacesForSpace(storedWorkspaces, spaceScope),
    [storedWorkspaces, spaceScope],
  )
  // The resolved name, not `t`, is the memo dependency: the bound seat keeps
  // its identity across a language switch.
  const defaultWorkspaceName = t('workspace.defaultName')
  const workspaces = useMemo(
    () => scopedStoredWorkspaces.map(workspace => ({
      ...workspace,
      title: formatWorkspaceDisplayLabel(workspace.title, defaultWorkspaceName, spaceScope.activeSpaceTitle),
      sessionIds: spaceScope.activeSpaceId === null
        ? workspace.sessionIds
        : workspace.sessionIds.filter(id => isSessionAdmittedInSpace(id, rawList, storedWorkspaces, spaceScope)),
    })),
    [scopedStoredWorkspaces, defaultWorkspaceName, spaceScope, rawList, storedWorkspaces],
  )
  const workspacePhase = useWorkspaces(state => state.phase)
  const workspaceStreamState = useWorkspaces(state => state.state)
  const archivedSessionIds = useWorkspaces(state => state.archivedSessionIds)
  const pinnedSessionIds = useWorkspaces(state => state.pinnedSessionIds)
  // Live occupancy of this surface's directory-flow hole (the same source the
  // flow reads): a composition without a picking affordance can add nothing.
  const directoryFlowAvailable = useDirectoryFlow(occupied => occupied)
  const groupBy = useStore(s => s.groupBy)
  const orderBy = useStore(s => s.orderBy)
  // Persisted view blobs written before the archived filter existed rehydrate
  // without the field; they read as the default hide-archived view.
  const archivedFilter = useStore(s => s.archivedFilter ?? 'default')
  const groupExpansion = useStore(s => s.groupExpansion)
  const sessionOrderByAccount = useStore(s => s.sessionOrderByAccount)
  const leaveArchivedOnly = (): void => { actions.setArchivedFilter('default') }
  const unbound = useUnbound(value => value)
  const workspaceReady = workspacePhase === 'ready' && workspaceStreamState !== 'loading'
  // The Host sends no Sessions to a window without an open Space, so its list is empty instead of loading.
  const listLoading = !unbound && (rawList.phase === 'pending' || !workspaceReady)
  const ungroupedMemberIds = useMemo(() => {
    const accounted = new Set(workspaces.flatMap(workspace => workspace.sessionIds))
    return list.ids.filter(id => list.byId[id] !== undefined && !accounted.has(id))
  }, [list, workspaces])
  const orderState = useMemo(
    () => ({ pinnedSessionIds, archivedSessionIds }),
    [archivedSessionIds, pinnedSessionIds],
  )
  const rowState = useMemo<SessionRowState>(
    () => ({ ...orderState, archivedFilter }),
    [orderState, archivedFilter],
  )
  const flatMemberIds = useMemo(() => sessionMemberIds(list), [list])
  const orderedWorkspaces = useMemo(() => workspaces.map((workspace) => {
    const memberIds = workspace.sessionIds
    return {
      ...workspace,
      sessionIds: orderBy === 'updated'
        ? orderByRecency(memberIds, list.byId)
        : reconcileManualOrder(memberIds, sessionOrderByAccount[workspace.workspaceId], list.byId, orderState),
    }
  }), [list.byId, orderBy, orderState, sessionOrderByAccount, workspaces])
  const orderedUngroupedSessionIds = useMemo(() => orderBy === 'updated'
    ? orderByRecency(ungroupedMemberIds, list.byId)
    : reconcileManualOrder(ungroupedMemberIds, sessionOrderByAccount[UNGROUPED_KEY], list.byId, orderState),
  [ungroupedMemberIds, list.byId, orderBy, orderState, sessionOrderByAccount])
  const orderedFlatSessionIds = useMemo(() => orderBy === 'updated' || sessionOrderByAccount[FLAT_SESSION_ORDER_KEY] === undefined
    ? orderByRecency(flatMemberIds, list.byId)
    : reconcileManualOrder(flatMemberIds, sessionOrderByAccount[FLAT_SESSION_ORDER_KEY], list.byId, orderState),
  [flatMemberIds, list.byId, orderBy, orderState, sessionOrderByAccount])
  const activeSessionOrders = useMemo<Readonly<Record<string, readonly SessionId[]>>>(() => Object.fromEntries([
    ...orderedWorkspaces.map(workspace => [workspace.workspaceId, workspace.sessionIds] as const),
    [UNGROUPED_KEY, orderedUngroupedSessionIds] as const,
    [FLAT_SESSION_ORDER_KEY, orderedFlatSessionIds] as const,
  ]), [orderedFlatSessionIds, orderedUngroupedSessionIds, orderedWorkspaces])
  useEffect(() => {
    if (workspacePhase !== 'ready') return
    actions.retainAccountKeys([
      UNGROUPED_KEY,
      COMPUTER_GROUP_KEY,
      FLAT_SESSION_ORDER_KEY,
      ...WORK_KINDS.map(kind => `${KIND_GROUP_PREFIX}${kind}`),
      ...storedWorkspaces.map(workspace => workspace.workspaceId),
    ])
  }, [actions.retainAccountKeys, workspacePhase, storedWorkspaces])
  const inactiveIds = useMemo(() => {
    const inactive = new Set<SessionId>()
    if (activity === 'all' && kindFilter === undefined) return inactive
    for (const id of list.ids) {
      if (kindFilter !== undefined) {
        if ((workKind(list, id) ?? 'conversation') !== kindFilter) inactive.add(id)
        continue
      }
      const status = statuses.get(id)
      const waiting = status?.pendingInteraction !== undefined
      const running = !waiting && (status?.running ?? (list.byId[id]?.running === true))
      if (!(activity === 'waiting' ? waiting : running)) inactive.add(id)
    }
    return inactive
  }, [activity, kindFilter, list, statuses])
  const kinds = useMemo(() => {
    const present = new Set(sessionMemberIds(list)
      .filter(id => list.byId[id]?.blank !== true).map(id => workKind(list, id) ?? 'conversation'))
    return WORK_KINDS.filter(kind => present.has(kind))
  }, [list])
  const filter = currentFilter(activity, archivedFilter, kindFilter)
  const pickFilter = (next: SessionFilter): void => {
    setActivity(next === 'running' || next === 'waiting' ? next : 'all')
    const kind = WORK_KINDS.find(value => `kind:${value}` === next)
    setKindFilter(kind)
    if (kind !== undefined) {
      actions.setArchivedFilter('default')
      return
    }
    actions.setArchivedFilter(({
      'all': 'default', 'running': 'default', 'waiting': 'default', 'pinned': 'pinned', 'archived': 'only', 'with-archived': 'show',
    } as const)[next as Exclude<SessionFilter, `kind:${WorkKind}`>])
  }
  const shownList = useMemo(() => withoutSessions(list, inactiveIds), [list, inactiveIds])
  const saveSessionOrder = (accountKey: string, order: readonly string[]): void => {
    if (!activityOnly) actions.setSessionOrder(accountKey, order, activeSessionOrders)
  }
  // The query outlives the tree and the input (both wide-only) so collapsing
  // does not silently drop an in-progress filter.
  const [query, setQuery] = useState('')
  const [searchExpanded, setSearchExpanded] = useState(false)
  const [revealSessionId, setRevealSessionId] = useState<SessionId | undefined>(undefined)
  const normalizedQuery = sanitizeSearchQuery(query).trim()
  const [remoteSearch, setRemoteSearch] = useState<RemoteSearchState>({
    query: '',
    status: 'idle',
    items: [],
    hasMore: false,
  })
  const searchRoot = useRef<HTMLDivElement | null>(null)
  const searchInput = useRef<HTMLInputElement | null>(null)
  const searchButton = useRef<HTMLButtonElement | null>(null)
  // Section-header ＋ opens the picker menu (same popover in wide and rail
  // states; the menu anchors on this button).
  const wsPickerOpen = shortcutState.addRequested
  const wsPlusRef = useRef<HTMLButtonElement>(null)

  const openSearchResult = (sessionId: SessionId): void => {
    setRevealSessionId(sessionId)
    setQuery('')
    setSearchExpanded(false)
    open(sessionId)
  }
  const acknowledgeSessionReveal = (sessionId: SessionId): void => {
    setRevealSessionId(current => current === sessionId ? undefined : current)
  }
  useEffect(() => {
    if (normalizedQuery !== '') setRevealSessionId(undefined)
  }, [normalizedQuery])

  // Rail search = expand + land in the search box: the flag arms before the
  // expand request; once the shell flips wide the input mounts and takes focus.
  const [searchOnExpand, setSearchOnExpand] = useState(false)
  useEffect(() => {
    if (wide && searchOnExpand) {
      const timer = window.setTimeout(() => {
        searchInput.current?.focus({ preventScroll: true })
        setSearchOnExpand(false)
      }, EXPAND_SLIDE_MS)
      return () => { window.clearTimeout(timer) }
    }
  }, [wide, searchOnExpand])
  useEffect(() => {
    if (!shortcutState.searchRequested) return
    searchOpened()
    closeAddWorkspace()
    setSearchExpanded(true)
    if (wide) searchInput.current?.focus({ preventScroll: true })
    else setSearchOnExpand(true)
    // A sidebar that is still fading out after a collapse is `wide` too, so this asks in both cases.
    expandSidebar()
  }, [shortcutState.searchRequested])

  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    searchInput.current?.focus({ preventScroll: true })
  }, [wide, searchExpanded, searchOnExpand])

  // Outside-click dismissal stays off while the rail gesture is in flight
  // (searchOnExpand): the rail click flips the shell wide and mounts this
  // listener during its own dispatch, then keeps bubbling to document with
  // the now-unmounted rail button as its target — outside searchRoot, so the
  // listener would dismiss the search that click just opened.
  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    const onClick = (event: MouseEvent): void => {
      if (!(event.target instanceof Node) || searchRoot.current?.contains(event.target) === true) return
      searchInput.current?.blur()
      if (normalizedQuery !== '') return
      setSearchExpanded(false)
    }
    document.addEventListener('click', onClick)
    return () => { document.removeEventListener('click', onClick) }
  }, [normalizedQuery, wide, searchExpanded, searchOnExpand])

  /** Clear and fold the search from its own controls; the keyboard moves to the button that opens it again. */
  const closeSearch = (): void => {
    setQuery('')
    setSearchExpanded(false)
    searchButton.current?.focus({ preventScroll: true })
  }
  const [searchAttempt, setSearchAttempt] = useState(0)
  useEffect(() => {
    if (normalizedQuery === '') {
      setRemoteSearch({ query: '', status: 'idle', items: [], hasMore: false })
      return
    }
    const controller = new AbortController()
    setRemoteSearch({
      query: normalizedQuery,
      status: 'loading',
      items: [],
      hasMore: false,
    })
    const timer = window.setTimeout(() => {
      searchSessions(normalizedQuery, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery,
          status: 'ready',
          items: result.items,
          hasMore: result.hasMore,
          ...(result.incomplete ? { incomplete: true as const } : {}),
        })
      }).catch(() => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery,
          status: 'error',
          items: [],
          hasMore: false,
        })
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [normalizedQuery, searchSessions, searchAttempt])

  // Rename dialog (browser-owned so it outlives row unmounts during collapse).
  // The stored title decides whether confirming is a real rename; the draft is
  // seeded with the label on screen. They differ for a Workspace still
  // carrying its automatic title, so confirming the prefill pins that name.
  const [renameTarget, setRenameTarget] = useState<{ workspaceId: WorkspaceId; storedTitle: string } | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)
  const renameTrimmed = renameDraft.trim()
  // Self is excluded by identity, not by title: the draft is seeded with the
  // localized label, which for an automatically titled Workspace equals its
  // own displayed title without being a conflict with itself.
  const renameDuplicate = renameTarget !== null && renameTrimmed !== ''
    && workspaces.some(w => w.workspaceId !== renameTarget.workspaceId && w.title === renameTrimmed)
  const renameBlocked = renaming || renameTrimmed === ''
    || renameTarget === null || renameTrimmed === renameTarget.storedTitle || renameDuplicate
  const closeRename = () => {
    if (renaming) return
    setRenameTarget(null)
    setRenameError(null)
  }
  const confirmRename = () => {
    if (renameBlocked) return
    setRenaming(true)
    setRenameError(null)
    renameWorkspace(renameTarget.workspaceId, renameTrimmed).then(() => {
      setRenaming(false)
      setRenameTarget(null)
    }).catch((reason: unknown) => {
      setRenaming(false)
      setRenameError(reason instanceof Error ? reason.message : String(reason))
    })
  }

  // The search results' restore button; the row actions own the rest of the
  // Session verbs as slot entries.
  const onSessionUnarchive = (sessionId: SessionNode['id']) => {
    unarchiveSession(sessionId).catch((reason: unknown) => {
      console.warn('session unarchive rejected:', reason)
    })
  }

  // Delete dialog is separate from the row so a successful removal can
  // unmount that row without tearing down the in-flight confirmation state.
  const [deleteTarget, setDeleteTarget] = useState<{ workspaceId: WorkspaceId; title: string } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteCommittedId, setDeleteCommittedId] = useState<WorkspaceId | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  useEffect(() => {
    if (deleteCommittedId === null
      || workspaces.some(workspace => workspace.workspaceId === deleteCommittedId)) return
    setDeleting(false)
    setDeleteCommittedId(null)
    setDeleteTarget(null)
  }, [deleteCommittedId, workspaces])
  const closeDelete = () => {
    if (deleting) return
    setDeleteTarget(null)
    setDeleteError(null)
  }
  const confirmDelete = () => {
    /* v8 ignore next -- the Modal is absent without a target and its button is disabled while deleting. */
    if (deleting || deleteTarget === null) return
    setDeleting(true)
    setDeleteCommittedId(null)
    setDeleteError(null)
    deleteWorkspace(deleteTarget.workspaceId).then(() => {
      // Keep the confirmation pending until this component has rendered the
      // committed list projection without the deleted id. Closing earlier
      // exposes one stale React frame to the next Create Workspace gesture.
      setDeleteCommittedId(deleteTarget.workspaceId)
    }).catch((reason: unknown) => {
      setDeleting(false)
      setDeleteError(reason instanceof Error ? reason.message : String(reason))
    })
  }

  return (
    <div className={clsx(css.root, !wide && css.rail)}>
      <div className={css.sectionHeader}>
        {wide && !searchExpanded && (
          <ArrangeMenu
            groupBy={groupBy}
            manual={followsManualOrder({ groupBy, orderBy, sessionOrderByAccount })}
            onGroupPick={actions.setGroupBy}
            onOrderPick={(mode) => { actions.setOrderBy(mode, activeSessionOrders) }}
            onManageSessions={openSessionManager}
            t={t}
          />
        )}
        {wide && (
          <div className={clsx(css.searchSlot, searchExpanded && css.searchSlotExpanded)}>
            <div
              ref={searchRoot}
              className={clsx(css.search, searchExpanded && css.searchExpanded)}
              onClick={() => {
                closeAddWorkspace()
                setSearchExpanded(true)
                searchInput.current?.focus()
              }}
            >
              <Tooltip label={t('search')} shortcutKeys={searchShortcut?.keys} side="bottom" delayMs={500} disabled={searchExpanded}>
                <Button
                  ref={searchButton}
                  size="xs"
                  className={css.searchButton}
                  aria-label={t('search.sessions.aria')}
                  aria-keyshortcuts={searchShortcut?.aria}
                  aria-expanded={searchExpanded}
                  onClick={() => {
                    requestSearch()
                  }}
                >
                  <IconSearchOutlineRegular size={searchExpanded ? 14 : 16} />
                </Button>
              </Tooltip>
              <input
                ref={searchInput}
                className={css.searchInput}
                type="text"
                placeholder={t('search.placeholder')}
                maxLength={SEARCH_QUERY_MAX_CODE_UNITS}
                value={query}
                aria-hidden={!searchExpanded}
                tabIndex={searchExpanded ? 0 : -1}
                onChange={(e) => { setQuery(sanitizeSearchQuery(e.target.value)) }}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || isComposingKey(e)) return
                  // In a narrow window the sidebar is a dialog; this key closes the search only.
                  e.preventDefault()
                  closeSearch()
                }}
              />
              {searchExpanded && (
                <Button
                  size="xs"
                  className={css.clearButton}
                  aria-label={t('search.clear')}
                  onClick={(e) => {
                    e.stopPropagation()
                    closeSearch()
                  }}
                >
                  <IconCloseOutlineRegular size={14} />
                </Button>
              )}
            </div>
          </div>
        )}
        <div className={clsx(css.headerActions, wide && searchExpanded && css.headerActionsHidden)}>
          {wide && <FilterMenu value={filter} kinds={kinds} onPick={pickFilter} t={t} />}
          {directoryFlowAvailable && !unbound && (
            <Tooltip label={t('workspace.add')} shortcutKeys={addShortcut?.keys} side="bottom" delayMs={500}>
              <Button ref={wsPlusRef} size="xs" className={css.iconButton}
                aria-label={t('workspace.add')} aria-keyshortcuts={addShortcut?.aria}
                onClick={requestAddWorkspace}>
                <IconProjectAddOutlineRegular size={wide ? 16 : 18} />
              </Button>
            </Tooltip>
          )}
        </div>
      </div>
      {/* Add flow + its error dialog (same package — direct composition). */}
      <WorkspacePickFlow
        t={t}
        open={wsPickerOpen && !unbound}
        anchorRef={wsPlusRef}
        useWorkspaces={useWorkspaces}
        createWorkspace={createWorkspace}
        useDirectoryFlow={useDirectoryFlow}
        renderDirectoryFlow={owner => renderSlot('sidebar.workspaces.directoryFlow', owner)}
        addOnly
        onBusyChange={setDirectoryBusy}
        side="right"
        onPick={(workspaceId) => {
          closeAddWorkspace()
          startSession(workspaceId, { clearPreviousDraft: false })
        }}
        onClose={() => { closeAddWorkspace() }}
      />

      {wide && filter !== 'all' && (
        <Button variant="secondary" size="xs" className={css.filterChip} aria-label={t('filter.clear', { name: filterLabel(filter, t) })} onClick={() => { pickFilter('all') }}>
          {filterLabel(filter, t)}
          <IconCloseOutlineRegular size={12} />
        </Button>
      )}

      {/* The collapsed rail keeps search as its own 36px control. */}
      {!wide && <div className={css.search}>
        <Tooltip label={t('search')} shortcutKeys={searchShortcut?.keys}>
          <Button
            size="xs"
            className={css.searchButton}
            aria-label={t('search.sessions.aria')}
            aria-keyshortcuts={searchShortcut?.aria}
            onClick={() => {
              requestSearch()
            }}
          >
            <IconSearchOutlineRegular size={16} />
          </Button>
        </Tooltip>
      </div>}

      {wide && spaceScope.activeSpaceId && normalizedQuery === '' && !activityOnly && archivedFilter === 'default'
        && renderSlot('sidebar.workspaces.related', { spaceId: spaceScope.activeSpaceId })}
      {/* Always-mounted seat keeps the region's flex slot while the list
          itself is wide-only. */}
      <div className={css.listArea}>
        {wide && hierarchy.error !== null ? <div className={css.hierarchyFeedback} role="alert">
          <span title={hierarchy.error}>{t('hierarchy.failed')}</span><Button size="sm" variant="secondary" onClick={retrySessionHierarchy}>{t('hierarchy.retry')}</Button>
        </div> : wide && hierarchy.pending ? <div className={css.hierarchyFeedback} role="status" aria-label={t('picker.loading')}>
          <SkeletonRows rows={3} label={t('picker.loading')} />
        </div> : null}
        {wide && !hierarchy.pending && hierarchy.error === null && (normalizedQuery !== ''
          ? (
            <SearchResults
              renderSlot={renderSlot}
              usePanelInfo={usePanelInfo}
              useSessions={selector => selector(shownList)}
              useSessionStatus={useSessionStatus}
              open={openSearchResult}
              onUnarchive={onSessionUnarchive}
              workspaces={workspaces}
              archivedSessionIds={archivedSessionIds}
              archivedFilter={archivedFilter}
              pinnedSessionIds={pinnedSessionIds}
              retrySearch={() => { setSearchAttempt(attempt => attempt + 1) }}
              query={normalizedQuery}
              remote={{
                ...remoteSearch,
                items: remoteSearch.items.filter(item => !hierarchy.hidden.has(item.sessionId)
                  && isSessionAdmittedInSpace(item.sessionId, rawList, storedWorkspaces, spaceScope)
                  && (!activityOnly || shownList.byId[item.sessionId] !== undefined)),
              }}
              resultLimit={searchResultLimit}
              t={t}
            />
          )
          : groupBy === 'flat' || groupBy === 'kind'
            ? (
              <FlatList
                byKind={groupBy === 'kind'}
                usePanelInfo={usePanelInfo}
                list={shownList}
                activityOnly={activityOnly}
                sessionIds={orderedFlatSessionIds}
                rowState={rowState}
                onLeaveArchivedOnly={leaveArchivedOnly}
                workspaceReady={workspaceReady}
                listLoading={listLoading}
                animationResetKey={`${spaceScope.activeSpaceId ?? ''}/${groupBy}/${orderBy}/${archivedFilter}/${activity}`}
                useSessionStatus={useSessionStatus}
                open={open}
                onSessionRenameRequest={requestSessionRename}
                renderSlot={renderSlot}
                setSessionOrder={saveSessionOrder}
                revealSessionId={revealSessionId}
                onSessionRevealed={acknowledgeSessionReveal}
                groupExpansion={groupExpansion}
                setGroupExpanded={actions.setGroupExpanded}
                t={t}
              />
            )
            : (
              <SessionTree
                usePanelInfo={usePanelInfo}
                list={shownList}
                shortcuts={shortcuts}
                useSessionStatus={useSessionStatus}
                onSessionRenameRequest={requestSessionRename}
                renderSlot={renderSlot}
                workspaces={orderedWorkspaces}
                ungroupedSessionIds={orderedUngroupedSessionIds}
                workspaceReady={workspaceReady}
                listLoading={listLoading}
                nestWorkspaces={groupBy === 'workspace-tree'}
                animationResetKey={`${spaceScope.activeSpaceId ?? ''}/${groupBy}/${orderBy}/${archivedFilter}/${activity}`}
                activityOnly={activityOnly}
                groupExpansion={groupExpansion}
                setGroupExpanded={actions.setGroupExpanded}
                setSessionOrder={saveSessionOrder}
                rowState={rowState}
                onLeaveArchivedOnly={leaveArchivedOnly}
                startSession={startSession}
                startUnfiledSession={canStartUnfiled(spaceScope) ? startUnfiledSession : undefined}
                open={open}
                insertWorkspaceBefore={insertWorkspaceBefore}
                revealSessionId={revealSessionId}
                onSessionRevealed={acknowledgeSessionReveal}
                home={home}
                t={t}
                onRenameRequest={(workspaceId, displayTitle) => {
                  setRenameTarget({
                    workspaceId,
                    storedTitle: storedWorkspaces.find(w => w.workspaceId === workspaceId)?.title ?? displayTitle,
                  })
                  setRenameDraft(displayTitle)
                  setRenameError(null)
                }}
                onDeleteRequest={(workspaceId, title) => {
                  setDeleteTarget({ workspaceId, title })
                  setDeleteError(null)
                }}
              />
            ))}
      </div>

      {wide && <SessionProblems useSessions={useSessions} t={t} actions={sessionProblems} />}

      <Modal
        open={renameTarget !== null}
        onClose={closeRename}
        closeLabel={t('close')}
        title={t('rename.workspace.title')}
        footer={(
          <>
            <Button variant="ghost" disabled={renaming} onClick={closeRename}>{t('cancel')}</Button>
            <Button variant="primary" disabled={renameBlocked} onClick={confirmRename}>{t('rename')}</Button>
          </>
        )}
      >
        <RenameInput
          value={renameDraft} label={t('field.workspaceName')} disabled={renaming}
          onChange={(value) => { setRenameDraft(value); setRenameError(null) }} onConfirm={confirmRename}
        />
        {renameDuplicate && (
          <div className={css.renameError} role="alert">{t('conflict.named', { name: renameTrimmed })}</div>
        )}
        {renameError !== null && <div className={css.renameError} role="alert" title={renameError}>{t('rename.workspace.failed')}</div>}
      </Modal>

      <Modal
        open={deleteTarget !== null}
        onClose={closeDelete}
        closeLabel={t('close')}
        title={t('delete.workspace')}
        {...deleteTarget === null
          ? {}
          : { description: t('delete.desc', { name: deleteTarget.title }) }}
        footer={(
          <>
            <Button variant="ghost" disabled={deleting} onClick={closeDelete}>{t('cancel')}</Button>
            <Button
              variant="danger-solid"
              disabled={deleting}
              onClick={confirmDelete}
            >
              {t('delete.workspace')}
            </Button>
          </>
        )}
      >
        {deleting && <div className={css.deleteStatus} role="status">{t('delete.pending')}</div>}
        {deleteError !== null && <div className={css.renameError} role="alert" title={deleteError}>{t('delete.workspace.failed')}</div>}
      </Modal>
    </div>
  )
}
