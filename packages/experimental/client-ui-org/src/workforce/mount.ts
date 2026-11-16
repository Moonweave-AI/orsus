/** Source-safe Workforce browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Workforce, type WorkforceInjected } from './Workforce.tsx'
import { ResidentsIcon } from './ResidentsIcon.tsx'
import { WorkforceIcon } from './WorkforceIcon.tsx'
import { en, NS, zh, type WorkforceKey } from './locales.ts'
import './port.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Workforce copy. */
    'workforce': WorkforceKey
  }
}

/** Main panel id of the Workforce page. */
export const PANEL_ID = 'workforce' as MainPanelId

/** Main panel id of the Residents entry: the Workforce page opened on its Residents tab. */
export const RESIDENTS_PANEL_ID = 'org-residents' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `workforcePage` Remote namespace. */
export const inject = ['slots', 'locale', 'remote.workforcePage']

/**
 * Register the dictionary, the Workforce and Residents main panels, and their sidebar entries.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerWorkforce(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-org: workforce dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = (): WorkforceInjected => ({ port: ctx.remote.workforcePage })
  const injectedResidents = (): WorkforceInjected => ({ port: ctx.remote.workforcePage, initialTab: 'residents' })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Workforce))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: RESIDENTS_PANEL_ID, locale: NS, inject: injectedResidents,
  }, Workforce))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 9, locale: NS, label: () => t('panel'),
  }, WorkforceIcon))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: RESIDENTS_PANEL_ID, order: 9, locale: NS, label: () => t('nav.residents'),
  }, ResidentsIcon))
}
