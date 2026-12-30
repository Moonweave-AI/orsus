// @vitest-environment jsdom
/** Client plugin wiring: summary shortcuts and commands, and Side Question sessions. */
import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SidebarRightOpenTab } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { describe, expect, it, vi } from 'vitest'
import { fetchDraftLimits, fetchSnapshotMatch } from '../src/client/api.ts'
import type { ArtifactsInjected } from '../src/client/ArtifactsTab.tsx'
import { FileExistsError, apply, ARTIFACTS_TAB_ID, FILES_TAB_ID, REVIEW_TAB_ID, SIDE_CHAT_TAB_ID } from '../src/client/index.ts'
import type { ProjectSeatInjected } from '../src/client/ProjectSeat.tsx'
import type { ReviewTabInjected } from '../src/client/ReviewTab.tsx'
import type { StartGuideInjected } from '../src/client/StartGuide.tsx'
import type { OverviewLauncherInjected } from '../src/client/OverviewLauncher.tsx'
import type { SideChatConversationInjected, SideChatInjected } from '../src/client/SideChatTab.tsx'
import { StaleFileError, type EditDocumentActionInjected, type WorkspaceFilesInjected } from '../src/client/WorkspaceFilesTab.tsx'

interface Registration {
  readonly id?: string
  readonly key?: string
  readonly name?: string
  readonly inject?: (...args: unknown[]) => unknown
}

interface TabType {
  readonly title: () => string
  readonly guide: readonly { readonly title: () => string; readonly description?: () => string }[]
}

interface Harness {
  readonly files: () => WorkspaceFilesInjected
  readonly injected: OverviewLauncherInjected
  readonly sideChat: SideChatInjected
  readonly sidebarRight: {
    readonly openTabIn: ReturnType<typeof vi.fn>
  }
  readonly sessionsCreate: ReturnType<typeof vi.fn>
  readonly forWork: ReturnType<typeof vi.fn>
  readonly sessionsRelease: ReturnType<typeof vi.fn>
  readonly send: ReturnType<typeof vi.fn>
  readonly deleteSession: ReturnType<typeof vi.fn>
  readonly showChanges: (sessionId?: SessionId, turn?: unknown) => boolean | undefined
  readonly press: (id: string) => string
  /** Injected services of one registration, by its key, id or slot name. */
  readonly seat: (name: string, ...args: unknown[]) => unknown
  /** Component of one registration that has no key or id of its own, by slot name and order of registration. */
  readonly components: ReadonlyMap<string, () => unknown>
  readonly tabTypes: readonly TabType[]
  readonly shortcutLabels: () => string[]
  readonly conversationSend: ReturnType<typeof vi.fn>
  readonly openTab: ReturnType<typeof vi.fn>
  readonly openResource: ReturnType<typeof vi.fn>
  readonly uiWorkspace: { readonly openSession: ReturnType<typeof vi.fn> }
  readonly selectPanel: ReturnType<typeof vi.fn>
  readonly dispose: () => void
}

interface MountOptions {
  readonly openTabs?: readonly SidebarRightOpenTab[]
  /** Remote file methods the Files tab wiring calls. */
  readonly workspaceFiles?: Record<string, unknown>
  /** The composer of every Session; without one, no Session is bound. */
  readonly composer?: {
    readonly draftSnapshot: { readonly text: string; readonly references: readonly unknown[] }
    setDraft(draft: unknown): void
    focus(): void
  }
  readonly activePanelId?: string | null
  readonly workspaces?: readonly { readonly workspaceId: string; readonly sessionIds: readonly SessionId[] }[]
  readonly deletedSessionIds?: readonly SessionId[]
  /** Collects the subscribers of the Workspace list. */
  readonly workspaceListeners?: Set<() => void>
  /** Remote namespaces besides the file methods. */
  readonly remote?: Record<string, unknown>
  /** Binding of every Session; overrides the empty binding a `composer` implies. */
  readonly binding?: unknown
  /** The background-job service; absent unless a composition loads it. */
  readonly jobs?: unknown
  /** The workspace store; absent unless a composition loads it. */
  readonly workspaceStore?: unknown
  /** Optional directory picker service for ProjectSeat folder selection. */
  readonly directoryBrowserPicker?: unknown
  /** Optional uiWorkspace location methods. */
  readonly uiWorkspaceExtra?: Record<string, unknown>
  /** Session list rows by id. */
  readonly sessions?: Record<string, { readonly cwd?: string }>
  readonly spaceScope?: {
    readonly activeSpaceId: string | null
    readonly defaultWorkspaceId: string | null
    readonly allowedWorkspaceIds: ReadonlySet<string>
    readonly foreignWorkspaceIds: ReadonlySet<string>
  }
}

type Resolution = { readonly status: string; readonly run?: () => void }

