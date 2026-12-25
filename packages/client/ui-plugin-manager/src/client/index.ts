/**
 * Plugin manager, browser half: the **Customize** entry of the sidebar and the
 * management page it opens in the main column. The page installs, enables,
 * disables, and removes the bundles of the Host's profile through the
 * `pluginManager` Remote and switches their rows in the profile's user layer.
 * A plugin that carries its own configuration renders it on this page through
 * the slots the page declares (`slot-contract.ts`).
 */
import type {} from '@moonweaveai/orsus-client-product-analytics/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type { Context as ClientContext } from '@moonweaveai/cordis'
// Type-only: the root `main` keyed slot the page registers into, declared by
// ui-layout with the panel id brand, and the `sidebar.panellist` list the
// entry registers into, declared by ui-sidebar.
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
// Type-only: the ctx.remote Context merge and the forwarded-event key face.
import type { ManagementError } from '@moonweaveai/orsus-api-remotes/client'
// Type-only: the forwarded events' own declaration (`$on`'s key face resolves
// through the owning package's client-safe types subpath).
import type {} from '@moonweaveai/orsus-plugin-manager/types'
import { PluginManagerPage } from './PluginManagerPage.tsx'
import { PluginRefreshToast, type PluginRefreshToastFace } from './PluginRefreshToast.tsx'
import { PluginsPanelIcon } from './PluginsPanelIcon.tsx'
import { configLedgerSource } from './config-ledger.ts'
import { tabLedgerSource } from './tab-ledger.ts'
import { PluginManagerController } from './manager-store.ts'
import { ConnectorsSection } from './ConnectorsSection.tsx'
import { PluginConfigSection } from './PluginConfigSection.tsx'
import { ConnectorsController } from './connectors-store.ts'
import { ConfigPageController } from './config-store.ts'
import { en as connectorsEn, zh as connectorsZh } from './connectors-locales.ts'
import { en, zh, type PluginManagerLocaleKey } from './locales.ts'
import { createNavigationStore, INSTALLED_TAB } from './navigation-store.ts'
import { pluginBreadcrumbs } from './breadcrumbs.ts'
import type {} from './slot-contract.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Cross-plugin navigation to the Customize panel. */
    pluginNavigation: {
      /**
       * Open a bundle's details without changing the current Session.
       * An absent bundle displays the plugin list after loading.
       * @param packageName - npm package name of the bundle.
       */
      openBundle(packageName: string): void
      /**
       * Open the Customize page on one tab.
       * @param tabId - `installed`, or the id of a `plugins.tab` contribution such as `discover`, `connectors`, or `automations`.
       */
      openTab(tabId: string): void
    }
  }
}

export type { PluginManagerPageProps } from './PluginManagerPage.tsx'
export type { ConfigLedger, OfficialItem } from './config-ledger.ts'
export type { PluginManagerFace } from './manager-store.ts'
export type { PluginManagerLocaleKey } from './locales.ts'
/** Code of a change or load the Host's plugin manager refused. */
export type ManagementErrorCode = ManagementError['code']
export type {
  ConfigPageForm, PluginActivationOwnerProps, PluginAddActionsProps, PluginTabInstall, PluginTabProps,
  PluginConfigViewProps, PluginDetailProps, PluginPackageRef, PluginRowRef, PluginsSubject,
} from './slot-contract.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Plugin manager tab copy. */
    'pluginManager': PluginManagerLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'pluginManager'

/** Dictionary namespace of the Connectors tab and the plugin configuration section. */
const CONNECTORS_NS = 'pluginConnectors'

/** `plugins.tab` id of the MCP connectors tab; the app center owns `connectors`. */
export const CONNECTORS_TAB = 'mcp'

/** Place among the Customize tabs: after Discover and before the app center. */
const CONNECTORS_ORDER = 15

/** The id shared by the sidebar entry and the main panel it opens. */
export const PANEL_ID = 'customize' as MainPanelId

/** Services required by the sidebar registration and the Remote methods; the inventory says whether the Host manages a profile. */
export const inject = ['slots', 'locale', 'remote', 'remote.pluginManager', 'remote.pluginInventory', 'remote.pluginRegistryProbe', 'remote.mcp', 'remote.pluginConfig', 'configForms', 'layout', 'breadcrumbs']

