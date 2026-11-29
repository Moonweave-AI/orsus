/** Compare view of the Files workbench: the saved file against the draft, or against another open text file. */
import { useId, useMemo, useState } from 'react'
import { Button, Modal } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import { diffLines } from './project-diff.ts'
import type { ProjectTab } from './project.ts'
import css from './SpaceProjectWorkbench.module.css'

const SAVED = ''

/** Text of an open text file as the editor shows it, or `null` for a file without text. */
function textOf(tab: ProjectTab): string | null {
  return tab.body.kind === 'text' ? tab.draft ?? tab.body.text : null
}

/**
 * Show a line diff. The left side is the saved file or another open text file; the right side is this file as edited.
 * @param props - the file, the other open files, copy and the close command.
 * @returns the compare dialog.
 */
export function ProjectCompare({ tab, others, t, onClose }: {
  readonly tab: ProjectTab
  /** Other open files, keyed by workbench tab key. */
  readonly others: Readonly<Record<string, ProjectTab>>
  readonly t: SpaceTranslate
  readonly onClose: () => void
}) {
  const id = useId()
  const hasDraft = tab.draft !== null
  const candidates = Object.entries(others).filter(([, other]) => other !== tab && textOf(other) !== null)
  const [against, setAgainst] = useState(hasDraft ? SAVED : candidates[0]?.[0] ?? SAVED)
  const saved = tab.body.kind === 'text' ? tab.body.text : ''
  const left = against === SAVED ? saved : textOf(others[against] as ProjectTab) ?? ''
  const right = textOf(tab) ?? ''
  const lines = useMemo(() => diffLines(left, right), [left, right])
  const changed = lines?.some(line => line.kind !== 'same') === true
  return <Modal open title={t('files.compare.title', { name: tab.relativePath.slice(tab.relativePath.lastIndexOf('/') + 1) })}
    closeLabel={t('confirm.cancel')} onClose={onClose} className={css.compareModal ?? ''}
    footer={<Button size="sm" variant="ghost" onClick={onClose}>{t('files.compare.close')}</Button>}>
    <label htmlFor={id}>{t('files.compare.against')}</label>
    <select id={id} value={against} onChange={(event) => { setAgainst(event.target.value) }}>
      {hasDraft || candidates.length === 0 ? <option value={SAVED}>{t('files.compare.saved')}</option> : null}
      {candidates.map(([key, other]) => <option key={key} value={key}>{other.relativePath}</option>)}
    </select>
    {lines === null ? <p role="alert" className={css.error}>{t('files.compare.tooLarge')}</p>
      : !changed ? <p role="status">{t('files.compare.same')}</p>
        : <pre className={css.diff} aria-label={t('files.compare.diff')}>{lines.map((line, index) => <div
          key={index} data-kind={line.kind}><span aria-hidden="true">{line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}</span>
          <span>{line.text}</span></div>)}</pre>}
  </Modal>
}
