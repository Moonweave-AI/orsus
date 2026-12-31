// @vitest-environment jsdom
/** Space isolation (#16a) unit tests for WorkspaceBrowser, SessionManager, startSession, and active-session epoch reset. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { allowAllAccess, bindSnapshotSelector, makeTranslate, TestRemote } from '@moonweaveai/orsus-client-test-runtime'
import type { GlobalStandardProps, HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { MainPanelId, PanelInfo } from '@moonweaveai/orsus-client-ui-layout/client'
import { BreadcrumbRegistry } from '@moonweaveai/orsus-client-ui-layout/src/client/breadcrumbs.ts'
import type { SessionListState, SessionSnapshot, SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot, WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { apply, type WorkspaceSpaceScope } from '../src/client/index.ts'
import {
  filterSessionsForSpace,
  formatWorkspaceDisplayLabel,
  isSessionAdmittedInSpace,
} from '../src/client/space-scope.ts'
import { workspaceLabel } from '../src/client/tree.ts'
import { WorkspaceBrowser } from '../src/client/rows/WorkspaceBrowser.tsx'
import { SessionManager, type SessionManagerProps } from '../src/client/manager/SessionManager.tsx'
import type { WorkspaceBrowserProps } from '../src/client/contract/slots.ts'
import { createWorkspaceShortcutControls } from '../src/client/shortcuts.ts'
import { createWorkspaceViewStore } from '../src/client/stores.ts'
import { zh } from '../src/client/locales.ts'

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })
const t: WorkspaceBrowserProps['t'] = makeTranslate(zh, commonZh)

const sid = (id: string) => id as SessionId
const wid = (id: string) => id as WorkspaceId
const summary = (id: string, updatedAt: number, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sid(id),
  title: overrides.displayTitle ?? id,
  displayTitle: id,
  running: false,
  blank: false,
  updatedAt,
  retainedBy: {},
  ...overrides,
})
const ws = (id: string, path: string, sessionIds: string[], title = id): WorkspaceView => ({
  workspaceId: wid(id),
  path,
  title,
  sessionIds: sessionIds.map(sid),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

beforeEach(() => {
  localStorage.clear()
})

describe('Workspace Space Isolation (#16a)', () => {
  it('switches Work Sessions cleanly between Test (primary) and Personal (clean) in WorkspaceBrowser and SessionManager', () => {
    const wsTest = ws('ws-test', '/home/.orsus/workspaces/test', ['sess-test'], 'Test Root')
    const wsPersonal = ws('ws-personal', '/home/.orsus/workspaces/personal', ['sess-personal'], 'Personal Root')
    const wsLegacy = ws('ws-legacy', '/Users/me/legacy-repo', ['sess-legacy'], 'Legacy Repo')

    const sessions = createSnapshotStore<SessionListState>({
      ids: [sid('sess-test'), sid('sess-test-child'), sid('sess-personal'), sid('sess-legacy')],
      byId: {
        [sid('sess-test')]: summary('sess-test', 400, { displayTitle: 'Test Work', cwd: '/home/.orsus/workspaces/test/' }),
        [sid('sess-test-child')]: summary('sess-test-child', 350, { displayTitle: 'Test Child', parentId: sid('sess-test') }),
        [sid('sess-personal')]: summary('sess-personal', 300, { displayTitle: 'Personal Note', cwd: '/home/.orsus/workspaces/personal' }),
        [sid('sess-legacy')]: summary('sess-legacy', 200, { displayTitle: 'Legacy Chat', cwd: '/Users/me/legacy-repo' }),
      },
      phase: 'ready',
      projectionsBySession: {},
    })
    const workspaces = createSnapshotStore<WorkspaceSnapshot>({
      items: [wsTest, wsPersonal, wsLegacy],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      state: 'idle',
      phase: 'ready',
      error: null,
    })

    const testScope: WorkspaceSpaceScope = {
      activeSpaceId: 'space-test',
      primarySpaceId: 'space-test',
      allowedWorkspaceIds: new Set([wid('ws-test')]),
      foreignWorkspaceIds: new Set([wid('ws-personal')]),
      boundSessionIds: new Set([sid('sess-test')]),
      foreignSessionIds: new Set([sid('sess-personal')]),
      defaultWorkspaceId: wid('ws-test'),
    }
    const personalCleanScope: WorkspaceSpaceScope = {
      activeSpaceId: 'space-personal',
      primarySpaceId: 'space-test',
      allowedWorkspaceIds: new Set([wid('ws-personal')]),
      foreignWorkspaceIds: new Set([wid('ws-test')]),
      boundSessionIds: new Set(),
      foreignSessionIds: new Set([sid('sess-test')]),
      defaultWorkspaceId: wid('ws-personal'),
    }
    const spaceScope = createSnapshotStore<WorkspaceSpaceScope>(testScope)
    const controls = createWorkspaceShortcutControls()
    const viewStore = createWorkspaceViewStore().create()
    viewStore.actions.setGroupExpanded('ws-test', true)
    viewStore.actions.setGroupExpanded('ws-personal', true)
    viewStore.actions.setGroupExpanded('', true)

    const renderRelated = vi.fn(() => null)
    const browserProps: WorkspaceBrowserProps = {
      ...allowAllAccess,
      sessionProblems: { retry: vi.fn(async () => {}), canReveal: vi.fn(async () => false), reveal: vi.fn(async () => false) },
      wide: true,
      expandSidebar: vi.fn(),
      usePanelInfo,
      useResource,
      useSessions: bindSnapshotSelector(sessions),
      useSessionStatus: selector => selector(new Map() as SessionStatusSnapshot),
      useSessionRetainInfo: () => undefined,
      useWorkspaces: bindSnapshotSelector(workspaces),
      useStore: bindSnapshotSelector(viewStore),
      actions: viewStore.actions,
      useShortcuts: selector => selector([]),
      useWorkspaceShortcuts: bindSnapshotSelector(controls.state),
      useDirectoryFlow: selector => selector(true),
      useHostInfo: selector => selector({ home: undefined, isLoopback: true }),
      useSessionHierarchy: selector => selector({
        paths: new Map(), executions: new Set(), hidden: new Set(), pending: false, error: null,
      }),
      useSpaceScope: bindSnapshotSelector(spaceScope),
      useUnbound: selector => selector(false),
      retrySessionHierarchy: vi.fn(),
      requestSearch: controls.search, searchOpened: controls.searchOpened,
      requestAddWorkspace: controls.add,
      closeAddWorkspace: controls.closeAdd,
      setDirectoryBusy: controls.directoryBusy,
      requestSessionRename: controls.rename,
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
      createWorkspace: vi.fn(async () => wsTest),
      renderSlot: renderRelated,
      t,
    }

    render(<WorkspaceBrowser {...browserProps} />)
    expect(renderRelated).toHaveBeenCalledWith('sidebar.workspaces.related', { spaceId: 'space-test' })

    // In Test (primary Space): Test workspace + Test Work + Test Child + Legacy Chat are shown; Personal is strictly hidden.
    expect(screen.getByText('Test Root')).toBeTruthy()
    expect(screen.getByText('Test Work')).toBeTruthy()
    expect(screen.getByText('Test Child')).toBeTruthy()
    expect(screen.getByText('Legacy Chat')).toBeTruthy()
    expect(screen.queryByText('Personal Root')).toBeNull()
    expect(screen.queryByText('Personal Note')).toBeNull()

    // Switch to Personal Space (with no bound sessions and Personal Note removed to simulate a brand-new Personal Space).
    act(() => {
      sessions.set({
        ids: [sid('sess-test'), sid('sess-test-child'), sid('sess-legacy')],
        byId: {
          [sid('sess-test')]: summary('sess-test', 400, { displayTitle: 'Test Work', cwd: '/home/.orsus/workspaces/test/' }),
          [sid('sess-test-child')]: summary('sess-test-child', 350, { displayTitle: 'Test Child', parentId: sid('sess-test') }),
          [sid('sess-legacy')]: summary('sess-legacy', 200, { displayTitle: 'Legacy Chat', cwd: '/Users/me/legacy-repo' }),
        },
        phase: 'ready',
        projectionsBySession: {},
      })
      workspaces.set({
        items: [wsTest, ws('ws-personal', '/home/.orsus/workspaces/personal', [], 'Personal Root'), wsLegacy],
        archivedSessionIds: [],
        pinnedSessionIds: [],
        state: 'idle',
        phase: 'ready',
        error: null,
      })
      spaceScope.set(personalCleanScope)
    })

    expect(screen.getByText('Personal Root')).toBeTruthy()
    expect(screen.queryByText('Test Root')).toBeNull()
    expect(screen.queryByText('Test Work')).toBeNull()
    expect(screen.queryByText('Test Child')).toBeNull()
    expect(screen.queryByText('Legacy Chat')).toBeNull()

    // SessionManager applies the exact same Space filter.
    cleanup()
    const managerFilter = createSnapshotStore<{ readonly scope: 'all' | 'pinned' | 'archived' | 'attention'; readonly query: string }>({
      scope: 'all',
      query: '',
    })
    const managerProps: SessionManagerProps = {
      renderSlot: renderRelated,
      ...allowAllAccess,
      t,
      usePanelInfo,
      useResource,
      useSessions: bindSnapshotSelector(sessions),
      useSessionStatus: selector => selector(new Map() as SessionStatusSnapshot),
      useSessionRetainInfo: () => undefined,
      useWorkspaces: bindSnapshotSelector(workspaces),
      useSessionHierarchy: selector => selector({
        paths: new Map(), executions: new Set(), hidden: new Set(), pending: false, error: null,
      }),
      useSpaceScope: bindSnapshotSelector(spaceScope),
      useManagerFilter: bindSnapshotSelector(managerFilter),
      useShortcuts: selector => selector([]),
      useArchived: selector => selector(new Set()),
      usePinned: selector => selector(new Set()),
      setManagerScope: vi.fn(),
      setManagerQuery: vi.fn(),
      openManagedSession: vi.fn(),
      createManagedSession: vi.fn(),
      retrySessionHierarchy: vi.fn(),
      pinSession: vi.fn(),
      unpinSession: vi.fn(),
      forkSession: vi.fn(),
      archiveSession: vi.fn(),
      unarchiveSession: vi.fn(),
      requestSessionRename: vi.fn(),
      copySessionId: vi.fn(async () => {}),
      request: vi.fn(),
    }
    render(<SessionManager {...managerProps} />)
    expect(renderRelated).toHaveBeenCalledWith('workspace.manager.related', { spaceId: 'space-personal' })
    expect(screen.queryByText('Test Work')).toBeNull()
    expect(screen.queryByText('Legacy Chat')).toBeNull()

    // Switching SessionManager back to Test reveals Test Work and Legacy Chat again.
    act(() => { spaceScope.set(testScope) })
    expect(screen.getByText('Test Work')).toBeTruthy()
    expect(screen.getByText('Legacy Chat')).toBeTruthy()
  })

  it('defaults startSession to spaceScope.defaultWorkspaceId and resets active session selection on Space switch', async () => {
    const ctx = new Context()
    const allowed: HostObservable<boolean> = createSnapshotStore(true)
    ctx.provide('shortcuts', { register: () => () => {}, catalog: createSnapshotStore([]) })
    ctx.provide('uiConversation', {})
    await ctx.plugin(SlotRegistry).await()
    ctx.provide('remoteAccess', { source: () => allowed })
    const panelInfo = createSnapshotStore<PanelInfo>({ activePanelId: 'spaces' as MainPanelId })
    const selectPanel = vi.fn((activePanelId: PanelInfo['activePanelId']) => { panelInfo.set({ activePanelId }) })
    ctx.provide('layout', { selectPanel, panelInfo, beginNavigation: () => new AbortController().signal })
    ctx.provide('breadcrumbs', new BreadcrumbRegistry(panelInfo))

    const wsTest = ws('ws-test', '/home/.orsus/workspaces/test', ['sess-test'], 'Test Root')
    const wsPersonal = ws('ws-personal', '/home/.orsus/workspaces/personal', [], 'Personal Root')
    const workspacesList = createSnapshotStore<WorkspaceSnapshot>({
      items: [wsTest, wsPersonal],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      state: 'idle',
      phase: 'ready',
      error: null,
    })
    const sessionsList = createSnapshotStore<SessionListState>({
      ids: [sid('sess-test')],
      byId: { [sid('sess-test')]: summary('sess-test', 100, { cwd: '/home/.orsus/workspaces/test' }) },
      phase: 'ready',
      projectionsBySession: {},
    })
    const createSession = vi.fn(async (input: { workspaceId?: WorkspaceId }) => {
      const id = sid(`created-${input.workspaceId ?? 'none'}`)
      sessionsList.set({
        ...sessionsList.getSnapshot(),
        ids: [...sessionsList.getSnapshot().ids, id],
        byId: { ...sessionsList.getSnapshot().byId, [id]: summary(id, 200, { cwd: '/home/.orsus/workspaces/personal' }) },
      })
      return id
    })
    const released: string[] = []
    const history = createSnapshotStore<Pick<SessionSnapshot, 'openState' | 'subagent'>>({ openState: 'open', subagent: null })
    const emptyProjection = { getSnapshot: () => undefined, subscribe: () => () => {} }
    const session = {
      rename: vi.fn(),
      subscribe: (listener: () => void) => history.subscribe(listener),
      getSnapshot: () => ({
        ...history.getSnapshot(),
        blank: true,
        running: false,
        awaitingFirstTurn: false,
      }),
      projections: { faceOf: () => emptyProjection },
    }
    const eventSource = {
      getSnapshot: () => ({ entries: [], hasMore: false, revision: 0, change: { kind: 'reset' } }),
      subscribe: () => () => {},
    }
    const makeBinding = (target: SessionId) => ({
      sessionId: target,
      session,
      eventSource,
      ctx: { effect: () => () => {} },
    })
    const sessionsService = {
      list: sessionsList,
      create: createSession,
      retain: (target: SessionId) => ({
        sessionId: target,
        binding: makeBinding(target),
        release: () => { released.push(target) },
      }),
      binding: (target: SessionId) => makeBinding(target),
      subagentAddress: () => undefined,
      refreshProjections: vi.fn(async () => {}),
      search: vi.fn(async () => ({ ok: true as const, value: { items: [], hasMore: false } })),
      searchResultLimit: 20,
      fork: vi.fn(),
      using: vi.fn(),
    }
    const workspacesService = {
      list: workspacesList,
      create: vi.fn(),
      rename: vi.fn(),
      delete: vi.fn(),
      insertBefore: vi.fn(),
      archiveSession: vi.fn(),
      deleteSession: vi.fn(),
      unarchiveSession: vi.fn(),
      pinSession: vi.fn(),
      unpinSession: vi.fn(),
      initializeDefault: vi.fn(),
    }
    ctx.provide('sessions', sessionsService as never)
    ctx.provide('workspaces', workspacesService as never)
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('zh')
    ctx.provide('locale', locale)
    new TestRemote(ctx, {
      directoryPicker: {
        pick: async () => ({ ok: true as const, value: null }),
        list: async () => ({ ok: true as const, value: { path: '/', entries: [], ancestors: [] } }),
        createDirectory: async () => ({ ok: true as const, value: '/new' }),
      },
    })

    apply(ctx)

    const scopeStore = createSnapshotStore<WorkspaceSpaceScope>({
      activeSpaceId: 'space-test',
      primarySpaceId: 'space-test',
      allowedWorkspaceIds: new Set([wid('ws-test')]),
      foreignWorkspaceIds: new Set([wid('ws-personal')]),
      boundSessionIds: new Set([sid('sess-test')]),
      foreignSessionIds: new Set(),
      defaultWorkspaceId: wid('ws-test'),
    })
    const unregister = ctx.uiWorkspace.spaceScope.register('space', scopeStore)

    // Open a Test Space session, then stay on a Space panel and switch to Personal Space.
    ctx.uiWorkspace.openSession(sid('sess-test'))
    selectPanel.mockClear()
    panelInfo.set({ activePanelId: 'spaces' as MainPanelId })

    scopeStore.set({
      activeSpaceId: 'space-personal',
      primarySpaceId: 'space-test',
      allowedWorkspaceIds: new Set([wid('ws-personal')]),
      foreignWorkspaceIds: new Set([wid('ws-test')]),
      boundSessionIds: new Set(),
      foreignSessionIds: new Set([sid('sess-test')]),
      defaultWorkspaceId: wid('ws-personal'),
    })

    // Epoch reset releases Space A's pinned session without hijacking the active Space panel.
    expect(released).toContain('sess-test')
    expect(selectPanel).not.toHaveBeenCalled()

    // Unscoped startSession() in Personal defaults strictly to Personal's defaultWorkspaceId (ws-personal), never ws-test.
    ctx.uiWorkspace.startSession()
    await vi.waitFor(() => {
      expect(createSession).toHaveBeenCalledWith({ workspaceId: wid('ws-personal') })
    })

    unregister()
    await ctx.fiber.dispose()
  })

  it('admits untitled history but excludes blank legacy stubs and resident-* sessions while mapping opaque workspace names cleanly', () => {
    const wsPrimary = ws('ws-primary', '/home/.orsus/workspaces/550e8400-e29b-41d4-a716-446655440000', ['sess-owned'], '550e8400-e29b-41d4-a716-446655440000')
    const sessions: SessionListState = {
      ids: [
        sid('sess-owned'),
        sid('legacy-titled'),
        sid('legacy-blank'),
        sid('legacy-untitled'),
        sid('resident-11111111-1111-4111-8111-111111111111'),
      ],
      byId: {
        [sid('sess-owned')]: summary('sess-owned', 500, { displayTitle: 'Owned', title: 'Owned', cwd: wsPrimary.path }),
        [sid('legacy-titled')]: summary('legacy-titled', 400, { displayTitle: 'Legacy Chat', title: 'Legacy Chat', cwd: '/Users/me/old' }),
        [sid('legacy-blank')]: summary('legacy-blank', 300, { displayTitle: '', blank: true, cwd: '/Users/me/old' }),
        [sid('legacy-untitled')]: summary('legacy-untitled', 200, { displayTitle: '', blank: false, cwd: '/Users/me/old' }),
        [sid('resident-11111111-1111-4111-8111-111111111111')]: summary(
          'resident-11111111-1111-4111-8111-111111111111', 100, { displayTitle: 'Duty', title: 'Duty', cwd: wsPrimary.path },
        ),
      },
      phase: 'ready',
      projectionsBySession: {},
    }
    const primaryScope: WorkspaceSpaceScope = {
      activeSpaceId: 'space-personal',
      activeSpaceTitle: 'Personal',
      primarySpaceId: 'space-personal',
      allowedWorkspaceIds: new Set([wid('ws-primary')]),
      foreignWorkspaceIds: new Set(),
      boundSessionIds: new Set([sid('sess-owned')]),
      foreignSessionIds: new Set(),
      defaultWorkspaceId: wid('ws-primary'),
    }

    const filtered = filterSessionsForSpace(sessions, [wsPrimary], primaryScope)
    expect(filtered.ids).toEqual([sid('sess-owned'), sid('legacy-titled'), sid('legacy-untitled')])
    expect(isSessionAdmittedInSpace(sid('legacy-blank'), sessions, [wsPrimary], primaryScope)).toBe(false)
    expect(isSessionAdmittedInSpace(sid('legacy-untitled'), sessions, [wsPrimary], primaryScope)).toBe(true)
    expect(isSessionAdmittedInSpace(sid('resident-11111111-1111-4111-8111-111111111111'), sessions, [wsPrimary], primaryScope)).toBe(false)

    expect(formatWorkspaceDisplayLabel('default-workspace', '默认工作区')).toBe('默认工作区')
    expect(formatWorkspaceDisplayLabel('default', '默认工作区', '本地空间')).toBe('本地空间')
    expect(formatWorkspaceDisplayLabel('550e8400-e29b-41d4-a716-446655440000', '默认工作区', '个人空间')).toBe('个人空间')
    expect(workspaceLabel('/Users/me/.orsus/workspaces/default-workspace')).toBe('')
    expect(workspaceLabel('/Users/me/.orsus/workspaces/550e8400-e29b-41d4-a716-446655440000')).toBe('')
  })

  it('admits resident tool views only with current Space ownership and keeps them out of conversation lists', () => {
    const active = ws('active', '/spaces/active', [])
    const foreign = ws('foreign', '/spaces/foreign', [])
    const ids = ['resident-active', 'resident-foreign', 'resident-unowned', 'resident-bound']
    const sessions: SessionListState = {
      phase: 'ready', ids: ids.map(sid), projectionsBySession: {},
      byId: {
        [sid(ids[0]!)]: summary(ids[0]!, 4, { cwd: active.path }),
        [sid(ids[1]!)]: summary(ids[1]!, 3, { cwd: foreign.path }),
        [sid(ids[2]!)]: summary(ids[2]!, 2, { cwd: '/legacy' }),
      },
    }
    const scope: WorkspaceSpaceScope = {
      activeSpaceId: 'space-active', primarySpaceId: 'space-active',
      allowedWorkspaceIds: new Set([active.workspaceId]), foreignWorkspaceIds: new Set([foreign.workspaceId]),
      boundSessionIds: new Set([sid('resident-bound')]), foreignSessionIds: new Set(), defaultWorkspaceId: active.workspaceId,
    }
    expect(filterSessionsForSpace(sessions, [active, foreign], scope).ids).toEqual([])
    for (const id of ids) expect(isSessionAdmittedInSpace(sid(id), sessions, [active, foreign], scope)).toBe(false)
    expect(isSessionAdmittedInSpace(sid('resident-active'), sessions, [active, foreign], scope, true)).toBe(true)
    expect(isSessionAdmittedInSpace(sid('resident-bound'), sessions, [active, foreign], scope, true)).toBe(true)
    expect(isSessionAdmittedInSpace(sid('resident-foreign'), sessions, [active, foreign], scope, true)).toBe(false)
    expect(isSessionAdmittedInSpace(sid('resident-unowned'), sessions, [active, foreign], scope, true)).toBe(false)
    expect(isSessionAdmittedInSpace(sid('resident-active'), sessions, [active, foreign], { ...scope, activeSpaceId: null }, true)).toBe(false)
  })

  it('suppresses zero-turn blank stubs across admitted and legacy scopes and classifies deleted-space UUID paths as foreign', () => {
    const wsActive = ws('ws-active', '/home/.orsus/workspaces/space-active', ['sess-active-real', 'sess-active-blank', 'sess-active-open-blank'], 'Active')
    const sessions: SessionListState = {
      ids: [
        sid('sess-active-real'),
        sid('sess-active-blank'),
        sid('sess-active-open-blank'),
        sid('sess-deleted-space'),
      ],
      byId: {
        [sid('sess-active-real')]: summary('sess-active-real', 500, { displayTitle: 'Real work', cwd: wsActive.path, blank: false }),
        [sid('sess-active-blank')]: summary('sess-active-blank', 400, { displayTitle: '', cwd: wsActive.path, blank: true }),
        [sid('sess-active-open-blank')]: summary('sess-active-open-blank', 300, {
          displayTitle: '', cwd: wsActive.path, blank: true, retainedBy: { mainView: 1 },
        }),
        [sid('sess-deleted-space')]: summary('sess-deleted-space', 200, {
          displayTitle: 'Deleted Space Chat',
          cwd: '/home/.orsus/workspaces/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          blank: false,
        }),
      },
      phase: 'ready',
      projectionsBySession: {},
    }
    const scope: WorkspaceSpaceScope = {
      activeSpaceId: 'space-active',
      activeSpaceTitle: 'Active Space',
      primarySpaceId: 'space-active',
      allowedWorkspaceIds: new Set([wid('ws-active')]),
      foreignWorkspaceIds: new Set(),
      boundSessionIds: new Set([sid('sess-active-real'), sid('sess-active-blank'), sid('sess-active-open-blank')]),
      foreignSessionIds: new Set(),
      defaultWorkspaceId: wid('ws-active'),
    }

    const filtered = filterSessionsForSpace(sessions, [wsActive], scope)
    expect(filtered.ids).toEqual([sid('sess-active-real'), sid('sess-active-open-blank')])
    expect(isSessionAdmittedInSpace(sid('sess-deleted-space'), sessions, [wsActive], scope)).toBe(false)
  })

  it('admits cold sessions under legacy default workspace paths and sibling worktree workspaces/<spaceId> for the primary Space', () => {
    const spaceId = '216658e0-c827-4e30-9127-1fb19eb4bc84'
    const wsActive = ws(
      'ws-local',
      `/repo/.worktrees/s2-integration/apps/desktop/.desktop-build/development/home/workspaces/${spaceId}`,
      [],
      '本地空间',
    )
    const sessions: SessionListState = {
      ids: [
        sid('sess-orsus-default'),
        sid('sess-home-default'),
        sid('sess-sibling-worktree'),
        sid('sess-other-space-worktree'),
      ],
      byId: {
        [sid('sess-orsus-default')]: summary('sess-orsus-default', 500, {
          displayTitle: '', title: '', blank: false, cwd: '/Users/me/Documents/orsus/default-workspace',
        }),
        [sid('sess-home-default')]: summary('sess-home-default', 400, {
          displayTitle: '', title: '', blank: false, cwd: '/repo/home/workspaces/default',
        }),
        [sid('sess-sibling-worktree')]: summary('sess-sibling-worktree', 300, {
          displayTitle: '', title: '', blank: false, cwd: `/repo/apps/desktop/.desktop-build/development/home/workspaces/${spaceId}`,
        }),
        [sid('sess-other-space-worktree')]: summary('sess-other-space-worktree', 200, {
          displayTitle: 'Other Space', title: 'Other Space', blank: false, cwd: '/repo/home/workspaces/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        }),
      },
      phase: 'ready',
      projectionsBySession: {},
    }
    const primaryScope: WorkspaceSpaceScope = {
      activeSpaceId: spaceId,
      activeSpaceTitle: '本地空间',
      primarySpaceId: spaceId,
      allowedWorkspaceIds: new Set([wid('ws-local')]),
      foreignWorkspaceIds: new Set(),
      boundSessionIds: new Set(),
      foreignSessionIds: new Set(),
      defaultWorkspaceId: wid('ws-local'),
    }

    const filtered = filterSessionsForSpace(sessions, [wsActive], primaryScope)
    expect(filtered.ids).toEqual([
      sid('sess-orsus-default'),
      sid('sess-home-default'),
      sid('sess-sibling-worktree'),
    ])
  })
})

describe('the Space index', () => {
  it('is built once for one pair of Workspaces and scope, however many Sessions are classified', () => {
    const reads = vi.fn(() => [] as SessionId[])
    const view = {
      workspaceId: 'w' as WorkspaceId, path: '/w', title: 'w', createdAt: '', updatedAt: '',
      get sessionIds() { return reads() },
    }
    const workspaces: readonly WorkspaceView[] = [view]
    const scope: WorkspaceSpaceScope = {
      activeSpaceId: 's', primarySpaceId: 's', allowedWorkspaceIds: new Set([view.workspaceId]),
      foreignWorkspaceIds: new Set(), boundSessionIds: new Set(), foreignSessionIds: new Set(), defaultWorkspaceId: view.workspaceId,
    }
    const sessions: SessionListState = { ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }

    for (const id of ['a', 'b', 'c']) isSessionAdmittedInSpace(id as SessionId, sessions, workspaces, scope)
    filterSessionsForSpace(sessions, workspaces, scope)
    expect(reads).toHaveBeenCalledOnce()

    isSessionAdmittedInSpace('a' as SessionId, sessions, [view], scope)
    isSessionAdmittedInSpace('a' as SessionId, sessions, workspaces, { ...scope })
    expect(reads).toHaveBeenCalledTimes(3)
  })
})
