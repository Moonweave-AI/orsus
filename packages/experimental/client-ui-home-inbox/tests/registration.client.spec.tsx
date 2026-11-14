// @vitest-environment jsdom
/** Browser registration of the Home main panel and its sidebar entry. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { pagesInject as inject, registerPages as apply } from '../src/client/pages.ts'
import { Home } from '../src/home/Home.tsx'
import { HomeIcon } from '../src/home/HomeIcon.tsx'
import { en } from '../src/home/locales.ts'
import { PANEL_ID } from '../src/home/mount.ts'
import { Inbox } from '../src/inbox/Inbox.tsx'
import { InboxIcon } from '../src/inbox/InboxIcon.tsx'
import { en as inboxEn } from '../src/inbox/locales.ts'
import { PANEL_ID as INBOX_PANEL } from '../src/inbox/mount.ts'
import { Planner } from '../src/planner/Planner.tsx'
import { PlannerIcon } from '../src/planner/PlannerIcon.tsx'
import { en as plannerEn } from '../src/planner/locales.ts'
import { PANEL_ID as PLANNER_PANEL } from '../src/planner/mount.ts'
import { port } from './support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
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
  const handle = await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, scripted }
}

describe('home browser plugin', () => {
  it('waits for the mounted Remote namespace and registers the page and its sidebar entry', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'remote.home', 'remote.inbox', 'remote.planner'])
    const main = runtime.slots.entries('main')
    expect(main).toHaveLength(3)
    expect(main.find(entry => entry.component === Home)).toMatchObject({ locale: 'home', options: { key: PANEL_ID } })
    expect(main.find(entry => entry.component === Inbox)).toMatchObject({ locale: 'inbox', options: { key: INBOX_PANEL } })
    expect(main.find(entry => entry.component === Planner)).toMatchObject({ locale: 'planner', options: { key: PLANNER_PANEL } })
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

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<HomeIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
