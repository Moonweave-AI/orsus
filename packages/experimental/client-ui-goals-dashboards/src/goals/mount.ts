/** Source-safe Goals panel registration, owned by the plugin fiber. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { IconGoalOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import { Goals, type GoalsInjected } from './Goals.tsx'
import { en, zh, NS, type GoalsKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Goals page copy. */
    goals: GoalsKey
  }
}

/** Goals main-panel identity. */
export const PANEL_ID = 'goals' as MainPanelId

/** Browser services required before Goals is mounted. */
export const inject = ['slots', 'locale', 'remote.goalsPage']

/**
 * Register Goals, its dictionaries, and its sidebar entry through reversible contributions.
 * @param ctx - browser context with the declared services.
 */
export function registerGoals(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-goals-dashboards: dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = (): GoalsInjected => ({ port: ctx.remote.goalsPage })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Goals))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 10, locale: NS, label: () => t('panel'),
  }, IconGoalOutlineRegular))
}
