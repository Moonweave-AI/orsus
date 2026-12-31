// @vitest-environment jsdom
/** The plugin registers its dictionary, two main panels bound to the store, and two sidebar entries. */
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { render, fireEvent } from '@testing-library/react'
import { apply as hostApply } from '../src/index.ts'
import { apply, CALENDAR_PANEL, inject, PROJECTS_PANEL } from '../src/client/index.ts'
import { stateOf, t } from './support.client.ts'

afterEach(() => {
  window.history.replaceState(null, '', window.location.pathname + window.location.search)
})

interface Slot { name: string; key?: string; id?: string; order?: number; inject?: () => Injected; label?: () => string }
interface Injected {
  openAgentSettings?: () => void
  hooks: {
    snapshot: { getSnapshot(): unknown; subscribe(listener: () => void): () => void }
    resetEpoch: { getSnapshot(): number; subscribe(listener: () => void): () => void }
    workTab: { getSnapshot(): string }
    hostBanner: { getSnapshot(): boolean }
    weekStartsOnSunday: { getSnapshot(): boolean; subscribe(listener: () => void): () => void }
    goalsEmbed: {
      getSnapshot(): { readonly component: ((props: { readonly toolbarHost: HTMLElement | null }) => unknown) | null }
      subscribe(listener: () => void): () => void
    }
  }
  load(kind: string): void
  act(name: string, input: unknown, options?: { readonly force?: boolean }): Promise<unknown>
  activity(filter: unknown): Promise<unknown>
  undo(id: string): Promise<unknown>
  refetch(): void
  onCreateRequest(listener: (kind: 'task' | 'project') => void): () => void
  onFocusTask(listener: (taskId: string) => void): () => void
  onFocusProject(listener: (projectId: string) => void): () => void
  onClearPeek(listener: () => void): () => void
  onProjectCrumb(projectName: string | null): void
  openInboxItem(id: string): void
  openDoc(ref: string): void
  openTaskSession(request: {
    readonly agent?: string
    readonly task: string
    readonly project: string
    readonly title: string
    readonly runId?: string
    readonly blockId?: string
    readonly sessionId?: string
    readonly originChannelId?: string
    readonly originMessageId?: string
    readonly createIfMissing?: boolean
  }): Promise<void>
  locale: string
  now(): number
}

