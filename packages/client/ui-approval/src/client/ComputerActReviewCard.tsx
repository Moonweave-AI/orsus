/**
 * End-of-turn `computerAct` review card showing target app identity, declared intent badge,
 * zoomed target crop with fallback, structured "What goes out" summary (including untrusted-page
 * recipient warning), non-approver lock state, and Allow / Deny / "I'll do it" controls.
 * @module @moonweaveai/orsus-client-ui-approval/client/ComputerActReviewCard
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import {
  Button,
  IconFollowsystemOutlineRegular,
  IconPaperclipOutlineRegular,
  IconShieldOutlineRegular,
  IconUserOutlineRegular,
  IconWarningTriangleOutlineRegular,
  lab,
} from '@moonweaveai/orsus-client-ui-primitives'
import type {
  ApprovalComposerProps,
  ComputerActApprovalPayload,
  ComputerActDeclaredIntent,
} from './contract/slots.ts'
import type { ApprovalKey } from './locales.ts'
import css from './ComputerActReviewCard.module.css'

/** Props of {@link ComputerActReviewCard}. */
export interface ComputerActReviewCardProps {
  /** Session owning the pending computer-action approval. */
  readonly sessionId: SessionId
  /** Structured `computerAct` payload from `CU-12`. */
  readonly payload: ComputerActApprovalPayload
  /** Display name of the requesting Agent or Resident. */
  readonly actorName: string
  /** Optional identifier of the requesting Agent for avatar rendering. */
  readonly agentId?: string | undefined
  /** Accessible title element id linking the card heading to an enclosing dialog. */
  readonly titleId?: string | undefined
  /** Total pending approvals queued in this Session. */
  readonly queueTotal?: number | undefined
  /** Whether a submission is already in flight or settled. */
  readonly disabled?: boolean | undefined
  /** True for non-approver viewers: locks buttons and disables keyboard decisions. */
  readonly locked?: boolean | undefined
  /** Optional custom copy explaining why the viewer cannot approve. */
  readonly lockReason?: string | undefined
  /**
   * Bind `⌘↵` / `Ctrl+Enter` (Allow) and `D` (Deny) on the card itself.
   * Set `false` when an outer container such as `ApprovalPanel` already owns the key handler.
   */
  readonly handleKeys?: boolean | undefined
  /** Session-authorized loader resolving `payload.cropAttachmentId` to an image URL. */
  readonly loadCropImage?: ((sessionId: SessionId, attachmentId: string) => Promise<string | undefined>) | undefined
  /** Translator for the `approval` locale namespace. */
  readonly t: ApprovalComposerProps['t']
  /** Approve this one-shot computer action (`⌘↵`). */
  readonly onAllow: () => void
  /** Deny this computer action (`D`). */
  readonly onDeny: () => void
  /** Deny agent execution and hand control to the person paused ("I'll do it"). */
  readonly onDoItMyself: () => void
}

const DIRECT_CROP_URL = /^(?:data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+|blob:|\/api\/)/u

const INTENT_KEY_MAP: Readonly<Record<Exclude<ComputerActDeclaredIntent, 'none'>, ApprovalKey>> = {
  send: 'computerAct.intent.send',
  delete: 'computerAct.intent.delete',
  purchase: 'computerAct.intent.purchase',
  pay: 'computerAct.intent.pay',
  publish: 'computerAct.intent.publish',
  submit: 'computerAct.intent.submit',
  install: 'computerAct.intent.install',
  permission: 'computerAct.intent.permission',
}

const DANGER_INTENTS: ReadonlySet<ComputerActDeclaredIntent> = new Set(['delete', 'purchase', 'pay'])

function directCropSrc(attachmentId: string | undefined): string | undefined {
  if (attachmentId === undefined || attachmentId === '') return undefined
  return DIRECT_CROP_URL.test(attachmentId) ? attachmentId : undefined
}

function intentBadgeKey(intent: ComputerActDeclaredIntent | undefined): ApprovalKey | undefined {
  if (intent === undefined || intent === 'none') return undefined
  return INTENT_KEY_MAP[intent]
}

/**
 * Render an end-of-turn review card for a sensitive computer action (`ComputerActApprovalPayload`).
 * Escape never approves, denies, or triggers handoff; locked viewers cannot decide via click or keyboard.
 * @param props - `computerAct` payload, viewer lock state, crop image loader, translator, and decision callbacks.
 * @returns the rich computer-action review card.
 */
