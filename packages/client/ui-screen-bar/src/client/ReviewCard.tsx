/**
 * Attached `<= 360 px` review card rendered beneath the floating pill before any committing step.
 * Displays a zoomed target crop, `"What goes out"` summary/recipients/attachment, Allow (`⌘↵`),
 * Deny (`D`), and `"I'll do it"` takeover. `Escape` NEVER approves or denies a review.
 * @module @moonweaveai/orsus-client-ui-screen-bar/client/ReviewCard
 */

import { useEffect, useRef } from 'react'
import { ShieldAlert, TriangleAlert, Hand } from 'lucide-react'
import type { ScreenBarReviewCardData } from '../types.ts'
import type { ScreenBarTranslate } from './locales.ts'
import css from './ScreenBar.module.css'

/** Props accepted by {@link ReviewCard}. */
export interface ReviewCardProps {
  /** Keep the reviewed target while the disclosure is closed. */
  readonly collapsed?: boolean
  /** A placeholder carries no target to approve or compare. */
  readonly pendingDetails?: boolean
  /** Approval identifier shared with the Human Inbox. */
  readonly approvalId: string
  /** Structured target crop and `"What goes out"` payload. */
  readonly review: ScreenBarReviewCardData
  /** Display name of the requesting agent. */
  readonly agentName: string
  /** Localized translator bound to the `screen-bar` dictionary. */
  readonly t: ScreenBarTranslate
  /** Approve the sensitive action (`⌘↵` / Allow button). */
  readonly onApprove: (approvalId: string) => void
  /** Reject the sensitive action (`D` / Deny button). */
  readonly onDeny: (approvalId: string) => void
  /** Hand control back to the person paused (`"I'll do it"`). */
  readonly onIllDoIt: (approvalId: string) => void
  /** Leave full screen for the full Inbox / conversation approval details. */
  readonly onDetails: () => void
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.closest('input, textarea, [contenteditable]') !== null
}

function reviewFingerprint(approvalId: string, review: ScreenBarReviewCardData): string {
  return JSON.stringify({
    approvalId,
    question: review.question,
    appName: review.appName ?? null,
    targetLabel: review.targetLabel ?? null,
    summary: review.whatGoesOut.summary,
    recipients: review.whatGoesOut.recipients ?? null,
    fileName: review.whatGoesOut.fileName ?? null,
    recipientFromUntrustedPage: review.whatGoesOut.recipientFromUntrustedPage ?? false,
    targetDigest: review.targetDigest ?? null,
    policyRevision: review.policyRevision ?? null,
    resourceVersion: review.resourceVersion ?? null,
  })
}

/**
 * Floating review card for sensitive full-screen actions.
 * Acquires keyboard focus on mount for `⌘↵` / `D` and strictly guarantees `Esc` never decides.
 * @param props - Approval details, localized translator, and decision callbacks.
 * @returns Accessible review card element.
 */
