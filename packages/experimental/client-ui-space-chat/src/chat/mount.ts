/** Source-safe chat page browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-session-controller/client'
import type {} from '@moonweaveai/dsh-client-locale/client'
// Type-only: also pulls the optional `inputTriggers` service into this program.
import type { InputTriggerSource } from '@moonweaveai/dsh-client-ui-input-trigger/client'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
// Type-only: pulls the optional `uiWorkspace` service into this program.
import type {} from '@moonweaveai/dsh-client-ui-workspace/client'
import { ChatBadge } from './ChatBadge.tsx'
import { NativeAgentStates, NativeApprovalSeat, NativeRun, NativeRunSession } from './NativeRun.tsx'
import { SpaceChat, type NewMessageRequests, type SpaceChatInjected } from './SpaceChat.tsx'
import { SpaceChatIcon } from './SpaceChatIcon.tsx'
import type { ChatActivityPort } from './AgentSteps.tsx'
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

declare module '@moonweaveai/cordis' {
  interface Context {
    /**
     * Open Messages with the New message sheet and its To: field.
     * @returns true once the request is handed to the page.
     */
    uiNewMessage(): boolean
  }
}

/** Composer reference source whose chip holds a quoted conversation. */
export const CONTEXT_SOURCE = 'space-chat-context'

/**
 * The composer shows the quotation as one chip. The chip's reference id is the whole Host frame, so sending puts
 * that frame, unchanged and on lines of its own, into the logged user message. The source offers no menu rows.
 * @param clipboardText - localized text a copied chip yields; it holds no quoted content.
 */
function contextSource(clipboardText: () => string): InputTriggerSource {
  return {
    trigger: '@',
    name: CONTEXT_SOURCE,
    candidates: () => Promise.resolve([]),
    onPick: () => undefined,
    codec: { clipboardText, serialize: ref => Promise.resolve(`\n${ref}`) },
  }
}

/** Required browser services: slots, localized copy, and the mounted `chatPage` Remote namespace. */
export const inject = ['slots', 'locale', 'remote.chatPage']

/**
 * Register the dictionary, the chat main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerSpaceChat(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-space-chat: dictionaries')
  const t = ctx.locale.bind(NS)
  const changes = new EventTarget()
  // The page may mount after the command runs, so the request waits in `newMessage.pending` until a page consumes it.
  const newMessage: NewMessageRequests = { pending: false, events: new EventTarget() }
  let contextChips = false
  ctx.inject(['inputTriggers'], (scope) => {
    scope.effect(() => scope.inputTriggers.registerSource(contextSource(() => t('work.contextClipboard'))),
      'client-ui-space-chat: work context chip')
    scope.effect(() => {
      contextChips = true
      return () => { contextChips = false }
    }, 'client-ui-space-chat: work context chip availability')
  })
  // A fresh Session keeps the quoted conversation apart from any blank Session's existing draft.
  const startWorkSession = (): SpaceChatInjected['startWorkSession'] => {
    const workspace = ctx.get('uiWorkspace')
    return workspace === undefined || !contextChips ? undefined : ({ prompt, label, onSession }) => {
      const chip = { source: CONTEXT_SOURCE, ref: prompt, label, clipboardText: label, offset: 0, length: label.length }
      workspace.startSession(undefined, { prompt: { text: label, references: [chip] }, clearPreviousDraft: true, fresh: true,
        ...(onSession === undefined ? {} : { onPrepared: (id) => { onSession(id) } }) })
    }
  }
  const openSession = (): SpaceChatInjected['openSession'] => {
    const workspace = ctx.get('uiWorkspace')
    return workspace === undefined ? undefined : (sessionId) => { workspace.openSession(sessionId as SessionId) }
  }
  const setupSpace = (): void => { ctx.get('uiSpaceNavigateSetup')?.('home') }
  const injected = (): SpaceChatInjected => ({
    port: ctx.remote.chatPage,
    startWorkSession: startWorkSession(),
    openSession: openSession(),
    activity: ctx.get('remote.residentProfile') as ChatActivityPort | undefined,
    memberAccess: ctx.get('uiSpaceMemberAccess'),
    spaces: ctx.get('uiSpaceMembers'),
    setupSpace: ctx.get('uiSpaceNavigateSetup') === undefined ? undefined : setupSpace,
    openReference: ctx.get('uiSpaceOpenReference'),
    onRead: () => { changes.dispatchEvent(new Event('change')) },
    newMessage,
  })
  const retainRun = (id: string, signal: AbortSignal) => {
    const sessions = ctx.get('sessions')
    if (sessions === undefined) throw new Error(t('run.unavailable'))
    return sessions.retain(id as SessionId, { source: 'spaceChatRun', signal })
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    children: {
      'spaceChat.run': { kind: 'single', scope: 'root' },
      'spaceChat.approval': { kind: 'single', scope: 'root' },
      'spaceChat.states': { kind: 'single', scope: 'root' },
    },
    inject: injected,
  }, SpaceChat))
  ctx.slots.inject('spaceChat.run', () => ctx.slots.register({
    name: 'spaceChat.run',
    locale: NS,
    children: { 'spaceChat.run.session': { kind: 'single', scope: 'session' } },
    inject: () => ({ ...injected(), t, retainRun }),
  }, NativeRun))
  ctx.slots.inject('spaceChat.run.session', () => ctx.slots.register({ name: 'spaceChat.run.session' }, NativeRunSession))
  ctx.slots.inject('spaceChat.approval', () => ctx.slots.register({ name: 'spaceChat.approval' }, NativeApprovalSeat))
  ctx.slots.inject('spaceChat.states', () => ctx.slots.register({ name: 'spaceChat.states' }, NativeAgentStates))
  ctx.inject(['layout'], (scope) => {
    scope.effect(() => scope.provide('uiNewMessage', () => {
      newMessage.pending = true
      scope.layout.selectPanel(PANEL_ID)
      newMessage.events.dispatchEvent(new Event('new'))
      return true
    }), 'client-ui-space-chat: new message command')
  })
  ctx.inject(['uiSpaceMemberAccess'], (scope) => {
    scope.slots.inject('sidebar.panel.badge', () => scope.slots.register({
      name: 'sidebar.panel.badge', id: PANEL_ID, locale: NS,
      inject: () => ({ port: scope.remote.chatPage, memberAccess: scope.uiSpaceMemberAccess, changes }),
    }, ChatBadge))
  })
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 9, locale: NS, label: () => t('panel'),
  }, SpaceChatIcon))
}
