// @vitest-environment jsdom
/**
 * Integrated device -> folder -> conversation flow across EnvironmentTargetPill,
 * ProjectSeat, and UiWorkspaceService under never-resolving Host calls.
 */
import { setImmediate } from 'node:timers/promises'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { LayoutController, type MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import type {
  ISessions, SessionListState, SessionReference, SessionSummary,
} from '@moonweaveai/orsus-api-session-controller/client'
import type {
  IWorkspaces, WorkspaceId, WorkspaceLocation, WorkspaceSnapshot, WorkspaceView,
} from '@moonweaveai/orsus-api-workspace-controller/client'
import type { ClientRemote, DirectoryPickerTarget } from '@moonweaveai/orsus-api-remotes/client'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { UiWorkspaceService } from '../../../client/ui-workspace/src/client/navigation.ts'
import { en as wsEn, zh as wsZh } from '../../../client/ui-workspace/src/client/locales.ts'
import { createWorkspaceViewStore } from '../../../client/ui-workspace/src/client/stores.ts'
import { ProjectSeat, type ProjectSeatProps } from '../../client-ui-session-workbench/src/client/ProjectSeat.tsx'
import { en as wbEn } from '../../client-ui-session-workbench/src/client/locales.ts'
import { EnvironmentTargetPill } from '../src/client/EnvironmentTargetPill.tsx'
import { en as envEn } from '../src/client/locales.ts'
import { EnvironmentViewModel } from '../src/client/model.ts'
import { fakeOf, FakeRemote } from './support/client-fakes.client.ts'

const sid = (id: string): SessionId => SessionId(id)
const wid = (id: string): WorkspaceId => id as WorkspaceId

const HOST: WorkspaceLocation = { kind: 'host' }
const SSH_GPU: WorkspaceLocation = { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' }
const SSH_FRESH: WorkspaceLocation = { kind: 'ssh', profileId: 'fresh-1', hostLabel: 'fresh-box' }

const contexts: Context[] = []
const models: EnvironmentViewModel[] = []

afterEach(async () => {
  cleanup()
  for (const model of models.splice(0)) model.dispose()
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
  title: string,
  sessionIds: readonly SessionId[] = [],
  location?: WorkspaceLocation,
  updatedAt = '2026-01-01T00:00:00.000Z',
): WorkspaceView {
  return {
    workspaceId: wid(id),
    path,
    title,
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

async function mountComposerFooter(options: {
  readonly workspaces: readonly WorkspaceView[]
  readonly sessions: readonly SessionSummary[]
  readonly targets: readonly (DirectoryPickerTarget & { readonly defaultPath?: string })[]
  readonly activeSessionId: SessionId
  readonly neverResolveHost?: boolean
}) {
  const backing = new Map<string, string>([
    ['orsus.sessions.current', JSON.stringify({ sessionId: options.activeSessionId })],
  ])
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value) },
    removeItem: (key: string) => { backing.delete(key) },
  })

  const ctx = new Context()
  contexts.push(ctx)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.effect(() => locale.register('workspace', { en: wsEn, zh: wsZh }))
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
    items: options.workspaces,
    archivedSessionIds: [],
    pinnedSessionIds: [],
    phase: 'ready',
    state: 'idle',
    error: null,
  })

  const createWorkspace = vi.fn<IWorkspaces['create']>((request) => {
    if (options.neverResolveHost === true) return new Promise<WorkspaceView>(() => {})
    const loc = (request as { readonly location?: WorkspaceLocation }).location
    const created = makeWorkspace(
      `ws-${workspaceList.getSnapshot().items.length + 1}`,
      request.path,
      request.path.split(/[/\\]/u).filter(Boolean).at(-1) ?? request.path,
      [],
      loc,
    )
    workspaceList.update(state => ({ ...state, items: [...state.items, created] }))
    return Promise.resolve(created)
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

  const sessionList = new MutableSource<SessionListState>({
    ids: options.sessions.map(item => item.id),
    byId: Object.fromEntries(options.sessions.map(item => [item.id, item])),
    phase: 'ready',
    projectionsBySession: {},
  })

  const createSession = vi.fn<ISessions['create']>((req) => {
    if (options.neverResolveHost === true) return new Promise<SessionId>(() => {})
    const createdId = req?.sessionId ?? sid(`s-${sessionList.getSnapshot().ids.length + 1}`)
    const ws = workspaceList.getSnapshot().items.find(item => item.workspaceId === req?.workspaceId)
    sessionList.update(state => ({
      ...state,
      ids: [...state.ids, createdId],
      byId: { ...state.byId, [createdId]: makeSummary(createdId, { blank: true, ...(ws === undefined ? {} : { cwd: ws.path }) }) },
    }))
    return Promise.resolve(createdId)
  })

  class TestSessions implements ISessions {
    readonly list = sessionList
    readonly create = createSession
    readonly fork = vi.fn<ISessions['fork']>(async () => sid('forked'))
    readonly forWork = vi.fn<ISessions['forWork']>()
    readonly refreshProjections = vi.fn<ISessions['refreshProjections']>(async () => undefined)
    readonly subagentAddress = vi.fn<ISessions['subagentAddress']>(() => undefined)
    readonly binding = vi.fn<ISessions['binding']>(() => undefined)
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
      return {
        sessionId: id,
        binding,
        ready: Promise.resolve(binding),
        release: vi.fn(),
        [Symbol.dispose]: vi.fn(),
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

  const directoryPicker: ClientRemote['directoryPicker'] = {
    pick: vi.fn(async () => ({ ok: true as const, value: null })),
    list: vi.fn(),
    createDirectory: vi.fn(),
    listTargets: vi.fn(async () => ({ ok: true as const, value: options.targets as readonly DirectoryPickerTarget[] })),
    followTargets: () => { throw new Error('this test has no live target list') },
  }

  const notify = vi.fn()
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
  await setImmediate()

  const pickDirectoryModal = vi.fn(async (_options: { initialLocation: WorkspaceLocation }) => null)
  const remote = new FakeRemote()
  const model = new EnvironmentViewModel(options.activeSessionId, remote, 'browser', () => {})
  models.push(model)
  const switchTarget = vi.spyOn(model, 'switchTarget')
  if (options.neverResolveHost === true) {
    vi.spyOn(model, 'refreshControlPlane').mockImplementation(() => new Promise(() => {}))
    vi.spyOn(model, 'refreshDesks').mockImplementation(() => new Promise(() => {}))
  }

  const workspaceCopy = createSnapshotStore({
    chooseFolder: wsEn['location.chooseFolder'],
    startedFolderNote: wsEn['location.startedFolderNote'],
  })

  function FooterHarness() {
    const activeId = bindSnapshotSelector(uiWorkspace.mainConversation)(m => m.sessionId) ?? options.activeSessionId
    const folderObs = uiWorkspace.locationOf(activeId)
    const useSessionFolder = bindSnapshotSelector(folderObs)
    const folder = useSessionFolder(f => f)
    const seatProps = fakeOf<ProjectSeatProps>({
      sessionId: activeId,
      name: folder?.path === undefined ? 'Choose folder' : (folder.path.split(/[/\\]/u).filter(Boolean).at(-1) ?? folder.path),
      title: folder?.path ?? 'Choose a folder to continue',
      className: 'project-btn',
      labelClassName: 'project-lbl',
      openFiles: vi.fn(),
      selectFolder: async (id: SessionId, location: WorkspaceLocation, path: string) => {
        await uiWorkspace.selectLocation({ location, path, sessionId: id })
      },
      pickFolder: async () => undefined,
      foldersOf: (location: WorkspaceLocation) => uiWorkspace.foldersOf(location),
      useWorkspaces: bindSnapshotSelector(workspaces.list),
      useSessionFolder,
      useWorkspaceCopy: bindSnapshotSelector(workspaceCopy),
      t: makeTranslate(wbEn),
    })

    return (
      <div data-testid="footer">
        <EnvironmentTargetPill
          sessionId={activeId}
          model={model}
          onOpenWorkstation={vi.fn()}
          useView={bindSnapshotSelector(model.state)}
          useSessionFolder={useSessionFolder}
          useDirectoryTargets={bindSnapshotSelector(uiWorkspace.directoryTargets)}
          onSelectLocation={async (location) => {
            await uiWorkspace.selectLocation({ location, sessionId: activeId })
            const after = uiWorkspace.locationOf(activeId).getSnapshot()
            if (after !== undefined && after.location.kind === location.kind && after.path === undefined) {
              await pickDirectoryModal({ initialLocation: after.location })
            }
          }}
          t={makeTranslate(envEn)}
        />
        <span data-session-seat="project">
          <ProjectSeat {...seatProps} />
        </span>
        {folder?.phase !== 'pending' && folder?.workspaceId !== undefined && (
          <div data-session-seat="branch">main</div>
        )}
      </div>
    )
  }

  const rendered = render(<FooterHarness />)
  return {
    ...rendered,
    uiWorkspace,
    createWorkspace,
    createSession,
    switchTarget,
    pickDirectoryModal,
    notify,
  }
}

describe('device -> folder -> conversation in the composer footer', () => {
  it('updates device pill, Connecting badge, folder label, and device-only folder menu in the same act() while Host calls never settle', async () => {
    const h = await mountComposerFooter({
      workspaces: [
        makeWorkspace('w-host', 'C:\\MonnweaveAI\\orsus', 'orsus', [sid('s1')], HOST),
        makeWorkspace('w-gpu-app', '/mnt/data2/webapp', 'webapp', [], SSH_GPU),
      ],
      sessions: [makeSummary('s1', { blank: true, cwd: 'C:\\MonnweaveAI\\orsus' })],
      targets: [
        { location: HOST, label: 'This computer', online: true },
        { location: SSH_GPU, label: 'gpu-box', online: true },
        { location: SSH_FRESH, label: 'fresh-box', online: true },
      ],
      activeSessionId: sid('s1'),
      neverResolveHost: true,
    })

    // Order in the footer: target (device), project (folder), branch.
    const seats = [...h.container.querySelectorAll('[data-session-seat]')].map(el => el.getAttribute('data-session-seat'))
    expect(seats).toEqual(['target', 'project', 'branch'])
    expect(screen.getByRole('button', { name: 'Work in · This computer' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Project files · orsus' })).toBeTruthy()

    // Open device menu (populated from cached directoryTargets even though controlPlane never resolves).
    fireEvent.click(screen.getByRole('button', { name: 'Work in · This computer' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'SSH' }))

    // Choose SSH gpu-box: in the SAME act(), device pill, Connecting status, folder label, and branch all update.
    act(() => {
      fireEvent.click(screen.getByRole('menuitem', { name: /gpu-box/ }))
    })

    expect(h.switchTarget).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Work in · SSH · gpu-box' })).toBeTruthy()
    expect(h.container.querySelector('[data-target-connecting]')?.textContent).toBe('Connecting')
    expect(screen.getByRole('button', { name: 'Project files · webapp' })).toBeTruthy()
    // Old branch is hidden while pending.
    expect(h.container.querySelector('[data-session-seat="branch"]')).toBeNull()

    // Folder menu lists ONLY gpu-box folders, never host folders.
    fireEvent.click(screen.getByRole('button', { name: 'Project files · webapp' }))
    expect(screen.getByRole('menuitemradio', { name: 'webapp' })).toBeTruthy()
    expect(screen.queryByText('orsus')).toBeNull()
  })

  it('never produces This computer paired with a server folder, and opens picker on Choose folder when a device has no known folder', async () => {
    const h = await mountComposerFooter({
      workspaces: [
        makeWorkspace('w-host', 'C:\\MonnweaveAI\\orsus', 'orsus', [], HOST),
        makeWorkspace('w-gpu-app', '/mnt/data2/webapp', 'webapp', [sid('s-remote')], SSH_GPU),
      ],
      sessions: [makeSummary('s-remote', { blank: true, cwd: '/mnt/data2/webapp' })],
      targets: [
        { location: HOST, label: 'This computer', online: true },
        { location: SSH_GPU, label: 'gpu-box', online: true },
        { location: SSH_FRESH, label: 'fresh-box', online: true },
      ],
      activeSessionId: sid('s-remote'),
      neverResolveHost: true,
    })

    expect(screen.getByRole('button', { name: 'Work in · SSH · gpu-box' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Project files · webapp' })).toBeTruthy()

    // Switch back to This computer: folder immediately switches to host 'orsus', never staying on 'webapp'.
    fireEvent.click(screen.getByRole('button', { name: 'Work in · SSH · gpu-box' }))
    act(() => {
      fireEvent.click(screen.getByRole('menuitem', { name: envEn['targetPill.local'] }))
    })
    expect(screen.getByRole('button', { name: 'Work in · This computer' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Project files · orsus' })).toBeTruthy()

    // Switch to fresh-box (no saved folder, no defaultPath): shows Choose folder and opens directory picker.
    fireEvent.click(screen.getByRole('button', { name: 'Work in · This computer' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'SSH' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /fresh-box/ }))
    })
    expect(screen.getByRole('button', { name: 'Work in · SSH · fresh-box' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Project files · Choose folder' })).toBeTruthy()
    expect(h.pickDirectoryModal).toHaveBeenCalledWith({ initialLocation: SSH_FRESH })
  })

  it('restores both device pill and folder button when the Host refuses the chosen folder', async () => {
    const h = await mountComposerFooter({
      workspaces: [
        makeWorkspace('w-host', '/Users/alice/orsus', 'orsus', [sid('s1')], HOST),
      ],
      sessions: [makeSummary('s1', { blank: true, cwd: '/Users/alice/orsus' })],
      targets: [
        { location: HOST, label: 'This computer', online: true },
        { location: SSH_GPU, label: 'gpu-box', online: true, defaultPath: '/mnt/data2/restricted' },
      ],
      activeSessionId: sid('s1'),
    })

    const deferred = Promise.withResolvers<WorkspaceView>()
    h.createWorkspace.mockImplementationOnce(() => deferred.promise)

    fireEvent.click(screen.getByRole('button', { name: 'Work in · This computer' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'SSH' }))
    act(() => {
      fireEvent.click(screen.getByRole('menuitem', { name: /gpu-box/ }))
    })

    expect(screen.getByRole('button', { name: 'Work in · SSH · gpu-box' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Project files · restricted' })).toBeTruthy()

    await act(async () => {
      deferred.reject(new Error('No such directory'))
      await Promise.resolve()
    })

    expect(screen.getByRole('button', { name: 'Work in · This computer' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Project files · orsus' })).toBeTruthy()
    expect(h.notify).toHaveBeenCalledWith({
      kind: 'locationFailed',
      device: 'gpu-box',
      path: '/mnt/data2/restricted',
      reason: 'No such directory',
    })
  })

  it('keeps a started conversation on its device, explains that another choice opens a new conversation, and opens one when chosen', async () => {
    const h = await mountComposerFooter({
      workspaces: [
        makeWorkspace('w-host', '/Users/alice/orsus', 'orsus', [], HOST),
        makeWorkspace('w-gpu', '/mnt/data2/webapp', 'webapp', [sid('s-started')], SSH_GPU),
      ],
      sessions: [makeSummary('s-started', { blank: false, cwd: '/mnt/data2/webapp' })],
      targets: [
        { location: HOST, label: 'This computer', online: true },
        { location: SSH_GPU, label: 'gpu-box', online: true },
      ],
      activeSessionId: sid('s-started'),
    })

    const lockedPill = screen.getByRole('button', { name: /SSH · gpu-box · .*another choice opens a new conversation/i })
    fireEvent.click(lockedPill)
    expect(screen.getByRole('note').textContent).toBe(
      'This conversation stays on SSH · gpu-box. Choosing another device opens a new conversation there.',
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: envEn['targetPill.local'] }))
      await Promise.resolve()
    })

    // Original started session still owns SSH_GPU + /mnt/data2/webapp.
    expect(h.uiWorkspace.locationOf(sid('s-started')).getSnapshot()).toMatchObject({
      location: SSH_GPU,
      path: '/mnt/data2/webapp',
      started: true,
    })
    // Screen moved to a new blank conversation on This computer + /Users/alice/orsus.
    expect(h.uiWorkspace.mainConversation.getSnapshot().sessionId).not.toBe(sid('s-started'))
    expect(screen.getByRole('button', { name: 'Work in · This computer' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Project files · orsus' })).toBeTruthy()
  })
})
