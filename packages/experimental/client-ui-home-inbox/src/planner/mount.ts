/** Source-safe Planner page browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Planner, type PlannerInjected } from './Planner.tsx'
import { PlannerIcon } from './PlannerIcon.tsx'
import { en, NS, zh, type PlannerKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-home-inbox/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Planner page copy. */
    'planner': PlannerKey
  }
}

/** Main panel id of the Planner page. */
export const PANEL_ID = 'planner' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `planner` Remote namespace. */
export const inject = ['slots', 'locale', 'remote.planner']

/**
 * Register the dictionary, the Planner main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerPlanner(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: planner dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = (): PlannerInjected => ({ port: ctx.remote.planner })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Planner))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 7, locale: NS, label: () => t('panel'),
  }, PlannerIcon))
}
