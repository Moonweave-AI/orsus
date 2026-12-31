/**
 * Linear-calm `390 px` wide, `<= 360 px` high review card attached beneath the docked screen bar.
 * Presents localized approvals and user questions with a single scroll area and an always-visible
 * footer (`Allow once` `⌘↵`, `Decline` `D`, and quiet `…` overflow for scopes, takeover, and Orsus).
 * `Escape` closes the `…` menu when open and NEVER approves, declines, or dismisses a review.
 * @module @moonweaveai/orsus-client-ui-screen-bar/client/ReviewCard
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { MenuSurface } from '@moonweaveai/orsus-client-ui-primitives'
import { Check, MoreHorizontal, TriangleAlert } from 'lucide-react'
import { cleanReviewText } from '../review-copy.ts'
import type {
  ScreenBarQuestionItemAnswer,
  ScreenBarReviewCardData,
  ScreenBarReviewOption,
  ScreenBarReviewQueuePosition,
  ScreenBarReviewQuestionStep,
  ScreenBarReviewScope,
} from '../types.ts'
import type { ScreenBarTranslate } from './locales.ts'
import css from './ScreenBar.module.css'

/** Props accepted by {@link ReviewCard}. */
export interface ReviewCardProps {
  /** Hide the card body while the pill disclosure is collapsed. */
  readonly collapsed?: boolean
  /** True while full review evidence for the current approval id has not yet arrived. */
  readonly pendingDetails?: boolean
  /** Active approval or question request identifier. */
  readonly approvalId: string
  /** Localized approval or question review card payload. */
  readonly review: ScreenBarReviewCardData
  /** Display name of the requesting agent. */
  readonly agentName: string
  /** Current text typed into the bar's instruction field (used only when submitting custom question answers). */
  readonly customDraft?: string
  /** Clear the bar's instruction field after consuming it as a custom question answer. */
  readonly onConsumeCustomDraft?: () => void
  /** Localized translator bound to the `screen-bar` dictionary. */
  readonly t: ScreenBarTranslate
  /** Approve a pending approval with optional grant scope (`'once'` by default). */
  readonly onApprove: (approvalId: string, scope?: ScreenBarReviewScope) => void
  /** Decline a pending approval (`D`). */
  readonly onDeny: (approvalId: string) => void
  /** Answer a pending user question (`ask_user_question`, `app-access`, `plan-review`). */
  readonly onAnswerQuestion?: (questionId: string, answers: readonly ScreenBarQuestionItemAnswer[]) => void
  /** Hand control back to the person paused (`"I'll do it"`). */
  readonly onIllDoIt: (approvalId: string) => void
  /** Open the backing conversation in the main Orsus window (`"Open in Orsus"`). */
  readonly onDetails: () => void
}

interface NormalizedReviewCard {
  readonly id: string
  readonly kind: 'approval' | 'question'
  readonly title: string
  readonly app?: string
  readonly object?: string
  readonly command?: string
  readonly recipients: readonly string[]
  readonly fileName?: string
  readonly warning?: string
  readonly details?: string
  readonly scopes: readonly ScreenBarReviewScope[]
  readonly queue: ScreenBarReviewQueuePosition
  readonly steps: readonly ScreenBarReviewQuestionStep[]
  readonly cropImageUrl?: string
  readonly canDecide: boolean
  readonly viewerName?: string
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.closest('input, textarea, [contenteditable]') !== null
}

/**
 * Normalize a wire or test-fixture {@link ScreenBarReviewCardData} into a complete localized structure.
 * Applies {@link cleanReviewText}, so a card that arrives without Host formatting reads the same way.
 * @param approvalId - Active review identifier from `state.approval`.
 * @param review - Incoming review card data.
 * @param t - Localized translator.
 * @returns Normalized card ready for rendering.
 */