export function ComputerActReviewCard({
  sessionId,
  payload,
  actorName,
  agentId,
  titleId,
  queueTotal = 1,
  disabled = false,
  locked = false,
  lockReason,
  handleKeys = true,
  loadCropImage,
  t,
  onAllow,
  onDeny,
  onDoItMyself,
}: ComputerActReviewCardProps): ReactNode {
  const inlineSrc = directCropSrc(payload.cropAttachmentId)
  const [resolvedSrc, setResolvedSrc] = useState<string | undefined>(inlineSrc)
  const [cropLoading, setCropLoading] = useState(
    inlineSrc === undefined && payload.cropAttachmentId !== undefined && loadCropImage !== undefined,
  )
  const [cropError, setCropError] = useState(false)
  const composing = useRef(false)
  const compositionEnded = useRef(false)

  useEffect(() => {
    setCropError(false)
    const direct = directCropSrc(payload.cropAttachmentId)
    if (direct !== undefined) {
      setResolvedSrc(direct)
      setCropLoading(false)
      return
    }
    const attachmentId = payload.cropAttachmentId
    if (attachmentId === undefined || attachmentId === '' || loadCropImage === undefined) {
      setResolvedSrc(undefined)
      setCropLoading(false)
      return
    }
    let cancelled = false
    setResolvedSrc(undefined)
    setCropLoading(true)
    void loadCropImage(sessionId, attachmentId)
      .then((url) => {
        if (cancelled) return
        setResolvedSrc(url !== undefined && url !== '' ? url : undefined)
        setCropLoading(false)
      })
      .catch(() => {
        if (cancelled) return
        setResolvedSrc(undefined)
        setCropError(true)
        setCropLoading(false)
      })
    return () => { cancelled = true }
  }, [sessionId, payload.cropAttachmentId, loadCropImage])

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (!handleKeys || locked || disabled) return
    const element = event.target as Element
    if (event.defaultPrevented || !event.currentTarget.contains(document.activeElement)
      || element.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null) return
    // Esc never approves or denies a sensitive computer action.
    const approve = event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
    const deny = (event.key === 'd' || event.key === 'D') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
    if (!approve && !deny) return
    event.preventDefault()
    event.stopPropagation()
    // oxlint-disable-next-line typescript/no-deprecated -- Safari reports IME-composing keydowns via keyCode 229.
    if (event.repeat || composing.current || compositionEnded.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (approve) onAllow()
    else onDeny()
  }

  const intentKey = intentBadgeKey(payload.declaredIntent)
  const intentTone = payload.declaredIntent !== undefined && DANGER_INTENTS.has(payload.declaredIntent) ? 'danger' : 'warn'
  const untrustedRecipient = payload.whatGoesOut.recipientFromUntrustedPage === true
  const recipients = payload.whatGoesOut.recipients ?? []
  const fileName = payload.whatGoesOut.fileName
  const appIdentifier = payload.app.bundleId ?? payload.app.processName
  const showCropImage = resolvedSrc !== undefined && !cropError
  const actionsDisabled = disabled || locked

  return (
    <section
      className={css.card}
      aria-label={titleId === undefined ? t('computerAct.aria') : undefined}
      aria-labelledby={titleId}
      tabIndex={handleKeys ? 0 : undefined}
      data-computer-act-card=""
      data-computer-act-locked={locked ? 'true' : undefined}
      data-untrusted={untrustedRecipient ? 'true' : undefined}
      data-risk={intentTone === 'danger' || untrustedRecipient ? 'high' : 'medium'}
      onKeyDown={onKeyDown}
      onKeyUpCapture={() => { compositionEnded.current = false }}
      onCompositionStartCapture={() => { composing.current = true }}
      onCompositionEndCapture={() => { composing.current = false; compositionEnded.current = true }}
    >
      <div className={css.header}>
        <span className={css.appTile} aria-hidden="true">
          <lab.PersonAvatar id={agentId} name={actorName} kind="agent" size={24} />
        </span>
        <div className={css.headerText}>
          <div className={css.actorLine}>
            <span className={css.actorName}>{actorName}</span>
            {appIdentifier !== undefined && appIdentifier !== '' && (
              <span className={css.appMeta}>{appIdentifier}</span>
            )}
          </div>
          <h3 id={titleId} className={css.headline}>
            {t('computerAct.headline', { app: payload.app.name, action: payload.action })}
          </h3>
        </div>
        <div className={css.badges}>
          {intentKey !== undefined && (
            <span
              className={css.intentBadge}
              data-computer-act-intent={payload.declaredIntent}
              data-tone={intentTone}
            >
              {t(intentKey)}
            </span>
          )}
          <span className={css.actionTag} data-computer-act-action={payload.action}>
            {payload.action}
          </span>
          {queueTotal > 1 && (
            <span className={css.queueBadge}>{t('queueCount', { current: 1, total: queueTotal })}</span>
          )}
        </div>
      </div>

      <div className={css.targetRow}>
        <span className={css.metaPair}>
          <span className={css.metaLabel}>{t('computerAct.appLabel')}</span>
          <span className={css.metaValue}>{payload.app.name}</span>
        </span>
        <span className={css.metaPair}>
          <span className={css.metaLabel}>{t('computerAct.targetLabel')}</span>
          <span className={css.metaValue}>{payload.targetLabel}</span>
        </span>
      </div>

      <div className={css.cropSection}>
        {showCropImage ? (
          <div className={css.cropFrame} data-computer-act-crop="">
            <img
              className={css.cropImage}
              src={resolvedSrc}
              alt={t('computerAct.crop.alt', { app: payload.app.name, target: payload.targetLabel })}
              onError={() => { setCropError(true) }}
            />
          </div>
        ) : (
          <div className={css.cropFallback} data-computer-act-crop-fallback="">
            <span className={css.cropFallbackHead}>
              <IconFollowsystemOutlineRegular size={14} />
              <span>{cropLoading ? t('computerAct.crop.loading') : t('computerAct.crop.fallback')}</span>
            </span>
            {payload.targetBounds !== undefined && (
              <span className={css.cropBounds}>
                {t('computerAct.crop.region', {
                  width: Math.round(payload.targetBounds.width),
                  height: Math.round(payload.targetBounds.height),
                  x: Math.round(payload.targetBounds.x),
                  y: Math.round(payload.targetBounds.y),
                })}
              </span>
            )}
          </div>
        )}
      </div>

      <div className={css.whatGoesOut} data-computer-act-outgoing="">
        <div className={css.whatGoesOutHeader}>
          <span className={css.sectionTitle}>{t('computerAct.whatGoesOut')}</span>
          <span className={css.agentSummaryTag}>{t('computerAct.agentSummary')}</span>
        </div>
        <p className={css.summaryText}>{payload.whatGoesOut.summary}</p>
        {untrustedRecipient && (
          <div className={css.untrustedAlert} role="alert" data-untrusted-recipient="">
            <IconWarningTriangleOutlineRegular size={15} className={css.untrustedIcon} />
            <div className={css.untrustedText}>
              <span className={css.untrustedBadge}>{t('computerAct.untrustedRecipient.badge')}</span>
              <span className={css.untrustedDetail}>{t('computerAct.untrustedRecipient.detail')}</span>
            </div>
          </div>
        )}
        {(recipients.length > 0 || (fileName !== undefined && fileName !== '')) && (
          <dl className={css.outgoingDetails}>
            {recipients.length > 0 && (
              <div className={css.outgoingRow}>
                <dt>{t('computerAct.recipients')}</dt>
                <dd>
                  {recipients.map((recipient, index) => (
                    <span
                      key={`${recipient}:${String(index)}`}
                      className={css.recipientPill}
                      data-untrusted={untrustedRecipient ? 'true' : undefined}
                    >
                      {recipient}
                    </span>
                  ))}
                </dd>
              </div>
            )}
            {fileName !== undefined && fileName !== '' && (
              <div className={css.outgoingRow}>
                <dt>{t('computerAct.attachment')}</dt>
                <dd>
                  <span className={css.fileChip} data-computer-act-file="">
                    <IconPaperclipOutlineRegular size={12} />
                    <span>{fileName}</span>
                  </span>
                </dd>
              </div>
            )}
          </dl>
        )}
      </div>

      {locked ? (
        <div className={css.lockedBanner} role="status" data-approval-locked="true">
          <IconShieldOutlineRegular size={15} className={css.lockedIcon} />
          <div className={css.lockedCopy}>
            <span className={css.lockedTitle}>{t('computerAct.locked.title')}</span>
            <span>{lockReason ?? t('computerAct.locked.body')}</span>
          </div>
        </div>
      ) : (
        <div className={css.actions}>
          <Button size="sm" variant="primary" disabled={actionsDisabled} onClick={onAllow}>
            {t('computerAct.allow')}
            <span className={css.key} aria-hidden="true">{t('key.commandEnter')}</span>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={actionsDisabled}
            title={t('computerAct.doItMyself.hint')}
            onClick={onDoItMyself}
          >
            <IconUserOutlineRegular size={14} />
            {t('computerAct.doItMyself')}
          </Button>
          <span className={css.spacer} />
          <Button size="sm" variant="outline" className={css.reject} disabled={actionsDisabled} onClick={onDeny}>
            {t('computerAct.deny')}
            <span className={css.key} aria-hidden="true">{t('key.deny')}</span>
          </Button>
        </div>
      )}
    </section>
  )
}
