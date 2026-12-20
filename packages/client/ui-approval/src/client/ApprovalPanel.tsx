/** Inline approval card for one pending approval waterfall. */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button, IconShieldOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { ApprovalComposerProps, ApprovalGrantScope, PendingApproval } from './contract/slots.ts'
import { ComputerActReviewCard } from './ComputerActReviewCard.tsx'
import { resolveApprovalRisk } from './risk.ts'
import css from './ApprovalPanel.module.css'

/**
 * Render one pending approval and its optional Tool-owned detail.
 * @param props - selector-matched request and standard Slot props.
 * @returns The inline approval card rendered above the composer.
 */
export function ApprovalPanel(props: ApprovalComposerProps) {
  const approval = props.matched
  const detail = approval.callId === undefined || approval.computerAct !== undefined
    ? null
    : props.renderSlot('conversation.approval.detail', { callId: approval.callId })
  const reason = approval.displayReason === undefined ? approval.reason : props.resolveReason(approval.displayReason)
  const queueTotal = props.pendingCount?.(approval.sessionId) ?? 1
  const isLocked = approval.locked || props.canApprove?.(approval) === false
  return (
    <ApprovalFlow
      key={approval.key}
      pending={approval}
      reason={reason}
      detail={detail}
      queueTotal={queueTotal}
      locked={isLocked}
      t={props.t}
      guard={props.allowPendingInteraction}
      applyScopeGrant={props.applyScopeGrant}
      loadCropImage={props.loadCropImage}
      onTakeControl={props.onTakeControl}
    />
  )
}