function mountPlugin(mountedSession: SessionId | undefined, options: MountOptions = {}): Harness {
  const sidebarRight = {
    mounted: createSnapshotStore<SessionId | undefined>(mountedSession),
    openTabs: createSnapshotStore(options.openTabs ?? []),
    openTabIn: vi.fn(),
    openTab: vi.fn(),
    openResource: vi.fn(),
  }
  const scope = options.spaceScope
    ?? { activeSpaceId: null, allowedWorkspaceIds: new Set<string>(), foreignWorkspaceIds: new Set<string>() }
  const spaceScope = {
    getSnapshot: () => scope,
    filterWorkspaces: (items: readonly { readonly workspaceId: string }[]) => items.filter(
      item => scope.allowedWorkspaceIds.has(item.workspaceId) && !scope.foreignWorkspaceIds.has(item.workspaceId),
    ),
  }
  const deleteSession = vi.fn(async () => undefined)
  const uiWorkspace = { openSession: vi.fn(), deleteSession, spaceScope, ...options.uiWorkspaceExtra }
  const layout = {
    selectPanel: vi.fn(),
    panelInfo: createSnapshotStore({ activePanelId: options.activePanelId ?? null }),
  }
  const sessionsCreate = vi.fn(async (_request?: object) => 'parallel-child' as SessionId)
  // A side chat asks for its own work session, which the fake creates like any other.
  const forWork = vi.fn(async ({ kind: _kind, ref: _ref, ...request }: { kind: string; ref: string }) =>
    ({ sessionId: await sessionsCreate(request), created: true }))
  const sessionsRelease = vi.fn()
  const sessionsRetain = vi.fn((id: SessionId) => ({ id, sessionId: id, ready: Promise.resolve(), release: sessionsRelease }))
  const send = vi.fn(async () => undefined)
  let showChanges: ((sessionId?: SessionId, turn?: unknown) => boolean | undefined) | undefined
  const injections = new Map<string, (...args: unknown[]) => unknown>()
  const components = new Map<string, () => unknown>()
  const shortcuts = new Map<string, () => Resolution>()
  const labels: (() => string)[] = []
  const tabTypes: TabType[] = []
  const disposers: (() => void)[] = []
  const boundBinding = options.binding ?? (options.composer === undefined ? undefined : { ctx: {} })

  const fake = {
    remote: { workspaceFiles: options.workspaceFiles ?? {}, ...options.remote },
    locale: { register: () => () => undefined, bind: () => (key: string) => key },
    sidebarRightTabs: { register: (type: TabType) => { tabTypes.push(type); return () => undefined } },
    sidebarRight,
    uiWorkspace,
    layout,
    sessions: {
      list: createSnapshotStore({ byId: options.sessions ?? {} }), create: sessionsCreate, retain: sessionsRetain,
      // A side chat asks for its own work session, which the fake creates like any other.
      forWork,
      using: async (_id: SessionId, _options: object, run: (reference: object) => unknown) => run({ ready: Promise.resolve(boundBinding) }),
      binding: () => boundBinding,
    },
    workspaces: { list: {
      getSnapshot: () => ({ phase: 'ready', archivedSessionIds: [], items: options.workspaces ?? [], deletedSessionIds: options.deletedSessionIds }),
      subscribe: (listener: () => void) => {
        options.workspaceListeners?.add(listener)
        return () => undefined
      },
    } },
    conversation: {
      send,
      input: { for: () => options.composer },
      agentNames: { observe: () => createSnapshotStore<string | undefined>(undefined) },
      changesViews: { provide: (show: NonNullable<typeof showChanges>) => { showChanges = show; return () => undefined } },
    },
    get: (name: string) => name === 'jobs'
      ? options.jobs
      : name === 'workspaceStore'
        ? options.workspaceStore
        : name === 'directoryBrowserPicker'
          ? options.directoryBrowserPicker
          : undefined,
    effect: (fn: () => unknown) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose as () => void)
      return dispose
    },
    shortcuts: {
      catalog: createSnapshotStore([] as const),
      register: (spec: { id: string; label: () => string; resolve: () => Resolution }) => {
        labels.push(spec.label)
        shortcuts.set(spec.id, spec.resolve)
        return () => undefined
      },
    },
    slots: {
      inject: (_name: string, fn: () => unknown) => fn(),
      register: (meta: Registration, component: () => unknown) => {
        const seat = meta.id ?? meta.key ?? meta.name ?? ''
        if (meta.inject !== undefined) injections.set(seat, meta.inject)
        components.set(`${meta.name ?? ''}:${meta.id ?? meta.key ?? ''}`, component)
        return () => undefined
      },
    },
  } satisfies Record<string, unknown>

  apply(Object.assign(Object.create(null) as Context, fake))
  const injected = (name: string, ...args: unknown[]): unknown => {
    const inject = injections.get(name)
    if (inject === undefined) throw new Error(`Workbench registration missing: ${name}`)
    return inject(...args)
  }
  return {
    injected: injected('workbench.overview') as OverviewLauncherInjected,
    files: () => injected(FILES_TAB_ID) as WorkspaceFilesInjected,
    sideChat: injected(SIDE_CHAT_TAB_ID) as SideChatInjected,
    sidebarRight,
    sessionsCreate,
    forWork,
    sessionsRelease,
    deleteSession,
    send,
    showChanges: (sessionId?: SessionId, turn?: unknown) => showChanges!(sessionId, turn),
    seat: injected,
    components,
    tabTypes,
    shortcutLabels: () => labels.map(label => label()),
    conversationSend: send,
    openTab: sidebarRight.openTab,
    openResource: sidebarRight.openResource,
    uiWorkspace,
    selectPanel: layout.selectPanel,
    dispose: () => { for (const dispose of disposers.splice(0).reverse()) dispose() },
    press: (id) => {
      const resolution = shortcuts.get(id)!()
      resolution.run?.()
      return resolution.status
    },
  }
}

