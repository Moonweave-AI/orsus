/** Source-safe signal radar browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Signals, type SignalsInjected } from './Signals.tsx'
import { SignalsIcon } from './SignalsIcon.tsx'
import { en, NS, zh, type SignalsKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Signal radar copy. */
    signals: SignalsKey
  }
}

/** Main panel id of the signal radar. */
export const PANEL_ID = 'signals' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `signalsPage` Remote namespace. */
export const inject = ['slots', 'locale', 'remote.signalsPage']

/**
 * Register the dictionary, the radar main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerSignals(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-goals-dashboards: signal radar dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = (): SignalsInjected => ({ port: ctx.remote.signalsPage })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Signals))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 12, locale: NS, label: () => t('panel'),
  }, SignalsIcon))
}
