/** Source-safe organization-chart browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import { MemberChart } from './member-chart.ts'
import { OrgChartIcon } from './OrgChartIcon.tsx'
import { en, NS, zh, type OrgChartKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-org/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Organization chart copy. */
    'org-chart': OrgChartKey
  }
}

/** Main panel id of the organization chart. */
export const PANEL_ID = 'org-chart' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `orgChart` Remote namespace. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'remote.orgChart']

/**
 * Register the dictionary, the organization-chart main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerOrgChart(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-org: dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = () => ({ port: ctx.remote.orgChart, memberAccess: ctx.uiSpaceMemberAccess })
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: injected,
    children: { 'resident.profile': { kind: 'single', scope: 'root' } },
  }, MemberChart))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 8, locale: NS, label: () => t('panel'),
  }, OrgChartIcon))
}
