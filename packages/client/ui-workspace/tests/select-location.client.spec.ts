import { setImmediate } from 'node:timers/promises'
import { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ISessions, SessionListState, SessionReference, SessionSummary,
} from '@moonweaveai/orsus-api-session-controller/client'
import type {
  IWorkspaces, WorkspaceId, WorkspaceLocation, WorkspaceSnapshot, WorkspaceView,
} from '@moonweaveai/orsus-api-workspace-controller/client'
import type { ClientRemote, DirectoryPickerTarget } from '@moonweaveai/orsus-api-remotes/client'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { LayoutController, type MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import type { RowToast } from '../src/client/contract/slots.ts'
import { UiWorkspaceService } from '../src/client/navigation.ts'
import { en, zh } from '../src/client/locales.ts'
import { createWorkspaceViewStore } from '../src/client/stores.ts'

const sid = (id: string): SessionId => SessionId(id)
const wid = (id: string): WorkspaceId => id as WorkspaceId

const HOST: WorkspaceLocation = { kind: 'host' }
const SSH_GPU: WorkspaceLocation = { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' }
const SSH_BUILD: WorkspaceLocation = { kind: 'ssh', profileId: 'build-1', hostLabel: 'build-box' }
const SSH_FRESH: WorkspaceLocation = { kind: 'ssh', profileId: 'fresh-1', hostLabel: 'fresh-box' }

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

class MutableSource<T> {
  private readonly listeners = new Set<() => void>()
  constructor(private value: T) {}
  getSnapshot(): T { return this.value }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  set(value: T): void {
    this.value = value
    for (const listener of [...this.listeners]) listener()
  }
  update(fn: (value: T) => T): void {
    this.set(fn(this.value))
  }
}

function makeWorkspace(
  id: string,
  path: string,
  sessionIds: readonly SessionId[] = [],
  location?: WorkspaceLocation,
  updatedAt = '2026-01-01T00:00:00.000Z',
): WorkspaceView {
  return {
    workspaceId: wid(id),
    path,
    title: path.split(/[/\\]/u).filter(Boolean).at(-1) ?? id,
    sessionIds,
    ...(location === undefined ? {} : { location }),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
  }
}

function makeSummary(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: sid(id),
    displayTitle: id,
    running: false,
    blank: true,
    updatedAt: 0,
    ...overrides,
    retainedBy: overrides.retainedBy ?? {},
  }
}

interface FixtureOptions {
  readonly workspaces?: readonly WorkspaceView[]
  readonly sessions?: readonly SessionSummary[]
  readonly projectionsBySession?: SessionListState['projectionsBySession']
  readonly targets?: readonly (DirectoryPickerTarget & { readonly defaultPath?: string })[]
  readonly activeSessionId?: SessionId
  readonly locale?: 'en' | 'zh'
}

function createFixture(options: FixtureOptions = {}) {
  const backing = new Map<string, string>()
  if (options.activeSessionId !== undefined) {
    backing.set('orsus.sessions.current', JSON.stringify({ sessionId: options.activeSessionId }))
  }
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value) },
    removeItem: (key: string) => { backing.delete(key) },
  })

  const ctx = new Context()
  contexts.push(ctx)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale(options.locale ?? 'en')
  ctx.effect(() => locale.register('workspace', { en, zh }))
  ctx.provide('locale', locale)

  const panel = createSnapshotStore<{ activePanelId: MainPanelId | null }>({ activePanelId: null })
  const layout = new LayoutController({
    selectPanel: (id) => { panel.set({ activePanelId: id }) },
    retainMainPanels: vi.fn(),
    setSidebar: vi.fn(),
    setNarrowExpanded: vi.fn(),
    toggleSidebar: vi.fn(),
    setViewportWidth: vi.fn(),
    setRightbar: vi.fn(),
    openRightbar: vi.fn(),
    closeRightbar: vi.fn(),
  }, () => true, panel)
  ctx.provide('layout', layout)
  ctx.effect(() => () => { layout.dispose() })

  const workspaceList = new MutableSource<WorkspaceSnapshot>({
    items: options.workspaces ?? [],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    phase: 'ready',
    state: 'idle',
    error: null,
  })

  const createWorkspace = vi.fn<IWorkspaces['create']>(async (request) => {
    const loc = (request as { readonly location?: WorkspaceLocation }).location
    const created = makeWorkspace(
      `ws-${workspaceList.getSnapshot().items.length + 1}`,
      request.path,
      [],
      loc,
    )
    workspaceList.update(state => ({ ...state, items: [...state.items, created] }))
    return created
  })

  class TestWorkspaces implements IWorkspaces {
    readonly list = workspaceList
    readonly initializeDefault = vi.fn<IWorkspaces['initializeDefault']>(async () => undefined)
    readonly create = createWorkspace
    declare readonly rename: IWorkspaces['rename']
    declare readonly delete: IWorkspaces['delete']
    declare readonly insertBefore: IWorkspaces['insertBefore']
    declare readonly insertSessionBefore: IWorkspaces['insertSessionBefore']
    readonly archiveSession = vi.fn<IWorkspaces['archiveSession']>(async () => undefined)
    readonly deleteSession = vi.fn<IWorkspaces['deleteSession']>(async () => undefined)
    readonly unarchiveSession = vi.fn<IWorkspaces['unarchiveSession']>(async () => undefined)
    readonly pinSession = vi.fn<IWorkspaces['pinSession']>(async () => undefined)
    readonly unpinSession = vi.fn<IWorkspaces['unpinSession']>(async () => undefined)
  }
  const workspaces = new TestWorkspaces()

  const summaries = options.sessions ?? []
  const sessionList = new MutableSource<SessionListState>({
    ids: summaries.map(item => item.id),
    byId: Object.fromEntries(summaries.map(item => [item.id, item])),
    phase: 'ready',
    projectionsBySession: options.projectionsBySession ?? {},
  })

  const retained = new Map<SessionId, SessionReference['binding']>()
  const createSession = vi.fn<ISessions['create']>(async (req) => {
    const createdId = req?.sessionId ?? sid(`s-${sessionList.getSnapshot().ids.length + 1}`)
    const ws = workspaceList.getSnapshot().items.find(item => item.workspaceId === req?.workspaceId)
    const createdSummary = makeSummary(createdId, { blank: true, ...(ws === undefined ? {} : { cwd: ws.path }) })
    sessionList.update(state => ({
      ...state,
      ids: state.ids.includes(createdId) ? state.ids : [...state.ids, createdId],
      byId: { ...state.byId, [createdId]: createdSummary },
    }))
    if (ws !== undefined && !ws.sessionIds.includes(createdId)) {
      workspaceList.update(state => ({
        ...state,
        items: state.items.map(item => item.workspaceId === ws.workspaceId
          ? { ...item, sessionIds: [...item.sessionIds, createdId] }
          : item),
      }))
    }
    return createdId
  })

  class TestSessions implements ISessions {
    readonly list = sessionList
    readonly create = createSession
    readonly fork = vi.fn<ISessions['fork']>(async () => sid('forked'))
    readonly forWork = vi.fn<ISessions['forWork']>()
    readonly refreshProjections = vi.fn<ISessions['refreshProjections']>(async () => undefined)
    readonly subagentAddress = vi.fn<ISessions['subagentAddress']>(() => undefined)
    readonly binding = vi.fn<ISessions['binding']>((id: SessionId) => retained.get(id))
    readonly retain = vi.fn<ISessions['retain']>((target) => {
      const id = typeof target === 'string' ? target : target.childSessionId
      const emptyProjection = { getSnapshot: (): unknown => undefined, subscribe: () => () => {} }
      const emptyEntries: readonly { readonly event: { readonly type: string } }[] = []
      const binding: SessionReference['binding'] = {
        sessionId: id,
        session: {
          sessionId: id,
          subscribe: () => () => {},
          getSnapshot: () => {
            const row = sessionList.getSnapshot().byId[id]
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
      retained.set(id, binding)
      const release = vi.fn(() => {
        if (retained.get(id) === binding) retained.delete(id)
      })
      return {
        sessionId: id,
        binding,
        ready: Promise.resolve(binding),
        release,
        [Symbol.dispose]: release,
      }
    })
    declare readonly using: ISessions['using']
    declare readonly retainInfo: ISessions['retainInfo']
    declare readonly searchResultLimit: ISessions['searchResultLimit']
    declare readonly refresh: ISessions['refresh']
    declare readonly search: ISessions['search']
    declare readonly scope: ISessions['scope']
    declare readonly scopeOf: ISessions['scopeOf']
    declare readonly sessionOf: ISessions['sessionOf']
  }
  const sessions = new TestSessions()

  const targets = options.targets ?? []
  const directoryPicker: ClientRemote['directoryPicker'] = {
    pick: vi.fn(async () => ({ ok: true as const, value: null })),
    list: vi.fn(),
    createDirectory: vi.fn(),
    listTargets: vi.fn(async () => ({ ok: true as const, value: targets as readonly DirectoryPickerTarget[] })),
    followTargets: () => { throw new Error('this test has no live target list') },
  }

  const notify = vi.fn<(toast: RowToast) => void>()
  const view = createWorkspaceViewStore().create()
  const uiWorkspace = new UiWorkspaceService(
    ctx,
    directoryPicker,
    workspaces,
    sessions,
    view.actions,
    notify,
    vi.fn(),
  )

  return {
    ctx,
    uiWorkspace,
    workspaceList,
    sessionList,
    createWorkspace,
    createSession,
    notify,
    locale,
  }
}

describe('UiWorkspaceService location truth and selectLocation', () => {
  it('updates currentFolder and locationOf synchronously before deferred Host promises resolve', async () => {
    const f = createFixture({
      workspaces: [makeWorkspace('w-host', '/Users/alice/orsus', [sid('s-blank')], HOST)],
      sessions: [makeSummary('s-blank', { blank: true, cwd: '/Users/alice/orsus' })],
      activeSessionId: sid('s-blank'),
    })
    await setImmediate()

    expect(f.uiWorkspace.currentFolder.getSnapshot()).toMatchObject({
      location: HOST,
      path: '/Users/alice/orsus',
      workspaceId: wid('w-host'),
      phase: 'ready',
      started: false,
    })

    const deferredCreate = Promise.withResolvers<WorkspaceView>()
    f.createWorkspace.mockImplementationOnce(() => deferredCreate.promise)

    const selecting = f.uiWorkspace.selectLocation({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
      sessionId: sid('s-blank'),
    })

    // Synchronous pending overlay before any microtask or network response settles.
    expect(f.uiWorkspace.currentFolder.getSnapshot()).toEqual({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
      phase: 'pending',
      started: false,
      switching: true,
    })
    expect(f.uiWorkspace.locationOf(sid('s-blank')).getSnapshot()).toEqual({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
      phase: 'pending',
      started: false,
      switching: true,
    })

    const createdWs = makeWorkspace('w-gpu', '/mnt/data2/webapp', [], SSH_GPU)
    f.workspaceList.update(state => ({ ...state, items: [...state.items, createdWs] }))
    deferredCreate.resolve(createdWs)
    await selecting

    const settledId = f.uiWorkspace.mainConversation.getSnapshot().sessionId!
    expect(f.uiWorkspace.currentFolder.getSnapshot()).toMatchObject({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
      workspaceId: wid('w-gpu'),
      phase: 'ready',
      started: false,
    })
    expect(f.uiWorkspace.locationOf(settledId).getSnapshot()).toMatchObject({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
      workspaceId: wid('w-gpu'),
    })
  })

  it('picks a device folder from memory in order: most recent workspace, defaultPath, then absent Choose folder', async () => {
    const f = createFixture({
      workspaces: [
        makeWorkspace('w-host', '/Users/alice/orsus', [sid('s-blank')], HOST, '2026-01-01T00:00:00.000Z'),
        makeWorkspace('w-gpu-old', '/mnt/data2/older', [], SSH_GPU, '2026-01-02T00:00:00.000Z'),
        makeWorkspace('w-gpu-new', '/mnt/data2/newer', [], SSH_GPU, '2026-01-05T00:00:00.000Z'),
      ],
      sessions: [makeSummary('s-blank', { blank: true, cwd: '/Users/alice/orsus' })],
      targets: [
        { location: HOST, label: 'This computer', online: true },
        { location: SSH_GPU, label: 'gpu-box', online: true, defaultPath: '/home/ubuntu' },
        { location: SSH_BUILD, label: 'build-box', online: true, defaultPath: '/srv/build' },
        { location: SSH_FRESH, label: 'fresh-box', online: true },
      ],
      activeSessionId: sid('s-blank'),
    })
    await setImmediate()

    expect(f.uiWorkspace.foldersOf(SSH_GPU).map(item => item.path)).toEqual([
      '/mnt/data2/newer',
      '/mnt/data2/older',
    ])

    // 1. Most recently used workspace on SSH_GPU wins over defaultPath.
    const neverWorkspace = Promise.withResolvers<WorkspaceView>()
    f.createWorkspace.mockImplementation(() => neverWorkspace.promise)
    const neverSession = Promise.withResolvers<SessionId>()
    f.createSession.mockImplementation(() => neverSession.promise)

    void f.uiWorkspace.selectLocation({ location: SSH_GPU, sessionId: sid('s-blank') })
    expect(f.uiWorkspace.currentFolder.getSnapshot()).toMatchObject({
      location: SSH_GPU,
      path: '/mnt/data2/newer',
      workspaceId: wid('w-gpu-new'),
      phase: 'pending',
    })

    // 2. Device with no saved workspace uses target.defaultPath synchronously.
    void f.uiWorkspace.selectLocation({ location: SSH_BUILD, sessionId: sid('s-blank') })
    expect(f.uiWorkspace.currentFolder.getSnapshot()).toMatchObject({
      location: SSH_BUILD,
      path: '/srv/build',
      phase: 'pending',
    })

    // 3. Device with neither saved workspace nor defaultPath leaves path absent ("Choose folder") without calling create.
    f.createWorkspace.mockClear()
    await f.uiWorkspace.selectLocation({ location: SSH_FRESH, sessionId: sid('s-blank') })
    expect(f.uiWorkspace.currentFolder.getSnapshot()).toEqual({
      location: SSH_FRESH,
      phase: 'ready',
      started: false,
      switching: true,
    })
    expect(f.createWorkspace).not.toHaveBeenCalled()
  })

  it('restores the previous device and folder before rejecting and emits one localized refusal notice', async () => {
    const f = createFixture({
      workspaces: [makeWorkspace('w-host', '/Users/alice/orsus', [sid('s-blank')], HOST)],
      sessions: [makeSummary('s-blank', { blank: true, cwd: '/Users/alice/orsus' })],
      activeSessionId: sid('s-blank'),
    })
    await setImmediate()

    const deferredCreate = Promise.withResolvers<WorkspaceView>()
    f.createWorkspace.mockImplementationOnce(() => deferredCreate.promise)

    let snapshotAtRejection: ReturnType<typeof f.uiWorkspace.currentFolder.getSnapshot>
    const outcome = f.uiWorkspace.selectLocation({
      location: SSH_GPU,
      path: '/mnt/data2/denied',
      sessionId: sid('s-blank'),
    }).catch((error: unknown) => {
      snapshotAtRejection = f.uiWorkspace.currentFolder.getSnapshot()
      throw error
    })

    expect(f.uiWorkspace.currentFolder.getSnapshot()?.location).toEqual(SSH_GPU)
    deferredCreate.reject(new Error('Permission denied'))

    await expect(outcome).rejects.toThrow('Permission denied')
    expect(snapshotAtRejection).toMatchObject({
      location: HOST,
      path: '/Users/alice/orsus',
      workspaceId: wid('w-host'),
      phase: 'ready',
    })
    expect(f.notify).toHaveBeenCalledExactlyOnceWith({
      kind: 'locationFailed',
      device: 'gpu-box',
      path: '/mnt/data2/denied',
      reason: 'Permission denied',
    })
  })

  it('lets a newer selectLocation supersede an older in-flight choice that settles last', async () => {
    const f = createFixture({
      workspaces: [makeWorkspace('w-host', '/Users/alice/orsus', [sid('s-blank')], HOST)],
      sessions: [makeSummary('s-blank', { blank: true, cwd: '/Users/alice/orsus' })],
      activeSessionId: sid('s-blank'),
    })
    await setImmediate()

    const createA = Promise.withResolvers<WorkspaceView>()
    const createB = Promise.withResolvers<WorkspaceView>()
    f.createWorkspace
      .mockImplementationOnce(() => createA.promise)
      .mockImplementationOnce(() => createB.promise)

    const pA = f.uiWorkspace.selectLocation({ location: SSH_GPU, path: '/mnt/data2/a', sessionId: sid('s-blank') })
    const pB = f.uiWorkspace.selectLocation({ location: SSH_BUILD, path: '/srv/b', sessionId: sid('s-blank') })

    expect(f.uiWorkspace.currentFolder.getSnapshot()).toMatchObject({
      location: SSH_BUILD,
      path: '/srv/b',
      phase: 'pending',
    })

    const wsB = makeWorkspace('w-b', '/srv/b', [], SSH_BUILD)
    f.workspaceList.update(state => ({ ...state, items: [...state.items, wsB] }))
    createB.resolve(wsB)
    await pB

    // Older request A fails afterwards and must neither overwrite B nor raise a toast.
    createA.reject(new Error('late timeout'))
    await pA

    expect(f.uiWorkspace.currentFolder.getSnapshot()).toMatchObject({
      location: SSH_BUILD,
      path: '/srv/b',
      workspaceId: wid('w-b'),
      phase: 'ready',
    })
    expect(f.notify).not.toHaveBeenCalled()
  })

  it('replaces a remote folder with a host folder when switching back to This computer', async () => {
    const f = createFixture({
      workspaces: [
        makeWorkspace('w-host', 'C:\\Users\\alice\\orsus', [], HOST),
        makeWorkspace('w-gpu', '/mnt/data2/webapp', [sid('s-remote')], SSH_GPU),
      ],
      sessions: [makeSummary('s-remote', { blank: true, cwd: '/mnt/data2/webapp' })],
      activeSessionId: sid('s-remote'),
    })
    await setImmediate()

    expect(f.uiWorkspace.currentFolder.getSnapshot()).toMatchObject({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
    })

    const neverSession = Promise.withResolvers<SessionId>()
    f.createSession.mockImplementationOnce(() => neverSession.promise)

    void f.uiWorkspace.selectLocation({ location: HOST, sessionId: sid('s-remote') })

    // Immediately pairs This computer with the host folder, never with /mnt/data2/webapp.
    expect(f.uiWorkspace.currentFolder.getSnapshot()).toMatchObject({
      location: HOST,
      path: 'C:\\Users\\alice\\orsus',
      workspaceId: wid('w-host'),
      phase: 'pending',
    })
  })

  it('keeps a started conversation on its device and folder and opens a new conversation for another choice', async () => {
    const f = createFixture({
      workspaces: [
        makeWorkspace('w-gpu', '/mnt/data2/webapp', [sid('s-started')], SSH_GPU),
        makeWorkspace('w-host', '/Users/alice/orsus', [], HOST),
      ],
      sessions: [makeSummary('s-started', { blank: false, cwd: '/mnt/data2/webapp' })],
      activeSessionId: sid('s-started'),
    })
    await setImmediate()

    expect(f.uiWorkspace.locationOf(sid('s-started')).getSnapshot()).toMatchObject({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
      started: true,
    })

    await f.uiWorkspace.selectLocation({
      location: HOST,
      path: '/Users/alice/orsus',
      sessionId: sid('s-started'),
    })

    // Started conversation keeps its SSH device and folder untouched.
    expect(f.uiWorkspace.locationOf(sid('s-started')).getSnapshot()).toMatchObject({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
      started: true,
    })
    // Screen moved to a new blank conversation on This computer.
    const nextSessionId = f.uiWorkspace.mainConversation.getSnapshot().sessionId!
    expect(nextSessionId).not.toBe(sid('s-started'))
    expect(f.uiWorkspace.currentFolder.getSnapshot()).toMatchObject({
      location: HOST,
      path: '/Users/alice/orsus',
      workspaceId: wid('w-host'),
      started: false,
    })
  })

  it('derives connecting and failed phases from workspaceLocation and environmentBinding projections', async () => {
    const f = createFixture({
      workspaces: [makeWorkspace('w-gpu', '/mnt/data2/webapp', [sid('s-proj')], SSH_GPU)],
      sessions: [makeSummary('s-proj', { blank: true, cwd: '/mnt/data2/webapp' })],
      projectionsBySession: {
        [sid('s-proj')]: {
          state: 'ready' as const,
          error: null,
          values: {
            workspaceLocation: { location: SSH_GPU, path: '/mnt/data2/webapp' },
            environmentBinding: { connection: 'connecting', current: null },
          } as never,
        },
      },
      activeSessionId: sid('s-proj'),
    })
    await setImmediate()

    expect(f.uiWorkspace.locationOf(sid('s-proj')).getSnapshot()).toMatchObject({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
      phase: 'pending',
    })

    f.sessionList.update(state => ({
      ...state,
      projectionsBySession: {
        [sid('s-proj')]: {
          state: 'ready' as const,
          error: null,
          values: {
            workspaceLocation: { location: SSH_GPU, path: '/mnt/data2/webapp' },
            environmentBinding: { connection: 'failed', failure: 'SSH gpu-box refused sign-in', current: null },
          } as never,
        },
      },
    }))

    expect(f.uiWorkspace.locationOf(sid('s-proj')).getSnapshot()).toMatchObject({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
      phase: 'failed',
      failure: 'SSH gpu-box refused sign-in',
    })
  })
})
