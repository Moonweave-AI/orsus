/** Browser registration of the app center as the Connectors tab of the Customize page. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-plugin-manager/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { AppCenterTab, type AppCenterInjected } from './AppCenter.tsx'
import { AppCenterToast, type AppCenterToastProps } from './AppCenterToast.tsx'
import { en, NS, zh, type AppCenterKey } from './locales.ts'
import { createAppCenterNotices } from './notices.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** App center copy. */
    appCenter: AppCenterKey
  }
}

/** `plugins.tab` id of the Connectors tab on the Customize page. */
export const ITEM_ID = 'connectors'

/** Place among the Customize tabs: after Discover, before Automations. */
export const ORDER = 20

/** Required browser services. The card stays idle until `appCenterPage` is mounted. */
export const inject = ['slots', 'locale', 'remote.appCenterPage']

/**
 * Register the dictionary and the Customize page tab.
 * @param ctx - browser context with slots, locale, and the `appCenterPage` Remote port.
 */
export function registerAppCenter(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-goals-dashboards: app center dictionaries')
  const t = ctx.locale.bind(NS)
  const notices = createAppCenterNotices()
  const injected = (): AppCenterInjected => ({ port: ctx.remote.appCenterPage, notices })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'app-center.toast', locale: NS,
    inject: (): Pick<AppCenterToastProps, 'notices'> => ({ notices }),
  }, AppCenterToast))
  ctx.slots.inject('plugins.tab', () => ctx.slots.register({
    name: 'plugins.tab', id: ITEM_ID, order: ORDER, label: () => t('connectorsTab'), locale: NS, inject: injected,
  }, AppCenterTab))
}
