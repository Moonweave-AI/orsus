import { setImmediate } from 'node:timers/promises'
import { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type {
  ISessions, SessionListState, SessionReference, SessionSummary,
} from '@moonweaveai/orsus-api-session-controller/client'
import { SessionCreateError } from '@moonweaveai/orsus-api-session-controller/client'
import type { SubagentAddress } from '@moonweaveai/orsus-subagent/client'
import type {
  IWorkspaces, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@moonweaveai/orsus-api-workspace-controller/client'
import type { ClientRemote, DirectoryListing } from '@moonweaveai/orsus-api-remotes/client'
import { RemoteError } from '@moonweaveai/orsus-client-test-runtime'
import type { RemoteResult } from '@moonweaveai/orsus-api-remotes/client'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { LayoutController } from '@moonweaveai/orsus-client-ui-layout/client'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import type { DraftInitializationOptions, SessionInputResolver } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { RowToast } from '../src/client/contract/slots.ts'
import { DirectoryBrowseError, UiWorkspaceService } from '../src/client/navigation.ts'
import { UNSCOPED_WORKSPACE_SPACE_SCOPE, type WorkspaceSpaceScope } from '../src/client/space-scope.ts'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { en, zh } from '../src/client/locales.ts'
import { createWorkspaceViewStore, FLAT_SESSION_ORDER_KEY } from '../src/client/stores.ts'
import { UNGROUPED_KEY } from '../src/client/tree.ts'

const sid = (id: string): SessionId => SessionId(id)
const wid = (id: string): WorkspaceId => id as WorkspaceId

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function persistSelection(selection: {
  readonly sessionId?: SessionId
  readonly subagentAddress?: SubagentAddress
}): Map<string, string> {
  const backing = new Map([['orsus.sessions.current', JSON.stringify(selection)]])
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value) },
    removeItem: (key: string) => { backing.delete(key) },
  })
  return backing
}

function workspace(
  id: string,
  sessionIds: readonly SessionId[] = [],
  createdAt = '2026-01-01T00:00:00.000Z',
): WorkspaceView {
  return {
    workspaceId: wid(id),
    path: `/w/${id}`,
    title: id,
    sessionIds,
    createdAt,
    updatedAt: createdAt,
  }
}

function summary(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: sid(id),
    displayTitle: id,
    running: false,
    blank: false,
    updatedAt: 0,
    ...overrides,
    retainedBy: overrides.retainedBy ?? {},
  }
}

function sessionState(
  summaries: readonly SessionSummary[] = [],
  phase: SessionListState['phase'] = 'ready',
): SessionListState {
  return {
    ids: summaries.map(item => item.id),
    byId: Object.fromEntries(summaries.map(item => [item.id, item])),
    phase,
    projectionsBySession: {},
  }
}

function workspaceState(
  items: WorkspaceSnapshot['items'] = [],
  archivedSessionIds: readonly SessionId[] = [],
  phase: WorkspaceSnapshot['phase'] = 'ready',
): WorkspaceSnapshot {
  return {
    items,
    archivedSessionIds,
    pinnedSessionIds: [],
    phase,
    state: phase === 'ready' ? 'idle' : 'loading',
    error: null,
  }
}

class MutableSource<T> {
  private readonly listeners = new Set<() => void>()

  constructor(private value: T) {}

  getSnapshot(): T {
    return this.value
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  set(value: T): void {
    this.value = value
    for (const listener of [...this.listeners]) listener()
  }

  update(update: (value: T) => T): void {
    this.set(update(this.value))
  }

  listenersSnapshot(): readonly (() => void)[] {
    return [...this.listeners]
  }
}

interface RetainedSession {
  readonly reference: SessionReference
  readonly release: ReturnType<typeof vi.fn<() => void>>
}

class FakeSessions implements ISessions {
  readonly list: MutableSource<SessionListState>
  readonly create: ReturnType<typeof vi.fn<ISessions['create']>>
  readonly fork = vi.fn<ISessions['fork']>(async () => sid('forked'))
  readonly forWork = vi.fn<ISessions['forWork']>()
  readonly retained: RetainedSession[] = []
  readonly refreshProjections = vi.fn<ISessions['refreshProjections']>(() => Promise.resolve())
  readonly retain = vi.fn<ISessions['retain']>((target) => {
    const release = vi.fn<() => void>()
    const sessionId = typeof target === 'string' ? target : target.childSessionId
    const emptyProjection = { getSnapshot: (): unknown => undefined, subscribe: () => () => {} }
    const emptyEntries: readonly { readonly event: { readonly type: string } }[] = []
    const binding: SessionReference['binding'] = {
      sessionId,
      session: {
        sessionId,
        subscribe: () => () => {},
        getSnapshot: () => {
          const row = this.list.getSnapshot().byId[sessionId]
          return {
            blank: row?.blank ?? true,
            running: row?.running ?? false,
            awaitingFirstTurn: false,
          }
        },
        projections: { faceOf: () => emptyProjection },
      },
      eventSource: {
        getSnapshot: () => ({ entries: emptyEntries }),
        subscribe: () => () => {},
      },
      ctx: { effect: (): unknown => undefined },
    } as never
    const reference: SessionReference = {
      sessionId,
      binding,
      ready: Promise.resolve(binding),
      release,
      [Symbol.dispose]: release,
    }
    this.retained.push({ reference, release })
    return reference
  })
  readonly subagentAddress = vi.fn<ISessions['subagentAddress']>()
  readonly binding = vi.fn<ISessions['binding']>(sessionId =>
    this.retained.findLast(item => item.reference.sessionId === sessionId
      && item.release.mock.calls.length === 0)?.reference.binding)
  declare readonly using: ISessions['using']
  declare readonly retainInfo: ISessions['retainInfo']
  declare readonly searchResultLimit: ISessions['searchResultLimit']
  declare readonly refresh: ISessions['refresh']
  declare readonly search: ISessions['search']
  declare readonly scope: ISessions['scope']
  declare readonly scopeOf: ISessions['scopeOf']
  declare readonly sessionOf: ISessions['sessionOf']

  constructor(initial: SessionListState) {
    this.list = new MutableSource(initial)
    this.create = vi.fn<ISessions['create']>(async options =>
      options?.sessionId ?? sid(`created-${String(options?.workspaceId ?? 'none')}`))
  }
}

class FakeWorkspaces implements IWorkspaces {
  readonly initializeDefault = vi.fn<IWorkspaces['initializeDefault']>(async () => undefined)
  readonly list: MutableSource<WorkspaceSnapshot>
  readonly archiveCalls: SessionId[] = []
  readonly unarchiveCalls: SessionId[] = []
  onArchive: IWorkspaces['archiveSession'] = async (sessionId) => {
    this.list.update(state => ({
      ...state,
      archivedSessionIds: [...state.archivedSessionIds, sessionId],
    }))
  }

  onUnarchive: IWorkspaces['unarchiveSession'] = async (sessionId) => {
    this.list.update(state => ({
      ...state,
      archivedSessionIds: state.archivedSessionIds.filter(id => id !== sessionId),
    }))
  }

  declare readonly create: IWorkspaces['create']
  declare readonly rename: IWorkspaces['rename']
  declare readonly delete: IWorkspaces['delete']
  declare readonly insertBefore: IWorkspaces['insertBefore']
  declare readonly insertSessionBefore: IWorkspaces['insertSessionBefore']
  readonly pinCalls: SessionId[] = []
  readonly unpinCalls: SessionId[] = []
  onPin: IWorkspaces['pinSession'] = async (sessionId) => {
    this.list.update(state => ({
      ...state,
      pinnedSessionIds: [sessionId, ...state.pinnedSessionIds.filter(id => id !== sessionId)],
    }))
  }

  constructor(initial: WorkspaceSnapshot) {
    this.list = new MutableSource(initial)
  }

  archiveSession(sessionId: SessionId): Promise<void> {
    this.archiveCalls.push(sessionId)
    return this.onArchive(sessionId)
  }

  deleteSession(sessionId: SessionId): Promise<void> {
    return this.onArchive(sessionId)
  }

  unarchiveSession(sessionId: SessionId): Promise<void> {
    this.unarchiveCalls.push(sessionId)
    return this.onUnarchive(sessionId)
  }

  pinSession(sessionId: SessionId): Promise<void> {
    this.pinCalls.push(sessionId)
    return this.onPin(sessionId)
  }

  async unpinSession(sessionId: SessionId): Promise<void> {
    this.unpinCalls.push(sessionId)
    this.list.update(state => ({
      ...state,
      pinnedSessionIds: state.pinnedSessionIds.filter(id => id !== sessionId),
    }))
  }
}

const listing: DirectoryListing = {
  path: '/home/u',
  home: '/home/u',
  crumbs: [{ name: '/', path: '/', hidden: false }],
  entries: [{ name: 'project', path: '/home/u/project', hidden: false }],
  truncated: false,
}

/** The directory-picking Remote namespace, recorded and scripted per case. */
class FakeDirectoryPicker {
  readonly calls: { method: string; payload: unknown }[] = []

  onPick: () => Promise<RemoteResult<string | null>> = () => Promise.resolve({ ok: true, value: null })
  onList: () => Promise<RemoteResult<DirectoryListing>> = () => Promise.resolve({ ok: true, value: listing })
  onCreateDirectory: () => Promise<RemoteResult<string>> =
    () => Promise.resolve({ ok: true, value: '/home/u/new' })

  readonly remote: ClientRemote['directoryPicker'] = {
    pick: () => this.record('pick', {}, this.onPick()),
    list: (path?: string) => this.record('list', { path }, this.onList()),
    createDirectory: (path: string, name: string) =>
      this.record('createDirectory', { path, name }, this.onCreateDirectory()),
    listTargets: () => Promise.resolve({ ok: true, value: [] }),
    followTargets: () => { throw new Error('this test has no live target list') },
  }

  callsOf(method: string): unknown[] {
    return this.calls.filter(call => call.method === method).map(call => call.payload)
  }

