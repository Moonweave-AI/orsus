/** The Plugins page's hierarchical path, derived from its current view. */

import type { Crumb } from '@moonweaveai/dsh-client-ui-layout/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import type { ConfigLedger } from './config-ledger.ts'
import type { PluginManagerFace, PluginManagerState } from './manager-store.ts'
import type { createNavigationStore } from './navigation-store.ts'
import { packageText, rowText } from './presentation.ts'

type Navigation = ReturnType<ReturnType<typeof createNavigationStore>['create']>

/** Everything the path is derived from. */
export interface PluginBreadcrumbInputs {
  readonly navigation: Navigation
  readonly manager: HostObservable<PluginManagerState>
  readonly ledger: HostObservable<ConfigLedger>
  readonly resolveText: PluginManagerFace['resolveText']
  /** Read the localized page and additional-list names. */
  readonly labels: () => { readonly panel: string; readonly more: string }
  /** Observe locale changes. */
  readonly subscribeLocale: (listener: () => void) => () => void
  /** Show the Installed tab, which every deeper level belongs to. */
  readonly installedTab: string
}

/**
 * Derive the path from the page down to the open bundle, official item, or row.
 * A view naming something the Host no longer lists ends at its last known ancestor.
 * @param inputs - the page's navigation, inventory, ledger, and copy.
 * @returns the path source and the disposer of its subscriptions.
 */
export function pluginBreadcrumbs(inputs: PluginBreadcrumbInputs): {
  readonly source: ObservableSnapshot<readonly Crumb[]>
  readonly dispose: () => void
} {
  const { navigation, manager, ledger, resolveText, labels } = inputs
  const derive = (): readonly Crumb[] => {
    const { view, tab } = navigation.getSnapshot()
    const copy = labels()
    const root: Crumb = { id: 'plugins', label: copy.panel, select: () => { navigation.actions.setView({ kind: 'list' }) } }
    if (view.kind === 'list' || (tab !== null && tab !== inputs.installedTab)) return [root]
    const more: Crumb = { id: 'plugins:more', label: copy.more, select: () => { navigation.actions.setView({ kind: 'more' }) } }
    if (view.kind === 'more') return [root, more]
    if (view.kind === 'item') {
      const item = ledger.getSnapshot().items.find(entry => entry.id === view.id)
      return item === undefined ? [root] : [root, { id: `plugins:item:${item.id}`, label: item.label }]
    }
    const base = view.from === 'more' ? [root, more] : [root]
    const pkg = manager.getSnapshot().packages.find(entry => entry.name === view.name)
    if (pkg === undefined) return base
    const bundle: Crumb = {
      id: `plugins:package:${pkg.name}`,
      label: packageText(pkg, resolveText).title,
      select: () => {
        navigation.actions.setView({ kind: 'package', name: pkg.name, ...view.from === undefined ? {} : { from: view.from } })
      },
    }
    if (view.kind === 'package') return [...base, bundle]
    const row = pkg.rows.find(entry => entry.rowId === view.rowId)
    return row === undefined
      ? [...base, bundle]
      : [...base, bundle, { id: `plugins:row:${view.rowId}`, label: rowText(row, resolveText).title }]
  }
  const store = createSnapshotStore<readonly Crumb[]>(derive())
  let shown = signature(store.getSnapshot())
  const refresh = (): void => {
    const next = derive()
    // The bar re-renders only when a level or its name changes, not on every inventory read.
    if (signature(next) === shown) return
    shown = signature(next)
    store.set(next)
  }
  const offs = [
    navigation.subscribe(refresh), manager.subscribe(refresh), ledger.subscribe(refresh),
    inputs.subscribeLocale(refresh),
  ]
  return { source: store, dispose: () => { for (const off of offs) off() } }
}

function signature(path: readonly Crumb[]): string {
  return JSON.stringify(path.map(crumb => [crumb.id, crumb.label]))
}
