/** Browser registration of the app center settings card. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-plugin-manager/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { AppCenter, type AppCenterInjected } from './AppCenter.tsx'
import { en, NS, zh, type AppCenterKey } from './locales.ts'
import './port.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** App center copy. */
    appCenter: AppCenterKey
  }
}

/** Plugins page id of this card. */
export const ITEM_ID = 'app-center'

/** Place among official plugin cards. */
export const ORDER = 48

/** Required browser services. The card stays idle until `appCenterPage` is mounted. */
export const inject = ['slots', 'locale', 'remote.appCenterPage']

/**
 * Register the dictionary and the Plugins page card.
 * @param ctx - browser context with slots, locale, and the `appCenterPage` Remote port.
 */
export function registerAppCenter(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-goals-dashboards: app center dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = (): AppCenterInjected => ({ port: ctx.remote.appCenterPage })
  ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: ITEM_ID, order: ORDER, label: () => t('title'), locale: NS, inject: injected,
  }, AppCenter))
}
