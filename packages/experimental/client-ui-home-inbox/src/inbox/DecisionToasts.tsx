/** Shell overlay that shows approvals in their undo window and their results, on whatever page the member is. */

import { useSyncExternalStore, type ReactNode } from 'react'
import { Toast } from '@moonweaveai/dsh-client-ui-primitives'
import type { InboxTranslate } from './model.ts'
import { APPROVAL_UNDO_MS, type DecisionNotice, type InboxDecisions, type MemberAccessSource, type PendingApproval } from './pending-decisions.ts'

/** Hold of a banner that stays until its state changes or the member dismisses it. */
const UNTIL_DISMISSED_MS = 2_000_000_000

/** Props of the overlay. */
export interface DecisionToastsProps {
  /** Owner of pending approvals and results. */
  readonly decisions: InboxDecisions
  /** Current Space member access; item titles are shown only while it is available. */
  readonly memberAccess: MemberAccessSource
  /** Translate in the Inbox namespace. */
  readonly t: InboxTranslate
}

/**
 * Show, in this order: the newest approval that can be undone, the oldest result that stays until dismissed, the
 * newest approval being sent, and the oldest fading result.
 * @param props - the owner, member access and the translator.
 * @returns one banner, or nothing.
 */
export function DecisionToasts({ decisions, memberAccess, t }: DecisionToastsProps): ReactNode {
  const { pending, notices } = useSyncExternalStore(decisions.subscribe, decisions.getSnapshot)
  const signal = useSyncExternalStore(memberAccess.subscribe, () => memberAccess.getSnapshot().signal)
  const fades = (candidate: DecisionNotice): boolean => candidate.kind === 'approved' || candidate.kind === 'cancelled'
  const undoable = pending.findLast(candidate => candidate.phase === 'window')
  const kept = notices.find(candidate => !fades(candidate))
  const approval = undoable ?? (kept === undefined ? pending.at(-1) : undefined)
  if (approval !== undefined) {
    return <Toast
      key={`${String(approval.key)}-${approval.phase}`}
      text={pendingText(approval, signal?.aborted === false, t)}
      holdMs={approval.phase === 'window' ? APPROVAL_UNDO_MS : UNTIL_DISMISSED_MS}
      onDone={() => {}}
      {...(approval.phase === 'sending' ? {} : {
        actions: [{ label: t('later.undo'), prefix: ' ', onClick: () => { decisions.undo() } }],
      })}
    />
  }
  const notice = kept ?? notices[0]
  if (notice === undefined) return null
  const dismiss = (): void => { decisions.dismiss(notice.key) }
  return <Toast
    key={notice.key}
    text={noticeText(notice, t)}
    {...(notice.kind === 'approved' ? { tone: 'success' as const } : {})}
    holdMs={fades(notice) ? APPROVAL_UNDO_MS : UNTIL_DISMISSED_MS}
    onDone={dismiss}
    {...(fades(notice) ? {} : { actions: [{ label: t('approval.dismiss'), prefix: ' ', onClick: dismiss }] })}
  />
}

function pendingText({ phase, ids, title }: PendingApproval, accessible: boolean, t: InboxTranslate): string {
  const count = ids.length
  if (phase === 'sending') return t(count === 1 ? 'approval.sending.one' : 'approval.sending', { count })
  return title === undefined || !accessible
    ? t(count === 1 ? 'decision.approvalPending.one' : 'decision.approvalPending', { count })
    : t('decision.approvalPendingNamed', { title })
}

function noticeText(notice: DecisionNotice, t: InboxTranslate): string {
  switch (notice.kind) {
    case 'approved': return t('decision.approved')
    case 'cancelled': return t('decision.approvalCancelled')
    case 'not-sent': return t('approval.notSent')
    case 'identity-changed': return t('approval.identityChanged')
    case 'unknown': return t('approval.unknown')
    case 'change-unknown': return t('change.unknown')
    case 'refused': return t(notice.count === 1 ? 'approval.refused.one' : 'approval.refused', { count: notice.count })
    case 'refused-role': return t(notice.count === 1 ? 'approval.roleRequired.one' : 'approval.roleRequired', { count: notice.count })
    case 'change-refused': return t(notice.count === 1 ? 'change.refused.one' : 'change.refused', { count: notice.count })
  }
}
