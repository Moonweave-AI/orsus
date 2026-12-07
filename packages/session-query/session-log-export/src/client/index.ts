/** Browser plugin owning Session export download state and its shared modal. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-commands/client'
import type {} from '@moonweaveai/cantilune-client-ui-conversation/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-session/client'
import type {} from '@moonweaveai/cantilune-client-ui-message-feedback/client'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { SessionLogDownloadController } from './controller.ts'
import {
  SessionLogDownloadHeaderAction, SessionLogDownloadMenuItems,
  type SessionLogDownloadHeaderInjected, type SessionLogDownloadMenuItemInjected,
} from './HeaderAction.tsx'
import { en, NS, zh, type SessionLogDownloadKey } from './locales.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    sessionLogDownload: SessionLogDownloadController
  }
}

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    'session-log-download': SessionLogDownloadKey
  }
}

export type { SessionLogDownloadEntry, SessionLogDownloadState } from './controller.ts'

export const inject = ['slots', 'locale']

/**
 * Provide the download controller and mount its modal into the Session Header.
 * @param ctx - browser context carrying slots and locale services.
 */
export function apply(ctx: ClientContext): void {
  const controller = new SessionLogDownloadController()
  ctx.provide('sessionLogDownload', controller)
  ctx.effect(() => async () => { await controller.dispose() }, 'session-log-download: browser download lifecycle')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'session-log-download: browser dictionaries')
  const feedbackAvailable = createSnapshotStore(false)
  ctx.inject(['feedbackUi'], (scope: ClientContext) => {
    scope.effect(() => {
      feedbackAvailable.set(true)
      return () => { feedbackAvailable.set(false) }
    }, 'session-log-download: feedback availability')
  })
  ctx.on('command/executed', (sessionId, commandName, result) => {
    if (commandName === 'export' && result.kind === 'success') void controller.download(sessionId)
  })
  const mergedInMenu = createSnapshotStore(false)
  const request = (sessionId: SessionId) => controller.download(sessionId)
  // The feedback plugin can unload between the menu render and this click.
  const openFeedback = (sessionId: SessionId) => { ctx.get('feedbackUi')?.openSession(sessionId) }
  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities',
    id: 'session-log-download',
    locale: NS,
    inject: (): SessionLogDownloadHeaderInjected => ({
      hooks: { sessionLogDownload: controller.store, feedbackAvailable, mergedInMenu },
      request,
      dismiss: (sessionId: SessionId) => { controller.dismiss(sessionId) },
      openFeedback,
    }),
  }, SessionLogDownloadHeaderAction))
  ctx.slots.inject('conversation.session.header.menu.item', () => {
    mergedInMenu.set(true)
    const dispose = ctx.slots.register({
      name: 'conversation.session.header.menu.item',
      id: 'session-log-download',
      order: 480,
      locale: NS,
      inject: (): SessionLogDownloadMenuItemInjected => ({
        hooks: { sessionLogDownload: controller.store, feedbackAvailable },
        request,
        openFeedback,
      }),
    }, SessionLogDownloadMenuItems)
    return () => {
      dispose()
      mergedInMenu.set(false)
    }
  })
}

export type { SessionLogDownloadDialogInjected, SessionLogDownloadDialogProps } from './Dialog.tsx'
export type { SessionLogDownloadMenuItemInjected, SessionLogDownloadMenuItemsProps } from './HeaderAction.tsx'
