// @vitest-environment jsdom
/** Browser registration of the signal radar main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { registerPages as apply, pagesInject as inject } from '../src/client/pages.ts'
import { SignalsIcon } from '../src/signals/SignalsIcon.tsx'
import { en } from '../src/signals/locales.ts'
import { PANEL_ID } from '../src/signals/mount.ts'
import { ok, port, radar, story } from './signals.support.client.ts'
import { port as goalsPort } from './goals.support.client.ts'
import { port as automationsPort } from './automations.support.client.ts'
import { port as dashboardsPort } from './support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(authenticated = true) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
  const access = { signal: authenticated ? new AbortController().signal : undefined, revision: 0 }
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => {} })
  runtime.remote.provideNamespaces({
    signalsPage: scripted, dashboardPage: dashboardsPort(), goalsPage: goalsPort(), automationsPage: automationsPort(),
    appCenterPage: {
      read: async () => ({ ok: true, value: {} }),
      replace: async () => ({ ok: true, value: {} }),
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

describe('signal radar browser plugin', () => {
  it('waits for the mounted Remote namespace and registers the page and its sidebar entry', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual([
      'slots', 'locale', 'remote.goalsPage', 'uiSpaceMemberAccess', 'remote.dashboardPage', 'remote.signalsPage', 'remote.appCenterPage',
    ])
    const main = runtime.slots.entries('main').filter(entry => entry.options !== undefined && 'key' in entry.options && entry.options.key === PANEL_ID)
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({ locale: 'signals' })
    const sidebar = runtime.slots.entries('sidebar.panellist').filter(entry => entry.options !== undefined && 'id' in entry.options && entry.options.id === PANEL_ID)
    expect(sidebar).toHaveLength(1)
    expect(sidebar[0]).toMatchObject({ component: SignalsIcon })
    const options = sidebar[0]?.options
    const text = options !== undefined && 'label' in options && typeof options.label === 'function' ? (options.label as () => string)() : undefined
    expect(text).toBe(en['panel'])
    expect(runtime.ctx.locale.bind('signals')('panel')).toBe(en['panel'])
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('renders the page through the main slot with the mounted port', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1 })
    expect(scripted.listStories).toHaveBeenCalledTimes(1)
  })

  it('delegates a linked task to authorized Space navigation without a palette entry', async () => {
    const { runtime, scripted } = await setup()
    const task = { spaceId: 'linked-space', pageId: 'linked-page' }
    const linked = story({ task })
    scripted.listStories.mockResolvedValueOnce(ok(radar({ stories: [linked] })))
    const openPage = vi.fn(async () => {})
    runtime.ctx.provide('uiSpaceOpenPage', openPage)
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    const table = await slot.view.findByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: linked.title }))
    const sheet = screen.getByRole('dialog', { name: linked.title })
    fireEvent.click(within(sheet).getByRole('button', { name: en['task.open'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: linked.title })).toBeNull() })
    expect(openPage).toHaveBeenCalledWith(task.spaceId, task.pageId, expect.any(AbortSignal))
  })

  it('keeps the panel closed until a Space member signs in', async () => {
    const { runtime } = await setup(false)
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByText(en['error.unauthenticated'])
    expect(slot.view.queryByRole('heading', { level: 1 })).toBeNull()
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<SignalsIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
