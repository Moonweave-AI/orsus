// @vitest-environment jsdom
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { allowAllAccess, bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { SessionListState, SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type {
  WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@moonweaveai/orsus-api-workspace-controller/client'
import type {
  SessionPendingInteraction, SessionStatus, SessionStatusSnapshot,
} from '@moonweaveai/orsus-client-ui-session/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import type { DirectoryFlowOwnerProps, WorkspaceBrowserProps } from '../src/client/contract/slots.ts'
import { createWorkspaceShortcutControls } from '../src/client/shortcuts.ts'
import { UNSCOPED_WORKSPACE_SPACE_SCOPE } from '../src/client/space-scope.ts'
import { createWorkspaceViewStore, FLAT_SESSION_ORDER_KEY } from '../src/client/stores.ts'
import { UNGROUPED_KEY } from '../src/client/tree.ts'
import { WorkspaceBrowser } from '../src/client/rows/WorkspaceBrowser.tsx'
import { SessionManager, type SessionManagerProps } from '../src/client/manager/SessionManager.tsx'
import { zh } from '../src/client/locales.ts'
import { rowControl, rowControls } from './row-controls.ts'

// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

afterEach(cleanup)
const scrollIntoView = vi.fn()
beforeEach(() => {
  localStorage.clear()
  createWorkspaceViewStore().create().actions.setOrderBy('manual', {})
  Element.prototype.scrollIntoView = scrollIntoView
  scrollIntoView.mockClear()
})

// The seat's key domain is workspace ∪ common; the stub mirrors the real
// lookup chain (namespace, then common vocabulary, then the key).
const t: WorkspaceBrowserProps['t'] = makeTranslate(zh, commonZh)

const sid = (id: string) => id as SessionId
const wid = (id: string) => id as WorkspaceId
const summary = (id: string, updatedAt: number, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sid(id), title: overrides.displayTitle ?? id, displayTitle: id, running: false, blank: false, updatedAt, ...overrides,
  retainedBy: overrides.retainedBy ?? {},
})
const sessionState = (
  items: readonly SessionSummary[],
  overrides: Partial<SessionListState> & { main?: SessionId } = {},
): SessionListState => {
  const { main, ...stateOverrides } = overrides
  const state: SessionListState = {
    ids: items.map(item => item.id),
    byId: Object.fromEntries(items.map(item => [item.id, item])),
    phase: 'ready',
    projectionsBySession: {},
    ...stateOverrides,
  }
  if (main === undefined) return state
  const row = state.byId[main]
  if (row === undefined) return state
  return {
    ...state,
    byId: { ...state.byId, [main]: { ...row, retainedBy: { ...row.retainedBy, mainView: 1 } } },
  }
}
const workspace = (id: string, sessionIds: string[], title = id): WorkspaceView => ({
  workspaceId: wid(id), path: `/projects/${id}`, title,
  sessionIds: sessionIds.map(sid), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})
const workspaceState = (
  items: readonly WorkspaceView[],
  archivedSessionIds: readonly SessionId[] = [],
  pinnedSessionIds: readonly SessionId[] = [],
): WorkspaceSnapshot => ({
  items,
  archivedSessionIds,
  pinnedSessionIds,
  state: 'idle',
  phase: 'ready',
  error: null,
})
const noPendingInteraction: SessionStatusSnapshot = new Map()
function hook<T>(snapshot: T) {
  return function select<S>(selector: (state: T) => S): S { return selector(snapshot) }
}

/** jsdom lacks DragEvent — the fireEvent fallback drops clientY, so pin it on the built event. */
function fireDrag(row: HTMLElement, kind: 'dragOver' | 'drop', clientY: number): void {
  const event = kind === 'dragOver' ? createEvent.dragOver(row) : createEvent.drop(row)
  Object.defineProperty(event, 'clientY', { value: clientY })
  Object.defineProperty(event, 'dataTransfer', { value: { effectAllowed: '', dropEffect: '' } })
  fireEvent(row, event)
}

function dragData(): Pick<DataTransfer, 'effectAllowed' | 'dropEffect' | 'setData'> {
  return { effectAllowed: 'uninitialized', dropEffect: 'none', setData: vi.fn() }
}

// The default child stub: an open directory flow shows its marker; the two
// Session row lists stay empty (their entries have their own spec). A stub
// satisfies the generic render signature only with an erased owner type.
const renderDirectoryFlowOnly: WorkspaceBrowserProps['renderSlot'] = (name: string, owner: object) =>
  name === 'sidebar.workspaces.directoryFlow' && (owner as DirectoryFlowOwnerProps).open
    ? <div data-testid="directory-flow" />
    : null

function mount(overrides: Partial<WorkspaceBrowserProps> = {}) {
  const controls = createWorkspaceShortcutControls()
  const store = createWorkspaceViewStore().create()
  const props: WorkspaceBrowserProps = {
    useShortcuts: select => select([]),
    useWorkspaceShortcuts: bindSnapshotSelector(controls.state),
    requestSearch: controls.search,
    searchOpened: controls.searchOpened,
    requestAddWorkspace: controls.add,
    closeAddWorkspace: controls.closeAdd,
    setDirectoryBusy: controls.directoryBusy,
    requestSessionRename: controls.rename,
    sessionProblems: { retry: vi.fn(async () => {}), canReveal: vi.fn(async () => false), reveal: vi.fn(async () => false) },
    wide: true,
    expandSidebar: vi.fn(),
    useSessions: hook(sessionState([])),
    useSessionStatus: hook(noPendingInteraction),
    useSessionRetainInfo: () => undefined,
    usePanelInfo, useResource,
    useWorkspaces: hook(workspaceState([])),
    ...allowAllAccess,
    useStore: bindSnapshotSelector(store),
    actions: store.actions,
    startSession: vi.fn(),
    startUnfiledSession: vi.fn(),
    open: vi.fn(),
    openSessionManager: vi.fn(),
    searchSessions: vi.fn(async () => ({ items: [], hasMore: false })),
    searchResultLimit: 20,
    renameWorkspace: vi.fn(async () => {}),
    deleteWorkspace: vi.fn(async () => {}),
    unarchiveSession: vi.fn(async () => {}),
    insertWorkspaceBefore: vi.fn(async () => {}),
    createWorkspace: vi.fn(async () => workspace('created', [])),
    useDirectoryFlow: bindSnapshotSelector({ getSnapshot: () => true, subscribe: () => () => {} }),
    useHostInfo: selector => selector({ home: undefined, isLoopback: true }),
    useSessionHierarchy: selector => selector({ paths: new Map(), executions: new Set(), hidden: new Set(), pending: false, error: null }),
    useSpaceScope: hook(UNSCOPED_WORKSPACE_SPACE_SCOPE),
    useUnbound: hook(false),
    retrySessionHierarchy: () => { throw new Error('No hierarchy retry requested') },
    renderSlot: renderDirectoryFlowOnly,
    t,
    ...overrides,
  }
  const view = render(<WorkspaceBrowser {...props} />)
  return { view, props, store, controls }
}

/** Open the list arrangement menu from the section heading, which names the current arrangement. */
function openArrange(): void {
  fireEvent.click(screen.getByRole('button', { name: /^(按工作区|按目录层级|最近活动)$/u }))
}

function pickArrange(name: string): void {
  openArrange()
  const role = name === '手动排序' ? 'menuitemcheckbox' : name === '管理工作会话' ? 'menuitem' : 'menuitemradio'
  fireEvent.click(screen.getByRole(role, { name }))
}

function pickFilter(name: string): void {
  fireEvent.click(screen.getByRole('button', { name: '筛选会话' }))
  fireEvent.click(screen.getByRole('menuitemradio', { name }))
}

describe('SessionManager', () => {
  it('filters catalog rows, opens a Session, and restores an archived row through its menu', () => {
    const snapshot: Parameters<Parameters<SessionManagerProps['useManagerFilter']>[0]>[0] = { scope: 'all', query: '' }
    const managerFilter = createSnapshotStore(snapshot)
    const openManagedSession = vi.fn()
    const unarchiveSession = vi.fn()
    const date = Date.now()
    render(<SessionManager
      {...allowAllAccess}
      t={t}
      usePanelInfo={usePanelInfo}
      useResource={useResource}
      useSessions={hook(sessionState([
        summary('Active work', date, { running: true }),
        summary('Pinned work', date - 1, {
          projectionValues: { modelSelection: { next: { provider: 'test', model: 'Pinned-model' }, lastUsed: null } },
        }),
        summary('Archived work', date - 2),
        summary('Internal work', date),
        summary('Empty draft', date, { blank: true }),
      ]))}
      useSessionStatus={hook(noPendingInteraction)}
      useSessionRetainInfo={() => undefined}
      useWorkspaces={hook(workspaceState([workspace('QA', ['Active work', 'Pinned work'])], [sid('Archived work')], [sid('Pinned work')]))}
      useSessionHierarchy={hook({ paths: new Map(), executions: new Set([sid('Internal work')]), hidden: new Set(), pending: false, error: null })}
      useSpaceScope={hook(UNSCOPED_WORKSPACE_SPACE_SCOPE)}
      useManagerFilter={bindSnapshotSelector(managerFilter)}
      useShortcuts={hook([])}
      useArchived={hook(new Set([sid('Archived work')]))}
      usePinned={hook(new Set([sid('Pinned work')]))}
      setManagerScope={(scope) => { managerFilter.set({ ...managerFilter.getSnapshot(), scope }) }}
      setManagerQuery={(query) => { managerFilter.set({ ...managerFilter.getSnapshot(), query }) }}
      openManagedSession={openManagedSession}
      createManagedSession={vi.fn()}
      retrySessionHierarchy={vi.fn()}
      pinSession={vi.fn()}
      unpinSession={vi.fn()}
      forkSession={vi.fn()}
      requestSessionRename={vi.fn()}
      archiveSession={vi.fn()}
      unarchiveSession={unarchiveSession}
      copySessionId={vi.fn(async () => {})}
      request={vi.fn()}
    />)
    expect(screen.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[0]?.textContent))
      .toEqual(['Pinned workQA', 'Active workQA', 'Internal work项目'])
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Pinned-model' } })
    expect(screen.getAllByRole('row')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Pinned work' }))
    expect(openManagedSession).toHaveBeenCalledWith(sid('Pinned work'))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /已归档/ }))
    expect(screen.getAllByRole('row')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Archived work' }))
    expect(openManagedSession).toHaveBeenCalledWith(sid('Archived work'))
    fireEvent.click(screen.getByRole('button', { name: t('actions.session.aria', { name: 'Archived work' }) }))
    fireEvent.click(screen.getByRole('menuitem', { name: zh['menu.unarchiveSession'] }))
    expect(unarchiveSession).toHaveBeenCalledWith(sid('Archived work'))
  })

  it('reads the Session list again from the page shown after a failed load', () => {
    const retry = vi.fn()
    const baseProps = {
      ...allowAllAccess,
      t,
      usePanelInfo,
      useResource,
      useSessions: hook(sessionState([])),
      useSessionStatus: hook(noPendingInteraction),
      useSessionRetainInfo: () => undefined,
      useSpaceScope: hook(UNSCOPED_WORKSPACE_SPACE_SCOPE),
      useManagerFilter: hook({ scope: 'all' as const, query: '' }),
      useShortcuts: hook([]),
      useArchived: hook(new Set<SessionId>()),
      usePinned: hook(new Set<SessionId>()),
      setManagerScope: vi.fn(),
      setManagerQuery: vi.fn(),
      openManagedSession: vi.fn(),
      createManagedSession: vi.fn(),
      retrySessionHierarchy: retry,
      pinSession: vi.fn(),
      unpinSession: vi.fn(),
      forkSession: vi.fn(),
      requestSessionRename: vi.fn(),
      archiveSession: vi.fn(),
      unarchiveSession: vi.fn(),
      copySessionId: vi.fn(async () => {}),
      request: vi.fn(),
    }
    const view = render(<SessionManager
      {...baseProps}
      useWorkspaces={hook(workspaceState([]))}
      useSessionHierarchy={hook({ paths: new Map(), executions: new Set(), hidden: new Set(), pending: false, error: 'offline' })}
    />)
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button'))
    expect(retry).toHaveBeenCalledOnce()

    view.rerender(<SessionManager
      {...baseProps}
      useWorkspaces={hook({ ...workspaceState([]), state: 'error' })}
      useSessionHierarchy={hook({ paths: new Map(), executions: new Set(), hidden: new Set(), pending: false, error: null })}
    />)
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button'))
    expect(retry).toHaveBeenCalledTimes(2)
  })
})

/** Re-render with (possibly) changed props — WorkspaceBrowser has no side channel. */
function rerender(b: ReturnType<typeof mount>, overrides: Partial<WorkspaceBrowserProps>) {
  Object.assign(b.props, overrides)
  b.view.rerender(<WorkspaceBrowser {...b.props} />)
}