export function ReviewCard({
  collapsed = false,
  pendingDetails = false,
  approvalId,
  review,
  agentName,
  t,
  onApprove,
  onDeny,
  onIllDoIt,
  onDetails,
}: ReviewCardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const currentFingerprint = reviewFingerprint(approvalId, review)
  const initialSnapshotRef = useRef<{ readonly approvalId: string; readonly fingerprint: string } | null>(null)
  if (!pendingDetails && initialSnapshotRef.current?.approvalId !== approvalId) {
    initialSnapshotRef.current = { approvalId, fingerprint: currentFingerprint }
  }
  const isTargetStale = !pendingDetails && initialSnapshotRef.current?.fingerprint !== currentFingerprint

  useEffect(() => {
    containerRef.current?.focus()
  }, [approvalId, collapsed, review.canDecide])

  useEffect(() => {
    if (collapsed || pendingDetails) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      // Safety invariant: Escape must NEVER approve, deny, or dismiss a pending review decision.
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
      if (!review.canDecide || event.repeat || event.isComposing || event.keyCode === 229 || isEditableTarget(event.target)) return
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === 'Enter') {
        if (isTargetStale) {
          event.preventDefault()
          return
        }
        event.preventDefault()
        onApprove(approvalId)
        return
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        onDeny(approvalId)
      }
    }
    window.addEventListener('keydown', handleKeyDown, { capture: true })
    return () => { window.removeEventListener('keydown', handleKeyDown, { capture: true }) }
  }, [approvalId, collapsed, pendingDetails, isTargetStale, onApprove, onDeny, review.canDecide])

  if (collapsed) return null
  const targetDescriptor = [review.appName, review.targetLabel].filter((part): part is string => Boolean(part)).join(' · ')
  const recipients = review.whatGoesOut.recipients ?? []

  return (
    <div
      ref={containerRef}
      className={css.reviewCard}
      role="dialog"
      aria-label={t('bar.reviewCardGroup')}
      tabIndex={-1}
      data-screen-bar-review={approvalId}
    >
      <div className={css.reviewHeader}>
        <div className={css.reviewTitleGroup}>
          <span className={css.reviewBadgeIcon} aria-hidden="true">
            <ShieldAlert size={14} />
          </span>
          <h2 className={css.reviewQuestion}>{review.question}</h2>
        </div>
        {targetDescriptor.length > 0 && <span className={css.reviewTarget}>{targetDescriptor}</span>}
      </div>

      <div className={css.reviewBody}>
        {review.cropImageUrl !== undefined && review.cropImageUrl.length > 0 && (
          <div className={css.reviewCropFrame}>
            <img
              className={css.reviewCropImage}
              src={review.cropImageUrl}
              alt={t('bar.reviewCropAlt', { target: review.targetLabel ?? review.appName ?? agentName })}
            />
          </div>
        )}

        <div className={css.whatGoesOut}>
          <span className={css.whatGoesOutLabel}>{t('bar.reviewWhatGoesOut')}</span>
          <p className={css.whatGoesOutSummary}>{review.whatGoesOut.summary}</p>
          {(recipients.length > 0 || review.whatGoesOut.fileName !== undefined) && (
            <div className={css.whatGoesOutMeta}>
              {recipients.length > 0 && (
                <span>
                  {t('bar.reviewRecipients')}: {recipients.join(', ')}
                </span>
              )}
              {review.whatGoesOut.fileName !== undefined && (
                <span>
                  {t('bar.reviewAttachment')}: {review.whatGoesOut.fileName}
                </span>
              )}
            </div>
          )}
        </div>

        {review.whatGoesOut.recipientFromUntrustedPage === true && (
          <div className={css.untrustedNotice} role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{t('bar.reviewUntrustedRecipient')}</span>
          </div>
        )}

        {isTargetStale && (
          <div className={css.untrustedNotice} role="alert" data-review-stale="true">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{t('bar.reviewTargetChanged')}</span>
          </div>
        )}
      </div>

      {review.canDecide && !pendingDetails ? (
        <div className={css.actionRow}>
          <button
            type="button"
            className={css.actionButton}
            data-variant="primary"
            disabled={isTargetStale}
            onClick={() => { if (!isTargetStale) onApprove(approvalId) }}
          >
            <span>{t('bar.reviewAllow')}</span>
            <kbd className={css.kbd}>{t('bar.shortcutAllow')}</kbd>
          </button>
          <button
            type="button"
            className={css.actionButton}
            data-variant="danger"
            onClick={() => { onDeny(approvalId) }}
          >
            <span>{t('bar.reviewDeny')}</span>
            <kbd className={css.kbd}>{t('bar.shortcutDeny')}</kbd>
          </button>
          <button
            type="button"
            className={css.actionButton}
            data-variant="ghost"
            onClick={() => { onIllDoIt(approvalId) }}
          >
            <Hand size={14} aria-hidden="true" />
            <span>{t('bar.reviewIllDoIt')}</span>
          </button>
          <span className={css.spacer} />
          <button
            type="button"
            className={css.actionButton}
            data-variant="ghost"
            onClick={onDetails}
          >
            {t('bar.reviewDetails')}
          </button>
        </div>
      ) : (
        <div className={css.actionRow}>
          <p className={css.lockedNotice}>
            {review.viewerName !== undefined && review.viewerName.length > 0
              ? t('bar.reviewLockedAs', { viewer: review.viewerName, agent: agentName })
              : t('bar.reviewLocked', { agent: agentName })}
          </p>
          <button type="button" className={css.actionButton} data-variant="ghost" onClick={onDetails}>
            {t('bar.openConversation')}
          </button>
        </div>
      )}

      <span className={css.hint}>{t('bar.reviewEscHint')}</span>
    </div>
  )
}
