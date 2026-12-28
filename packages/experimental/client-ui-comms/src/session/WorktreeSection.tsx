/** Worktree rows of the branch menu, the dialogs they open, and the header label of a Session that works in one. */
import { redactCause } from '../messages/failure.ts'
import { useEffect, useState, type ReactNode } from 'react'
import { ErrorBar,
  Button, ConfirmDialog, Dialog, IconBranchOutlineMedium, kit, QuietField, Select,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { NS, CommsSessionKey } from './locales.ts'
import type { SessionTranslate } from './translate.ts'
import type { WorktreeAction, WorktreeResult, WorktreeState } from './worktrees.ts'
import css from './SessionPanel.module.css'

const FAILURES: Readonly<Record<string, CommsSessionKey>> = {
  'environment': 'worktreeEnvironment',
  'no-workspace': 'checkpointNoWorkspace',
  'session-running': 'checkpointRunning',
  'not-a-work-tree': 'worktreeNotRepository',
  'invalid-name': 'worktreeInvalidName',
  'branch-exists': 'worktreeBranchExists',
  'branch-missing': 'worktreeBranchMissing',
  'branch-checked-out': 'worktreeCheckedOut',
  'folder-exists': 'worktreeFolderExists',
  'outside-project': 'worktreeOutsideProject',
  'uncommitted': 'worktreeUncommitted',
  'detached-commits': 'worktreeDetached',
  'in-use': 'worktreeInUse',
  'git-failed': 'worktreeGitFailed',
  'carry-failed': 'worktreeCarryFailed',
}

/**
 * Explain why a worktree was not opened or removed.
 * @param result - refused answer of the Host.
 * @param t - translator of the Session chrome namespace.
 * @returns the sentence to show.
 */
export function worktreeFailure(result: Extract<WorktreeResult, { ok: false }>, t: SessionTranslate): string {
  const sentence = t(FAILURES[result.code] ?? 'actionFailed', { detail: result.detail })
  if (result.code !== 'git-failed' && result.code !== 'carry-failed') return sentence
  const git = redactCause(result.detail)
  return git === '' ? sentence : `${sentence}\n${t('gitSaid', { detail: git })}`
}

/** Dialog the worktree rows ask the composer footer to show. */
export type WorktreeDialog =
  | { readonly kind: 'open' }
  | { readonly kind: 'confirm'; readonly unpushed: number; readonly ignored: readonly string[] }

/**
 * Worktree rows of the branch menu. A Session whose Host reports no worktree support renders nothing.
 * @param props - the Host's state, whether a turn runs, copy and the commands.
 * @returns the rows.
 */
export function WorktreeRows({ state, busy, t, onOpen, onLeave, onRemove }: {
  readonly state: WorktreeState | undefined
  readonly busy: boolean
  readonly t: SessionTranslate
  readonly onOpen: () => void
  readonly onLeave: () => void
  readonly onRemove: () => void
}): ReactNode {
  if (state?.ok !== true) return null
  const action = (label: CommsSessionKey, run: () => void): ReactNode => (
    <div className={css.branchAction}>
      <button type="button" className={css.branchActionBtn} disabled={busy} onClick={run}>
        <IconBranchOutlineMedium size={14} aria-hidden="true" />
        <span>{t(label)}</span>
      </button>
    </div>
  )
  return (
    <>
      <div className={css.sep} />
      {state.current !== undefined && <div className={css.menuLabel} title={state.current.path}>
        {t('worktreeCurrent', { branch: state.current.branch })}
      </div>}
      {action('worktreeOpen', onOpen)}
      {state.current !== undefined && action('worktreeLeave', onLeave)}
      {state.current !== undefined && action('worktreeRemove', onRemove)}
    </>
  )
}

/** Form that names a new branch, or picks an existing one, to open in its own worktree. */
function OpenForm({ branches, t, run, onClose }: {
  readonly branches: readonly { readonly name: string; readonly checkedOutElsewhere?: boolean }[]
  readonly t: SessionTranslate
  readonly run: (action: WorktreeAction) => Promise<WorktreeResult>
  readonly onClose: () => void
}): ReactNode {
  const [mode, setMode] = useState<'new' | 'existing'>('new')
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const branch = mode === 'new' ? name.trim() : picked ?? ''
  const submit = (): void => {
    setBusy(true)
    setError('')
    void run({ action: 'open', branch, create: mode === 'new' }).then((result) => {
      setBusy(false)
      if (result.ok) onClose()
      else setError(worktreeFailure(result, t))
    })
  }
  return (
    <Dialog title={t('worktreeOpen')} description={t('worktreeHint')} size="sm" closeLabel={t('close')}
      onClose={onClose} onSubmit={submit}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={branch === '' || busy} onClick={submit}>{t('worktreeConfirmOpen')}</Button>
        </>
      )}>
      <div className={css.worktreeForm}>
        <kit.Segmented<'new' | 'existing'> value={mode} aria-label={t('worktreeBranchKind')}
          onChange={(value) => { setMode(value); setError('') }}
          items={[{ id: 'new', label: t('worktreeNewBranch') }, { id: 'existing', label: t('worktreeExistingBranch') }]} />
        {mode === 'new'
          ? <QuietField value={name} onChange={setName} label={t('worktreeBranchName')} placeholder={t('worktreeBranchName')} />
          : <Select value={picked} onChange={setPicked} ariaLabel={t('worktreeBranchName')} placeholder={t('worktreeChooseBranch')}
            options={branches.map(row => ({ id: row.name, label: row.name, disabled: row.checkedOutElsewhere === true }))} />}
        {error !== '' && <ErrorBar onDismiss={() => { setError('') }}>{error}</ErrorBar>}
      </div>
    </Dialog>
  )
}

