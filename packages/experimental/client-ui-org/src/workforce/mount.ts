/** Source-safe Workforce browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Workforce, type WorkforceInjected } from './Workforce.tsx'
import { WorkforceIcon } from './WorkforceIcon.tsx'
import { en, NS, zh, type WorkforceKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-org/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Workforce copy. */
    'workforce': WorkforceKey
  }
}

/** Main panel id of the Workforce page. */
export const PANEL_ID = 'workforce' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `workforcePage` Remote namespace. */
export const inject = ['slots', 'locale', 'remote.workforcePage']

/**
 * Register the dictionary, the Workforce main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerWorkforce(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-org: workforce dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = (): WorkforceInjected => ({ port: ctx.remote.workforcePage })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Workforce))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 9, locale: NS, label: () => t('panel'),
  }, WorkforceIcon))
}
