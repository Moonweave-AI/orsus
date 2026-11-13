/** Source-safe chat page browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { SpaceChat, type SpaceChatInjected } from './SpaceChat.tsx'
import { SpaceChatIcon } from './SpaceChatIcon.tsx'
import { en, NS, zh, type SpaceChatKey } from './locales.ts'
import './port.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Chat page copy. */
    'space-chat': SpaceChatKey
  }
}

/** Main panel id of the chat page. */
export const PANEL_ID = 'space-chat' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `chatPage` Remote namespace. */
export const inject = ['slots', 'locale', 'remote.chatPage']

/**
 * Register the dictionary, the chat main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerSpaceChat(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-space-chat: dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = (): SpaceChatInjected => ({ port: ctx.remote.chatPage })
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: injected,
  }, SpaceChat))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 9, locale: NS, label: () => t('panel'),
  }, SpaceChatIcon))
}
