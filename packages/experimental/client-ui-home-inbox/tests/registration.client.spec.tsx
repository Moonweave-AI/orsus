// @vitest-environment jsdom
/** Browser registration of the Home main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import * as clientEntry from '../src/client/index.ts'
import { pagesInject as inject, registerPages as apply } from '../src/client/pages.ts'
import { HomeIcon } from '../src/home/HomeIcon.tsx'
import type { HomeFields } from '../src/home/entity.ts'
import { en } from '../src/home/locales.ts'
import { inject as homeInject, INBOX_PANEL, PANEL_ID, REFRESH_MS, registerHome } from '../src/home/mount.ts'
import type { InboxEntity } from '../src/inbox/kinds.ts'
import { BreadcrumbRegistry } from '@moonweaveai/orsus-client-ui-layout/src/client/breadcrumbs.ts'
import { SidePeekController } from '@moonweaveai/orsus-client-ui-layout/src/client/side-peek.ts'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { MainPanelId, PanelInfo } from '@moonweaveai/orsus-client-ui-layout/client'
import { peekId, peekPaths, registerPagePath, type PeekPaths, type ShowDetailCrumb } from '../src/client/paths.ts'
import { home } from './home.support.client.ts'
import { ShortcutRegistry } from '../../../client/shortcuts/src/client/registry.ts'
import { workspaceStoreStub } from './workspace-store.support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(
  withEntrypoint = false,
  shell: Readonly<Record<string, unknown>> = {},
  store = workspaceStoreStub(),
) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  let revision = 0
  let snapshot: kit.MemberAccessSnapshot = { signal: new AbortController().signal, revision }
  const listeners = new Set<() => void>()
  const setMemberAccess = (signal: AbortSignal | undefined, unbound = false): void => {
    snapshot = { signal, unbound, revision: ++revision }
    for (const listener of listeners) listener()
  }
  runtime.ctx.provide('uiSpaceMemberAccess', {
    getSnapshot: () => snapshot,
    getIdentity: () => snapshot.signal,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  })
  const panels = createSnapshotStore<PanelInfo>({ activePanelId: null })
  const breadcrumbs = new BreadcrumbRegistry(panels)
  const sidePeek = new SidePeekController({ claim: () => () => {} } as never,
    kind => runtime.slots.entries('shell.peek').some(entry => 'key' in entry.options && entry.options.key === kind))
  runtime.ctx.provide('workspaceStore', store as never)
  runtime.ctx.provide('breadcrumbs', breadcrumbs)
  runtime.ctx.provide('sidePeek', sidePeek)
  const showPanel = (id: string | null): void => { panels.set({ activePanelId: id as MainPanelId | null }) }
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  for (const [name, service] of Object.entries(shell)) {
    // The runtime already owns `sessions`; a spec only substitutes the list it observes.
    if (name === 'sessions') Object.defineProperty(runtime.sessions, 'list', { value: (service as { list: unknown }).list })
    else runtime.ctx.provide(name, service as never)
  }
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'sidebar.panel.badge': { kind: 'list', scope: 'root' },
    'sidebar.onboarding': { kind: 'single', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
    'shell.peek': { kind: 'keyed', scope: 'root' },
    'shell.topbar': { kind: 'list', scope: 'root' },
    'sidebar.right.chrome.leading': { kind: 'list', scope: 'root' },
  })
  const handle = withEntrypoint
    ? await runtime.mount(clientEntry)
    : await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, store, setMemberAccess, breadcrumbs, sidePeek, showPanel }
}

describe('home browser plugin', () => {
  it('mounts the Home and Inbox panels and cleans up on dispose', async () => {
    const { runtime, handle } = await setup(true)
    expect(runtime.slots.entries('main')).toHaveLength(2)
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
  })

  it('registers the Home and Inbox pages, sidebar entries, badge, and focus service', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual([
      'slots', 'locale', 'uiSpaceMemberAccess', 'workspaceStore', 'breadcrumbs', 'sidePeek',
    ])
    const main = runtime.slots.entries('main')
    expect(main).toHaveLength(2)
    expect(main).toContainEqual(expect.objectContaining({ locale: 'home', options: { key: PANEL_ID } }))
    expect(main).toContainEqual(expect.objectContaining({ locale: 'comms-inbox', options: { key: INBOX_PANEL } }))
    const sidebar = runtime.slots.entries('sidebar.panellist')
    const homeEntry = sidebar.find(entry => entry.component === HomeIcon)
    expect(homeEntry?.options).toMatchObject({ id: PANEL_ID, order: 5 })
    const inboxEntry = sidebar.find(entry => 'id' in entry.options && entry.options.id === INBOX_PANEL)
    expect(inboxEntry?.options).toMatchObject({ id: INBOX_PANEL, order: 10 })
    expect(sidebar).toHaveLength(2)
    const badge = runtime.slots.entries('sidebar.panel.badge')
    expect(badge).toContainEqual(expect.objectContaining({ locale: 'comms-inbox', options: { id: INBOX_PANEL } }))
    const labelOf = (entry: typeof homeEntry): string | undefined =>
      entry?.options !== undefined && 'label' in entry.options && typeof entry.options.label === 'function'
        ? (entry.options.label)()
        : undefined
    expect(labelOf(homeEntry)).toBe(en['panel'])
    expect(runtime.ctx.locale.bind('home')('panel')).toBe(en['panel'])
    expect(runtime.ctx.get('uiCommsOpenInboxItem')).toBeTypeOf('function')
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panel.badge')).toHaveLength(0)
  })

  it('registers each page path under its navigation group', async () => {
    const { breadcrumbs, showPanel, handle } = await setup()
    const labels = () => breadcrumbs.current.getSnapshot().map(crumb => crumb.label)
    showPanel(PANEL_ID)
    expect(labels()).toEqual([en['panel']])
    await handle.dispose()
    expect(labels()).toEqual([])
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<HomeIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})

describe('home shell commands', () => {
  function sessionList() {
    type Summary = { id: string; blank: boolean; retainedBy: { mainView?: number } }
    return createSnapshotStore<{ byId: Record<string, Summary | undefined> }>({ byId: {} })
  }

  function shellServices() {
    const panelInfo = createSnapshotStore<PanelInfo>({ activePanelId: null })
    const selectPanel = vi.fn<(id: string) => void>()
    const sessions = sessionList()
    const visits: { id: string; restore: () => void }[] = []
    return {
      panelInfo, selectPanel, sessions, visits,
      navigateSetup: vi.fn<(target: string) => void>(),
      openPalette: vi.fn<(options: { query: string }) => void>(),
      services(): Record<string, unknown> {
        return {
          layout: { selectPanel, panelInfo }, sessions: { list: sessions },
          uiSpaceNavigateSetup: this.navigateSetup, commandPalette: { open: this.openPalette },
          navigationTrail: { visit: (entry: { id: string; restore: () => void }) => { visits.push(entry) } },
        }
      },
    }
  }

  const readyHome = (patch: Partial<HomeFields> = {}) => ({
    status: 'ready', refreshing: false, byId: new Map(), items: [{ id: 'me', ...home(patch) }],
  })

  it('sends consecutive Home prompts to one visible work session within a member lease', async () => {
    const shell = shellServices()
    const openSession = vi.fn()
    const create = vi.fn(async () => 's1')
    const prompt = vi.fn(async () => ({ ok: true }))
    const { runtime, store } = await setup(false, { ...shell.services(), uiWorkspace: { openSession } })
    Object.defineProperties(runtime.sessions, {
      create: { value: create },
      selectSession: { value: vi.fn() },
      binding: { value: () => ({ session: { prompt } }) },
    })
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    act(() => { store.publish('home', readyHome()) })
    const input = await slot.view.findByLabelText<HTMLInputElement>(en['capture.label'])
    for (const text of ['Review the plan', 'Explain the first step']) {
      fireEvent.change(input, { target: { value: text } })
      await act(async () => { fireEvent.submit(input.closest('form')!) })
      expect(input.value).toBe('')
      expect(prompt).toHaveBeenLastCalledWith([{ type: 'text', text }], 'queue')
      expect(openSession).toHaveBeenLastCalledWith('s1')
      expect(shell.selectPanel).toHaveBeenLastCalledWith(null)
      act(() => { shell.sessions.set({ byId: { s1: { id: 's1', blank: false, retainedBy: {} } } }) })
    }
    expect(create).toHaveBeenCalledOnce()
    expect(prompt).toHaveBeenCalledTimes(2)
  })

  it('loads the home kind, renders it through the main slot, and reloads on the refresh interval and on inbox changes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const { runtime, store, handle } = await setup()
      expect(store.load).toHaveBeenCalledWith('home')
      const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
      act(() => { store.publish('home', readyHome()) })
      expect(await slot.view.findByText('Approve the purchase')).toBeTruthy()
      act(() => { vi.advanceTimersByTime(REFRESH_MS) })
      expect(store.refetch).toHaveBeenCalledWith('home')
      await handle.dispose()
      store.refetch.mockClear()
      act(() => { vi.advanceTimersByTime(REFRESH_MS) })
      expect(store.refetch).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refetches the home kind when a Session starts or ends, and not for each step of one', async () => {
    const { store, handle } = await setup()
    const frame = (...sessionIds: string[]) => ({
      revision: 1, activities: [],
      sessions: sessionIds.map(sessionId => ({ sessionId, agentId: 'scout', state: 'thinking' as const, since: 1 })),
    })
    store.refetch.mockClear()
    act(() => { kit.setLiveWork(frame('live-1')) })
    expect(store.refetch).toHaveBeenCalledTimes(1)
    act(() => { kit.setLiveWork(frame('live-1')) })
    expect(store.refetch).toHaveBeenCalledTimes(1)
    act(() => { kit.setLiveWork(frame()) })
    expect(store.refetch).toHaveBeenCalledTimes(2)
    await handle.dispose()
    kit.setLiveWork(undefined)
    expect(store.refetch).toHaveBeenCalledTimes(2)
  })

  it('refetches the home kind when the Inbox announces a change and when the page reloads after an error', async () => {
    const changes = new EventTarget()
    const { runtime, store, handle } = await setup()
    await handle.dispose()
    await runtime.mount({ inject: [...homeInject], apply: (ctx) => { registerHome(ctx, changes) } })
    changes.dispatchEvent(new Event('change'))
    expect(store.refetch).toHaveBeenCalledWith('home')
    store.refetch.mockClear()
    act(() => { store.publish('home', { status: 'error', refreshing: false, byId: new Map(), items: [] }) })
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await slot.view.findByRole('button', { name: en.retry }))
    expect(store.refetch).toHaveBeenCalledWith('home')
  })

  it('opens the Inbox and calendar pages through the shell', async () => {
    const shell = shellServices()
    const { runtime, store } = await setup(false, shell.services())
    await runtime.mount({ inject: ['slots'], apply: (ctx) => {
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'work-calendar' as MainPanelId }, () => null))
    } })
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    act(() => { store.publish('home', readyHome()) })
    fireEvent.click(await slot.view.findByText('Pick a headline'))
    expect(shell.selectPanel).toHaveBeenLastCalledWith(INBOX_PANEL)
    fireEvent.click(slot.view.getByRole('button', { name: new RegExp(en['needs.openInbox']) }))
    expect(shell.selectPanel).toHaveBeenLastCalledWith(INBOX_PANEL)
    fireEvent.click(slot.view.getByRole('button', { name: new RegExp(en['today.openCalendar']) }))
    expect(shell.selectPanel).toHaveBeenLastCalledWith('work-calendar')
    // Exercise injected `run` via snoozing a need
    fireEvent.click(slot.view.getByRole('button', { name: en['needs.later'] }))
    await vi.waitFor(() => { expect(store.act).toHaveBeenCalledWith('remindLater', { id: 'n2' }) })
    // Verify owned `uiCommsOpenInboxItem` buffers focus before Inbox attaches a listener
    const openInboxItem = runtime.ctx.get('uiCommsOpenInboxItem') as (id: string) => void
    openInboxItem('item-1')
    expect(shell.selectPanel).toHaveBeenLastCalledWith(INBOX_PANEL)
    const mainInbox = runtime.slots.entries('main').find(entry => 'key' in entry.options && entry.options.key === INBOX_PANEL)
    const inboxInjected = mainInbox!.inject!() as { onFocusItem: (listener: (id: string) => void) => () => void }
    const received: string[] = []
    const stopFocus = inboxInjected.onFocusItem((id) => { received.push(id) })
    expect(received).toEqual(['item-1'])
    openInboxItem('item-2')
    expect(received).toEqual(['item-1', 'item-2'])
    stopFocus()
  })

  it('says that no Space is open instead of loading the Inbox while the Host binds no member', async () => {
    const { runtime, setMemberAccess } = await setup()
    setMemberAccess(undefined, true)
    const slot = runtime.renderSlot('main', {}, { entryKey: INBOX_PANEL })
    expect(slot.view.getByRole('status').textContent).toBe(kit.en.memberPageTitle)
  })

  it('opens any item on the Inbox page through uiCommsOpenInboxItem, holding the focus until the page listens', async () => {
    const shell = shellServices()
    const openChannel = vi.fn()
    const { runtime } = await setup(false, { ...shell.services(), uiCommsOpenChannel: openChannel })
    const openInboxItem = runtime.ctx.get('uiCommsOpenInboxItem') as (id: string) => void
    openInboxItem('in-chan')
    expect(shell.selectPanel).toHaveBeenLastCalledWith(INBOX_PANEL)
    expect(openChannel).not.toHaveBeenCalled()
    const entry = runtime.slots.entries('main').find(candidate => 'key' in candidate.options && candidate.options.key === INBOX_PANEL)
    const inject = entry?.inject as () => {
      onFocusItem: (listener: (id: string) => void) => () => void
      onOpenSource: (item: InboxEntity) => void
      onOpenAgentSettings?: () => void
    }
    const focused: string[] = []
    const stop = inject().onFocusItem((id) => { focused.push(id) })
    openInboxItem('in-task')
    expect(focused).toEqual(['in-chan', 'in-task'])
    inject().onOpenSource({ id: 'in-chan', channelId: 'ch-swarm' } as InboxEntity)
    expect(openChannel).toHaveBeenCalledWith('ch-swarm')
    expect(inject().onOpenAgentSettings).toBeUndefined()
    stop()
  })

  it('hands the Inbox panel the Space member directory, empty without one', async () => {
    const members = [{ principalId: 'p-1', name: 'Ming', human: true }]
    const stop = vi.fn()
    const directory = { getSnapshot: () => ({ members }), subscribe: () => stop }
    const source = async (services: Record<string, unknown>) => {
      const { runtime } = await setup(false, services)
      const entry = runtime.slots.entries('main').find(candidate => 'key' in candidate.options && candidate.options.key === INBOX_PANEL)
      return (entry!.inject!() as {
        hooks: { members: { getSnapshot: () => unknown; subscribe: (listener: () => void) => () => void } }
      }).hooks.members
    }
    const held = await source({ uiSpaceMembers: directory })
    expect(held.getSnapshot()).toBe(members)
    expect(held.subscribe(() => undefined)).toBe(stop)
    const none = await source({})
    expect(none.getSnapshot()).toEqual([])
    expect(() => { none.subscribe(() => undefined)() }).not.toThrow()
  })

  it('hands the Home panel a retry that uses the members service', async () => {
    const retry = vi.fn()
    const { runtime } = await setup(false, { uiSpaceMembers: { retry } })
    const homeEntry = runtime.slots.entries('main').find(entry => 'key' in entry.options && entry.options.key === PANEL_ID)
    const props = homeEntry!.inject!() as { help: kit.MemberPageHelp }
    props.help.onRetry?.()
    expect(retry).toHaveBeenCalledOnce()
  })

  it('ignores openItem when neither uiCommsOpenInboxItem nor inbox panel is available, and handles onboarding with work-projects or without layout', async () => {
    const { runtime, store } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    act(() => { store.publish('home', readyHome()) })
    fireEvent.click(await slot.view.findByText('Pick a headline'))
    cleanup()
    // Onboarding with navigateSetup but no layout (shell === undefined)
    const navigateSetup = vi.fn()
    const noLayout = await setup(false, { uiSpaceNavigateSetup: navigateSetup })
    act(() => { noLayout.store.publish('home', readyHome({ onboarding: { dismissed: false, steps: [{ id: 'invite', done: false }] } })) })
    const pillNoLayout = noLayout.runtime.renderSlot('sidebar.onboarding', { wide: true, checklistHost: null })
    fireEvent.click(await pillNoLayout.view.findByRole('button', { name: en['onboarding.title'] }))
    fireEvent.click(pillNoLayout.view.getByRole('button', { name: en['step.invite'] }))
    expect(navigateSetup).toHaveBeenCalledWith('members-invite')
    cleanup()
    // Onboarding with work-projects panel and layout
    const shell = shellServices()
    const withProj = await setup(false, shell.services())
    await withProj.runtime.mount({ inject: ['slots'], apply: (ctx) => {
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'work-projects' as MainPanelId }, () => null))
    } })
    act(() => { withProj.store.publish('home', readyHome({ onboarding: { dismissed: false, steps: [{ id: 'project', done: false }] } })) })
    const pillProj = withProj.runtime.renderSlot('sidebar.onboarding', { wide: true, checklistHost: null })
    fireEvent.click(await pillProj.view.findByRole('button', { name: en['onboarding.title'] }))
    fireEvent.click(pillProj.view.getByRole('button', { name: en['step.project'] }))
    expect(shell.selectPanel).toHaveBeenCalledWith('work-projects')
  })

  it('clears the recently opened pages from the command palette and restores them on Undo', async () => {
    window.localStorage.setItem('orsus.home.recent-pages', JSON.stringify({ me: [{ to: '#/work-projects', label: 'Projects' }] }))
    const items: { id: string; onSelect: () => void }[] = []
    const { runtime, store } = await setup(false, {
      commandPalette: { registerItem: (item: { id: string; onSelect: () => void }) => { items.push(item); return () => {} } },
    })
    act(() => { store.publish('home', readyHome()) })
    await vi.waitFor(() => { expect(items.map(item => item.id)).toContain('home:clear-recent') })
    runtime.renderSlot('shell.overlay', {})
    act(() => { items.find(item => item.id === 'home:clear-recent')!.onSelect() })
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['recent.undo'] }))
    expect(window.localStorage.getItem('orsus.home.recent-pages')).toContain('#/work-projects')
    window.localStorage.clear()
  })

  it('records the pages a member opens, offers them on Home, and leaves the list alone when there is nothing to clear', async () => {
    window.localStorage.clear()
    const items: { id: string; onSelect: () => void }[] = []
    const openSection = vi.fn()
    const { runtime, store, showPanel } = await setup(false, {
      commandPalette: { registerItem: (item: { id: string; onSelect: () => void }) => { items.push(item); return () => {} } },
      settingsNavigation: { openSection },
    })
    await vi.waitFor(() => { expect(items.map(item => item.id)).toContain('home:clear-recent') })
    const clear = () => { act(() => { items.find(item => item.id === 'home:clear-recent')!.onSelect() }) }
    runtime.renderSlot('shell.overlay', {})
    // Before Home has loaded there is no member whose pages could be cleared or recorded.
    window.location.hash = '#/work-projects'
    await act(async () => { showPanel(PANEL_ID); await Promise.resolve() })
    clear()
    act(() => { store.publish('home', readyHome({ layout: { order: ['recent'], hidden: [] } })) })
    clear()
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { showPanel(INBOX_PANEL); await Promise.resolve() })
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    window.location.hash = '#/home'
    fireEvent.click(await slot.view.findByRole('button', { name: /Inbox/ }))
    expect(window.location.hash).toBe('#/work-projects')

    vi.useFakeTimers()
    try {
      clear()
      expect(screen.getByRole('alert').textContent).toContain(en['recent.cleared'])
      expect(slot.view.getByText(en['pickup.empty'])).toBeTruthy()
      act(() => { vi.advanceTimersByTime(4_000) })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
      window.localStorage.clear()
      window.location.hash = ''
    }

    const inbox = runtime.slots.entries('main').find(entry => 'key' in entry.options && entry.options.key === INBOX_PANEL)
    ;(inbox!.inject!() as { onOpenAgentSettings: () => void }).onOpenAgentSettings()
    expect(openSection).toHaveBeenCalledWith(expect.any(String))
  })

  it('titles notices and requests in the reader language on Home', async () => {
    const { runtime, store } = await setup()
    const from = { id: 'a1', name: 'Ada', kind: 'agent' as const }
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    act(() => { store.publish('home', readyHome({ needs: [
      { id: 'n1', title: 'stored', kind: 'decision', from, at: 1, snoozable: true, activity: { verb: 'taskCreated', actor: 'Ada', title: 'Ship' } },
      { id: 'n2', title: 'stored', kind: 'approval', from, at: 1, snoozable: false,
        request: { action: 'x', text: { key: 'people.plugin-enabled', params: { name: 'Mail', on: true } } } },
    ] })) })
    expect(await slot.view.findByText('Turn on the plugin "Mail"')).toBeTruthy()
    expect(slot.view.getAllByText(/Created task.*Ship/).length).toBeGreaterThan(0)
  })

  it('adds no button to the top right and focuses an Inbox item on request', async () => {
    const shell = shellServices()
    const { runtime } = await setup(false, { ...shell.services() })
    await vi.waitFor(() => { expect(runtime.ctx.get('uiCommsOpenInboxItem')).toBeTypeOf('function') })
    expect(runtime.slots.entries('sidebar.right.chrome.leading')).toHaveLength(0)
    runtime.ctx.get('uiCommsOpenInboxItem')!('item-9')
    expect(shell.selectPanel).toHaveBeenLastCalledWith(INBOX_PANEL)
    const inbox = runtime.slots.entries('main').find(candidate => 'key' in candidate.options && candidate.options.key === INBOX_PANEL)
    const focused: string[] = []
    ;(inbox!.inject!() as { onFocusItem: (listener: (id: string) => void) => () => void }).onFocusItem((id) => { focused.push(id) })()
    expect(focused).toEqual(['item-9'])
  })

  it('loads person records so stored portraits show before the Inbox opens', async () => {
    const { store } = await setup()
    await vi.waitFor(() => { expect(store.load).toHaveBeenCalledWith('person') })
  })

  it('lists the quick capture shortcut under its translated name', async () => {
    const registry = new ShortcutRegistry('web', 'macos')
    const panelInfo = createSnapshotStore<PanelInfo>({ activePanelId: null })
    await setup(false, {
      shortcuts: { register: registry.register.bind(registry), catalog: registry.catalog },
      layout: { panelInfo, selectPanel: () => {} },
    })
    await vi.waitFor(() => {
      expect(registry.catalog.getSnapshot().map(row => row.label)).toContain(en['capture.label'])
    })
  })

  it('files a captured task through the capture action, under a live member access only', async () => {
    const { runtime, store, setMemberAccess } = await setup()
    await vi.waitFor(() => { expect(runtime.ctx.get('uiHomeCaptureTask')).toBeDefined() })
    const run = runtime.ctx.get('uiHomeCaptureTask')!
    store.act.mockResolvedValue({ ok: true, value: { id: 't', projectId: 'p', spaceId: 's', revision: 'r1' }, id: 'a', patches: [] })
    const request = { title: 'Ship', assignee: { kind: 'agent' as const, id: 'a1' }, projectId: 'p', due: '2026-12-01T00:00:00.000Z' }
    await expect(run(request)).resolves.toEqual({ id: 't', projectId: 'p', spaceId: 's', revision: 'r1' })
    expect(store.act).toHaveBeenCalledWith('capture', request)
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 't', projectId: 'p' }, id: 'a', patches: [] })
    await expect(run({ title: 'Bare' })).resolves.toEqual({ id: 't', projectId: 'p' })
    store.act.mockResolvedValueOnce({ ok: true, value: 'odd', id: 'a', patches: [] })
    await expect(run({ title: 'Odd' })).resolves.toBeUndefined()
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 1 }, id: 'a', patches: [] })
    await expect(run({ title: 'Odd' })).resolves.toBeUndefined()
    store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'x' } } as never)
    await expect(run({ title: 'Refused' })).resolves.toBeUndefined()
    await expect(run({ title: 'Cancelled' }, AbortSignal.abort())).resolves.toBeUndefined()
    act(() => { setMemberAccess(undefined) })
    await expect(run({ title: 'Signed out' })).resolves.toBeUndefined()
  })

  it('registers the Getting started pill with destinations for the steps the shell can reach', async () => {
    const shell = shellServices()
    const { runtime, store } = await setup(false, shell.services())
    await runtime.mount({ inject: ['slots'], apply: (ctx) => {
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'teams' as MainPanelId }, () => null))
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'org-chart' as MainPanelId }, () => null))
    } })
    act(() => { store.publish('home', readyHome({ onboarding: { dismissed: false, steps: [
      { id: 'agent', done: false }, { id: 'task', done: false }, { id: 'invite', done: false }, { id: 'project', done: false }, { id: 'folder', done: false },
    ] } })) })
    const pill = runtime.renderSlot('sidebar.onboarding', { wide: true, checklistHost: null })
    fireEvent.click(await pill.view.findByRole('button', { name: en['onboarding.title'] }))
    for (const step of ['invite', 'folder', 'project', 'task', 'agent'] as const) fireEvent.click(pill.view.getByRole('button', { name: en[`step.${step}`] }))
    expect(shell.navigateSetup.mock.calls.map(call => call[0])).toEqual(['members-invite', 'settings', 'project'])
    expect(shell.selectPanel.mock.calls.map(call => call[0])).toEqual([PANEL_ID, 'org-chart'])
    expect(shell.visits).toHaveLength(5)
    shell.visits[0]!.restore()
    expect(shell.selectPanel).toHaveBeenLastCalledWith(PANEL_ID)
  })

  it('leaves out the step destinations the Host cannot reach, and sends the agent step to Home without an org chart', async () => {
    const { runtime, store } = await setup()
    act(() => { store.publish('home', readyHome()) })
    const pill = runtime.renderSlot('sidebar.onboarding', { wide: true, checklistHost: null })
    fireEvent.click(await pill.view.findByRole('button', { name: en['onboarding.title'] }))
    expect(pill.view.getByRole('button', { name: en['step.task'] }).hasAttribute('disabled')).toBe(true)
    expect(pill.view.getByRole('button', { name: en['step.invite'] }).hasAttribute('disabled')).toBe(true)
  })

  it('sends the agent step to Home when no organization chart is mounted', async () => {
    const shell = shellServices()
    const { runtime, store } = await setup(false, shell.services())
    act(() => { store.publish('home', readyHome({ onboarding: { dismissed: false, steps: [{ id: 'agent', done: false }] } })) })
    const pill = runtime.renderSlot('sidebar.onboarding', { wide: true, checklistHost: null })
    fireEvent.click(await pill.view.findByRole('button', { name: en['onboarding.title'] }))
    fireEvent.click(pill.view.getByRole('button', { name: en['step.agent'] }))
    expect(shell.selectPanel).toHaveBeenLastCalledWith(PANEL_ID)
  })

  describe('landing after Session restoration', () => {
    const blank = (mainView: number, isBlank = true) => ({ id: 's1', blank: isBlank, retainedBy: { mainView } })
    const landed = async (shell: ReturnType<typeof shellServices>) => {
      await act(async () => { await Promise.resolve() })
      return shell.selectPanel.mock.calls.filter(call => call[0] === PANEL_ID).length
    }

    it('shows Home once when the restored Session is blank', async () => {
      const shell = shellServices()
      await setup(false, shell.services())
      expect(await landed(shell)).toBe(0)
      act(() => { shell.sessions.set({ byId: { s0: undefined, s1: blank(0) } }) })
      act(() => { shell.sessions.set({ byId: { s1: blank(1) } }) })
      expect(await landed(shell)).toBe(1)
      act(() => { shell.sessions.set({ byId: { s1: blank(2) } }) })
      expect(await landed(shell)).toBe(1)
    })

    it('stays put when the URL explicitly targets #/session', async () => {
      const prevHash = window.location.hash
      window.history.replaceState(null, '', '#/session')
      try {
        const shell = shellServices()
        await setup(false, shell.services())
        act(() => { shell.sessions.set({ byId: { s1: blank(1) } }) })
        expect(await landed(shell)).toBe(0)
      } finally {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${prevHash}`)
      }
    })

    it.each([
      ['the Session has content', (shell: ReturnType<typeof shellServices>) => {
        shell.sessions.set({ byId: { s1: blank(1, false) } })
      }],
      ['a panel is already open', (shell: ReturnType<typeof shellServices>) => {
        shell.panelInfo.set({ activePanelId: 'inbox' as MainPanelId })
        shell.sessions.set({ byId: { s1: blank(1) } })
      }],
      ['a panel opens before the Workspace commits', (shell: ReturnType<typeof shellServices>) => {
        shell.sessions.set({ byId: { s1: blank(1) } })
        shell.panelInfo.set({ activePanelId: 'inbox' as MainPanelId })
      }],
      ['no view retains the Session', (shell: ReturnType<typeof shellServices>) => {
        shell.sessions.set({ byId: { s1: { id: 's1', blank: true, retainedBy: {} } } })
      }],
      ['the Session is released before the Workspace commits', (shell: ReturnType<typeof shellServices>) => {
        shell.sessions.set({ byId: { s1: blank(1) } })
        shell.sessions.set({ byId: { s1: { id: 's1', blank: true, retainedBy: {} } } })
      }],
      ['the Session leaves the main view first', (shell: ReturnType<typeof shellServices>) => {
        shell.sessions.set({ byId: { s1: blank(1) } })
        shell.sessions.set({ byId: { s1: blank(0) } })
      }],
      ['the Session disappears first', (shell: ReturnType<typeof shellServices>) => {
        shell.sessions.set({ byId: { s1: blank(1) } })
        shell.sessions.set({ byId: {} })
      }],
    ])('stays put when %s', async (_label, change) => {
      const shell = shellServices()
      await setup(false, shell.services())
      act(() => { change(shell) })
      expect(await landed(shell)).toBe(0)
    })
  })
})

describe('header paths', () => {
  it('keeps the newer detail when an earlier one is withdrawn, and follows the locale', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    locale.setLocale('en')
    const panels = createSnapshotStore<PanelInfo>({ activePanelId: 'inbox' as MainPanelId })
    const breadcrumbs = new BreadcrumbRegistry(panels)
    let revision = 0
    const listeners = new Set<() => void>()
    runtime.ctx.provide('breadcrumbs', breadcrumbs)
    runtime.ctx.provide('uiSpaceMemberAccess', {
      getSnapshot: () => ({ signal: undefined, revision }),
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    })
    let group: string | undefined = 'Group'
    let commands!: { show: ShowDetailCrumb; headings: PeekPaths }
    await runtime.mount({ inject: ['locale', 'breadcrumbs', 'uiSpaceMemberAccess'], apply: (ctx) => {
      const labels = () => ({ ...group === undefined ? {} : { group }, panel: 'Inbox' })
      commands = { show: registerPagePath(ctx, 'inbox' as MainPanelId, labels), headings: peekPaths(ctx, labels, () => 'Item') }
    } })
    const labels = () => breadcrumbs.current.getSnapshot().map(crumb => crumb.label)
    const first = commands.show({ id: 'a', label: 'First', close: () => {} })
    const second = commands.show({ id: 'b', label: 'Second', close: () => {} })
    first()
    expect(labels()).toEqual(['Inbox', 'Second'])
    second()
    expect(labels()).toEqual(['Inbox'])

    const heading = commands.headings.source(peekId('a'))
    const names = () => heading.getSnapshot().map(crumb => crumb.label)
    commands.headings.rename(peekId('a'), 'Named')
    const named = heading.getSnapshot()
    commands.headings.rename(peekId('a'), 'Named')
    for (const listener of listeners) listener()
    expect(heading.getSnapshot()).toBe(named)
    group = 'Renamed group'
    act(() => { locale.setLocale('zh') })
    expect(labels()[0]).toBe('Inbox')
    expect(names()).toEqual(['Renamed group', 'Inbox', 'Named'])
    revision += 1
    for (const listener of listeners) listener()
    expect(names().at(-1)).toBe('Item')
    // A page that belongs to no sidebar group has no group crumb.
    group = undefined
    act(() => { locale.setLocale('en') })
    expect(names()).toEqual(['Inbox', 'Item'])
  })

  it('opens every Home need on the Inbox page', async () => {
    const selectPanel = vi.fn()
    const openChannel = vi.fn()
    const openSession = vi.fn()
    const panelInfo = createSnapshotStore<PanelInfo>({ activePanelId: PANEL_ID })
    type RoutingSessionRow = {
      id: string
      blank: boolean
      origin?: string
      parentId?: string
      retainedBy: { mainView?: number }
    }
    const sessions = createSnapshotStore<{ byId: Record<string, RoutingSessionRow | undefined> }>({
      byId: {
        'ses-sub': { id: 'ses-sub', blank: false, origin: 'subagent', parentId: 'ses-parent', retainedBy: {} },
      },
    })
    const { runtime, store } = await setup(false, {
      layout: { selectPanel, panelInfo },
      sessions: { list: sessions },
      uiWorkspace: { openSession },
      uiCommsOpenChannel: openChannel,
    })
    store.publish('home', {
      status: 'ready',
      refreshing: false,
      byId: new Map(),
      items: [{
        id: 'me',
        ...home({
          needsCount: 4,
          needs: [
            {
              id: 'n-chan', title: 'Approve dispatch_swarm_wave', kind: 'approval',
              from: { id: 'scout', name: 'Scout', kind: 'agent' }, at: 1000, snoozable: false,
              channelId: 'ch-swarm', sessionId: 'ses-sub-ch', targetHref: 'orsus://group/ch-swarm#approval=n-chan',
            },
            {
              id: 'n-cold', title: 'Approve write_file', kind: 'approval',
              from: { id: 'scout', name: 'Scout', kind: 'agent' }, at: 1000, snoozable: false,
              sessionId: 'ses-cold', targetHref: 'orsus://session/ses-cold#approval=n-cold',
            },
            {
              id: 'n-sub', title: 'Approve subagent tool', kind: 'approval',
              from: { id: 'scout', name: 'Scout', kind: 'agent' }, at: 1000, snoozable: false,
              sessionId: 'ses-sub', targetHref: 'orsus://session/ses-sub#approval=n-sub',
            },
            {
              id: 'n-domain', title: 'Review task', kind: 'review',
              from: { id: 'scout', name: 'Scout', kind: 'agent' }, at: 1000, snoozable: true,
              targetHref: 'orsus://inbox/n-domain',
            },
          ],
        }),
      }],
    })
    const main = runtime.slots.entries('main').find(entry => entry.options.key === PANEL_ID)
    const injected = (main?.inject as (() => { openItem: (id: string) => void }) | undefined)?.()
    const mainInbox = runtime.slots.entries('main').find(entry => 'key' in entry.options && entry.options.key === INBOX_PANEL)
    const focused: string[] = []
    const stopFocus = (mainInbox?.inject as (() => { onFocusItem: (listener: (id: string) => void) => () => void }) | undefined)?.()
      .onFocusItem((id) => { focused.push(id) })
    expect(injected).toBeDefined()

    injected!.openItem('n-chan')
    injected!.openItem('n-domain')
    expect(selectPanel).toHaveBeenLastCalledWith(INBOX_PANEL)
    expect(focused).toEqual(['n-chan', 'n-domain'])
    expect(openChannel).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()
    stopFocus?.()
  })

  it('registers Customize Home in shell.topbar and opens the customize dialog on Home', async () => {
    const selectPanel = vi.fn()
    const panelInfo = createSnapshotStore<PanelInfo>({ activePanelId: PANEL_ID })
    const { runtime, store } = await setup(false, { layout: { selectPanel, panelInfo } })
    const hasHomeTopbar = runtime.slots.entries('shell.topbar').some(
      entry => entry.locale === 'home' && 'id' in entry.options && entry.options.id === 'home.actions',
    )
    expect(hasHomeTopbar).toBe(true)
    act(() => {
      store.publish('home', { status: 'ready', refreshing: false, byId: new Map(), items: [{ id: 'me', ...home() }] })
    })
    const topbar = runtime.renderSlot('shell.topbar', {})
    runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await topbar.view.findByRole('button', { name: en.customize }))
    expect(await screen.findByRole('dialog', { name: en.customize })).toBeTruthy()
  })
})
