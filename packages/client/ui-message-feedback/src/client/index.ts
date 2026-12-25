/**
 * Feedback surface plugin, browser half: the Like/Dislike entry in the
 * conversation.chat.assistant-actions strip, the feedback dialog and its
 * acknowledgement and failure toasts in conversation.input.overlay, and the `/feedback`
 * decoration that opens the dialog from the composer menu or a bare typed
 * command. The feedbackUi service opens the same dialog for other plugins.
 * One FeedbackSurface per Session backs every entry in that Session.
 * @module @moonweaveai/orsus-client-ui-message-feedback/client
 */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
// Type-only: pulls the generated Remote API and ctx.remote merge through the Client assembly boundary.
import type {} from '@moonweaveai/orsus-api-remotes/client'
// Type-only: pulls the ui-conversation SlotMap merge (the assistant-actions and overlay entries).
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
// Type-only: pulls the command UI's Context merge (ctx.commandUi).
import type {} from '@moonweaveai/orsus-client-ui-commands/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@moonweaveai/orsus-client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-chat/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { FeedbackDialog, FeedbackOverlayHost } from './FeedbackDialog.tsx'
import { MessageFeedbackActions } from './MessageFeedbackActions.tsx'
import type { FeedbackDialogInjected, FeedbackOverlayInjected, MessageFeedbackInjected } from './slots.ts'
import { FeedbackSurface } from './surface.ts'
import { en, zh } from './locales.ts'

export type {
  MessageFeedbackActionFailure, MessageFeedbackActionResult, MessageFeedbackStatus,
  MessageFeedbackView,
} from './controller.ts'
export type { FeedbackDialogState, FeedbackDialogTarget, FeedbackSubmit } from './dialog.ts'
export type {
  FeedbackDialogInjected, FeedbackDialogProps, FeedbackOverlayInjected, FeedbackOverlayProps,
  MessageFeedbackActionProps, MessageFeedbackInjected,
} from './slots.ts'
export type { MessageFeedbackKey } from './locales.ts'

/** Opens the existing Session feedback form without submitting feedback. */
export interface FeedbackUi {
  /**
   * Open the Session feedback draft without recording feedback.
   * @param sessionId - Session whose feedback draft to open.
   */
  openSession(sessionId: SessionId): void
}

declare module '@moonweaveai/cordis' {
  interface Context {
    feedbackUi: FeedbackUi
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'feedback'

/** Required services: the slot registry, the two Remote namespaces, and the copy. */
export const inject = ['slots', 'remote', 'remote.messageFeedback', 'remote.sessionFeedback', 'locale']

/**
 * Client plugin body: the per-message feedback entry, the Session's dialog
 * entry, the `feedbackUi` service, the `/feedback` decoration, and their
 * per-session surfaces.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-message-feedback: dictionaries')

  const surfaces = new Map<SessionId, FeedbackSurface>()
  const mountedConversationOverlays = new Map<SessionId, number>()
  const overlayRevision = createSnapshotStore(0)
  const bumpOverlay = (): void => { overlayRevision.set(overlayRevision.getSnapshot() + 1) }
  const surfaceFor = (sessionId: SessionId): FeedbackSurface => {
    let surface = surfaces.get(sessionId)
    if (surface === undefined) {
      surface = new FeedbackSurface(ctx, sessionId)
      surfaces.set(sessionId, surface)
      bumpOverlay()
    }
    return surface
  }
  const dialogFaceFor = (sessionId: SessionId, trackConversationMount: boolean): FeedbackDialogInjected => {
    const { dialog } = surfaceFor(sessionId)
    return {
      hooks: { dialog: dialog.state },
      edit: (draft) => { dialog.edit(draft) },
      submit: () => dialog.submitDraft(),
      dismiss: () => { dialog.dismiss() },
      dismissFailure: () => { dialog.dismissFailure() },
      dismissToast: (seq) => { dialog.dismissToast(seq) },
      ...(trackConversationMount
        ? {
          onConversationMount: (mounted: boolean) => {
            const next = (mountedConversationOverlays.get(sessionId) ?? 0) + (mounted ? 1 : -1)
            if (next <= 0) mountedConversationOverlays.delete(sessionId)
            else mountedConversationOverlays.set(sessionId, next)
            bumpOverlay()
          },
        }
        : {}),
    }
  }
  ctx.effect(() => () => {
    for (const surface of surfaces.values()) surface.dispose()
    surfaces.clear()
    mountedConversationOverlays.clear()
  }, 'ui-message-feedback: per-session surfaces')

  const feedbackUi: FeedbackUi = {
    openSession: (sessionId) => { surfaceFor(sessionId).dialog.open({ kind: 'session' }) },
  }
  ctx.provide('feedbackUi', feedbackUi)

  // A reconnect can only invalidate what was already read; a cold Session
  // stays cold until something asks for it.
  ctx.on('connection/reset', () => {
    for (const { feedback } of surfaces.values()) {
      if (feedback.getSnapshot().status !== 'cold') void feedback.resync()
    }
  })

  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'feedback',
    order: 10,
    locale: NS,
    inject: (sessionId): MessageFeedbackInjected => {
      const { feedback, dialog } = surfaceFor(sessionId)
      return {
        hooks: { feedback },
        ensure: () => feedback.ensure(),
        current: messageId => feedback.getSnapshot().items.get(messageId),
        retract: (messageId, rating) => feedback.retract(messageId, rating),
        openDialog: (messageId, rating) => { dialog.open({ kind: 'message', messageId, rating }) },
      }
    },
  }, MessageFeedbackActions))

  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay',
    id: 'feedback-dialog',
    order: 2,
    locale: NS,
    inject: (sessionId): FeedbackDialogInjected => dialogFaceFor(sessionId, true),
  }, FeedbackDialog))

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'feedback.overlay',
    locale: NS,
    inject: (): FeedbackOverlayInjected => ({
      hooks: { revision: overlayRevision },
      unmountedSessions: () => [...surfaces.keys()].filter(id => (mountedConversationOverlays.get(id) ?? 0) === 0),
      dialogFaceFor: sessionId => dialogFaceFor(sessionId, false),
    }),
  }, FeedbackOverlayHost))

  // The Host keeps `/feedback <text>` for a typed remark; a bare invocation
  // from the menu or the composer opens the dialog instead.
  ctx.inject(['commandUi'], (scope: ClientContext) => {
    scope.effect(() => scope.commandUi.decorate({
      name: 'feedback',
      available: () => true,
      ui: { kind: 'action', run: (session) => { feedbackUi.openSession(session.sessionId) } },
    }), 'ui-message-feedback: /feedback decoration')
  })
}
