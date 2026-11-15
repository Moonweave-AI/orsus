// @vitest-environment jsdom
/** Browser registration of the dashboard main panel and its sidebar entry. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { IconDataOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { registerPages as apply, pagesInject as inject } from '../src/client/pages.ts'
import { en } from '../src/dashboards/locales.ts'
import { PANEL_ID } from '../src/dashboards/mount.ts'
import { port } from './support.client.ts'
import { port as goalsPort } from './goals.support.client.ts'
import { port as signalsPort } from './signals.support.client.ts'
import { port as automationsPort } from './automations.support.client.ts'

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
    goalsPage: goalsPort(), dashboardPage: scripted, signalsPage: signalsPort(), automationsPage: automationsPort(),
    appCenterPage: { read: async () => ({ ok: true, value: {} }), replace: async () => ({ ok: true, value: {} }) },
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

describe('dashboard browser plugin', () => {
  it('waits for the mounted Remote namespace and registers the page and its sidebar entry', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual([
      'slots', 'locale', 'remote.goalsPage', 'uiSpaceMemberAccess', 'remote.dashboardPage', 'remote.signalsPage', 'remote.automationsPage', 'remote.appCenterPage',
    ])
    const main = runtime.slots.entries('main').filter(entry => entry.options !== undefined && 'key' in entry.options && entry.options.key === PANEL_ID)
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({ locale: 'dashboards', options: { key: PANEL_ID } })
    const sidebar = runtime.slots.entries('sidebar.panellist').filter(entry => entry.options !== undefined && 'id' in entry.options && entry.options.id === PANEL_ID)
    expect(sidebar).toHaveLength(1)
    expect(sidebar[0]).toMatchObject({ component: IconDataOutlineRegular })
    expect(sidebar[0]?.options).toMatchObject({ id: PANEL_ID, order: 14 })
    const entry = sidebar[0]
    const label = entry?.options !== undefined && 'label' in entry.options && typeof entry.options.label === 'function'
      ? (entry.options.label as () => string)()
      : undefined
    expect(label).toBe(en.panel)
    expect(runtime.ctx.locale.bind('dashboards')('panel')).toBe(en.panel)
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('renders the page through the main slot with the mounted port', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1 })
    expect(scripted.list).toHaveBeenCalledTimes(1)
  })

  it('keeps the panel closed until a Space member signs in', async () => {
    const { runtime } = await setup(false)
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByText(en['error.unauthenticated'])
    expect(slot.view.queryByRole('heading', { level: 1 })).toBeNull()
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<IconDataOutlineRegular size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