describe('session-workbench Overview launcher wiring', () => {
  it('opens each summary page from its shortcut and toggles the sheet', () => {
    const { injected, press } = mountPlugin('s1' as SessionId)
    const location = injected.hooks.location
    expect(press('sidebar.overview.toggle')).toBe('handled')
    expect(location.getSnapshot()).toEqual({ page: 'summary' })
    press('sidebar.overview.toggle')
    expect(location.getSnapshot()).toBeNull()
    for (const page of ['changes', 'tasks', 'plan', 'output'] as const) {
      press(`session.summary.${page}`)
      expect(location.getSnapshot()).toEqual({ page })
    }
  })

  it('opens the changes page for the mounted Conversation and declines non-mounted or off-panel requests', () => {
    const { injected, showChanges } = mountPlugin('s1' as SessionId)
    expect(showChanges('other-side-chat' as SessionId)).toBe(false)
    expect(injected.hooks.location.getSnapshot()).toBeNull()
    expect(showChanges('s1' as SessionId)).toBe(true)
    expect(injected.hooks.location.getSnapshot()).toEqual({ page: 'changes' })
    const turn = { seq: 5, turn: 2 }
    expect(showChanges('s1' as SessionId, turn)).toBe(true)
    expect(injected.hooks.location.getSnapshot()).toEqual({ page: 'changes', turn: { sessionId: 's1', changes: turn } })

    const offPanel = mountPlugin('s1' as SessionId, { activePanelId: 'work-projects' })
    expect(offPanel.showChanges('s1' as SessionId)).toBe(false)
    expect(offPanel.injected.hooks.location.getSnapshot()).toBeNull()

    const unmounted = mountPlugin(undefined)
    expect(unmounted.showChanges('s1' as SessionId)).toBe(false)
  })

  it('leaves the shortcuts to the application without a Session', () => {
    const { injected, press } = mountPlugin(undefined)
    expect(press('session.summary.plan')).toBe('pass')
    expect(injected.hooks.location.getSnapshot()).toBeNull()
  })

  it('routes summary commands to the right sidebar and the Conversation', async () => {
    const { injected, sidebarRight, send } = mountPlugin('s1' as SessionId)
    injected.openFile('s1' as SessionId, 'src/a.ts')
    expect(sidebarRight.openTabIn).toHaveBeenCalledWith('s1', 'files', { params: { path: 'src/a.ts' } })
    await injected.send('s1' as SessionId, 'hello')
    expect(send).toHaveBeenCalledWith('hello')
    expect(await injected.killJob('s1' as SessionId, 'j' as never)).toBe(false)
  })

  it('scopes SideChatTab.openParallelSession to the active Space defaultWorkspaceId and blocks foreign workspaces', async () => {
    const tab = () => new AbortController().signal
    const { sideChat, sessionsCreate } = mountPlugin('s-foreign' as SessionId, {
      workspaces: [
        { workspaceId: 'ws-space-a', sessionIds: ['s-foreign' as SessionId] },
        { workspaceId: 'ws-space-b', sessionIds: ['s-local' as SessionId] },
      ],
      spaceScope: {
        activeSpaceId: 'space-b',
        defaultWorkspaceId: 'ws-space-b',
        allowedWorkspaceIds: new Set(['ws-space-b']),
        foreignWorkspaceIds: new Set(['ws-space-a']),
      },
    })

    // Foreign parent workspace -> MUST fall back to active Space's defaultWorkspaceId
    await sideChat.openParallelSession('s-foreign' as SessionId, tab())
    expect(sessionsCreate).toHaveBeenLastCalledWith({ workspaceId: 'ws-space-b' })

    // Unmapped parent session -> MUST fall back to active Space's defaultWorkspaceId
    await sideChat.openParallelSession('s-unmapped' as SessionId, tab())
    expect(sessionsCreate).toHaveBeenLastCalledWith({ workspaceId: 'ws-space-b' })

    // Admitted parent workspace -> uses that admitted workspace
    await sideChat.openParallelSession('s-local' as SessionId, tab())
    expect(sessionsCreate).toHaveBeenLastCalledWith({ workspaceId: 'ws-space-b' })
  })

  describe('the agent of a side chat', () => {
    const open = (options: { next?: object | null; bound?: boolean; selected?: object; row?: object } = {}) => {
      const act = vi.fn(async () => ({ ok: options.bound ?? true }))
      const selectModel = vi.fn(async () => options.selected ?? { ok: true })
      const lastUsed = { provider: 'anthropic', model: 'haiku' }
      const rows = [{ id: 'other', sessionId: 's2', agent: 'atlas' }, options.row ?? { id: 'w1', sessionId: 's1', agent: 'ledger' }]
      let loaded = false
      const plugin = mountPlugin('s1' as SessionId, {
        workspaceStore: { load: async () => { loaded = true }, all: () => loaded ? rows : [], act },
        remote: { session: { selectModel } },
        binding: { ctx: {}, session: { projections: { faceOf: () => ({
          getSnapshot: () => options.next === null ? undefined : { lastUsed, next: options.next },
        }) } } },
      })
      return { ...plugin, act, selectModel, opening: plugin.sideChat.openParallelSession('s1' as SessionId, new AbortController().signal) }
    }

    it('takes over the agent of the Session first, then the model its next answer uses', async () => {
      const { opening, act, selectModel } = open({ next: { provider: 'anthropic', model: 'opus', reasoningEffort: 'high' } })
      await opening
      expect(act).toHaveBeenCalledExactlyOnceWith('bindSessionAgent', { sessionId: 'parallel-child', agent: 'ledger' })
      expect(selectModel).toHaveBeenCalledExactlyOnceWith(
        { sessionId: 'parallel-child', provider: 'anthropic', model: 'opus', reasoningEffort: 'high' })
      expect(act.mock.invocationCallOrder[0]).toBeLessThan(selectModel.mock.invocationCallOrder[0]!)
    })

    it('uses the last model without a later choice, and none while the Session has none', async () => {
      const last = open()
      await last.opening
      expect(last.selectModel).toHaveBeenCalledWith({ sessionId: 'parallel-child', provider: 'anthropic', model: 'haiku' })
      const none = open({ next: null })
      await none.opening
      expect(none.act).toHaveBeenCalledOnce()
      expect(none.selectModel).not.toHaveBeenCalled()
    })

    it('leaves agent and model alone for a Session of the general assistant', async () => {
      const { opening, act, selectModel } = open({ row: { id: 'w1', sessionId: 's1' } })
      await opening
      expect(act).not.toHaveBeenCalled()
      expect(selectModel).not.toHaveBeenCalled()
    })

    it('discards the new Session when the agent or the model is refused', async () => {
      const agent = open({ bound: false })
      await expect(agent.opening).rejects.toThrow('ledger')
      expect(agent.deleteSession).toHaveBeenCalledExactlyOnceWith('parallel-child')
      expect(agent.selectModel).not.toHaveBeenCalled()
      const model = open({ selected: { ok: false, error: new Error('model gone') } })
      await expect(model.opening).rejects.toThrow('model gone')
      expect(model.deleteSession).toHaveBeenCalledExactlyOnceWith('parallel-child')
    })
  })

  it('counts only side chat pages of the opening parent when deciding what can resume', () => {
    const parent = 's-parent' as SessionId
    const { sideChat } = mountPlugin(parent, { openTabs: [
      { kind: 'side-chat', sessionId: parent, tabId: 'tab1' as SidebarRightOpenTab['tabId'], contentId: 'mine' },
      { kind: 'side-chat', sessionId: 's-other' as SessionId, tabId: 'tab2' as SidebarRightOpenTab['tabId'], contentId: 'other' },
      { kind: 'files', sessionId: parent, tabId: 'tab3' as SidebarRightOpenTab['tabId'], contentId: 'files' },
    ] })
    expect(sideChat.openSideChatPages(parent)).toEqual(['mine'])
  })

  it('restores a retained child in its workspace and refuses a foreign saved child without creating a replacement', async () => {
    const parent = 's-parent' as SessionId
    const child = 's-child' as SessionId
    const foreign = 's-foreign' as SessionId
    const { sideChat, sessionsCreate, sessionsRelease } = mountPlugin(parent, { workspaces: [
      { workspaceId: 'local', sessionIds: [parent, child] },
      { workspaceId: 'other', sessionIds: [foreign] },
    ] })
    const tab = new AbortController()
    expect((await sideChat.openParallelSession(parent, tab.signal, child)).sessionId).toBe(child)
    tab.abort()
    expect(sessionsRelease).toHaveBeenCalledOnce()
    await expect(sideChat.openParallelSession(parent, new AbortController().signal, foreign)).rejects.toThrow('workspace')
    expect(sessionsCreate).not.toHaveBeenCalled()
  })

  it('releases the prior side chat before switching and restores it without deleting its history', async () => {
    const parent = 'parent' as SessionId
    const child = 'saved' as SessionId
    const { sideChat, sessionsCreate, sessionsRelease, deleteSession } = mountPlugin(parent, {
      workspaces: [{ workspaceId: 'here', sessionIds: [parent, child] }],
    })
    const tab = new AbortController()
    await sideChat.openParallelSession(parent, tab.signal, child)
    sideChat.releaseParallelSession(tab.signal)
    expect(sessionsRelease).toHaveBeenCalledTimes(1)
    await sideChat.openParallelSession(parent, tab.signal)
    sideChat.releaseParallelSession(tab.signal)
    expect((await sideChat.openParallelSession(parent, tab.signal, child)).sessionId).toBe(child)
    tab.abort()
    expect(sessionsRelease).toHaveBeenCalledTimes(3)
    expect(sessionsCreate).toHaveBeenCalledOnce()
    expect(deleteSession).not.toHaveBeenCalled()
  })

  it('deletes the Session of a side chat whose tab closed while it was being created', async () => {
    const { sideChat, sessionsCreate, deleteSession } = mountPlugin('s1' as SessionId)
    const controller = new AbortController()
    const created = Promise.withResolvers<SessionId>()
    sessionsCreate.mockReturnValueOnce(created.promise)
    const opening = sideChat.openParallelSession('s1' as SessionId, controller.signal)
    controller.abort()
    created.resolve('s-late' as SessionId)
    await expect(opening).rejects.toThrow()
    expect(deleteSession).toHaveBeenCalledExactlyOnceWith('s-late')
  })

  it('keeps one parallel Session per tab until the tab closes, and creates again after a failure', async () => {
    const { sideChat, sessionsCreate, sessionsRelease } = mountPlugin('s1' as SessionId)
    const controller = new AbortController()
    sessionsCreate.mockRejectedValueOnce(new Error('offline'))
    await expect(sideChat.openParallelSession('s1' as SessionId, controller.signal)).rejects.toThrow('offline')
    const first = await sideChat.openParallelSession('s1' as SessionId, controller.signal)
    expect(await sideChat.openParallelSession('s1' as SessionId, controller.signal)).toBe(first)
    expect(sessionsCreate).toHaveBeenCalledTimes(2)
    expect(sessionsRelease).not.toHaveBeenCalled()
    controller.abort()
    expect(sessionsRelease).toHaveBeenCalledTimes(1)
  })
})

