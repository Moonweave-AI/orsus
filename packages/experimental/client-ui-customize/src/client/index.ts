/** Browser entry of the Customize page: registers the panel, its path, and its sidebar entry. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { Crumb, MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-ui-settings/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { Customize } from './Customize.tsx'
import { CustomizeIcon } from './CustomizeIcon.tsx'
import { CustomizeController } from './controller.ts'
import { en, NS, zh, type CustomizeKey } from './locales.ts'
import { memberPage } from './member-page.ts'
import { AgentsSettings, CredentialsSettings } from './Settings.tsx'
import { SettingsController } from './settings-controller.ts'
import './types.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Customize page copy. */
    customize: CustomizeKey
  }
}

/** Main panel id of the Customize page. */
export const PANEL_ID = 'customize' as MainPanelId

/** Browser services required before the panel is mounted. */
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'uiSpaceMemberAccess']

/**
 * Register the Customize panel with its sidebar entry and the Agents and Credentials settings sections.
 * @param ctx - browser context with the declared services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-customize: dictionaries')
  const t = ctx.locale.bind(NS)
  const customize = new CustomizeController(ctx.workspaceStore)
  const settings = new SettingsController(ctx.workspaceStore)
  ctx.effect(() => { customize.start(); settings.start(); return () => undefined }, 'client-ui-customize: load the kinds')
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Customize, () => t('error.unauthenticated'))
  const AuthorizedAgents = memberPage(ctx.uiSpaceMemberAccess, AgentsSettings, () => t('error.unauthenticated'))
  const AuthorizedCredentials = memberPage(ctx.uiSpaceMemberAccess, CredentialsSettings, () => t('error.unauthenticated'))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS, inject: () => ({ hooks: { model: customize.source }, commands: customize }),
  }, Authorized))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 9, locale: NS, label: () => t('customize'),
  }, CustomizeIcon))
  const section = (id: string, order: number, label: () => string, Page: typeof AuthorizedAgents): void => {
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id, order, locale: NS, label, inject: () => ({ hooks: { model: settings.source }, commands: settings }),
    }, Page))
  }
  section('agents', 20, () => t('agents'), AuthorizedAgents)
  section('credentials', 21, () => t('credentials'), AuthorizedCredentials)
  const crumbs = createSnapshotStore<readonly Crumb[]>([{ id: PANEL_ID, label: t('customize') }])
  ctx.effect(() => {
    const stop = ctx.locale.subscribe(() => { crumbs.set([{ id: PANEL_ID, label: t('customize') }]) })
    const unregister = ctx.breadcrumbs.register(PANEL_ID, crumbs)
    return () => { stop(); unregister() }
  }, 'client-ui-customize: breadcrumbs')
  ctx.effect(() => ctx.provide('pluginNavigation', {
    openBundle: (packageName: string) => {
      ctx.layout.selectPanel(PANEL_ID)
      customize.setTab('plugins')
      customize.openPlugin(packageName)
    },
    openTab: (tabId: string) => {
      ctx.layout.selectPanel(PANEL_ID)
      if (tabId === 'discover' || tabId === 'connectors' || tabId === 'skills' || tabId === 'automations') {
        customize.setTab(tabId)
      } else {
        customize.setTab('plugins')
      }
    },
  }), 'client-ui-customize: plugin navigation')
}