describe('work client entry', () => {
  it('follows the Host connection state for the shell connection bar', async () => {
    const mount = async (connection: unknown) => {
      const ctx = new Context()
      const registered: Slot[] = []
      ctx.provide('slots', {
        inject: (_name: string, callback: () => unknown) => callback(),
        register: (slot: never) => { registered.push(slot); return () => {} },
      })
      ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
      ctx.provide('breadcrumbs', { register: () => () => {} })
      ctx.provide('workspaceStore', { getSnapshot: () => stateOf({}), subscribe: () => () => {} })
      ctx.provide('connection' as never, connection as never)
      const fiber = ctx.plugin({ inject, apply })
      await fiber.await()
      const injected = registered.find(slot => slot.name === 'main')!.inject!()
      return { fiber, hostBanner: () => injected.hooks.hostBanner.getSnapshot() }
    }
    const state = createSnapshotStore<string | undefined>(undefined)
    const live = await mount({ state })
    await vi.waitFor(() => { expect(live.hostBanner()).toBe(false) })
    state.set('reconnecting')
    await vi.waitFor(() => { expect(live.hostBanner()).toBe(true) })
    state.set('connected')
    await vi.waitFor(() => { expect(live.hostBanner()).toBe(false) })
    await live.fiber.dispose()
    // A carrier that reports no state never hides a page's own offline bar.
    const silent = await mount({})
    expect(silent.hostBanner()).toBe(false)
    await silent.fiber.dispose()
  })

  it('opens the page and reads the board in parts through the Host workspace service', async () => {
    const mount = async (query?: () => Promise<unknown>) => {
      const ctx = new Context()
      const registered: Slot[] = []
      ctx.provide('slots', {
        inject: (_name: string, callback: () => unknown) => callback(),
        register: (slot: never) => { registered.push(slot); return () => {} },
      })
      ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
      ctx.provide('breadcrumbs', { register: () => () => {} })
      const load = vi.fn(() => Promise.resolve())
      ctx.provide('workspaceStore', { getSnapshot: () => stateOf({}), subscribe: () => () => {}, load })
      // The page does not declare `remote`, so reading one of its members through the container is refused.
      ctx.provide('remote' as never, {} as never)
      if (query !== undefined) ctx.provide('remote.workspace' as never, { query } as never)
      const fiber = ctx.plugin({ inject, apply })
      await fiber.await()
      const face = registered.find(slot => slot.name === 'main')!.inject!() as Injected & {
        readonly boardPager?: { query(request: { readonly kind: string }, signal?: AbortSignal): Promise<unknown> }
      }
      return { fiber, load, boardPager: face.boardPager }
    }
    const query = vi.fn(() => Promise.resolve({ ok: true }))
    const live = await mount(query)
    await expect(live.boardPager?.query({ kind: 'work_task_board' })).resolves.toEqual({ ok: true })
    await live.boardPager?.query({ kind: 'work_task_board' })
    expect(query).toHaveBeenCalledTimes(2)
    expect(live.load.mock.calls).toEqual([['work_task_board']])
    await live.fiber.dispose()
    const without = await mount()
    expect(without.boardPager).toBeUndefined()
    await without.fiber.dispose()
  })

  it('registers dictionaries, panels, breadcrumbs, and sidebar entries', async () => {
    const ctx = new Context()
    const registered: { slot: Slot; component: unknown }[] = []
    const register = vi.fn((_ns: string, _dictionary: unknown) => () => {})
    const crumbsRegistered = new Map<string, { getSnapshot(): readonly { id: string; label: string; select?: () => void }[] }>()
    ctx.provide('slots', {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (slot: never, component: unknown) => { registered.push({ slot, component }); return () => {} },
    })
    ctx.provide('locale', { register, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    ctx.provide('breadcrumbs', {
      register: (panel: string, source: { getSnapshot(): readonly { id: string; label: string; select?: () => void }[] }) => {
        crumbsRegistered.set(panel, source)
        return () => { crumbsRegistered.delete(panel) }
      },
    })
    const state = stateOf({
      doc: { status: 'ready', items: [{ id: 'doc-1', title: 'November invoice list' }] },
    } as never)
    const unsubscribe = vi.fn()
    const store = {
      getSnapshot: () => state, subscribe: vi.fn(() => unsubscribe),
      load: vi.fn(async () => {}), refetch: vi.fn(async () => {}), act: vi.fn(async () => ({ ok: true })),
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })), undo: vi.fn(async () => ({ ok: true })),
    }
    const selectPanel = vi.fn()
    const openDocs = vi.fn(() => true)
    ctx.provide('layout', { selectPanel })
    ctx.provide('uiSpaceDocsOpener', openDocs)
    ctx.provide('workspaceStore', store)
    const openSection = vi.fn()
    const retry = vi.fn()
    ctx.provide('settingsNavigation' as never, { openSection } as never)
    await ctx.plugin({ inject, apply }).await()
    expect(register).toHaveBeenCalledWith('work', expect.anything())
    const main = registered.filter(entry => entry.slot.name === 'main')
    expect(main.map(entry => entry.slot.key)).toEqual([PROJECTS_PANEL, CALENDAR_PANEL])
    const injected = main[0]?.slot.inject?.()
    expect(injected?.hooks.snapshot.getSnapshot()).toBe(state)
    expect(injected?.hooks.snapshot.subscribe(() => {})).toBe(unsubscribe)
    injected?.load('task')
    expect(store.load).toHaveBeenCalledWith('task')
    await injected?.act('deleteTask', { id: 'x' })
    expect(store.act).toHaveBeenCalledWith('deleteTask', { id: 'x' })
    await injected?.act('deleteTask', { id: 'x' }, { force: true })
    expect(store.act).toHaveBeenCalledWith('deleteTask', { id: 'x' }, { force: true })
    await injected?.activity({ limit: 5 })
    expect(store.activity).toHaveBeenCalledWith({ limit: 5 })
    await injected?.undo('a1')
    expect(store.undo).toHaveBeenCalledWith('a1')
    injected?.refetch()
    expect(store.refetch).toHaveBeenCalled()
    injected?.openDoc('doc-1')
    injected?.openDoc('november invoice list')
    injected?.openDoc('unknown-ref')
    expect(openDocs).toHaveBeenNthCalledWith(1, 'doc-1')
    expect(openDocs).toHaveBeenNthCalledWith(2, 'doc-1')
    expect(openDocs).toHaveBeenNthCalledWith(3, 'unknown-ref')
    expect(injected?.locale).toBe('en')
    injected?.openAgentSettings?.()
    expect(openSection).toHaveBeenCalledWith('agents')
    expect(injected?.now()).toBeGreaterThan(0)
    expect(crumbsRegistered.get(PROJECTS_PANEL)?.getSnapshot().map(c => c.label)).toEqual(['Projects & tasks'])
    expect(crumbsRegistered.get(CALENDAR_PANEL)?.getSnapshot().map(c => c.label)).toEqual(['Calendar'])
    injected?.onProjectCrumb('Launch')
    const projectCrumbs = crumbsRegistered.get(PROJECTS_PANEL)?.getSnapshot() ?? []
    expect(projectCrumbs.map(c => c.label)).toEqual(['Projects & tasks', 'Launch'])
    expect(projectCrumbs.map(c => c.id)).toEqual([`${PROJECTS_PANEL}:root`, `${PROJECTS_PANEL}:project`])
    const epochBefore = injected?.hooks.resetEpoch.getSnapshot() ?? 0
    projectCrumbs[0]?.select?.()
    expect(crumbsRegistered.get(PROJECTS_PANEL)?.getSnapshot().map(c => c.label)).toEqual(['Projects & tasks'])
    expect(injected?.hooks.resetEpoch.getSnapshot()).toBe(epochBefore + 1)
    expect(selectPanel).toHaveBeenCalledWith(PROJECTS_PANEL)
    const ProjectsComp = main[0]?.component as (props: Record<string, unknown>) => React.ReactElement
    const { unmount: unmountProjects } = render(<ProjectsComp
      useSnapshot={(select: (s: unknown) => unknown) => select(state)}
      useResetEpoch={(select: (n: number) => unknown) => select(injected!.hooks.resetEpoch.getSnapshot())}
      load={(kind: string) => { injected!.load(kind) }}
      act={(name: string, input: unknown) => injected!.act(name, input)}
      activity={(filter: unknown) => injected!.activity(filter)}
      undo={(id: string) => injected!.undo(id)}
      refetch={() => { injected!.refetch() }}
      t={t}
      locale="en"
      now={() => injected!.now()}
    />)
    unmountProjects()
    injected?.onProjectCrumb('Launch')
    injected?.onProjectCrumb(null)
    expect(crumbsRegistered.get(PROJECTS_PANEL)?.getSnapshot().map(c => c.label)).toEqual(['Projects & tasks'])
    // Trigger before any listener subscribes -> queued as pendingCreate
    expect(ctx.uiWorkNewTask?.()).toBe(true)
    expect(selectPanel).toHaveBeenCalledWith(PROJECTS_PANEL)
    const received: ('task' | 'project')[] = []
    const unsub1 = injected?.onCreateRequest((kind) => { received.push(kind) })
    expect(received).toEqual(['task'])
    // Trigger while subscribed -> delivered immediately
    expect(ctx.uiWorkNewProject?.()).toBe(true)
    expect(received).toEqual(['task', 'project'])
    unsub1?.()
    // Subscribe with no pending create -> nothing delivered immediately
    const unsub2 = injected?.onCreateRequest((kind) => { received.push(kind) })
    expect(received).toEqual(['task', 'project'])
    unsub2?.()
    const side = registered.filter(entry => entry.slot.name === 'sidebar.panellist')
    expect(side.map(entry => entry.slot.order)).toEqual([20, 26])
    expect(side.map(entry => entry.slot.label?.())).toEqual(['Projects & tasks', 'Calendar'])
    const Icon = side[0]?.component as (props: { size: number }) => React.ReactElement
    expect(render(<Icon size={16} />).container.querySelector('svg')).not.toBeNull()
    // Without a signed-in member the page is replaced by a notice that offers another try.
    ctx.provide('uiSpaceMemberAccess' as never, { subscribe: () => () => {}, getSnapshot: () => ({ unbound: true, signal: undefined }) } as never)
    ctx.provide('uiSpaceMembers' as never, { retry } as never)
    const gate = render(<ProjectsComp />)
    expect(gate.container.textContent).toContain(t('noAccess.title'))
    expect(gate.container.textContent).toContain(t('noAccess.body'))
    fireEvent.click(gate.getByRole('button', { name: kit.en.memberPageRetry }))
    expect(retry).toHaveBeenCalledOnce()
    gate.unmount()
    hostApply(new Context())
  })

  it('openTaskSession selects exact sessionId and creates & persists a fresh session when absent without reusing unrelated currentId', async () => {
    const ctx = new Context()
    const registered: { slot: Slot; component: unknown }[] = []
    ctx.provide('slots', {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (slot: never, component: unknown) => { registered.push({ slot, component }); return () => {} },
    })
    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    ctx.provide('breadcrumbs', { register: () => () => {} })
    const state = stateOf({
      task: { status: 'ready', items: [{ id: 'CAN-9', title: 'Fix auth', desc: 'Resolve token race', project: 'p1' }] },
      project: { status: 'ready', items: [{ id: 'p1', name: 'Core' }] },
    } as never)
    const store = {
      getSnapshot: () => state, subscribe: () => () => {},
      load: vi.fn(async () => {}), refetch: vi.fn(async () => {}), act: vi.fn(async () => ({ ok: true })),
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })), undo: vi.fn(async () => ({ ok: true })),
    }
    const selectPanel = vi.fn()
    const openSession = vi.fn()
    const selectSession = vi.fn()
    const setDraft = vi.fn()
    const createSession = vi.fn(async () => ({ sessionId: 'ses-fresh-42' }))
    ctx.provide('layout', { selectPanel })
    ctx.provide('uiWorkspace', { openSession })
    ctx.provide('workspaces', { getSnapshot: () => ({ items: [{ workspaceId: 'ws-1', cwd: '/repo/app', sessionIds: [] }] }) })
    ctx.provide('sessions', {
      currentId: { getSnapshot: () => 'ses-unrelated-999' },
      selectSession,
    })
    ctx.provide('sessionController' as never, { createSession } as never)
    ctx.provide('conversation', { input: { shell: () => ({ draftSnapshot: { text: '' }, setDraft }) } })
    ctx.provide('workspaceStore', store)
    await ctx.plugin({ inject, apply }).await()

    const main = registered.find(entry => entry.slot.name === 'main')
    const injected = main?.slot.inject?.()

    // 1. Existing sessionId -> selects exact session and closes panel, never touching unrelated currentId
    await injected?.openTaskSession({ agent: 'scout', task: 'CAN-9', project: 'p1', title: 'Fix auth', sessionId: 'ses-exact-7' })
    expect(store.act).not.toHaveBeenCalledWith('bindSessionAgent', expect.anything())
    expect(selectSession).toHaveBeenCalledWith('ses-exact-7')
    expect(openSession).toHaveBeenCalledWith('ses-exact-7', { highlightText: 'CAN-9' })
    expect(selectPanel).toHaveBeenCalledWith(null)
    expect(createSession).not.toHaveBeenCalled()

    // 2. Missing sessionId -> creates fresh session, binds agent, persists onto runId via updateRun, seeds draft
    store.act.mockClear()
    selectSession.mockClear()
    openSession.mockClear()
    await injected?.openTaskSession({ agent: 'scout', task: 'CAN-9', project: 'p1', title: 'Fix auth', runId: 'run-5' })
    expect(createSession).toHaveBeenCalledWith({ cwd: '/repo/app', workspaceId: 'ws-1' })
    expect(store.act).toHaveBeenCalledWith('bindSessionAgent', { sessionId: 'ses-fresh-42', agent: 'scout', title: 'Fix auth' })
    expect(store.act).toHaveBeenCalledWith('updateRun', { id: 'run-5', session: 'ses-fresh-42' })
    expect(selectSession).toHaveBeenCalledWith('ses-fresh-42')
    expect(openSession).toHaveBeenCalledWith('ses-fresh-42')
    expect(selectSession).not.toHaveBeenCalledWith('ses-unrelated-999')
    expect(setDraft).toHaveBeenCalledWith(expect.stringContaining('Task CAN-9: Fix auth'))
  })

  it('openTaskSession reads workspaces.list.getSnapshot().items[].path, renames and dispatches prompt on creation, and never re-sends on existing sessions', async () => {
    const ctx = new Context()
    const registered: { slot: Slot; component: unknown }[] = []
    ctx.provide('slots', {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (slot: never, component: unknown) => { registered.push({ slot, component }); return () => {} },
    })
    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    ctx.provide('breadcrumbs', { register: () => () => {} })
    const state = stateOf({
      task: { status: 'ready', items: [{ id: 'CAN-1', title: '测试', desc: 'Verify full flow', project: 'p1' }] },
      project: { status: 'ready', items: [{ id: 'p1', name: 'Core' }] },
    } as never)
    const store = {
      getSnapshot: () => state, subscribe: () => () => {},
      load: vi.fn(async () => {}), refetch: vi.fn(async () => {}), act: vi.fn(async () => ({ ok: true })),
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })), undo: vi.fn(async () => ({ ok: true })),
    }
    const selectPanel = vi.fn()
    const openSession = vi.fn()
    const setDraft = vi.fn()
    const create = vi.fn(async (_opts?: { workspaceId?: string; cwd?: string }) => 'ses-prod-1')
    const prompt = vi.fn(async () => ({ ok: true }))
    const rename = vi.fn(async () => ({ ok: true, value: { title: 'CAN-1: 测试', seq: 1 } }))
    const refresh = vi.fn(async () => {})
    const byId: Record<string, { id: string; cwd?: string; blank?: boolean; running?: boolean }> = {
      'ses-existing-live': { id: 'ses-existing-live', cwd: '/Users/dev/project', blank: false, running: false },
    }
    ctx.provide('layout', { selectPanel })
    ctx.provide('uiWorkspace', { openSession })
    ctx.provide('workspaces', {
      list: {
        getSnapshot: () => ({
          items: [{ workspaceId: 'ws-main', path: '/Users/dev/project', title: 'project', sessionIds: [] }],
        }),
      },
    })
    ctx.provide('sessions', {
      create,
      refresh,
      list: { getSnapshot: () => ({ phase: 'ready', byId }) },
      binding: (id: string) => (id === 'ses-prod-1' ? { session: { prompt, rename, getSnapshot: () => ({ blank: true, running: false }) } } : undefined),
    })
    ctx.provide('conversation', { input: { shell: () => ({ draftSnapshot: { text: '' }, setDraft }) } })
    ctx.provide('workspaceStore', store)
    await ctx.plugin({ inject, apply }).await()

    const main = registered.find(entry => entry.slot.name === 'main')
    const injected = main?.slot.inject?.()

    // 1. Existing live session in sessions.list -> opens directly without creating a duplicate or re-sending the prompt.
    await injected?.openTaskSession({ agent: 'role-2', task: 'CAN-1', project: 'p1', title: '测试', sessionId: 'ses-existing-live' })
    expect(create).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
    expect(openSession).toHaveBeenCalledWith('ses-existing-live', { highlightText: 'CAN-1' })
    expect(selectPanel).toHaveBeenCalledWith(null)

    // 2. Starting execution without a sessionId resolves workspaceId from workspaces.list (with .path),
    // creates the session, binds the agent, renames it, and dispatches the prompt.
    store.act.mockClear()
    openSession.mockClear()
    await injected?.openTaskSession({ agent: 'role-2', task: 'CAN-1', project: 'p1', title: '测试', runId: 'run-1' })
    expect(create).toHaveBeenCalledWith({ workspaceId: 'ws-main' })
    expect(store.act).toHaveBeenCalledWith('bindSessionAgent', { sessionId: 'ses-prod-1', agent: 'role-2', title: '测试' })
    expect(openSession).toHaveBeenCalledWith('ses-prod-1')
    expect(rename).toHaveBeenCalledWith('测试')
    const promptText: unknown = expect.stringContaining('Task CAN-1: 测试')
    expect(prompt).toHaveBeenCalledWith([{ type: 'text', text: promptText }], 'queue')
    expect(setDraft).not.toHaveBeenCalled()
    expect(store.act).toHaveBeenCalledWith('updateRun', { id: 'run-1', session: 'ses-prod-1' })

    // 3. Opening an existing linked sessionId NEVER silently creates a new session or overwrites run.session (P1-11).
    create.mockClear()
    prompt.mockClear()
    refresh.mockClear()
    store.act.mockClear()
    openSession.mockClear()
    await injected?.openTaskSession({ agent: 'role-2', task: 'CAN-1', project: 'p1', title: '测试', runId: 'run-stale', sessionId: 'ses-hidden-thread-gone' })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
    expect(store.act).not.toHaveBeenCalledWith('updateRun', expect.anything())
    expect(openSession).toHaveBeenCalledWith('ses-hidden-thread-gone', { highlightText: 'CAN-1' })

    // 4. Explicit Start Run (`createIfMissing: true`) preserves the Session already chosen by the Host.
    create.mockClear()
    prompt.mockClear()
    refresh.mockClear()
    store.act.mockClear()
    await injected?.openTaskSession({ agent: 'role-2', task: 'CAN-1', project: 'p1', title: '测试', runId: 'run-stale', sessionId: 'ses-hidden-thread-gone', createIfMissing: true })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
    expect(store.act).not.toHaveBeenCalledWith('updateRun', expect.anything())
    expect(openSession).toHaveBeenLastCalledWith('ses-hidden-thread-gone', { highlightText: 'CAN-1' })
  })

  it('routes openTaskSession to Comms origin channel/message, resolves workspace-comms session IDs, and dismisses sidePeek (P1-11)', async () => {
    const ctx = new Context()
    const registered: { slot: Slot; component: unknown }[] = []
    ctx.provide('slots', {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (slot: never, component: unknown) => { registered.push({ slot, component }); return () => {} },
    })
    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    ctx.provide('breadcrumbs', { register: () => () => {} })
    const state = stateOf({
      task: {
        status: 'ready',
        items: [
          { id: 'CAN-10', title: 'From chat', project: 'p1', originChannelId: 'ch-ops', originMessageId: 'msg-77' },
        ],
      },
      project: { status: 'ready', items: [{ id: 'p1', name: 'Core' }] },
      run: { status: 'ready', items: [{ id: 'previous-run', session: 'resident-old-thread' }] },
      session: {
        status: 'ready',
        items: [{ id: 'ws-ses-entity-1', title: 'Agent session', sessionId: 'prod-ses-real-9' }],
      },
    } as never)
    const store = {
      getSnapshot: () => state, subscribe: () => () => {},
      load: vi.fn(async () => {}), refetch: vi.fn(async () => {}), act: vi.fn(async () => ({ ok: true })),
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })), undo: vi.fn(async () => ({ ok: true })),
    }
    const selectPanel = vi.fn()
    const openSession = vi.fn()
    const openChannel = vi.fn()
    const closeSidePeek = vi.fn()
    ctx.provide('layout', { selectPanel })
    const unavailable = vi.fn()
    ctx.provide('uiWorkspace', { openSession, beginSessionOpening: () => ({ unavailable }) })
    ctx.provide('uiCommsOpenChannel', openChannel)
    ctx.provide('sidePeek', { close: closeSidePeek, register: () => () => {}, open: () => true } as never)
    ctx.provide('workspaceStore', store)
    await ctx.plugin({ inject, apply }).await()

    const injected = registered.find(entry => entry.slot.name === 'main')?.slot.inject?.()

    // 1. Task with originChannelId/originMessageId routes to uiCommsOpenChannel and dismisses sidePeek without creating a session.
    await injected?.openTaskSession({ task: 'CAN-10', project: 'p1', title: 'From chat', createIfMissing: false })
    expect(closeSidePeek).toHaveBeenCalledTimes(1)
    expect(openChannel).toHaveBeenCalledWith('ch-ops', { messageId: 'msg-77' })
    expect(openSession).not.toHaveBeenCalled()
    expect(store.act).not.toHaveBeenCalled()

    // 2. chat:-prefixed sessionId routes to Comms channel.
    openChannel.mockClear()
    await injected?.openTaskSession({ task: 'CAN-10', project: 'p1', title: 'From chat', sessionId: 'chat:ch-design', originMessageId: 'msg-88' })
    expect(openChannel).toHaveBeenCalledWith('ch-design', { messageId: 'msg-88' })

    // 3. workspace-comms work session entity id resolves to real productSessionId before calling uiWorkspace.openSession.
    openSession.mockClear()
    await injected?.openTaskSession({ task: 'CAN-10', project: 'p1', title: 'From chat', sessionId: 'ws-ses-entity-1', createIfMissing: false })
    expect(openSession).toHaveBeenCalledWith('prod-ses-real-9', { highlightText: 'CAN-10' })
    expect(selectPanel).toHaveBeenCalledWith(null)
    expect(store.act).not.toHaveBeenCalledWith('createSession', expect.anything())
    await injected?.openTaskSession({ task: 'CAN-11', project: 'p1', title: 'Earlier run', runId: 'previous-run', createIfMissing: false })
    expect(openSession).toHaveBeenLastCalledWith('resident-old-thread', { highlightText: 'CAN-11' })
    expect(store.act).not.toHaveBeenCalled()

    // With no Session to open, the click still shows a notice.
    selectPanel.mockClear()
    await injected?.openTaskSession({ task: '', project: 'p1', title: 'Nothing linked', createIfMissing: false })
    expect(unavailable).toHaveBeenCalledOnce()
    expect(selectPanel).toHaveBeenCalledWith(null)
  })

  it('tracks ctx.weekStartPreference reactively via hooks.weekStartsOnSunday (P1-36)', async () => {
    const ctx = new Context()
    const registered: { slot: Slot; component: unknown }[] = []
    ctx.provide('slots', {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (slot: never, component: unknown) => { registered.push({ slot, component }); return () => {} },
    })
    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    ctx.provide('breadcrumbs', { register: () => () => {} })
    const state = stateOf({})
    ctx.provide('workspaceStore', {
      getSnapshot: () => state, subscribe: () => () => {},
      load: vi.fn(async () => {}), refetch: vi.fn(async () => {}), act: vi.fn(async () => ({ ok: true })),
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })), undo: vi.fn(async () => ({ ok: true })),
    })
    const prefStore = createSnapshotStore<'monday' | 'sunday'>('monday')
    ctx.provide('weekStartPreference' as never, {
      value: prefStore,
      startsOnSunday: () => prefStore.getSnapshot() === 'sunday',
      isoWeekday: () => (prefStore.getSnapshot() === 'sunday' ? 7 : 1),
    } as never)
    await ctx.plugin({ inject, apply }).await()

    const injected = registered.find(entry => entry.slot.name === 'main')?.slot.inject?.()
    expect(injected?.hooks.weekStartsOnSunday.getSnapshot()).toBe(false)
    const listener = vi.fn()
    const stop = injected?.hooks.weekStartsOnSunday.subscribe(listener)
    prefStore.set('sunday')
    expect(injected?.hooks.weekStartsOnSunday.getSnapshot()).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)
    prefStore.set('monday')
    expect(injected?.hooks.weekStartsOnSunday.getSnapshot()).toBe(false)
    stop?.()
    await ctx.fiber.dispose()
  })

  describe('openTaskSession through the Host store', () => {
    interface WorkSetup {
      readonly createSession?: (request: unknown) => unknown
      readonly workspaces?: unknown
      readonly sessionController?: unknown
    }

    async function setupWork(options: WorkSetup = {}) {
      const ctx = new Context()
      const registered: { slot: Slot; component: unknown }[] = []
      ctx.provide('slots', {
        inject: (_name: string, callback: () => unknown) => callback(),
        register: (slot: never, component: unknown) => { registered.push({ slot, component }); return () => {} },
      })
      ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
      ctx.provide('breadcrumbs', { register: () => () => {} })
      const state = stateOf({
        task: {
          status: 'ready',
          items: [{
            id: 'CAN-2',
            title: 'Wire store',
            desc: 'Create sessions through the store',
            project: 'p1',
            subs: [{ id: 's1', title: 'Design', done: true }, { id: 's2', title: 'Build', done: false }],
          }],
        },
        project: { status: 'ready', items: [{ id: 'p1', name: 'Core' }] },
      } as never)
      const store = {
        getSnapshot: () => state, subscribe: () => () => {},
        load: vi.fn(async () => {}), refetch: vi.fn(async () => {}),
        act: vi.fn(async (name: string, input: unknown) => (
          name === 'createSession' && options.createSession !== undefined
            ? options.createSession(input)
            : { ok: true }
        )),
        activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })), undo: vi.fn(async () => ({ ok: true })),
      }
      const selectPanel = vi.fn()
      const setDraft = vi.fn()
      ctx.provide('layout', { selectPanel })
      ctx.provide('conversation', { input: { shell: () => ({ draftSnapshot: { text: '' }, setDraft }) } })
      if (options.workspaces !== undefined) ctx.provide('workspaces', options.workspaces as never)
      if (options.sessionController !== undefined) ctx.provide('sessionController' as never, options.sessionController as never)
      ctx.provide('workspaceStore', store)
      await ctx.plugin({ inject, apply }).await()
      const injected = registered.find(entry => entry.slot.name === 'main')?.slot.inject?.()
      return { injected, store, selectPanel, setDraft }
    }

    it('creates the session with task, project and workspace path, lists subtasks in the prompt, and starts a run', async () => {
      const { injected, store, setDraft } = await setupWork({
        createSession: () => ({ ok: true, value: { sessionId: 'ses-store-1' } }),
        workspaces: { list: { getSnapshot: () => ({ items: [{ path: '/repo/core' }] }) } },
      })
      await injected?.openTaskSession({ agent: 'scout', task: 'CAN-2', project: 'p1', title: 'Wire store' })
      expect(store.act).toHaveBeenCalledWith('createSession', {
        agent: 'scout', title: 'Wire store', task: 'CAN-2', project: 'p1', cwd: '/repo/core',
      })
      expect(store.act).toHaveBeenCalledWith('startRun', {
        task: 'CAN-2', project: 'p1', agent: 'scout', title: 'Wire store', session: 'ses-store-1',
      })
      const draft = setDraft.mock.calls[0]?.[0] as string
      expect(draft).toContain('Project: Core')
      expect(draft).toContain('Subtasks:\n1. [x] Design\n2. [ ] Build')
    })

    it('omits empty task, project and workspace fields from the store session request and starts no run', async () => {
      const { injected, store } = await setupWork({ createSession: () => ({ ok: true, value: 'ses-store-2' }) })
      await injected?.openTaskSession({ agent: 'scout', task: '', project: '', title: 'Ad hoc' })
      expect(store.act).toHaveBeenCalledWith('createSession', { agent: 'scout', title: 'Ad hoc' })
      expect(store.act).not.toHaveBeenCalledWith('startRun', expect.anything())
    })

    it('records no run and binds no agent when the store cannot create the session', async () => {
      const { injected, store, selectPanel } = await setupWork({ createSession: () => ({ ok: false, status: 'refused' }) })
      await injected?.openTaskSession({ agent: 'scout', task: 'CAN-2', project: 'p1', title: 'Wire store' })
      expect(selectPanel).toHaveBeenCalledWith(null)
      expect(store.act).not.toHaveBeenCalledWith('bindSessionAgent', expect.anything())
      expect(store.act).not.toHaveBeenCalledWith('startRun', expect.anything())
    })

    it('starts an unassigned run without project or agent fields', async () => {
      const { injected, store } = await setupWork({
        sessionController: { createSession: async () => ({ sessionId: 'ses-ctl-1' }) },
      })
      await injected?.openTaskSession({ task: 'CAN-2', project: '', title: 'Wire store' })
      expect(store.act).toHaveBeenCalledWith('startRun', { task: 'CAN-2', title: 'Wire store', session: 'ses-ctl-1' })
      expect(store.act).not.toHaveBeenCalledWith('bindSessionAgent', expect.anything())
    })
  })

  it('stores and clears uiGoalsWorkspaceComponent without invoking it as a snapshot updater', async () => {
    const ctx = new Context()
    const registered: { slot: Slot; component: unknown }[] = []
    ctx.provide('slots', {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (slot: never, component: unknown) => { registered.push({ slot, component }); return () => {} },
    })
    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    ctx.provide('breadcrumbs', { register: () => () => {} })
    const state = stateOf({})
    ctx.provide('workspaceStore', {
      getSnapshot: () => state, subscribe: () => () => {},
      load: vi.fn(async () => {}), refetch: vi.fn(async () => {}), act: vi.fn(async () => ({ ok: true })),
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })), undo: vi.fn(async () => ({ ok: true })),
    })
    await ctx.plugin({ inject, apply }).await()

    const injected = registered.find(entry => entry.slot.name === 'main')?.slot.inject?.()
    expect(injected?.hooks.goalsEmbed.getSnapshot().component).toBeNull()

    const embeddedFn = vi.fn(({ toolbarHost }: { readonly toolbarHost: HTMLElement | null }) => toolbarHost)
    const disposeProvider = ctx.provide('uiGoalsWorkspaceComponent', embeddedFn)
    await vi.waitFor(() => {
      expect(injected?.hooks.goalsEmbed.getSnapshot().component).toBe(embeddedFn)
    })
    expect(embeddedFn).not.toHaveBeenCalled()

    disposeProvider()
    await vi.waitFor(() => {
      expect(injected?.hooks.goalsEmbed.getSnapshot().component).toBeNull()
    })
    expect(embeddedFn).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('applies Projects routes from the shell, preserves task and project ID case, and unsubscribes on disposal', async () => {
    const hash = createSnapshotStore('#/projects/CAN-142')
    const ctx = new Context()
    const registered: { slot: Slot; component: unknown }[] = []
    const selectPanel = vi.fn()
    ctx.provide('layout', { selectPanel, hash })
    ctx.provide('slots', {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (slot: never, component: unknown) => { registered.push({ slot, component }); return () => {} },
    })
    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    ctx.provide('breadcrumbs', { register: () => () => {} })
    const state = stateOf({})
    ctx.provide('workspaceStore', {
      getSnapshot: () => state, subscribe: () => () => {},
      load: vi.fn(async () => {}), refetch: vi.fn(async () => {}), act: vi.fn(async () => ({ ok: true })),
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })), undo: vi.fn(async () => ({ ok: true })),
    })
    await ctx.plugin({ inject, apply }).await()

    const injected = registered.find(entry => entry.slot.name === 'main')?.slot.inject?.()
    const focusedTasks: string[] = []
    const focusedProjects: string[] = []
    const clears: number[] = []
    injected?.onFocusTask((id: string) => { focusedTasks.push(id) })
    injected?.onFocusProject((id: string) => { focusedProjects.push(id) })
    injected?.onClearPeek(() => { clears.push(1) })
    expect(focusedTasks).toEqual(['CAN-142'])

    hash.set('#/projects/project/LaunchPad')
    expect(focusedProjects).toEqual(['LaunchPad'])
    expect(injected?.hooks.workTab.getSnapshot()).toBe('projects')

    hash.set('#/projects/overview')
    expect(injected?.hooks.workTab.getSnapshot()).toBe('projects')
    expect(clears).toHaveLength(1)

    hash.set('#/projects/calendar')
    expect(injected?.hooks.workTab.getSnapshot()).toBe('calendar')

    hash.set('#/projects')
    expect(injected?.hooks.workTab.getSnapshot()).toBe('tasks')
    expect(clears).toHaveLength(2)

    await ctx.fiber.dispose()
    hash.set('#/projects/CAN-999')
    expect(focusedTasks).toEqual(['CAN-142'])
  })
})
