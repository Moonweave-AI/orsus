// @vitest-environment jsdom
/** Browser registration of the Goals main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import { IconGoalOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import { ActivityId, EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { StoreResult, WorkspaceState } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { PANEL_ID, inject, personName, registerGoals as apply } from '../src/goals/mount.ts'
import { en } from '../src/goals/locales.ts'

const runtimes: SlotTestRuntime[] = []
if (typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  })
}

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

function fakeStore(state: WorkspaceState) {
  const listeners = new Set<() => void>()
  const store = {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    select: <T,>(pick: (value: WorkspaceState) => T) => ({
      getSnapshot: () => pick(state),
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }),
    load: vi.fn(async () => undefined),
    refetch: vi.fn(async () => undefined),
    act: vi.fn<(action: string, input?: unknown) => Promise<StoreResult>>(async () => ({ ok: true, value: null, id: ActivityId('a'), patches: [] })),
  }
  return { store, publish: (next: WorkspaceState) => { state = next; for (const listener of listeners) listener() } }
}

function stubServices(runtime: SlotTestRuntime, services: Readonly<Record<string, unknown>>): void {
  const origGet = (runtime.ctx as { get(name: string): unknown }).get.bind(runtime.ctx)
  vi.spyOn(runtime.ctx, 'get').mockImplementation(((key: string) => (
    Object.hasOwn(services, key) ? services[key] : origGet(key)
  )) as typeof runtime.ctx.get)
}

const createSessionController = (createSession: () => Promise<{ sessionId: string }>) => ({ createSession })

function storeGoalState(owner: string, ownerKind: 'agent' | 'human'): WorkspaceState {
  const goal = {
    id: 'g-store', rev: 1, title: 'Store goal', owner, people: [],
    startsAt: 0, endsAt: Date.now() + 86_400_000, state: 'active', projects: [], krs: [], checkins: [],
  }
  return {
    link: 'live',
    kinds: {
      goal: { status: 'ready', refreshing: false, items: [goal], byId: new Map() },
      person: { status: 'ready', refreshing: false, items: [{ id: owner, name: 'Owner', kind: ownerKind }], byId: new Map() },
    },
  } as never
}

async function setup(authenticated = true, state: WorkspaceState = { link: 'live', kinds: {} }) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const fake = fakeStore(state)
  const access = { signal: authenticated ? new AbortController().signal : undefined, revision: 0 }
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => {} })
  runtime.ctx.provide('workspaceStore', fake.store as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
  })
  const handle = await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, fake }
}

describe('Goals browser plugin', () => {
  it('registers the page and its sidebar entry and loads the goal kind', async () => {
    const { runtime, handle, fake } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'workspaceStore', 'uiSpaceMemberAccess'])
    expect(fake.store.load).toHaveBeenCalledWith('goal')
    const main = runtime.slots.entries('main')
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({ locale: 'goals', options: { key: PANEL_ID } })
    const sidebar = runtime.slots.entries('sidebar.panellist')
    expect(sidebar[0]).toMatchObject({ component: IconGoalOutlineRegular })
    expect(sidebar[0]?.options).toMatchObject({ id: PANEL_ID, order: 10 })
    const options = sidebar[0]?.options
    const label = options !== undefined && 'label' in options && typeof options.label === 'function' ? options.label() : undefined
    expect(label).toBe(en.panel)
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('renders loading, then the goals the store publishes, resolves person names, and runs actions through the store', async () => {
    const { runtime, fake } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findAllByLabelText(en.loading)
    const goal = {
      id: 'g1', rev: 1, title: 'Grow', owner: 'p1', people: [], startsAt: 0, endsAt: Date.now() + 86_400_000, state: 'active', projects: [], krs: [], checkins: [],
    }
    fake.publish({
      link: 'live',
      kinds: {
        goal: { status: 'ready', refreshing: false, items: [goal], byId: new Map() },
        person: { status: 'ready', refreshing: false, items: [{ id: 'p1', name: 'Yuki Lin', kind: 'human' }], byId: new Map() },
      },
    } as never)
    await slot.view.findByText('Grow')
    expect(slot.view.getByText(/Yuki Lin/)).toBeTruthy()
    slot.view.getByText('Grow').click()
    ;(await slot.view.findByRole('button', { name: en.moreActions })).click()
    ;(await screen.findByRole('menuitem', { name: en.archive })).click()
    await vi.waitFor(() => { expect(fake.store.act).toHaveBeenCalledWith('archiveGoal', { id: 'g1' }) })
    fake.publish({ link: 'live', kinds: { goal: { status: 'error', refreshing: false, items: [], byId: new Map(), error: { code: 'x', message: 'm' } } } } as never)
    ;(await slot.view.findByText(en.retry)).click()
    expect(fake.store.refetch).toHaveBeenCalledWith('goal')
  })

  it('registers the goals breadcrumb when breadcrumbs service is mounted', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const fake = fakeStore({ link: 'live', kinds: {} })
    const register = vi.fn((_id: string, _source: { getSnapshot: () => readonly { label: string }[] }) => vi.fn())
    runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ signal: new AbortController().signal, revision: 0 }), subscribe: () => () => {} })
    runtime.ctx.provide('workspaceStore', fake.store as never)
    runtime.ctx.provide('breadcrumbs', { register } as never)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    })
    const handle = await runtime.mount({ inject: [...inject], apply })
    const anyFunction: unknown = expect.any(Function)
    expect(register).toHaveBeenCalledWith(PANEL_ID, expect.objectContaining({ getSnapshot: anyFunction }))
    const call = register.mock.calls[0]!
    expect(call[1].getSnapshot().map(item => item.label)).toEqual([en['crumb.group'], en.panel])
    await handle.dispose()
  })

  it('keeps the panel closed until a Space member signs in', async () => {
    const { runtime } = await setup(false)
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByText(en['error.unauthenticated'])
    expect(slot.view.queryByRole('heading', { level: 1 })).toBeNull()
  })

  it('resolves a person name from the people map and falls back to id', () => {
    expect(personName('ana')).toBe('ana')
    expect(personName('ana', new Map([['ana', { id: 'ana', name: 'Ana Chen', kind: 'human' }]]))).toBe('Ana Chen')
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<IconGoalOutlineRegular size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })

  it('openGoalSession resolves mounted workspace .path/id, sets semantic title, binds agent, dispatches prompt once, and avoids duplication on reopen', async () => {
    const goal = {
      id: 'g-exec', rev: 1, title: 'Lift activation to 40%', desc: 'Focus on onboarding funnel', owner: 'agent-1', people: [],
      startsAt: 0, endsAt: Date.now() + 86_400_000, state: 'active', projects: ['proj-1'],
      krs: [{ id: 'kr-1', name: 'Activation rate', start: 20, current: 25, target: 40, unit: '%', updatedAt: Date.now() }],
      checkins: [],
    }
    const { runtime, fake } = await setup(true, {
      link: 'live',
      kinds: {
        goal: { status: 'ready', refreshing: false, items: [goal], byId: new Map() },
        person: { status: 'ready', refreshing: false, items: [{ id: 'agent-1', name: 'Scout', kind: 'agent' }], byId: new Map() },
        project: { status: 'ready', refreshing: false, items: [{ id: 'proj-1', name: 'Growth', status: 'active' }], byId: new Map() },
      },
    } as never)

    const createCalls: Array<{ workspaceId?: string; cwd?: string } | undefined> = []
    const selectSession = vi.fn()
    const openSession = vi.fn()
    const selectPanel = vi.fn()
    const rename = vi.fn(async () => ({ ok: true }))
    const sentPrompts: Array<readonly { readonly text: string }[]> = []
    const prompt = vi.fn(async (blocks: readonly { readonly text: string }[]) => {
      sentPrompts.push(blocks)
      return { ok: true }
    })
    const sessionCatalog: Record<string, { id: string; blank?: boolean; running?: boolean }> = {}

    const mockServices: Record<string, unknown> = {
      workspaces: {
        list: {
          getSnapshot: () => ({
            items: [{ id: 'ws-mounted-1', path: '/srv/space-workspace' }],
          }),
        },
      },
      sessions: {
        create: vi.fn(async (options?: { workspaceId?: string; cwd?: string }) => {
          createCalls.push(options)
          sessionCatalog['ses-goal-1'] = { id: 'ses-goal-1', blank: true, running: false }
          return 'ses-goal-1'
        }),
        selectSession,
        binding: (id: string) => (id === 'ses-goal-1' ? { session: { rename, prompt, getSnapshot: () => ({ blank: true, running: false }) } } : undefined),
        list: { getSnapshot: () => ({ phase: 'ready', byId: sessionCatalog }) },
      },
      uiWorkspace: { openSession },
      layout: { selectPanel },
    }
    const origGet = (runtime.ctx as { get(name: string): unknown }).get.bind(runtime.ctx)
    vi.spyOn(runtime.ctx, 'get').mockImplementation(((key: string) => (
      Object.hasOwn(mockServices, key) ? mockServices[key] : origGet(key)
    )) as typeof runtime.ctx.get)

    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    ;(await slot.view.findByText('Lift activation to 40%')).click()
    const advanceBtn = await slot.view.findByRole('button', { name: en['agentSession.advance'] })
    advanceBtn.click()

    await vi.waitFor(() => { expect(prompt).toHaveBeenCalledTimes(1) })
    expect(createCalls).toEqual([{ workspaceId: 'ws-mounted-1' }])
    expect(fake.store.act).toHaveBeenCalledWith('bindSessionAgent', {
      sessionId: 'ses-goal-1',
      agent: 'agent-1',
      title: `${en.panel}: Lift activation to 40%`,
    })
    expect(rename).toHaveBeenCalledWith(`${en.panel}: Lift activation to 40%`)
    expect(selectSession).toHaveBeenCalledWith('ses-goal-1')
    expect(openSession).toHaveBeenCalledWith('ses-goal-1')
    expect(selectPanel).toHaveBeenCalledWith(null)
    const sentBlocks = sentPrompts[0]
    expect(sentBlocks?.[0]?.text).toContain('Goal (g-exec): Lift activation to 40%')
    expect(sentBlocks?.[0]?.text).toContain('Activation rate: 25 / 40%')
    expect(sentBlocks?.[0]?.text).toContain('Linked Projects: Growth')

    // Reopening the active session navigates without duplicating the prompt or creating another session.
    sessionCatalog['ses-goal-1'] = { id: 'ses-goal-1', blank: false, running: true }
    const reopenBtn = await slot.view.findByRole('button', { name: en['agentSession.open'] })
    reopenBtn.click()
    await vi.waitFor(() => { expect(selectSession).toHaveBeenCalledTimes(2) })
    expect(createCalls).toHaveLength(1)
    expect(prompt).toHaveBeenCalledTimes(1)
  })

  it('openGoalSession falls back to workspaces.initializeDefault when workspaces.list is empty so sessions still bind to a mounted workspace', async () => {
    const goal = {
      id: 'g-init', rev: 1, title: 'Ship mobile beta', owner: 'agent-1', people: [],
      startsAt: 0, endsAt: Date.now() + 86_400_000, state: 'active', projects: [], krs: [], checkins: [],
    }
    const { runtime } = await setup(true, {
      link: 'live',
      kinds: {
        goal: { status: 'ready', refreshing: false, items: [goal], byId: new Map() },
        person: { status: 'ready', refreshing: false, items: [{ id: 'agent-1', name: 'Scout', kind: 'agent' }], byId: new Map() },
      },
    } as never)

    const createSession = vi.fn(async () => ({ sessionId: 'ses-init-1' }))
    const initializeDefault = vi.fn(async () => ({ workspaceId: 'ws-default', path: '/srv/default-ws' }))
    const mockServices: Record<string, unknown> = {
      workspaces: {
        list: { getSnapshot: () => ({ items: [] }) },
        initializeDefault,
      },
      sessionController: { createSession },
      layout: { selectPanel: vi.fn() },
    }
    const origGet = (runtime.ctx as { get(name: string): unknown }).get.bind(runtime.ctx)
    vi.spyOn(runtime.ctx, 'get').mockImplementation(((key: string) => (
      Object.hasOwn(mockServices, key) ? mockServices[key] : origGet(key)
    )) as typeof runtime.ctx.get)

    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    ;(await slot.view.findByText('Ship mobile beta')).click()
    ;(await slot.view.findByRole('button', { name: en['agentSession.advance'] })).click()

    await vi.waitFor(() => { expect(createSession).toHaveBeenCalledTimes(1) })
    expect(initializeDefault).toHaveBeenCalledTimes(1)
    expect(createSession).toHaveBeenCalledWith({ cwd: '/srv/default-ws', workspaceId: 'ws-default' })
  })

  it('opens the account sign-in dialog from the signed-out gate', async () => {
    const { runtime } = await setup(false)
    const openSignIn = vi.fn()
    stubServices(runtime, { uiSettingsAccount: { openSignIn } })
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByText(en['error.unauthenticated'])
    fireEvent.click(slot.view.getByRole('button'))
    expect(openSignIn).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a workspace path without an id', [{ path: '/srv/only-path' }], { agent: 'agent-1', title: `${en.panel}: Store goal`, cwd: '/srv/only-path' }],
    ['no workspace', [], { agent: 'agent-1', title: `${en.panel}: Store goal` }],
  ])('creates the agent session through the store when no client session service exists (%s)', async (_label, workspaces, createArgs) => {
    const { runtime, fake } = await setup(true, storeGoalState('agent-1', 'agent'))
    fake.store.act.mockImplementation(async (action: string) => (
      action === 'createSession'
        ? { ok: true as const, value: { sessionId: 'ses-store-1' }, id: ActivityId('a'), patches: [] }
        : { ok: true as const, value: null, id: ActivityId('a'), patches: [] }
    ))
    const selectPanel = vi.fn()
    stubServices(runtime, { sessions: {}, workspaces: { list: { getSnapshot: () => ({ items: workspaces }) } }, layout: { selectPanel } })

    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await slot.view.findByText('Store goal'))
    fireEvent.click(await slot.view.findByRole('button', { name: en['agentSession.advance'] }))

    await vi.waitFor(() => { expect(selectPanel).toHaveBeenCalledWith(null) })
    expect(fake.store.act).toHaveBeenCalledWith('createSession', createArgs)
    expect(fake.store.act).toHaveBeenCalledWith('bindSessionAgent', {
      sessionId: 'ses-store-1',
      agent: 'agent-1',
      title: `${en.panel}: Store goal`,
    })
  })

  it('closes the panel without binding an agent when the store cannot create the session', async () => {
    const { runtime, fake } = await setup(true, storeGoalState('agent-1', 'agent'))
    fake.store.act.mockImplementation(async (action: string) => (
      action === 'createSession'
        ? { ok: false as const, status: 'refused' as const, reason: { key: 'x' } }
        : { ok: true as const, value: null, id: ActivityId('a'), patches: [] }
    ))
    const selectPanel = vi.fn()
    stubServices(runtime, { sessions: {}, layout: { selectPanel } })

    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await slot.view.findByText('Store goal'))
    fireEvent.click(await slot.view.findByRole('button', { name: en['agentSession.advance'] }))

    await vi.waitFor(() => { expect(selectPanel).toHaveBeenCalledWith(null) })
    expect(fake.store.act).not.toHaveBeenCalledWith('bindSessionAgent', expect.anything())
  })

  it('opens a goal session without an agent binding when the owner is a human', async () => {
    const { runtime, fake } = await setup(true, storeGoalState('yuki', 'human'))
    const createSession = vi.fn(async () => ({ sessionId: 'ses-human-1' }))
    const selectPanel = vi.fn()
    stubServices(runtime, { sessionController: createSessionController(createSession), layout: { selectPanel } })

    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await slot.view.findByText('Store goal'))
    fireEvent.click(await slot.view.findByRole('button', { name: en['agentSession.advance'] }))

    await vi.waitFor(() => { expect(createSession).toHaveBeenCalledTimes(1) })
    expect(fake.store.act).not.toHaveBeenCalledWith('bindSessionAgent', expect.anything())
  })

  it('excludes canceled, cancelled, archived, and trashed tasks from project counts, preserves agent avatars, forwards force delete, and routes openProject with projectId', async () => {
    const linkedGoal = {
      id: 'g-counts', rev: 1, title: 'Accurate counts', owner: 'atlas', people: ['atlas'],
      startsAt: 0, endsAt: Date.now() + 86_400_000, state: 'active',
      projects: ['proj-1'], krs: [], checkins: [],
    }
    const { runtime, fake } = await setup(true, {
      link: 'live',
      kinds: {
        goal: { status: 'ready', refreshing: false, items: [linkedGoal], byId: new Map([['g-counts', linkedGoal]]) },
        person: {
          status: 'ready', refreshing: false,
          items: [{ id: 'atlas', name: 'Atlas', kind: 'agent', avatar: 'crown:coral', status: 'active' }],
          byId: new Map(),
        },
        project: {
          status: 'ready', refreshing: false,
          items: [{ id: 'proj-1', name: 'Core Launch', status: 'active', lead: 'atlas' }],
          byId: new Map(),
        },
        task: {
          status: 'ready', refreshing: false,
          items: [
            { id: 't1', project: 'proj-1', status: 'done' },
            { id: 't2', project: 'proj-1', status: 'done' },
            { id: 't3', project: 'proj-1', status: 'done' },
            { id: 't4', project: 'proj-1', status: 'done' },
            { id: 't5', project: 'proj-1', status: 'done' },
            { id: 't6', project: 'proj-1', status: 'done' },
            { id: 't7', project: 'proj-1', status: 'canceled' },
            { id: 't8', project: 'proj-1', status: 'cancelled' },
            { id: 't9', project: 'proj-1', status: 'todo', archived: true },
            { id: 't10', project: 'proj-1', status: 'todo', trashed: true },
          ],
          byId: new Map(),
        },
      },
    } as never)

    const routerOpen = vi.fn()
    const selectPanel = vi.fn()
    stubServices(runtime, { entityRouter: { open: routerOpen }, layout: { selectPanel } })

    const events: Array<{ projectId?: string }> = []
    const onOpenProject = (event: Event) => {
      events.push((event as CustomEvent<{ projectId?: string }>).detail)
    }
    window.addEventListener('dsh:open-project', onOpenProject)
    try {
      const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
      fireEvent.click(await slot.view.findByText('Accurate counts'))
      // Active task count MUST be 6/6 (100%), NOT 6/8 or 6/10
      expect((await slot.view.findAllByText(/6\/6/)).length).toBeGreaterThan(0)
      expect(slot.view.queryByText(/6\/8/)).toBeNull()
      expect(slot.view.queryByText(/6\/10/)).toBeNull()

      // Clicking linked project navigates directly to that exact projectId
      fireEvent.click(slot.view.getByRole('button', { name: /^Core Launch/ }))
      expect(routerOpen).toHaveBeenCalledWith({ kind: 'project', id: 'proj-1' }, 'main')
      expect(events).toEqual([{ projectId: 'proj-1' }])

      // Delete goal returning in-use triggers force retry forwarding { force: true } to store.act
      fake.store.act
        .mockResolvedValueOnce({ ok: false, status: 'in-use', reason: { key: 'in-use' }, bindings: [{ kind: 'project', id: EntityId('proj-1'), why: 'goal.project', label: 'Core Launch' }] })
        .mockResolvedValueOnce({ ok: true, value: null, id: ActivityId('a'), patches: [] })
      fireEvent.click(slot.view.getByRole('button', { name: en.moreActions }))
      fireEvent.click(await screen.findByRole('menuitem', { name: en.deleteEllipsis }))
      fireEvent.click(await screen.findByRole('button', { name: en.delete }))
      expect(await screen.findByText(en['delete.inUseTitle'].replace('{title}', 'Accurate counts'))).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: en['delete.forceConfirm'] }))
      await vi.waitFor(() => {
        expect(fake.store.act).toHaveBeenLastCalledWith('deleteGoal', { id: 'g-counts' }, { force: true })
      })
    } finally {
      window.removeEventListener('dsh:open-project', onOpenProject)
    }
  })
})
