/** Checkpoints of a Session, newest first: which one the files equal now, and a restore command for the others. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, IconHistoryOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { CheckpointEntity } from '../kinds.ts'
import { checkpointFailure } from './checkpoint-failure.ts'
import type { SessionTranslate } from './translate.ts'
import css from './Checkpoints.module.css'

/** Props of {@link CheckpointList}. */
export interface CheckpointListProps {
  /** Open checkpoints of this Session, newest first. */
  readonly checkpoints: readonly CheckpointEntity[]
  /** Display name of the creator of a checkpoint, by person id. */
  readonly nameOf: (person: string) => string
  /** The viewer may not restore. */
  readonly viewer: boolean
  /** Ask the Host whether the workspace files equal a snapshot. */
  readonly matches: (snapshot: string) => Promise<boolean>
  /** Translator of the Session chrome namespace. */
  readonly t: SessionTranslate
  /** Ask to restore the files of a checkpoint. */
  readonly onRestore: (checkpoint: CheckpointEntity) => void
}

/**
 * Name a checkpoint for the list, the dialogs and the notices.
 * @param checkpoint - checkpoint record.
 * @param t - translator of the Session chrome namespace.
 * @returns its own title, or for a checkpoint kept by a restore, what was restored.
 */
export function checkpointTitle(checkpoint: CheckpointEntity, t: SessionTranslate): string {
  const unnamed = t(checkpoint.auto === true || checkpoint.ofStart === true ? 'startCheckpoint' : 'unnamedCheckpoint')
  const name = checkpoint.title === '' ? unnamed : checkpoint.title
  if (checkpoint.replacedBy === undefined) return name
  return t(checkpoint.replacedBy === 'revert' ? 'beforeRestoring' : 'beforeUndoing', { name })
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
}

/** The line under a checkpoint: who saved it, that it holds no files, or why the start was not saved. */
function caption(checkpoint: CheckpointEntity, nameOf: (person: string) => string, t: SessionTranslate): string {
  const { failure } = checkpoint
  if (failure !== undefined && failure.code !== 'saving') {
    const reason = checkpointFailure({ key: `checkpoint.${failure.code}`, params: { detail: failure.detail } }, t)
    return t('checkpointNotSaved', { reason })
  }
  if (checkpoint.auto === true && checkpoint.snapshot !== undefined) return t('checkpointAutomatic')
  return checkpoint.snapshot === undefined ? t('checkpointWithoutFiles') : t('by', { by: nameOf(checkpoint.by) })
}

/**
 * Keep the restorable checkpoints of one Session.
 * @param checkpoints - checkpoints and branches of all Sessions.
 * @param session - work Session id.
 * @param productSession - product Session, whose start checkpoint is listed even without a work Session.
 * @returns its open checkpoints, newest first.
 */
export function openCheckpoints(
  checkpoints: readonly CheckpointEntity[], session: string, productSession?: string,
): readonly CheckpointEntity[] {
  return checkpoints
    .filter(checkpoint => (checkpoint.session === session || checkpoint.session === productSession)
      && checkpoint.kind === 'checkpoint' && checkpoint.status === 'open')
    .sort((a, b) => b.at - a.at)
}

/**
 * Render the checkpoints. Restoring the newest one is offered only when the files differ from it.
 * @param props - checkpoints, creator names, the file comparison, copy and the restore command.
 * @returns the rows.
 */
export function CheckpointList({ checkpoints, nameOf, viewer, matches, t, onRestore }: CheckpointListProps): ReactNode {
  const newest = checkpoints[0]?.snapshot
  const [compared, setCompared] = useState<{ readonly snapshot: string; readonly current: boolean }>()
  useEffect(() => {
    if (newest === undefined) return
    let stale = false
    const settle = (current: boolean): void => { if (!stale) setCompared({ snapshot: newest, current }) }
    // When the files cannot be compared, restoring stays available and reports its own failure.
    matches(newest).then(settle, () => { settle(false) })
    return () => { stale = true }
  }, [newest, matches])
  const known = compared?.snapshot === newest
  const current = known && compared?.current === true
  return (
    <div className={css.list}>
      {viewer && <div className={css.note}>{t('viewersCannotRestore')}</div>}
      {checkpoints.map((checkpoint, index) => {
        const name = checkpointTitle(checkpoint, t)
        const isCurrent = index === 0 && current
        // Until the files are compared, the newest checkpoint can be the state the folder already has.
        const comparing = index === 0 && !known
        return (
          <div className={css.row} key={checkpoint.id} data-checkpoint={checkpoint.id}>
            <IconHistoryOutlineRegular size={14} aria-hidden="true" />
            <span className={css.text}>
              <span className={css.title}>{name}</span>
              <span className={css.caption}>
                {clock(checkpoint.at)} · {caption(checkpoint, nameOf, t)}
              </span>
            </span>
            {checkpoint.snapshot !== undefined && (
              <Button size="xs" variant="ghost" disabled={viewer || isCurrent || comparing}
                aria-label={isCurrent ? t('current') : t('restoreNamed', { name })}
                onClick={() => { onRestore(checkpoint) }}>{t(isCurrent ? 'current' : 'restore')}</Button>
            )}
          </div>
        )
      })}
    </div>
  )
}