/**
 * The dialog the worktree rows opened.
 * @param props - which dialog, the Host's state, copy, the command and closing.
 * @returns the dialog, or nothing.
 */
export function WorktreeDialogs({ dialog, state, t, run, remove, onClose }: {
  readonly dialog: WorktreeDialog | undefined
  readonly state: WorktreeState | undefined
  readonly t: SessionTranslate
  readonly run: (action: WorktreeAction) => Promise<WorktreeResult>
  /** Remove the worktree after the member accepted what it loses. */
  readonly remove: (confirm: boolean) => void
  readonly onClose: () => void
}): ReactNode {
  if (dialog === undefined) return null
  if (dialog.kind === 'open') {
    return <OpenForm branches={state?.ok === true ? state.branches : []} t={t} run={run} onClose={onClose} />
  }
  return (
    <ConfirmDialog title={t('worktreeRemoveTitle')} confirmLabel={t('worktreeRemove')} cancelLabel={t('cancel')}
      closeLabel={t('close')} onClose={onClose} onConfirm={() => { onClose(); remove(true) }}>
      {dialog.unpushed > 0 && <p>{t('worktreeUnpushed', { count: dialog.unpushed })}</p>}
      {dialog.ignored.length > 0 && <p>{t('worktreeIgnored', { files: dialog.ignored.join(', ') })}</p>}
    </ConfirmDialog>
  )
}

/** Props of {@link WorktreeHeaderStatus}. */
export type WorktreeHeaderStatusProps =
  & PropsRuntime<'conversation.session.header.status'>
  & PropsLocale<typeof NS>
  & {
    readonly useWorktrees: <T>(select: (states: ReadonlyMap<string, WorktreeState>) => T) => T
    readonly refreshWorktree: (sessionId: string) => void
  }

/**
 * Name the worktree branch in the Session header.
 * @param props - the Session, the worktree states and copy.
 * @returns the label, or nothing in the project folder.
 */
export function WorktreeHeaderStatus({ sessionId, useWorktrees, refreshWorktree, t }: WorktreeHeaderStatusProps): ReactNode {
  const state = useWorktrees(states => states.get(sessionId))
  useEffect(() => { refreshWorktree(sessionId) }, [sessionId, refreshWorktree])
  if (state?.ok !== true || state.current === undefined) return null
  return (
    <span className={css.worktreeStatus} title={state.current.path} data-session-worktree>
      <IconBranchOutlineMedium size={14} aria-hidden="true" />
      <span className={css.branchLabel}>{t('worktreeCurrent', { branch: state.current.branch })}</span>
    </span>
  )
}