describe('WorkspaceBrowser', () => {
  it.each(['workspace', 'flat', 'ungrouped'] as const)('keeps %s recency independent of arrival order and saved manual positions', (mode) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    const account = mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
    preferences.actions.setSessionOrder(account, ['older', 'newer'], {})
    preferences.actions.setSessionOrder(UNGROUPED_KEY, ['older', 'newer'], {})
    preferences.actions.setSessionOrder(FLAT_SESSION_ORDER_KEY, ['older', 'newer'], {})
    preferences.actions.setGroupExpanded(account, true)
    preferences.actions.setGroupExpanded(UNGROUPED_KEY, true)
    localStorage.setItem('orsus.workspace.view.v5', JSON.stringify({ ...preferences.getSnapshot(), orderBy: 'updated' }))
    const b = mount({
      useSessions: hook(sessionState([summary('newer', 100)])),
      useWorkspaces: hook(workspaceState(mode === 'ungrouped' ? [] : [workspace(account, ['older', 'newer'])])),
    })
    const names = () => rowControls()
      .filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.textContent?.includes('newer') ? 'newer' : 'older')
    expect(names()).toEqual(['newer'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 20), summary('newer', 100)])) })
    expect(names()).toEqual(['newer', 'older'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 80), summary('newer', 100)])) })
    expect(names()).toEqual(['newer', 'older'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 120), summary('newer', 100)])) })
    expect(names()).toEqual(['older', 'newer'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 80), summary('newer', 100)])) })
    expect(names()).toEqual(['newer', 'older'])
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['older', 'newer'])
    b.view.unmount()
    const restored = mount({
      useSessions: hook(sessionState([summary('older', 80), summary('newer', 100)])),
      useWorkspaces: b.props.useWorkspaces,
    })
    expect(names()).toEqual(['newer', 'older'])
    act(() => { restored.store.actions.setOrderBy('manual', {}) })
    expect(names()).toEqual(['newer', 'older'])
  })

  it('keeps the manual order of every Workspace when Recent activity is chosen, and shows that list by recency', () => {
    localStorage.clear()
    const store = createWorkspaceViewStore().create()
    store.actions.setSessionOrder('alpha', ['c', 'a', 'b'], { [FLAT_SESSION_ORDER_KEY]: ['c', 'a', 'b'] })
    const b = mount({
      useSessions: hook(sessionState([summary('a', 30), summary('b', 20), summary('c', 10)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['a', 'b', 'c'])])),
    })
    const names = () => rowControls().filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.querySelector('[class*="title"]')?.textContent)
    act(() => { b.store.actions.setGroupExpanded('alpha', true) })
    expect(names()).toEqual(['c', 'a', 'b'])
    pickArrange('最近活动')
    expect(names()).toEqual(['a', 'b', 'c'])
    const manual = () => {
      openArrange()
      const checked = screen.getByRole('menuitemcheckbox', { name: '手动排序' }).getAttribute('aria-checked')
      fireEvent.keyDown(document, { key: 'Escape' })
      return checked
    }
    expect(manual()).toBe('false')
    // A pin leaves the flat list by recency; Manual freezes it and still keeps the order of the Workspace.
    act(() => { b.store.actions.pinSessionOrder('b', ['alpha', FLAT_SESSION_ORDER_KEY], {
      members: { alpha: ['a', 'b', 'c'], [FLAT_SESSION_ORDER_KEY]: ['a', 'b', 'c'] },
      summaries: sessionState([summary('a', 30), summary('b', 20), summary('c', 10)]).byId, rowState: { pinned: new Set(), archived: new Set() },
    } as never) })
    expect(manual()).toBe('false')
    pickArrange('手动排序')
    expect(manual()).toBe('true')
    expect(names()).toEqual(['a', 'b', 'c'])
    pickArrange('按工作区')
    expect(names()).toEqual(['b', 'c', 'a'])
    localStorage.clear()
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('starts Manual from the current %s order and forgets discarded layouts', (mode) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    const account = mode === 'flat' ? FLAT_SESSION_ORDER_KEY : mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
    preferences.actions.setGroupExpanded(account, true)
    const b = mount({
      useSessions: hook(sessionState([summary('a', 30), summary('b', 20), summary('c', 10)])),
      useWorkspaces: hook(workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ['c', 'a', 'b'])])),
    })
    const names = () => rowControls().filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.querySelector('[class*="title"]')?.textContent)
    expect(names()).toEqual(['a', 'b', 'c'])
    pickArrange('手动排序')
    expect(names()).toEqual(['a', 'b', 'c'])
    const source = screen.getByText('c').closest('[data-row-key]') as HTMLElement
    const target = screen.getByText('a').closest('[data-row-key]') as HTMLElement
    target.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(target, 'drop', 102)
    expect(names()).toEqual(['c', 'a', 'b'])
    rerender(b, { useSessions: hook(sessionState([summary('a', 30), summary('b', 40), summary('c', 10)])) })
    expect(names()).toEqual(['c', 'a', 'b'])
    b.view.unmount()
    const restored = mount({ useSessions: b.props.useSessions, useWorkspaces: b.props.useWorkspaces })
    expect(names()).toEqual(['c', 'a', 'b'])
    expect(restored.store.getSnapshot().orderBy).toBe('manual')
    pickArrange('手动排序')
    expect(names()).toEqual(['b', 'a', 'c'])
    pickArrange('手动排序')
    expect(names()).toEqual(['b', 'a', 'c'])
  })

  it.each(['workspace', 'flat'] as const)('lists a Session from its first message and keeps time ties stable in %s recency', (groupBy) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(groupBy)
    const b = mount({
      useSessions: hook(sessionState([
        summary('tie-b', 100), summary('blank', 1, { blank: true }), summary('tie-a', 100),
      ], { main: sid('blank') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['missing', 'tie-b', 'blank', 'tie-a'])])),
    })
    const rows = () => rowControls().filter(row => row.getAttribute('aria-expanded') === null)
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining('tie-a'), expect.stringContaining('tie-b'),
    ])
    expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    rerender(b, { useSessions: hook(sessionState([
      summary('tie-b', 100), summary('blank', 1), summary('tie-a', 100),
    ], { main: sid('blank') })) })
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining('tie-a'), expect.stringContaining('tie-b'), expect.stringContaining('blank'),
    ])
    expect(b.store.getSnapshot().orderBy).toBe('updated')
  })

  it('moves focus into Workspace controls without selecting a Session while a main panel is active', () => {
    const panelInfo = { activePanelId: 'panel-a' as MainPanelId }
    const b = mount({
      usePanelInfo: hook(panelInfo),
      useSessions: hook(sessionState([summary('current', 1)], { main: sid('current') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['current'])])),
    })
    expect(rowControls().map(row => row.getAttribute('aria-current'))).toEqual([null, null])
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    const input = screen.getByPlaceholderText('会话、工作区或智能体')
    expect(document.activeElement).toBe(input)
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    const addWorkspace = screen.getByRole('button', { name: '添加工作区' })
    addWorkspace.focus()
    fireEvent.click(addWorkspace)
    expect(screen.getByTestId('directory-flow')).toBeTruthy()
    expect(panelInfo.activePanelId).toBe('panel-a')
    expect(b.props.open).not.toHaveBeenCalled()
    expect(b.props.startSession).not.toHaveBeenCalled()
  })

  it('workspace hover card shows a POSIX home descendant as ~', () => {
    vi.useFakeTimers()
    try {
      mount({
        useWorkspaces: hook(workspaceState([{
          ...workspace('project', []),
          path: '/home/u/Documents/project',
          title: 'Project',
        }])),
        useHostInfo: selector => selector({ home: '/home/u', isLoopback: true }),
      })
      fireEvent.pointerEnter(rowControl().parentElement as HTMLElement)
      act(() => { vi.advanceTimersByTime(800) })
      expect(screen.getByText('~/Documents/project')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('prunes deleted Workspace view state only after the Workspace baseline is ready', async () => {
    const pending = {
      ...workspaceState([]),
      phase: 'pending' as const,
      state: 'loading' as const,
    }
    const b = mount({ useWorkspaces: hook(pending) })
    act(() => {
      b.store.actions.setGroupExpanded('deleted', true)
      b.store.actions.setSessionOrder('deleted', ['session'], {})
    })
    expect(b.store.getSnapshot().groupExpansion).toEqual({ deleted: true })

    rerender(b, { useWorkspaces: hook(workspaceState([])) })
    await waitFor(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({})
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    })
  })

  it('drops the obsolete timestamp ledger from persisted viewing state', async () => {
    localStorage.clear()
    localStorage.setItem('orsus.workspace.view.v5', JSON.stringify({
      groupBy: 'workspace',
      orderBy: 'manual',
      groupExpansion: {},
      sessionOrderByAccount: {},
      sessionUpdatedAtByAccount: { alpha: { old: 10 } },
    }))
    mount()
    await waitFor(() => {
      const persisted = JSON.parse(localStorage.getItem('orsus.workspace.view.v5') ?? '{}') as Record<string, unknown>
      expect(persisted).not.toHaveProperty('sessionUpdatedAtByAccount')
    })
  })

  it('hides archived Sessions when a persisted v5 view has no archived filter', () => {
    const key = 'orsus.workspace.view.v5'
    const previous = localStorage.getItem(key)
    try {
      localStorage.setItem(key, JSON.stringify({
        groupBy: 'workspace', orderBy: 'manual', groupExpansion: { alpha: true }, sessionOrderByAccount: {},
      }))
      const b = mount({
        useSessions: hook(sessionState([summary('alive', 2), summary('gone', 1)])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['alive', 'gone'])], [sid('gone')])),
      })
      expect(b.store.getSnapshot().archivedFilter).toBeUndefined()
      expect(screen.getByText('alive')).toBeTruthy()
      expect(screen.queryByText('gone')).toBeNull()
      pickFilter('全部会话（含已归档）')
      expect(b.store.getSnapshot().archivedFilter).toBe('show')
      expect(screen.getByText('gone')).toBeTruthy()
    } finally {
      cleanup()
      if (previous === null) localStorage.removeItem(key)
      else localStorage.setItem(key, previous)
    }
  })

  it('renders the grouped tree by default and switches to the flat list via Group by', () => {
    const sessions = sessionState([summary('alpha-s', 2), summary('beta-s', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s']), workspace('beta', ['beta-s'])])),
    })
    const heading = () => screen.getByRole('button', { name: /^(按工作区|按目录层级|最近活动)$/u })
    expect(heading().textContent).toBe('按工作区')
    expect(screen.getByText('alpha')).toBeTruthy()
    // Groups start expanded.
    expect(screen.getByText('alpha-s')).toBeTruthy()

    openArrange()
    expect(heading().getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('separator')).toHaveLength(2)
    expect([
      ...screen.getAllByRole('menuitemradio'),
      ...screen.getAllByRole('menuitemcheckbox'),
      ...screen.getAllByRole('menuitem'),
    ].map(item => item.textContent)).toEqual([
      '按工作区', '最近活动', '按类型', '按目录层级', '手动排序', '管理工作会话',
    ])
    fireEvent.click(screen.getByRole('menuitemradio', { name: '最近活动' }))
    // Store-driven flip: heading changes, rows flatten newest-first, group headers gone.
    expect(b.store.getSnapshot().groupBy).toBe('flat')
    // The manual order of the Workspaces stays switched on; it does not arrange this list.
    expect(b.store.getSnapshot().orderBy).toBe('manual')
    expect(heading().textContent).toBe('最近活动')
    expect(screen.queryByText('alpha')).toBeNull()
    expect(screen.getByText('alpha-s')).toBeTruthy()
    expect(screen.getByText('beta-s')).toBeTruthy()

    // Back to workspace grouping through the same menu.
    openArrange()
    expect(screen.getByRole('menuitemcheckbox', { name: '手动排序' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('menuitemcheckbox', { name: '手动排序' }).hasAttribute('disabled')).toBe(false)
    fireEvent.click(screen.getByRole('menuitemradio', { name: '按工作区' }))
    expect(b.store.getSnapshot().groupBy).toBe('workspace')
    expect(heading().textContent).toBe('按工作区')

    // Escape closes the menu without picking.
    openArrange()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(b.store.getSnapshot().groupBy).toBe('workspace')

    pickArrange('管理工作会话')
    expect(b.props.openSessionManager).toHaveBeenCalledOnce()
  })

  it('filters both browsing and local search to pinned Sessions', () => {
    const pinned = summary('pinned', 1, { displayTitle: 'Project pinned' })
    const ordinary = summary('ordinary', 2, { displayTitle: 'Project ordinary' })
    mount({
      useSessions: hook(sessionState([pinned, ordinary])),
      useWorkspaces: hook(workspaceState([workspace('alpha', [pinned.id, ordinary.id])], [], [pinned.id])),
    })
    pickFilter('已置顶')
    expect(screen.getByText('Project pinned')).toBeTruthy()
    expect(screen.queryByText('Project ordinary')).toBeNull()
    fireEvent.change(screen.getByPlaceholderText('会话、工作区或智能体'), { target: { value: 'project' } })
    expect(screen.getByText('Project pinned')).toBeTruthy()
    expect(screen.queryByText('Project ordinary')).toBeNull()
  })

  it('picking 全部会话（含已归档） keeps existing rows and reveals archived ones in place', () => {
    mount({
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept', 'stored'])], [sid('stored')])),
    })
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.queryByText('stored')).toBeNull()

    pickFilter('全部会话（含已归档）')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.getByText('stored')).toBeTruthy()
  })

  it('the archived filters are one exclusive choice and re-picking keeps it', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept', 'stored'])], [sid('stored')])),
    })

    // 已归档 hides the live rows and shows the archived one.
    pickFilter('已归档')
    expect(b.store.getSnapshot().archivedFilter).toBe('only')
    expect(screen.queryByText('kept')).toBeNull()
    expect(screen.getByText('stored')).toBeTruthy()

    // Picking another filter replaces it: everything visible.
    pickFilter('全部会话（含已归档）')
    expect(b.store.getSnapshot().archivedFilter).toBe('show')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.getByText('stored')).toBeTruthy()

    // Re-picking the selected filter keeps it selected.
    pickFilter('全部会话（含已归档）')
    expect(b.store.getSnapshot().archivedFilter).toBe('show')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.getByText('stored')).toBeTruthy()

    // 全部会话 is the explicit way back to the default hidden view.
    pickFilter('全部会话')
    expect(b.store.getSnapshot().archivedFilter).toBe('default')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.queryByText('stored')).toBeNull()
  })

  it('the 已归档 filter hides Workspaces without archived Sessions', () => {
    mount({
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState(
        [workspace('alpha', ['kept', 'stored']), workspace('beta', ['kept'])],
        [sid('stored')],
      )),
    })
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.getByText('beta')).toBeTruthy()

    pickFilter('已归档')
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.queryByText('beta')).toBeNull()

    pickFilter('全部会话')
    expect(screen.getByText('beta')).toBeTruthy()
  })

  it('the empty 已归档 view names its filter and offers the way back', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('kept', 2)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept'])])),
    })
    pickFilter('已归档')
    expect(screen.getByText('暂无已归档工作会话')).toBeTruthy()
    expect(screen.queryByText('暂无工作会话')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '查看其他工作会话' }))
    expect(b.store.getSnapshot().archivedFilter).toBe('default')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.queryByText('暂无已归档工作会话')).toBeNull()
  })

  it('the 已归档 filter nests tree children of hidden Workspaces under the nearest shown ancestor', () => {
    mount({
      useSessions: hook(sessionState([summary('live', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState(
        [
          { ...workspace('root', ['live'], 'Projects'), path: '/projects' },
          workspace('child', ['stored'], 'Child'),
        ],
        [sid('stored')],
      )),
    })
    pickArrange('按目录层级')
    const parentSection = screen.getByText('Projects').closest<HTMLElement>('[class*="groupSection"]')!
    expect(within(parentSection).getByText('Child')).toBeTruthy()

    // Projects keeps no archived Sessions, so Child rises to the top level.
    pickFilter('已归档')
    expect(screen.queryByText('Projects')).toBeNull()
    expect(screen.getByText('Child')).toBeTruthy()
  })

  it('keeps the picked archived filter across remounts through the view store', () => {
    const seats = {
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept', 'stored'])], [sid('stored')])),
    }
    const b = mount(seats)
    pickFilter('全部会话（含已归档）')
    expect(b.store.getSnapshot().archivedFilter).toBe('show')

    cleanup()
    const remounted = mount(seats)
    expect(remounted.store.getSnapshot().archivedFilter).toBe('show')
    // The persisted group expansion also survives, so the rows are already out.
    expect(screen.getByText('stored')).toBeTruthy()
  })

  it('keeps Workspaces as siblings by default and restores the selected tree grouping', () => {
    const workspaces = hook(workspaceState([
      { ...workspace('root', [], 'Projects'), path: '/projects' },
      workspace('child', ['child-session'], 'Child'),
    ]))
    const sessions = hook(sessionState([summary('child-session', 1)]))
    const b = mount({ useWorkspaces: workspaces, useSessions: sessions })
    const parentSection = () => screen.getByText('Projects').closest<HTMLElement>('[class*="groupSection"]')!
    expect(b.store.getSnapshot().groupBy).toBe('workspace')
    expect(screen.getByText('Child')).toBeTruthy()
    expect(within(parentSection()).queryByText('Child')).toBeNull()
    pickArrange('按目录层级')
    expect(b.store.getSnapshot().groupBy).toBe('workspace-tree')
    expect(within(parentSection()).getByText('Child')).toBeTruthy()
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.queryByText('Child')).toBeNull()
    pickArrange('按工作区')
    expect(screen.getByText('Child')).toBeTruthy()
    expect(within(parentSection()).queryByText('Child')).toBeNull()
    pickArrange('按目录层级')
    expect(screen.queryByText('Child')).toBeNull()
    b.view.unmount()
    const restored = mount({ useWorkspaces: workspaces, useSessions: sessions })
    expect(restored.store.getSnapshot().groupBy).toBe('workspace-tree')
    expect(screen.queryByText('Child')).toBeNull()
    fireEvent.click(screen.getByText('Projects'))
    expect(within(parentSection()).getByText('Child')).toBeTruthy()
    pickArrange('最近活动')
    expect(screen.queryByText('Projects')).toBeNull()
    expect(screen.getByText('child-session')).toBeTruthy()
  })

  it('persists flat-list drag order locally and applies Last updated within that account', async () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const workspaces = workspaceState([
      workspace('alpha', ['one']),
      workspace('beta', ['two']),
    ])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaces),
    })
    pickArrange('最近活动')
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toBeUndefined()

    const one = screen.getByText('one').closest('[data-row-key]') as HTMLElement
    const three = screen.getByText('three').closest('[data-row-key]') as HTMLElement
    three.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34,
      x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(three, 'drop', 180)
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY])
      .toEqual(['two', 'three', 'one'])

    pickArrange('手动排序')
    await waitFor(() => {
      expect(rowControls().map(row => row.textContent)).toEqual([
        expect.stringContaining('one'), expect.stringContaining('two'), expect.stringContaining('three'),
      ])
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    })

    pickArrange('手动排序')
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(three, 'drop', 180)
    b.view.unmount()

    const restored = mount({ useSessions: hook(sessions), useWorkspaces: hook(workspaces) })
    expect(restored.store.getSnapshot().groupBy).toBe('flat')
    expect(restored.store.getSnapshot().orderBy).toBe('manual')
    expect(rowControls().map(row => row.textContent)).toEqual([
      expect.stringContaining('two'),
      expect.stringContaining('three'),
      expect.stringContaining('one'),
    ])
  })

  it('opens a session row and folds its group on click', () => {
    const open = vi.fn()
    mount({
      useSessions: hook(sessionState([summary('alpha-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      open,
    })
    fireEvent.click(screen.getByText('alpha-s'))
    expect(open).toHaveBeenCalledWith(sid('alpha-s'))
    // Collapse hides the row again.
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('alpha-s')).toBeNull()
  })

  it('a title double-click asks for the rename dialog with the row title', () => {
    const requestSessionRename = vi.fn()
    const open = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('alpha-s', 1, { displayTitle: 'Alpha session' })])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      requestSessionRename,
      open,
    })
    fireEvent.doubleClick(screen.getByText('Alpha session'))
    expect(requestSessionRename).toHaveBeenCalledWith(sid('alpha-s'), 'Alpha session')
    expect(open).not.toHaveBeenCalled()
    // The flat list threads the same request.
    act(() => { b.store.actions.setGroupBy('flat') })
    fireEvent.doubleClick(screen.getByText('Alpha session'))
    expect(requestSessionRename).toHaveBeenCalledTimes(2)
  })

  it('renders both Session row lists for every visible row in the grouped tree and the flat list', () => {
    const rendered = vi.fn()
    const renderSlot: WorkspaceBrowserProps['renderSlot'] = (name: string, owner: object) => {
      rendered(name, owner)
      return null
    }
    createWorkspaceViewStore().create().actions.setGroupExpanded('alpha', false)
    const b = mount({
      useSessions: hook(sessionState([summary('alpha-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      renderSlot,
    })
    expect(rendered).not.toHaveBeenCalledWith('sidebar.workspaces.session.menu.item', expect.anything())
    fireEvent.click(screen.getByText('alpha'))
    const owner = { sessionId: sid('alpha-s'), displayTitle: 'alpha-s' }
    expect(rendered).toHaveBeenCalledWith('sidebar.workspaces.session.menu.item', owner)
    expect(rendered).toHaveBeenCalledWith('sidebar.workspaces.session.row.action', owner)
    rendered.mockClear()
    act(() => { b.store.actions.setGroupBy('flat') })
    expect(rendered).toHaveBeenCalledWith('sidebar.workspaces.session.menu.item', owner)
    expect(rendered).toHaveBeenCalledWith('sidebar.workspaces.session.row.action', owner)
  })

  it('shows five sessions by default and clears transient show-all when the Workspace collapses', () => {
    const items = Array.from({ length: 7 }, (_, index) => summary(`session-${index + 1}`, 7 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    for (const item of items.slice(0, 5)) expect(screen.getByText(item.displayTitle)).toBeTruthy()
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.queryByText('session-7')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '展开其余 2 个会话' }))
    expect(screen.getByText('session-6')).toBeTruthy()
    expect(screen.getByText('session-7')).toBeTruthy()
    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()

    fireEvent.click(screen.getByText('alpha'))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: false })
    fireEvent.click(screen.getByText('alpha'))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: true })
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('raises the watermark to the last attention row and keeps it after the attention ends', () => {
    const items = Array.from({ length: 12 }, (_, index) => summary(`session-${index + 1}`, 12 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    const status = (id: string, value: Partial<SessionStatus>) =>
      hook<SessionStatusSnapshot>(new Map([[sid(id), {
        running: false, pendingInteraction: undefined, completionUnread: false, ...value,
      }]]))
    const expectVisible = (count: number) => {
      expect(rowControls().map(row => within(row).getByText(/^(alpha|session-\d+)$/u).textContent))
        .toEqual(['alpha', ...items.slice(0, count).map(item => item.displayTitle)])
    }
    expectVisible(5)
    rerender(b, { useSessionStatus: status('session-9', { running: true }) })
    expectVisible(9)
    expect(screen.getByRole('button', { name: '展开其余 3 个会话' })).toBeTruthy()
    rerender(b, { useSessionStatus: status('session-9', {}) })
    expectVisible(9)

    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha'))
    expectVisible(5)
    rerender(b, { useSessionStatus: status('session-7', {
      pendingInteraction: { key: 'question:1', kind: 'plan-review', sessionId: sid('session-7') } as SessionPendingInteraction,
    }) })
    expectVisible(7)
    rerender(b, { useSessionStatus: status('session-8', { completionUnread: true }) })
    expectVisible(8)
    fireEvent.click(screen.getByRole('button', { name: '展开其余 4 个会话' }))
    expectVisible(12)
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expectVisible(8)
  })

  it('keeps the raised row count, not the Session, when a new Session pushes it down', () => {
    const items = Array.from({ length: 12 }, (_, index) => summary(`session-${index + 1}`, 20 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    const running = (value: boolean) => hook<SessionStatusSnapshot>(new Map([[sid('session-9'), {
      running: value, pendingInteraction: undefined, completionUnread: false,
    }]]))
    rerender(b, { useSessionStatus: running(true) })
    rerender(b, { useSessionStatus: running(false) })
    expect(screen.getByText('session-9')).toBeTruthy()
    const newest = summary('newest', 30)
    rerender(b, {
      useSessions: hook(sessionState([newest, ...items])),
      useWorkspaces: hook(workspaceState([workspace('alpha', [newest.id, ...items.map(item => item.id)])])),
    })
    expect(screen.getByText('session-8')).toBeTruthy()
    expect(screen.queryByText('session-9')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 4 个会话' })).toBeTruthy()
  })

  it('stops automatic raises at 50 rows while Show more continues past them', () => {
    const items = Array.from({ length: 60 }, (_, index) => summary(`session-${index + 1}`, 60 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    const running = (...ids: string[]) => hook<SessionStatusSnapshot>(new Map(ids.map(id => [sid(id), {
      running: true, pendingInteraction: undefined, completionUnread: false,
    }])))
    rerender(b, {
      useSessions: hook(sessionState(items, { main: sid('session-53') })),
      useSessionStatus: hook<SessionStatusSnapshot>(new Map([
        [sid('session-55'), { running: true, pendingInteraction: undefined, completionUnread: false }],
        [sid('session-56'), { running: false, pendingInteraction: undefined, completionUnread: true }],
        [sid('session-57'), {
          running: false, completionUnread: false,
          pendingInteraction: { key: 'question:1', kind: 'question', sessionId: sid('session-57') } as SessionPendingInteraction,
        }],
      ])),
    })
    expect(screen.queryByText('session-6')).toBeNull()
    for (const id of ['session-53', 'session-55', 'session-56', 'session-57']) expect(screen.queryByText(id)).toBeNull()
    rerender(b, { useSessionStatus: running('session-50', 'session-55') })
    expect(screen.getByText('session-50')).toBeTruthy()
    expect(screen.queryByText('session-51')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 10 个会话' }))
    expect(screen.getByText('session-55')).toBeTruthy()
    expect(screen.queryByText('session-56')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 5 个会话' }))
    expect(screen.getByText('session-60')).toBeTruthy()
  })

  it('covers the current session and a parent with a running child', () => {
    const items = Array.from({ length: 9 }, (_, index) => summary(`session-${index + 1}`, 9 - index))
    const child = summary('child', 0, { origin: 'subagent', running: true })
    const b = mount({
      useSessions: hook(sessionState([...items, child], {
        projectionsBySession: {
          [sid('session-7')]: {
            state: 'ready', error: null,
            values: { subagentCatalog: [{ id: child.id, mode: 'continuable', label: 'child', createdAt: 1 }] },
          },
        },
      })),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    expect(screen.getByText('session-7')).toBeTruthy()
    expect(screen.queryByText('session-8')).toBeNull()
    expect(screen.queryByText('child')).toBeNull()
    rerender(b, { useSessions: hook(sessionState(items, { main: sid('session-8') })) })
    expect(screen.getByText('session-8')).toBeTruthy()
    expect(screen.queryByText('session-9')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 1 个会话' })).toBeTruthy()
  })

  it('expands 17 ordinary sessions five at a time and resets after the final partial batch', () => {
    const ordinary = Array.from({ length: 17 }, (_, index) => summary(`session-${index + 1}`, 17 - index))
    mount({
      useSessions: hook(sessionState(ordinary)),
      useWorkspaces: hook(workspaceState([workspace('alpha', ordinary.map(item => item.id))])),
    })
    const expectVisible = (count: number) => {
      for (const [index, item] of ordinary.entries()) {
        expect(screen.queryByText(item.displayTitle) !== null).toBe(index < count)
      }
      expect(rowControls()).toHaveLength(count + 1)
    }
    expectVisible(5)
    const labels: string[] = []
    for (const [remaining, visible] of [[12, 10], [7, 15], [2, 17]] as const) {
      const overflow = screen.getByRole('button', { name: `展开其余 ${remaining} 个会话` })
      labels.push(overflow.textContent ?? '')
      expect(screen.queryByRole('button', { name: '收起' })).toBeNull()
      fireEvent.click(overflow)
      expectVisible(visible)
    }
    expect(screen.queryByRole('button', { name: /展开其余/ })).toBeNull()
    const collapse = screen.getByRole('button', { name: '收起' })
    labels.push(collapse.textContent ?? '')
    expect(labels).toMatchInlineSnapshot(`
      [
        "展开其余 12 个会话",
        "展开其余 7 个会话",
        "展开其余 2 个会话",
        "收起",
      ]
    `)
    fireEvent.click(collapse)
    expectVisible(5)
    fireEvent.click(screen.getByRole('button', { name: '展开其余 12 个会话' }))
    expectVisible(10)
    expect(screen.getByRole('button', { name: '展开其余 7 个会话' })).toBeTruthy()
  })

  it('keeps each Workspace batch limit independent when another Workspace expands or collapses', () => {
    const alpha = Array.from({ length: 17 }, (_, index) => summary(`alpha-${index + 1}`, 17 - index))
    const beta = Array.from({ length: 11 }, (_, index) => summary(`beta-${index + 1}`, 11 - index))
    mount({
      useSessions: hook(sessionState([...alpha, ...beta])),
      useWorkspaces: hook(workspaceState([
        workspace('alpha', alpha.map(item => item.id)),
        workspace('beta', beta.map(item => item.id)),
      ])),
    })
    fireEvent.click(screen.getByRole('button', { name: '展开其余 12 个会话' }))
    expect(screen.getByText('alpha-10')).toBeTruthy()
    expect(screen.queryByText('alpha-11')).toBeNull()
    expect(screen.queryByText('beta-6')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 6 个会话' }))
    expect(screen.getByText('beta-10')).toBeTruthy()
    expect(screen.queryByText('beta-11')).toBeNull()
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('alpha-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 12 个会话' })).toBeTruthy()
    expect(screen.getByText('beta-10')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 1 个会话' }))
    expect(screen.getByText('beta-11')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expect(screen.queryByText('beta-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 6 个会话' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '展开其余 12 个会话' })).toBeTruthy()
  })

  it('keeps a row dragged above the fold limit visible while the list is folded', () => {
    const ordinary = Array.from({ length: 6 }, (_, index) => summary(`session-${index + 1}`, 6 - index))
    const b = mount({
      useSessions: hook(sessionState(ordinary)),
      useWorkspaces: hook(workspaceState([workspace('alpha', ordinary.map(item => item.id))])),
    })
    const target = screen.getByText('session-1').closest('[data-row-key]') as HTMLElement
    target.getBoundingClientRect = () => ({
      top: 200, bottom: 234, left: 0, right: 200, width: 200, height: 34,
      x: 0, y: 200, toJSON: () => ({}),
    })
    const session5 = screen.getByText('session-5').closest('[data-row-key]') as HTMLElement
    fireEvent.dragStart(session5, { dataTransfer: dragData() })
    fireDrag(target, 'drop', 205)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha)
      .toEqual(['session-5', 'session-1', 'session-2', 'session-3', 'session-4', 'session-6'])
    expect(screen.getByText('session-5')).toBeTruthy()
    expect(screen.queryByText('session-6')).toBeNull()
  })

  it('reorders a newly exposed batch row while preserving the hidden tail', () => {
    const ordinary = Array.from({ length: 12 }, (_, index) => summary(`session-${index + 1}`, 12 - index))
    const b = mount({
      useSessions: hook(sessionState(ordinary)),
      useWorkspaces: hook(workspaceState([workspace('alpha', ordinary.map(item => item.id))])),
    })
    fireEvent.click(screen.getByRole('button', { name: '展开其余 7 个会话' }))
    const source = screen.getByText('session-10').closest('[data-row-key]') as HTMLElement
    const target = screen.getByText('session-6').closest('[data-row-key]') as HTMLElement
    target.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34,
      x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(target, 'drop', 105)

    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual([
      'session-1', 'session-2', 'session-3', 'session-4', 'session-5',
      'session-10', 'session-6', 'session-7', 'session-8', 'session-9', 'session-11', 'session-12',
    ])
    expect(rowControls().slice(1).map(row => row.querySelector('[class*="title"]')?.textContent)).toEqual([
      'session-1', 'session-2', 'session-3', 'session-4', 'session-5',
      'session-10', 'session-6', 'session-7', 'session-8', 'session-9',
    ])
    expect(screen.queryByText('session-11')).toBeNull()
    expect(screen.queryByText('session-12')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('discards manual positions on recency selection and switches to Manual on drag', async () => {
    const initial = sessionState([summary('one', 3), summary('two', 2)])
    const b = mount({
      useSessions: hook(initial),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['two', 'one'])])),
    })
    pickArrange('手动排序')
    await waitFor(() => {
      const rows = rowControls().slice(1)
      expect(rows[0]?.textContent).toContain('one')
      expect(rows[1]?.textContent).toContain('two')
    })

    const [one, two] = rowControls().slice(1) as [HTMLElement, HTMLElement]
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(one, 'drop', 180)
    expect(b.store.getSnapshot().orderBy).toBe('updated')
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(two, 'drop', 180)
    expect(b.store.getSnapshot().orderBy).toBe('manual')
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])

    const updated = sessionState([summary('one', 4), summary('two', 2)])
    rerender(b, { useSessions: hook(updated) })
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])
    expect(rowControls().slice(1)[0]?.textContent).toContain('two')

    pickArrange('手动排序')
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
      expect(rowControls().slice(1)[0]?.textContent).toContain('one')
    })

    const promoted = sessionState([summary('one', 4), summary('two', 5)])
    rerender(b, { useSessions: hook(promoted) })
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
      expect(rowControls().slice(1)[0]?.textContent).toContain('two')
    })

    b.view.unmount()
    const restored = mount({
      useSessions: hook(promoted),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['two', 'one'])])),
    })
    expect(restored.store.getSnapshot().sessionOrderByAccount).toEqual({})
    expect(rowControls().slice(1)[0]?.textContent).toContain('two')
  })

  it('hides archived rows in both modes once the archive set carries them', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('kept-s', 2), summary('gone-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept-s', 'gone-s'])])),
    })
    expect(screen.getByText('gone-s')).toBeTruthy()

    // The archive-set echo hides the row in grouped and flat modes.
    rerender(b, { useWorkspaces: hook(workspaceState([workspace('alpha', ['kept-s', 'gone-s'])], [sid('gone-s')])) })
    expect(screen.queryByText('gone-s')).toBeNull()
    pickArrange('最近活动')
    expect(screen.getByText('kept-s')).toBeTruthy()
    expect(screen.queryByText('gone-s')).toBeNull()
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)(
    'keeps complete %s order through archived filters and both drag partitions',
    async (mode) => {
      const account = mode === 'flat' ? FLAT_SESSION_ORDER_KEY : mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
      const saved = ['a', 'p', 'kept-archive', 'b', 'q', 'c']
      const preferences = createWorkspaceViewStore().create()
      preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
      preferences.actions.setGroupExpanded(account, true)
      preferences.actions.setSessionOrder(account, saved, {})
      const items = ['a', 'p', 'kept-archive', 'b', 'q', 'c', 'missing-archive']
        .map((id, index) => summary(id, 100 - index))
      const b = mount({
        useSessions: hook(sessionState(items)),
        useWorkspaces: hook(workspaceState(
          mode === 'ungrouped' ? [] : [workspace('alpha', items.map(item => item.id))],
          [sid('kept-archive'), sid('missing-archive')],
          [sid('p'), sid('q')],
        )),
      })
      const names = () => rowControls()
        .filter(row => row.getAttribute('aria-expanded') === null)
        .map(row => row.querySelector('[class*="title"]')?.textContent)
      expect(names()).toEqual(['p', 'q', 'a', 'b', 'c'])
      expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(saved)

      act(() => { b.store.actions.setArchivedFilter('only') })
      await waitFor(() => { expect(names()).toEqual(['kept-archive', 'missing-archive']) })
      expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(saved)
      act(() => { b.store.actions.setArchivedFilter('default') })
      await waitFor(() => { expect(names()).toEqual(['p', 'q', 'a', 'b', 'c']) })

      const dragBefore = (sourceId: string, targetId: string): void => {
        const source = screen.getByText(sourceId).closest('[data-row-key]') as HTMLElement
        const target = screen.getByText(targetId).closest('[data-row-key]') as HTMLElement
        target.getBoundingClientRect = () => ({
          top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
        })
        fireEvent.dragStart(source, { dataTransfer: dragData() })
        fireDrag(target, 'drop', 105)
      }
      dragBefore('b', 'a')
      expect(b.store.getSnapshot().sessionOrderByAccount[account])
        .toEqual(['b', 'a', 'p', 'kept-archive', 'q', 'c', 'missing-archive'])
      await waitFor(() => { expect(names()).toEqual(['p', 'q', 'b', 'a', 'c']) })
      dragBefore('q', 'p')
      expect(b.store.getSnapshot().sessionOrderByAccount[account])
        .toEqual(['b', 'a', 'q', 'p', 'kept-archive', 'c', 'missing-archive'])
      await waitFor(() => { expect(names()).toEqual(['q', 'p', 'b', 'a', 'c']) })
      b.view.unmount()

      const restored = mount({ useSessions: b.props.useSessions, useWorkspaces: b.props.useWorkspaces })
      expect(names()).toEqual(['q', 'p', 'b', 'a', 'c'])
      act(() => { restored.store.actions.setArchivedFilter('only') })
      await waitFor(() => { expect(names()).toEqual(['kept-archive', 'missing-archive']) })
    },
  )

  it('does not replace a saved flat order when the archived-only view is empty', () => {
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy('flat')
    preferences.actions.setSessionOrder(FLAT_SESSION_ORDER_KEY, ['c', 'a', 'b'], {})
    const b = mount({
      useSessions: hook(sessionState([summary('a', 3), summary('b', 2), summary('c', 1)])),
    })
    act(() => { b.store.actions.setArchivedFilter('only') })
    expect(rowControls()).toHaveLength(0)
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toEqual(['c', 'a', 'b'])
    act(() => { b.store.actions.setArchivedFilter('default') })
    expect(rowControls().map(row => row.querySelector('[class*="title"]')?.textContent))
      .toEqual(['c', 'a', 'b'])
  })

  it.each(['show', 'only'] as const)('opens an archived row in the %s filter', (filter) => {
    const open = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('gone', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['gone'])], [sid('gone')])),
      open,
    })
    act(() => { b.store.actions.setArchivedFilter(filter) })
    fireEvent.click(screen.getByText('gone'))
    expect(open).toHaveBeenCalledExactlyOnceWith(sid('gone'))
  })

  it('opens an archived search result', async () => {
    const open = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('gone', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['gone'])], [sid('gone')])),
      open,
    })
    act(() => { b.store.actions.setArchivedFilter('show') })
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    fireEvent.change(screen.getByPlaceholderText('会话、工作区或智能体'), { target: { value: 'gone' } })
    await act(async () => { await Promise.resolve() })
    fireEvent.click(rowControls(screen.getByRole('group', { name: '搜索结果' }))[0]!)
    expect(open).toHaveBeenCalledExactlyOnceWith(sid('gone'))
  })

  it('offers unarchive on archived search results only', async () => {
    const unarchiveSession = vi.fn(async () => {})
    mount({
      useSessions: hook(sessionState([summary('alive', 2), summary('gone', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alive', 'gone'])], [sid('gone')])),
      unarchiveSession,
    })
    pickFilter('全部会话（含已归档）')
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    fireEvent.change(screen.getByPlaceholderText('会话、工作区或智能体'), { target: { value: 'e' } })
    await act(async () => { await Promise.resolve() })
    const tree = screen.getByRole('group', { name: '搜索结果' })
    expect(within(tree).getByText('alive')).toBeTruthy()
    expect(within(tree).getByText('gone')).toBeTruthy()
    const unarchive = within(tree).getAllByRole('button', { name: '取消归档' })
    expect(unarchive).toHaveLength(1)
    fireEvent.click(unarchive[0]!)
    expect(unarchiveSession).toHaveBeenCalledWith(sid('gone'))
  })

  it('renders a fork child as a top-level row without a session twist', () => {
    const parent = summary('parent-s', 2)
    const child = { ...summary('child-s', 1), parentId: parent.id }
    mount({
      useSessions: hook(sessionState([parent, child])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['parent-s', 'child-s'])])),
    })
    expect(screen.getByText('child-s')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /展开|收起/ })).toBeNull()
    expect(screen.getByText('child-s').closest('[data-row-key]')?.getAttribute('draggable')).toBe('true')
  })

  it('closes the narrow drawer when a row opens, also when its page is already shown', () => {
    const dismissDrawer = vi.fn()
    const { props } = mount({
      dismissDrawer,
      useSessions: hook(sessionState([summary('Open one', Date.now())])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['Open one'])])),
    })
    fireEvent.click(screen.getByRole('button', { name: '新建会话 · alpha' }))
    expect(props.startSession).toHaveBeenCalledOnce()
    expect(dismissDrawer).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('Open one'))
    expect(props.open).toHaveBeenCalledExactlyOnceWith(sid('Open one'))
    expect(dismissDrawer).toHaveBeenCalledTimes(2)
  })

  it('expands the target group before starting a session from its ＋', () => {
    const startSession = vi.fn()
    createWorkspaceViewStore().create().actions.setGroupExpanded('alpha', false)
    const b = mount({
      useSessions: hook(sessionState([summary('alpha-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      startSession,
    })
    startSession.mockImplementation(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: true })
    })
    expect(screen.queryByText('alpha-s')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新建会话 · alpha' }))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: true })
    expect(screen.getByText('alpha-s')).toBeTruthy()
    expect(startSession).toHaveBeenCalledWith(wid('alpha'))
  })

  it('auto-expands the Ungrouped bucket for a loose current session; its header has no menu and its ＋ starts a Session without a Workspace', () => {
    const startSession = vi.fn()
    const startUnfiledSession = vi.fn()
    mount({
      useSessions: hook(sessionState([summary('loose', 1)], { main: sid('loose') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', [])])),
      startSession,
      startUnfiledSession,
    })
    // The loose session's group is UNGROUPED_KEY: expanded by the effect.
    expect(screen.getByText('loose')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '工作区“未分组”的操作' })).toBeNull()
    const header = screen.getByRole('button', { name: /^未分组/ }).closest<HTMLElement>('[data-row-key]')
    if (header === null) throw new Error('the ungrouped header has no row')
    fireEvent.click(within(header).getByRole('button', { name: '新建会话 · 未分组' }))
    expect(startUnfiledSession).toHaveBeenCalledOnce()
    expect(startSession).not.toHaveBeenCalled()
  })

  it('gives the ungrouped header no ＋ in a Space that would not list such a Session', () => {
    mount({
      useSessions: hook(sessionState([summary('loose', 1)], { main: sid('loose') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', [])])),
      useSpaceScope: hook({
        ...UNSCOPED_WORKSPACE_SPACE_SCOPE, activeSpaceId: 'other', primarySpaceId: 'primary',
        boundSessionIds: new Set([sid('loose')]),
      }),
    })
    const header = screen.getByRole('button', { name: /^未分组/ }).closest<HTMLElement>('[data-row-key]')
    if (header === null) throw new Error('the ungrouped header has no row')
    expect(within(header).queryByRole('button', { name: '新建会话 · 未分组' })).toBeNull()
  })

  it('keeps an already-expanded group when the selection moves within it', () => {
    const first = sessionState([summary('a', 2), summary('b', 1)], { main: sid('a') })
    const b = mount({
      useSessions: hook(first),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['a', 'b'])])),
    })
    expect(screen.getByText('a')).toBeTruthy()
    // Selection hop inside the same group: the effect re-runs and leaves the
    // expansion list unchanged (no duplicate key, group still open).
    rerender(b, { useSessions: hook({ ...first, main: sid('b') }) })
    expect(screen.getByText('b')).toBeTruthy()
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('b')).toBeNull()
  })

  it('lists no Session before its first message in the tree, the flat list, or search', () => {
    const currentBlank = summary('alpha-blank', 9, { blank: true })
    const staleBlank = summary('beta-blank', 8, { blank: true })
    const existing = summary('alpha-real', 5)
    const sessions = sessionState([currentBlank, staleBlank, existing], { main: currentBlank.id })
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([
        workspace('alpha', ['alpha-blank', 'alpha-real']), workspace('beta', ['beta-blank']),
      ])),
    })
    const listed = () => rowControls().filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.querySelector('[class*="title"]')?.textContent)
    expect(listed()).toEqual(['alpha-real'])
    act(() => { b.store.actions.setGroupBy('flat') })
    expect(listed()).toEqual(['alpha-real'])
    fireEvent.change(screen.getByPlaceholderText('会话、工作区或智能体'), { target: { value: 'blank' } })
    expect(rowControls()).toHaveLength(0)
  })

  it('shows local metadata matches immediately, then clears back to the grouped tree', async () => {
    vi.useFakeTimers()
    try {
      const sessions = sessionState([
        summary('needle-row', 2, { displayTitle: 'Needle row' }),
        summary('other-row', 1, { displayTitle: 'Other row' }),
      ])
      mount({
        useSessions: hook(sessions),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['needle-row', 'other-row'])])),
      })
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      const input = screen.getByPlaceholderText<HTMLInputElement>('会话、工作区或智能体')
      fireEvent.change(input, { target: { value: 'needle' } })
      const resultTree = screen.getByRole('group', { name: '搜索结果' })
      expect(screen.getByText('Needle row')).toBeTruthy()
      expect(screen.queryByText('Other row')).toBeNull()
      const status = screen.getByRole('status')
      expect(status.getAttribute('aria-label')).toBe('正在搜索工作会话历史…')
      // Local matches already show, so only one skeleton row trails them.
      expect(status.childElementCount).toBe(1)
      expect(resultTree.contains(status)).toBe(false)

      fireEvent.change(input, { target: { value: 'zzz' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('无匹配工作会话')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
      expect(input.value).toBe('')
      expect(screen.getByRole('group', { name: '工作会话' })).toBeTruthy()
      // Clicking the field row focuses the input (wide mode).
      fireEvent.click(input.parentElement as HTMLElement)
      expect(document.activeElement).toBe(input)
    } finally {
      vi.useRealTimers()
    }
  })

  it('collapses an empty search on outside click but keeps a non-empty query expanded', () => {
    mount()
    const search = screen.getByRole('button', { name: '搜索会话' })
    fireEvent.click(search)
    expect(search.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(document.body)
    expect(search.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(search)
    const input = screen.getByPlaceholderText<HTMLInputElement>('会话、工作区或智能体')
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.click(document.body)
    expect(search.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(search)
    fireEvent.change(input, { target: { value: 'kept' } })
    fireEvent.click(document.body)
    expect(search.getAttribute('aria-expanded')).toBe('true')
    expect(input.value).toBe('kept')
  })

  it('opens a Host content hit, exits search, and reveals its hidden grouped row', async () => {
    createWorkspaceViewStore().create().actions.setGroupBy('workspace-tree')
    createWorkspaceViewStore().create().actions.setGroupExpanded('root', false)
    vi.useFakeTimers()
    try {
      const open = vi.fn()
      const searchSessions = vi.fn(async () => ({
        items: [{ sessionId: sid('body-hit'), snippet: '…the waterfall token appears here…' }],
        hasMore: true,
        incomplete: true as const,
      }))
      const b = mount({
        useSessions: hook(sessionState([
          summary('newest-1', 6),
          summary('newest-2', 5),
          summary('newest-3', 4),
          summary('newest-4', 3),
          summary('newest-5', 2),
          summary('body-hit', 1, { displayTitle: 'Research notes' }),
        ])),
        useWorkspaces: hook(workspaceState([
          { ...workspace('root', []), path: '/projects' },
          workspace('research', [
            'newest-1', 'newest-2', 'newest-3', 'newest-4', 'newest-5', 'body-hit',
          ], 'Research Workspace'),
        ])),
        open,
        searchSessions,
      })
      const input = screen.getByPlaceholderText<HTMLInputElement>('会话、工作区或智能体')
      fireEvent.change(input, { target: { value: 'waterfall token' } })
      expect(screen.getByRole('status', { name: '正在搜索工作会话历史…' })).toBeTruthy()
      expect(screen.queryByText('Research notes')).toBeNull()

      await act(async () => { await vi.advanceTimersByTimeAsync(250) })

      expect(searchSessions).toHaveBeenCalledWith('waterfall token', expect.any(AbortSignal))
      expect(screen.getByText('Research notes')).toBeTruthy()
      expect(screen.getByText('Research Workspace')).toBeTruthy()
      expect(screen.getByText('…the waterfall token appears here…')).toBeTruthy()
      expect(screen.getByText('仅显示前 20 条结果，请缩小搜索范围。')).toBeTruthy()
      expect(screen.getByText('有些会话无法读取，搜索结果可能不完整。')).toBeTruthy()
      fireEvent.click(rowControl())
      expect(open).toHaveBeenCalledWith(sid('body-hit'))
      expect(input.value).toBe('')
      expect(screen.queryByRole('group', { name: '搜索结果' })).toBeNull()
      expect(screen.getByRole('group', { name: '工作会话' })).toBeTruthy()
      expect(b.store.getSnapshot().groupExpansion).toEqual({ root: true })
      expect(b.view.container.querySelector('[data-row-key="workspace:research"] > [role="button"]')?.getAttribute('aria-expanded')).toBe('true')
      const targetRow = screen.getByText('Research notes').closest('[data-row-key]')
      expect(targetRow).toBeTruthy()
      expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
      expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows an empty Session list instead of endless loading in a window without an open Space', () => {
    const waiting = {
      useSessions: hook({ ...sessionState([]), phase: 'pending' as const }),
      useWorkspaces: hook({ ...workspaceState([]), phase: 'pending' as const, state: 'loading' as const }),
    }
    const b = mount(waiting)
    expect(screen.getByRole('status', { name: zh['manager.loading'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['workspace.add'] })).toBeTruthy()
    rerender(b, { ...waiting, useUnbound: hook(true) })
    expect(screen.queryByRole('status', { name: zh['manager.loading'] })).toBeNull()
    expect(screen.queryByRole('button', { name: zh['workspace.add'] })).toBeNull()
    expect(screen.getByText(zh['empty.none'])).toBeTruthy()
  })

  it('waits for authoritative Workspace membership before revealing a grouped search result', async () => {
    const sessions = sessionState([
      summary('newest-1', 6),
      summary('newest-2', 5),
      summary('newest-3', 4),
      summary('newest-4', 3),
      summary('newest-5', 2),
      summary('target', 1, { displayTitle: 'Needle session' }),
    ])
    const pending = { ...workspaceState([]), phase: 'pending' as const, state: 'loading' as const }
    const b = mount({ useSessions: hook(sessions), useWorkspaces: hook(pending) })
    act(() => { b.store.actions.setGroupExpanded('research', false) })
    const input = screen.getByPlaceholderText<HTMLInputElement>('会话、工作区或智能体')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(rowControl())

    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(b.store.getSnapshot().groupExpansion).toEqual({ research: false })

    rerender(b, {
      useWorkspaces: hook(workspaceState([workspace('research', [
        'newest-1', 'newest-2', 'newest-3', 'newest-4', 'newest-5', 'target',
      ])])),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({ research: true })
      expect(screen.getByText('Needle session')).toBeTruthy()
    })
    const targetRow = screen.getByText('Needle session').closest('[data-row-key]')
    expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()
  })

  it('waits for the reconnect baseline before resolving reveal membership', async () => {
    const sessions = sessionState([
      summary('newest-1', 6),
      summary('newest-2', 5),
      summary('newest-3', 4),
      summary('newest-4', 3),
      summary('newest-5', 2),
      summary('target', 1, { displayTitle: 'Needle session' }),
    ])
    const reconnecting = {
      ...workspaceState([workspace('stale', [...sessions.ids])]),
      state: 'loading' as const,
    }
    const b = mount({ useSessions: hook(sessions), useWorkspaces: hook(reconnecting) })
    act(() => { b.store.actions.setGroupExpanded('current', false) })
    const input = screen.getByPlaceholderText<HTMLInputElement>('会话、工作区或智能体')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(rowControl())

    expect(b.store.getSnapshot().groupExpansion).toEqual({ current: false })
    expect(scrollIntoView).not.toHaveBeenCalled()

    rerender(b, {
      useWorkspaces: hook(workspaceState([workspace('current', [...sessions.ids])])),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({ current: true })
      expect(screen.getByText('Needle session')).toBeTruthy()
    })
    const targetRow = screen.getByText('Needle session').closest('[data-row-key]')
    expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    expect(b.store.getSnapshot().groupExpansion).not.toHaveProperty('stale')
  })

  it('raises the watermark to a search result beyond the initial five rows', () => {
    const items = Array.from({ length: 17 }, (_, index) => summary(`session-${index + 1}`, 17 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    const input = screen.getByPlaceholderText<HTMLInputElement>('会话、工作区或智能体')
    fireEvent.change(input, { target: { value: 'session-11' } })
    const result = rowControl()
    result.focus()
    fireEvent.keyDown(result, { key: 'Enter' })

    expect(b.props.open).toHaveBeenCalledWith(sid('session-11'))
    expect(input.value).toBe('')
    expect(screen.getByText('session-11')).toBeTruthy()
    expect(screen.queryByText('session-12')).toBeNull()
    expect(scrollIntoView.mock.instances.at(-1)).toBe(screen.getByText('session-11').closest('[data-row-key]'))
    fireEvent.click(screen.getByRole('button', { name: '展开其余 6 个会话' }))
    expect(screen.getByText('session-16')).toBeTruthy()
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 12 个会话' })).toBeTruthy()
  })

  it('reveals a search result beyond the automatic 50-row limit', () => {
    const items = Array.from({ length: 60 }, (_, index) => summary(`session-${index + 1}`, 60 - index))
    mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.change(screen.getByPlaceholderText('会话、工作区或智能体'), { target: { value: 'session-58' } })
    fireEvent.click(rowControl())
    expect(screen.getByText('session-58')).toBeTruthy()
    expect(screen.queryByText('session-59')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('keeps the bounded group projection when the revealed result is already within it', () => {
    const sessions = sessionState([
      summary('target', 6, { displayTitle: 'Needle session' }),
      summary('second', 5),
      summary('third', 4),
      summary('fourth', 3),
      summary('fifth', 2),
      summary('hidden', 1),
    ])
    mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('research', [...sessions.ids])])),
    })
    const input = screen.getByPlaceholderText<HTMLInputElement>('会话、工作区或智能体')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(rowControl())

    expect(screen.getByText('Needle session')).toBeTruthy()
    expect(screen.queryByText('hidden')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 1 个会话' })).toBeTruthy()
    expect(scrollIntoView).toHaveBeenCalledOnce()
  })

  it('cancels a pending row reveal when a new search begins', () => {
    const sessions = sessionState([summary('target', 1, { displayTitle: 'Needle session' })])
    const pending = { ...workspaceState([]), phase: 'pending' as const, state: 'loading' as const }
    const b = mount({ useSessions: hook(sessions), useWorkspaces: hook(pending) })
    const input = screen.getByPlaceholderText<HTMLInputElement>('会话、工作区或智能体')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(rowControl())

    fireEvent.change(input, { target: { value: 'another query' } })
    fireEvent.change(input, { target: { value: '' } })
    rerender(b, { useWorkspaces: hook(workspaceState([workspace('research', ['target'])])) })

    expect(b.store.getSnapshot().groupExpansion).toEqual({})
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('returns search navigation to the flat list and scrolls to the selected row', () => {
    const open = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([
        summary('target', 2, { displayTitle: 'Needle session' }),
        summary('other', 1),
      ])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['target', 'other'])])),
      open,
    })
    pickArrange('最近活动')
    const input = screen.getByPlaceholderText<HTMLInputElement>('会话、工作区或智能体')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(rowControl())

    expect(open).toHaveBeenCalledWith(sid('target'))
    expect(input.value).toBe('')
    expect(screen.queryByRole('group', { name: '搜索结果' })).toBeNull()
    const targetRow = screen.getByText('Needle session').closest('[data-row-key]')
    expect(targetRow).toBeTruthy()
    expect(screen.queryByText('alpha')).toBeNull()
    expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    expect(b.store.getSnapshot().groupExpansion).toEqual({})
  })

  it('bounds programmatic search input to a schema-valid request without splitting an astral character', async () => {
    vi.useFakeTimers()
    try {
      const searchSessions = vi.fn(async () => ({ items: [], hasMore: false }))
      mount({ searchSessions })
      const input = screen.getByPlaceholderText<HTMLInputElement>('会话、工作区或智能体')
      expect(input.maxLength).toBe(500)
      fireEvent.change(input, { target: { value: 'y'.repeat(501) } })
      expect(input.value).toBe('y'.repeat(500))
      const expected = `prefix${'x'.repeat(493)}`
      fireEvent.change(input, {
        target: { value: `prefix\0${'x'.repeat(493)}😀tail` },
      })

      expect(input.value).toBe(expected)
      expect(input.value.length).toBe(499)
      expect(input.value).not.toContain('\0')
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(searchSessions).toHaveBeenCalledOnce()
      expect(searchSessions).toHaveBeenCalledWith(expected, expect.any(AbortSignal))
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps local matches without a warning when Host search fails', async () => {
    vi.useFakeTimers()
    try {
      const searchSessions = vi.fn(async () => { throw new Error('index unavailable') })
      mount({
        useSessions: hook(sessionState([
          summary('local-hit', 1, { displayTitle: 'Needle title' }),
        ])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['local-hit'])])),
        searchSessions,
      })
      fireEvent.change(screen.getByPlaceholderText('会话、工作区或智能体'), {
        target: { value: 'needle' },
      })
      expect(screen.getByText('Needle title')).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('Needle title')).toBeTruthy()
      expect(screen.queryByText('内容搜索暂不可用，仅显示名称匹配。')).toBeNull()
      expect(screen.queryByText('无匹配工作会话')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts a superseded request and ignores its stale result', async () => {
    vi.useFakeTimers()
    try {
      let resolveFirst!: (value: {
        items: { sessionId: SessionId; snippet: string }[]
        hasMore: boolean
      }) => void
      const first = new Promise<{
        items: { sessionId: SessionId; snippet: string }[]
        hasMore: boolean
      }>((resolve) => { resolveFirst = resolve })
      const searchSessions = vi.fn((query: string, _signal: AbortSignal) => query === 'first'
        ? first
        : Promise.resolve({
          items: [{ sessionId: sid('second-hit'), snippet: 'second excerpt' }],
          hasMore: false,
        }))
      mount({
        useSessions: hook(sessionState([
          summary('first-hit', 2, { displayTitle: 'Old result' }),
          summary('second-hit', 1, { displayTitle: 'Fresh result' }),
        ])),
        searchSessions,
      })
      const input = screen.getByPlaceholderText('会话、工作区或智能体')
      fireEvent.change(input, { target: { value: 'first' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      const firstSignal = searchSessions.mock.calls[0]?.[1] as AbortSignal
      expect(firstSignal.aborted).toBe(false)

      fireEvent.change(input, { target: { value: 'second' } })
      expect(firstSignal.aborted).toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('Fresh result')).toBeTruthy()

      await act(async () => {
        resolveFirst({
          items: [{ sessionId: sid('first-hit'), snippet: 'stale excerpt' }],
          hasMore: false,
        })
        await Promise.resolve()
      })
      expect(screen.queryByText('Old result')).toBeNull()
      expect(screen.getByText('Fresh result')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a rejected request after it has been superseded', async () => {
    vi.useFakeTimers()
    try {
      let rejectFirst!: (reason: Error) => void
      const first = new Promise<never>((_resolve, reject) => { rejectFirst = reject })
      const searchSessions = vi.fn((query: string) => query === 'first'
        ? first
        : Promise.resolve({ items: [], hasMore: false }))
      mount({ searchSessions })
      const input = screen.getByPlaceholderText('会话、工作区或智能体')
      fireEvent.change(input, { target: { value: 'first' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })

      fireEvent.change(input, { target: { value: 'second' } })
      await act(async () => {
        rejectFirst(new Error('stale failure'))
        await Promise.resolve()
      })
      expect(screen.queryByText('内容搜索暂不可用，仅显示名称匹配。')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the no-sessions empty state in both modes and resolves an empty search', async () => {
    vi.useFakeTimers()
    try {
      const b = mount()
      expect(screen.getByText('暂无工作会话')).toBeTruthy()
      b.store.actions.setGroupBy('flat')
      rerender(b, {})
      expect(screen.getByText('暂无工作会话')).toBeTruthy()
      fireEvent.change(screen.getByPlaceholderText('会话、工作区或智能体'), { target: { value: 'x' } })
      // No matches yet, so the empty list shows two skeleton rows.
      expect(screen.getByRole('status', { name: '正在搜索工作会话历史…' }).childElementCount).toBe(2)
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('无匹配工作会话')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('rail state renders icon controls that request expansion', () => {
    vi.useFakeTimers()
    try {
      const expandSidebar = vi.fn()
      const b = mount({ wide: false, expandSidebar })
      // No wide chrome in rail state.
      expect(screen.queryByText('工作区')).toBeNull()
      expect(screen.queryByPlaceholderText('会话、工作区或智能体')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      expect(expandSidebar).toHaveBeenCalledTimes(1)
      // The wide flip mounts the input and focuses it after the slide.
      rerender(b, { wide: true })
      const input = screen.getByPlaceholderText('会话、工作区或智能体')
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(input)
      // A sidebar that is fading out is still wide, so the search asks for the expansion there too.
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      expect(expandSidebar).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the rail-opened search expanded when the initiating click reaches document', () => {
    vi.useFakeTimers()
    try {
      const b = mount({ wide: false })
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      rerender(b, { wide: true })
      // In the browser the rail click keeps bubbling to document after the
      // wide flip mounted the outside-click listener, with the unmounted rail
      // button as its target — outside searchRoot. It must not dismiss the
      // search it just opened.
      fireEvent.click(document.body)
      expect(screen.getByRole('button', { name: '搜索会话' }).getAttribute('aria-expanded')).toBe('true')
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(screen.getByPlaceholderText('会话、工作区或智能体'))
      // The gesture has settled: outside clicks dismiss the search again.
      fireEvent.click(document.body)
      expect(screen.getByRole('button', { name: '搜索会话' }).getAttribute('aria-expanded')).toBe('false')
    } finally {
      vi.useRealTimers()
    }
  })

  it('rail add-workspace raises the directory flow in place, with no menu and no expansion', () => {
    const expandSidebar = vi.fn()
    mount({ wide: false, expandSidebar, useWorkspaces: hook(workspaceState([workspace('alpha', [])])) })
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    expect(expandSidebar).not.toHaveBeenCalled()
    // Adding is the header's only action, so the gesture IS that action: no
    // one-row popover, and existing workspaces stay in the tree below.
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'alpha' })).toBeNull()
    expect(screen.getByTestId('directory-flow')).toBeTruthy()
  })

  it.each([
    // The key is used up: around a narrow sidebar's dialog it would close the whole sidebar.
    ['Escape', () => { expect(fireEvent.keyDown(screen.getByPlaceholderText(zh['search.placeholder']), { key: 'Escape' })).toBe(false) }],
    ['the clear button', () => { fireEvent.click(screen.getByRole('button', { name: zh['search.clear'] })) }],
  ] as const)('clears the search on %s and leaves the keyboard on the button that opens it again', (_name, close) => {
    mount()
    const button = screen.getByRole('button', { name: zh['search.sessions.aria'] })
    fireEvent.click(button)
    const input = screen.getByPlaceholderText<HTMLInputElement>(zh['search.placeholder'])
    fireEvent.change(input, { target: { value: 'alpha' } })
    close()
    expect(input.value).toBe('')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button)
  })

  it('opens a search that was requested before the list was mounted, once', () => {
    const controls = createWorkspaceShortcutControls()
    controls.search()
    const overrides = { useWorkspaceShortcuts: bindSnapshotSelector(controls.state), searchOpened: controls.searchOpened }
    mount(overrides)
    expect(screen.getByRole('button', { name: zh['search.sessions.aria'] }).getAttribute('aria-expanded')).toBe('true')
    cleanup()
    mount(overrides)
    expect(screen.getByRole('button', { name: zh['search.sessions.aria'] }).getAttribute('aria-expanded')).toBe('false')
  })

  it('shows the search button binding only while the shortcut opens workspace search', () => {
    const b = mount({ useShortcuts: select => select([{
      id: 'session.search' as ShortcutCommandId, label: zh['search.sessions.aria'], aliases: [],
      keys: ['⌘', 'K'], aria: 'Meta+K', binding: { code: 'KeyK', modifiers: ['meta'] },
      modified: false, conflicts: [], issue: null,
    }]) })
    const button = screen.getByRole('button', { name: zh['search.sessions.aria'] })
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Meta+K')
    let dispose = (): void => {}
    const launch = vi.fn()
    act(() => { dispose = b.controls.registerSearchLauncher(launch) })
    expect(button.hasAttribute('aria-keyshortcuts')).toBe(false)
    fireEvent.click(button)
    expect(launch).not.toHaveBeenCalled()
    expect(button.getAttribute('aria-expanded')).toBe('true')
    act(dispose)
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Meta+K')
  })

  it('hides the add button when no directory-flow occupant is composed', () => {
    mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [])])),
      useDirectoryFlow: bindSnapshotSelector({ getSnapshot: () => false, subscribe: () => () => {} }),
    })
    // Nothing to add with, so the header offers no dead button.
    expect(screen.queryByRole('button', { name: '添加工作区' })).toBeNull()
    expect(screen.getByText('alpha')).toBeTruthy()
  })

  it('uses the full expanded Workspace section when resolving a Workspace drop half', () => {
    const insertWorkspaceBefore = vi.fn(async () => {})
    const sessions = sessionState(Array.from({ length: 5 }, (_, index) => summary(`beta-${index}`, index)))
    mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([
        workspace('alpha', []),
        workspace('beta', sessions.ids),
        workspace('tail', []),
      ])),
      insertWorkspaceBefore,
    })
    const source = screen.getByText('tail').closest('[data-row-key]') as HTMLElement
    let targetSection = screen.getByText('beta').closest('[data-row-key]')?.parentElement as HTMLElement
    while (targetSection.parentElement?.getAttribute('aria-label') !== '工作会话') {
      targetSection = targetSection.parentElement as HTMLElement
    }
    targetSection.getBoundingClientRect = () => ({
      top: 100, bottom: 300, left: 0, right: 200, width: 200, height: 200, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    // y=190 is below the header row but still in the top half of the whole
    // expanded section, so the target is before beta rather than after it.
    fireDrag(targetSection, 'drop', 190)
    expect(insertWorkspaceBefore).toHaveBeenCalledWith(wid('tail'), wid('beta'))
  })

  it('draws the first Workspace insertion boundary on the scroll container', () => {
    mount({
      useWorkspaces: hook(workspaceState([
        workspace('alpha', []),
        workspace('beta', []),
      ])),
    })
    const source = screen.getByText('beta').closest('[data-row-key]') as HTMLElement
    let firstSection = screen.getByText('alpha').closest('[data-row-key]')?.parentElement as HTMLElement
    while (firstSection.parentElement?.getAttribute('aria-label') !== '工作会话') {
      firstSection = firstSection.parentElement as HTMLElement
    }
    firstSection.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(firstSection, 'dragOver', 105)
    expect(firstSection.parentElement?.className).toContain('listTopDropActive')
    const marker = firstSection.parentElement?.previousElementSibling
    expect(marker?.className).toContain('listTopDropIndicator')
  })

  it('accepts a document-level drop and commits the last Workspace marker on drag end', () => {
    const insertWorkspaceBefore = vi.fn(async () => {})
    mount({
      useWorkspaces: hook(workspaceState([
        workspace('alpha', []),
        workspace('beta', []),
        workspace('tail', []),
      ])),
      insertWorkspaceBefore,
    })
    const source = screen.getByText('tail').closest('[data-row-key]') as HTMLElement
    let target = screen.getByText('beta').closest('[data-row-key]')?.parentElement as HTMLElement
    while (target.parentElement?.getAttribute('aria-label') !== '工作会话') {
      target = target.parentElement as HTMLElement
    }
    target.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(target, 'dragOver', 105)
    const outsideDrop = createEvent.drop(document.body)
    Object.defineProperty(outsideDrop, 'dataTransfer', { value: dragData() })
    fireEvent(document.body, outsideDrop)
    expect(outsideDrop.defaultPrevented).toBe(true)
    fireEvent.dragEnd(source)
    expect(insertWorkspaceBefore).toHaveBeenCalledWith(wid('tail'), wid('beta'))
  })

  it('persists a grouped drag locally and skips no-op drops', () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three'])])),
    })
    const rows = rowControls().slice(1).map(row => row.parentElement) // drop the group header
    const [one, , three] = rows as [HTMLElement, HTMLElement, HTMLElement]
    three.getBoundingClientRect = () => ({
      top: 200, bottom: 234, left: 0, right: 200, width: 200, height: 34, x: 0, y: 200, toJSON: () => ({}),
    })
    const dataTransfer = dragData()
    fireEvent.dragStart(one, { dataTransfer })
    // Drop on the top half of "three": insert one before three.
    fireDrag(three, 'dragOver', 205)
    fireDrag(three, 'drop', 205)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one', 'three'])

    // Dropping right back onto its own position is a no-op — top half
    // (anchor = itself) and bottom half (anchor = the next root) alike.
    fireEvent.dragStart(one, { dataTransfer })
    one.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one', 'three'])
    fireEvent.dragStart(one, { dataTransfer })
    fireDrag(one, 'drop', 130)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one', 'three'])
  })

  it('drags a pinned row by moving its position in the complete Session sequence', () => {
    const sessions = sessionState([
      summary('one', 4), summary('two', 3), summary('three', 2), summary('four', 1),
    ])
    createWorkspaceViewStore().create().actions.setSessionOrder('alpha', ['three', 'one', 'four', 'two'], {})
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState(
        [workspace('alpha', ['one', 'two', 'three', 'four'])], [], [sid('one'), sid('two')],
      )),
    })
    expect(rowControls().slice(1).map(row => row.textContent)).toEqual([
      expect.stringContaining('one'), expect.stringContaining('two'),
      expect.stringContaining('three'), expect.stringContaining('four'),
    ])
    const one = screen.getByText('one').closest('[data-row-key]') as HTMLElement
    const two = screen.getByText('two').closest('[data-row-key]') as HTMLElement
    one.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(two, { dataTransfer: dragData() })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['three', 'two', 'one', 'four'])
    expect(rowControls().slice(1).map(row => row.textContent)).toEqual([
      expect.stringContaining('two'), expect.stringContaining('one'),
      expect.stringContaining('three'), expect.stringContaining('four'),
    ])

    // Dropping the trailing pinned row after the leading one restates the
    // current block: a no-op that writes nothing.
    const oneAgain = screen.getByText('one').closest('[data-row-key]') as HTMLElement
    const twoAgain = screen.getByText('two').closest('[data-row-key]') as HTMLElement
    twoAgain.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(oneAgain, { dataTransfer: dragData() })
    fireDrag(twoAgain, 'drop', 130)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['three', 'two', 'one', 'four'])
  })

  it('keeps pinned and unpinned rows in separate drag domains', () => {
    const sessions = sessionState([summary('one', 2), summary('two', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])], [], [sid('one')])),
    })
    const one = screen.getByText('one').closest('[data-row-key]') as HTMLElement
    const two = screen.getByText('two').closest('[data-row-key]') as HTMLElement
    for (const row of [one, two]) {
      row.getBoundingClientRect = () => ({
        top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
      })
    }
    const before = b.store.getSnapshot().sessionOrderByAccount.alpha

    // A pinned source ignores unpinned targets…
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(two, 'dragOver', 105)
    fireDrag(two, 'drop', 105)
    fireEvent.dragEnd(one)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(before)

    // …and an unpinned source ignores pinned targets.
    fireEvent.dragStart(two, { dataTransfer: dragData() })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    fireEvent.dragEnd(two)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(before)
  })

  it('ignores a pinned drop whose pin state moved in flight', () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState(
        [workspace('alpha', ['one', 'two', 'three'])], [], [sid('one'), sid('two')],
      )),
    })
    const before = b.store.getSnapshot().sessionOrderByAccount.alpha
    const markTarget = (): HTMLElement => {
      const two = screen.getByText('two').closest('[data-row-key]') as HTMLElement
      two.getBoundingClientRect = () => ({
        top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
      })
      return two
    }

    // The target unpins in flight: its id left the pinned block.
    let one = screen.getByText('one').closest('[data-row-key]') as HTMLElement
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(markTarget(), 'dragOver', 105)
    rerender(b, {
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three'])], [], [sid('one')])),
    })
    fireEvent.dragEnd(screen.getByText('one').closest('[data-row-key]') as HTMLElement)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(before)

    // The source unpins in flight.
    rerender(b, {
      useWorkspaces: hook(workspaceState(
        [workspace('alpha', ['one', 'two', 'three'])], [], [sid('one'), sid('two')],
      )),
    })
    one = screen.getByText('one').closest('[data-row-key]') as HTMLElement
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(markTarget(), 'dragOver', 105)
    rerender(b, {
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three'])], [], [sid('two')])),
    })
    fireEvent.dragEnd(screen.getByText('one').closest('[data-row-key]') as HTMLElement)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(before)
  })

  it('drags pinned rows within the flat pinned block and keeps cross-block targets inert', () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([], [], [sid('one'), sid('two')])),
    })
    pickArrange('最近活动')
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toBeUndefined()
    const one = screen.getByText('one').closest('[data-row-key]') as HTMLElement
    const two = screen.getByText('two').closest('[data-row-key]') as HTMLElement
    for (const row of [one, two]) {
      row.getBoundingClientRect = () => ({
        top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
      })
    }
    fireEvent.dragStart(two, { dataTransfer: dragData() })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY])
      .toEqual(['two', 'one', 'three'])

    // An unpinned source ignores pinned targets.
    const three = screen.getByText('three').closest('[data-row-key]') as HTMLElement
    fireEvent.dragStart(three, { dataTransfer: dragData() })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    fireEvent.dragEnd(three)
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY])
      .toEqual(['two', 'one', 'three'])
  })

  it('persists Ungrouped drag order in both modes', async () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([])),
    })

    const dragAfter = (sourceTitle: string, targetTitle: string): void => {
      const source = screen.getByText(sourceTitle).closest('[data-row-key]') as HTMLElement
      const target = screen.getByText(targetTitle).closest('[data-row-key]') as HTMLElement
      target.getBoundingClientRect = () => ({
        top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
      })
      fireEvent.dragStart(source, { dataTransfer: dragData() })
      fireDrag(target, 'drop', 180)
    }

    dragAfter('one', 'three')
    expect(b.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['two', 'three', 'one'])
    dragAfter('two', 'one')
    expect(b.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['three', 'one', 'two'])

    pickArrange('手动排序')
    await waitFor(() => {
      expect(rowControls().slice(1).map(row => row.textContent)).toEqual([
        expect.stringContaining('one'), expect.stringContaining('two'), expect.stringContaining('three'),
      ])
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    })
    dragAfter('one', 'three')
    expect(b.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['two', 'three', 'one'])

    b.view.unmount()
    const restored = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([])),
    })
    expect(restored.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['two', 'three', 'one'])
    expect(rowControls().slice(1).map(row => row.textContent)).toEqual([
      expect.stringContaining('two'),
      expect.stringContaining('three'),
      expect.stringContaining('one'),
    ])
  })

  it('ignores a drag whose source left the group in flight', () => {
    const sessions = sessionState([summary('one', 2), summary('two', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    const one = screen.getByText('one').closest('[data-row-key]') as HTMLElement
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    // The host dropped "one" from the workspace account while the drag is in
    // flight: the source index is gone but the drop still resolves its anchor.
    rerender(b, { useWorkspaces: hook(workspaceState([workspace('alpha', ['two'])])) })
    const two = screen.getByText('two').closest('[data-row-key]') as HTMLElement
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireDrag(two, 'drop', 155)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toBeUndefined()
  })

  it('drag end without a drop clears markers; bottom-half drop appends past the last row', () => {
    const sessions = sessionState([summary('one', 2), summary('two', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    const [one, two] = rowControls().slice(1) as [HTMLElement, HTMLElement]
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    const dataTransfer = dragData()
    fireEvent.dragStart(one, { dataTransfer })
    fireEvent.dragEnd(one)
    // The drag ended: rows no longer accept drops.
    fireDrag(two, 'drop', 180)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toBeUndefined()

    // Bottom half of the last row: append (anchor omitted).
    fireEvent.dragStart(one, { dataTransfer })
    fireDrag(two, 'dragOver', 180)
    fireDrag(two, 'drop', 180)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])
  })

  it('accepts a document-level drop and commits the last Session marker on drag end', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('one', 2), summary('two', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    const [one, two] = rowControls().slice(1) as [HTMLElement, HTMLElement]
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(two, 'dragOver', 180)
    const outsideDrop = createEvent.drop(document.body)
    Object.defineProperty(outsideDrop, 'dataTransfer', { value: dragData() })
    fireEvent(document.body, outsideDrop)
    expect(outsideDrop.defaultPrevented).toBe(true)
    fireEvent.dragEnd(one)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])
  })

  it('labels an unrenamed default Workspace in the reader’s language and every other title verbatim', () => {
    const renameWorkspace = vi.fn(async () => {})
    mount({
      useWorkspaces: hook(workspaceState([
        workspace('alpha', [], 'default-workspace'),
        workspace('beta', [], 'default-workspace backup'),
      ])),
      renameWorkspace,
    })
    expect(screen.getByRole('button', { name: '工作区“默认工作区”的操作' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '工作区“default-workspace backup”的操作' })).toBeTruthy()
    // The dialog edits the text on screen, and the stored title — not that
    // text — decides whether confirming saves. So confirming the untouched
    // prefill pins the localized name and the row stops following the language.
    fireEvent.click(screen.getByRole('button', { name: '工作区“默认工作区”的操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    expect(screen.getByLabelText<HTMLInputElement>('工作区名称').value).toBe('默认工作区')
    expect(screen.queryByRole('alert')).toBeNull()
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '重命名' })
    expect(confirm.disabled).toBe(false)
    fireEvent.click(confirm)
    expect(renameWorkspace).toHaveBeenCalledWith(wid('alpha'), '默认工作区')
  })

  it('renames a workspace through the row menu dialog', async () => {
    let resolveRename!: () => void
    const renameWorkspace = vi.fn(() => new Promise<void>((resolve) => { resolveRename = resolve }))
    mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha'), workspace('beta', [], 'Beta')])),
      renameWorkspace,
    })
    fireEvent.click(screen.getByRole('button', { name: '工作区“Alpha”的操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const input = screen.getByLabelText<HTMLInputElement>('工作区名称')
    expect(input.value).toBe('Alpha')
    // Unchanged and blank names stay blocked.
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '重命名' }).disabled).toBe(true)
    fireEvent.change(input, { target: { value: '   ' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '重命名' }).disabled).toBe(true)
    // A duplicate of another workspace's title shows the inline conflict.
    fireEvent.change(input, { target: { value: ' Beta ' } })
    expect(screen.getByRole('alert').textContent).toBe('已存在名为“Beta”的工作区。')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '重命名' }).disabled).toBe(true)
    fireEvent.change(input, { target: { value: 'Gamma' } })
    fireEvent.click(screen.getByRole('button', { name: '重命名' }))
    expect(renameWorkspace).toHaveBeenCalledWith(wid('alpha'), 'Gamma')
    // While renaming: input disabled, close blocked, Enter ignored.
    expect(input.disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    await act(async () => { resolveRename() })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('rename via Enter, failure surfaces the error, Cancel closes', async () => {
    const renameWorkspace = vi.fn(async () => { throw new Error('rename conflict') })
    mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha')])),
      renameWorkspace,
    })
    fireEvent.click(screen.getByRole('button', { name: '工作区“Alpha”的操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const input = screen.getByLabelText<HTMLInputElement>('工作区名称')
    // Enter with a blocked draft (unchanged) does nothing.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(renameWorkspace).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'Renamed' } })
    fireEvent.keyDown(input, { key: 'a' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(renameWorkspace).toHaveBeenCalledWith(wid('alpha'), 'Renamed')
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['rename.workspace.failed']) })
    // The dialog stays for retry; typing clears the error; Cancel closes.
    fireEvent.change(input, { target: { value: 'Renamed2' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('reports non-Error rename failures as text', async () => {
    const renameWorkspace = vi.fn(async () => { throw 'denied' })
    mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha')])),
      renameWorkspace,
    })
    fireEvent.click(screen.getByRole('button', { name: '工作区“Alpha”的操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    fireEvent.change(screen.getByLabelText('工作区名称'), { target: { value: 'Other' } })
    fireEvent.click(screen.getByRole('button', { name: '重命名' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['rename.workspace.failed']) })
  })

  it('confirms Workspace deletion, explains retention, and blocks duplicate submission', async () => {
    let resolveDelete!: () => void
    const deleteWorkspace = vi.fn(() => new Promise<void>((resolve) => { resolveDelete = resolve }))
    const browser = mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', ['session'], 'Alpha')])),
      deleteWorkspace,
    })
    fireEvent.click(screen.getByRole('button', { name: '工作区“Alpha”的操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '删除工作区' }))
    const dialog = screen.getByRole('dialog', { name: '删除工作区' })
    expect(dialog.textContent).toContain('将把“Alpha”从工作区列表中移除')
    expect(dialog.textContent).toContain('文件夹与会话记录会保留')
    expect(dialog.textContent).toContain('其会话将显示在“未分组”下')

    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '删除工作区' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(deleteWorkspace).toHaveBeenCalledOnce()
    expect(deleteWorkspace).toHaveBeenCalledWith(wid('alpha'))
    expect(confirm.disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '取消' }).disabled).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('正在删除工作区…')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.getByRole('dialog', { name: '删除工作区' })).toBeTruthy()
    await act(async () => { resolveDelete() })
    // RPC success alone does not close: the component waits until its
    // useWorkspaces projection has committed the removal, preventing a stale
    // Workspace frame from leaking into the next gesture.
    expect(screen.getByRole('dialog', { name: '删除工作区' })).toBeTruthy()
    rerender(browser, { useWorkspaces: hook(workspaceState([])) })
    expect(screen.queryByRole('dialog', { name: '删除工作区' })).toBeNull()
  })

  it('keeps the delete dialog open on failure and allows retry or cancellation', async () => {
    const deleteWorkspace = vi.fn()
      .mockRejectedValueOnce(new Error('storage unavailable'))
      .mockRejectedValueOnce('denied')
    mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha')])),
      deleteWorkspace,
    })
    fireEvent.click(screen.getByRole('button', { name: '工作区“Alpha”的操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '删除工作区' }))
    fireEvent.click(screen.getByRole('button', { name: '删除工作区' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['delete.workspace.failed']) })
    expect(screen.getByRole('dialog', { name: '删除工作区' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '删除工作区' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['delete.workspace.failed']) })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog', { name: '删除工作区' })).toBeNull()
  })

  it('Cancel, Escape, and Close dismiss deletion without calling the action', () => {
    const deleteWorkspace = vi.fn(async () => {})
    mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha')])),
      deleteWorkspace,
    })
    const open = () => {
      fireEvent.click(screen.getByRole('button', { name: '工作区“Alpha”的操作' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '删除工作区' }))
    }
    open()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    open()
    fireEvent.keyDown(document, { key: 'Escape' })
    open()
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(deleteWorkspace).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '删除工作区' })).toBeNull()
  })

  it('search hides drag affordances (rows are not draggable during search)', () => {
    const sessions = sessionState([summary('needle-a', 2, { displayTitle: 'Needle A' })])
    mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['needle-a'])])),
    })
    fireEvent.change(screen.getByPlaceholderText('会话、工作区或智能体'), { target: { value: 'needle' } })
    expect(rowControls()).toHaveLength(1)
    expect(document.querySelector('[draggable="true"]')).toBeNull()
  })
})