  private record<T>(method: string, payload: unknown, result: Promise<T>): Promise<T> {
    this.calls.push({ method, payload })
    return result
  }
}

interface BenchOptions {
  readonly conversation?: boolean
  readonly configureWorkspaces?: (workspaces: FakeWorkspaces) => void
  readonly workspaces?: WorkspaceSnapshot
  readonly sessions?: SessionListState
  readonly configureSessions?: (sessions: FakeSessions) => void
  /** Browser fragment at startup; absent leaves the layout without browser routing. */
  readonly hash?: string
}

function bench(options: BenchOptions = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.effect(() => locale.register('workspace', { en, zh }))
  ctx.provide('locale', locale)
  const requestDraftInitialization = vi.fn<SessionInputResolver['requestDraftInitialization']>(() => 'applied')
  const moveEntered = vi.fn<ReturnType<SessionInputResolver['followDraft']>>(() => true)
  const followDraft = vi.fn<SessionInputResolver['followDraft']>(() => moveEntered)
  const setEmptyHero = vi.fn()
  if (options.conversation !== false) ctx.provide('conversation', { input: { requestDraftInitialization, followDraft }, setEmptyHero })
  const panel = createSnapshotStore<{ activePanelId: MainPanelId | null }>({ activePanelId: null })
  const hash = options.hash === undefined ? undefined : createSnapshotStore(options.hash)
  const writes: string[] = []
  const layout = new LayoutController({
    selectPanel: (id) => { panel.set({ activePanelId: id }) }, retainMainPanels: vi.fn(),
    setSidebar: vi.fn(), setNarrowExpanded: vi.fn(), toggleSidebar: vi.fn(), setViewportWidth: vi.fn(),
    setRightbar: vi.fn(), openRightbar: vi.fn(), closeRightbar: vi.fn(),
  }, () => true, panel, undefined, hash, (next, mode) => {
    writes.push(`${mode} ${next}`)
    hash?.set(next)
  })
  const selectPanel = vi.spyOn(layout, 'selectPanel')
  ctx.provide('layout', layout)
  ctx.effect(() => () => { layout.dispose() })
  const directoryPicker = new FakeDirectoryPicker()
  const workspaces = new FakeWorkspaces(options.workspaces ?? workspaceState([], [], 'pending'))
  const sessions = new FakeSessions(options.sessions ?? sessionState([], 'pending'))
  options.configureWorkspaces?.(workspaces)
  options.configureSessions?.(sessions)
  const view = createWorkspaceViewStore().create()
  const notify = vi.fn<(toast: RowToast) => void>()
  const withdrawUndo = vi.fn<() => void>()
  const uiWorkspace = new UiWorkspaceService(
    ctx,
    directoryPicker.remote,
    workspaces,
    sessions,
    view.actions,
    notify,
    withdrawUndo,
  )
  return {
    ctx, directoryPicker, sessions, uiWorkspace, workspaces, layout, panel, locale, selectPanel,
    view, notify, withdrawUndo, requestDraftInitialization, followDraft, moveEntered, setEmptyHero, hash, writes,
  }
}

function lastOpening(open: MockInstance<UiWorkspaceService['openWorkspace']>): Promise<void> {
  const result = open.mock.results.at(-1)
  if (result?.type !== 'return') throw new Error('startSession did not start Workspace navigation')
  return result.value
}

describe('UiWorkspaceService New Session target', () => {
  // Later than the fixture Workspaces' creation time, which ranks a Workspace without Sessions.
  const at = (day: number): number => Date.UTC(2026, 1, day)
  const inAlpha = summary('in-alpha', { updatedAt: at(1) })
  const inBeta = summary('in-beta', { updatedAt: at(2) })
  const blank = summary('blank', { blank: true, updatedAt: at(3) })
  const space = (overrides: Partial<WorkspaceSpaceScope>) => createSnapshotStore<WorkspaceSpaceScope>({
    ...UNSCOPED_WORKSPACE_SPACE_SCOPE, activeSpaceId: 'space', primarySpaceId: 'space', ...overrides,
  })
  const populated = () => bench({
    sessions: sessionState([inAlpha, inBeta, blank]),
    workspaces: workspaceState([
      workspace('alpha', [inAlpha.id]), workspace('beta', [inBeta.id]), workspace('gamma', [blank.id]),
    ]),
  })

  it('takes the shown Conversation\'s Workspace, and the latest non-blank Session\'s while a panel covers it', async () => {
    const b = populated()
    // Nothing is shown yet; the blank Session does not count as activity.
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()).toEqual({ workspaceId: 'beta', label: 'beta', path: '/w/beta' })

    b.uiWorkspace.openSession(inAlpha.id)
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.workspaceId).toBe('alpha')

    b.panel.set({ activePanelId: 'other-panel' as MainPanelId })
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.workspaceId).toBe('beta')
    b.uiWorkspace.startSession()
    await vi.waitFor(() => { expect(b.sessions.create).toHaveBeenCalledWith({ workspaceId: wid('beta') }) })
  })

  it('names no Workspace and starts an unfiled Session while the shown Conversation has no Workspace', async () => {
    const loose = summary('loose', { updatedAt: at(4) })
    const b = bench({
      sessions: sessionState([inAlpha, loose]), workspaces: workspaceState([workspace('alpha', [inAlpha.id])]),
    })
    b.uiWorkspace.openSession(loose.id)
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()).toEqual({ workspaceId: 'alpha', label: '', path: '' })
    // Startup prepares a blank Session of its own.
    b.sessions.create.mockClear()
    b.uiWorkspace.startSession()
    await vi.waitFor(() => { expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({}) })

    b.uiWorkspace.openSession(inAlpha.id)
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.label).toBe('alpha')
  })

  it('follows Session and Workspace changes and notifies only when the target changes', () => {
    const b = populated()
    const changed = vi.fn()
    b.uiWorkspace.newSessionTarget.subscribe(changed)

    b.sessions.list.set(sessionState([inAlpha, inBeta]))
    expect(changed).not.toHaveBeenCalled()
    b.sessions.list.set(sessionState([{ ...inAlpha, updatedAt: at(9) }, inBeta]))
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.workspaceId).toBe('alpha')
    expect(changed).toHaveBeenCalledOnce()

    b.workspaces.list.set(workspaceState([{ ...workspace('alpha', [inAlpha.id]), title: 'Renamed' }]))
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.label).toBe('Renamed')
    b.workspaces.list.set(workspaceState([{ ...workspace('alpha', [inAlpha.id]), title: 'Renamed', path: '/moved' }]))
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.path).toBe('/moved')
    expect(changed).toHaveBeenCalledTimes(3)

    b.workspaces.list.set(workspaceState())
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()).toBeUndefined()
    b.workspaces.list.set(workspaceState([], [sid('archived')]))
    expect(changed).toHaveBeenCalledTimes(4)
  })

  it('leaves out Workspaces of other Spaces and falls back to the Space default before the Session list is ready', () => {
    const b = populated()
    const scope = space({
      allowedWorkspaceIds: new Set([wid('alpha'), wid('gamma')]), foreignWorkspaceIds: new Set([wid('beta')]),
      defaultWorkspaceId: wid('gamma'),
    })
    b.uiWorkspace.spaceScope.register('test', scope)
    b.uiWorkspace.openSession(inBeta.id)
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.workspaceId).toBe('alpha')

    b.sessions.list.set(sessionState([], 'pending'))
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.workspaceId).toBe('gamma')
  })

  it('offers a Workspace that belongs to no Space only in the primary Space', () => {
    const b = populated()
    const scope = space({ foreignWorkspaceIds: new Set([wid('beta')]) })
    b.uiWorkspace.spaceScope.register('test', scope)
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.workspaceId).toBe('alpha')

    scope.set({ ...scope.getSnapshot(), primarySpaceId: 'another-space' })
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()).toBeUndefined()
  })

  it('names the default Workspace by the Space title, else in the current language', () => {
    const b = bench({
      sessions: sessionState(),
      workspaces: workspaceState([{ ...workspace('a'), title: 'default-workspace' }]),
    })
    b.ctx.effect(() => b.locale.register('common', { en: commonEn, zh: commonZh }))
    b.locale.setLocale('zh')
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.label).toBe(commonZh['workspace.defaultName'])
    b.locale.setLocale('en')
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.label).toBe(commonEn['workspace.defaultName'])
    b.uiWorkspace.spaceScope.register('test', space({ activeSpaceTitle: 'Research', allowedWorkspaceIds: new Set([wid('a')]) }))
    expect(b.uiWorkspace.newSessionTarget.getSnapshot()?.label).toBe('Research')
  })
})

