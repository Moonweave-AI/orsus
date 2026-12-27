/** One-line record of the Session's latest answered approval, above the composer until dismissed. */
import { IconButton, IconCheckOutlineRegular, IconCloseOutlineRegular, toolDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import type { ResolvedApprovals, ResolvedApprovalSnapshot } from './resolved-approvals.ts'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { PropsLocale, SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import css from './ApprovalResolvedRow.module.css'

const ALLOWED_TEXT = {
  once: 'resolved.allowed', session: 'resolved.allowedSession', always: 'resolved.allowedAlways', 'not-kept': 'resolved.notKept',
} as const

/** Hook and dismiss command supplied by the registration. */
export interface ApprovalResolvedInjected {
  hooks: { resolvedApprovals: ResolvedApprovals }
  dismiss: (sessionId: SessionId) => void
}

type RowProps = PropsLocale<'approval'> & {
  sessionId: SessionId
  useResolvedApprovals: SnapshotSelectorHook<ResolvedApprovalSnapshot>
  dismiss: (sessionId: SessionId) => void
}

/**
 * Show the decision, the requesting tool and the time of the Session's latest answered approval.
 * After a reload the tool result in the transcript is the record; this row exists only for the live Session.
 * @param props - Session, resolved-approval hook, dismiss command and locale.
 * @returns the folded row, or null when no approval was answered.
 */
export function ApprovalResolvedRow({ sessionId, useResolvedApprovals, dismiss, t }: RowProps) {
  const entry = useResolvedApprovals(map => map.get(sessionId))
  if (entry === undefined) return null
  const allowed = entry.outcome === 'allowed-once'
  const time = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { hour: '2-digit', minute: '2-digit' })
    .format(entry.time)
  const text = t(allowed ? ALLOWED_TEXT[entry.scope] : 'resolved.rejected', { toolName: toolDisplayName(entry.toolName), time })
  return (
    <div className={css.root} role="status" data-approval-resolved={entry.outcome}>
      <span className={css.icon} data-outcome={entry.outcome} aria-hidden="true">
        {allowed ? <IconCheckOutlineRegular size={14} /> : <IconCloseOutlineRegular size={14} />}
      </span>
      <span className={css.text} title={text}>{text}</span>
      <IconButton size="xs" icon={IconCloseOutlineRegular} label={t('resolved.dismiss')}
        onClick={() => { dismiss(sessionId) }} />
    </div>
  )
}
