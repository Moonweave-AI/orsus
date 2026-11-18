/** Source-safe Inbox page browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Inbox } from './Inbox.tsx'
import { memberPanel } from '../client/member-panel.ts'
import { InboxIcon } from './InboxIcon.tsx'
import { en, NS, zh, type InboxKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-home-inbox/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Inbox page copy. */
    'inbox': InboxKey
  }
}

/** Main panel id of the Inbox page. */
export const PANEL_ID = 'inbox' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `inbox` Remote namespace. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'remote.inbox']

const MemberPanel = memberPanel(Inbox)

/**
 * Register the dictionary, the Inbox main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 * @param takeInitialItem - optional one-time navigation from an authorized surface.
 */
export function registerInbox(ctx: ClientContext, takeInitialItem?: () => string | undefined): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: inbox dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = () => ({
    takeInitialItem, port: ctx.remote.inbox, memberAccess: ctx.uiSpaceMemberAccess, signInMessage: t('error.unauthenticated'),
  })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, MemberPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 6, locale: NS, label: () => t('panel'),
  }, InboxIcon))
}
