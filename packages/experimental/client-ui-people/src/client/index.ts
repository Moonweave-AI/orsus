/** Browser entry of the People pages: registers the Org & agents panel, its path, and its sidebar entry. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { Crumb, MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { OrgController } from './controller.ts'
import { en, NS, zh, type PeopleKey } from './locales.ts'
import { memberPage } from './member-page.ts'
import { Org } from './Org.tsx'
import { OrgIcon } from './OrgIcon.tsx'
import './types.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** People pages copy. */
    people: PeopleKey
  }
}

/** Main panel id of the Org & agents page. */
export const PANEL_ID = 'org-chart' as MainPanelId

/** Browser services required before the panel is mounted. */
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'uiSpaceMemberAccess']

/**
 * Register the Org & agents panel, its path, and its sidebar entry.
 * @param ctx - browser context with the declared services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-people: dictionaries')
  const t = ctx.locale.bind(NS)
  const commands = new OrgController(ctx.workspaceStore)
  ctx.effect(() => { commands.start(); return () => undefined }, 'client-ui-people: load the organization')
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Org, () => t('error.unauthenticated'))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS, inject: () => ({ hooks: { model: commands.source }, commands }),
  }, Authorized))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 8, locale: NS, label: () => t('title'),
  }, OrgIcon))
  const crumbs = createSnapshotStore<readonly Crumb[]>([{ id: PANEL_ID, label: t('title') }])
  ctx.effect(() => {
    const relabel = (): void => { crumbs.set([{ id: PANEL_ID, label: t('title') }]) }
    const stop = ctx.locale.subscribe(relabel)
    const unregister = ctx.breadcrumbs.register(PANEL_ID, crumbs)
    return () => { stop(); unregister() }
  }, 'client-ui-people: breadcrumbs')
}