describe('session-workbench composer insertion', () => {
  const move = (text: string, references: readonly unknown[]) => {
    const composer = { draftSnapshot: { text, references }, setDraft: vi.fn(), focus: vi.fn() }
    mountPlugin('s1' as SessionId, { composer }).sideChat.moveToMain('s1' as SessionId, 'side question')
    expect(composer.focus).toHaveBeenCalledOnce()
    return composer.setDraft
  }

  it('appends after an unsent message and keeps its references', () => {
    const chip = { offset: 0, length: 5 }
    expect(move('@file typed', [chip])).toHaveBeenCalledExactlyOnceWith(
      { text: '@file typed\n\nside question', references: [chip] })
  })

  it('replaces only an empty draft', () => {
    expect(move('  ', [])).toHaveBeenCalledExactlyOnceWith('side question')
  })
})

describe('session-workbench Files reads and writes', () => {
  const signal = new AbortController().signal
  const bytes = (text: string) => ({ ok: true, value: { data: new TextEncoder().encode(text), version: 'v1' } })
  const refuse = (code: string) => ({ ok: false, error: { code, message: code } })
  const files = (workspaceFiles: Record<string, unknown>): WorkspaceFilesInjected =>
    mountPlugin('s1' as SessionId, { workspaceFiles }).files()

  it.each(['one\ntwo\n', 'one\ntwo', 'one\r\ntwo\r\n', '\uFEFFmarked\n', 'line\n'.repeat(6000), ''])(
    'hands the editor every byte of %j as text',
    async (text) => {
      const read = vi.fn()
      const injected = files({ readBytes: vi.fn(async () => bytes(text)), read })
      expect(await injected.readFileText('s1' as SessionId, 'a.txt', signal)).toEqual({ complete: true, text, version: 'v1' })
      expect(read).not.toHaveBeenCalled()
    },
  )

  it('takes bytes that hold a NUL or are not UTF-8 as not text', async () => {
    for (const data of [new Uint8Array([97, 0]), new Uint8Array([0xff, 0xfe])]) {
      const injected = files({ readBytes: vi.fn(async () => ({ ok: true, value: { data, version: 'v1' } })) })
      expect(await injected.readFileText('s1' as SessionId, 'a.bin', signal)).toBeUndefined()
    }
  })

  it('reads a file over the complete-file cap as a partial first page', async () => {
    const readBytes = vi.fn(async () => refuse('workspace-file/too-large'))
    const read = (answer: unknown) => files({ readBytes, read: vi.fn(async () => answer) })
      .readFileText('s1' as SessionId, 'big', signal)
    expect(await read({ ok: true, value: { text: 'first', lines: 1, eof: false } })).toEqual({ complete: false, text: 'first', lines: 1 })
    expect(await read(refuse('workspace-file/too-large'))).toEqual({ complete: false, text: '', lines: 0 })
    expect(await read(refuse('workspace-file/not-text'))).toBeUndefined()
    await expect(read(refuse('workspace-file/not-found'))).rejects.toThrow('workspace-file/not-found')
    await expect(files({ readBytes: vi.fn(async () => refuse('workspace-file/not-found')) })
      .readFileText('s1' as SessionId, 'gone', signal)).rejects.toThrow('workspace-file/not-found')
  })

  it('passes the version guard to the Host and names a stale refusal', async () => {
    const writeFile = vi.fn(async () => refuse('workspace-file/stale-version'))
    await expect(files({ writeFile }).writeFile!('s1' as SessionId, 'a', 'x', { expectedVersion: 'v1' }, signal))
      .rejects.toBeInstanceOf(StaleFileError)
    expect(writeFile).toHaveBeenCalledWith('s1', 'a', 'x', { expectedVersion: 'v1', sessionId: 's1' }, signal)
  })
})