describe('UiWorkspaceService', () => {
  it('prepares and selects the default Workspace after both startup baselines', async () => {
    const b = bench({ configureWorkspaces: (workspaces) => {
      workspaces.initializeDefault.mockImplementation(async () => {
        const item = workspace('default')
        workspaces.list.set(workspaceState([item]))
        return item
      })
    } })
    expect(b.workspaces.initializeDefault).not.toHaveBeenCalled()
    b.sessions.list.set(sessionState())
    expect(b.workspaces.initializeDefault).not.toHaveBeenCalled()
    b.workspaces.list.set(workspaceState())
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('created-default'), { source: 'mainView' })
    })
    expect(b.workspaces.initializeDefault).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal))
    expect(b.sessions.create).toHaveBeenCalledWith({ workspaceId: wid('default') })
    expect(b.notify).not.toHaveBeenCalled()
  })

  it('starts a Session without a Workspace and reuses it while it is blank', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState() })
    b.sessions.list.set(sessionState())
    b.workspaces.list.set(workspaceState())
    await b.uiWorkspace.openUnfiledSession()
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({})
    const created = b.uiWorkspace.unfiledSession.getSnapshot().sessionId
    expect(created).toBeDefined()
    b.sessions.list.set(sessionState([summary(String(created), { blank: true })]))
    await b.uiWorkspace.openUnfiledSession()
    expect(b.sessions.create).toHaveBeenCalledOnce()
  })

  it('creates one Session for requests made before the Host answers, and opens only the latest', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState() })
    const created = Promise.withResolvers<SessionId>()
    b.sessions.create.mockReturnValue(created.promise)
    const first = vi.fn<(id: SessionId) => void>()
    const second = vi.fn<(id: SessionId) => void>()
    const openings = [b.uiWorkspace.openUnfiledSession(first), b.uiWorkspace.openUnfiledSession(second)]
    created.resolve(sid('loose'))
    await Promise.all(openings)
    expect(b.sessions.create).toHaveBeenCalledOnce()
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledExactlyOnceWith(sid('loose'))
    expect(b.uiWorkspace.unfiledSession.getSnapshot()).toEqual({ sessionId: sid('loose') })
  })

  it('reports a refused Session without a Workspace and creates again on the next request', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState() })
    b.sessions.create.mockRejectedValueOnce(new Error('refused'))
    await expect(b.uiWorkspace.openUnfiledSession()).rejects.toThrow('refused')
    expect(b.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'createFailed' }))
    expect(b.uiWorkspace.unfiledSession.getSnapshot()).toEqual({})
    await b.uiWorkspace.openUnfiledSession()
    expect(b.sessions.create).toHaveBeenCalledTimes(2)
  })

  it('reports a refused Session only to the request that still owns navigation', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState() })
    const created = Promise.withResolvers<SessionId>()
    b.sessions.create.mockReturnValue(created.promise)
    const openings = [b.uiWorkspace.openUnfiledSession(), b.uiWorkspace.openUnfiledSession()]
    const settled = Promise.allSettled(openings)
    created.reject(new Error('refused'))
    expect((await settled).map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(b.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'createFailed' }))
  })

  it.each([
    ['has a message', false, [], []],
    ['is archived', true, ['loose'], []],
    ['joined a Workspace', true, [], ['loose']],
  ])('creates another Session once the remembered one %s', async (_case, blank, archived, members) => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState() })
    b.uiWorkspace.unfiledSession.set({ sessionId: sid('loose') })
    b.sessions.list.set(sessionState([summary('loose', { blank })]))
    b.workspaces.list.set(workspaceState([workspace('a', members.map(sid))], archived.map(sid)))
    await b.uiWorkspace.openUnfiledSession()
    expect(b.sessions.create).toHaveBeenCalledWith({})
  })

  it('creates another Session when a guard excludes the remembered one', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState() })
    b.uiWorkspace.unfiledSession.set({ sessionId: sid('loose') })
    b.sessions.list.set(sessionState([summary('loose', { blank: true })]))
    b.workspaces.list.set(workspaceState())
    b.uiWorkspace.registerBlankReuseGuard(() => true)
    await b.uiWorkspace.openUnfiledSession()
    expect(b.sessions.create).toHaveBeenCalledWith({})
  })

  it.each([
    ['primary', 'space', true],
    ['another', 'other-space', false],
  ])('reopens the remembered blank Session in the %s Space only when it is listed there', async (_name, primarySpaceId, reopened) => {
    persistSelection({ sessionId: sid('loose') })
    const b = bench({ sessions: sessionState([], 'pending'), workspaces: workspaceState([], [], 'pending') })
    b.uiWorkspace.unfiledSession.set({ sessionId: sid('loose') })
    b.uiWorkspace.spaceScope.register('test', createSnapshotStore<WorkspaceSpaceScope>({
      ...UNSCOPED_WORKSPACE_SPACE_SCOPE, activeSpaceId: 'space', primarySpaceId,
    }))
    b.sessions.list.set(sessionState([summary('loose', { blank: true })]))
    b.workspaces.list.set(workspaceState())
    await setImmediate()
    expect(b.sessions.retain.mock.calls.some(([id]) => id === sid('loose'))).toBe(reopened)
  })

  it('opens the remembered blank Session from its address in the primary Space', async () => {
    const b = bench({
      hash: '#/session', sessions: sessionState([summary('held'), summary('loose', { blank: true })]),
      workspaces: workspaceState(),
    })
    b.uiWorkspace.spaceScope.register('test', createSnapshotStore<WorkspaceSpaceScope>({
      ...UNSCOPED_WORKSPACE_SPACE_SCOPE, activeSpaceId: 'space', primarySpaceId: 'space',
    }))
    b.uiWorkspace.unfiledSession.set({ sessionId: sid('loose') })
    b.hash!.set('#/session/open/loose')
    await setImmediate()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: sid('loose') })
  })

  it('leaves an ineligible empty installation without a Session or failure notice', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState() })
    await setImmediate()
    b.workspaces.list.set(workspaceState())
    b.sessions.list.set(sessionState())
    await setImmediate()
    expect(b.workspaces.initializeDefault).toHaveBeenCalledOnce()
    expect(b.sessions.create).not.toHaveBeenCalled()
    expect(b.notify).not.toHaveBeenCalled()
  })

  it('requires explicit selection when the startup Session list contains history', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState([summary('history')]) })
    await setImmediate()
    expect(b.workspaces.initializeDefault).not.toHaveBeenCalled()
    expect(b.sessions.create).not.toHaveBeenCalled()
  })

  it('publishes a startup directory failure once without creating a Session', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState(), configureWorkspaces: (workspaces) => {
      workspaces.initializeDefault.mockRejectedValueOnce(new Error('denied'))
    } })
    await vi.waitFor(() => { expect(b.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'defaultWorkspaceFailed' }) })
    b.workspaces.list.set(workspaceState())
    await setImmediate()
    expect(b.workspaces.initializeDefault).toHaveBeenCalledOnce()
    expect(b.sessions.create).not.toHaveBeenCalled()
    expect(b.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'defaultWorkspaceFailed' })
  })

  it.each(['session', 'panel', 'disposal'] as const)('cancels startup directory preparation after %s navigation', async (kind) => {
    const pending = Promise.withResolvers<WorkspaceView>()
    const b = bench({ workspaces: workspaceState(), sessions: sessionState(), configureWorkspaces: (workspaces) => {
      workspaces.initializeDefault.mockReturnValueOnce(pending.promise)
    } })
    if (kind === 'session') b.uiWorkspace.openSession(sid('manual'))
    else if (kind === 'panel') b.layout.selectPanel('other-panel' as MainPanelId)
    else await b.ctx.fiber.dispose()
    expect(b.workspaces.initializeDefault.mock.calls[0]![0]?.aborted).toBe(true)
    pending.resolve(workspace('default'))
    await setImmediate()
    expect(b.sessions.create).not.toHaveBeenCalled()
    expect(b.sessions.retain.mock.calls.map(args => args[0])).toEqual(kind === 'session' ? [sid('manual')] : [])
    expect(b.notify).not.toHaveBeenCalled()
  })

  it.each(['session', 'panel', 'disposal'] as const)('suppresses a startup directory failure after %s navigation', async (kind) => {
    const pending = Promise.withResolvers<WorkspaceView>()
    const b = bench({ workspaces: workspaceState(), sessions: sessionState(), configureWorkspaces: (workspaces) => {
      workspaces.initializeDefault.mockReturnValueOnce(pending.promise)
    } })
    if (kind === 'session') b.uiWorkspace.openSession(sid('manual'))
    else if (kind === 'panel') b.layout.selectPanel('other-panel' as MainPanelId)
    else await b.ctx.fiber.dispose()
    pending.reject(new Error('late failure'))
    await setImmediate()
    expect(b.sessions.create).not.toHaveBeenCalled()
    expect(b.notify).not.toHaveBeenCalled()
  })

  it.each([false, true])('reports Session failure without a directory error and retains the Workspace (superseded: %s)', async (superseded) => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const created = Promise.withResolvers<SessionId>()
    const b = bench({ workspaces: workspaceState(), sessions: sessionState(), configureWorkspaces: (workspaces) => {
      workspaces.initializeDefault.mockImplementationOnce(async () => {
        const item = workspace('default')
        workspaces.list.set(workspaceState([item]))
        return item
      })
    }, configureSessions: (sessions) => { sessions.create.mockReturnValueOnce(created.promise) } })
    await vi.waitFor(() => { expect(b.sessions.create).toHaveBeenCalledOnce() })
    if (superseded) b.layout.selectPanel('other-panel' as MainPanelId)
    const failure = new Error('session failed')
    created.reject(failure)
    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledExactlyOnceWith('initial Session restoration failed:', failure)
    })
    expect(b.workspaces.list.getSnapshot().items).toEqual([workspace('default')])
    expect(b.notify).not.toHaveBeenCalled()
    expect(b.sessions.retain).not.toHaveBeenCalled()
  })

  it('retains an explicit main target before revealing its Conversation', () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('target'))
    expect(b.selectPanel).toHaveBeenCalledWith(null)
    expect(b.sessions.retain).toHaveBeenCalledWith(sid('target'), { source: 'mainView' })
    expect(b.sessions.refreshProjections).not.toHaveBeenCalled()
  })

  it('keeps the current panel when retaining the target fails', () => {
    const b = bench()
    b.sessions.retain.mockImplementationOnce(() => { throw new Error('open failed') })
    expect(() => { b.uiWorkspace.openSession(sid('target')) }).toThrow('open failed')
    expect(b.selectPanel).not.toHaveBeenCalled()
  })

  it('releases a newly retained target when Workspace preparation throws', async () => {
    const b = bench({
      workspaces: workspaceState([workspace('a')]),
      sessions: sessionState([], 'pending'),
    })
    b.uiWorkspace.openSession(sid('current'))
    const failure = new Error('preparation failed')

    await expect(b.uiWorkspace.openWorkspace(wid('a'), () => { throw failure })).rejects.toBe(failure)

    expect(b.sessions.retained.map(item => item.reference.sessionId)).toEqual([sid('current'), sid('created-a')])
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
    expect(b.sessions.retained[1]!.release).toHaveBeenCalledOnce()
  })

  it('opens only the latest Workspace when creation finishes out of order', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a'), workspace('b')]) })
    const first = Promise.withResolvers<SessionId>()
    const second = Promise.withResolvers<SessionId>()
    b.sessions.create.mockImplementation(options => options?.workspaceId === wid('a') ? first.promise : second.promise)
    const prepareA = vi.fn()
    const prepareB = vi.fn()
    const openingA = b.uiWorkspace.openWorkspace(wid('a'), prepareA)
    const openingB = b.uiWorkspace.openWorkspace(wid('b'), prepareB)
    second.resolve(sid('newer'))
    await openingB
    first.resolve(sid('older'))
    await openingA
    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('newer'), { source: 'mainView' })
    expect(prepareB).toHaveBeenCalledExactlyOnceWith(sid('newer'))
    expect(prepareA).not.toHaveBeenCalled()
  })

  it('does not reopen a Workspace after a later panel or Session navigation', async () => {
    for (const panel of [true, false]) {
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const created = Promise.withResolvers<SessionId>()
      b.sessions.create.mockReturnValueOnce(created.promise)
      const opening = b.uiWorkspace.openWorkspace(wid('a'))
      if (panel) b.layout.selectPanel('other-panel' as MainPanelId)
      else b.uiWorkspace.openSession(sid('chosen'))
      created.resolve(sid('late'))
      await opening
      expect(b.sessions.retain.mock.calls.map(args => args[0])).toEqual(panel ? [] : [sid('chosen')])
    }
  })

  it('does not deliver pending Workspace and fork targets after disposal', async () => {
    for (const kind of ['workspace', 'fork'] as const) {
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const created = Promise.withResolvers<SessionId>()
      b.sessions.create.mockReturnValueOnce(created.promise)
      b.sessions.fork.mockReturnValueOnce(created.promise)
      const pending = kind === 'workspace' ? b.uiWorkspace.openWorkspace(wid('a')) : b.uiWorkspace.forkSession(sid('source'))
      await b.ctx.fiber.dispose()
      created.resolve(sid('late'))
      await pending
      expect(b.sessions.retain).not.toHaveBeenCalled()
    }
  })

  it.each(['disposal', 'a later navigation'] as const)('keeps a creation refused after %s silent', async (kind) => {
    const b = bench({ workspaces: workspaceState([workspace('a')]) })
    const created = Promise.withResolvers<SessionId>()
    b.sessions.create.mockReturnValueOnce(created.promise)
    const pending = b.uiWorkspace.openWorkspace(wid('a'))
    if (kind === 'disposal') await b.ctx.fiber.dispose()
    else b.uiWorkspace.openSession(sid('elsewhere'))
    created.reject(new Error('late refusal'))
    await expect(pending).rejects.toThrow('late refusal')
    expect(b.notify).not.toHaveBeenCalled()
  })

  it('ignores a rejected startup selection and stale catalog callbacks after disposal', async () => {
    const created = Promise.withResolvers<SessionId>()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const b = bench({
      workspaces: workspaceState([workspace('a')], [], 'ready'),
      sessions: sessionState([], 'pending'),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(created.promise) },
    })
    const staleReconcile = b.sessions.list.listenersSnapshot()[0]!
    b.sessions.list.set(sessionState())
    await b.ctx.fiber.dispose()
    staleReconcile()
    created.reject(new Error('late failure'))
    await Promise.resolve()

    expect(warning).not.toHaveBeenCalled()
  })

  it('does not run startup selection after a main Session was chosen while catalogs loaded', () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('chosen'))

    b.workspaces.list.set(workspaceState([workspace('a')]))
    b.sessions.list.set(sessionState())

    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('chosen'), { source: 'mainView' })
    expect(b.sessions.create).not.toHaveBeenCalled()
  })

  it('keeps an explicit creator opening when the startup Session catalog arrives', async () => {
    const created = Promise.withResolvers<SessionId>()
    const b = bench({
      workspaces: workspaceState([workspace('a')]),
      sessions: sessionState([], 'pending'),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(created.promise) },
    })
    const onPrepared = vi.fn<(id: SessionId) => void>()
    b.uiWorkspace.startSession(wid('a'), { fresh: true, agentPreset: 'automation-schedule', onPrepared })

    b.sessions.list.set(sessionState())
    created.resolve(sid('creator'))

    await vi.waitFor(() => { expect(onPrepared).toHaveBeenCalledExactlyOnceWith(sid('creator')) })
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), agentPreset: 'automation-schedule' })
    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('creator'), { source: 'mainView' })
  })

  it('forks with title increment without selecting or retaining the child, and rejects failure', async () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('source'))
    b.sessions.retain.mockClear()
    b.selectPanel.mockClear()
    await b.uiWorkspace.forkSession(sid('source'))
    expect(b.sessions.fork).toHaveBeenCalledWith({ sessionId: sid('source'), increaseTitle: true })
    expect(b.sessions.retain).not.toHaveBeenCalled()
    b.sessions.fork.mockRejectedValueOnce(new Error('fork failed'))
    await expect(b.uiWorkspace.forkSession(sid('source'))).rejects.toThrow('fork failed')
    expect(b.sessions.retain).not.toHaveBeenCalled()
    expect(b.selectPanel).not.toHaveBeenCalled()
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
  })

  it.each([undefined, false, true])('forwards migration permission %s without retaining or selecting a Session', async (allowMigration) => {
    const b = bench()
    const onCreated = vi.fn<(childId: SessionId) => void>()
    b.sessions.fork.mockImplementationOnce(async (options) => {
      options.onCreated?.(sid('forked'))
      return sid('forked')
    })
    const options = allowMigration === undefined ? undefined : { allowMigration }

    await expect(b.uiWorkspace.forkSession(sid('source'), onCreated, options)).resolves.toBe(sid('forked'))

    expect(b.sessions.fork).toHaveBeenCalledExactlyOnceWith({
      sessionId: sid('source'), increaseTitle: true, onCreated,
      ...allowMigration === undefined ? {} : { allowMigration },
    })
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(sid('forked'))
    expect(b.sessions.retain).not.toHaveBeenCalled()
    expect(b.selectPanel).not.toHaveBeenCalled()
  })

  it('does not supersede a pending Workspace selection when a sidebar fork completes', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a')]) })
    const created = Promise.withResolvers<SessionId>()
    b.sessions.create.mockReturnValueOnce(created.promise)
    const opening = b.uiWorkspace.openWorkspace(wid('a'))
    await b.uiWorkspace.forkSession(sid('source'))
    created.resolve(sid('chosen'))
    await opening
    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('chosen'), { source: 'mainView' })
  })

  it('pins on the Host, then leads the Session in its group and flat saved orders; unpin leaves them', async () => {
    const b = bench({
      workspaces: workspaceState([workspace(wid('a'), [sid('one'), sid('two'), sid('three')])]),
      sessions: sessionState([summary('one', { updatedAt: 3 }), summary('two', { updatedAt: 2 }), summary('three', { updatedAt: 1 })]),
    })
    b.view.actions.setSessionOrder('a', ['one', 'two', 'three'], {})
    const pinning = b.uiWorkspace.pinSession(sid('three'))
    // An earlier Undo leaves before the Host answers.
    expect(b.withdrawUndo).toHaveBeenCalledOnce()
    await pinning
    expect(b.workspaces.pinCalls).toEqual([sid('three')])
    expect(b.view.getSnapshot().sessionOrderByAccount).toMatchObject({
      a: ['three', 'one', 'two'],
      [FLAT_SESSION_ORDER_KEY]: ['three', 'one', 'two'],
    })
    // Unpin is a Host fact only: the saved positions do not move.
    await b.uiWorkspace.unpinSession(sid('three'))
    expect(b.workspaces.unpinCalls).toEqual([sid('three')])
    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['three', 'one', 'two'])
    // A rejected pin writes no order.
    b.workspaces.onPin = async () => { throw new Error('pin failed') }
    await expect(b.uiWorkspace.pinSession(sid('one'))).rejects.toThrow('pin failed')
    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['three', 'one', 'two'])
  })

  it('keeps newer saved orders when a pending pin completes', async () => {
    const b = bench({
      workspaces: workspaceState([workspace('a', [sid('one'), sid('two'), sid('three')])]),
      sessions: sessionState([summary('one', { updatedAt: 3 }), summary('two', { updatedAt: 2 }), summary('three', { updatedAt: 1 })]),
    })
    const pending = Promise.withResolvers<undefined>()
    const hostPin = b.workspaces.onPin
    b.workspaces.onPin = async (sessionId) => { await pending.promise; await hostPin(sessionId) }
    const pin = b.uiWorkspace.pinSession(sid('three'))
    b.view.actions.setSessionOrder('a', ['two', 'one', 'three'], {})
    b.view.actions.setSessionOrder(FLAT_SESSION_ORDER_KEY, ['two', 'one', 'three'], {})
    pending.resolve(undefined)
    await pin
    expect(b.view.getSnapshot().sessionOrderByAccount).toMatchObject({
      a: ['three', 'two', 'one'],
      [FLAT_SESSION_ORDER_KEY]: ['three', 'two', 'one'],
    })
  })

  it('uses the membership current at completion when a Workspace disappears during a pending pin', async () => {
    const b = bench({
      workspaces: workspaceState([workspace('a', [sid('one'), sid('two')])]),
      sessions: sessionState([summary('one', { updatedAt: 2 }), summary('two', { updatedAt: 1 })]),
    })
    const pending = Promise.withResolvers<undefined>()
    const hostPin = b.workspaces.onPin
    b.workspaces.onPin = async (sessionId) => { await pending.promise; await hostPin(sessionId) }
    const pin = b.uiWorkspace.pinSession(sid('two'))
    b.workspaces.list.update(state => ({ ...state, items: [] }))
    pending.resolve(undefined)
    await pin
    expect(b.view.getSnapshot().sessionOrderByAccount).not.toHaveProperty('a')
    expect(b.view.getSnapshot().sessionOrderByAccount).toMatchObject({
      [UNGROUPED_KEY]: ['two', 'one'],
      [FLAT_SESSION_ORDER_KEY]: ['two', 'one'],
    })
  })

  it('keeps saved Workspace members whose summaries are temporarily missing when pinning in Last updated', async () => {
    const b = bench({
      workspaces: workspaceState([workspace('a', [sid('one'), sid('two'), sid('three')])]),
      sessions: sessionState([summary('one', { updatedAt: 3 }), summary('two', { updatedAt: 2 }), summary('three', { updatedAt: 1 })]),
    })
    await b.uiWorkspace.pinSession(sid('one'))
    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['one', 'two', 'three'])
    b.sessions.list.set(sessionState([summary('one', { updatedAt: 3 }), summary('three', { updatedAt: 1 })]))
    await b.uiWorkspace.pinSession(sid('three'))
    expect(b.view.getSnapshot().orderBy).toBe('updated')
    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['three', 'one', 'two'])
  })

  it('reuses only an unarchived member blank and coalesces concurrent creation', async () => {
    const b = bench({
      sessions: sessionState([
        summary('stray', { blank: true, cwd: '/w/a' }),
        summary('blank', { blank: true, cwd: '/w/a' }),
        summary('archived', { blank: true, cwd: '/w/b' }),
      ], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')]), workspace('b', [sid('archived')])], [sid('archived')]),
    })
    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('blank'))
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('blank') })
    b.sessions.create.mockClear()
    b.sessions.retain.mockClear()
    const created = Promise.withResolvers<SessionId>()
    b.sessions.create.mockReturnValue(created.promise)
    const first = b.uiWorkspace.connectWorkspace(wid('b'))
    const second = b.uiWorkspace.connectWorkspace(wid('b'))
    expect(b.sessions.create).toHaveBeenCalledOnce()
    created.resolve(sid('new'))
    await expect(Promise.all([first, second])).resolves.toEqual([sid('new'), sid('new')])
    await expect(b.uiWorkspace.connectWorkspace(wid('missing'))).rejects.toThrow('unknown workspace')
    expect(b.sessions.retain).not.toHaveBeenCalled()
  })

  it('reuses a mounted blank on default New Session and creates fresh only when requested', async () => {
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
    })
    b.uiWorkspace.startSession(wid('a'))
    await vi.waitFor(() => {
      expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('blank') })
    })
    await vi.waitFor(() => { expect(b.sessions.retain).toHaveBeenCalledWith(sid('blank'), expect.anything()) })
    b.sessions.create.mockClear()
    b.uiWorkspace.startSession(wid('a'), { fresh: true })
    await vi.waitFor(() => {
      expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a') })
    })
  })

  it('skips blank dedicated Sessions when connecting to a Workspace', async () => {
    const b = bench({
      sessions: sessionState([
        summary('creator', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'automation-rule' } }),
        summary('ordinary', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'standard' } }),
      ], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('creator'), sid('ordinary')])]),
    })
    b.uiWorkspace.registerBlankReuseGuard(session => session.projectionValues?.agentPreset === 'automation-rule')

    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('ordinary'))
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('ordinary') })
  })

  it('reports a refused explicit Session creation through the Workspace notice', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a')]), sessions: sessionState() })
    // Startup restoration creates its own Session first and stays quiet on failure (pinned above).
    await vi.waitFor(() => { expect(b.sessions.retain).toHaveBeenCalledOnce() })
    b.sessions.retain.mockClear()
    expect(b.notify).not.toHaveBeenCalled()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const refused = new SessionCreateError(new RemoteError(
      'agent-preset/invalid',
      'agent-presets: preset "broken" failed to mount: row "workflow-ptc" names a plugin that cannot be resolved',
      { agentPreset: 'broken', reason: 'row "workflow-ptc" names a plugin that cannot be resolved' },
    ), undefined)
    b.sessions.create.mockRejectedValueOnce(refused)
    b.uiWorkspace.startSession(wid('a'))
    await vi.waitFor(() => {
      expect(b.notify).toHaveBeenCalledExactlyOnceWith({
        kind: 'createFailed',
        message: 'agent-preset/invalid: agent-presets: preset "broken" failed to mount: row "workflow-ptc" names a plugin that cannot be resolved',
      })
    })
    expect(warning).toHaveBeenCalledExactlyOnceWith('new session failed:', refused)
    expect(b.sessions.retain).not.toHaveBeenCalled()

    // The hero picker reaches the same creation through openWorkspace; a
    // failure that is not a Host refusal keeps its own message.
    b.sessions.create.mockRejectedValueOnce(new Error('create failed'))
    await expect(b.uiWorkspace.openWorkspace(wid('a'))).rejects.toThrow('create failed')
    expect(b.notify).toHaveBeenLastCalledWith({ kind: 'createFailed', message: 'create failed' })
    b.sessions.create.mockRejectedValueOnce('rejected without an Error')
    await expect(b.uiWorkspace.openWorkspace(wid('a'))).rejects.toBe('rejected without an Error')
    expect(b.notify).toHaveBeenLastCalledWith({ kind: 'createFailed', message: 'rejected without an Error' })
    expect(b.notify).toHaveBeenCalledTimes(3)
  })

  it('uses only an explicit Workspace or the recent-Workspace policy for new Sessions', async () => {
    const current = summary('current', { cwd: '/w/current-home', updatedAt: 1 })
    const recent = summary('recent', { cwd: '/w/recent-home', updatedAt: 2 })
    const b = bench({
      sessions: sessionState([current, recent]),
      workspaces: workspaceState([
        workspace('old'),
        workspace('current-home', [current.id]),
        workspace('recent-home', [recent.id]),
      ]),
    })
    b.uiWorkspace.startSession(wid('old'))
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenLastCalledWith(sid('created-old'), { source: 'mainView' })
    })
    b.uiWorkspace.openSession(current.id)
    b.uiWorkspace.startSession()
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenLastCalledWith(sid('created-current-home'), { source: 'mainView' })
    })
    const recentOnly = bench({
      sessions: sessionState([current, recent]),
      workspaces: workspaceState([
        workspace('current-home', [current.id]),
        workspace('recent-home', [recent.id]),
      ]),
    })
    recentOnly.uiWorkspace.startSession()
    await vi.waitFor(() => {
      expect(recentOnly.sessions.retain).toHaveBeenLastCalledWith(sid('created-recent-home'), { source: 'mainView' })
    })
    b.sessions.create.mockRejectedValueOnce(new Error('create failed'))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    b.uiWorkspace.startSession(wid('recent-home'))
    await vi.waitFor(() => { expect(warning).toHaveBeenCalledWith('new session failed:', expect.any(Error)) })
    const empty = bench()
    empty.uiWorkspace.startSession()
    expect(empty.selectPanel).toHaveBeenCalledWith(null)

    const missingMember = bench({
      sessions: sessionState(),
      workspaces: workspaceState([
        workspace('older', [sid('missing')], '2026-01-01T00:00:00.000Z'),
        workspace('newer', [], '2026-02-01T00:00:00.000Z'),
      ]),
    })
    missingMember.uiWorkspace.startSession()
    await vi.waitFor(() => {
      expect(missingMember.sessions.create).toHaveBeenCalledWith({ workspaceId: wid('newer') })
    })
  })

  it('opens nothing when a New Session request has no Workspace to open', () => {
    const b = bench()

    b.uiWorkspace.startSession()

    expect(b.selectPanel).toHaveBeenCalledWith(null)
  })

  it('offers the source of a contextual Conversation and drops it when another Session opens', () => {
    const b = bench()
    const source = { id: 'project:17', label: 'Project', restore: vi.fn() }
    b.uiWorkspace.openSession(sid('from-project'), { source, label: 'Planning' })
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: sid('from-project'), label: 'Planning' })
    expect(b.uiWorkspace.conversationSource.getSnapshot()).toBe(source)
    b.uiWorkspace.openSession(sid('other'))
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: sid('other') })
    expect(b.uiWorkspace.conversationSource.getSnapshot()).toBeUndefined()
  })

  it('names the startup Session without revealing the Conversation or offering a return source', () => {
    persistSelection({ sessionId: sid('restored') })
    const b = bench({ workspaces: workspaceState(), sessions: sessionState([summary('restored')]) })
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: sid('restored') })
    expect(b.uiWorkspace.conversationSource.getSnapshot()).toBeUndefined()
    expect(b.selectPanel).not.toHaveBeenCalled()
  })

  it('keeps the Conversation name but leaves the return source alone while a panel covers a restored Session', () => {
    persistSelection({ sessionId: sid('restored') })
    const b = bench({ workspaces: workspaceState() })
    vi.spyOn(b.layout.panelInfo, 'getSnapshot').mockReturnValue({ activePanelId: 'other-panel' as MainPanelId })
    const source = { id: 'project:17', label: 'Project', restore: vi.fn() }
    b.uiWorkspace.conversationSource.set(source)
    b.sessions.list.set(sessionState([summary('restored')]))
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: sid('restored') })
    expect(b.uiWorkspace.conversationSource.getSnapshot()).toBe(source)
  })

  it('drops an opener source and heading when the Host connection is replaced', async () => {
    const b = bench()
    b.ctx.emit('connection/reset')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({})
    const source = { id: 'project:17', label: 'Project', restore: vi.fn() }
    b.uiWorkspace.openSession(sid('held'), { source, label: 'Planning' })
    b.ctx.emit('connection/reset')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: sid('held') })
    expect(b.uiWorkspace.conversationSource.getSnapshot()).toBeUndefined()
    b.workspaces.onArchive = async () => {}
    await b.uiWorkspace.deleteSession(sid('held'))
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({})
  })

  it('stops excluding blank Sessions once the reuse guard is disposed', async () => {
    const b = bench({
      sessions: sessionState([summary('guarded', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('guarded')])]),
    })
    b.uiWorkspace.registerBlankReuseGuard(() => true)()
    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('guarded'))
  })

  it('opens a started Session under the caller source and heading', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a')]), sessions: sessionState([], 'pending') })
    const source = { id: 'project:17', label: 'Project', restore: vi.fn() }
    b.uiWorkspace.startSession(wid('a'), { source, label: 'Planning' })
    await vi.waitFor(() => {
      expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: sid('created-a'), label: 'Planning' })
    })
    expect(b.uiWorkspace.conversationSource.getSnapshot()).toBe(source)
  })

  it('reports an empty-hero request that no Conversation service can prepare', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const b = bench({ conversation: false, workspaces: workspaceState([workspace('a')]), sessions: sessionState([], 'pending') })
    const copy = { title: 'Creator', description: 'Create a task', suggestions: [] }
    b.uiWorkspace.startSession(wid('a'), { emptyHero: { en: copy, zh: copy } })
    await vi.waitFor(() => { expect(warning).toHaveBeenCalled() })
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({})
  })

  describe('startSession draft initialization', () => {
    it('prepares the creator hero on a fresh retained Session before navigation', async () => {
      const blank = summary('blank', { blank: true, cwd: '/w/a' })
      const b = bench({ workspaces: workspaceState([workspace('a', [blank.id])]), sessions: sessionState([blank], 'pending') })
      const copy = { title: 'Creator', description: 'Create a task', suggestions: [] }
      const emptyHero = { en: copy, zh: copy }
      const onPrepared = vi.fn(() => { expect(b.setEmptyHero).toHaveBeenCalledOnce() })
      b.uiWorkspace.startSession(wid('a'), { emptyHero, onPrepared })
      await vi.waitFor(() => { expect(onPrepared).toHaveBeenCalledOnce() })
      expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a') })
      expect(b.setEmptyHero).toHaveBeenCalledExactlyOnceWith(b.sessions.retained[0]?.reference.binding, emptyHero)
      expect(b.requestDraftInitialization).not.toHaveBeenCalled()
    })

    it.each<{ name: string; options: DraftInitializationOptions }>([
      { name: 'plain text', options: { prompt: '草稿 🧭\nsecond line', clearPreviousDraft: true } },
      { name: 'empty text', options: { prompt: '' } },
      { name: 'clear without prompt', options: { clearPreviousDraft: true } },
      { name: 'reference-like text', options: { prompt: '🧭 @notes.md' } },
    ])('prepares $name on the retained target before replacing the current selection', async ({ options }) => {
      const backing = persistSelection({})
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
      b.uiWorkspace.openSession(sid('previous'))
      const previous = b.sessions.retained[0]!
      b.selectPanel.mockClear()
      b.sessions.create.mockResolvedValueOnce(sid('actual-target'))
      b.requestDraftInitialization.mockImplementation((binding) => {
        const target = b.sessions.retained[1]!
        expect(binding).toBe(target.reference.binding)
        expect(binding.sessionId).toBe(sid('actual-target'))
        expect(target.release).not.toHaveBeenCalled()
        expect(previous.release).not.toHaveBeenCalled()
        expect(JSON.parse(backing.get('orsus.sessions.current')!)).toEqual({ sessionId: sid('previous') })
        expect(b.selectPanel).not.toHaveBeenCalled()
        return 'applied'
      })

      const onPrepared = vi.fn((id: SessionId) => {
        expect(id).toBe(sid('actual-target'))
        expect(b.requestDraftInitialization).toHaveBeenCalledOnce()
        expect(b.selectPanel).not.toHaveBeenCalled()
      })
      b.uiWorkspace.startSession(wid('a'), { ...options, onPrepared })
      await lastOpening(opening)

      expect(onPrepared).toHaveBeenCalledOnce()
      expect(b.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(b.sessions.retained[1]!.reference.binding, options)
      expect(b.sessions.binding).toHaveBeenCalledExactlyOnceWith(sid('actual-target'))
      expect(previous.release).toHaveBeenCalledOnce()
      expect(b.sessions.retained[1]!.release).not.toHaveBeenCalled()
      expect(JSON.parse(backing.get('orsus.sessions.current')!)).toEqual({ sessionId: sid('actual-target') })
      expect(b.notify).not.toHaveBeenCalled()
    })

    it.each(['workspace', 'unfiled'] as const)('moves text entered while the Host prepares a new %s Session before showing it', async (kind) => {
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      b.uiWorkspace.openSession(sid('previous'))
      const previous = b.sessions.retained[0]!
      const created = Promise.withResolvers<SessionId>()
      b.sessions.create.mockReturnValueOnce(created.promise)
      b.moveEntered.mockImplementation(() => {
        expect(previous.release).not.toHaveBeenCalled()
        expect(b.uiWorkspace.mainConversation.getSnapshot().sessionId).toBe(sid('previous'))
        return true
      })
      const opening = kind === 'workspace' ? b.uiWorkspace.openWorkspace(wid('a')) : b.uiWorkspace.openUnfiledSession()
      expect(b.followDraft).toHaveBeenCalledExactlyOnceWith(previous.reference.binding)
      expect(b.moveEntered).not.toHaveBeenCalled()
      created.resolve(sid('new'))
      await opening
      expect(b.moveEntered).toHaveBeenCalledExactlyOnceWith(b.sessions.retained[1]!.reference.binding)
      expect(b.uiWorkspace.mainConversation.getSnapshot().sessionId).toBe(sid('new'))
    })

    it('leaves entered text where it is when the new Session cannot be created', async () => {
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      b.uiWorkspace.openSession(sid('previous'))
      b.sessions.create.mockRejectedValueOnce(new Error('refused'))
      await expect(b.uiWorkspace.openWorkspace(wid('a'))).rejects.toThrow('refused')
      expect(b.moveEntered).not.toHaveBeenCalled()
    })

    it.each([undefined, {}, { clearPreviousDraft: false }])('does not invoke the draft API for default options %j', async (options) => {
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')

      b.uiWorkspace.startSession(wid('a'), options)
      if (options === undefined) await vi.waitFor(() => { expect(b.sessions.retain).toHaveBeenCalledOnce() })
      else await lastOpening(opening)

      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('created-a'), { source: 'mainView' })
      expect(b.sessions.binding).not.toHaveBeenCalled()
      expect(b.requestDraftInitialization).not.toHaveBeenCalled()
      expect(b.notify).not.toHaveBeenCalled()
    })

    it('opens the retained target when its draft is preserved', async () => {
      const backing = persistSelection({})
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
      b.uiWorkspace.openSession(sid('previous'))
      b.requestDraftInitialization.mockReturnValue('preserved')

      b.uiWorkspace.startSession(wid('a'), { prompt: 'keep the existing draft' })
      await lastOpening(opening)

      expect(b.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(
        b.sessions.retained[1]!.reference.binding, { prompt: 'keep the existing draft' },
      )
      expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
      expect(b.sessions.retained[1]!.release).not.toHaveBeenCalled()
      expect(JSON.parse(backing.get('orsus.sessions.current')!)).toEqual({ sessionId: sid('created-a') })
      expect(b.notify).not.toHaveBeenCalled()
    })

    it('prepares a fresh preset draft without naming or editing an existing blank', async () => {
      const existing = sid('existing-blank')
      const current = sid('current-session')
      persistSelection({ sessionId: current })
      const b = bench({
        workspaces: workspaceState([workspace('a', [existing, current])]),
        sessions: sessionState([summary(existing, { blank: true, cwd: '/w/a' }), summary(current)]),
      })
      b.sessions.create.mockResolvedValueOnce(sid('creator-draft'))
      b.uiWorkspace.startSession(wid('a'), { prompt: 'Review this preset', agentPreset: 'creator', fresh: true })
      await vi.waitFor(() => {
        expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), agentPreset: 'creator' })
        expect(b.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(
          b.sessions.retained.at(-1)?.reference.binding, { prompt: 'Review this preset' },
        )
      })
    })

    it('captures prompt text and clear intent before asynchronous Session creation', async () => {
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const created = Promise.withResolvers<SessionId>()
      b.sessions.create.mockReturnValueOnce(created.promise)
      const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
      const options = {
        prompt: '🧭 @notes.md',
        clearPreviousDraft: true,
      }
      const expected = { ...options }
      b.uiWorkspace.startSession(wid('a'), options)
      const completion = lastOpening(opening)
      expect(b.sessions.create).toHaveBeenCalledOnce()
      expect(b.requestDraftInitialization).not.toHaveBeenCalled()

      options.clearPreviousDraft = false
      options.prompt = 'caller replaced the prompt'
      created.resolve(sid('captured'))
      await completion

      expect(b.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(
        b.sessions.retained[0]!.reference.binding, expected,
      )
      expect(b.requestDraftInitialization.mock.calls[0]![1]).not.toBe(options)
    })

    it.each(['workspace', 'session', 'panel', 'disposal'] as const)(
      'never initializes a pending target superseded by %s', async (kind) => {
        const b = bench({ workspaces: workspaceState([workspace('a'), workspace('b')]) })
        const created = Promise.withResolvers<SessionId>()
        b.sessions.create.mockReturnValueOnce(created.promise)
        const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
        b.uiWorkspace.startSession(wid('a'), { prompt: 'late draft' })
        const completion = lastOpening(opening)
        expect(b.sessions.create).toHaveBeenCalledOnce()
        expect(b.requestDraftInitialization).not.toHaveBeenCalled()

        if (kind === 'workspace') {
          b.uiWorkspace.startSession(wid('b'), { prompt: 'chosen draft' })
          await lastOpening(opening)
        } else if (kind === 'session') b.uiWorkspace.openSession(sid('chosen'))
        else if (kind === 'panel') b.layout.selectPanel('other-panel' as MainPanelId)
        else await b.ctx.fiber.dispose()
        created.resolve(sid('late'))
        await completion

        expect(b.sessions.retained.some(item => item.reference.sessionId === sid('late'))).toBe(false)
        expect(b.sessions.binding).not.toHaveBeenCalledWith(sid('late'))
        if (kind === 'workspace') {
          expect(b.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(
            b.sessions.retained[0]!.reference.binding, { prompt: 'chosen draft' },
          )
        } else expect(b.requestDraftInitialization).not.toHaveBeenCalled()
        expect(b.notify).not.toHaveBeenCalled()
      },
    )

    it.each(['blocked', 'missing conversation', 'missing binding'] as const)(
      'keeps the previous selection and releases the target after %s', async (failure) => {
        const backing = persistSelection({})
        const b = bench({ workspaces: workspaceState([workspace('a')]), conversation: failure !== 'missing conversation' })
        const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        b.uiWorkspace.openSession(sid('previous'))
        b.selectPanel.mockClear()
        b.requestDraftInitialization.mockReturnValue('blocked')
        if (failure === 'missing binding') b.sessions.binding.mockReturnValueOnce(undefined)

        b.uiWorkspace.startSession(wid('a'), { prompt: 'unsent' })
        await expect(lastOpening(opening)).rejects.toThrow('Could not fill the draft. Please try again shortly.')

        expect(b.notify).toHaveBeenCalledExactlyOnceWith({
          kind: 'createFailed', message: 'Could not fill the draft. Please try again shortly.',
        })
        expect(warning).toHaveBeenCalledExactlyOnceWith('new session failed:', expect.any(Error))
        expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
        expect(b.sessions.retained[1]!.release).toHaveBeenCalledOnce()
        expect(b.sessions.binding(sid('created-a'))).toBeUndefined()
        expect(JSON.parse(backing.get('orsus.sessions.current')!)).toEqual({ sessionId: sid('previous') })
        expect(b.selectPanel).not.toHaveBeenCalled()
        expect(b.requestDraftInitialization).toHaveBeenCalledTimes(failure === 'blocked' ? 1 : 0)
      },
    )

    it('requests a Workspace without clearing the current selection when no Workspace is available', () => {
      const backing = persistSelection({})
      const b = bench()
      b.uiWorkspace.openSession(sid('ungrouped'))
      b.selectPanel.mockClear()

      b.uiWorkspace.startSession(undefined, { prompt: 'unsent' })

      expect(b.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'createFailed', message: 'Choose a workspace first.' })
      expect(b.sessions.create).not.toHaveBeenCalled()
      expect(b.requestDraftInitialization).not.toHaveBeenCalled()
      expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
      expect(JSON.parse(backing.get('orsus.sessions.current')!)).toEqual({ sessionId: sid('ungrouped') })
      expect(b.selectPanel).not.toHaveBeenCalled()
    })

    it('reports an unknown explicit Workspace without preparing a draft or changing selection', async () => {
      const backing = persistSelection({})
      const b = bench()
      const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      b.uiWorkspace.openSession(sid('previous'))
      b.selectPanel.mockClear()

      b.uiWorkspace.startSession(wid('missing'), { prompt: 'unsent' })
      await expect(lastOpening(opening)).rejects.toThrow('unknown workspace missing')

      expect(b.notify).toHaveBeenCalledExactlyOnceWith({
        kind: 'createFailed', message: 'uiWorkspace.connectWorkspace: unknown workspace missing',
      })
      expect(warning).toHaveBeenCalledExactlyOnceWith('new session failed:', expect.any(Error))
      expect(b.requestDraftInitialization).not.toHaveBeenCalled()
      expect(b.sessions.retained).toHaveLength(1)
      expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
      expect(JSON.parse(backing.get('orsus.sessions.current')!)).toEqual({ sessionId: sid('previous') })
      expect(b.selectPanel).not.toHaveBeenCalled()
    })
  })

  it('releases a prepared Workspace target when synchronous preparation supersedes it', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a')]) })

    await b.uiWorkspace.openWorkspace(wid('a'), () => {
      b.uiWorkspace.openSession(sid('override'))
    })

    expect(b.sessions.retained.map(item => item.reference.sessionId)).toEqual([
      sid('created-a'), sid('override'),
    ])
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    expect(b.sessions.retained[1]!.release).not.toHaveBeenCalled()
  })

  it('opens the most recent Workspace after both startup catalogs become ready', async () => {
    const b = bench()
    b.workspaces.list.set(workspaceState([
      workspace('newest', [], '2026-03-01T00:00:00.000Z'),
      workspace('same-time', [], '2026-03-01T00:00:00.000Z'),
      workspace('older', [], '2026-01-01T00:00:00.000Z'),
    ]))
    b.sessions.list.set(sessionState())
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledWith(sid('created-newest'), { source: 'mainView' })
    })
  })

  it('uses catalog order for Workspace connects without reading the saved selection', async () => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([
        summary('first', { blank: true, cwd: '/w/a' }),
        summary('saved', { blank: true, cwd: '/w/a' }),
      ], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('first'), sid('saved')])]),
    })
    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('first'))
  })

  it.each([
    { archived: true, cwd: '/w/a' },
    { archived: false, cwd: '/other' },
  ])('does not reclaim an ineligible saved blank: %j', async ({ archived, cwd }) => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd })]),
      workspaces: workspaceState([workspace('a', [sid('saved')])], archived ? [sid('saved')] : []),
    })
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('created-a'), { source: 'mainView' })
    })
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a') })
  })

  it('restores a saved ungrouped blank directly', () => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true })]),
      workspaces: workspaceState(),
    })
    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('saved'), { source: 'mainView' })
    expect(b.sessions.create).not.toHaveBeenCalled()
  })

  it('reclaims the saved blank before opening history, even when another blank is listed first', async () => {
    persistSelection({ sessionId: sid('saved') })
    const acquired = Promise.withResolvers<SessionId>()
    const b = bench({
      sessions: sessionState([
        summary('other', { blank: true, cwd: '/w/a' }),
        summary('saved', { blank: true, cwd: '/w/a' }),
      ]),
      workspaces: workspaceState([workspace('a', [sid('other'), sid('saved')])]),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(acquired.promise) },
    })
    await vi.waitFor(() => {
      expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('saved') })
    })
    expect(b.sessions.retain).not.toHaveBeenCalled()
    acquired.resolve(sid('saved'))
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('saved'), { source: 'mainView' })
    })
  })

  it.each(['saved', 'workspace'])('opens the Session the Host returns for the selected %s blank', async (source) => {
    if (source === 'saved') persistSelection({ sessionId: sid('held') })
    const b = bench({
      sessions: sessionState([
        summary('held', { blank: true, cwd: '/w/a' }),
        summary('free', { blank: true, cwd: '/w/a' }),
      ], source === 'saved' ? 'ready' : 'pending'),
      workspaces: workspaceState([workspace('a', [sid('held'), sid('free')])]),
      configureSessions: (sessions) => { sessions.create.mockResolvedValueOnce(sid('created-a')) },
    })
    if (source === 'saved') {
      await vi.waitFor(() => {
        expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('created-a'), { source: 'mainView' })
      })
    } else {
      await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('created-a'))
    }
    expect(b.sessions.create.mock.calls).toEqual([[{ workspaceId: wid('a'), sessionId: sid('held') }]])
  })

  it('reloads the projections of a blank the Host declined so a stale blank row is corrected', async () => {
    const b = bench({
      sessions: sessionState([summary('stale', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('stale')])]),
      configureSessions: (sessions) => { sessions.create.mockResolvedValueOnce(sid('fresh')) },
    })

    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('fresh'))

    expect(b.sessions.refreshProjections).toHaveBeenCalledExactlyOnceWith(sid('stale'))
  })

  it('leaves the projections of a reused blank to its own follow', async () => {
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
    })

    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('blank'))

    expect(b.sessions.refreshProjections).not.toHaveBeenCalled()
  })

  it('reports a failed projection reload of a declined blank without failing the connection', async () => {
    const failure = new Error('projection reader crashed')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = bench({
      sessions: sessionState([summary('stale', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('stale')])]),
      configureSessions: (sessions) => {
        sessions.create.mockResolvedValueOnce(sid('fresh'))
        sessions.refreshProjections.mockRejectedValueOnce(failure)
      },
    })

    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('fresh'))

    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledExactlyOnceWith('declined blank Session projection reload failed:', failure)
    })
  })

  it('restores a saved blank under the preset it recorded', async () => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'ptc' } })]),
      workspaces: workspaceState([workspace('a', [sid('saved')])]),
    })
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('saved'), { source: 'mainView' })
    })
    expect(b.sessions.create.mock.calls).toEqual([[{ workspaceId: wid('a'), sessionId: sid('saved'), agentPreset: 'ptc' }]])
  })

  it('restores a saved blank under the preset its log recorded when the listed value lags', async () => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'standard' } })]),
      workspaces: workspaceState([workspace('a', [sid('saved')])]),
      configureSessions: (sessions) => {
        sessions.refreshProjections.mockImplementation(async (id) => {
          sessions.list.update(state => ({
            ...state,
            byId: { ...state.byId, [id]: { ...state.byId[id]!, projectionValues: { agentPreset: 'ptc' } } },
          }))
        })
      },
    })
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('saved'), { source: 'mainView' })
    })
    expect(b.sessions.refreshProjections).toHaveBeenCalledExactlyOnceWith(sid('saved'))
    expect(b.sessions.create.mock.calls).toEqual([[{ workspaceId: wid('a'), sessionId: sid('saved'), agentPreset: 'ptc' }]])
  })

  it.each(['agent-preset/not-found', 'agent-preset/invalid'] as const)(
    'restores a saved blank under the default when its recorded preset fails with %s',
    async (code) => {
      persistSelection({ sessionId: sid('saved') })
      const b = bench({
        sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'liangshen' } })]),
        workspaces: workspaceState([workspace('a', [sid('saved')])]),
        configureSessions: (sessions) => {
          const refusal = code === 'agent-preset/not-found'
            ? new RemoteError(code, 'unknown preset', { agentPreset: 'liangshen', available: ['standard'] })
            : new RemoteError(code, 'activation failed', { agentPreset: 'liangshen', reason: 'activation failed' })
          sessions.create.mockRejectedValueOnce(new SessionCreateError(refusal, sid('saved')))
        },
      })
      await vi.waitFor(() => {
        expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('saved'), { source: 'mainView' })
      })
      expect(b.sessions.create.mock.calls).toEqual([
        [{ workspaceId: wid('a'), sessionId: sid('saved'), agentPreset: 'liangshen' }],
        [{ workspaceId: wid('a'), sessionId: sid('saved') }],
      ])
      expect(b.notify).not.toHaveBeenCalled()
    },
  )

  it('does not retry a saved blank restoration refused for another reason', async () => {
    persistSelection({ sessionId: sid('saved') })
    const refused = new SessionCreateError(new RemoteError('gateway/internal', 'read failed', {}), sid('saved'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'ptc' } })]),
      workspaces: workspaceState([workspace('a', [sid('saved')])]),
      configureSessions: (sessions) => { sessions.create.mockRejectedValueOnce(refused) },
    })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('initial Session restoration failed:', refused) })
    expect(b.sessions.create).toHaveBeenCalledOnce()
    expect(b.sessions.retain).not.toHaveBeenCalled()
  })

  it('requests the New Session preset from the Host with the reusable blank', async () => {
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
    })
    b.uiWorkspace.startSession(wid('a'), { agentPreset: 'ptc' })
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('blank'), { source: 'mainView' })
    })
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('blank'), agentPreset: 'ptc' })
  })

  it('coalesces only Workspace connections that request the same preset', async () => {
    const acquired = Promise.withResolvers<SessionId>()
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(acquired.promise) },
    })
    const plain = b.uiWorkspace.connectWorkspace(wid('a'))
    const creator = b.uiWorkspace.connectWorkspace(wid('a'), { agentPreset: 'ptc' })
    const again = b.uiWorkspace.connectWorkspace(wid('a'), { agentPreset: 'ptc' })
    expect(b.sessions.create.mock.calls).toEqual([
      [{ workspaceId: wid('a'), sessionId: sid('blank') }],
      [{ workspaceId: wid('a'), sessionId: sid('blank'), agentPreset: 'ptc' }],
    ])
    acquired.resolve(sid('blank'))
    await expect(Promise.all([plain, creator, again])).resolves.toEqual([sid('blank'), sid('blank'), sid('blank')])
  })

  it('does not join an earlier Workspace connection that a different preset request superseded', async () => {
    const earliest = Promise.withResolvers<SessionId>()
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
      configureSessions: (sessions) => { sessions.create.mockReturnValueOnce(earliest.promise) },
    })
    const plain = b.uiWorkspace.connectWorkspace(wid('a'))
    const creator = b.uiWorkspace.connectWorkspace(wid('a'), { agentPreset: 'ptc' })
    const latest = b.uiWorkspace.connectWorkspace(wid('a'))
    expect(b.sessions.create.mock.calls).toEqual([
      [{ workspaceId: wid('a'), sessionId: sid('blank') }],
      [{ workspaceId: wid('a'), sessionId: sid('blank'), agentPreset: 'ptc' }],
      [{ workspaceId: wid('a'), sessionId: sid('blank') }],
    ])
    earliest.resolve(sid('blank'))
    await expect(Promise.all([plain, creator, latest])).resolves.toEqual([sid('blank'), sid('blank'), sid('blank')])
  })

  it.each(['workspace', 'panel'])('does not let saved blank restoration replace a later %s navigation', async (target) => {
    persistSelection({ sessionId: sid('saved') })
    const acquired = Promise.withResolvers<SessionId>()
    const created = Promise.withResolvers<SessionId>()
    const acquisitionDone = vi.fn()
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a' })]),
      workspaces: workspaceState([workspace('a', [sid('saved')]), workspace('b')]),
      configureSessions: (sessions) => {
        sessions.create.mockImplementation(options => options?.sessionId === sid('saved')
          ? acquired.promise.then((id) => { acquisitionDone(); return id }) : created.promise)
      },
    })
    const opening = target === 'workspace' ? b.uiWorkspace.openWorkspace(wid('b')) : undefined
    if (target === 'panel') b.layout.selectPanel('other-panel' as MainPanelId)
    acquired.resolve(sid('saved'))
    await vi.waitFor(() => { expect(acquisitionDone).toHaveBeenCalledOnce() })
    expect(b.sessions.retain).not.toHaveBeenCalled()
    created.resolve(sid('created-b'))
    await opening
    expect(b.sessions.retain.mock.calls.map(([id]) => id)).toEqual(target === 'workspace' ? [sid('created-b')] : [])
  })

  it('coalesces overlapping blank acquisitions before starting history', async () => {
    const acquired = Promise.withResolvers<SessionId>()
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(acquired.promise) },
    })
    const first = b.uiWorkspace.connectWorkspace(wid('a'))
    const second = b.uiWorkspace.connectWorkspace(wid('a'))
    expect(b.sessions.create).toHaveBeenCalledOnce()
    acquired.resolve(sid('blank'))
    await expect(Promise.all([first, second])).resolves.toEqual([sid('blank'), sid('blank')])
  })

  it.each([
    new Error('filesystem denied'),
    'failed transport',
    new SessionCreateError(new RemoteError('gateway/internal', 'read failed', {}), sid('blank')),
  ])('does not replace a blank after a non-contention failure: %s', async (error) => {
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
      configureSessions: (sessions) => { sessions.create.mockRejectedValue(error) },
    })
    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).rejects.toBe(error)
    expect(b.sessions.create).toHaveBeenCalledOnce()
    expect(b.sessions.retain).not.toHaveBeenCalled()
  })

  it('waits for a new catalog before retrying failed startup blank acquisition', async () => {
    persistSelection({ sessionId: sid('blank') })
    const failure = new Error('read failed')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })]),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
      configureSessions: (sessions) => { sessions.create.mockRejectedValueOnce(failure) },
    })
    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledWith('initial Session restoration failed:', failure)
    })
    expect(b.sessions.retain).not.toHaveBeenCalled()
    b.sessions.list.set(b.sessions.list.getSnapshot())
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('blank'), { source: 'mainView' })
    })
  })

  it('settles empty startup without creating a Session on later catalog updates', () => {
    const b = bench({ sessions: sessionState(), workspaces: workspaceState() })
    b.workspaces.list.set(workspaceState([workspace('a')]))
    expect(b.sessions.create).not.toHaveBeenCalled()
  })

  it('clears a selected blank archived by a catalog update without reconnecting', () => {
    const b = bench({ sessions: sessionState([summary('blank', { blank: true })]) })
    b.uiWorkspace.openSession(sid('blank'))
    b.workspaces.list.set(workspaceState([workspace('a', [sid('blank')])], [sid('blank')]))
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    expect(b.sessions.create).not.toHaveBeenCalled()
  })

  it('does not let a pending startup Workspace replace a manual Session selection', async () => {
    const created = Promise.withResolvers<SessionId>()
    const b = bench({
      workspaces: workspaceState([workspace('a')]),
      sessions: sessionState(),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(created.promise) },
    })
    b.uiWorkspace.openSession(sid('chosen'))

    created.resolve(sid('automatic'))
    await b.uiWorkspace.connectWorkspace(wid('a'))

    expect(b.sessions.retain.mock.calls.map(([target]) => target)).toEqual([sid('chosen')])
  })

  it('keeps a chosen panel and pending navigation when initial connection finishes', async () => {
    const created = Promise.withResolvers<SessionId>()
    const b = bench({
      workspaces: workspaceState([workspace('a')]),
      sessions: sessionState(),
      configureSessions: (sessions) => { sessions.create.mockReturnValueOnce(created.promise) },
    })
    const panel = 'other-panel' as MainPanelId
    b.layout.selectPanel(panel)
    const navigation = b.layout.beginNavigation()
    created.resolve(sid('restored'))
    await b.uiWorkspace.connectWorkspace(wid('a'))
    expect(b.sessions.retained).toHaveLength(0)
    expect(b.selectPanel.mock.calls).toEqual([[panel]])
    expect(navigation.aborted).toBe(false)
  })

  it('keeps a chosen panel when the saved target becomes discoverable', () => {
    const saved = sid('saved')
    persistSelection({ sessionId: saved })
    const b = bench({ workspaces: workspaceState(), sessions: sessionState([], 'pending') })
    const panel = 'other-panel' as MainPanelId
    b.layout.selectPanel(panel)
    b.sessions.list.set(sessionState([summary('saved')]))
    expect(b.sessions.retained[0]!.reference.sessionId).toBe(saved)
    expect(b.selectPanel.mock.calls).toEqual([[panel]])
  })

  it('restores a persisted subagent address without a parent catalog', () => {
    const address: SubagentAddress = {
      parentSessionId: sid('parent'),
      childSessionId: sid('child'),
      mode: 'continuable',
    }
    persistSelection({ sessionId: address.childSessionId, subagentAddress: address })

    const b = bench({
      workspaces: workspaceState(),
      sessions: sessionState(),
    })

    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(address, { source: 'mainView' })
    expect(b.sessions.refreshProjections).not.toHaveBeenCalled()
  })

  it('persists a catalog-resolved address after string subagent navigation', () => {
    const address: SubagentAddress = {
      parentSessionId: sid('parent'),
      childSessionId: sid('child'),
      mode: 'continuable',
    }
    const backing = persistSelection({})
    const b = bench({
      configureSessions: (sessions) => { sessions.subagentAddress.mockReturnValue(address) },
    })

    b.uiWorkspace.openSession(address.childSessionId)

    expect(JSON.parse(backing.get('orsus.sessions.current')!)).toEqual({
      sessionId: address.childSessionId,
      subagentAddress: address,
    })
  })

  it('reports and retries a failed persisted Session restoration', async () => {
    const failure = new Error('restore failed')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const sessions = sessionState([summary('saved')])
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      workspaces: workspaceState(),
      sessions,
      configureSessions: (face) => {
        face.retain.mockImplementationOnce(() => { throw failure })
      },
    })

    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledWith('initial Session restoration failed:', failure)
    })
    b.sessions.list.set(sessions)

    expect(b.sessions.retain).toHaveBeenCalledTimes(2)
    expect(b.sessions.retained).toHaveLength(1)
    expect(b.sessions.retained[0]!.reference.sessionId).toBe(sid('saved'))
  })

  it('replaces the open Session when the next catalog still lists other Sessions', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a')]) })
    b.uiWorkspace.openSession(sid('current'))
    b.sessions.list.set(sessionState([summary('current')]))
    b.sessions.list.set(sessionState([summary('other')]))
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    await vi.waitFor(() => { expect(b.sessions.create).toHaveBeenCalled() })
  })

  it('leaves a selected page in front when the Session behind it is no longer listed', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a')]) })
    b.uiWorkspace.openSession(sid('current'))
    b.sessions.list.set(sessionState([summary('current')]))
    b.layout.selectPanel('other-panel' as MainPanelId)
    b.selectPanel.mockClear()
    b.sessions.list.set(sessionState([summary('other')]))
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    await vi.waitFor(() => { expect(b.sessions.create).toHaveBeenCalled() })
    expect(b.selectPanel).not.toHaveBeenCalled()
    expect(b.panel.getSnapshot().activePanelId).toBe('other-panel')
  })

  it('leaves an open Session when another account catalog replaces it, then opens one when sessions return', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a')]) })
    b.uiWorkspace.openSession(sid('current'))
    b.sessions.list.set(sessionState([summary('current')], 'pending'))
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
    b.sessions.list.set(sessionState([summary('current')]))
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
    b.sessions.list.set(sessionState([summary('current'), summary('other')]))
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
    b.sessions.list.set(sessionState([]))
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    expect(b.sessions.create).not.toHaveBeenCalled()
    b.sessions.list.set(sessionState([summary('next')]))
    await vi.waitFor(() => { expect(b.sessions.create).toHaveBeenCalled() })
  })

  it('keeps a subagent while its parent stays listed and leaves when that parent does', () => {
    const address: SubagentAddress = {
      parentSessionId: sid('parent'), childSessionId: sid('child'), mode: 'continuable',
    }
    const b = bench({
      configureSessions: (sessions) => { sessions.subagentAddress.mockReturnValue(address) },
    })
    b.uiWorkspace.openSession(address.childSessionId)
    b.sessions.list.set(sessionState([summary('parent')]))
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
    b.sessions.list.set(sessionState([summary('parent')]))
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
    b.sessions.list.set(sessionState([]))
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
  })

  it('keeps the open Session in view when an external archive snapshot arrives', () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('current'))

    b.workspaces.list.set(workspaceState([], [sid('current')]))

    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
    expect(b.selectPanel).toHaveBeenCalledOnce()
  })

  it('keeps the open Session in view after archiving it', async () => {
    const b = bench()
    b.workspaces.onArchive = async () => {}
    b.uiWorkspace.openSession(sid('current'))

    await b.uiWorkspace.archiveSession(sid('current'))

    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
    expect(b.selectPanel).toHaveBeenCalledOnce()
  })

  it('forwards archive commands and preserves failures', async () => {
    const idle = sid('idle')
    const b = bench()

    await b.uiWorkspace.archiveSession(idle)
    expect(b.workspaces.archiveCalls).toEqual([idle])

    b.workspaces.onArchive = () => Promise.reject(new Error('archive rejected'))
    await expect(b.uiWorkspace.archiveSession(idle)).rejects.toThrow('archive rejected')
    expect(b.workspaces.archiveCalls).toEqual([idle, idle])
  })

  it('forwards unarchive commands and preserves failures', async () => {
    const idle = sid('idle')
    const b = bench()

    await b.uiWorkspace.unarchiveSession(idle)
    expect(b.workspaces.unarchiveCalls).toEqual([idle])

    b.workspaces.onUnarchive = () => Promise.reject(new Error('unarchive rejected'))
    await expect(b.uiWorkspace.unarchiveSession(idle)).rejects.toThrow('unarchive rejected')
    expect(b.workspaces.unarchiveCalls).toEqual([idle, idle])
  })

  it('passes directory operations to the Host and preserves structured browse failures', async () => {
    const b = bench()
    b.directoryPicker.onPick = () => Promise.resolve({ ok: true, value: '/w/alpha' })
    await expect(b.uiWorkspace.pickDirectory()).resolves.toBe('/w/alpha')
    b.directoryPicker.onPick = () => Promise.resolve({ ok: true, value: null })
    await expect(b.uiWorkspace.pickDirectory()).resolves.toBeNull()
    expect(b.directoryPicker.callsOf('pick')).toEqual([{}, {}])

    await expect(b.uiWorkspace.listDirectory()).resolves.toEqual(listing)
    await expect(b.uiWorkspace.listDirectory('/home/u')).resolves.toEqual(listing)
    expect(b.directoryPicker.callsOf('list')).toEqual([{ path: undefined }, { path: '/home/u' }])
    await expect(b.uiWorkspace.createDirectory('/home/u', 'new')).resolves.toBe('/home/u/new')
    expect(b.directoryPicker.callsOf('createDirectory')).toEqual([{ path: '/home/u', name: 'new' }])
    b.directoryPicker.onPick = () => Promise.resolve({
      ok: false, error: new RemoteError('gateway/internal', 'no chooser', {}),
    })
    await expect(b.uiWorkspace.pickDirectory()).rejects.toThrow('directory picker failed: no chooser')
    b.directoryPicker.onList = () => Promise.resolve({
      ok: false, error: new RemoteError('directory-picker/unreadable', 'denied', { path: '/private' }),
    })
    const listFailure = b.uiWorkspace.listDirectory('/private')
    await expect(listFailure).rejects.toBeInstanceOf(DirectoryBrowseError)
    await expect(listFailure).rejects.toMatchObject({ rpcError: { code: 'directory-picker/unreadable' } })
    b.directoryPicker.onCreateDirectory = () => Promise.resolve({
      ok: false, error: new RemoteError('directory-picker/exists', 'taken', { path: '/home/u/new' }),
    })
    await expect(b.uiWorkspace.createDirectory('/home/u', 'new')).rejects.toMatchObject({
      rpcError: { code: 'directory-picker/exists' },
    })
  })
})

