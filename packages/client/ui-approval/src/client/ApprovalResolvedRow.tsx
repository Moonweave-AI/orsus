/** One-line record of the Session's latest answered approval, above the composer until dismissed. */
import { IconCheckOutlineRegular, IconCloseOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { ResolvedApprovals, ResolvedApprovalSnapshot } from './resolved-approvals.ts'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { PropsLocale, SnapshotSelectorHook } from '@moonweaveai/cantilune-client-ui-slots'
import css from './ApprovalResolvedRow.module.css'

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
  return (
    <div className={css.root} role="status" data-approval-resolved={entry.outcome}>
      <span className={css.icon} data-outcome={entry.outcome} aria-hidden="true">
        {allowed ? <IconCheckOutlineRegular size={14} /> : <IconCloseOutlineRegular size={14} />}
      </span>
      <span className={css.text}>
        {t(allowed ? 'resolved.allowed' : 'resolved.rejected', { toolName: entry.toolName, time })}
      </span>
      <button type="button" className={css.dismiss} aria-label={t('resolved.dismiss')}
        onClick={() => { dismiss(sessionId) }}>
        <IconCloseOutlineRegular size={12} />
      </button>
    </div>
  )
}
