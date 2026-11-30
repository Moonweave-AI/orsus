/** Browser entry of the Customize page: registers the panel, its path, and its sidebar entry. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { Crumb, MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { Customize } from './Customize.tsx'
import { CustomizeIcon, SettingsIcon } from './CustomizeIcon.tsx'
import { CustomizeController } from './controller.ts'
import { en, NS, zh, type CustomizeKey } from './locales.ts'
import { memberPage } from './member-page.ts'
import { Settings } from './Settings.tsx'
import { SettingsController } from './settings-controller.ts'
import './types.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Customize page copy. */
    customize: CustomizeKey
  }
}

/** Main panel id of the Customize page; `customize` itself belongs to the Plugins page this one is replacing. */
export const PANEL_ID = 'customize-workspace' as MainPanelId

/** Main panel id of the Settings page. */
export const SETTINGS_PANEL_ID = 'settings-workspace' as MainPanelId

/** Browser services required before the panel is mounted. */
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'uiSpaceMemberAccess']

/**
 * Register the Customize and Settings panels, their paths, and their sidebar entries.
 * @param ctx - browser context with the declared services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-customize: dictionaries')
  const t = ctx.locale.bind(NS)
  const customize = new CustomizeController(ctx.workspaceStore)
  const settings = new SettingsController(ctx.workspaceStore)
  ctx.effect(() => { customize.start(); settings.start(); return () => undefined }, 'client-ui-customize: load the kinds')
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Customize, () => t('error.unauthenticated'))
  const AuthorizedSettings = memberPage(ctx.uiSpaceMemberAccess, Settings, () => t('error.unauthenticated'))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS, inject: () => ({ hooks: { model: customize.source }, commands: customize }),
  }, Authorized))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: SETTINGS_PANEL_ID, locale: NS, inject: () => ({ hooks: { model: settings.source }, commands: settings }),
  }, AuthorizedSettings))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 9, locale: NS, label: () => t('customize'),
  }, CustomizeIcon))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: SETTINGS_PANEL_ID, order: 10, locale: NS, label: () => t('settings'),
  }, SettingsIcon))
  const labels = (): readonly [Crumb, Crumb] => [{ id: PANEL_ID, label: t('customize') }, { id: SETTINGS_PANEL_ID, label: t('settings') }]
  const customizeCrumbs = createSnapshotStore<readonly Crumb[]>([labels()[0]])
  const settingsCrumbs = createSnapshotStore<readonly Crumb[]>([labels()[1]])
  ctx.effect(() => {
    const relabel = (): void => { customizeCrumbs.set([labels()[0]]); settingsCrumbs.set([labels()[1]]) }
    const stop = ctx.locale.subscribe(relabel)
    const first = ctx.breadcrumbs.register(PANEL_ID, customizeCrumbs)
    const second = ctx.breadcrumbs.register(SETTINGS_PANEL_ID, settingsCrumbs)
    return () => { stop(); first(); second() }
  }, 'client-ui-customize: breadcrumbs')
}
