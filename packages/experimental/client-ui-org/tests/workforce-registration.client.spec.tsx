// @vitest-environment jsdom
/** Browser registration of the Workforce main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { inject, registerWorkforce as apply } from '../src/workforce/mount.ts'
import { Members } from '../src/workforce/Members.tsx'
import { Workforce } from '../src/workforce/Workforce.tsx'
import { WorkforceIcon } from '../src/workforce/WorkforceIcon.tsx'
import { en } from '../src/workforce/locales.ts'
import { PANEL_ID, RESIDENTS_PANEL_ID } from '../src/workforce/mount.ts'
import { ResidentsIcon } from '../src/workforce/ResidentsIcon.tsx'
import { PANEL_ID as CHART_PANEL_ID } from '../src/chart/mount.ts'
import { port } from './support.client.ts'
import { port as workforcePort } from './workforce.support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = workforcePort({
    listMembers: vi.fn(async () => ({ ok: true, value: [{
      kind: 'human', id: 'owner', name: 'Space owner', role: 'owner', state: 'active', circles: [],
    }] } as const)),
  })
  const access = { signal: new AbortController().signal, revision: 0 }
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => undefined })
  runtime.remote.provideNamespaces({ orgChart: port(), workforcePage: scripted })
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

describe('workforce browser plugin', () => {
  it('waits for both mounted Remote namespaces and registers the page and its sidebar entry', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'uiSpaceMemberAccess', 'remote.workforcePage'])
    const main = runtime.slots.entries('main').filter(entry => entry.options !== undefined && 'key' in entry.options && entry.options.key === PANEL_ID)
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({ component: Workforce, locale: 'workforce' })
    expect(PANEL_ID).not.toBe(CHART_PANEL_ID)
    const sidebar = runtime.slots.entries('sidebar.panellist').filter(entry => entry.options !== undefined && 'id' in entry.options && entry.options.id === PANEL_ID)
    expect(sidebar).toHaveLength(1)
    expect(sidebar[0]).toMatchObject({ component: WorkforceIcon })
    expect(sidebar[0]?.options).toMatchObject({ order: 9 })
    const options = sidebar[0]?.options
    const text = options !== undefined && 'label' in options && typeof options.label === 'function' ? (options.label as () => string)() : undefined
    expect(text).toBe(en['panel'])
    expect(runtime.ctx.locale.bind('workforce')('panel')).toBe(en['panel'])
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('renders the page through the main slot with the mounted port', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1 })
    expect(scripted.listRequisitions).toHaveBeenCalledTimes(1)
  })

  it('registers Members & Agents as a directory with a member detail sheet', async () => {
    const { runtime, handle, scripted } = await setup()
    const main = runtime.slots.entries('main').filter(entry => entry.options !== undefined && 'key' in entry.options && entry.options.key === RESIDENTS_PANEL_ID)
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({ component: Members, locale: 'workforce' })
    expect(RESIDENTS_PANEL_ID).not.toBe(PANEL_ID)
    const sidebar = runtime.slots.entries('sidebar.panellist').filter(entry => entry.options !== undefined && 'id' in entry.options && entry.options.id === RESIDENTS_PANEL_ID)
    expect(sidebar).toHaveLength(1)
    expect(sidebar[0]).toMatchObject({ component: ResidentsIcon })
    const options = sidebar[0]?.options
    const text = options !== undefined && 'label' in options && typeof options.label === 'function' ? options.label() : undefined
    expect(text).toBe(en['nav.residents'])
    const slot = runtime.renderSlot('main', {}, { entryKey: RESIDENTS_PANEL_ID })
    const title = await slot.view.findByRole('heading', { level: 1 })
    expect(title.textContent).toBe(en['nav.residents'])
    const owner = await slot.view.findByRole('button', { name: /Space owner/ })
    fireEvent.click(owner)
    expect(await screen.findByRole('dialog', { name: 'Space owner' })).toBeTruthy()
    expect(scripted.listMembers).toHaveBeenCalledTimes(1)
    await handle.dispose()
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<WorkforceIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
    cleanup()
    expect(render(<ResidentsIcon size={18} />).container.querySelector('svg')?.getAttribute('width')).toBe('18')
  })
})
