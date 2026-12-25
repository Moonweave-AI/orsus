/** Browser plugin owning Session export download state and its shared modal. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-commands/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type {} from '@moonweaveai/orsus-client-ui-message-feedback/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { SessionLogDownloadController } from './controller.ts'
import { SessionLogDownloadOverlay, type SessionLogDownloadOverlayInjected } from './Dialog.tsx'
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

declare module '@moonweaveai/orsus-client-ui-slots' {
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
  const overlayMounted = createSnapshotStore(false)
  const request = (sessionId: SessionId) => controller.download(sessionId)
  const dismiss = (sessionId: SessionId) => { controller.dismiss(sessionId) }
  // The feedback plugin can unload between the menu render and this click.
  const openFeedback = (sessionId: SessionId) => { ctx.get('feedbackUi')?.openSession(sessionId) }
  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities',
    id: 'session-log-download',
    locale: NS,
    inject: (): SessionLogDownloadHeaderInjected => ({
      hooks: { sessionLogDownload: controller.store, feedbackAvailable, mergedInMenu, overlayMounted },
      request,
      dismiss,
      openFeedback,
    }),
  }, SessionLogDownloadHeaderAction))
  ctx.slots.inject('shell.overlay', () => {
    overlayMounted.set(true)
    const dispose = ctx.slots.register({
      name: 'shell.overlay',
      id: 'session-log-download.overlay',
      locale: NS,
      inject: (): SessionLogDownloadOverlayInjected => ({
        hooks: { sessionLogDownload: controller.store },
        dismiss,
      }),
    }, SessionLogDownloadOverlay)
    return () => {
      dispose()
      overlayMounted.set(false)
    }
  })
  ctx.slots.inject('sidebar.workspaces.session.menu.item', () => {
    mergedInMenu.set(true)
    const dispose = ctx.slots.register({
      name: 'sidebar.workspaces.session.menu.item',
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

export type {
  SessionLogDownloadDialogInjected, SessionLogDownloadDialogProps,
  SessionLogDownloadOverlayInjected, SessionLogDownloadOverlayProps,
} from './Dialog.tsx'
export type { SessionLogDownloadMenuItemInjected, SessionLogDownloadMenuItemsProps } from './HeaderAction.tsx'
