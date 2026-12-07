/** Destructive Session management from the common Session action menu. */
import { useRef, useState } from 'react'
import type { SessionActivity } from '@moonweaveai/cantilune-api-workspace-controller/client'
import {
  Button, Checkbox, HoldToConfirm, IconTrashOutlineRegular, MenuItemButton, Modal,
} from '@moonweaveai/cantilune-client-ui-primitives'
import type { HostObservable, PropsHooks, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type { ArchiveSessionInjected, SessionMenuItemProps, SessionRowOwnerProps } from '../contract/slots.ts'
import { activityLine } from './ArchiveSession.tsx'
import css from '../rows/WorkspaceBrowser.module.css'

/** Identity and the latest known running state for a deletion request. */
export interface DeleteSessionRequest extends SessionRowOwnerProps {
  readonly running: boolean
}

/** Root-owned confirmation state and Host delete operation. */
export interface DeleteSessionDialogInjected {
  hooks: { deleteSessionRequest: HostObservable<DeleteSessionRequest | null> }
  dismissDeleteSession: () => void
  deleteSession: (request: DeleteSessionRequest, stopActivity: boolean) => Promise<readonly SessionActivity[] | undefined>
}

/** Archive membership and the action opening a delete confirmation. */
export interface DeleteSessionMenuInjected {
  hooks: ArchiveSessionInjected['hooks']
  request: (row: SessionRowOwnerProps) => void
}

/** Open the frame-wide confirmation without changing the selected Session.
 * @param props - selected row, menu state, locale, and confirmation opener.
 * @returns Session delete menu item.
 */
export function DeleteSessionMenuItem({
  sessionId, displayTitle, t, useMenuOpenState, useArchived, request,
}: SessionMenuItemProps<DeleteSessionMenuInjected>) {
  const [, setMenuOpen] = useMenuOpenState()
  const archived = useArchived(set => set.has(sessionId))
  if (archived) return null
  return (
    <MenuItemButton danger separatorBefore icon={<IconTrashOutlineRegular size={14} />} onSelect={() => {
      setMenuOpen(false)
      request({ sessionId, displayTitle })
    }}>
      {t('menu.deleteSession')}
    </MenuItemButton>
  )
}

type DialogProps = PropsRuntime<'shell.overlay'> & PropsLocale<'workspace'>
  & Omit<DeleteSessionDialogInjected, 'hooks'> & PropsHooks<DeleteSessionDialogInjected['hooks']>

/** Keep confirmation mounted while the requesting menu or Session disappears.
 * @param props - request source, operation callbacks, and locale.
 * @returns Confirmation with a keyboard-accessible hold action, or null.
 */
export function DeleteSessionDialog({ useDeleteSessionRequest, ...props }: DialogProps) {
  const request = useDeleteSessionRequest(value => value)
  if (request === null) return null
  return <DeleteSessionForm key={request.sessionId} {...props} request={request} />
}

function DeleteSessionForm({ request, t, dismissDeleteSession, deleteSession }: Omit<DialogProps, 'useDeleteSessionRequest'> & {
  request: DeleteSessionRequest
}) {
  const [activity, setActivity] = useState<readonly SessionActivity[]>()
  const [stopActivity, setStopActivity] = useState(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)
  const confirm = async (): Promise<void> => {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    setFailed(false)
    try {
      const active = await deleteSession(request, stopActivity)
      if (active === undefined) dismissDeleteSession()
      else setActivity(active)
    } catch {
      setFailed(true)
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }
  const close = (): void => { if (!inFlight.current) dismissDeleteSession() }
  return (
    <Modal open onClose={close} closeLabel={t('close')}
      title={t('delete.session.title')}
      description={t('delete.session.description', { title: request.displayTitle || t('session.untitled') })}
      footer={(
        <>
          <Button variant="outline" disabled={pending} onClick={close}>{t('cancel')}</Button>
          <HoldToConfirm label={t(stopActivity ? 'delete.session.holdStop' : 'delete.session.hold')}
            disabled={pending}
            onConfirm={() => { void confirm() }} />
        </>
      )}
    >
      {activity !== undefined && <ul className={css.archiveActivity} aria-label={t('archive.confirm.activity')}>
        {activity.map((entry, index) => <li key={`${entry.kind}-${index}`}>{activityLine(entry, t)}</li>)}
      </ul>}
      {(request.running || activity !== undefined) && <Checkbox checked={stopActivity} disabled={pending}
        label={t('delete.session.stop')} onChange={setStopActivity} />}
      {pending && <div className={css.deleteStatus} role="status">{t('delete.session.pending')}</div>}
      {failed && <div className={css.renameError} role="alert">{t('delete.session.failed')}</div>}
    </Modal>
  )
}