describe('session-workbench registrations', () => {
  it('names every tab type, guide entry and shortcut in the active language', () => {
    const { tabTypes, shortcutLabels, components, dispose } = mountPlugin('s1' as SessionId)
    const names = tabTypes.flatMap(type => [type.title(), ...type.guide.flatMap(entry => [entry.title(), entry.description?.()])])
    expect(names.filter(name => name !== undefined)).toEqual([
      'tab.review', 'guide.review.title', 'guide.review.description',
      'tab.files', 'guide.files.title', 'guide.files.description',
      'tab.artifacts', 'tab.artifacts',
      'tab.sideChat', 'guide.sideChat.title', 'guide.sideChat.description',
    ])
    expect(shortcutLabels()).toEqual(['summary.title', 'summary.changes', 'summary.tasks', 'summary.plan', 'summary.output'])
    // The composer shows no plan of its own: the summary does.
    expect(components.get('conversation.input.dock:todo')!()).toBeNull()
    dispose()
  })

  it('searches workspace files for the start page and lists folders never', async () => {
    const list = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: [{ kind: 'file', path: 'notes/a.md' }, { kind: 'directory', path: 'docs' }] })
      .mockResolvedValue({ ok: false, error: { code: 'x', message: 'x' } })
    const { seat } = mountPlugin('s1' as SessionId, { remote: { fileReferences: { list } } })
    const guide = seat('sidebar.right.tab.guide') as StartGuideInjected
    const { signal } = new AbortController()
    expect(await guide.searchFiles('s1' as SessionId, 'a', signal)).toEqual(['notes/a.md'])
    expect(await guide.searchFiles('s1' as SessionId, 'a', signal)).toEqual([])
    expect(list).toHaveBeenCalledWith('s1', 'a', signal)
  })

  it('follows and stops jobs only where the job service is loaded', async () => {
    const release = vi.fn()
    const jobs = {
      watchRows: vi.fn(() => release), observe: vi.fn(() => release), state: createSnapshotStore({ rows: {}, observed: {} }),
      kill: vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValue({ ok: false }),
    }
    const loaded = mountPlugin('s1' as SessionId, { jobs })
    for (const seat of ['sidebar.right.tab.guide', 'workbench.overview']) {
      const commands = loaded.seat(seat) as StartGuideInjected
      expect(commands.watchJobs('s1' as SessionId)).toBe(release)
      expect(commands.observeJob('s1' as SessionId, 'j' as never)).toBe(release)
    }
    expect(loaded.injected.hooks.jobs).toBe(jobs.state)
    expect(await loaded.injected.killJob('s1' as SessionId, 'j' as never)).toBe(true)
    expect(await loaded.injected.killJob('s1' as SessionId, 'j' as never)).toBe(false)

    const bare = mountPlugin('s1' as SessionId)
    for (const seat of ['sidebar.right.tab.guide', 'workbench.overview']) {
      const commands = bare.seat(seat) as StartGuideInjected
      expect(() => { commands.watchJobs('s1' as SessionId)() }).not.toThrow()
      expect(() => { commands.observeJob('s1' as SessionId, 'j' as never)() }).not.toThrow()
    }
    expect(bare.injected.hooks.jobs.getSnapshot()).toEqual({ rows: {}, observed: {} })
  })

  it('opens the files tool from the composer, commits folder choices through uiWorkspace.selectLocation, and opens the editor from a document preview', async () => {
    const selectLocation = vi.fn(async () => undefined)
    const locationStore = createSnapshotStore({
      location: { kind: 'ssh' as const, profileId: 'gpu-1', hostLabel: 'gpu-box' },
      path: '/mnt/data2/app',
      phase: 'ready' as const,
      started: false,
    })
    const pick = vi.fn(async () => ({
      path: '/mnt/data2/next',
      location: { kind: 'ssh' as const, profileId: 'gpu-1', hostLabel: 'gpu-box' },
    }))
    const { seat, openTab, sidebarRight } = mountPlugin('s1' as SessionId, {
      sessions: { s1: { cwd: 'C:\\work\\web\\' }, bare: {} },
      directoryBrowserPicker: { pick },
      uiWorkspaceExtra: {
        selectLocation,
        locationOf: (id: SessionId) => id === ('s1' as SessionId) ? locationStore : createSnapshotStore(undefined),
        foldersOf: () => [{ location: { kind: 'ssh' as const, profileId: 'gpu-1', hostLabel: 'gpu-box' }, path: '/mnt/data2/app' }],
      },
    })
    const projectSeat = seat('conversation.composer.project', 's1') as ProjectSeatInjected
    projectSeat.openFiles()
    expect(openTab).toHaveBeenCalledWith('files')
    expect(projectSeat.hooks.sessionFolder?.getSnapshot()?.path).toBe('/mnt/data2/app')
    // React renders without end when a snapshot is a new object on every read.
    expect(projectSeat.hooks.workspaceCopy.getSnapshot()).toBe(projectSeat.hooks.workspaceCopy.getSnapshot())
    await projectSeat.selectFolder!('s1' as SessionId, { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' }, '/mnt/data2/other')
    expect(selectLocation).toHaveBeenCalledWith({
      location: { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' },
      path: '/mnt/data2/other',
      sessionId: 's1',
    })
    await projectSeat.pickFolder!('s1' as SessionId, {
      location: { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' },
      path: '/mnt/data2/app',
    })
    expect(pick).toHaveBeenCalledWith({
      initialLocation: { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' },
      initialPath: '/mnt/data2/app',
    })
    expect(selectLocation).toHaveBeenLastCalledWith({
      location: { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' },
      path: '/mnt/data2/next',
      sessionId: 's1',
    })
    const edit = seat('workbench-edit') as EditDocumentActionInjected
    const opened = (sessionId: string, path: string): unknown => {
      edit.openInFilesEditor(sessionId as SessionId, path)
      return sidebarRight.openTabIn.mock.calls.at(-1)![2]
    }
    expect(opened('s1', '/mnt/data2/app/src/a.ts')).toEqual({ params: { path: 'src/a.ts' } })
    expect(opened('s1', 'C:/elsewhere/a.ts')).toEqual({ params: { path: 'C:/elsewhere/a.ts' } })
    expect(opened('bare', '/abs/a.ts')).toEqual({ params: { path: '/abs/a.ts' } })
  })

  it('sends through the bound Session and stops, promotes and reads a side chat', async () => {
    const cancel = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error('gone'))
    const boundSend = vi.fn(async () => undefined)
    const pickFiles = vi.fn()
    const composer = { setDraft: vi.fn(), focus: vi.fn(), pickFiles, draftSnapshot: undefined as never }
    const eventSource = { getSnapshot: () => ({ entries: [] }), subscribe: () => () => undefined }
    const plugin = mountPlugin('s1' as SessionId, {
      composer, binding: { ctx: { conversation: { send: boundSend, cancel } }, eventSource },
    })
    await plugin.injected.send('s1' as SessionId, 'hi')
    expect(boundSend).toHaveBeenCalledWith('hi')
    expect(plugin.conversationSend).not.toHaveBeenCalled()
    plugin.injected.addFiles('s1' as SessionId)
    expect(pickFiles).toHaveBeenCalledOnce()
    plugin.injected.draft('s1' as SessionId, 'follow up')
    expect(composer.setDraft).toHaveBeenCalledWith('follow up')

    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const panel = plugin.seat('workbench.sidechat.conversation', 's1') as SideChatConversationInjected
    panel.stop()
    panel.stop()
    await vi.waitFor(() => { expect(error).toHaveBeenCalledWith('Side chat could not be stopped', expect.any(Error)) })
    expect(cancel).toHaveBeenCalledTimes(2)
    error.mockRestore()

    expect(plugin.sideChat.latestQuestion('s1' as SessionId)!.getSnapshot()).toBeUndefined()
    plugin.sideChat.openInMainView('child' as SessionId)
    expect(plugin.selectPanel).toHaveBeenCalledWith(null)
    expect(plugin.uiWorkspace.openSession).toHaveBeenCalledWith('child')
  })

  it('does nothing for a side chat or composer command of a Session that is not bound', () => {
    const plugin = mountPlugin('s1' as SessionId)
    expect(() => {
      plugin.injected.addFiles('s1' as SessionId)
      plugin.injected.draft('s1' as SessionId, 'x')
      ;(plugin.seat('workbench.sidechat.conversation', 's1') as SideChatConversationInjected).stop()
    }).not.toThrow()
    expect(plugin.sideChat.latestQuestion('s1' as SessionId)).toBeUndefined()
  })

  it('reports a side chat Session that could not be deleted', async () => {
    const plugin = mountPlugin('s1' as SessionId)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    plugin.deleteSession.mockRejectedValueOnce(new Error('busy'))
    const controller = new AbortController()
    const opening = plugin.sideChat.openParallelSession('s1' as SessionId, controller.signal)
    controller.abort()
    await expect(opening).rejects.toThrow()
    expect(error).toHaveBeenCalledWith('Unused side chat Session could not be deleted', expect.any(Error))
    error.mockRestore()
  })

  it('lists and reads artifacts through the Host and opens one in Files', async () => {
    const value = { artifacts: [], expiredTurns: [] }
    const artifacts = vi.fn().mockResolvedValueOnce({ ok: true, value }).mockResolvedValue({ ok: false, error: { message: 'no session' } })
    const read = vi.fn().mockResolvedValueOnce({ ok: true, value: { text: 'body' } })
      .mockResolvedValue({ ok: false, error: { message: 'deleted' } })
    const plugin = mountPlugin('s1' as SessionId, { remote: { session: { artifacts } }, workspaceFiles: { read } })
    const seat = plugin.seat(ARTIFACTS_TAB_ID) as ArtifactsInjected
    const { signal } = new AbortController()
    expect(await seat.listArtifacts('s1' as SessionId)).toBe(value)
    await expect(seat.listArtifacts('s1' as SessionId)).rejects.toThrow('no session')
    expect(artifacts).toHaveBeenCalledWith({ sessionId: 's1' })
    expect(await seat.readArtifact('s1' as SessionId, 'a.md', signal)).toBe('body')
    await expect(seat.readArtifact('s1' as SessionId, 'a.md', signal)).rejects.toThrow('deleted')
    seat.openArtifact('s1' as SessionId, 'a.md')
    expect(plugin.sidebarRight.openTabIn).toHaveBeenCalledWith('s1', 'files', { params: { path: 'a.md' } })
  })

  it('follows the plan, facts and agent name of the mounted Session', () => {
    let todos: readonly unknown[] | null = null
    const face = { getSnapshot: () => todos, subscribe: vi.fn(() => () => undefined) }
    const eventSource = { getSnapshot: () => ({ entries: [], revision: 1 }), subscribe: vi.fn(() => () => undefined) }
    const binding = { ctx: {}, eventSource, session: { projections: { faceOf: () => face } } }
    const { plan, facts, agentName } = mountPlugin('s1' as SessionId, { binding }).injected.hooks
    expect(plan.getSnapshot()).toEqual([])
    todos = [{ content: 'Ship', status: 'pending' }]
    expect(plan.getSnapshot()).toBe(todos)
    plan.subscribe(() => undefined)()
    expect(face.subscribe).toHaveBeenCalled()
    expect(facts.getSnapshot()).toEqual({ attachments: [], output: undefined })
    facts.subscribe(() => undefined)()
    expect(eventSource.subscribe).toHaveBeenCalled()
    expect(agentName.getSnapshot()).toBeUndefined()

    const unprojected = mountPlugin('s1' as SessionId, { binding: { ctx: {}, session: { projections: { faceOf: () => undefined } } } })
    expect(unprojected.injected.hooks.plan.getSnapshot()).toEqual([])
    expect(unprojected.injected.hooks.facts.getSnapshot()).toEqual({ attachments: [], output: undefined })
  })

  it('opens a file that is not text in its preview', () => {
    const plugin = mountPlugin('s1' as SessionId)
    plugin.files().openPreview('s1' as SessionId, 'logo.png')
    expect(plugin.openResource).toHaveBeenCalledOnce()
    expect(String(plugin.openResource.mock.calls[0]![0])).toContain('logo.png')
  })

  it('passes each tree command to the Host and repeats its refusal', async () => {
    const answer = { path: 'x' }
    let refused = false
    let code = 'c'
    const method = () => vi.fn(async () => refused ? { ok: false, error: { code, message: 'denied' } } : { ok: true, value: answer })
    const workspaceFiles = {
      list: method(), createDirectory: method(), renameEntry: method(), deleteEntry: method(), uploadBytes: method(),
      downloadBytes: method(), writeFile: method(),
    }
    const files = mountPlugin('s1' as SessionId, { workspaceFiles }).files()
    const id = 's1' as SessionId
    const { signal } = new AbortController()
    const commands = [
      () => files.listDirectory(id, 'src', signal),
      () => files.createDirectory!(id, 'src/new', signal),
      () => files.renameEntry!(id, 'a', 'b', signal),
      () => files.deleteEntry!(id, 'a', false, signal),
      () => files.uploadBytes!(id, 'a', 'QQ==', signal),
      () => files.downloadBytes!(id, 'a', signal),
      () => files.writeFile!(id, 'a', 'x', {}, signal),
    ]
    for (const command of commands) expect(await command()).toBe(answer)
    expect(workspaceFiles.createDirectory).toHaveBeenCalledWith('s1', 'src/new', { recursive: true, sessionId: 's1' }, signal)
    expect(workspaceFiles.renameEntry).toHaveBeenCalledWith('s1', 'a', 'b', { sessionId: 's1' }, signal)
    expect(workspaceFiles.deleteEntry).toHaveBeenCalledWith('s1', 'a', { recursive: false, sessionId: 's1' }, signal)
    expect(workspaceFiles.uploadBytes).toHaveBeenCalledWith('s1', 'a', { base64: 'QQ==', sessionId: 's1' }, signal)
    expect(workspaceFiles.downloadBytes).toHaveBeenCalledWith('s1', 'a', { sessionId: 's1' }, signal)
    refused = true
    for (const command of commands) await expect(command()).rejects.toThrow('denied')
    await files.uploadBytes!(id, 'a', 'QQ==', signal, true).catch(() => {
      // Refused like every command above; only the payload is checked.
    })
    expect(workspaceFiles.uploadBytes).toHaveBeenLastCalledWith('s1', 'a', { base64: 'QQ==', sessionId: 's1', replace: true }, signal)
    code = 'workspace-file/already-exists'
    await expect(files.uploadBytes!(id, 'a', 'QQ==', signal)).rejects.toBeInstanceOf(FileExistsError)
    await expect(files.renameEntry!(id, 'a', 'b', signal)).rejects.toBeInstanceOf(FileExistsError)
  })
})

describe('session-workbench wiring with the Host and the browser', () => {
  it('discards the unsaved edits of a deleted Session, once', () => {
    const stored = 'orsus.workbench.draft.v1:gone\nhost\na.ts'
    const kept = 'orsus.workbench.draft.v1:kept\nhost\na.ts'
    const draft = JSON.stringify({ text: 'new', base: 'old', at: 1 })
    window.localStorage.setItem(stored, draft)
    window.localStorage.setItem(kept, draft)
    const workspaceListeners = new Set<() => void>()
    const plugin = mountPlugin('s1' as SessionId, { deletedSessionIds: ['gone' as SessionId], workspaceListeners })
    expect(window.localStorage.getItem(stored)).toBeNull()
    expect(window.localStorage.getItem(kept)).toBe(draft)
    window.localStorage.setItem(stored, draft)
    for (const listener of workspaceListeners) listener()
    expect(window.localStorage.getItem(stored)).toBe(draft)
    plugin.dispose()
    window.localStorage.clear()
  })

  it('bounds stored drafts by the limits the Host answers with', async () => {
    const fetch = vi.fn(async () => Response.json({ drafts: { maxFiles: 0, maxBytes: 10 } }))
    vi.stubGlobal('fetch', fetch)
    try {
      const { drafts } = mountPlugin('s1' as SessionId).files()
      await vi.waitFor(() => {
        drafts.set('s\nhost\na', { text: 'x', base: '' })
        expect(drafts.held('s\nhost\na')).toBe(true)
      })
      expect(fetch).toHaveBeenCalledWith('api/workbench.config', expect.anything())
      fetch.mockResolvedValueOnce(Response.json({ ok: false }))
      expect(await fetchSnapshotMatch('s1', 'snap')).toBe(false)
      fetch.mockResolvedValueOnce(Response.json({ ok: true, matches: true }))
      expect(await fetchSnapshotMatch('s1', 'snap')).toBe(true)
      drafts.delete('s\nhost\na')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reads no draft limits where the page has no Host route, and reports any other failure', async () => {
    const answer = (status: number) => async () => new Response('not found', { status })
    expect(await fetchDraftLimits(answer(404))).toBeUndefined()
    await expect(fetchDraftLimits(answer(500))).rejects.toThrow('the Host answered 500')
  })

  it('shows summary pages on request and gives the review tab its composer commands', async () => {
    const composer = { setDraft: vi.fn(), focus: vi.fn(), draftSnapshot: { text: '', references: [] } }
    const plugin = mountPlugin('s1' as SessionId, { composer })
    plugin.injected.show({ page: 'sources' })
    expect(plugin.injected.hooks.location.getSnapshot()).toEqual({ page: 'sources' })
    const review = plugin.seat(REVIEW_TAB_ID) as ReviewTabInjected
    review.insertIntoDraft('s1' as SessionId, 'note')
    expect(composer.setDraft).toHaveBeenCalledWith('note')
  })

  it('opens a side chat in the first workspace of a Space without a default one', async () => {
    const { sideChat, sessionsCreate } = mountPlugin('s1' as SessionId, {
      workspaces: [{ workspaceId: 'ws-b', sessionIds: [] }],
      spaceScope: {
        activeSpaceId: 'space-b', defaultWorkspaceId: null,
        allowedWorkspaceIds: new Set(['ws-b']), foreignWorkspaceIds: new Set(),
      },
    })
    await sideChat.openParallelSession('s1' as SessionId, new AbortController().signal)
    expect(sessionsCreate).toHaveBeenLastCalledWith({ workspaceId: 'ws-b' })
  })
})

describe('side chats belong to their parent', () => {
  it('asks for a work session whose identity names the parent', async () => {
    const parent = 's1' as SessionId
    const { sideChat, forWork } = mountPlugin(parent)
    await sideChat.openParallelSession(parent, new AbortController().signal)
    expect(forWork).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'side-chat', ref: expect.stringMatching(/^s1#.+/u) as string,
    }))
  })
})