describe('UiWorkspaceService Conversation address', () => {
  const alpha = sid('alpha-session')
  const beta = sid('beta-session')
  const blank = sid('blank-session')
  const saved = async (hash: string, sessions = [summary('alpha-session'), summary('beta-session')], archived: readonly SessionId[] = []) => {
    persistSelection({ sessionId: alpha })
    const b = bench({
      hash,
      workspaces: workspaceState([workspace('w', sessions.map(item => item.id))], archived),
      sessions: sessionState(sessions),
    })
    await setImmediate()
    return b
  }

  it('opens the addressed Session at startup instead of the saved one', async () => {
    const b = await saved('#/session/open/beta-session')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: beta })
    expect(b.writes).toEqual([])
  })

  it('names the saved Session in a bare Conversation address without adding history', async () => {
    const b = await saved('#/session')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: alpha })
    expect(b.writes).toEqual(['replace #/session/open/alpha-session'])
  })

  it('holds the notice of a requested Session against catalog updates until something else is opened', async () => {
    const b = await saved('#/session')
    b.panel.set({ activePanelId: 'projects' as MainPanelId })
    const opening = b.uiWorkspace.beginSessionOpening()
    expect(b.panel.getSnapshot().activePanelId).toBeNull()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ opening: {} })
    b.sessions.list.update(state => ({ ...state }))
    await setImmediate()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ opening: {} })
    expect(opening.superseded).toBe(false)
    const retry = vi.fn()
    opening.failed('disk is full', retry)
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ opening: { failure: { detail: 'disk is full', retry } } })
    b.uiWorkspace.openSession(beta)
    expect(opening.superseded).toBe(true)
    opening.unavailable()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: beta })
  })

  it('keeps a refused request on the page instead of restoring the previous Session', async () => {
    const b = await saved('#/session')
    const opening = b.uiWorkspace.beginSessionOpening()
    opening.unavailable()
    opening.failed(undefined, vi.fn())
    b.sessions.list.update(state => ({ ...state }))
    await setImmediate()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ unavailable: true, opening: {} })
  })

  it('adds a history entry per opened Session and follows the address back', async () => {
    const b = await saved('#/session')
    b.writes.length = 0
    b.uiWorkspace.openSession(beta)
    expect(b.writes).toEqual(['push #/session/open/beta-session'])
    b.hash!.set('#/session/open/alpha-session')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: alpha })
    expect(b.writes).toHaveLength(1)
  })

  it('leaves an open Session for an empty Conversation when no Workspace can take a new one', async () => {
    persistSelection({ sessionId: alpha })
    const b = bench({ hash: '#/session/open/alpha-session', workspaces: workspaceState([]), sessions: sessionState([summary('alpha-session')]) })
    await setImmediate()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: alpha })
    // Releasing a Session publishes the catalog again.
    b.sessions.retained[0]!.release.mockImplementationOnce(() => { b.sessions.list.set(sessionState([summary('alpha-session')])) })
    b.uiWorkspace.startSession()
    await setImmediate()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({})
    expect(b.hash!.getSnapshot()).toBe('#/session')
  })

  it('leaves the address of a covering panel alone until the Conversation is shown', async () => {
    const b = await saved('#/session')
    b.writes.length = 0
    b.panel.set({ activePanelId: 'home' as MainPanelId })
    b.hash!.set('#/home')
    b.uiWorkspace.openSession(beta)
    // Leaving the panel added the entry; the Session only names it.
    expect(b.writes).toEqual(['replace #/session/open/beta-session'])
  })

  it('opens an addressed archived Session', async () => {
    const b = await saved('#/session/open/beta-session', undefined, [beta])
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: beta })
    expect(b.hash!.getSnapshot()).toBe('#/session/open/beta-session')
  })

  it('reports an unknown Session, keeps its address, and recovers when the address changes', async () => {
    const hash = '#/session/open/missing'
    const b = await saved(hash)
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ unavailable: true })
    const shown = b.uiWorkspace.mainConversation.getSnapshot()
    b.sessions.list.update(state => ({ ...state }))
    await setImmediate()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toBe(shown)
    expect(b.hash!.getSnapshot()).toBe(hash)

    b.hash!.set('#/session/open/alpha-session')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: alpha })
  })

  it('opens an addressed Session once a later catalog lists it', async () => {
    const b = await saved('#/session/open/late')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ unavailable: true })
    const sessions = [summary('alpha-session'), summary('late')]
    b.workspaces.list.set(workspaceState([workspace('w', sessions.map(item => item.id))]))
    b.sessions.list.set(sessionState(sessions))
    await setImmediate()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: sid('late') })
  })

  it('clears the notice when the address drops the Session', async () => {
    const b = await saved('#/session/open/missing')
    b.hash!.set('#/session')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({})
    expect(b.hash!.getSnapshot()).toBe('#/session')
  })

  it('names a blank Session by its Workspace until its first message', async () => {
    const b = await saved('#/session/empty/w', [summary('alpha-session'), summary('blank-session', { blank: true, cwd: '/w/w' })])
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: blank })
    expect(b.hash!.getSnapshot()).toBe('#/session/empty/w')
    b.sessions.list.set(sessionState([summary('alpha-session'), summary('blank-session')]))
    expect(b.writes.at(-1)).toBe('replace #/session/open/blank-session')
  })

  it('adds no history when the address already names the New Session page', async () => {
    const b = await saved('#/session')
    b.sessions.create.mockReturnValue(Promise.withResolvers<SessionId>().promise)
    b.hash!.set('#/session/empty/w')
    b.writes.length = 0
    b.uiWorkspace.startSession(wid('w'))
    expect(b.writes).toEqual([])
    expect(b.hash!.getSnapshot()).toBe('#/session/empty/w')
  })

  it('names the New Session page while the Host is still preparing it, and returns when that fails', async () => {
    const b = await saved('#/session')
    const created = Promise.withResolvers<SessionId>()
    b.sessions.create.mockReturnValue(created.promise)
    b.writes.length = 0
    b.uiWorkspace.startSession(wid('w'))
    expect(b.writes).toEqual(['push #/session/empty/w'])
    // A catalog update during the wait leaves the announced address in place.
    b.sessions.list.update(state => ({ ...state }))
    expect(b.hash!.getSnapshot()).toBe('#/session/empty/w')
    expect(b.sessions.create).toHaveBeenCalledTimes(1)
    created.reject(new Error('refused'))
    await setImmediate()
    expect(b.writes).toEqual(['push #/session/empty/w', 'replace #/session/open/alpha-session'])
  })

  it('keeps the New Session page named while the Workspace does not yet list the created Session', async () => {
    const b = await saved('#/session')
    const path = b.workspaces.list.getSnapshot().items[0]!.path
    b.sessions.create.mockImplementation(async () => {
      const fresh = summary('fresh', { blank: true, cwd: path })
      b.sessions.list.update(state => ({ ...state, ids: [...state.ids, fresh.id], byId: { ...state.byId, [fresh.id]: fresh } }))
      return fresh.id
    })
    b.writes.length = 0
    b.uiWorkspace.startSession(wid('w'))
    await setImmediate()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: sid('fresh') })
    expect(b.writes).toEqual(['push #/session/empty/w'])
  })

  it('starts a Session in the Workspace a changed address names', async () => {
    const b = await saved('#/session')
    const start = vi.spyOn(b.uiWorkspace, 'startSession').mockReturnValue()
    b.hash!.set('#/session/empty/w')
    expect(start).toHaveBeenLastCalledWith(wid('w'))
    b.hash!.set('#/session/empty/unknown')
    expect(start).toHaveBeenLastCalledWith(undefined)
  })

  it('keeps a bare Conversation address on the shown Session, and reports a changed address naming none', async () => {
    const b = await saved('#/session/open/alpha-session')
    b.hash!.set('#/session')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: alpha })
    b.selectPanel.mockClear()
    b.hash!.set('#/session/open/missing')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ unavailable: true })
    expect(b.selectPanel).toHaveBeenCalledWith(null)
  })

  it('does not open an addressed Session the active Space does not offer', async () => {
    const b = await saved('#/session/open/alpha-session')
    b.uiWorkspace.spaceScope.register('test', createSnapshotStore<WorkspaceSpaceScope>({
      ...UNSCOPED_WORKSPACE_SPACE_SCOPE, activeSpaceId: 'space', primarySpaceId: 'space',
      foreignWorkspaceIds: new Set([wid('w')]),
    }))
    await setImmediate()
    b.hash!.set('#/session/open/beta-session')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ unavailable: true })
  })

  it('opens an addressed subagent Session only when the active Space offers its parent', async () => {
    const child = sid('child')
    const b = await saved('#/session/open/alpha-session')
    b.sessions.subagentAddress.mockImplementation(id => id === child
      ? { parentSessionId: beta, childSessionId: child, mode: 'continuable' as const } : undefined)
    const scope = createSnapshotStore<WorkspaceSpaceScope>({
      ...UNSCOPED_WORKSPACE_SPACE_SCOPE, activeSpaceId: 'space', primarySpaceId: 'space', foreignWorkspaceIds: new Set([wid('w')]),
    })
    b.uiWorkspace.spaceScope.register('test', scope)
    await setImmediate()
    b.hash!.set('#/session/open/child')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ unavailable: true })
    scope.set({ ...scope.getSnapshot(), foreignWorkspaceIds: new Set() })
    b.hash!.set('#/session/open/alpha-session')
    b.hash!.set('#/session/open/child')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: child })
  })

  it('leaves an address change alone while the catalog is still pending', () => {
    const b = bench({ hash: '#/session' })
    b.hash!.set('#/session/open/beta-session')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({})
    expect(b.sessions.retain).not.toHaveBeenCalled()
  })

  it('drops the addressed Workspace\'s blank Session when a choice overtakes its opening', async () => {
    persistSelection({})
    const created = Promise.withResolvers<SessionId>()
    const b = bench({
      hash: '#/session/empty/w',
      workspaces: workspaceState([workspace('w', [alpha])]),
      sessions: sessionState([summary('alpha-session')]),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(created.promise) },
    })
    b.uiWorkspace.openSession(alpha)
    created.resolve(sid('created-w'))
    await setImmediate()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: alpha })
    expect(b.sessions.retain).not.toHaveBeenCalledWith(sid('created-w'))
  })

  it('ignores another panel\'s address and stops following after disposal', async () => {
    const b = await saved('#/session')
    const { hash } = b
    hash!.set('#/home')
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: alpha })
    contexts.splice(contexts.indexOf(b.ctx), 1)
    await b.ctx.fiber.dispose()
    hash!.set('#/session/open/beta-session')
    expect(b.sessions.retain).not.toHaveBeenCalledWith(beta)
  })

  it('follows an address that changes while the first Session is still opening', async () => {
    persistSelection({})
    const created = Promise.withResolvers<SessionId>()
    const b = bench({
      hash: '#/session',
      workspaces: workspaceState([workspace('w', [alpha, beta])]),
      sessions: sessionState([summary('alpha-session'), summary('beta-session')]),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(created.promise) },
    })
    b.hash!.set('#/session/open/beta-session')
    created.resolve(sid('created-w'))
    await setImmediate()
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: beta })
    expect(b.hash!.getSnapshot()).toBe('#/session/open/beta-session')
  })

  it('reopens an unlisted subagent child Session via hash routing when its parent is admitted', async () => {
    const childId = sid('subagent-child-1')
    const subagentAddress = { parentSessionId: alpha, childSessionId: childId, mode: 'continuable' as const }
    const b = bench({
      hash: '#/session/open/subagent-child-1',
      workspaces: workspaceState([workspace('w', [alpha])]),
      sessions: sessionState([summary('alpha-session')]),
      configureSessions: (sessions) => {
        sessions.subagentAddress.mockImplementation((id: SessionId) => (id === childId ? subagentAddress : undefined))
      },
    })
    await setImmediate()
    expect(b.sessions.retain).toHaveBeenCalledWith(subagentAddress, { source: 'mainView' })
    expect(b.uiWorkspace.mainConversation.getSnapshot()).toEqual({ sessionId: childId })
  })
})