function ApprovalFlow({
  pending, reason, detail, queueTotal, locked, t, guard, applyScopeGrant, loadCropImage, onTakeControl,
}: {
  guard: (() => Promise<boolean>) | undefined
  pending: PendingApproval
  reason: string | undefined
  detail: ReactNode
  queueTotal: number
  locked: boolean
  t: ApprovalComposerProps['t']
  applyScopeGrant: ApprovalComposerProps['applyScopeGrant']
  loadCropImage: ApprovalComposerProps['loadCropImage']
  onTakeControl: ApprovalComposerProps['onTakeControl']
}) {
  const [answered, setAnswered] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [failure, setFailure] = useState<'denied' | 'failed' | null>(null)
  const titleId = useId()
  const { action, risk, tier } = resolveApprovalRisk(pending.toolName, {
    riskLevel: pending.riskLevel,
    riskTier: pending.riskTier,
  })
  const detailRegion = useRef<HTMLDivElement>(null)
  const waiting = useRef(false)
  const active = useRef(true)
  const composing = useRef(false)
  const compositionEnded = useRef(false)
  useEffect(() => {
    active.current = true
    const container = detailRegion.current
    const focused = container?.ownerDocument.activeElement
    const replacedComposer = focused instanceof HTMLElement
      && focused.closest('[data-chain-overlay-fallback="conversation.composer"]') !== null
    if (container !== null && (focused === container.ownerDocument.body || replacedComposer)) {
      container.focus({ preventScroll: true })
    }
    return () => { active.current = false }
  }, [])
  const stillAnswerable = (): boolean => active.current && pending.answerable
  // A request without a capability, marked freshApproval, or carrying computerAct needed a one-shot decision.
  const standing = pending.capability !== undefined && !pending.freshApproval && pending.computerAct === undefined
  const answer = (outcome: 'allowed-once' | 'rejected', scope: ApprovalGrantScope = 'once'): void => {
    if (locked || waiting.current || !pending.answerable) return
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
      if (!stillAnswerable()) return
      if (outcome === 'allowed-once' && scope !== 'once' && applyScopeGrant !== undefined) {
        await applyScopeGrant(pending, scope).catch(() => undefined)
      }
      if (!stillAnswerable()) return
      await (scope === 'once' ? pending.answer(outcome) : pending.answer(outcome, scope))
    }
    void submit().catch(() => {
      if (!active.current || !pending.answerable) return
      waiting.current = false
      setAnswered(false)
      setFailure('failed')
    })
  }
  const doItMyself = (): void => {
    if (locked || waiting.current || !pending.answerable) return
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
      if (!stillAnswerable()) return
      await pending.handOffToPerson()
      await Promise.resolve(onTakeControl?.(pending)).catch(() => undefined)
    }
    void submit().catch(() => {
      if (!active.current || !pending.answerable) return
      waiting.current = false
      setAnswered(false)
      setFailure('failed')
    })
  }
  const keydown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (locked) return
    const element = event.target as Element
    if (event.defaultPrevented || !event.currentTarget.contains(document.activeElement)
      || element.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null) return
    const approve = event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
    // Lab rule: Esc never decides; D denies outside text inputs.
    const deny = (event.key === 'd' || event.key === 'D') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
    if (!approve && !deny) return
    event.preventDefault()
    event.stopPropagation()
    // oxlint-disable-next-line typescript/no-deprecated -- Safari reports an IME-composing keydown only through keyCode 229.
    if (event.repeat || composing.current || compositionEnded.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    answer(approve ? 'allowed-once' : 'rejected', 'once')
  }
  const actorName = pending.actorName !== undefined && pending.actorName.trim() !== ''
    ? pending.actorName.trim()
    : t('agentActor')
  const consequence = reason ?? pending.riskReason ?? t(`what.${action}`, { toolName: pending.toolName })
  const rows: [string, ReactNode][] = [[t('scope'), t('scope.once')]]
  if (pending.impactScope !== undefined && pending.impactScope !== '') {
    rows.push([t('impactScope'), <span key="impactScope" className={css.command}>{pending.impactScope}</span>])
  }
  if (pending.matchedRule !== undefined && pending.matchedRule !== '') {
    rows.push([t('matchedRule'), <span key="matchedRule" className={css.command}>{pending.matchedRule}</span>])
  }
  if (pending.pluginId !== undefined && pending.pluginId !== '') {
    rows.push([t('plugin'), <span key="plugin" className={css.command}>{pending.pluginId}</span>])
  }
  const hasDetails = detail !== null
    || pending.pluginId !== undefined
    || pending.impactScope !== undefined
    || pending.matchedRule !== undefined
    || pending.riskReason !== undefined
    || consequence.includes('\n')
    || consequence.length > 72
  const riskLabel = risk === 'critical'
    ? t('risk.critical')
    : risk === 'high'
      ? t('risk.high')
      : risk === 'medium'
        ? t('risk.medium')
        : t('risk.low')
  const compactReason = consequence.replace(/\s+/gu, ' ').trim()
  return (
    <div className={css.root} data-approval-key={pending.key} data-runtime-permission="true" aria-busy={answered}
      onKeyDown={keydown}
      onKeyUpCapture={() => { compositionEnded.current = false }}
      onCompositionStartCapture={() => { composing.current = true }}
      onCompositionEndCapture={() => { composing.current = false; compositionEnded.current = true }}>
      <div
        ref={detailRegion}
        className={css.inlineWrap}
        role="alertdialog"
        aria-labelledby={titleId}
        aria-label={t('detail.aria')}
        tabIndex={0}
        data-approval-scroll=""
      >
        {pending.computerAct !== undefined ? (
          <ComputerActReviewCard
            sessionId={pending.sessionId}
            payload={pending.computerAct}
            actorName={actorName}
            agentId={pending.agentId}
            titleId={titleId}
            queueTotal={queueTotal}
            disabled={answered}
            locked={locked}
            lockReason={pending.lockReason}
            handleKeys={false}
            loadCropImage={loadCropImage}
            t={t}
            onAllow={() => { answer('allowed-once', 'once') }}
            onDeny={() => { answer('rejected', 'once') }}
            onDoItMyself={doItMyself}
          />
        ) : (
          <section className={css.card} data-risk={risk}>
            <div className={css.body}>
              <div className={css.headerRow}>
                <span className={css.tile} aria-hidden="true">
                  <kit.PersonAvatar id={pending.agentId} name={actorName} kind="agent" size={24} />
                </span>
                <div className={css.headerMain}>
                  <span className={css.actorName}>{actorName}</span>
                  <h3 id={titleId} className={css.headline}>{t('escalation', { toolName: pending.toolName })}</h3>
                </div>
                <div className={css.headerMeta}>
                  {tier !== undefined && (
                    <span className={css.tierBadge} data-risk={risk}>{t('riskTier', { tier })}</span>
                  )}
                  <span className={css.risk} data-risk={risk}>{riskLabel}</span>
                  {queueTotal > 1 && (
                    <span className={css.queueBadge}>{t('queueCount', { current: 1, total: queueTotal })}</span>
                  )}
                  {hasDetails && (
                    <button
                      type="button"
                      className={css.detailsToggle}
                      aria-expanded={expanded}
                      onClick={() => { setExpanded(value => !value) }}
                    >
                      {expanded ? t('hideDetails') : t('details')}
                    </button>
                  )}
                </div>
              </div>
              {!expanded && (
                <div className={css.previewRow}>
                  <p className={css.reasonCompact} title={compactReason}>{compactReason}</p>
                  {detail !== null && (
                    <div className={css.previewCompact} data-approval-preview-compact="">
                      {detail}
                    </div>
                  )}
                </div>
              )}
              {expanded && (
                <div className={css.detailsBox} data-approval-details="">
                  <p className={css.reasonFull}>{consequence}</p>
                  {detail !== null && <div className={css.detailFull}>{detail}</div>}
                  <div className={css.scope}>
                    {rows.map(([label, value]) => (
                      <span key={label} className={css.metaPair}>
                        <span>{label}:</span>
                        <span className={css.scopeValue}>{value}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
            {locked ? (
              <div className={css.scopeActions} role="status" data-approval-locked="true">
                <IconShieldOutlineRegular size={14} />
                <span className={css.reasonCompact}>{pending.lockReason ?? t('computerAct.locked.title')}</span>
              </div>
            ) : (
              <div className={css.scopeActions}>
                <Button size="sm" variant="primary" disabled={answered} onClick={() => { answer('allowed-once', 'once') }}>
                  {t('allowOnce')}
                  <span className={css.key} aria-hidden="true">{t('key.commandEnter')}</span>
                </Button>
                {standing && (
                  <Button size="sm" variant="outline" disabled={answered} onClick={() => { answer('allowed-once', 'session') }}>
                    {t('allowSession')}
                  </Button>
                )}
                {standing && (
                  <Button size="sm" variant="outline" disabled={answered} onClick={() => { answer('allowed-once', 'always') }}>
                    {t('allowAlways')}
                  </Button>
                )}
                <span className={css.spacer} />
                <Button size="sm" variant="outline" className={css.reject} disabled={answered} onClick={() => { answer('rejected', 'once') }}>
                  {t('reject')}
                  <span className={css.key} aria-hidden="true">{t('key.deny')}</span>
                </Button>
              </div>
            )}
          </section>
        )}
        {failure !== null && <p className={css.failure} role="alert">{t(failure)}</p>}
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
    <div className={css.body}>
      <div className={css.headline}>{props.reason}</div>
    </div>
    <div className={css.actionRow}>
      <Button size="sm" variant="outline" disabled={props.disabled} onClick={props.onReject}>{props.rejectLabel}</Button>
      <Button size="sm" variant="primary" disabled={props.disabled} onClick={props.onAllow}>{props.allowLabel}</Button>
    </div>
  </section>
}