describe('WorkspaceBrowser list header', () => {
  const heading = () => screen.getByRole('button', { name: /^(按工作区|按目录层级|最近活动)$/u })
  const titles = () => rowControls().filter(row => row.getAttribute('aria-expanded') === null)
    .map(row => row.querySelector('[class*="title"]')?.textContent)
  const activity = hook<SessionStatusSnapshot>(new Map([
    [sid('running'), { running: true, pendingInteraction: undefined, completionUnread: false }],
    [sid('waiting'), {
      running: true, completionUnread: false,
      pendingInteraction: { key: 'question:1', kind: 'question', sessionId: sid('waiting') } as SessionPendingInteraction,
    }],
  ]))
  const seats = () => ({
    useSessions: hook(sessionState([
      summary('running', 5), summary('waiting', 4), summary('pinned', 3), summary('stored', 2), summary('idle', 1),
    ])),
    useSessionStatus: activity,
    useWorkspaces: hook(workspaceState(
      [workspace('alpha', ['running', 'waiting', 'pinned', 'stored', 'idle']), workspace('beta', [])],
      [sid('stored')], [sid('pinned')],
    )),
  })

  it.each([
    ['运行中', ['running'], 'default'],
    ['等你处理', ['waiting'], 'default'],
    ['已置顶', ['pinned'], 'pinned'],
    ['已归档', ['stored'], 'only'],
    ['全部会话（含已归档）', ['pinned', 'running', 'waiting', 'idle', 'stored'], 'show'],
  ] as const)('applies the %s filter and removes it from its chip', (name, expected, archivedFilter) => {
    const b = mount(seats())
    const filterButton = screen.getByRole('button', { name: '筛选会话' })
    expect(filterButton.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('button', { name: /^清除筛选/u })).toBeNull()

    pickFilter(name)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(filterButton.getAttribute('aria-pressed')).toBe('true')
    expect(titles()).toEqual(expected)
    expect(b.store.getSnapshot().archivedFilter).toBe(archivedFilter)

    const chip = screen.getByRole('button', { name: `清除筛选：${name}` })
    expect(chip.textContent).toBe(name)
    fireEvent.click(chip)
    expect(screen.queryByRole('button', { name: /^清除筛选/u })).toBeNull()
    expect(b.store.getSnapshot().archivedFilter).toBe('default')
    expect(titles()).toEqual(['pinned', 'running', 'waiting', 'idle'])
  })

  it('offers one exclusive filter choice, replaces a live-activity filter, and closes on Escape', () => {
    mount(seats())
    fireEvent.click(screen.getByRole('button', { name: '筛选会话' }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual([
      '全部会话', '运行中', '等你处理', '已置顶', '已归档', '全部会话（含已归档）',
    ])
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()

    pickFilter('运行中')
    // A live-activity filter shows only groups with a match and takes no drags.
    expect(screen.queryByText('beta')).toBeNull()
    expect(screen.getByText('running').closest<HTMLElement>('[data-row-key]')?.draggable).toBe(false)
    pickFilter('已置顶')
    expect(titles()).toEqual(['pinned'])
    pickFilter('全部会话')
    expect(screen.getByText('beta')).toBeTruthy()
  })

  it('keeps the live-activity filter in the flat list without accepting a drag', () => {
    const b = mount(seats())
    pickArrange('最近活动')
    pickFilter('运行中')
    expect(titles()).toEqual(['running'])
    expect(rowControl().parentElement?.draggable).toBe(false)
    expect(b.store.getSnapshot().groupBy).toBe('flat')
  })

  it('names the directory-tree arrangement in the heading and keeps the menu choice', () => {
    const b = mount(seats())
    pickArrange('按目录层级')
    expect(b.store.getSnapshot().groupBy).toBe('workspace-tree')
    expect(heading().textContent).toBe('按目录层级')
  })

  it('offers a New Session row only in an unfolded Workspace without Sessions and no active filter', () => {
    const b = mount(seats())
    const create = () => screen.queryByRole('button', { name: '新建会话' })
    expect(screen.getAllByRole('button', { name: '新建会话' })).toHaveLength(1)
    fireEvent.click(create()!)
    expect(b.props.startSession).toHaveBeenCalledExactlyOnceWith(wid('beta'))

    fireEvent.click(screen.getByText('beta'))
    expect(create()).toBeNull()
    fireEvent.click(screen.getByText('beta'))
    expect(create()).not.toBeNull()

    pickFilter('全部会话（含已归档）')
    expect(create()).toBeNull()
  })

  it('unfolds a folded group when the selection moves into it, and leaves a later fold alone', () => {
    createWorkspaceViewStore().create().actions.setGroupExpanded('beta', false)
    const sessions = sessionState([summary('a', 2), summary('b', 1)])
    const b = mount({
      useSessions: hook(sessionState([summary('a', 2), summary('b', 1)], { main: sid('a') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['a']), workspace('beta', ['b'])])),
    })
    expect(screen.queryByText('b')).toBeNull()

    rerender(b, { useSessions: hook(sessionState(Object.values(sessions.byId), { main: sid('b') })) })
    expect(screen.getByText('b')).toBeTruthy()
    fireEvent.click(screen.getByText('beta'))
    expect(screen.queryByText('b')).toBeNull()
  })

  it('unfolds the group of a Session opened from another page and keeps the folding of the restored one', () => {
    createWorkspaceViewStore().create().actions.setGroupExpanded('alpha', false)
    createWorkspaceViewStore().create().actions.setGroupExpanded('beta', false)
    const items = [summary('a', 2), summary('b', 1)]
    const seatsFor = (main: string, panel: MainPanelId | null) => ({
      useSessions: hook(sessionState(items, { main: sid(main) })),
      usePanelInfo: hook({ activePanelId: panel }),
    })
    const b = mount({
      ...seatsFor('a', null),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['a']), workspace('beta', ['b'])])),
    })
    expect(screen.queryByText('a')).toBeNull()

    rerender(b, seatsFor('a', 'home' as MainPanelId))
    rerender(b, seatsFor('a', null))
    expect(screen.queryByText('a')).toBeNull()

    rerender(b, seatsFor('a', 'home' as MainPanelId))
    rerender(b, seatsFor('b', null))
    expect(screen.getByText('b')).toBeTruthy()
  })

  it.each([[undefined, true], [false, false]] as const)(
    'opens the computer group for the restored Session unless its saved folding is %s', (saved, open) => {
      if (saved !== undefined) createWorkspaceViewStore().create().actions.setGroupExpanded('computer', saved)
      const list = sessionState([summary('a', 2)], { main: sid('a') })
      mount({
        useSessions: hook({ ...list, projectionsBySession: { [sid('a')]: { values: { computerUse: 'tab' } } } } as never),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['a'])])),
      })
      expect(screen.queryByText('a') !== null).toBe(open)
    })
})

