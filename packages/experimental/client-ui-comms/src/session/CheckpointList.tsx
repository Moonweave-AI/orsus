/** Checkpoint list of the Session chrome: create a checkpoint, branch from one, and request a revert to one. */
import { useState, type ReactNode } from 'react'
import { IconBranchOutlineRegular, IconClockOutlineRegular, IconPlusOutlineRegular, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { CheckpointEntity } from '../kinds.ts'
import type { SessionTranslate } from './translate.ts'
import css from './SessionPanel.module.css'

/** Input of a create-checkpoint request; the Session id is added by the caller. */
export interface CheckpointRequest {
  /** Name the member gave the checkpoint. */
  readonly title?: string
  /** Create a branch instead of a checkpoint. */
  readonly branch?: boolean
  /** Checkpoint the branch starts from. */
  readonly from?: string
}

/** Props of {@link CheckpointList}. */
export interface CheckpointListProps {
  /** Checkpoints and branches of this Session. */
  readonly checkpoints: readonly CheckpointEntity[]
  /** Display name of the creator of a checkpoint, by person id. */
  readonly nameOf: (person: string) => string
  /** The viewer may not create, branch, or revert. */
  readonly viewer: boolean
  /** Translator of the Session chrome namespace. */
  readonly t: SessionTranslate
  /** Create a checkpoint or a branch. */
  readonly onCheckpoint: (request: CheckpointRequest) => void
  /** Ask to revert the files to the checkpoint with this id. */
  readonly onRevert: (id: string) => void
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
}

/**
 * Render the checkpoints, newest first, with their branches below. The newest checkpoint is current and cannot be reverted to.
 * @param props - checkpoints, creator names, copy, and the three request callbacks.
 * @returns the list region.
 */
export function CheckpointList({ checkpoints, nameOf, viewer, t, onCheckpoint, onRevert }: CheckpointListProps): ReactNode {
  const [title, setTitle] = useState('')
  const newest = (a: CheckpointEntity, b: CheckpointEntity): number => b.at - a.at
  const open = checkpoints.filter(({ kind, status }) => kind === 'checkpoint' && status === 'open').sort(newest)
  const branches = checkpoints.filter(({ kind }) => kind === 'branch').sort(newest)
  const count = open.length
  const create = (): void => {
    const name = title.trim()
    onCheckpoint(name === '' ? {} : { title: name })
    setTitle('')
  }
  return (
    <section className={css.checkpoints} aria-label={t('checkpoints')}>
      <div className={css.bar}>
        <span>{t('checkpoints2', { count })}</span>
      </div>
      <form className={css.create} onSubmit={(event) => { event.preventDefault(); create() }}>
        <input className={css.input} value={title} disabled={viewer} aria-label={t('checkpointName')}
          placeholder={t('nameOptional')} onChange={(event) => { setTitle(event.target.value) }} />
        <Button variant="secondary" size="xs" icon={<IconPlusOutlineRegular size={14} />} disabled={viewer} onClick={create}>{t('createCheckpoint')}</Button>
      </form>
      {viewer && <div className={css.note}>{t('viewersCannotCreateOrRestore')}</div>}
      {open.map((checkpoint, index) => {
        const name = checkpoint.title === '' ? t('unnamedCheckpoint') : checkpoint.title
        const by = nameOf(checkpoint.by)
        return (
          <div className={css.row} key={checkpoint.id} data-checkpoint={checkpoint.id}>
            <IconClockOutlineRegular size={14} />
            <span className={css.grow}>
              <span className={css.rowTitle}>{name}</span>
              <span className={css.caption}>{clock(checkpoint.at)} · {t('by', { by })}</span>
            </span>
            <Button size="xs" variant="ghost" icon={<IconBranchOutlineRegular size={14} />} disabled={viewer} aria-label={t('branchFrom', { name })}
              onClick={() => { onCheckpoint({ branch: true, from: checkpoint.id }) }}>{t('branch')}</Button>
            <Button size="xs" variant="ghost" disabled={viewer || index === 0} aria-label={t('revertTo', { name })}
              onClick={() => { onRevert(checkpoint.id) }}>{index === 0 ? t('current') : t('revert')}</Button>
          </div>
        )
      })}
      {branches.length > 0 && <div className={css.menuLabel}>{t('branches')}</div>}
      {branches.map(branch => (
        <div className={css.row} key={branch.id} data-branch={branch.id}>
          <IconBranchOutlineRegular size={14} />
          <span className={css.grow}>
            <span className={css.rowTitle}>{branch.title === '' ? t('unnamedBranch') : branch.title}</span>
            <span className={css.caption}>{clock(branch.at)}</span>
          </span>
        </div>
      ))}
    </section>
  )
}
