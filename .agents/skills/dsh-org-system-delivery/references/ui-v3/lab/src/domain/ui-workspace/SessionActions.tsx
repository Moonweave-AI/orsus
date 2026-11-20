/**
 * Session management (D4): rename, pin, fork, archive / unarchive, delete. One hook feeds the conversation header
 * menu and the session browser rows. Lands in `ui-workspace` (RenameSession, ForkSession, PinSession, ArchiveSession).
 */
import { useState, type ReactNode } from 'react'
import { Button, Dialog, Field, IconArchive, IconEdit, IconPin, IconRestore, IconTrash, TextInput, confirm, toast } from '../../ds/index.ts'
import { IconBranch } from '../ui-conversation/icons.tsx'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { toastUndo } from '../../app/undo.ts'
import { actions, type Session } from '../../store/index.ts'
import { convActions } from '../../store/domains/conversation.ts'
import { reportError, useHasMethod } from '../../screens/conversation/model.ts'

export interface SessionAction { id: string; label: string; icon: ReactNode; danger?: boolean; disabled?: boolean; separatorBefore?: boolean; onSelect: () => void }

export function useSessionActions(session: Session | undefined): { items: SessionAction[]; dialog: ReactNode; rename: () => void } {
  const t = useT(); const lang = useLang()
  const canFork = useHasMethod('session.fork')
  const [renaming, setRenaming] = useState(false)
  if (!session) return { items: [], dialog: null, rename: () => undefined }
  const title = loc(session.title, lang)
  const run = async (fn: () => Promise<unknown>): Promise<void> => { try { await fn() } catch (e) { reportError(e) } }
  const archived = session.archivedAt != null
  const items: SessionAction[] = [
    { id: 'rename', label: t('conv.sess.rename'), icon: <IconEdit size={14} />, onSelect: () => { setRenaming(true) } },
    { id: 'pin', label: session.pinned ? t('conv.sess.unpin') : t('conv.sess.pin'), icon: <IconPin size={14} />, onSelect: () => { void run(async () => { await actions.session.pinSession(session.id, !session.pinned); toast({ title: session.pinned ? t('conv.sess.unpinned') : t('conv.sess.pinned'), tone: 'success' }) }) } },
    { id: 'fork', label: t('conv.fork'), icon: <IconBranch size={14} />, disabled: !canFork, onSelect: () => { void run(async () => { const f = await convActions.fork(session.id); navigate(ROUTES.session(f.id)); toast({ title: t('conv.sess.forked'), tone: 'success' }) }) } },
    archived
      ? { id: 'unarchive', label: t('conv.sess.unarchive'), icon: <IconRestore size={14} />, separatorBefore: true, onSelect: () => { void run(async () => { await actions.session.unarchiveSession(session.id); toast({ title: t('conv.sess.unarchived'), tone: 'success' }) }) } }
      : { id: 'archive', label: t('conv.sess.archive'), icon: <IconArchive size={14} />, separatorBefore: true, onSelect: () => { void run(async () => { const r = await actions.session.archiveSession(session.id); toastUndo(t('conv.sess.archived', { title }), r.undoToken) }) } },
    { id: 'delete', label: t('conv.sess.delete'), icon: <IconTrash size={14} />, danger: true, onSelect: () => { void confirm({ title: t('conv.sess.delete.title'), body: t('conv.sess.delete.body', { title }), confirmLabel: t('conv.sess.delete'), tone: 'danger', holdToConfirm: true }).then((ok) => { if (ok) void run(async () => { const r = await convActions.deleteSession(session.id); toastUndo(t('conv.sess.deleted', { title }), r.undoToken); if (location.hash.includes(session.id)) navigate(ROUTES.newSession) }) }) } },
  ]
  return { items, rename: () => { setRenaming(true) }, dialog: <RenameDialog open={renaming} session={session} onClose={() => { setRenaming(false) }} /> }
}

function RenameDialog({ open, session, onClose }: { open: boolean; session: Session; onClose: () => void }) {
  const t = useT(); const lang = useLang()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cur = loc(session.title, lang)
  const submit = async (): Promise<void> => {
    const v = value.trim()
    if (!v) { setError(t('conv.sess.rename.empty')); return }
    if (v.length > 80) { setError(t('conv.sess.rename.long')); return }
    setBusy(true)
    try { await actions.session.rename(session.id, v); toast({ title: t('conv.sess.renamed'), tone: 'success' }); onClose() } catch (e) { reportError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onClose={onClose} title={t('conv.sess.rename')} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>{t('conv.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void submit() }}>{t('conv.save')}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <Field label={t('conv.sess.rename.label')} error={error}>
          <TextInput autoFocus defaultValue={cur} onFocus={(e) => { setValue(cur); e.currentTarget.select() }} onChange={(e) => { setValue(e.target.value); setError('') }} />
        </Field>
      </form>
    </Dialog>
  )
}
