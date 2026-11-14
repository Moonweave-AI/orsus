/** Source-safe automation editor registration, owned by the plugin fiber. */
import { createElement, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { IconListPenOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { Automations, type AutomationsProps } from './Automations.tsx'
import { en, zh, NS, type AutomationsKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Automation editor copy. */
    automations: AutomationsKey
  }
}

/** Automation editor main-panel identity. */
export const PANEL_ID = 'automations' as MainPanelId

/** Browser services required before the editor is mounted. */
export const inject = ['slots', 'locale', 'remote.automationsPage', 'uiSpaceMemberAccess']

/**
 * Register the editor, its dictionaries, and its sidebar entry through reversible contributions.
 * @param ctx - browser context with the declared services.
 */
export function registerAutomations(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-goals-dashboards: automation dictionaries')
  const t = ctx.locale.bind(NS)
  const access = ctx.uiSpaceMemberAccess
  const AuthorisedAutomations = ({ port, t }: AutomationsProps): ReactNode => {
    const { revision, signal } = useSyncExternalStore(access.subscribe, access.getSnapshot)
    if (signal === undefined || signal.aborted) return createElement('p', { role: 'status' }, t('error.unauthenticated'))
    return createElement(Automations, { key: revision, port, t })
  }
  const injected = () => ({ port: ctx.remote.automationsPage })
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS, inject: injected,
  }, AuthorisedAutomations))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 16, locale: NS, label: () => t('panel'),
  }, IconListPenOutlineRegular))
}
