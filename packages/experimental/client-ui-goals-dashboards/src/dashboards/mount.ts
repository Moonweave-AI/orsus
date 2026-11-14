/** Source-safe dashboard panel registration, owned by the plugin fiber. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { IconDataOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import { Dashboards, type DashboardsInjected } from './Dashboards.tsx'
import { en, zh, NS, type DashboardKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Dashboard page copy. */
    dashboards: DashboardKey
  }
}

/** Dashboard main-panel identity. */
export const PANEL_ID = 'dashboards' as MainPanelId

/** Browser services required before the page is mounted. */
export const inject = ['slots', 'locale', 'remote.dashboardPage']

/**
 * Register the dashboard page, its dictionaries, and its sidebar entry through reversible contributions.
 * @param ctx - browser context with the declared services.
 */
export function registerDashboards(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-goals-dashboards: dashboard dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = (): DashboardsInjected => ({ port: ctx.remote.dashboardPage })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Dashboards))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 14, locale: NS, label: () => t('panel'),
  }, IconDataOutlineRegular))
}
