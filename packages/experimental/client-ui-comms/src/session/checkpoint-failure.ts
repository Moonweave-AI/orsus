/** Copy of the reasons the Host gives for not saving or restoring the files of a checkpoint. */
import { redactCause } from '../messages/failure.ts'
import type { CommsSessionKey } from './locales.ts'
import type { SessionTranslate } from './translate.ts'

/** Reason of a refused workspace action. */
export interface ActionReason {
  readonly key?: string
  readonly params?: Readonly<Record<string, unknown>>
}

const COPY: Readonly<Record<string, CommsSessionKey>> = {
  'checkpoint.snapshots-unavailable': 'checkpointUnavailable',
  'checkpoint.no-workspace': 'checkpointNoWorkspace',
  'checkpoint.environment': 'checkpointEnvironment',
  'checkpoint.not-a-git-repository': 'checkpointNotGit',
  'checkpoint.ignored-workspace': 'checkpointIgnored',
  'checkpoint.git-failed': 'checkpointGitFailed',
  'checkpoint.snapshot-not-found': 'checkpointGone',
  'checkpoint.no-snapshot': 'checkpointGone',
  'checkpoint.no-backup': 'checkpointGone',
  'checkpoint.workspace-changed': 'checkpointMoved',
  'checkpoint.would-overwrite': 'checkpointWouldOverwrite',
  'checkpoint.restore-incomplete': 'checkpointIncomplete',
  'checkpoint.session-running': 'checkpointRunning',
  'checkpoint.folder-busy': 'checkpointFolderBusy',
  'checkpoint.managers-only': 'checkpointManagersOnly',
  'checkpoint.restoring': 'checkpointRestoring',
  'checkpoint.not-revertible': 'checkpointChanged',
  'checkpoint.not-reverted': 'checkpointChanged',
  'checkpoint.timed-out': 'checkpointTooSlow',
  'checkpoint.too-large': 'checkpointTooLarge',
  'checkpoint.interrupted': 'checkpointInterrupted',
}

/**
 * Explain why a checkpoint was not created or restored.
 * @param reason - refusal of the workspace action; undefined when the call itself failed.
 * @param t - translator of the Session chrome namespace.
 * @returns the sentence to show.
 */
export function checkpointFailure(reason: ActionReason | undefined, t: SessionTranslate): string {
  const key = reason?.key === undefined ? undefined : COPY[reason.key]
  if (key === undefined) return t('actionFailed')
  const text = (name: string): string => {
    const value = reason?.params?.[name]
    return typeof value === 'string' ? value : ''
  }
  const sentence = t(key, { path: text('path') })
  const git = key === 'checkpointGitFailed' || key === 'checkpointIncomplete' ? redactCause(text('detail')) : ''
  return git === '' ? sentence : `${sentence}\n${t('gitSaid', { detail: git })}`
}
