// @vitest-environment jsdom
/** Browser registration of the organization-chart main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { pagesInject as inject, registerPages as apply } from '../src/client/pages.ts'
import { MemberChart } from '../src/chart/member-chart.ts'
import { OrgChartIcon } from '../src/chart/OrgChartIcon.tsx'
import { en } from '../src/chart/locales.ts'
import { PANEL_ID } from '../src/chart/mount.ts'
import { port } from './support.client.ts'
import { PANEL_ID as WORKFORCE_PANEL_ID, RESIDENTS_PANEL_ID } from '../src/workforce/mount.ts'
import { en as workforceCopy } from '../src/workforce/locales.ts'
import { ok, port as workforcePort } from './workforce.support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(strictRemote = false) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
  const workforce = workforcePort()
  const modelCatalog = vi.fn(async () => ok({ groups: [{ id: 'provider', name: 'Provider', models: [{ id: 'model', name: 'Model A' }] }] }))
  const pluginInventory = vi.fn(async () => ok({ agentPresets: [{ id: 'reviewer', rows: [{ enabled: true, moduleName: 'review-tool' }] }] }))
  const capabilityInventory = vi.fn(async () => ok({
    skills: [{ id: 'review', label: 'Review skill' }], mcpServers: [{ id: 'docs', label: 'Docs server' }],
  }))
  const listRolePresets = vi.fn(async () => ok([{ role: 'Data analyst', presetId: 'reviewer' }]))
  runtime.remote.provideNamespaces({
    orgChart: scripted, workforcePage: { ...workforce, listRolePresets },
    session: { modelCatalog }, pluginInventory: { list: pluginInventory }, residentProfile: { capabilityInventory },
  })
  const selectPanel = vi.fn((id: string) => {
    if (!runtime.slots.entries('main').some(entry => 'key' in entry.options && entry.options.key === id)) {
      throw new Error(`main panel ${id} is not registered`)
    }
  })
  if (strictRemote) {
    runtime.ctx.provide('layout', { selectPanel } as never)
    const namespaces = new Set(['orgChart', 'workforcePage', 'session', 'pluginInventory', 'residentProfile'])
    runtime.ctx.set('remote', new Proxy(runtime.remote, {
      get(target, property, receiver) {
        if (typeof property === 'string' && namespaces.has(property)) throw new Error(`Read remote.${property} as a mounted service`)
        return Reflect.get(target, property, receiver)
      },
    }) as never)
  }
  const locale = new LocaleRuntime(runtime.ctx)
  const controller = new AbortController()
  const listeners = new Set<() => void>()
  let access: { readonly signal: AbortSignal | undefined; readonly revision: number } = { signal: controller.signal, revision: 0 }
  const withdraw = (): void => {
    controller.abort()
    access = { signal: undefined, revision: 1 }
    for (const listener of listeners) listener()
  }
  runtime.ctx.provide('uiSpaceMemberAccess', {
    getSnapshot: () => access,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  })
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'sidebar.panel.badge': { kind: 'list', scope: 'root' },
    'space.sidebar.children': { kind: 'list', scope: 'root' },
  })
  const handle = await runtime.mount({ inject: [...inject], apply })
  return {
    runtime, handle, scripted, withdraw, selectPanel, workforce, modelCatalog, pluginInventory, capabilityInventory, listRolePresets,
  }
}

describe('organization chart browser plugin', () => {
  it('waits for the mounted Remote namespace and registers the page and its sidebar entry', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'uiSpaceMemberAccess', 'remote.orgChart', 'remote.workforcePage'])
    const main = runtime.slots.entries('main').filter(entry => entry.options !== undefined && 'key' in entry.options && entry.options.key === PANEL_ID)
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({
      component: MemberChart,
      locale: 'org-chart',
      options: { key: PANEL_ID },
    })
    const sidebar = runtime.slots.entries('sidebar.panellist').filter(entry => entry.options !== undefined && 'id' in entry.options && entry.options.id === PANEL_ID)
    expect(sidebar).toHaveLength(1)
    expect(sidebar[0]).toMatchObject({ component: OrgChartIcon })
    expect(sidebar[0]?.options).toMatchObject({ id: PANEL_ID, order: 8 })
    const entry = sidebar[0]
    const label = entry?.options !== undefined && 'label' in entry.options && typeof entry.options.label === 'function'
      ? (entry.options.label as () => string)()
      : undefined
    expect(label).toBe(en['nav'])
    expect(runtime.ctx.locale.bind('org-chart')('nav')).toBe(en['nav'])
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('renders the page through the main slot with the mounted port', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1 })
    expect(scripted.getChart).toHaveBeenCalledTimes(1)
  })

  it('withdraws already loaded chart details when the browser loses its member lease', async () => {
    const { runtime, withdraw } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1 })
    act(withdraw)
    expect(slot.view.queryByRole('heading', { level: 1 })).toBeNull()
    await slot.view.findByText(en['error.unauthenticated'])
  })

  it('opens the registered Members & Agents panel from the Space tree under a strict Remote façade', async () => {
    const { runtime, selectPanel, workforce } = await setup(true)
    const sidebar = runtime.renderSlot('space.sidebar.children', { spaceId: 'space-1' })
    fireEvent.click(await sidebar.view.findByRole('button', { name: en['sidebar.agents'] }))
    expect(selectPanel).toHaveBeenCalledExactlyOnceWith(RESIDENTS_PANEL_ID)
    const page = runtime.renderSlot('main', {}, { entryKey: RESIDENTS_PANEL_ID })
    await page.view.findByRole('heading', { name: workforceCopy['nav.residents'] })
    expect(workforce.listMembers).toHaveBeenCalledOnce()
  })

  it('loads hiring catalogs from mounted namespaces under the strict Remote façade', async () => {
    const { runtime, modelCatalog, pluginInventory, capabilityInventory, listRolePresets } = await setup(true)
    const page = runtime.renderSlot('main', {}, { entryKey: WORKFORCE_PANEL_ID })
    fireEvent.click(await page.view.findByRole('button', { name: workforceCopy['requisition.new'] }))
    fireEvent.change(screen.getByLabelText(workforceCopy['field.role']), { target: { value: 'Data analyst' } })
    expect(await screen.findByRole('option', { name: 'Provider · Model A' })).toHaveProperty('value', 'provider/model')
    for (const option of ['Review skill', 'Docs server', 'review-tool']) {
      expect(screen.getByRole('checkbox', { name: option })).toBeTruthy()
    }
    expect(modelCatalog).toHaveBeenCalledOnce()
    expect(pluginInventory).toHaveBeenCalledOnce()
    expect(capabilityInventory).toHaveBeenCalledOnce()
    expect(listRolePresets).toHaveBeenCalledOnce()
    expect(screen.queryByText(workforceCopy['capabilities.unavailable'])).toBeNull()
    fireEvent.change(screen.getByLabelText(workforceCopy['field.role']), { target: { value: 'Missing template' } })
    expect(screen.getByText(workforceCopy['field.roleNeedsTemplate'])).toBeTruthy()
    expect(screen.getByRole('button', { name: workforceCopy['form.submit'] })).toHaveProperty('disabled', true)
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<OrgChartIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
