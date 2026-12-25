// @vitest-environment jsdom
/** Browser registration of the Customize and Settings panels, their sidebar entries, and the member gate. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import * as hostEntry from '../src/index.ts'
import * as clientEntry from '../src/client/index.ts'
import { AutomationsIcon, CustomizeIcon } from '../src/client/CustomizeIcon.tsx'
import { en } from '../src/client/locales.ts'
import { MCP_CONNECTOR_TEMPLATES, templateToPluginEntity } from '../src/client/mcp-templates.ts'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'

// The generated Remote contribution exists only after a build; these specs never mount it on a Host.
vi.mock('@moonweaveai/orsus-experimental-integrations/remote', () => ({ default: { namespace: 'integrations' } }))

const runtimes: SlotTestRuntime[] = []
afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

const view = (items: readonly unknown[] = []) => ({ status: 'ready', refreshing: false, items, byId: new Map() })
const stableView = view()
const store = { view: () => stableView, getSnapshot: () => ({ link: 'live' }), subscribe: () => () => undefined, load: vi.fn(async () => undefined), refetch: vi.fn(async () => undefined), act: vi.fn() }

async function setup(verified = true, provide?: (ctx: SlotTestRuntime['ctx']) => void) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const access = verified ? { signal: new AbortController().signal, revision: 0 } : { revision: 0 }
  const registered: string[] = []
  const selectPanel = vi.fn()
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => undefined })
  runtime.ctx.provide('breadcrumbs', { register: (id: string) => { registered.push(id); return () => undefined } } as never)
  runtime.ctx.provide('layout', { selectPanel } as never)
  runtime.ctx.provide('workspaceStore', store as never)
  provide?.(runtime.ctx)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'settings.section': { kind: 'list', scope: 'root' },
    'settings.models.footer': { kind: 'list', scope: 'root' },
  })
  const handle = await runtime.mount(clientEntry)
  return { runtime, handle, registered, locale, selectPanel }
}

describe('Customize browser plugin', () => {
  it('registers Customize and Automations panels, sidebar entries, config slots, settings sections, loads kinds, and removes them on dispose', async () => {
    const { runtime, handle, registered, locale } = await setup()
    expect(clientEntry.inject).toContain('workspaceStore')
    expect(runtime.slots.entries('main').map(entry => entry.options['key'])).toEqual([clientEntry.PANEL_ID, clientEntry.AUTOMATIONS_PANEL_ID])
    const items = runtime.slots.entries('sidebar.panellist')
    expect(items.map(entry => entry.component)).toEqual([AutomationsIcon, CustomizeIcon])
    expect(registered).toEqual([clientEntry.PANEL_ID, clientEntry.AUTOMATIONS_PANEL_ID])
    const sections = runtime.slots.entries('settings.section').map((entry) => { const options = entry.options; return [options['id'], 'label' in options && typeof options.label === 'function' ? options.label() : undefined] })
    expect(sections).toEqual([['workspace', en.spaceAndMembers], ['agents', en.agents], ['apps', en['settings.apps']]])
    expect(runtime.slots.entries('settings.models.footer').map(entry => entry.options['id'])).toEqual(['credentials'])
    expect(store.load).toHaveBeenCalledWith('plugin')
    expect(store.load).toHaveBeenCalledWith('credential')
    const labels = items.map((entry) => { const options = entry.options; return 'label' in options && typeof options.label === 'function' ? options.label() : undefined })
    expect(labels).toEqual([en.automations, en.customize])
    const page = runtime.renderSlot('main', {}, { entryKey: clientEntry.PANEL_ID })
    await page.view.findByRole('region', { name: en.customize })
    const autoPage = runtime.renderSlot('main', {}, { entryKey: clientEntry.AUTOMATIONS_PANEL_ID })
    await autoPage.view.findByRole('region', { name: en.automations })
    const agentsSection = runtime.renderSlot('settings.section', { close: () => undefined }, { entryKey: 'agents' })
    await agentsSection.view.findByText(en.perAgent)
    const credsFooter = runtime.renderSlot('settings.models.footer', {}, { entryKey: 'credentials' })
    await credsFooter.view.findByText(en.noCredentialsYetTheyAre)
    locale.setLocale('zh')
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
  })

  it('renders the sidebar glyphs', () => {
    render(<><CustomizeIcon size={16} /><AutomationsIcon size={16} /></>)
    expect(document.querySelectorAll('svg')).toHaveLength(2)
  })

  it('routes pluginNavigation to Customize and Automations panels and gates unauthenticated views', async () => {
    expect(() => { hostEntry.apply() }).not.toThrow()
    const { runtime, selectPanel } = await setup(false)
    const nav = runtime.ctx.get('pluginNavigation') as { openBundle: (pkg: string) => void; openTab: (tab: string) => void }
    nav.openBundle('@moonweaveai/orsus-web')
    nav.openTab('skills')
    nav.openTab('automations')
    expect(selectPanel).toHaveBeenCalledTimes(3)
    expect(selectPanel).toHaveBeenNthCalledWith(1, clientEntry.PANEL_ID)
    expect(selectPanel).toHaveBeenNthCalledWith(2, clientEntry.PANEL_ID)
    expect(selectPanel).toHaveBeenNthCalledWith(3, clientEntry.AUTOMATIONS_PANEL_ID)
    const main = runtime.renderSlot('main', {}, { entryKey: clientEntry.PANEL_ID })
    expect(await main.view.findByRole('status')).toHaveProperty('textContent', en['error.unauthenticated'])
    const section = runtime.renderSlot('settings.section', { close: () => undefined })
    const statuses = await section.view.findAllByRole('status')
    expect(statuses.map(node => node.textContent)).toEqual([en['error.unauthenticated'], en['error.unauthenticated'], en['error.unauthenticated']])
    for (const [slot, key] of [['main', clientEntry.AUTOMATIONS_PANEL_ID], ['settings.models.footer', 'credentials']] as const) {
      const gated = runtime.renderSlot(slot, {}, { entryKey: key })
      expect((await gated.view.findAllByRole('status')).at(-1)?.textContent).toBe(en['error.unauthenticated'])
    }
  })
})

describe('Customize optional remote services', () => {
  const entry = {
    name: '@moonweaveai/demo',
    title: { en: 'Demo' },
    description: 'A demo',
    defaultVersion: '1.0.0',
    kind: 'mcp',
    metadata: { category: 'development', keywords: ['mcp', 'git'] },
    installation: { status: 'installed' },
    versions: [{ version: '1.0.0', install: { spec: 'demo@1.0.0' }, trust: 'verified' }],
  }

  it('searches every healthy plugin index and merges entries by name while preserving kind, category, and keywords', async () => {
    const search = vi.fn(async (url: string) => url === 'bad'
      ? { ok: false }
      : {
        ok: true,
        value: {
          title: { en: 'Index' },
          entries: [
            entry,
            entry,
            { name: 'plain-skill', title: 'Plain Skill', metadata: { category: 'docs', keywords: ['skill', 'notes'] } },
          ],
        },
      })
    const listIndexes = vi.fn(async () => ({ ok: true, value: [{ url: 'idx' }, { url: 'broken', error: 'down' }, { url: 'bad' }] }))
    const { runtime } = await setup(true, (ctx) => { ctx.provide('remote.pluginMarket', { listIndexes, search } as never) })
    const injected = runtime.slots.entries('main')[0]!.inject!() as { market: { search(query: string): Promise<readonly Record<string, unknown>[]> } }
    const results = await injected.market.search(' demo ')
    expect(results.map(result => result['id'])).toEqual(['@moonweaveai/demo', 'plain-skill'])
    expect(results[0]).toMatchObject({
      installed: true,
      official: true,
      version: '1.0.0',
      spec: 'demo@1.0.0',
      indexTitle: 'Index',
      kind: 'mcp',
      category: 'development',
      keywords: ['mcp', 'git'],
      metadata: { category: 'development', keywords: ['mcp', 'git'] },
    })
    expect(results[1]).toMatchObject({
      kind: 'skill',
      category: 'docs',
      keywords: ['skill', 'notes'],
    })
    expect(search).toHaveBeenCalledWith('idx', { text: 'demo', sort: { kind: 'relevance' }, offset: 0, limit: 40 })
    expect(search).not.toHaveBeenCalledWith('broken', expect.anything())
    await injected.market.search('')
    expect(search).toHaveBeenLastCalledWith('bad', { sort: { kind: 'index' }, offset: 0, limit: 40 })
  })

  it('returns no market entries without a usable market service or index', async () => {
    const bare = await setup(true)
    const bareInjected = bare.runtime.slots.entries('main')[0]!.inject!() as { market: { search(query: string): Promise<unknown[]> } }
    expect(await bareInjected.market.search('x')).toEqual([])
    const empty = await setup(true, (ctx) => { ctx.provide('remote.pluginMarket', { listIndexes: async () => ({ ok: true, value: [] }), search: vi.fn() } as never) })
    const emptyInjected = empty.runtime.slots.entries('main')[0]!.inject!() as { market: { search(query: string): Promise<unknown[]> } }
    expect(await emptyInjected.market.search('x')).toEqual([])

    const failedList = await setup(true, (ctx) => { ctx.provide('remote.pluginMarket', { listIndexes: async () => ({ ok: false }), search: vi.fn() } as never) })
    const failedListInjected = failedList.runtime.slots.entries('main')[0]!.inject!() as { market: { search(query: string): Promise<unknown[]> } }
    await expect(failedListInjected.market.search('')).rejects.toThrow()

    const brokenOnly = await setup(true, (ctx) => { ctx.provide('remote.pluginMarket', { listIndexes: async () => ({ ok: true, value: [{ url: 'broken', error: 'down' }] }), search: vi.fn() } as never) })
    const brokenInjected = brokenOnly.runtime.slots.entries('main')[0]!.inject!() as { market: { search(query: string): Promise<unknown[]> } }
    await expect(brokenInjected.market.search('')).rejects.toThrow('down')

    const failedSearch = await setup(true, (ctx) => { ctx.provide('remote.pluginMarket', { listIndexes: async () => ({ ok: true, value: [{ url: 'idx' }] }), search: async () => ({ ok: false }) } as never) })
    const failedSearchInjected = failedSearch.runtime.slots.entries('main')[0]!.inject!() as { market: { search(query: string): Promise<unknown[]> } }
    await expect(failedSearchInjected.market.search('')).rejects.toThrow()

    expect(templateToPluginEntity(MCP_CONNECTOR_TEMPLATES[0]!, makeTranslate(en)).tier).toBe('workspace')
  })

  it('lists model options from the session catalog, and none when it is unavailable or fails', async () => {
    const modelCatalog = vi.fn(async () => ({ ok: true, value: { groups: [{ id: 'p', label: 'Provider', models: [{ id: 'm', label: 'Model' }, { id: 'n' }] }, { id: 'q' }] } }))
    const loadModelsOf = (runtime: SlotTestRuntime) => {
      const agents = runtime.slots.entries('settings.section').find(candidate => candidate.options['id'] === 'agents')!
      return (agents.inject!() as { loadModels(): Promise<unknown> }).loadModels()
    }
    const { runtime } = await setup(true, (ctx) => { ctx.provide('remote.session', { modelCatalog } as never) })
    expect(await loadModelsOf(runtime)).toEqual([
      { id: 'p/m', label: 'Provider · Model', provider: 'p' },
      { id: 'p/n', label: 'Provider · n', provider: 'p' },
    ])
    const absent = await setup(true)
    expect(await loadModelsOf(absent.runtime)).toEqual([])
    const failing = await setup(true, (ctx) => { ctx.provide('remote.session', { modelCatalog: async () => { throw new Error('offline') } } as never) })
    expect(await loadModelsOf(failing.runtime)).toEqual([])
  })
})
