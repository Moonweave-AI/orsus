/** Inline approval card for one pending approval waterfall. */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ErrorBar, Button, IconShieldOutlineMedium, IconShieldOutlineRegular, isHtmlElement, keyHint, kit, toolDisplayName, pluginDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import { requestWords } from './request-words.ts'
import { reviewShortcut } from './review-shortcut.ts'
import type { ApprovalComposerProps, ApprovalGrantScope, ApprovalRequester, PendingApproval } from './contract/slots.ts'
import type { ApprovalCardTranslate } from './ApprovalCardView.tsx'
import { ComputerActReviewCard } from './ComputerActReviewCard.tsx'
import { resolveApprovalRisk } from './risk.ts'
import css from './ApprovalPanel.module.css'

/** Longest reason, in characters, that serves as the card's title. */
const HEADLINE_LENGTH = 72

/**
 * Render every approval pending in the matched request's Session, oldest first. Only the first card takes
 * focus and the ⌘↵ and D keys.
 * @param props - selector-matched request and standard Slot props.
 * @returns the cards rendered above the composer.
 */
export function ApprovalPanel(props: ApprovalComposerProps) {
  const { matched } = props
  const live = props.usePendingApprovals(list => list)
  const inSession = live.filter(pending => pending.sessionId === matched.sessionId)
  const shown = inSession.includes(matched) ? inSession : [matched, ...inSession]
  // Waiting requests of the first card's tool can be allowed together; each is still decided on its own.
  const alike = shown.filter(pending => pending.toolName === shown[0]?.toolName && pending.computerAct === undefined
    && !pending.locked && props.canApprove?.(pending) !== false)
  const [allowing, setAllowing] = useState(false)
  const [queueFailure, setQueueFailure] = useState<'denied' | 'failed' | null>(null)
  const allowAlike = (): void => {
    if (allowing) return
    setAllowing(true)
    setQueueFailure(null)
    void (async () => {
      for (const pending of alike) {
        if (props.allowPendingInteraction !== undefined && !(await props.allowPendingInteraction())) {
          setQueueFailure('denied')
          return
        }
        if (pending.answerable) await pending.answer('allowed-once')
      }
    })().catch(() => {
      setQueueFailure('failed')
    }).finally(() => { setAllowing(false) })
  }
  return (
    <div className={css.stack}>
      {shown.length > 1 && (
        <div className={css.queue}>
          <span>{props.t('waitingCount', { count: shown.length })}</span>
          {alike.length > 1 && (
            <Button size="xs" variant="secondary" disabled={allowing} onClick={allowAlike}>
              {props.t('allowAlike', { count: alike.length })}
            </Button>
          )}
        </div>
      )}
      {queueFailure !== null && (
        <ErrorBar onDismiss={() => { setQueueFailure(null) }}>{props.t(queueFailure)}</ErrorBar>
      )}
      {shown.map((approval, index) => (
        <ApprovalRequestCard
          key={approval.key}
          pending={approval}
          reason={approval.displayReason === undefined ? approval.reason : props.resolveReason(approval.displayReason)}
          detail={approval.callId === undefined || approval.computerAct !== undefined
            ? null
            : props.renderSlot('conversation.approval.detail', { callId: approval.callId })}
          requester={props.requesterOf?.(approval)}
          shortcuts={index === 0}
          locked={approval.locked || props.canApprove?.(approval) === false}
          t={props.t}
          resolveText={props.resolveReason}
          guard={props.allowPendingInteraction}
          applyScopeGrant={props.applyScopeGrant}
          loadCropImage={props.loadCropImage}
          onTakeControl={props.onTakeControl}
        />
      ))}
    </div>
  )
}

/** Props of {@link ApprovalRequestCard}. */
export interface ApprovalRequestCardProps {
  /** Request the card settles through its `answer`. */
  readonly pending: PendingApproval
  /** Why the agent asks; falls back to the description of the tool's effect. */
  readonly reason: string | undefined
  /** Full content of the call, shown while the details are open. */
  readonly detail: ReactNode
  /** Agent shown when the request names none. */
  readonly requester?: ApprovalRequester | undefined
  /** One-line form of the content for the collapsed card; defaults to `detail`. */
  readonly preview?: ReactNode
  /** Further command shown beside the decisions. */
  readonly action?: ReactNode
  /**
   * Presents a request that throws work away as a review card: the reason as its title, what is kept or lost
   * below it, and the command in full. The decisions stay the same.
   */
  readonly review?: { readonly why?: string | undefined; readonly command?: string | undefined } | undefined
  /** Whether this card takes focus and the ⌘↵ and D keys; one card of a stack does. */
  readonly shortcuts?: boolean
  /** Standing grants offered beside allowing once; defaults to both when the request may be remembered. */
  readonly grants?: readonly Exclude<ApprovalGrantScope, 'once'>[]
  /** Whether the reader may not decide. */
  readonly locked: boolean
  /** Translator of the `approval` namespace. */
  readonly t: ApprovalCardTranslate
  /** Picks the reader's language from the request's `similar` phrase; English without it. */
  readonly resolveText?: ((text: NonNullable<PendingApproval['similar']>) => string) | undefined
  /** Access check run before a decision is sent. */
  readonly guard?: (() => Promise<boolean>) | undefined
  /** Stores a standing grant before the decision is sent. */
  readonly applyScopeGrant?: ApprovalComposerProps['applyScopeGrant']
  /** Reads the target crop of a computer action. */
  readonly loadCropImage?: ApprovalComposerProps['loadCropImage']
  /** Hands the computer to the person. */
  readonly onTakeControl?: ApprovalComposerProps['onTakeControl']
}

