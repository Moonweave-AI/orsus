/** Browser entry of the communication pages. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import { IconInboxOutlineRegular, IconMessagesOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-ui-settings-general/client'
import type {} from '@moonweaveai/dsh-client-ui-conversation/client'
import type {} from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import '../kinds.ts'
import { registerPagePath } from './paths.ts'
import { InboxHost } from '../inbox/InboxHost.tsx'
import { InboxBadge, InboxNotifications } from '../inbox/Surfaces.tsx'
import { createInboxContainer } from '../inbox/container.ts'
import { en as inboxEn, NS as INBOX_NS, zh as inboxZh } from '../inbox/locales.ts'
import { createMessagesContainer } from '../messages/container.ts'
import { en as messagesEn, NS as MESSAGES_NS, zh as messagesZh, type CommsMessagesKey } from '../messages/locales.ts'
import { MessagesPage } from '../messages/MessagesPage.tsx'
import { createSessionContainer } from '../session/container.ts'
import { en as sessionEn, NS as SESSION_NS, zh as sessionZh } from '../session/locales.ts'
import { SessionChrome } from '../session/SessionChrome.tsx'
import '../session/translate.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Open the Inbox panel and select one item by id. */
    uiCommsOpenInboxItem?: (id: string) => void
  }
}

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Messages page copy. */
    'comms-messages': CommsMessagesKey
  }
}

/** Main panel id of the Messages page. */
export const MESSAGES_PANEL = 'comms-messages' as MainPanelId
/** Main panel id of the Inbox page. */
export const INBOX_PANEL = 'comms-inbox' as MainPanelId

/** Services the pages need before they register. */
export const inject = ['slots', 'locale', 'workspaceStore', 'breadcrumbs']

function MessagesIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconMessagesOutlineRegular size={size} />
}

function InboxIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconInboxOutlineRegular size={size} />
}

/** The general settings form, which holds the notification preference. */
interface PreferenceForm {
  getSnapshot(): { readonly value?: { readonly inboxNotificationsEnabled?: boolean } | undefined }
  subscribe(listener: () => void): () => void
}

/**
 * Register the Messages and Inbox pages and their sidebar entries over the workspace store.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(MESSAGES_NS, { zh: messagesZh, en: messagesEn }), 'client-ui-comms: messages dictionary')
  ctx.effect(() => ctx.locale.register(INBOX_NS, { zh: inboxZh, en: inboxEn }), 'client-ui-comms: inbox dictionary')
  const store = ctx.workspaceStore
  const self = (): string => store.all('person').find(person => person.self)?.id ?? ''
  const messages = createMessagesContainer(store, self)
  const inbox = createInboxContainer(store)
  ctx.effect(() => ctx.locale.register(SESSION_NS, { zh: sessionZh, en: sessionEn }), 'client-ui-comms: session dictionary')
  const session = createSessionContainer(store)
  const tSession = ctx.locale.bind(SESSION_NS)
  const tMessages = ctx.locale.bind(MESSAGES_NS)
  const tInbox = ctx.locale.bind(INBOX_NS)
  registerPagePath(ctx, MESSAGES_PANEL, () => tMessages('messages'))
  registerPagePath(ctx, INBOX_PANEL, () => tInbox('inbox'))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: MESSAGES_PANEL, locale: MESSAGES_NS,
    inject: () => ({ ...messages, self: messages.self, t: tMessages }),
  }, MessagesPage))
  const inboxFocusListeners = new Set<(id: string) => void>()
  let pendingInboxFocus: string | undefined
  const onFocusItem = (listener: (id: string) => void): () => void => {
    inboxFocusListeners.add(listener)
    if (pendingInboxFocus !== undefined) {
      const id = pendingInboxFocus
      pendingInboxFocus = undefined
      listener(id)
    }
    return () => { inboxFocusListeners.delete(listener) }
  }
  ctx.effect(() => ctx.provide('uiCommsOpenInboxItem', (id: string) => {
    ctx.get('layout')?.selectPanel(INBOX_PANEL)
    if (inboxFocusListeners.size === 0) pendingInboxFocus = id
    else for (const listener of inboxFocusListeners) listener(id)
  }), 'client-ui-comms: open inbox item')
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: INBOX_PANEL, locale: INBOX_NS,
    inject: () => ({
      ...inbox, t: tInbox, onFocusItem,
      onOpenNotifications: ctx.get('settingsNavigation') === undefined ? undefined : () => { ctx.get('settingsNavigation')?.openSection('general') },
    }),
  }, InboxHost))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: MESSAGES_PANEL, order: 9, locale: MESSAGES_NS, label: () => tMessages('messages'),
  }, MessagesIcon))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: INBOX_PANEL, order: 8, locale: INBOX_NS, label: () => tInbox('inbox'),
  }, InboxIcon))
  ctx.slots.inject('sidebar.panel.badge', () => ctx.slots.register({
    name: 'sidebar.panel.badge', id: INBOX_PANEL, locale: INBOX_NS,
    inject: () => ({ hooks: { items: inbox.hooks.items }, t: tInbox }),
  }, InboxBadge))
  ctx.inject(['configForms'], (scope) => {
    const forms = scope.get('configForms') as { get(namespace: string): PreferenceForm } | undefined
    if (forms === undefined) return
    const form = forms.get('ui-settings-general')
    const enabled = {
      getSnapshot: (): boolean => form.getSnapshot().value?.inboxNotificationsEnabled === true,
      subscribe: (listener: () => void) => form.subscribe(listener),
    }
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'comms-inbox-notifications', locale: INBOX_NS,
      inject: () => ({ hooks: { items: inbox.hooks.items, enabled }, t: tInbox, openInbox: () => { scope.get('layout')?.selectPanel(INBOX_PANEL) } }),
    }, InboxNotifications))
  })
  // The popover renders only for a Session that a work session follows by its `sessionId`.
  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'comms-session', order: -5, locale: SESSION_NS,
    inject: () => ({ hooks: session.hooks, act: session.act, t: tSession }),
  }, SessionChrome))
}