describe('Workspace tree grouping', () => {
  beforeEach(() => {
    createWorkspaceViewStore().create().actions.setGroupBy('workspace-tree')
  })
  const root = { ...workspace('root', ['root-session'], 'Projects'), path: '/projects' }
  const team = workspace('team', ['team-session'], 'Team')
  const child = { ...workspace('child', ['child-session'], 'Child'), path: '/projects/team/child' }
  const section = (title: string) => screen.getByText(title).closest<HTMLElement>('[class*="groupSection"]')!

  it('adopts a parent directory and preserves its existing draft without confirmation', async () => {
    const b = mount({
      useWorkspaces: hook(workspaceState([child])),
      createWorkspace: vi.fn(async () => root),
      renderSlot: ((_name: string, owner: DirectoryFlowOwnerProps) => owner.open
        ? <button onClick={() => { owner.onPicked('/projects') }}>Pick directory</button> : null) as WorkspaceBrowserProps['renderSlot'],
    })
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    fireEvent.click(screen.getByRole('button', { name: 'Pick directory' }))
    await waitFor(() => { expect(b.props.startSession).toHaveBeenCalledWith(wid('root'), { clearPreviousDraft: false }) })
    expect(b.props.createWorkspace).toHaveBeenCalledWith({ path: '/projects' })
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(b, { useWorkspaces: hook(workspaceState([child, root])) })
    expect(within(section('Projects')).getByText('Child')).toBeTruthy()
  })

  it('folding a parent Workspace resets descendant watermarks', () => {
    const rootItems = Array.from({ length: 7 }, (_, index) => summary(`root-${index + 1}`, 30 - index))
    const childItems = Array.from({ length: 7 }, (_, index) => summary(`child-${index + 1}`, 20 - index))
    mount({
      useSessions: hook(sessionState([...rootItems, ...childItems])),
      useWorkspaces: hook(workspaceState([
        { ...root, sessionIds: rootItems.map(item => item.id) },
        { ...child, sessionIds: childItems.map(item => item.id) },
      ])),
    })
    fireEvent.click(within(section('Child')).getByRole('button', { name: '展开其余 2 个会话' }))
    fireEvent.click(within(section('Projects')).getAllByRole('button', { name: '展开其余 2 个会话' })[0]!)
    expect(screen.getByText('child-7')).toBeTruthy()
    expect(screen.getByText('root-7')).toBeTruthy()
    fireEvent.click(screen.getByText('Child'))
    fireEvent.click(screen.getByText('Child'))
    expect(screen.queryByText('child-6')).toBeNull()
    expect(screen.getByText('root-7')).toBeTruthy()
    fireEvent.click(within(section('Child')).getByRole('button', { name: '展开其余 2 个会话' }))
    fireEvent.click(screen.getByText('Projects'))
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.queryByText('root-6')).toBeNull()
    expect(screen.queryByText('child-6')).toBeNull()
  })

  it('does not raise a nested watermark while a folded ancestor hides it', () => {
    const rootItems = [summary('root-1', 30)]
    const childItems = Array.from({ length: 8 }, (_, index) => summary(`child-${index + 1}`, 20 - index))
    const b = mount({
      useSessions: hook(sessionState([...rootItems, ...childItems])),
      useWorkspaces: hook(workspaceState([
        { ...root, sessionIds: rootItems.map(item => item.id) },
        { ...child, sessionIds: childItems.map(item => item.id) },
      ])),
    })
    fireEvent.click(screen.getByText('Projects'))
    const status = (running: boolean) => hook<SessionStatusSnapshot>(new Map([[sid('child-8'), {
      running, pendingInteraction: undefined, completionUnread: false,
    }]]))
    rerender(b, { useSessionStatus: status(true) })
    rerender(b, { useSessionStatus: status(false) })
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.getByText('child-5')).toBeTruthy()
    expect(screen.queryByText('child-6')).toBeNull()
    expect(screen.queryByText('child-8')).toBeNull()
  })

  it('nests newly registered ancestors and children while retaining each Workspace session', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('root-session', 1), summary('team-session', 2), summary('child-session', 3)])),
      useWorkspaces: hook(workspaceState([child, root])),
    })
    expect(within(section('Projects')).getByText('Child')).toBeTruthy()
    rerender(b, { useWorkspaces: hook(workspaceState([child, team, root])) })
    expect(within(section('Projects')).getByText('Team')).toBeTruthy()
    expect(within(section('Team')).getByText('Child')).toBeTruthy()
    expect(within(section('Team')).queryByText('root-session')).toBeNull()
    expect(within(section('Projects')).getByText('root-session')).toBeTruthy()
    expect(within(section('Team')).getByText('team-session')).toBeTruthy()
    expect(screen.getAllByText('Child')).toHaveLength(1)
    expect(within(section('Child')).getByText('child-session')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '新建会话 · Projects' }))
    expect(b.props.startSession).toHaveBeenCalledWith(root.workspaceId)
    rerender(b, { useWorkspaces: hook(workspaceState([child, root])) })
    expect(screen.queryByText('Team')).toBeNull()
    expect(within(section('Projects')).getByText('Child')).toBeTruthy()
  })

  it('restores collapsed ancestors and keeps the flat view independent', () => {
    const b = mount({ useWorkspaces: hook(workspaceState([root, team, child])) })
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.queryByText('Team')).toBeNull()
    b.view.unmount()
    const restored = mount({ useWorkspaces: b.props.useWorkspaces })
    expect(screen.queryByText('Child')).toBeNull()
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.getByText('Child')).toBeTruthy()
    act(() => { restored.store.actions.setGroupBy('flat') })
    expect(screen.queryByText('Projects')).toBeNull()
    act(() => { restored.store.actions.setGroupBy('workspace-tree') })
    expect(screen.getByText('Child')).toBeTruthy()
  })

  it('drops after an expanded parent through its last descendant', () => {
    const outside = { ...workspace('outside', []), path: '/outside' }
    const tail = { ...workspace('tail', []), path: '/tail' }
    const b = mount({ useWorkspaces: hook(workspaceState([outside, root, team, child, tail])) })
    section('Projects').getBoundingClientRect = () => ({
      top: 0, bottom: 200, left: 0, right: 200, width: 200, height: 200,
      x: 0, y: 0, toJSON: () => ({}),
    })
    const source = screen.getByText('outside').closest('[data-row-key]')!
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(section('Child'), 'dragOver', 190)
    fireDrag(section('Child'), 'drop', 190)
    fireEvent.dragEnd(source)
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledExactlyOnceWith(wid('outside'), wid('tail'))
  })

  it('avoids a Host reorder when only descendants separate adjacent siblings', () => {
    const outside = { ...workspace('outside', []), path: '/outside' }
    const b = mount({ useWorkspaces: hook(workspaceState([root, child, outside])) })
    section('outside').getBoundingClientRect = () => ({
      top: 0, bottom: 200, left: 0, right: 200, width: 200, height: 200,
      x: 0, y: 0, toJSON: () => ({}),
    })
    const source = screen.getByText('Projects').closest('[data-row-key]')!
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(section('outside'), 'drop', 10)
    fireEvent.dragEnd(source)
    expect(b.props.insertWorkspaceBefore).not.toHaveBeenCalled()
  })

  it('moves a parent with its descendants while preserving their order', () => {
    const outside = { ...workspace('outside', []), path: '/outside' }
    const other = workspace('other', [])
    const b = mount({ useWorkspaces: hook(workspaceState([root, team, child, other, outside])) })
    const source = screen.getByText('Projects').closest('[data-row-key]')!
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(section('outside'), 'drop', 100)
    fireEvent.dragEnd(source)
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledExactlyOnceWith(root.workspaceId, undefined)
    rerender(b, { useWorkspaces: hook(workspaceState([team, child, other, outside, root])) })
    expect(rowControls().map(row => row.textContent)).toEqual([
      'outside', 'Projects', 'Team', 'Child', 'other',
    ])
    expect(within(section('Team')).getByText('Child')).toBeTruthy()
  })

  it('keeps a saved ancestor collapse and highlights the current descendant', () => {
    const b = mount({ useWorkspaces: hook(workspaceState([root, team, child])) })
    fireEvent.click(screen.getByText('Projects'))
    rerender(b, {
      useSessions: hook(sessionState([summary('child-session', 1)], { main: sid('child-session') })),
    })
    expect(screen.queryByText('Child')).toBeNull()
    expect(b.store.getSnapshot().groupExpansion.root).toBe(false)
    expect(section('Projects').querySelector('[class*="folderActive"]')).not.toBeNull()
  })

  it('marks the folder of a current Session that has no row yet', () => {
    const main = { main: sid('child-session') }
    const b = mount({
      useWorkspaces: hook(workspaceState([root, team, child])),
      useSessions: hook(sessionState([summary('child-session', 1, { blank: true })], main)),
    })
    const marked = (label: string): boolean => section(label).querySelector(':scope [data-row-key] [class*="folderActive"]') !== null
    expect(marked('Child')).toBe(true)
    rerender(b, { useSessions: hook(sessionState([summary('child-session', 1)], main)) })
    expect(marked('Child')).toBe(false)
    expect(marked('Projects')).toBe(true)
  })

  it('reveals a search hit without persisting default-expanded ancestors', () => {
    const b = mount({
      useWorkspaces: hook(workspaceState([root, team, child])),
      useSessions: hook(sessionState([summary('child-session', 1)])),
    })
    act(() => { b.store.actions.setGroupExpanded('child', false) })
    fireEvent.change(screen.getByPlaceholderText('会话、工作区或智能体'), { target: { value: 'child-session' } })
    fireEvent.click(rowControl())
    expect(b.store.getSnapshot().groupExpansion).toEqual({ child: true })
    expect(screen.getByText('child-session')).toBeTruthy()
  })

  it('keeps Workspace drag within its parent and uses the next displayed sibling as anchor', () => {
    const b = mount({ useWorkspaces: hook(workspaceState([
      workspace('alpha', []), { ...workspace('outside', []), path: '/elsewhere/outside' },
      workspace('beta', []), workspace('gamma', []), root,
    ])) })
    const alpha = screen.getByText('alpha').closest('[data-row-key]') as HTMLElement
    const beta = screen.getByText('beta').closest('[data-row-key]') as HTMLElement
    const outside = screen.getByText('outside').closest('[data-row-key]') as HTMLElement
    fireEvent.dragStart(alpha, { dataTransfer: dragData() })
    fireDrag(beta.parentElement as HTMLElement, 'dragOver', 100)
    fireDrag(outside.parentElement as HTMLElement, 'dragOver', 100)
    fireDrag(outside.parentElement as HTMLElement, 'drop', 100)
    fireEvent.dragEnd(alpha)
    expect(b.props.insertWorkspaceBefore).not.toHaveBeenCalled()
    fireEvent.dragStart(beta, { dataTransfer: dragData() })
    fireDrag(alpha.parentElement as HTMLElement, 'drop', 100)
    fireEvent.dragEnd(beta)
    expect(b.props.insertWorkspaceBefore).not.toHaveBeenCalled()
    fireEvent.dragStart(alpha, { dataTransfer: dragData() })
    fireDrag(beta.parentElement as HTMLElement, 'drop', 100)
    fireEvent.dragEnd(alpha)
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledOnce()
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledWith(wid('alpha'), wid('gamma'))
  })
})

