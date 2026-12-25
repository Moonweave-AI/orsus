import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { Button, Modal } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionLogDownloadEntry, SessionLogDownloadState } from './controller.ts'
import { NS } from './locales.ts'

/** Browser operations and state injected into the Session Header contribution. */
export interface SessionLogDownloadDialogInjected {
  hooks: { sessionLogDownload: ObservableSnapshot<SessionLogDownloadState> }
  request: (sessionId: SessionId) => Promise<void>
  dismiss: (sessionId: SessionId) => void
}

/** Browser state and dismissal injected into the root overlay contribution. */
export interface SessionLogDownloadOverlayInjected {
  hooks: { sessionLogDownload: ObservableSnapshot<SessionLogDownloadState> }
  dismiss: (sessionId: SessionId) => void
}

export type SessionLogDownloadDialogProps =
  PropsRuntime<'conversation.session.header.utilities'>
  & PropsLocale<typeof NS>
  & InjectFace<SessionLogDownloadDialogInjected>

/** Props for the root overlay export modal shared across all Sessions and panels. */
export type SessionLogDownloadOverlayProps =
  PropsRuntime<'shell.overlay'>
  & PropsLocale<typeof NS>
  & InjectFace<SessionLogDownloadOverlayInjected>

function renderDownloadModal(
  entry: SessionLogDownloadEntry | undefined,
  onClose: () => void,
  t: SessionLogDownloadDialogProps['t'],
) {
  const status = entry?.status
  const open = entry?.open === true
  const error = status === 'error' ? entry?.error || t('dialog.commandFailed') : null
  const title = status === 'downloading'
    ? t('dialog.preparingTitle')
    : status === 'success' ? t('dialog.successTitle') : t('dialog.errorTitle')
  const description = status === 'downloading'
    ? t('dialog.preparingDescription')
    : status === 'success' ? t('dialog.successDescription') : error ?? t('dialog.commandFailed')

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      closeLabel={t('dialog.close')}
      footer={<Button variant="primary" onClick={onClose}>{t('dialog.close')}</Button>}
    />
  )
}

/**
 * Modal shared by the Session Header download menu item and this browser's `/export` command.
 * @param props - Session runtime, bound controller state, actions, and localized copy.
 * @returns the modal portal contribution.
 */
export function SessionLogDownloadDialog({
  sessionId, useSessionLogDownload, dismiss, t,
}: SessionLogDownloadDialogProps) {
  const entry = useSessionLogDownload(state => state.bySession[String(sessionId)])
  return renderDownloadModal(entry, () => { dismiss(sessionId) }, t)
}

/**
 * Root-overlay export modal so downloading any Session from the sidebar opens
 * its dialog immediately even when another Session or non-Conversation panel is active.
 * @param props - root overlay runtime, controller state, dismiss action, and localized copy.
 * @returns the modal portal for whichever Session currently has an open export dialog.
 */
export function SessionLogDownloadOverlay({
  useSessionLogDownload, dismiss, t,
}: SessionLogDownloadOverlayProps) {
  const openSessionId = useSessionLogDownload(
    state => Object.keys(state.bySession).find(id => state.bySession[id]?.open === true),
  )
  const entry = useSessionLogDownload(
    state => openSessionId === undefined ? undefined : state.bySession[openSessionId],
  )
  if (openSessionId === undefined) return null
  return renderDownloadModal(entry, () => { dismiss(openSessionId as SessionId) }, t)
}
