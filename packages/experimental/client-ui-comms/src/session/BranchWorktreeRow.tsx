/** The separate-worktree row of the branch dialog. */
import { useEffect, useState, type ReactNode } from 'react'
import { SettingRow, Switch } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-chat/client'
import type { NS } from './locales.ts'
import { worktreeFailure } from './WorktreeSection.tsx'
import type { WorktreeClient, WorktreeState } from './worktrees.ts'

/** Props of {@link BranchWorktreeRow}. */
export type BranchWorktreeRowProps =
  & PropsRuntime<'conversation.chat.branch.workspace'>
  & PropsLocale<typeof NS>
  & {
    readonly useWorktrees: <T>(select: (states: ReadonlyMap<string, WorktreeState>) => T) => T
    readonly refreshWorktree: (sessionId: string) => void
    readonly openBranchWorktree: WorktreeClient['openCopy']
  }

/**
 * Offer the branch its own worktree, on by default. A Session whose Host reports no worktree support renders nothing.
 * @param props - the source Session, the dialog's step setter, the worktree states, the command and copy.
 * @returns the row, or nothing.
 */
export function BranchWorktreeRow({
  sessionId, disabled, setStep, useWorktrees, refreshWorktree, openBranchWorktree, t,
}: BranchWorktreeRowProps): ReactNode {
  const supported = useWorktrees(states => states.get(sessionId)?.ok === true)
  const [separate, setSeparate] = useState(true)
  useEffect(() => { refreshWorktree(sessionId) }, [sessionId, refreshWorktree])
  useEffect(() => {
    if (!supported || !separate) return
    setStep(async (childId, name) => {
      const result = await openBranchWorktree(sessionId, childId, name)
      if (!result.ok) throw new Error(worktreeFailure(result, t))
    })
    return () => { setStep(undefined) }
  }, [supported, separate, sessionId, setStep, openBranchWorktree, t])
  if (!supported) return null
  return (
    <SettingRow
      label={t('branchWorktree')}
      desc={t(separate ? 'branchWorktreeOn' : 'branchWorktreeOff')}
      control={<Switch size="sm" checked={separate} disabled={disabled} label={t('branchWorktreeSwitch')} onChange={setSeparate} />}
    />
  )
}
