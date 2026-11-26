// @vitest-environment jsdom
/** The Plugins page path derived from its view. */
import { describe, expect, it } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { pluginBreadcrumbs, type PluginBreadcrumbInputs } from '../src/client/breadcrumbs.ts'
import { createNavigationStore } from '../src/client/navigation-store.ts'

const row = { rowId: 'tools', moduleName: '@example/tools' }
const bundle = { name: '@example/bundle', rows: [row] }

function setup() {
  const navigation = createNavigationStore().create()
  // The path reads only these fields of the inventory and ledger snapshots.
  const manager = createSnapshotStore<ReturnType<PluginBreadcrumbInputs['manager']['getSnapshot']>>({ packages: [] } as never)
  const ledger = createSnapshotStore<ReturnType<PluginBreadcrumbInputs['ledger']['getSnapshot']>>(
    { items: [], bundles: new Set<string>(), rows: new Set<string>() },
  )
  let panel = 'Plugins'
  const locale = new Set<() => void>()
  const path = pluginBreadcrumbs({
    navigation, manager, ledger,
    resolveText: text => typeof text === 'string' ? text : text.en,
    labels: () => ({ panel, more: 'More plugins' }),
    subscribeLocale: (listener) => {
      locale.add(listener)
      return () => { locale.delete(listener) }
    },
    installedTab: 'installed',
  })
  const labels = () => path.source.getSnapshot().map(crumb => crumb.label)
  const rename = (next: string) => {
    panel = next
    for (const listener of locale) listener()
  }
  const list = (packages: readonly object[]) => { manager.set({ ...manager.getSnapshot(), packages: packages as never }) }
  const view = (next: Parameters<typeof navigation.actions.setView>[0]) => { navigation.actions.setView(next) }
  const open = async (index: number) => { await path.source.getSnapshot()[index]!.select!() }
  return { navigation, ledger, path, labels, rename, list, view, open, locale }
}

describe('Plugins path', () => {
  it('names each level from the page to a bundle row and opens ancestors', async () => {
    const h = setup()
    expect(h.labels()).toEqual(['Plugins'])
    h.view({ kind: 'more' })
    expect(h.labels()).toEqual(['Plugins', 'More plugins'])
    h.view({ kind: 'package', name: bundle.name })
    expect(h.labels()).toEqual(['Plugins'])
    h.list([bundle])
    expect(h.labels()).toEqual(['Plugins', bundle.name])
    h.view({ kind: 'row', name: bundle.name, rowId: row.rowId })
    expect(h.labels()).toEqual(['Plugins', bundle.name, row.moduleName])
    await h.open(1)
    expect(h.navigation.getSnapshot().view).toEqual({ kind: 'package', name: bundle.name })
    h.view({ kind: 'row', name: bundle.name, rowId: row.rowId, from: 'more' })
    expect(h.labels()).toEqual(['Plugins', 'More plugins', bundle.name, row.moduleName])
    await h.open(2)
    expect(h.navigation.getSnapshot().view).toEqual({ kind: 'package', name: bundle.name, from: 'more' })
    await h.open(1)
    expect(h.navigation.getSnapshot().view).toEqual({ kind: 'more' })
    await h.open(0)
    expect(h.navigation.getSnapshot().view).toEqual({ kind: 'list' })
    h.view({ kind: 'row', name: bundle.name, rowId: 'removed' })
    expect(h.labels()).toEqual(['Plugins', bundle.name])
  })

  it('names an official item, falls back to the page for an unknown one, and for another tab', () => {
    const h = setup()
    h.view({ kind: 'item', id: 'search' })
    expect(h.labels()).toEqual(['Plugins'])
    h.ledger.set({ ...h.ledger.getSnapshot(), items: [{ id: 'search', label: 'Search' }] })
    expect(h.labels()).toEqual(['Plugins', 'Search'])
    h.navigation.actions.setTab('installed')
    expect(h.labels()).toEqual(['Plugins', 'Search'])
    h.navigation.actions.setTab('feeds')
    expect(h.labels()).toEqual(['Plugins'])
  })

  it('republishes only for a changed name and stops following its sources', () => {
    const h = setup()
    const shown = h.path.source.getSnapshot()
    h.list([])
    expect(h.path.source.getSnapshot()).toBe(shown)
    h.rename('插件')
    expect(h.labels()).toEqual(['插件'])
    h.path.dispose()
    expect(h.locale.size).toBe(0)
    h.view({ kind: 'more' })
    expect(h.labels()).toEqual(['插件'])
  })
})