it('lists authorized project executions with their kind and keeps private sessions out of search', async () => {
  localStorage.clear()
  createWorkspaceViewStore().create().actions.setGroupBy('flat')
  const entries = sessionState([
    summary('conversation', 1, { displayTitle: 'Research conversation' }),
    summary('execution', 2, { origin: 'subagent', displayTitle: 'Research execution' }),
    summary('private', 3, { displayTitle: 'Research private' }),
  ])
  mount({ useSessions: hook(entries), useSessionHierarchy: selector => selector({ paths: new Map(),
    executions: new Set([sid('execution')]), hidden: new Set([sid('private')]), pending: false, error: null }) })
  expect(screen.getByText('Research conversation')).toBeTruthy()
  expect(screen.getByText('Research execution')).toBeTruthy()
  expect(screen.getByRole('img', { name: '项目' })).toBeTruthy()
  fireEvent.change(screen.getByPlaceholderText('会话、工作区或智能体'), { target: { value: 'Research' } })
  await waitFor(() => { expect(screen.getByText('Research execution')).toBeTruthy() })
  expect(screen.queryByText('Research private')).toBeNull()
})

describe('a running Session\'s statistics', () => {
  it('renders nothing in the browser until a shown fact changes', () => {
    const items = [summary('one', 2), summary('two', 1)]
    const store = createSnapshotStore(sessionState(items))
    const translate = vi.fn(t)
    mount({ useSessions: bindSnapshotSelector(store), useWorkspaces: hook(workspaceState([workspace('QA', ['one', 'two'])])), t: translate })
    translate.mockClear()

    const statistics = (tokens: number): void => {
      store.set(sessionState([items[0]!, { ...items[1]! }], {
        projectionsBySession: { [sid('one')]: { values: { tokenUsage: { total: tokens } }, state: 'ready', error: null } as never },
      }))
    }
    act(() => { statistics(10) })
    translate.mockClear()
    act(() => { statistics(20) })
    expect(translate).not.toHaveBeenCalled()

    act(() => { store.set(sessionState([summary('one', 2, { displayTitle: 'renamed' }), items[1]!])) })
    expect(translate).toHaveBeenCalled()
  })
})
