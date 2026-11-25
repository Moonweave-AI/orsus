// @vitest-environment jsdom
/** Browser registration of the Home main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { apply as mountClient, inject as clientInject } from '../src/client/index.ts'
import { registerInboxNotifications } from '../src/client/inbox-notifications.tsx'
import { pagesInject as inject, registerPages as apply } from '../src/client/pages.ts'
import { HomeIcon } from '../src/home/HomeIcon.tsx'
import { en } from '../src/home/locales.ts'
import { PANEL_ID } from '../src/home/mount.ts'
import type { HomeGoalsPort } from '../src/home/supplements.ts'
import { InboxIcon } from '../src/inbox/InboxIcon.tsx'
import { en as inboxEn } from '../src/inbox/locales.ts'
import { PANEL_ID as INBOX_PANEL } from '../src/inbox/mount.ts'
import type { InboxRow } from '../src/inbox/types.ts'
import { PlannerIcon } from '../src/planner/PlannerIcon.tsx'
import { en as plannerEn } from '../src/planner/locales.ts'
import { PANEL_ID as PLANNER_PANEL } from '../src/planner/mount.ts'
import { ok, port, view } from './support.client.ts'
import generated from './remote-contribution.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(withEntrypoint = false, goalsPage?: HomeGoalsPort, inboxItems: readonly InboxRow[] = []) {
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
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  })
  runtime.remote.provideNamespaces({
    home: scripted,
    ...(goalsPage === undefined ? {} : { goalsPage }),
    inbox: {
      list: () => Promise.resolve(ok({ generatedAt: 0, items: inboxItems, truncated: false })),
      decide: ({ ids }: { ids: readonly string[] }) => {
        const settled = inboxItems.filter(item => ids.includes(item.id)).map(item => item.id)
        inboxItems = inboxItems.filter(item => !settled.includes(item.id))
        return Promise.resolve(ok({ settled, failed: [] }))
      },
    },
    planner: {
      getView: () => Promise.resolve({ ok: true as const, value: { generatedAt: 0, tasks: [], lanes: [], propertiesConfigured: true } }),
      place: () => Promise.resolve({ ok: true as const, value: { pageId: '', start: '', end: '' } }),
    },
  })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'sidebar.panel.badge': { kind: 'list', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
  })
  if (withEntrypoint) {
    vi.spyOn(runtime.remote, '$mount').mockImplementation(async () => {
      expect(runtime.slots.entries('main')).toHaveLength(0)
      return async () => {}
    })
  }
  const handle = withEntrypoint
    ? await runtime.mount({ inject: clientInject, apply: mountClient })
    : await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, scripted, setMemberAccess }
}

describe('home browser plugin', () => {
  it('mounts the generated contribution before registering the three Web panels', async () => {
    const { runtime, handle } = await setup(true)
    expect(runtime.remote.$mount).toHaveBeenCalledExactlyOnceWith(generated)
    expect(runtime.slots.entries('main')).toHaveLength(3)
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
  })

  it('waits for the mounted Remote namespace and registers the page and its sidebar entry', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'uiSpaceMemberAccess', 'remote.home', 'remote.inbox', 'remote.planner'])
    const main = runtime.slots.entries('main')
    expect(main).toHaveLength(3)
    expect(main).toContainEqual(expect.objectContaining({ locale: 'home', options: { key: PANEL_ID } }))
    expect(main).toContainEqual(expect.objectContaining({ locale: 'inbox', options: { key: INBOX_PANEL } }))
    expect(main).toContainEqual(expect.objectContaining({ locale: 'planner', options: { key: PLANNER_PANEL } }))
    const sidebar = runtime.slots.entries('sidebar.panellist')
    const homeEntry = sidebar.find(entry => entry.component === HomeIcon)
    const inboxEntry = sidebar.find(entry => entry.component === InboxIcon)
    const plannerEntry = sidebar.find(entry => entry.component === PlannerIcon)
    expect(homeEntry?.options).toMatchObject({ id: PANEL_ID, order: 5 })
    expect(inboxEntry?.options).toMatchObject({ id: INBOX_PANEL, order: 6 })
    expect(plannerEntry?.options).toMatchObject({ id: PLANNER_PANEL, order: 7 })
    const labelOf = (entry: typeof homeEntry): string | undefined =>
      entry?.options !== undefined && 'label' in entry.options && typeof entry.options.label === 'function'
        ? (entry.options.label as () => string)()
        : undefined
    expect(labelOf(homeEntry)).toBe(en['panel'])
    expect(labelOf(inboxEntry)).toBe(inboxEn['panel'])
    expect(labelOf(plannerEntry)).toBe(plannerEn['panel'])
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
      id: 'first', kind: 'approval', title: 'Approve the first item', body: '', section: 'important', storedSection: 'approval',
      state: 'open', from: 'Analyst', fromAgent: true, createdAt: 0, basis: {},
    }
    const { runtime, setMemberAccess } = await setup(false, undefined, [first, { ...first, id: 'second', title: 'Approve the second item' }])
    const badge = runtime.renderSlot('sidebar.panel.badge', { wide: true })
    expect(await badge.view.findByTitle(inboxEn['page.waiting'].replace('{count}', '2'))).toBeTruthy()
    const inbox = runtime.renderSlot('main', {}, { entryKey: INBOX_PANEL })
    fireEvent.click(await inbox.view.findByRole('button', { name: /Approve the first item/ }))
    fireEvent.click(await inbox.view.findByRole('button', { name: inboxEn['action.approve'] }))
    await waitFor(() => expect(badge.view.getByTitle(inboxEn['page.waiting'].replace('{count}', '1'))).toBeTruthy())
    act(() => { setMemberAccess(undefined) })
    expect(badge.view.queryByTitle(inboxEn['page.waiting'].replace('{count}', '1'))).toBeNull()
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
      apply: (ctx) => { registerInboxNotifications(ctx, () => {}) },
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

  it('renders the Planner page through the main slot with the mounted port', async () => {
    const { runtime } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PLANNER_PANEL })
    expect(await slot.view.findByText(plannerEn['unscheduled.empty'])).toBeTruthy()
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

  it('withdraws the former Space goals and discards their late response after signing into another Space', async () => {
    let finish!: (value: Awaited<ReturnType<HomeGoalsPort['getTree']>>) => void
    const pending = new Promise<Awaited<ReturnType<HomeGoalsPort['getTree']>>>((resolve) => { finish = resolve })
    const getTree = vi.fn<HomeGoalsPort['getTree']>()
      .mockResolvedValueOnce(ok({ roots: [{ id: 'previous', title: 'Former Space objective', progress: 25 }] }))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(ok({ roots: [{ id: 'next', title: 'Selected Space objective', progress: 50 }] }))
    const { runtime, scripted, setMemberAccess } = await setup(false, { getTree })
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    expect(await slot.view.findByText('Former Space objective')).toBeTruthy()

    act(() => { setMemberAccess(new AbortController().signal) })
    const oldRequest = getTree.mock.lastCall?.[0]
    expect(oldRequest?.aborted).toBe(false)
    act(() => { setMemberAccess(undefined) })
    expect(oldRequest?.aborted).toBe(true)
    expect(slot.view.getByText(en['error.unauthenticated'])).toBeTruthy()
    expect(slot.view.queryByText('Former Space objective')).toBeNull()

    scripted.getToday.mockResolvedValueOnce(ok(view({ spaceName: 'Selected Space' })))
    act(() => { setMemberAccess(new AbortController().signal) })
    expect(await slot.view.findByText('Selected Space objective')).toBeTruthy()
    await act(async () => { finish(ok({ roots: [{ id: 'late', title: 'Late former Space objective', progress: 75 }] })) })
    expect(slot.view.queryByText('Late former Space objective')).toBeNull()
    expect(slot.view.getByText('Selected Space objective')).toBeTruthy()
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<HomeIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
