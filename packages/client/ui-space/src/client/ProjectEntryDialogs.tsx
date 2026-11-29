/** Rename, move and delete dialogs for one entry of a linked project folder. */
import { useId, useState } from 'react'
import { Button, Input, Modal } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceActions } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { ProjectEntryOutcome } from './project-store.ts'
import css from './SpaceFilesPage.module.css'

/** Entry a dialog acts on. */
export interface ProjectEntryTarget {
  readonly mountId: string | null
  readonly relativePath: string
  readonly kind: 'file' | 'directory'
}

type Failure = Exclude<ProjectEntryOutcome['status'], 'done'>

/**
 * Edit the full relative path of an entry; changing only its last segment renames it and changing the folder part moves it.
 * @param props - the entry, project commands and copy.
 * @returns the open dialog; it closes after the Host reports `done`.
 */
export function RenameProjectEntry({ target, actions, t, onClose }: {
  readonly target: ProjectEntryTarget
  readonly actions: Pick<SpaceActions, 'renameProjectEntry'>
  readonly t: SpaceTranslate
  readonly onClose: () => void
}) {
  const formId = useId()
  const [path, setPath] = useState(target.relativePath)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const next = path.trim()
  const submit = async (): Promise<void> => {
    if (next === '' || next === target.relativePath || busy) return
    setBusy(true)
    setFailure(null)
    const outcome = await actions.renameProjectEntry(target.mountId, target.relativePath, next)
    setBusy(false)
    if (outcome.status === 'done') onClose()
    else setFailure(outcome.status)
  }
  const name = target.relativePath.split('/').at(-1) ?? target.relativePath
  return <Modal open title={t('files.renameTitle', { name })} closeLabel={t('confirm.cancel')} onClose={() => { if (!busy) onClose() }}
    className={css.dialog as string} footer={<>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('confirm.cancel')}</Button>
      <Button size="sm" variant="primary" type="submit" form={formId} disabled={busy || next === '' || next === target.relativePath}>
        {t(busy ? 'files.renaming' : 'files.renameConfirm')}</Button>
    </>}>
    <form id={formId} className={css.form} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <label>{t('files.renamePath')}
        <Input data-modal-autofocus value={path} disabled={busy} spellCheck={false} aria-describedby={`${formId}:hint`}
          onChange={(event) => { setPath(event.target.value); setFailure(null) }} /></label>
      <p id={`${formId}:hint`} className={css.hint}>{t('files.renameHint')}</p>
      {failure === null ? null : <p role="alert" className={css.error}>{t(`files.entry.${failure}`)}</p>}
    </form>
  </Modal>
}

/**
 * Confirm moving an entry to the host's trash.
 * @param props - the entry, project commands and copy.
 * @returns the open dialog; it closes after the Host reports `done`.
 */
export function DeleteProjectEntry({ target, actions, t, onClose }: {
  readonly target: ProjectEntryTarget
  readonly actions: Pick<SpaceActions, 'deleteProjectEntry'>
  readonly t: SpaceTranslate
  readonly onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const submit = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setFailure(null)
    const outcome = await actions.deleteProjectEntry(target.mountId, target.relativePath)
    setBusy(false)
    if (outcome.status === 'done') onClose()
    else setFailure(outcome.status)
  }
  const name = target.relativePath.split('/').at(-1) ?? target.relativePath
  return <Modal open title={t('files.deleteTitle', { name })} closeLabel={t('confirm.cancel')} onClose={() => { if (!busy) onClose() }}
    className={css.dialog as string} footer={<>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('confirm.cancel')}</Button>
      <Button size="sm" variant="primary" disabled={busy} onClick={() => { void submit() }}>
        {t(busy ? 'files.deleting' : 'files.deleteConfirm')}</Button>
    </>}>
    <div className={css.form}>
      <p className={css.hint}>{t(target.kind === 'directory' ? 'files.deleteDirectory' : 'files.deleteFile')}</p>
      {failure === null ? null : <p role="alert" className={css.error}>{t(`files.entry.${failure}`)}</p>}
    </div>
  </Modal>
}
