// @vitest-environment jsdom
/** Browser registration of the Home main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { apply as mountClient, inject as clientInject } from '../src/client/index.ts'
import { pagesInject as inject, registerPages as apply } from '../src/client/pages.ts'
import { HomeIcon } from '../src/home/HomeIcon.tsx'
import { en } from '../src/home/locales.ts'
import { PANEL_ID } from '../src/home/mount.ts'
import { InboxIcon } from '../src/inbox/InboxIcon.tsx'
import { en as inboxEn } from '../src/inbox/locales.ts'
import { PANEL_ID as INBOX_PANEL } from '../src/inbox/mount.ts'
import { PlannerIcon } from '../src/planner/PlannerIcon.tsx'
import { en as plannerEn } from '../src/planner/locales.ts'
import { PANEL_ID as PLANNER_PANEL } from '../src/planner/mount.ts'
import { port } from './support.client.ts'
import generated from './remote-contribution.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(withEntrypoint = false) {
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
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  })
  runtime.remote.provideNamespaces({
    home: scripted,
    inbox: {
      list: () => Promise.resolve({ ok: true as const, value: { generatedAt: 0, items: [], truncated: false } }),
      decide: () => Promise.resolve({ ok: true as const, value: { settled: [], failed: [] } }),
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

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<HomeIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
