/** Source-safe Home page browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Home } from './Home.tsx'
import { memberPanel } from '../client/member-panel.ts'
import { HomeIcon } from './HomeIcon.tsx'
import { en, NS, zh, type HomeKey } from './locales.ts'
import type { HomeSignalsPort } from './port.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-home-inbox/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Home page copy. */
    'home': HomeKey
  }
}

/** Main panel id of the Home page. */
export const PANEL_ID = 'home' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `home` Remote namespace. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'remote.home']

const MemberPanel = memberPanel(Home)

/**
 * Register the dictionary, the Home main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 * @param openInboxItem - optional navigation to a specific Inbox item.
 */
export function registerHome(ctx: ClientContext, openInboxItem?: (id: string) => void): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: home dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = () => {
    const layout = ctx.get('layout')
    return {
      port: ctx.remote.home, memberAccess: ctx.uiSpaceMemberAccess, signInMessage: t('error.unauthenticated'),
      openInboxItem, inbox: ctx.get('remote')?.inbox, newTask: ctx.get('uiSpaceNewTask'),
      signals: ctx.get('remote.signalsPage') as HomeSignalsPort | undefined,
      openPanel: layout === undefined ? undefined : (id: 'inbox' | 'planner' | 'signals') => layout.selectPanel(id as MainPanelId),
      taskLink: (id: string) => ctx.get('uiSpaceSearch')?.pages().find(page => page.key === `space:${id}`)?.open,
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, MemberPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 5, locale: NS, label: () => t('panel'),
  }, HomeIcon))
}
