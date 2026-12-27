/** Changes page of the Session summary: the file differences, the checkpoints, and the ways back to an earlier state. */
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Button, ConfirmDialog, EmptyState, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-experimental-client-ui-session-workbench/client'
import { isSpaceViewer, type KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { CheckpointEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import { checkpointFailure } from './checkpoint-failure.ts'
import { CheckpointList, checkpointTitle, openCheckpoints } from './CheckpointList.tsx'
import type { SessionContainer } from './container.ts'
import type { NS } from './locales.ts'
import type { SessionStart } from './revert-all.ts'
import { workSessionOf } from './SessionChrome.tsx'
import css from './Checkpoints.module.css'

/** Props of {@link SummaryChanges}. */
export type SummaryChangesProps =
  & PropsRuntime<'workbench.summary.changes'>
  & PropsLocale<typeof NS>
  & {
    readonly useWorkSessions: <T>(select: (view: KindView<SessionEntity>) => T) => T
    readonly useCheckpoints: <T>(select: (checkpoints: readonly CheckpointEntity[]) => T) => T
    readonly usePeople: <T>(select: (people: readonly PersonEntity[]) => T) => T
    readonly act: SessionContainer['act']
    /** The state before the Session's first turn. */
    readonly start: SessionStart
  }

/** Restore awaiting confirmation: one checkpoint, or the start of the Session. */
type Pending =
  | { readonly kind: 'checkpoint'; readonly checkpoint: CheckpointEntity }
  | { readonly kind: 'start' }

const NAMED_FILES = 3

/**
 * Render the difference and the checkpoints of a Session behind one switcher.
 * @param props - the Session, its difference, the workspace data and the restore commands.
 * @returns the page and any confirmation it opens.
 */
export function SummaryChanges(props: SummaryChangesProps): ReactNode {
  const { sessionId, editable, files, difference, matches, reload, act, start, t } = props
  const work = props.useWorkSessions(view => workSessionOf(view.items, sessionId))
  const people = props.usePeople(items => items)
  // A Session grant never covers restoring, so the viewer role alone refuses it.
  const mayRestore = editable && !isSpaceViewer(people)
  const checkpoints = openCheckpoints(props.useCheckpoints(items => items), work?.id ?? '', sessionId)
  const push = kit.useLabToast()
  const [page, setPage] = useState<'difference' | 'checkpoints'>('difference')
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  // A restore changes the answer without changing the list, so every restore asks again.
  const [restores, setRestores] = useState(0)
  const compare = useCallback(matches, [matches, restores])
  const nameOf = (person: string): string => people.find(({ id }) => id === person)?.name ?? person
  const agent = work === undefined ? t('agent') : nameOf(work.agent)
  const titleOf = (checkpoint: CheckpointEntity): string => checkpointTitle(checkpoint, t)

  const settled = (): void => {
    setBusy(false)
    setRestores(count => count + 1)
    reload()
  }
  // The Undo of a finished revert leaves the screen as soon as the person starts another restore.
  const undoNotice = useRef<AbortController>(undefined)
  const run = (task: () => Promise<void>): void => {
    undoNotice.current?.abort()
    setPending(null)
    setBusy(true)
    task().catch((error: unknown) => { push({ v: 'error', title: t('changesFailed'), ...(error instanceof Error ? { desc: error.message } : {}) }) }).finally(settled)
  }

  const askRevertAll = (): void => {
    setBusy(true)
    start.available(sessionId).then((available) => {
      if (available) {
        setPending({ kind: 'start' })
        return
      }
      // The start is kept only while the Host runs; the oldest checkpoint is the earliest state left after that.
      const oldest = checkpoints.findLast(checkpoint => checkpoint.snapshot !== undefined)
      if (oldest === undefined) push({ v: 'info', title: t('revertAllUnavailable'), desc: t('revertAllUnavailableHint') })
      else setPending({ kind: 'checkpoint', checkpoint: oldest })
    }, (error: unknown) => { push({ v: 'error', title: t('changesFailed'), ...(error instanceof Error ? { desc: error.message } : {}) }) }).finally(() => { setBusy(false) })
  }

  const restoreCheckpoint = (checkpoint: CheckpointEntity): void => {
    run(async () => {
      const result = await act('requestRevert', { checkpoint: checkpoint.id })
      if (result.ok) push({ v: 'success', title: t('restoredTo', { name: titleOf(checkpoint) }) })
      else push({ v: 'error', title: checkpointFailure('reason' in result ? result.reason : undefined, t) })
    })
  }

  const revertAll = (): void => {
    run(async () => {
      const failure = { explained: false }
      const result = await start.revert(sessionId, async () => {
        if (work === undefined) return true
        const saved = await act('createCheckpoint', { session: work.id, title: t('beforeRevertAll') })
        if (saved.ok) return true
        failure.explained = true
        push({ v: 'error', title: checkpointFailure('reason' in saved ? saved.reason : undefined, t) })
        return false
      })
      if (!result.ok) {
        if (failure.explained) return
        push(result.reason === 'no-start'
          ? { v: 'info', title: t('revertAllUnavailable'), desc: t('revertAllUnavailableHint') }
          : { v: 'error', title: t(result.reason === 'busy' ? 'checkpointRunning' : 'changesFailed'), ...result.detail === '' ? {} : { desc: result.detail } })
        return
      }
      const { undo } = result
      undoNotice.current = new AbortController()
      push({
        v: 'success', title: t('revertedAll'), action: t('undo'), signal: undoNotice.current.signal,
        onAction: () => {
          run(async () => {
            const undone = await undo()
            push(undone === 'done'
              ? { v: 'success', title: t('revertUndone') }
              : { v: 'error', title: t(undone === 'changed' ? 'revertUndoChanged' : 'changesFailed') })
          })
        },
      })
    })
  }

  const saveCheckpoint = (session: string): void => {
    run(async () => {
      const result = await act('createCheckpoint', { session })
      if (result.ok) push({ v: 'success', title: t('checkpointCreated') })
      else push({ v: 'error', title: checkpointFailure('reason' in result ? result.reason : undefined, t) })
    })
  }

  const added = files.reduce((total, file) => total + file.added, 0)
  const deleted = files.reduce((total, file) => total + file.deleted, 0)
  const paths = [...new Set(files.map(file => file.path))]
  const named = paths.slice(0, NAMED_FILES).join(t('listSeparator')) + (paths.length > NAMED_FILES ? t('listMore') : '')
  const revertButton = (variant: 'ghost' | 'secondary'): ReactNode => (
    <Button size="xs" variant={variant} disabled={!mayRestore || busy} onClick={askRevertAll}>{t('revertAll')}</Button>
  )
  const canRevert = files.length > 0
  return (
    <div data-summary-changes={page}>
      <div className={css.switcher}>
        <kit.Segmented value={page} onChange={setPage} aria-label={t('changesView')}
          items={[{ id: 'difference', label: t('changes') }, { id: 'checkpoints', label: t('checkpoints') }]} />
      </div>
      {page === 'difference'
        ? difference(canRevert ? revertButton('ghost') : null)
        : (
          <>
            {(checkpoints.length > 0 || canRevert) && (
              <div className={css.bar}>
                <span>{checkpoints.length === 1 ? t('checkpoints1') : t('checkpoints2', { count: checkpoints.length })}</span>
                {canRevert && revertButton('secondary')}
              </div>
            )}
            {checkpoints.length > 0
              ? (
                <CheckpointList checkpoints={checkpoints} nameOf={nameOf} viewer={!mayRestore || busy} matches={compare} t={t}
                  onRestore={(checkpoint) => { setPending({ kind: 'checkpoint', checkpoint }) }} />
              )
              : (
                <EmptyState
                  compact
                  illustration="history"
                  title={t('noCheckpoints')}
                  body={t('noCheckpointsBody')}
                  action={work === undefined || !mayRestore
                    ? undefined
                    : (
                      <Button size="md" variant="primary" disabled={busy} onClick={() => { saveCheckpoint(work.id) }}>
                        {t('createCheckpoint')}
                      </Button>
                    )}
                />
              )}
          </>
        )}
      {pending?.kind === 'checkpoint' && (
        <ConfirmDialog title={t('restoreTitle', { name: titleOf(pending.checkpoint) })} confirmLabel={t('restore')}
          cancelLabel={t('cancel')} closeLabel={t('close')} onClose={() => { setPending(null) }}
          onConfirm={() => { restoreCheckpoint(pending.checkpoint) }}>{t('restoreConsequence')}</ConfirmDialog>
      )}
      {pending?.kind === 'start' && (
        <ConfirmDialog title={t('revertAllTitle', { agent })} confirmLabel={t('revertChanges')}
          cancelLabel={t('cancel')} closeLabel={t('close')} onClose={() => { setPending(null) }} onConfirm={revertAll}>
          {t(work === undefined ? 'revertAllConsequenceUndo' : 'revertAllConsequence', {
            restored: t(paths.length === 1 ? 'revertsFile' : 'revertsFiles', { count: paths.length, files: named }), added, deleted, agent,
          })}
        </ConfirmDialog>
      )}
    </div>
  )
}
