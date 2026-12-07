/**
 * Plugin manager browser slot contract and navigation service declaration.
 * The Customize page UI is provided by `@moonweaveai/cantilune-experimental-client-ui-customize`;
 * this module retains the shared slot and navigation type contracts for contributors.
 */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { MainPanelId } from '@moonweaveai/cantilune-client-ui-layout/client'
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
       * @param tabId - `installed`, or the id of a tab such as `discover`, `connectors`, or `automations`.
       */
      openTab(tabId: string): void
    }
  }
}

export type {
  ConfigPageForm, InstalledBundleControl, PluginActivationOwnerProps, PluginAddActionsProps, PluginTabInstall,
  PluginTabProps, PluginConfigViewProps, PluginDetailProps, PluginPackageRef, PluginRowRef, PluginsSubject,
} from './slot-contract.ts'

/** The id shared by the sidebar Customize entry and the main panel it opens. */
export const PANEL_ID = 'customize' as MainPanelId

/** Services required by the browser stub. */
export const inject: readonly string[] = []

/**
 * Inert browser entrypoint; the Customize page registers into `PANEL_ID` separately.
 * @param _ctx - the browser plugin context.
 */
export function apply(_ctx: ClientContext): void {
  // Intentionally inert; the Customize UI is owned by client-ui-customize.
}
