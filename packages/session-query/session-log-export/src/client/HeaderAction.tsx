import { useState } from 'react'
import type { ReactNode } from 'react'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import {
  Button, IconDownloadOutlineRegular, IconEllipsisOutlineRegular, IconPaperPlaneOutlineRegular, Menu, MenuItemButton,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SessionLogDownloadState } from './controller.ts'
import { SessionLogDownloadDialog, type SessionLogDownloadDialogProps } from './Dialog.tsx'
import type { SessionLogDownloadDialogInjected } from './Dialog.tsx'
import css from './HeaderAction.module.css'

/** Session download controls with observable feedback availability, menu-consolidation state, and a Session feedback action. */
export interface SessionLogDownloadHeaderInjected extends SessionLogDownloadDialogInjected {
  hooks: SessionLogDownloadDialogInjected['hooks'] & {
    feedbackAvailable: ObservableSnapshot<boolean>
    /** True while `sidebar.workspaces.session.menu.item` hosts these rows inside each Session row's menu. */
    mergedInMenu: ObservableSnapshot<boolean>
    /** True while `shell.overlay` mounts the shared root export dialog. */
    overlayMounted: ObservableSnapshot<boolean>
  }
  /**
   * Open the existing Session feedback draft without recording feedback; no-op after the feedback plugin unloads.
   * @param sessionId - Session whose feedback form to open.
   */
  openFeedback: (sessionId: SessionId) => void
}

/** Session download props plus the optional feedback action. */
export type SessionLogDownloadHeaderProps = SessionLogDownloadDialogProps & InjectFace<SessionLogDownloadHeaderInjected>

/** Injection face for the Session row menu items. */
export interface SessionLogDownloadMenuItemInjected {
  hooks: {
    sessionLogDownload: ObservableSnapshot<SessionLogDownloadState>
    feedbackAvailable: ObservableSnapshot<boolean>
  }
  /** Start downloading the Session log archive. */
  request: (sessionId: SessionId) => Promise<void>
  /** Open the existing Session feedback draft when available. */
  openFeedback: (sessionId: SessionId) => void
}

/** Props for {@link SessionLogDownloadMenuItems} inside a Session row's menu. */
export type SessionLogDownloadMenuItemsProps =
  PropsRuntime<'sidebar.workspaces.session.menu.item'>
  & PropsLocale<'session-log-download'>
  & InjectFace<SessionLogDownloadMenuItemInjected>

/**
 * Render Download and optional Feedback rows inside a Session row's menu.
 * @param props - Session runtime, menu open-state hook, download controller, and localized copy.
 * @returns menu items that dismiss the host menu and run export or feedback actions.
 */
export function SessionLogDownloadMenuItems({
  sessionId,
  useMenuOpenState,
  useSessionLogDownload,
  useFeedbackAvailable,
  request,
  openFeedback,
  t,
}: SessionLogDownloadMenuItemsProps): ReactNode {
  const [, setMenuOpen] = useMenuOpenState()
  const feedbackAvailable = useFeedbackAvailable(value => value)
  const entry = useSessionLogDownload(state => state.bySession[String(sessionId)])
  const busy = entry?.status === 'downloading'

  return (
    <>
      <MenuItemButton
        separatorBefore
        icon={<IconDownloadOutlineRegular />}
        disabled={busy}
        onSelect={() => {
          setMenuOpen(false)
          void request(sessionId)
        }}
      >
        {t('menu.download')}
      </MenuItemButton>
      {feedbackAvailable && (
        <MenuItemButton
          icon={<IconPaperPlaneOutlineRegular />}
          onSelect={() => {
            setMenuOpen(false)
            openFeedback(sessionId)
          }}
        >
          {t('menu.feedback')}
        </MenuItemButton>
      )}
    </>
  )
}

/**
 * Render the Session Header menu with download and optional feedback actions,
 * or only the download dialog when the Session row menu hosts the menu items.
 * @param props - Session runtime, download controller, consolidation state, and localized copy.
 * @returns the persistent Header action (standalone) and Session-scoped dialog when no root overlay hosts it.
 */
export function SessionLogDownloadHeaderAction(props: SessionLogDownloadHeaderProps): ReactNode {
  const {
    sessionId, useSessionLogDownload, useFeedbackAvailable, useMergedInMenu,
    useOverlayMounted, request, openFeedback, t,
  } = props
  const mergedInMenu = useMergedInMenu(value => value)
  const overlayMounted = useOverlayMounted(value => value)
  const feedbackAvailable = useFeedbackAvailable(value => value)
  const entry = useSessionLogDownload(state => state.bySession[String(sessionId)])
  const busy = entry?.status === 'downloading'
  const [open, setOpen] = useState(false)

  if (mergedInMenu) return overlayMounted ? null : <SessionLogDownloadDialog {...props} />

  return (
    <>
      <Menu
        open={open}
        align="end"
        dense
        onClose={() => { setOpen(false) }}
        items={[
          { id: 'download', label: t('menu.download'), icon: <IconDownloadOutlineRegular />, disabled: busy },
          ...feedbackAvailable ? [{ id: 'feedback', label: t('menu.feedback'), icon: <IconPaperPlaneOutlineRegular /> }] : [],
        ]}
        onSelect={(id) => {
          setOpen(false)
          if (id === 'feedback') openFeedback(sessionId)
          else void request(sessionId)
        }}
        anchor={(
          <Button
            size="sm"
            className={css.moreButton}
            aria-label={t('header.more')}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-busy={busy}
            onClick={() => { setOpen(value => !value) }}
          >
            <IconEllipsisOutlineRegular />
          </Button>
        )}
      />
      {!overlayMounted && <SessionLogDownloadDialog {...props} />}
    </>
  )
}
