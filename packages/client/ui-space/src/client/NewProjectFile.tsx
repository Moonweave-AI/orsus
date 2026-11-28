/** Name a new file in a linked folder and report exactly what the Host did with the request. */
import { useId, useState } from 'react'
import { Button, Input, Modal } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceActions } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { ProjectCreateOutcome } from './project-store.ts'
import css from './SpaceFilesPage.module.css'

type Failure = Exclude<ProjectCreateOutcome['status'], 'created'>

/**
 * Ask for a folder and relative path, create the file and open it.
 * The caller remounts this dialog when the reader or Space changes.
 * @param props - writable folders, the initially selected folder, commands and copy.
 * @returns the open dialog.
 */
export function NewProjectFile({ folders, initialFolder, actions, t, onClose }: {
  readonly folders: readonly { readonly id: string; readonly label: string }[]
  readonly initialFolder: string
  readonly actions: Pick<SpaceActions, 'createProjectFile' | 'openProjectFile'>
  readonly t: SpaceTranslate
  readonly onClose: () => void
}) {
  const formId = useId()
  const [folder, setFolder] = useState(initialFolder)
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ status: Failure; folder: string; path: string } | null>(null)
  const submit = async (): Promise<void> => {
    const relativePath = path.trim()
    if (relativePath === '' || busy) return
    setBusy(true)
    setFailure(null)
    // Markdown starts with a heading; other formats stay empty so the new file is valid for its type.
    const title = relativePath.split('/').at(-1)?.replace(/\.(?:md|markdown)$/iu, '')
    const text = /\.(?:md|markdown)$/iu.test(relativePath) ? `# ${title}\n` : ''
    const outcome = await actions.createProjectFile(folder, relativePath, text)
    setBusy(false)
    if (outcome.status === 'created') onClose()
    else setFailure({ status: outcome.status, folder, path: relativePath })
  }
  return <Modal open title={t('files.new')} closeLabel={t('confirm.cancel')} onClose={() => { if (!busy) onClose() }}
    className={css.dialog as string} footer={<>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('confirm.cancel')}</Button>
      <Button size="sm" variant="primary" type="submit" form={formId} disabled={busy || path.trim() === ''}>
        {t(busy ? 'files.newCreating' : 'files.newCreate')}</Button>
    </>}>
    <form id={formId} className={css.form} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      {folders.length < 2 ? null : <label>{t('files.newFolder')}
        <select value={folder} disabled={busy} onChange={(event) => { setFolder(event.target.value); setFailure(null) }}>
          {folders.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>}
      <label>{t('files.newPath')}
        <Input data-modal-autofocus value={path} disabled={busy} spellCheck={false} aria-describedby={`${formId}:hint`}
          placeholder={t('files.newPathExample')} onChange={(event) => { setPath(event.target.value); setFailure(null) }} /></label>
      <p id={`${formId}:hint`} className={css.hint}>{t('files.newPathHint')}</p>
      {failure === null ? null : <p role="alert" className={css.error}>{t(`files.create.${failure.status}`)}</p>}
      {failure?.status !== 'exists' ? null : <Button size="sm" variant="outline" onClick={() => {
        void actions.openProjectFile(failure.folder, failure.path)
        onClose()
      }}>{t('files.newOpenExisting')}</Button>}
    </form>
  </Modal>
}