export function normalizeReviewCard(
  approvalId: string,
  review: ScreenBarReviewCardData,
  t: ScreenBarTranslate,
): NormalizedReviewCard {
  const id = review.id || review.approvalId || approvalId
  const kind = review.kind
  const rawTitle = review.title || review.question || t('bar.reviewBarTitle')
  const title = cleanReviewText(rawTitle) ?? rawTitle
  const app = review.app ?? review.appName
  const object = review.object ?? review.targetLabel
  const recipients = review.recipients ?? review.whatGoesOut?.recipients ?? []
  const fileName = review.fileName ?? review.whatGoesOut?.fileName
  const warning = review.warning ?? (
    review.whatGoesOut?.recipientFromUntrustedPage === true
      ? t('bar.reviewUntrustedRecipient')
      : undefined
  )
  const rawDetails = review.details ?? review.whatGoesOut?.summary
  const cleanedDetails = cleanReviewText(rawDetails)
  const details = cleanedDetails !== undefined && cleanedDetails !== title && cleanedDetails !== review.command
    ? cleanedDetails
    : undefined
  const scopes = review.scopes.length > 0
    ? review.scopes
    : (kind === 'approval' ? (['once'] as const) : ([] as const))
  const queue = review.queue
  const canDecide = review.canDecide ?? true

  let steps: readonly ScreenBarReviewQuestionStep[] = []
  if (kind === 'question') {
    if (review.questions !== undefined && review.questions.length > 0) {
      steps = review.questions
    } else {
      steps = [{
        id: review.questionItemId ?? 'q1',
        title,
        ...(details === undefined ? {} : { details }),
        multiSelect: review.multiSelect === true,
        allowCustom: review.allowCustom !== false,
        options: review.options ?? [],
      }]
    }
  }

  return {
    id,
    kind,
    title,
    ...(app === undefined || app.trim().length === 0 ? {} : { app: app.trim() }),
    ...(object === undefined || object.trim().length === 0 ? {} : { object: object.trim() }),
    ...(review.command === undefined || review.command.trim().length === 0 ? {} : { command: review.command.trim() }),
    recipients,
    ...(fileName === undefined || fileName.trim().length === 0 ? {} : { fileName: fileName.trim() }),
    ...(warning === undefined ? {} : { warning }),
    ...(details === undefined ? {} : { details }),
    scopes,
    queue,
    steps,
    ...(review.cropImageUrl === undefined || review.cropImageUrl.length === 0 ? {} : { cropImageUrl: review.cropImageUrl }),
    canDecide,
    ...(review.viewerName === undefined ? {} : { viewerName: review.viewerName }),
  }
}

function reviewTargetFingerprint(approvalId: string, card: NormalizedReviewCard, raw: ScreenBarReviewCardData): string {
  return JSON.stringify({
    approvalId,
    kind: card.kind,
    title: card.title,
    app: card.app ?? null,
    object: card.object ?? null,
    command: card.command ?? null,
    recipients: card.recipients,
    fileName: card.fileName ?? null,
    warning: card.warning ?? null,
    targetDigest: raw.targetDigest ?? null,
    policyRevision: raw.policyRevision ?? null,
    resourceVersion: raw.resourceVersion ?? null,
  })
}

/**
 * Calm, accessible review card for approvals and user questions in the docked bar.
 * @param props - Normalized/wire review data, translator, and decision callbacks.
 * @returns Review card dialog element, or `null` when collapsed.
 */
