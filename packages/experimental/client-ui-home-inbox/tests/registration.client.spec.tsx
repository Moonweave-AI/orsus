// @vitest-environment jsdom
/** Browser registration of the Home main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import * as clientEntry from '../src/client/index.ts'
import { registerInboxNotifications } from '../src/client/inbox-notifications.tsx'
import { pagesInject as inject, registerPages as apply } from '../src/client/pages.ts'
import { HomeIcon } from '../src/home/HomeIcon.tsx'
import { en } from '../src/home/locales.ts'
import { inject as homeInject, PANEL_ID, registerHome } from '../src/home/mount.ts'
import { InboxIcon } from '../src/inbox/InboxIcon.tsx'
import { en as inboxEn } from '../src/inbox/locales.ts'
import { inject as inboxInject, PANEL_ID as INBOX_PANEL, registerInbox } from '../src/inbox/mount.ts'
import type { HomePort } from '../src/home/port.ts'
import type { InboxRow } from '../src/inbox/types.ts'
import { CalendarIcon } from '../src/planner/CalendarIcon.tsx'
import { en as plannerEn } from '../src/planner/locales.ts'
import { CALENDAR_PANEL } from '../src/planner/mount.ts'
import { BreadcrumbRegistry } from '@moonweaveai/dsh-client-ui-layout/src/client/breadcrumbs.ts'
import { SidePeekController } from '@moonweaveai/dsh-client-ui-layout/src/client/side-peek.ts'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { MainPanelId, PanelInfo } from '@moonweaveai/dsh-client-ui-layout/client'
import {
  INBOX_ITEM_PEEK, PLANNER_MILESTONE_PEEK, PLANNER_TASK_PEEK, peekId, peekPaths, registerPagePath,
  type PeekPaths, type ShowDetailCrumb,
} from '../src/client/paths.ts'
import { ok, port, view } from './support.client.ts'
import generated from './remote-contribution.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(
  withEntrypoint = false,
  inboxItems: readonly InboxRow[] = [],
  shell: Readonly<Record<string, unknown>> = {},
  plannerRemote: Readonly<Record<string, unknown>> = {},
  homePatch: Partial<HomePort> = {},
) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
  let revision = 0
  let snapshot = { signal: new AbortController().signal as AbortSignal | undefined, revision }
  const listeners = new Set<() => void>()
  const setMemberAccess = (signal: AbortSignal | undefined): void => {
    snapshot = { signal, revision: ++revision }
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
  runtime.ctx.provide('breadcrumbs', breadcrumbs)
  runtime.ctx.provide('sidePeek', sidePeek)
  const showPanel = (id: string | null): void => { panels.set({ activePanelId: id as MainPanelId | null }) }
  runtime.remote.provideNamespaces({
    home: { ...scripted, ...homePatch },
    inbox: {
      list: () => Promise.resolve(ok({ generatedAt: 0, viewer: { spaceId: 'space-1', principalId: 'member-me' }, items: inboxItems, truncated: false })),
      decide: ({ ids }: { ids: readonly string[] }) => {
        const settled = inboxItems.filter(item => ids.includes(item.id)).map(item => item.id)
        inboxItems = inboxItems.filter(item => !settled.includes(item.id))
        return Promise.resolve(ok({ settled, failed: [] }))
      },
    },
    planner: {
      getView: () => Promise.resolve({ ok: true as const, value: {
        generatedAt: 0, tasks: [], dueTasks: [], milestones: [], lanes: [], propertiesConfigured: true,
      } }),
      getTask: (id: string) => Promise.resolve(ok({ id, spaceId: 'space-1', title: 'Previewed task', status: 'queued' })),
      place: () => Promise.resolve({ ok: true as const, value: { pageId: '', start: '', end: '' } }),
      ...plannerRemote,
    },
  })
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
    'shell.overlay': { kind: 'list', scope: 'root' },
    'shell.peek': { kind: 'keyed', scope: 'root' },
  })
  const remoteMount = vi.spyOn(runtime.remote, '$mount')
  if (withEntrypoint) {
    remoteMount.mockImplementation(async () => {
      expect(runtime.slots.entries('main')).toHaveLength(0)
      return async () => {}
    })
  }
  const handle = withEntrypoint
    ? await runtime.mount(clientEntry)
    : await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, remoteMount, scripted, setMemberAccess, breadcrumbs, sidePeek, showPanel }
}

describe('home browser plugin', () => {
  it('mounts the generated contribution before registering the two Web panels', async () => {
    const { runtime, handle, remoteMount } = await setup(true)
    expect(remoteMount).toHaveBeenCalledExactlyOnceWith(generated)
    expect(runtime.slots.entries('main')).toHaveLength(3)
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
  })

  it('waits for the mounted Remote namespace and registers the Home, Inbox and Calendar pages', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual([
      'slots', 'locale', 'uiSpaceMemberAccess', 'remote.home', 'breadcrumbs', 'sidePeek', 'remote.inbox', 'remote.planner',
    ])
    const main = runtime.slots.entries('main')
    expect(main).toHaveLength(3)
    expect(main).toContainEqual(expect.objectContaining({ locale: 'planner', options: { key: CALENDAR_PANEL } }))
    const calendarEntry = main.find(entry => entry.locale === 'planner')
    expect(calendarEntry?.inject?.()).toHaveProperty('signInMessage', plannerEn['error.unauthenticated'])
    expect(main).toContainEqual(expect.objectContaining({ locale: 'home', options: { key: PANEL_ID } }))
    expect(main).toContainEqual(expect.objectContaining({ locale: 'inbox', options: { key: INBOX_PANEL } }))
    const sidebar = runtime.slots.entries('sidebar.panellist')
    const homeEntry = sidebar.find(entry => entry.component === HomeIcon)
    const inboxEntry = sidebar.find(entry => entry.component === InboxIcon)
    expect(homeEntry?.options).toMatchObject({ id: PANEL_ID, order: 5 })
    expect(inboxEntry?.options).toMatchObject({ id: INBOX_PANEL, order: 6 })
    const calendarRow = sidebar.find(entry => entry.component === CalendarIcon)
    expect(calendarRow?.options).toMatchObject({ id: CALENDAR_PANEL, order: 25 })
    expect(render(<CalendarIcon size={16} />).container.querySelector('svg')?.getAttribute('width')).toBe('16')
    expect(sidebar).toHaveLength(3)
    const labelOf = (entry: typeof homeEntry): string | undefined =>
      entry?.options !== undefined && 'label' in entry.options && typeof entry.options.label === 'function'
        ? (entry.options.label)()
        : undefined
    expect(labelOf(homeEntry)).toBe(en['panel'])
    expect(labelOf(inboxEntry)).toBe(inboxEn['panel'])
    expect(labelOf(calendarRow)).toBe(plannerEn['panel'])
    expect(runtime.ctx.locale.bind('home')('panel')).toBe(en['panel'])
    expect(runtime.ctx.locale.bind('inbox')('panel')).toBe(inboxEn['panel'])
    expect(runtime.ctx.locale.bind('planner')('panel')).toBe(plannerEn['panel'])
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('draws the Inbox glyph at the size the sidebar asks for', () => {
    const { container } = render(<InboxIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })

  it('renders the Inbox page through the main slot with the mounted port', async () => {
    const { runtime } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: INBOX_PANEL })
    expect(await slot.view.findByText(inboxEn['section.empty'])).toBeTruthy()
  })

  it('updates the sidebar count after an Inbox decision and withdraws it with member access', async () => {
    const first: InboxRow = {
      id: 'first', kind: 'approval', title: 'Approve the first item', body: '', section: 'important', storedSection: 'approval', read: false,
      state: 'open', from: 'Analyst', fromAgent: true, createdAt: 0, basis: {},
    }
    const { runtime, setMemberAccess } = await setup(false, [first, { ...first, id: 'second', title: 'Approve the second item' }])
    const badge = runtime.renderSlot('sidebar.panel.badge', { wide: true })
    expect(await badge.view.findByTitle(inboxEn['page.waiting'].replace('{count}', '2'))).toBeTruthy()
    const inbox = runtime.renderSlot('main', {}, { entryKey: INBOX_PANEL })
    fireEvent.click(await inbox.view.findByRole('button', { name: /Approve the first item/ }))
    const approve = await inbox.view.findByRole('button', { name: inboxEn['action.approve'] })
    // The Inbox holds an approval for its undo window before it writes.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      fireEvent.click(approve)
      await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() => { expect(badge.view.getByTitle(inboxEn['page.waiting'].replace('{count}', '1'))).toBeTruthy() })
    act(() => { setMemberAccess(undefined) })
    expect(badge.view.queryByTitle(inboxEn['page.waiting'].replace('{count}', '1'))).toBeNull()
  })

  it('keeps an approval from a closed side peek in the shell overlay until it is sent', async () => {
    const waiting: InboxRow = {
      id: 'i1', kind: 'approval', title: 'Approve the purchase', body: '', section: 'important', storedSection: 'approval', read: false,
      state: 'open', from: 'Analyst', fromAgent: true, createdAt: 0, basis: {},
    }
    const { runtime, sidePeek, handle } = await setup(false, [waiting])
    expect(runtime.slots.entries('shell.overlay').map(entry => 'id' in entry.options ? entry.options.id : undefined))
      .toContain('inbox-decisions')
    runtime.renderSlot('shell.overlay', {})
    const peek = runtime.renderSlot('shell.peek', { id: peekId('i1') }, { entryKey: INBOX_ITEM_PEEK })
    const approve = await peek.view.findByRole('button', { name: new RegExp(`^${inboxEn['action.approve']}`) })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      fireEvent.click(approve)
      act(() => { sidePeek.close() })
      await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() => { expect(document.body.textContent).toContain(inboxEn['decision.approved']) })
    await act(async () => { await handle.dispose() })
    expect(runtime.slots.entries('shell.overlay')).toHaveLength(0)
  })

  it('observes the class-backed General settings form while the Inbox overlay is mounted', async () => {
    class GeneralSettings {
      private readonly snapshot = { value: { inboxNotificationsEnabled: false } }
      readonly listeners = new Set<() => void>()
      getSnapshot() { return this.snapshot }
      subscribe(listener: () => void): () => void {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
      }
    }
    const form = new GeneralSettings()
    const { runtime } = await setup()
    runtime.ctx.provide('configForms', { get: () => form } as never)
    const handle = await runtime.mount({
      inject: ['slots', 'uiSpaceMemberAccess'],
      apply: (ctx) => {
        const decisions = { getSnapshot: () => ({ pending: [], notices: [] }), subscribe: () => () => {} }
        registerInboxNotifications(ctx, decisions as never, () => {})
      },
    })
    runtime.renderSlot('shell.overlay', {})
    expect(form.listeners.size).toBe(1)
    await act(async () => { await handle.dispose() })
    expect(form.listeners.size).toBe(0)
  })

  it('renders the Home page through the main slot with the mounted port', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1 })
    expect(scripted.getToday).toHaveBeenCalledTimes(1)
  })

  it('provides the embeddable calendar and renders it with the mounted port in the requested mode', async () => {
    const { runtime } = await setup()
    await vi.waitFor(() => { expect(runtime.ctx.get('uiPlannerCalendar')).toBeDefined() })
    const Calendar = runtime.ctx.get('uiPlannerCalendar')!
    const view = render(<Calendar initialMode="day" />)
    expect(await view.findByText(plannerEn['unscheduled.empty'])).toBeTruthy()
    expect(view.getByRole('button', { name: plannerEn['mode.day'] }).getAttribute('aria-pressed')).toBe('true')
    expect(view.queryByRole('heading', { level: 1 })).toBeNull()
    act(() => { runtime.ctx.locale.setLocale('zh') })
    expect(await view.findByRole('button', { name: '日' })).toBeTruthy()
  })

  it('withdraws a loaded panel and ignores a pending read from a superseded member revision', async () => {
    const { runtime, scripted, setMemberAccess } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByText('Send the report')

    let finish!: (value: Awaited<ReturnType<typeof scripted.getToday>>) => void
    const pending = new Promise<Awaited<ReturnType<typeof scripted.getToday>>>((resolve) => { finish = resolve })
    vi.mocked(scripted.getToday).mockReturnValueOnce(pending)
    act(() => { setMemberAccess(new AbortController().signal) })
    const lastRead = scripted.getToday.mock.lastCall
    expect(lastRead?.[0]?.aborted).toBe(false)
    act(() => { setMemberAccess(undefined) })
    expect(lastRead?.[0]?.aborted).toBe(true)
    await slot.view.findByText(en['error.unauthenticated'])
    await act(async () => { finish(await port().getToday()) })
    expect(slot.view.queryByText('Send the report')).toBeNull()
  })

  it('registers each page path under its navigation group', async () => {
    const { breadcrumbs, showPanel, handle } = await setup()
    const labels = () => breadcrumbs.current.getSnapshot().map(crumb => crumb.label)
    showPanel(PANEL_ID)
    expect(labels()).toEqual([en['panel']])
    showPanel(INBOX_PANEL)
    expect(labels()).toEqual([inboxEn['panel']])
    await handle.dispose()
    expect(labels()).toEqual([])
  })

  it('previews a task in the side peek, names it, and forgets the name when access changes', async () => {
    const { runtime, sidePeek, setMemberAccess } = await setup()
    expect(sidePeek.open({ kind: PLANNER_TASK_PEEK, id: peekId('page-a') })).toBe(true)
    const labels = () => sidePeek.view.getSnapshot().crumbs.map(crumb => crumb.label)
    expect(labels()).toEqual([plannerEn['crumb.group'], plannerEn['panel'], plannerEn['peek.task']])
    const slot = runtime.renderSlot('shell.peek', { id: peekId('page-a') }, { entryKey: PLANNER_TASK_PEEK })
    expect(await slot.view.findByRole('heading', { name: 'Previewed task' })).toBeTruthy()
    expect(labels().at(-1)).toBe('Previewed task')
    act(() => { setMemberAccess(undefined) })
    expect(labels().at(-1)).toBe(plannerEn['peek.task'])
    expect(slot.view.queryByRole('heading', { name: 'Previewed task' })).toBeNull()
  })

  it('opens an Inbox item from Home in the side peek', async () => {
    const item: InboxRow = {
      id: 'i1', kind: 'approval', title: 'Approve the purchase', body: 'Body', section: 'important', storedSection: 'approval', read: false,
      state: 'open', from: 'Analyst', fromAgent: true, createdAt: 0, basis: {},
    }
    const { runtime, sidePeek } = await setup(false, [item])
    const home = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await home.view.findByRole('button', { name: 'Approve the purchase' }))
    expect(sidePeek.view.getSnapshot().target).toEqual({ kind: INBOX_ITEM_PEEK, id: 'i1' })
    const peek = runtime.renderSlot('shell.peek', { id: peekId('i1') }, { entryKey: INBOX_ITEM_PEEK })
    expect(await peek.view.findByRole('heading', { level: 2, name: 'Approve the purchase' })).toBeTruthy()
    expect(sidePeek.view.getSnapshot().crumbs.at(-1)?.label).toBe('Approve the purchase')
    await expect(sidePeek.expand()).resolves.toBeUndefined()
    expect(sidePeek.view.getSnapshot().target).toBeUndefined()
  })

  it('expands a milestone and a task without a layout or page opener by closing the peek', async () => {
    const { sidePeek } = await setup()
    for (const kind of [PLANNER_MILESTONE_PEEK, PLANNER_TASK_PEEK]) {
      sidePeek.open({ kind, id: peekId('x') })
      await sidePeek.expand()
      expect(sidePeek.view.getSnapshot().target).toBeUndefined()
    }
  })

  describe('with the shell layout and a page opener', () => {
    const shell = () => {
      const selectPanel = vi.fn<(id: string) => void>()
      const openPage = vi.fn(() => Promise.resolve())
      const layout = { selectPanel, panelInfo: createSnapshotStore({ activePanelId: null }) }
      return { selectPanel, openPage, services: { layout, uiSpaceOpenPage: openPage } }
    }

    it('expands a task to its page, closes a milestone preview, and reports a failed task read', async () => {
      const { selectPanel, openPage, services } = shell()
      const getTask = vi.fn((id: string) => Promise.resolve(id === 'broken'
        ? { ok: false as const, error: new RemoteError('gateway/internal', 'boom', {}) }
        : ok({ id, spaceId: 'space-1', title: 'Previewed task', status: 'queued' })))
      const { sidePeek } = await setup(false, [], services, { getTask })
      sidePeek.open({ kind: PLANNER_TASK_PEEK, id: peekId('page-a') })
      await sidePeek.expand()
      expect(openPage).toHaveBeenCalledWith('space-1', 'page-a')
      sidePeek.open({ kind: PLANNER_MILESTONE_PEEK, id: peekId('m') })
      await sidePeek.expand()
      expect(selectPanel).not.toHaveBeenCalled()
      sidePeek.open({ kind: PLANNER_TASK_PEEK, id: peekId('broken') })
      await expect(sidePeek.expand()).rejects.toThrow('boom')
    })

    it('expands an Inbox item onto the Inbox page and forgets it when the page cannot be shown', async () => {
      const { selectPanel, services } = shell()
      const { sidePeek } = await setup(false, [], services)
      sidePeek.open({ kind: INBOX_ITEM_PEEK, id: peekId('i1') })
      await sidePeek.expand()
      expect(selectPanel).toHaveBeenCalledWith(INBOX_PANEL)
      selectPanel.mockImplementationOnce(() => { throw new Error('no panel') })
      sidePeek.open({ kind: INBOX_ITEM_PEEK, id: peekId('i1') })
      await expect(sidePeek.expand()).rejects.toThrow('no panel')
    })

    it('opens task previews from the calendar and Home, and counts a Home decision', async () => {
      const { services } = shell()
      const waiting: InboxRow = {
        id: 'i1', kind: 'approval', title: 'Approve the purchase', body: '', section: 'important', storedSection: 'approval', read: false,
        state: 'open', from: 'Analyst', fromAgent: true, createdAt: 0, basis: {},
      }
      const { runtime, sidePeek, scripted } = await setup(false, [waiting], services, {
        getView: () => Promise.resolve(ok({
          generatedAt: Date.now(), lanes: [], propertiesConfigured: true, dueTasks: [], milestones: [],
          tasks: [{ id: 'loose', title: 'Loose end', startText: null, endText: null }],
        })),
      })
      const home = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
      fireEvent.click(await home.view.findByRole('button', { name: en['today.approve'] }))
      await waitFor(() => { expect(scripted.getToday.mock.calls.length).toBeGreaterThan(1) })
      fireEvent.click(await home.view.findByRole('button', { name: 'Send the report' }))
      expect(sidePeek.view.getSnapshot().target).toEqual({ kind: PLANNER_TASK_PEEK, id: 't1' })
      await vi.waitFor(() => { expect(runtime.ctx.get('uiPlannerCalendar')).toBeDefined() })
      const Calendar = runtime.ctx.get('uiPlannerCalendar')!
      const calendar = render(<Calendar />)
      fireEvent.click(await calendar.findByRole('button', { name: plannerEn['task.openNamed'].replace('{title}', 'Loose end') }))
      expect(sidePeek.view.getSnapshot().target).toEqual({ kind: PLANNER_TASK_PEEK, id: 'loose' })
    })

    it('opens a milestone preview from the calendar', async () => {
      const today = new Date().toISOString()
      const { runtime, sidePeek } = await setup(false, [], {}, {
        getView: () => Promise.resolve(ok({
          generatedAt: Date.now(), tasks: [], lanes: [], propertiesConfigured: true, dueTasks: [],
          milestones: [{ id: 'beta', projectId: 'launch', projectTitle: 'Launch', title: 'Beta', date: today,
            basis: 'due', total: 1, completed: 0, tasks: [] }],
        })),
      })
      await vi.waitFor(() => { expect(runtime.ctx.get('uiPlannerCalendar')).toBeDefined() })
      const Calendar = runtime.ctx.get('uiPlannerCalendar')!
      const calendar = render(<Calendar initialMode="month" />)
      fireEvent.click(await calendar.findByRole('button', { name: /^Milestone: Beta/ }))
      expect(sidePeek.view.getSnapshot().target?.kind).toBe(PLANNER_MILESTONE_PEEK)
    })

    it('offers the sign-in prompt of an alert once the Customize page is mounted', async () => {
      const alert: InboxRow = {
        id: 'alert-1', kind: 'alert', title: 'GitHub expired', body: '', section: 'other', storedSection: 'alert',
        read: false, state: 'open', from: '', fromAgent: false, createdAt: 0, basis: {},
        actions: [{ index: 0, kind: 'reauth', provider: 'github' }],
      }
      const { selectPanel, services } = shell()
      const { runtime } = await setup(false, [alert], services)
      await runtime.mount({ inject: ['slots'], apply: (ctx) => {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'customize' as MainPanelId }, () => null))
      } })
      const inbox = runtime.renderSlot('main', {}, { entryKey: INBOX_PANEL })
      fireEvent.click(await inbox.view.findByRole('tab', { name: new RegExp(inboxEn['section.otherTab']) }))
      fireEvent.click(await inbox.view.findByRole('button', { name: /GitHub expired/ }))
      fireEvent.click(await inbox.view.findByRole('button', { name: 'Sign in to github again' }))
      await waitFor(() => { expect(selectPanel).toHaveBeenCalledWith('customize') })
    })

    it('links Inbox notices to a task preview and failed runs to Automations', async () => {
      const base: InboxRow = {
        id: 'space-notice:a', kind: 'assignment', title: 'Prepare the brief', body: '', section: 'important',
        storedSection: 'assignment', read: false, state: 'open', from: '', fromAgent: false, createdAt: 0, basis: {},
        notice: { spaceId: 'space-1', pageId: 'page-a', task: true },
      }
      const { notice: _notice, ...stored } = base
      const failed: InboxRow = {
        ...stored, id: 'system-alert:automations:run-1', kind: 'alert', alertSource: 'automations',
        title: 'Digest failed', storedSection: 'alert', read: false,
      }
      const { selectPanel, services } = shell()
      const { runtime, sidePeek } = await setup(false, [base, failed], services)
      await runtime.mount({ inject: ['slots'], apply: (ctx) => {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'schedules' as MainPanelId }, () => null))
      } })
      const inbox = runtime.renderSlot('main', {}, { entryKey: INBOX_PANEL })
      fireEvent.click(await inbox.view.findByRole('button', { name: /Digest/ }))
      fireEvent.click(await inbox.view.findByRole('button', { name: inboxEn['link.automations'] }))
      await waitFor(() => { expect(selectPanel).toHaveBeenCalledWith('schedules') })
      fireEvent.click(await inbox.view.findByRole('button', { name: /Prepare the brief/ }))
      fireEvent.click(await inbox.view.findByRole('button', { name: inboxEn['link.task'] }))
      await waitFor(() => { expect(sidePeek.view.getSnapshot().target).toEqual({ kind: PLANNER_TASK_PEEK, id: 'page-a' }) })
    })
  })

  it('registers Home without an Inbox change channel', async () => {
    const { runtime, handle, scripted } = await setup()
    await handle.dispose()
    await runtime.mount({ inject: [...homeInject], apply: (ctx) => { registerHome(ctx) } })
    const home = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await home.view.findByRole('heading', { level: 1 })
    expect(scripted.getToday).toHaveBeenCalled()
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<HomeIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})

describe('home shell commands', () => {
  const setupProgressView = () => view({ setup: { invite: false, folder: false, project: false, agent: false, task: false } })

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

  it('offers the question mode, setup destinations, and a way back to Home', async () => {
    const shell = shellServices()
    const { runtime } = await setup(false, [], shell.services(), {}, {
      getToday: () => Promise.resolve(ok(setupProgressView())),
      capture: () => Promise.resolve(ok({ id: 't', projectId: 'p' })),
    })
    runtime.remote.provideNamespaces({ knowledgePage: {} })
    await runtime.mount({ inject: ['slots'], apply: (ctx) => {
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'teams' as MainPanelId }, () => null))
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'org-chart' as MainPanelId }, () => null))
    } })
    const home = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await home.view.findByRole('button', { name: en['capture.askLabel'] }))
    expect(shell.openPalette).toHaveBeenCalledExactlyOnceWith({ query: '@' })
    const step = (name: keyof typeof en) => {
      fireEvent.click(home.view.getByRole('button', { name: en['firstRun.startStep'].replace('{step}', en[name]) }))
    }
    step('firstRun.step.invite')
    step('firstRun.step.folder')
    step('firstRun.step.project')
    step('firstRun.step.agent')
    expect(shell.navigateSetup.mock.calls.map(call => call[0])).toEqual(['members', 'settings', 'project'])
    expect(shell.selectPanel).toHaveBeenLastCalledWith('org-chart')
    expect(shell.visits).toHaveLength(4)
    shell.visits[0]!.restore()
    expect(shell.selectPanel).toHaveBeenLastCalledWith(PANEL_ID)
    fireEvent.click(home.view.getByRole('button', { name: new RegExp(en['today.openCalendar']) }))
    expect(shell.selectPanel).toHaveBeenLastCalledWith(CALENDAR_PANEL)
  })

  it('sends the agent step to members when no organization chart is mounted', async () => {
    const shell = shellServices()
    const { runtime } = await setup(false, [], shell.services(), {}, {
      getToday: () => Promise.resolve(ok(setupProgressView())),
      capture: () => Promise.resolve(ok({ id: 't', projectId: 'p' })),
    })
    const home = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    const agentStep = en['firstRun.startStep'].replace('{step}', en['firstRun.step.agent'])
    fireEvent.click(await home.view.findByRole('button', { name: agentStep }))
    expect(shell.navigateSetup).toHaveBeenCalledExactlyOnceWith('members')
  })

  it('captures only under a live member access, and drops an answer the member lost access to', async () => {
    let finish: ((value: Awaited<ReturnType<NonNullable<HomePort['capture']>>>) => void) | undefined
    const capture = vi.fn<NonNullable<HomePort['capture']>>(() => Promise.resolve(ok({ id: 't', projectId: 'p' })))
    const { runtime, setMemberAccess } = await setup(false, [], {}, {}, { capture })
    await vi.waitFor(() => { expect(runtime.ctx.get('uiHomeCaptureTask')).toBeDefined() })
    const run = runtime.ctx.get('uiHomeCaptureTask')!
    const request = { title: 'Ship', requestId: 'r' }
    await expect(run(request)).resolves.toEqual({ id: 't', projectId: 'p' })
    await expect(run(request, new AbortController().signal)).resolves.toEqual({ id: 't', projectId: 'p' })
    expect(capture.mock.calls[0]?.[0]).toMatchObject({ ...request, inboxProjectTitle: en['capture.project'] })
    await expect(run(request, AbortSignal.abort())).resolves.toBeUndefined()
    capture.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const pending = run(request)
    act(() => { setMemberAccess(AbortSignal.abort()) })
    finish!(ok({ id: 't', projectId: 'p' }))
    await expect(pending).resolves.toEqual({ id: 't', projectId: 'p' })
    await expect(run(request)).resolves.toBeUndefined()
    act(() => { setMemberAccess(undefined) })
    await expect(run(request)).resolves.toBeUndefined()
    expect(capture).toHaveBeenCalledTimes(3)
  })

  it('discards a captured task whose access ended before the Host answered', async () => {
    const lease = new AbortController()
    const capture = vi.fn<NonNullable<HomePort['capture']>>(() => {
      lease.abort()
      return Promise.resolve(ok({ id: 't', projectId: 'p' }))
    })
    const { runtime, setMemberAccess } = await setup(false, [], {}, {}, { capture })
    await vi.waitFor(() => { expect(runtime.ctx.get('uiHomeCaptureTask')).toBeDefined() })
    act(() => { setMemberAccess(lease.signal) })
    await expect(runtime.ctx.get('uiHomeCaptureTask')!({ title: 'Ship', requestId: 'r' })).resolves.toBeUndefined()
    expect(capture).toHaveBeenCalledOnce()
  })

  describe('landing after Session restoration', () => {
    const blank = (mainView: number, isBlank = true) => ({ id: 's1', blank: isBlank, retainedBy: { mainView } })
    const landed = async (shell: ReturnType<typeof shellServices>) => {
      await act(async () => { await Promise.resolve() })
      return shell.selectPanel.mock.calls.filter(call => call[0] === PANEL_ID).length
    }

    it('shows Home once when the restored Session is blank', async () => {
      const shell = shellServices()
      await setup(false, [], shell.services())
      expect(await landed(shell)).toBe(0)
      act(() => { shell.sessions.set({ byId: { s0: undefined, s1: blank(0) } }) })
      act(() => { shell.sessions.set({ byId: { s1: blank(1) } }) })
      expect(await landed(shell)).toBe(1)
      act(() => { shell.sessions.set({ byId: { s1: blank(2) } }) })
      expect(await landed(shell)).toBe(1)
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
      await setup(false, [], shell.services())
      act(() => { change(shell) })
      expect(await landed(shell)).toBe(0)
    })
  })
})

describe('Inbox without an invalidation channel', () => {
  it('sends a missing Space to Space setup and registers no sidebar count', async () => {
    const navigateSetup = vi.fn()
    const directory = { spaceId: null, status: 'ready' }
    const spaces = { getSnapshot: () => directory, subscribe: () => () => {}, refresh: vi.fn(async () => {}) }
    const { runtime, handle, setMemberAccess } = await setup()
    await handle.dispose()
    runtime.ctx.provide('uiSpaceMembers', spaces as never)
    runtime.ctx.provide('uiSpaceNavigateSetup', navigateSetup as never)
    await runtime.mount({ inject: [...inboxInject], apply: (ctx) => { registerInbox(ctx) } })
    expect(runtime.slots.entries('sidebar.panel.badge')).toHaveLength(0)
    act(() => { setMemberAccess(undefined) })
    const inbox = runtime.renderSlot('main', {}, { entryKey: INBOX_PANEL })
    fireEvent.click(await inbox.view.findByRole('button', { name: inboxEn['space.setup'] }))
    expect(navigateSetup).toHaveBeenCalledExactlyOnceWith('home')
    expect(spaces.refresh).toHaveBeenCalled()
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
    let group = 'Group'
    let commands!: { show: ShowDetailCrumb; headings: PeekPaths }
    await runtime.mount({ inject: ['locale', 'breadcrumbs', 'uiSpaceMemberAccess'], apply: (ctx) => {
      const labels = () => ({ group, panel: 'Inbox' })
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
  })
})