/**
 * Card that presents one permission request and its decisions. ⌘↵ allows once and D rejects while focus is in the card.
 * @param props - request, copy and the services a decision needs.
 * @returns the card, remounted by the owner's `key` for each request.
 */
export function ApprovalRequestCard({
  pending, reason, detail, preview = detail, action: extraAction, shortcuts = true, grants, locked, t, guard, applyScopeGrant,
  loadCropImage, onTakeControl, review, requester, resolveText,
}: ApprovalRequestCardProps) {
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
    if (!shortcuts) return () => { active.current = false }
    const container = detailRegion.current
    const focused = container?.ownerDocument.activeElement
    const replacedComposer = isHtmlElement(focused)
      && focused.closest('[data-chain-overlay-fallback="conversation.composer"]') !== null
    if (container !== null && (focused === container.ownerDocument.body || replacedComposer)) {
      container.focus({ preventScroll: true })
    }
    return () => { active.current = false }
    // Focus moves only on mount: a card that later becomes first must not take it from the person.
  }, [])
  const stillAnswerable = (): boolean => active.current && pending.answerable
  // Marked freshApproval or carrying computerAct, or naming neither a capability nor what is similar: once only.
  const standing = (pending.capability !== undefined || pending.similar !== undefined)
    && !pending.freshApproval && pending.computerAct === undefined
  const offered = grants ?? (standing ? ['session', 'always'] : [])
  const similar = offered.length === 0 || pending.similar === undefined
    ? null
    : (
      <p className={css.similar} data-approval-similar="">
        {t('similar', { what: resolveText?.(pending.similar) ?? pending.similar.en })}
      </p>
    )
  // One decision at a time: the guard runs first, and a failure makes the card answerable again.
  const decide = (act: () => Promise<void>): void => {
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
      await act()
    }
    void submit().catch(() => {
      if (!active.current || !pending.answerable) return
      waiting.current = false
      setAnswered(false)
      setFailure('failed')
    })
  }
  const answer = (outcome: 'allowed-once' | 'rejected', scope: ApprovalGrantScope = 'once'): void => {
    decide(async () => {
      if (outcome === 'allowed-once' && scope !== 'once' && applyScopeGrant !== undefined) {
        await applyScopeGrant(pending, scope).catch(() => undefined)
      }
      if (!stillAnswerable()) return
      await (scope === 'once' ? pending.answer(outcome) : pending.answer(outcome, scope))
    })
  }
  const doItMyself = (): void => {
    decide(async () => {
      await pending.handOffToPerson()
      await Promise.resolve(onTakeControl?.(pending)).catch(() => undefined)
    })
  }
  const keydown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (locked || !shortcuts) return
    const decision = reviewShortcut(event, composing, compositionEnded)
    if (decision !== undefined) answer(decision === 'approve' ? 'allowed-once' : 'rejected', 'once')
  }
  const actorName = pending.actorName !== undefined && pending.actorName.trim() !== ''
    ? pending.actorName.trim()
    : requester?.name ?? t('agentActor')
  const actorId = pending.agentId ?? requester?.id
  const consequence = reason ?? pending.riskReason ?? t(`what.${action}`, { toolName: toolDisplayName(pending.toolName) })
  const rows: [string, ReactNode][] = [[t('scope'), t('scope.once')]]
  if (tier !== undefined) rows.push([t('tier'), <span key="tier">{t('riskTier', { tier })}</span>])
  if (pending.impactScope !== undefined && pending.impactScope !== '') {
    rows.push([t('impactScope'), <span key="impactScope" className={css.command}>{pending.impactScope}</span>])
  }
  if (pending.matchedRule !== undefined && pending.matchedRule !== '') {
    rows.push([t('matchedRule'), <span key="matchedRule" className={css.command}>{pending.matchedRule}</span>])
  }
  if (pending.pluginId !== undefined && pending.pluginId !== '') {
    rows.push([t('plugin'), <span key="plugin" className={css.command}>{pluginDisplayName(pending.pluginId)}</span>])
  }
  const hasDetails = detail !== null
    || tier !== undefined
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
  const words = requestWords(pending.toolName, consequence)
  const compactReason = consequence.replace(/\s+/gu, ' ').trim()
  // One short sentence says what will happen better than the tool's name; a longer text stays below the title.
  const sentenceIsTitle = words === undefined && compactReason !== '' && compactReason.length <= HEADLINE_LENGTH
  const decisions = (denyLabel: string, allowLabel: string): ReactNode => (
    <>
      {extraAction}
      <span className={css.spacer} />
      <Button size="sm" variant="ghost" disabled={answered} onClick={() => { answer('rejected', 'once') }}>
        {denyLabel}
        {shortcuts && <span className={css.key} aria-hidden="true">{t('key.deny')}</span>}
      </Button>
      {offered.includes('always') && (
        <Button size="sm" variant="secondary" disabled={answered} onClick={() => { answer('allowed-once', 'always') }}>
          {t('allowAlways')}
        </Button>
      )}
      {offered.includes('session') && (
        <Button size="sm" variant="secondary" disabled={answered} onClick={() => { answer('allowed-once', 'session') }}>
          {t(pending.jobScoped ? 'allowJob' : 'allowSession')}
        </Button>
      )}
      <Button size="sm" variant={shortcuts ? 'primary' : 'secondary'} disabled={answered} onClick={() => { answer('allowed-once', 'once') }}>
        {allowLabel}
        {shortcuts && <span className={css.key} aria-hidden="true">{keyHint(t('key.commandEnter'))}</span>}
      </Button>
    </>
  )
  return (
    <div className={css.root} data-approval-key={pending.key} data-runtime-permission="true" aria-busy={answered}
      onKeyDown={keydown}
      onKeyUpCapture={() => { compositionEnded.current = false }}
      onCompositionStartCapture={() => { composing.current = true }}
      onCompositionEndCapture={() => { composing.current = false; compositionEnded.current = true }}>
      <div
        ref={detailRegion}
        className={review === undefined ? css.inlineWrap : css.reviewWrap}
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
            agentId={actorId}
            titleId={titleId}
            keyHints={shortcuts}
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
        ) : review !== undefined ? (
          <section className={css.review} data-risk={risk} data-approval-review="">
            <div className={css.reviewHead}>
              <span className={css.reviewTile} aria-hidden="true">
                <kit.PersonAvatar id={actorId} name={actorName} kind="agent" size={24} />
              </span>
              <div className={css.reviewText}>
                <h3 id={titleId} className={css.reviewTitle}>{consequence}</h3>
                {review.why !== undefined && review.why !== reason && <span className={css.reviewWhy}>{review.why}</span>}
              </div>
              <span className={css.risk} data-risk={risk}>{riskLabel}</span>
            </div>
            {review.command !== undefined && (
              <div className={css.reviewPreview}><pre className={css.reviewCommand}>{review.command}</pre></div>
            )}
            {locked ? (
              <div className={css.reviewFoot} role="status" data-approval-locked="true">
                <IconShieldOutlineRegular size={16} />
                <span className={css.reasonCompact}>{pending.lockReason ?? t('computerAct.locked.title')}</span>
              </div>
            ) : (
              <div className={css.reviewFoot}>
                {decisions(t('deny'), t(offered.length > 0 ? 'allowOnce' : 'allow'))}
                {similar}
              </div>
            )}
          </section>
        ) : (
          <section className={css.card} data-risk={risk}>
            <div className={css.body}>
              <div className={css.headerRow}>
                <span className={css.tile} aria-hidden="true">
                  <kit.PersonAvatar id={actorId} name={actorName} kind="agent" size={24} />
                </span>
                <div className={css.headerMain}>
                  <span className={css.actorName}>{actorName}</span>
                  <h3 id={titleId} className={css.headline}>
                    {words?.title ?? (sentenceIsTitle ? compactReason : t('escalation', { toolName: toolDisplayName(pending.toolName) }))}
                  </h3>
                </div>
                <div className={css.headerMeta}>
                  <span className={css.risk} data-risk={risk}>{riskLabel}</span>
                  {hasDetails && (
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-expanded={expanded}
                      onClick={() => { setExpanded(value => !value) }}
                    >
                      {expanded ? t('hideDetails') : t('details')}
                    </Button>
                  )}
                </div>
              </div>
              {!expanded && (
                <div className={css.previewRow}>
                  {words === undefined
                    ? !sentenceIsTitle && <p className={css.reasonCompact} title={compactReason}>{compactReason}</p>
                    : (
                      <>
                        {words.sent !== '' && <p className={`${css.reasonCompact} ${css.sent}`}>{words.sent}</p>}
                        {words.warning !== '' && <p className={css.reasonCompact}>{words.warning}</p>}
                      </>
                    )}
                  {preview !== null && (
                    <div className={css.previewCompact} data-approval-preview-compact="">
                      {preview}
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
                <IconShieldOutlineMedium size={14} />
                <span className={css.reasonCompact}>{pending.lockReason ?? t('computerAct.locked.title')}</span>
              </div>
            ) : (
              <div className={css.scopeActions}>
                {decisions(t('reject'), t('allowOnce'))}
                {similar}
              </div>
            )}
          </section>
        )}
        {failure !== null && <ErrorBar>{t(failure)}</ErrorBar>}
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
      <div className={`${css.headline} ${css.prompt}`}>{props.reason}</div>
    </div>
    <div className={css.actionRow}>
      <Button size="sm" variant="ghost" disabled={props.disabled} onClick={props.onReject}>{props.rejectLabel}</Button>
      <Button size="sm" variant="primary" disabled={props.disabled} onClick={props.onAllow}>{props.allowLabel}</Button>
    </div>
  </section>
}
