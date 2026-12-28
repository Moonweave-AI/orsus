/**
 * The rename action: a `sidebar.workspaces.session.menu.item` row that raises
 * the rename request, and the `shell.overlay` dialog entry that answers it.
 * The dialog lives outside the row menu because the row unmounts with the
 * menu; the browser raises the same request from a title double-click.
 */
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import clsx from 'clsx'
import { useRef, useState } from 'react'
import { Button, IconEditOutlineRegular, MenuItemButton, Modal, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  RenameSessionInjected, SessionMenuItemProps, SessionRenameDialogInjected, SessionRenameDialogProps, SessionRenameTarget,
} from '../contract/slots.ts'
import css from '../rows/WorkspaceBrowser.module.css'
import headerCss from './SessionTitle.module.css'

type HeaderTitleProps = PropsRuntime<'conversation.session.header.title'> & PropsLocale<'workspace'>
  & InjectFace<Pick<SessionRenameDialogInjected, 'renameSession'>>

/**
 * Rename the current ordinary Session in its header; an archived Session is read-only and shows its plain name.
 * @param props - Current Session identity and name, Workspace snapshot, persistence callback, and locale.
 * @returns The title or its single-line editor.
 */
export function SessionHeaderTitle({ sessionId, displayTitle, useWorkspaces, renameSession, t }: HeaderTitleProps) {
  const archived = useWorkspaces(state => state.archivedSessionIds.includes(sessionId))
  const [draft, setDraft] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const cancelled = useRef(false)

  const finish = (value: string): void => {
    setDraft(undefined)
    const title = value.trim()
    if (cancelled.current || title === '' || title === displayTitle) return
    setSaving(true)
    void renameSession(sessionId, title).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : String(reason))
    }).finally(() => { setSaving(false) })
  }

  if (archived) {
    return <span className={clsx(headerCss.title, headerCss.fixed)}><span className={headerCss.name}>{displayTitle || t('session.untitled')}</span></span>
  }
  return (
    <span className={headerCss.host}>
      {draft === undefined ? (
        <button type="button" className={headerCss.title} title={displayTitle || t('session.untitled')}
          aria-label={t('rename.session.title')} disabled={saving}
          onClick={() => { cancelled.current = false; setError(undefined); setDraft(displayTitle) }}>
          <span className={headerCss.name}>{displayTitle || t('session.untitled')}</span>
          <span className={headerCss.pencil} data-title-pencil><IconEditOutlineRegular size={12} /></span>
        </button>
      ) : (
        <input className={headerCss.input} aria-label={t('field.sessionName')} autoFocus value={draft}
          onFocus={(event) => { event.currentTarget.select() }}
          onChange={(event) => { setDraft(event.currentTarget.value) }}
          onBlur={(event) => { finish(event.currentTarget.value) }}
          onKeyDown={(event) => {
            if (isComposingKey(event)) return
            if (event.key !== 'Escape' && event.key !== 'Enter') return
            event.preventDefault()
            event.stopPropagation()
            cancelled.current = event.key === 'Escape'
            event.currentTarget.blur()
          }} />
      )}
      {error !== undefined && <span className={headerCss.error} role="alert" title={error}>{t('rename.session.failed')}</span>}
    </span>
  )
}

/**
 * Menu row (order 200): ask for the rename dialog, seeded with the row's current title.
 * @param props - owner share, menu open state, and the rename share.
 * @returns the row.
 */
export function RenameSessionMenuItem({
  sessionId, displayTitle, useMenuOpenState, useShortcuts, requestSessionRename, t,
}: SessionMenuItemProps<RenameSessionInjected>) {
  const [, setMenuOpen] = useMenuOpenState()
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'session.rename'))
  return (
    <MenuItemButton
      shortcut={shortcut}
      icon={<IconEditOutlineRegular />}
      onSelect={() => {
        setMenuOpen(false)
        requestSessionRename(sessionId, displayTitle)
      }}
    >
      {t('rename')}
    </MenuItemButton>
  )
}

/**
 * The `shell.overlay` entry: nothing while no rename is requested, otherwise
 * one dialog per request (keyed by the Session, so a new request starts a
 * fresh draft). Sessions have no client-side name-conflict rule (the host
 * normalizes), and unlike Workspace rename an unchanged title is NOT
 * blocked. An unnamed Session starts with an empty draft and requires a name.
 * @param props - the request hook, its settlement, the rename hop, and the locale seat.
 * @returns the open dialog, or null.
 */
export function SessionRenameDialog({ useRenameRequest, settleSessionRename, renameSession, t }: SessionRenameDialogProps) {
  const request = useRenameRequest(pending => pending)
  if (request === null) return null
  return (
    <RenameForm
      key={request.sessionId}
      request={request}
      renameSession={renameSession}
      onSettle={settleSessionRename}
      t={t}
    />
  )
}

/**
 * The name field of a rename dialog. Its text is selected on focus, and Enter confirms unless it commits an IME composition.
 * @param props - Draft name, accessible label, whether a save runs, and the change and confirm callbacks.
 * @returns The input.
 */
export function RenameInput({ value, label, disabled, onChange, onConfirm }: {
  value: string
  label: string
  disabled: boolean
  onChange: (value: string) => void
  onConfirm: () => void
}) {
  const composingRef = useRef(false)
  return (
    <input
      className={css.renameInput}
      value={value}
      aria-label={label}
      data-modal-autofocus
      disabled={disabled}
      onFocus={(e) => { e.target.select() }}
      onChange={(e) => { onChange(e.target.value) }}
      onCompositionStart={() => { composingRef.current = true }}
      onCompositionEnd={() => { composingRef.current = false }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !composingRef.current && !isComposingKey(e)) {
          e.preventDefault()
          onConfirm()
        }
      }}
    />
  )
}

/** One request's dialog: the draft seeds from the request on mount; in-flight and error state die with it. */
function RenameForm({ request, renameSession, onSettle, t }: {
  request: SessionRenameTarget
  renameSession: SessionRenameDialogInjected['renameSession']
  onSettle: () => void
  t: SessionRenameDialogProps['t']
}) {
  const [draft, setDraft] = useState(request.currentTitle)
  const [renaming, setRenaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trimmed = draft.trim()
  const blocked = renaming || trimmed === ''
  const close = () => {
    if (renaming) return
    onSettle()
  }
  const confirm = () => {
    if (blocked) return
    setRenaming(true)
    setError(null)
    renameSession(request.sessionId, trimmed).then(() => {
      setRenaming(false)
      onSettle()
    }).catch((reason: unknown) => {
      setRenaming(false)
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('close')}
      title={t('rename.session.title')}
      footer={(
        <>
          <Button variant="ghost" disabled={renaming} onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" disabled={blocked} onClick={confirm}>{t('rename')}</Button>
        </>
      )}
    >
      <RenameInput
        value={draft} label={t('field.sessionName')} disabled={renaming}
        onChange={(value) => { setDraft(value); setError(null) }} onConfirm={confirm}
      />
      {error !== null && <div className={css.renameError} role="alert" title={error}>{t('rename.session.failed')}</div>}
    </Modal>
  )
}
