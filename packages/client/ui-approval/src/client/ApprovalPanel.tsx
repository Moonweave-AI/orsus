/** Composer takeover for one pending approval waterfall. */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button, IconCheckOutlineRegular, IconCloseOutlineRegular, IconShieldOutlineRegular, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import type { ApprovalComposerProps, PendingApproval } from './contract/slots.ts'
import { classifyApproval } from './risk.ts'
import css from './ApprovalPanel.module.css'

/**
 * Render one pending approval and its optional Tool-owned detail.
 * @param props - selector-matched request and standard Slot props.
 * @returns The approval composer takeover.
 */
export function ApprovalPanel(props: ApprovalComposerProps) {
  const approval = props.matched
  const detail = approval.callId === undefined
    ? null
    : props.renderSlot('conversation.approval.detail', { callId: approval.callId })
  const reason = approval.displayReason === undefined ? approval.reason : props.resolveReason(approval.displayReason)
  return <ApprovalFlow key={approval.key} pending={approval} reason={reason} detail={detail} t={props.t}
    guard={props.allowPendingInteraction} />
}

function ApprovalFlow({ pending, reason, detail, t, guard }: {
  guard: (() => Promise<boolean>) | undefined
  pending: PendingApproval
  reason: string | undefined
  detail: ReactNode
  t: ApprovalComposerProps['t']
}) {
  const [answered, setAnswered] = useState(false)
  const [failure, setFailure] = useState<'denied' | 'failed' | null>(null)
  const titleId = useId()
  const { action, risk } = classifyApproval(pending.toolName)
  const detailRegion = useRef<HTMLDivElement>(null)
  const waiting = useRef(false)
  const active = useRef(true)
  const composing = useRef(false)
  const compositionEnded = useRef(false)
  useEffect(() => {
    active.current = true
    const detail = detailRegion.current
    const focused = detail?.ownerDocument.activeElement
    const replacedComposer = focused instanceof HTMLElement
      && focused.closest('[data-chain-overlay-fallback="conversation.composer"]') !== null
    if (detail !== null && (focused === detail.ownerDocument.body || replacedComposer)) {
      detail.focus({ preventScroll: true })
    }
    return () => { active.current = false }
  }, [])
  const answer = (outcome: 'allowed-once' | 'rejected'): void => {
    if (waiting.current || !pending.answerable) return
    waiting.current = true
    setAnswered(true)
    setFailure(null)
    const submit = async (): Promise<void> => {
      if (guard !== undefined && !(await guard())) {
        if (!active.current || !pending.answerable) return
        setFailure('denied')
        waiting.current = false
        setAnswered(false)
        return
      }
      if (!active.current || !pending.answerable) return
      await pending.answer(outcome)
    }
    void submit().catch(() => {
      if (!active.current || !pending.answerable) return
      waiting.current = false
      setAnswered(false)
      setFailure('failed')
    })
  }
  const keydown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const element = event.target as Element
    if (event.defaultPrevented || !event.currentTarget.contains(document.activeElement)
      || element.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null) return
    const approve = event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
    const deny = event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
    if (!approve && !deny) return
    event.preventDefault()
    event.stopPropagation()
    // oxlint-disable-next-line typescript/no-deprecated -- Safari reports an IME-composing keydown only through keyCode 229.
    if (event.repeat || composing.current || compositionEnded.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    answer(approve ? 'allowed-once' : 'rejected')
  }
  return (
    <div className={css.root} data-approval-key={pending.key} aria-busy={answered}
      onKeyDown={keydown}
      onKeyUpCapture={() => { compositionEnded.current = false }}
      onCompositionStartCapture={() => { composing.current = true }}
      onCompositionEndCapture={() => { composing.current = false; compositionEnded.current = true }}>
      <div className={css.card} role="alertdialog" aria-labelledby={titleId}>
        <div className={css.strip}><StateDot state={answered ? 'ongoing' : 'warning'} />{t('waiting')}</div>
        <div
          ref={detailRegion}
          className={css.body}
          data-approval-scroll=""
          tabIndex={0}
          role="group"
          aria-label={t('detail.aria')}
        >
          <div className={css.heading}>
            <span className={css.tile} aria-hidden="true"><IconShieldOutlineRegular size={20} /></span>
            <div className={css.headingCopy}>
              <h3 id={titleId} className={css.headline}>{t('escalation', { toolName: pending.toolName })}</h3>
              <p className={css.what}>
                <span className={css.risk} data-risk={risk}>{t(`risk.${risk}`)}</span>
                {t(`what.${action}`, { toolName: pending.toolName })}
              </p>
              {reason !== undefined && <p className={css.reason}>{reason}</p>}
            </div>
          </div>
          {detail !== null && <div className={css.command}>{detail}</div>}
        </div>
        <div className={css.scope}>
          <span>{t('scope')}</span>
          <span className={css.scopeValue}>{t('scope.once')}</span>
        </div>
        {failure !== null && <p className={css.failure} role="alert">{t(failure)}</p>}
        <div className={css.actionRow}>
          <Button variant="ghost" icon={<IconCloseOutlineRegular size={14} />} aria-keyshortcuts="Escape"
            className={css.reject} disabled={answered} onClick={() => { answer('rejected') }}>
            {t('reject')} <kbd className={css.key} aria-hidden="true">{t('key.escape')}</kbd>
          </Button>
          <Button variant="primary" icon={<IconCheckOutlineRegular size={14} />} aria-keyshortcuts="Control+Enter Meta+Enter"
            disabled={answered} onClick={() => { answer('allowed-once') }}>
            {t('allowOnce')} <kbd className={css.key} aria-hidden="true">{t('key.commandEnter')}</kbd>
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Display a domain decision within its bound native conversation.
 * @param props - Localized proposal, actions and submission status.
 * @returns The two decisions available to the authenticated recipient.
 */
export function ApprovalDecisionCard(props: {
  reason: string
  allowLabel: string
  rejectLabel: string
  disabled: boolean
  onAllow: () => void
  onReject: () => void
}) {
  return <section className={css.card} aria-label={props.reason} aria-busy={props.disabled}>
    <div className={css.headline}>{props.reason}</div>
    <div className={css.actionRow}>
      <Button variant="outline" disabled={props.disabled} onClick={props.onReject}>{props.rejectLabel}</Button>
      <Button variant="primary" disabled={props.disabled} onClick={props.onAllow}>{props.allowLabel}</Button>
    </div>
  </section>
}
