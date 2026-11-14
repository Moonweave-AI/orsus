/** Source-safe Home page browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Home, type HomeInjected } from './Home.tsx'
import { HomeIcon } from './HomeIcon.tsx'
import { en, NS, zh, type HomeKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-home-inbox/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Home page copy. */
    'home': HomeKey
  }
}

/** Main panel id of the Home page. */
export const PANEL_ID = 'home' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `home` Remote namespace. */
export const inject = ['slots', 'locale', 'remote.home']

/**
 * Register the dictionary, the Home main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerHome(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: home dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = (): HomeInjected => ({ port: ctx.remote.home })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Home))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 5, locale: NS, label: () => t('panel'),
  }, HomeIcon))
}