/**
 * Contribute the Plugins entry to the sidebar with the management page it
 * opens, and keep it current on the Host's change events.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-plugin-manager: dictionaries')
  const t = ctx.locale.bind(NS)
  const controller = new PluginManagerController(ctx)
  ctx.effect(() => () => { controller.dispose() }, 'ui-plugin-manager: controller')
  // The Host says when what is installed, enabled, or composed changed — from
  // this page, the CLI, or another browser — and streams install output.
  ctx.effect(() => {
    // A page never rendered holds no snapshot to refresh.
    const refresh = (): void => {
      if (controller.getSnapshot().status !== 'idle') void controller.load()
    }
    const disposers = [
      ctx.remote.$on('plugin-manager/changed', refresh),
      ctx.remote.$on('plugin-manager/install-log', (chunk) => { controller.appendLog(chunk) }),
      ctx.remote.$on('plugin-manager/install-state', (progress) => { controller.installProgress(progress) }),
      ctx.on('connection/reset', refresh),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-plugin-manager: host invalidations')

  // The page is a global panel: it belongs to the profile, not to a Session,
  // and the sidebar's entry selects it. What is installed and switched on is
  // the page's own; a plugin's configuration arrives through the slots the
  // page declares here, so the page never names a configurable plugin.
  const configLedger = configLedgerSource(ctx)
  const face = controller.inject(configLedger, tabLedgerSource(ctx), text => ctx.locale.resolveText(text))
  const offerPage = (): readonly (() => void)[] => [
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay', id: 'plugin-manager.refresh-toast', locale: NS,
      inject: (): PluginRefreshToastFace => ({
        hooks: { pluginManager: face.hooks.pluginManager },
        dismissNotice: face.dismissNotice,
        undoUninstall: face.undoUninstall,
        resolveText: face.resolveText,
      }),
    }, PluginRefreshToast)),
    ctx.slots.inject('main', function* () {
      const handle = createNavigationStore(), instance = handle.create()
      const store: typeof handle = { ...handle, create: () => instance }
      yield ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        store,
        inject: () => face,
        children: {
          'plugins.add.actions': { kind: 'list', scope: 'root' },
          'plugins.tab': { kind: 'list', scope: 'root' },
          'plugins.item': { kind: 'list', scope: 'root' },
          'plugins.bundle.activation': { kind: 'keyed', scope: 'root' },
          'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
          'plugins.row.config': { kind: 'keyed', scope: 'root' },
          'plugins.detail.actions': { kind: 'list', scope: 'root' },
          'plugins.detail.badge': { kind: 'list', scope: 'root' },
          'plugins.detail.section': { kind: 'list', scope: 'root' },
        },
      }, PluginManagerPage)
      const crumbs = pluginBreadcrumbs({
        navigation: instance,
        manager: face.hooks.pluginManager,
        ledger: configLedger,
        resolveText: face.resolveText,
        panel: () => t('panel'),
        subscribeLocale: listener => ctx.locale.subscribe(listener),
      })
      yield crumbs.dispose
      yield ctx.breadcrumbs.register(PANEL_ID, crumbs.source)
      yield ctx.layout.panelInfo.subscribe(() => {
        if (ctx.layout.panelInfo.getSnapshot().activePanelId !== PANEL_ID) instance.actions.setView({ kind: 'list' })
      })
      const disposeNavigation = ctx.reflect.provide('pluginNavigation', {
        openBundle: (packageName: string) => {
          ctx.layout.selectPanel(PANEL_ID)
          instance.actions.setTab(INSTALLED_TAB)
          instance.actions.setView({ kind: 'package', name: packageName })
        },
        openTab: (tabId: string) => {
          ctx.layout.selectPanel(PANEL_ID)
          instance.actions.setView({ kind: 'list' })
          instance.actions.setTab(tabId)
        },
      })
      yield () => { void disposeNavigation() }
    }),
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: 44,
      label: () => t('panel'),
      locale: NS,
    }, PluginsPanelIcon)),
  ]
  // Another package may own the plugin page; this entry then only contributes its settings forms.
  const offers = ctx.configForms.get<{ page: boolean }>('ui-plugin-manager')
  ctx.effect(() => {
    let offered: readonly (() => void)[] = []
    const withdraw = (): void => {
      for (const dispose of offered) dispose()
      offered = []
    }
    const sync = (): void => {
      const { status, value } = offers.getSnapshot()
      if (status === 'loading') return
      if (value?.page === false) withdraw()
      else if (offered.length === 0) offered = offerPage()
    }
    const stop = offers.subscribe(sync)
    sync()
    return () => { stop(); withdraw() }
  }, 'ui-plugin-manager: page')
  // The MCP connectors tab and the schema-driven configuration section share one dictionary.
  ctx.effect(() => ctx.locale.register(CONNECTORS_NS, { zh: connectorsZh, en: connectorsEn }), 'ui-plugin-manager: connectors dictionaries')
  const connectors = new ConnectorsController(ctx)
  const configPage = new ConfigPageController(ctx)
  const connectorsFace = connectors.face()
  const configFace = configPage.face()
  ctx.slots.inject('plugins.tab', () => ctx.slots.register({
    name: 'plugins.tab', id: CONNECTORS_TAB, order: CONNECTORS_ORDER, label: () => ctx.locale.bind(CONNECTORS_NS)('title'),
    locale: CONNECTORS_NS, inject: () => connectorsFace,
  }, ConnectorsSection))
  ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
    name: 'plugins.detail.section', id: 'plugin-config', order: 0, locale: CONNECTORS_NS, inject: () => configFace,
  }, PluginConfigSection))

}
