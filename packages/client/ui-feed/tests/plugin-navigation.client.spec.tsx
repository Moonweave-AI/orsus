// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { BreadcrumbRegistry } from '@moonweaveai/dsh-client-ui-layout/src/client/breadcrumbs.ts'
import * as plugins from '@moonweaveai/dsh-client-ui-plugin-manager/client'
import * as settings from '@moonweaveai/dsh-client-ui-settings/client'
import type { DesktopFeedBridge } from '@moonweaveai/dsh-feed-collector/desktop-types'
import type { FeedSourceId } from '@moonweaveai/dsh-feed-collector/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

it('opens Feed from Plugins, keeps its old panel address, and withdraws both entries with the provider', async () => {
  localStorage.clear()
  const runtime = await SlotTestRuntime.create()
  onTestFinished(async () => { await runtime.dispose(); vi.unstubAllGlobals() })
  const locale = new LocaleRuntime(runtime.ctx, undefined, { languages: ['en'], preference: null })
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('layout', {
    panelInfo: runtime.panelInfo,
    selectPanel: (activePanelId: MainPanelId | null) => { runtime.panelInfo.set({ activePanelId }) },
    beginNavigation: () => new AbortController().signal,
    toggleSidebar: vi.fn(), openRightbar: vi.fn(), closeRightbar: vi.fn(),
  })
  runtime.ctx.provide('breadcrumbs', new BreadcrumbRegistry(runtime.panelInfo))
  const source = 'navigation-private-source' as FeedSourceId
  let connected = false
  const open = vi.fn(async () => { connected = true })
  const desktop: DesktopFeedBridge = {
    catalog: async () => [{ id: source, flows: ['F2'], loginFlows: ['F2'], canConnect: true }],
    connection: async () => connected ? 'saved-session' : 'signed-out',
    open, disconnect: async () => { connected = false },
    read: vi.fn<DesktopFeedBridge['read']>(async () => ({
      status: 'ok', items: [{ id: 'post', title: 'Verified account update' }], fetchedAt: '2026-11-07',
    })),
  }
  vi.stubGlobal('dshDesktop', { protocolVersion: 1, feeds: desktop })
  runtime.remote.provideNamespaces({
    settings: { describe: async () => ({ ok: true, value: { writable: true, hasDocument: true, namespaces: [] } }) },
    pluginInventory: { list: async () => ({ ok: true, value: { entries: [], managementAvailable: true } }) },
    mcp: { list: async () => ({ ok: true, value: [] }), oauthStatus: async () => ({ ok: true, value: [] }) },
    pluginConfig: { describe: async () => ({ ok: true, value: { entries: [] } }) },
    pluginRegistryProbe: { fastest: async () => ({ ok: true, value: null }) },
    pluginManager: {
      listBundles: async () => ({ ok: true, value: [] }),
      listPluginTools: async () => ({ ok: true, value: [] }),
      listPlugins: async () => ({ ok: true, value: [] }),
      registries: async () => ({ ok: true, value: { registry: null, fallbackRegistries: [], resolved: null } }),
    },
    feeds: {
      catalog: async () => ({ ok: true, value: [{ id: source, name: 'Private source', category: 'News', flows: ['F2'], accountFlows: ['F2'], available: [] }] }),
      mastodonConnection: async () => ({ ok: true, value: null }),
      issuerConnections: async () => ({ ok: true, value: [] }),
      platformConnections: async () => ({ ok: true, value: [] }),
      listSubscriptions: async () => ({ ok: true, value: { refreshIntervalMs: 60_000, items: [] } }),
    },
  })
  await runtime.declare({ main: { kind: 'keyed', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' } })
  await runtime.mount(settings)
  await runtime.mount(plugins)
  let feed = await runtime.mount({ apply, inject })
  expect(runtime.slots.entries('sidebar.panellist').map(entry => entry.options.id)).toEqual(['customize'])
  const main = runtime.renderSlot('main', {}, { entryKey: 'customize' })
  const card = await main.view.findByRole('button', { name: 'View Feed' })
  expect(main.container.textContent).toMatchSnapshot('Feed card in Plugins')
  fireEvent.click(card)
  // The detail opens in a right-side sheet outside the main panel's container.
  const dialog = await screen.findByRole('dialog', { name: 'Feed' })
  const sheet = within(dialog)
  expect(await sheet.findByText('Private source')).toBeTruthy()
  fireEvent.click(sheet.getByRole('button', { name: /Private source/ }))
  fireEvent.click(sheet.getByRole('button', { name: /F2/ }))
  fireEvent.click(await sheet.findByRole('button', { name: 'Sign in with browser' }))
  await waitFor(() => { expect(open).toHaveBeenCalledExactlyOnceWith(source, undefined, undefined, 'F2') })
  fireEvent.click(await sheet.findByRole('button', { name: 'Read' }))
  expect(await sheet.findByText('Verified account update')).toBeTruthy()
  expect(dialog.querySelector('[data-plugin-config]')?.textContent).toMatchSnapshot('Feed controls within Plugins')

  main.update({}, { entryKey: 'feed' })
  expect(await main.view.findByText('Private source')).toBeTruthy()
  expect(runtime.slots.entries('main').map(entry => entry.options.key)).toContain('feed')
  main.update({}, { entryKey: 'customize' })
  await feed.dispose()
  expect(runtime.slots.entries('main').map(entry => entry.options.key)).not.toContain('feed')
  expect(runtime.slots.entries('plugins.item')).toHaveLength(0)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(await main.view.findByText('No plugins installed yet')).toBeTruthy()
  feed = await runtime.mount({ apply, inject })
  const reopened = within(await screen.findByRole('dialog', { name: 'Feed' }))
  expect(await reopened.findByText('Private source')).toBeTruthy()
  // The sheet's header and footer each close it.
  fireEvent.click(reopened.getAllByRole('button', { name: 'Close' })[0]!)
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  fireEvent.click(await main.view.findByRole('button', { name: 'View Feed' }))
  expect(await within(await screen.findByRole('dialog', { name: 'Feed' })).findByText('Private source')).toBeTruthy()
  expect(runtime.slots.entries('plugins.item')).toHaveLength(1)
  await act(async () => { await feed.dispose() })
})