export function ReviewCard({
  collapsed = false,
  pendingDetails = false,
  approvalId,
  review,
  agentName,
  customDraft = '',
  onConsumeCustomDraft,
  t,
  onApprove,
  onDeny,
  onAnswerQuestion,
  onIllDoIt,
  onDetails,
}: ReviewCardProps) {
  const card = useMemo(() => normalizeReviewCard(approvalId, review, t), [approvalId, review, t])
  const containerRef = useRef<HTMLDivElement | null>(null)
  const moreWrapRef = useRef<HTMLDivElement | null>(null)
  const moreButtonRef = useRef<HTMLButtonElement | null>(null)

  const [moreOpen, setMoreOpen] = useState(false)
  const [commandExpanded, setCommandExpanded] = useState(false)
  const [submittingForId, setSubmittingForId] = useState<string | undefined>(undefined)
  const [stepIndex, setStepIndex] = useState(0)
  const [collectedAnswers, setCollectedAnswers] = useState<readonly ScreenBarQuestionItemAnswer[]>([])
  const [multiSelected, setMultiSelected] = useState<readonly string[]>([])

  const submitting = submittingForId === card.id

  // Reset transient card UI state whenever the active review id changes.
  useEffect(() => {
    setMoreOpen(false)
    setCommandExpanded(false)
    setSubmittingForId(undefined)
    setStepIndex(0)
    setCollectedAnswers([])
    setMultiSelected([])
  }, [card.id])

  const currentFingerprint = reviewTargetFingerprint(approvalId, card, review)
  const initialSnapshotRef = useRef<{ readonly approvalId: string; readonly fingerprint: string } | null>(null)
  if (!pendingDetails && initialSnapshotRef.current?.approvalId !== approvalId) {
    initialSnapshotRef.current = { approvalId, fingerprint: currentFingerprint }
  }
  const isTargetStale = !pendingDetails
    && card.kind === 'approval'
    && initialSnapshotRef.current?.fingerprint !== currentFingerprint

  const activeStep: ScreenBarReviewQuestionStep | undefined = card.kind === 'question'
    ? (card.steps[stepIndex] ?? card.steps[0])
    : undefined

  const primaryOption: ScreenBarReviewOption | undefined = activeStep?.options.find(opt => opt.placement === 'primary')
  const declineOption: ScreenBarReviewOption | undefined = activeStep?.options.find(opt => opt.placement === 'decline')
  const moreOptions: readonly ScreenBarReviewOption[] = activeStep?.options.filter(opt => opt.placement === 'more') ?? []
  const rowOptions: readonly ScreenBarReviewOption[] = activeStep?.options.filter(
    opt => opt.placement === undefined || opt.placement === 'row',
  ) ?? []

  const submitQuestionStepAnswer = (answer: ScreenBarQuestionItemAnswer): void => {
    if (submitting || activeStep === undefined) return
    const nextAnswers = [...collectedAnswers.filter(item => item.id !== answer.id), answer]
    if (stepIndex + 1 < card.steps.length) {
      setCollectedAnswers(nextAnswers)
      setMultiSelected([])
      setStepIndex(stepIndex + 1)
      return
    }
    setSubmittingForId(card.id)
    onAnswerQuestion?.(card.id, nextAnswers)
  }

  const handlePrimaryAction = (): void => {
    if (!card.canDecide || pendingDetails || submitting || isTargetStale) return
    if (card.kind === 'approval') {
      setSubmittingForId(card.id)
      onApprove(card.id)
      return
    }
    if (activeStep === undefined) return
    if (primaryOption !== undefined) {
      submitQuestionStepAnswer({ id: activeStep.id, selected: [primaryOption.value] })
      return
    }
    const trimmedCustom = activeStep.allowCustom !== false ? customDraft.trim() : ''
    if (activeStep.multiSelect === true) {
      if (multiSelected.length === 0 && trimmedCustom.length === 0) return
      if (trimmedCustom.length > 0) onConsumeCustomDraft?.()
      submitQuestionStepAnswer({
        id: activeStep.id,
        selected: multiSelected,
        ...(trimmedCustom.length > 0 ? { custom: trimmedCustom } : {}),
      })
      return
    }
    if (trimmedCustom.length > 0) {
      onConsumeCustomDraft?.()
      submitQuestionStepAnswer({ id: activeStep.id, selected: [], custom: trimmedCustom })
      return
    }
    const firstRow = rowOptions[0]
    if (firstRow !== undefined) {
      submitQuestionStepAnswer({ id: activeStep.id, selected: [firstRow.value] })
    }
  }

  const handleDeclineAction = (): void => {
    if (!card.canDecide || pendingDetails || submitting) return
    if (card.kind === 'approval') {
      setSubmittingForId(card.id)
      onDeny(card.id)
      return
    }
    if (activeStep !== undefined && declineOption !== undefined) {
      submitQuestionStepAnswer({ id: activeStep.id, selected: [declineOption.value] })
      return
    }
    setSubmittingForId(card.id)
    onIllDoIt(card.id)
  }

  useEffect(() => {
    if (!collapsed) containerRef.current?.focus({ preventScroll: true })
  }, [card.id, collapsed, card.canDecide])

  // Dismiss overflow menu on outside pointerdown.
  useEffect(() => {
    if (!moreOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (moreWrapRef.current !== null && event.target instanceof Node && !moreWrapRef.current.contains(event.target)) {
        setMoreOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => { window.removeEventListener('pointerdown', onPointerDown) }
  }, [moreOpen])

  useEffect(() => {
    if (collapsed || pendingDetails) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      // Safety invariant: Escape closes the overflow menu when open and NEVER decides a pending review.
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (moreOpen) {
          setMoreOpen(false)
          moreButtonRef.current?.focus()
        }
        return
      }
      // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
      if (!card.canDecide || submitting || event.repeat || event.isComposing || event.keyCode === 229) return
      if (isEditableTarget(event.target)) return
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === 'Enter') {
        event.preventDefault()
        handlePrimaryAction()
        return
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        handleDeclineAction()
      }
    }
    window.addEventListener('keydown', handleKeyDown, { capture: true })
    return () => { window.removeEventListener('keydown', handleKeyDown, { capture: true }) }
  })

  if (collapsed) return null

  const displayTitle = activeStep !== undefined ? activeStep.title : card.title
  const contextParts = [card.app, card.object].filter((part): part is string => Boolean(part))
  const contextLine = contextParts.join(' · ')
  const commandNeedsToggle = card.command !== undefined && (card.command.length > 84 || card.command.includes('\n'))

  const trimmedCustom = activeStep?.allowCustom !== false ? customDraft.trim() : ''
  const primaryDisabled = isTargetStale
    || submitting
    || (card.kind === 'question'
      && primaryOption === undefined
      && ((activeStep?.multiSelect === true && multiSelected.length === 0 && trimmedCustom.length === 0)
        || (activeStep?.multiSelect !== true && rowOptions.length === 0 && trimmedCustom.length === 0)))

  const primaryLabel = card.kind === 'approval'
    ? t('bar.reviewAllow')
    : primaryOption !== undefined
      ? primaryOption.label
      : t('bar.reviewAnswer')

  const declineLabel = card.kind === 'question' && declineOption !== undefined
    ? declineOption.label
    : t('bar.reviewDeny')

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    if (items.length === 0) return
    event.preventDefault()
    const currentIndex = items.findIndex(el => el === document.activeElement)
    const delta = event.key === 'ArrowDown' ? 1 : -1
    const nextIndex = currentIndex < 0 ? 0 : (currentIndex + delta + items.length) % items.length
    items[nextIndex]?.focus()
  }

  return (
    <div
      ref={containerRef}
      className={css.reviewCard}
      role="dialog"
      aria-label={t('bar.reviewCardGroup')}
      tabIndex={-1}
      data-screen-bar-review={approvalId}
      data-review-kind={card.kind}
    >
      <div className={css.reviewHeader}>
        <h2 className={css.reviewQuestion}>{displayTitle}</h2>
        {card.queue.total > 1 && (
          <span
            className={css.reviewQueueBadge}
            data-review-queue="true"
            aria-label={t('bar.reviewQueueLabel', { index: card.queue.index, total: card.queue.total })}
          >
            {t('bar.reviewQueue', { index: card.queue.index, total: card.queue.total })}
          </span>
        )}
      </div>

      <div className={css.reviewBody}>
        {contextLine.length > 0 && (
          <div className={css.reviewContext} title={contextLine}>{contextLine}</div>
        )}

        {card.cropImageUrl !== undefined && (
          <div className={css.reviewCropFrame}>
            <img
              className={css.reviewCropImage}
              src={card.cropImageUrl}
              alt={t('bar.reviewCropAlt', { target: card.object ?? card.app ?? agentName })}
            />
          </div>
        )}

        {card.command !== undefined && (
          <div className={css.reviewCommandBlock}>
            <pre
              className={css.reviewCommandText}
              data-expanded={commandExpanded ? 'true' : undefined}
            >
              <code>{card.command}</code>
            </pre>
            {commandNeedsToggle && (
              <button
                type="button"
                className={css.reviewInlineToggle}
                aria-expanded={commandExpanded}
                onClick={() => { setCommandExpanded(prev => !prev) }}
              >
                {commandExpanded ? t('bar.reviewCommandCollapse') : t('bar.reviewCommandExpand')}
              </button>
            )}
          </div>
        )}

        {(card.recipients.length > 0 || card.fileName !== undefined) && (
          <div className={css.reviewMetaList}>
            {card.recipients.length > 0 && (
              <div className={css.reviewMetaRow}>
                <span className={css.reviewMetaKey}>{t('bar.reviewRecipients')}</span>
                <span className={css.reviewMetaValue}>{card.recipients.join(', ')}</span>
              </div>
            )}
            {card.fileName !== undefined && (
              <div className={css.reviewMetaRow}>
                <span className={css.reviewMetaKey}>{t('bar.reviewAttachment')}</span>
                <span className={css.reviewMetaValue}>{card.fileName}</span>
              </div>
            )}
          </div>
        )}

        {card.warning !== undefined && (
          <div className={css.untrustedNotice} role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{card.warning}</span>
          </div>
        )}

        {isTargetStale && (
          <div className={css.untrustedNotice} role="alert" data-review-stale="true">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{t('bar.reviewTargetChanged')}</span>
          </div>
        )}

        {card.kind === 'approval' && card.details !== undefined && (
          <details className={css.reviewDetailsDisclosure}>
            <summary className={css.reviewDetailsSummary}>{t('bar.reviewDetails')}</summary>
            <p className={css.reviewDetailsBody}>{card.details}</p>
          </details>
        )}

        {card.kind === 'question' && activeStep !== undefined && (
          <>
            {card.steps.length > 1 && (
              <div className={css.reviewQuestionStepper}>
                <span>{t('bar.reviewQuestionStep', { index: stepIndex + 1, total: card.steps.length })}</span>
                {stepIndex > 0 && (
                  <button
                    type="button"
                    className={css.reviewInlineToggle}
                    onClick={() => {
                      setMultiSelected([])
                      setStepIndex(stepIndex - 1)
                    }}
                  >
                    {t('bar.reviewQuestionBack')}
                  </button>
                )}
              </div>
            )}

            {activeStep.details !== undefined && activeStep.details.length > 0 && (
              <div className={css.reviewQuestionDetails}>{activeStep.details}</div>
            )}

            {rowOptions.length > 0 && (
              <div className={css.reviewOptionList} role="group" aria-label={displayTitle}>
                {rowOptions.map((option) => {
                  const checked = multiSelected.includes(option.value)
                  return (
                    <button
                      key={option.value}
                      type="button"
                      className={css.reviewOptionRow}
                      data-selected={checked ? 'true' : undefined}
                      aria-pressed={activeStep.multiSelect === true ? checked : undefined}
                      disabled={submitting || !card.canDecide}
                      onClick={() => {
                        if (activeStep.multiSelect === true) {
                          setMultiSelected(prev =>
                            prev.includes(option.value)
                              ? prev.filter(item => item !== option.value)
                              : [...prev, option.value])
                          return
                        }
                        submitQuestionStepAnswer({ id: activeStep.id, selected: [option.value] })
                      }}
                    >
                      <div className={css.reviewOptionText}>
                        <span className={css.reviewOptionLabel}>{option.label}</span>
                        {option.description !== undefined && option.description.length > 0 && (
                          <span className={css.reviewOptionDescription}>{option.description}</span>
                        )}
                      </div>
                      {activeStep.multiSelect === true && checked && (
                        <Check size={14} className={css.reviewOptionCheck} aria-hidden="true" />
                      )}
                    </button>
                  )
                })}
              </div>
            )}

            {activeStep.allowCustom !== false && primaryOption === undefined && (
              <span className={css.reviewCustomHint}>{t('bar.reviewCustomPlaceholder')}</span>
            )}
          </>
        )}
      </div>

      {card.canDecide && !pendingDetails ? (
        <div className={css.reviewFooter}>
          <button
            type="button"
            className={css.actionButton}
            data-variant="primary"
            disabled={primaryDisabled}
            onClick={handlePrimaryAction}
          >
            <span>{primaryLabel}</span>
            <kbd className={css.kbd}>{t('bar.shortcutAllow')}</kbd>
          </button>
          <button
            type="button"
            className={css.actionButton}
            disabled={submitting}
            onClick={handleDeclineAction}
          >
            <span>{declineLabel}</span>
            <kbd className={css.kbd}>{t('bar.shortcutDeny')}</kbd>
          </button>
          <span className={css.spacer} />
          <div ref={moreWrapRef} className={css.reviewMoreWrap}>
            <button
              ref={moreButtonRef}
              type="button"
              className={css.reviewMoreButton}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              aria-label={t('bar.reviewMore')}
              title={t('bar.reviewMore')}
              data-review-more="true"
              disabled={submitting}
              onClick={() => { setMoreOpen(prev => !prev) }}
            >
              <MoreHorizontal size={15} aria-hidden="true" />
            </button>
            {moreOpen && (
              <MenuSurface
                compact
                className={css.reviewMoreMenu}
                role="menu"
                aria-label={t('bar.reviewMore')}
                onKeyDown={handleMenuKeyDown}
              >
                {card.kind === 'approval' && card.scopes.includes('session') && (
                  <button
                    type="button"
                    role="menuitem"
                    className={css.reviewMoreItem}
                    onClick={() => {
                      setMoreOpen(false)
                      setSubmittingForId(card.id)
                      onApprove(card.id, 'session')
                    }}
                  >
                    {t('bar.reviewAllowSession')}
                  </button>
                )}
                {card.kind === 'approval' && card.scopes.includes('always') && (
                  <button
                    type="button"
                    role="menuitem"
                    className={css.reviewMoreItem}
                    onClick={() => {
                      setMoreOpen(false)
                      setSubmittingForId(card.id)
                      onApprove(card.id, 'always')
                    }}
                  >
                    {t('bar.reviewAllowAlways')}
                  </button>
                )}
                {card.kind === 'question' && activeStep !== undefined && moreOptions.map(option => (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitem"
                    className={css.reviewMoreItem}
                    onClick={() => {
                      setMoreOpen(false)
                      submitQuestionStepAnswer({ id: activeStep.id, selected: [option.value] })
                    }}
                  >
                    {option.label}
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  className={css.reviewMoreItem}
                  onClick={() => {
                    setMoreOpen(false)
                    setSubmittingForId(card.id)
                    onIllDoIt(card.id)
                  }}
                >
                  {t('bar.reviewIllDoIt')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={css.reviewMoreItem}
                  onClick={() => {
                    setMoreOpen(false)
                    onDetails()
                  }}
                >
                  {t('bar.reviewOpenInOrsus')}
                </button>
              </MenuSurface>
            )}
          </div>
        </div>
      ) : (
        <div className={css.reviewFooter}>
          <p className={css.lockedNotice}>
            {card.viewerName !== undefined && card.viewerName.length > 0
              ? t('bar.reviewLockedAs', { viewer: card.viewerName, agent: agentName })
              : t('bar.reviewLocked', { agent: agentName })}
          </p>
          <span className={css.spacer} />
          <button type="button" className={css.actionButton} data-variant="ghost" onClick={onDetails}>
            {t('bar.reviewOpenInOrsus')}
          </button>
        </div>
      )}
    </div>
  )
}
