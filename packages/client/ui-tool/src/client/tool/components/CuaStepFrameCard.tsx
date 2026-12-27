/** Compact Computer Use step frame card derived purely from persisted Session events and CuaResultMeta. */

import { useEffect, useState, type MouseEvent } from 'react'
import { Button, ImageLightbox,
  IconFollowsystemOutlineRegular, IconGlobeOutlineRegular, IconPlayOutlineRegular, IconRightUpOutlineRegular,
  clockTime, Skeleton,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { MessageImageLoader } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { CuaToolKey } from '../../locales.ts'
import {
  buildFocusFrameDetail, COMPUTER_DOCK_BACK_TO_LIVE_EVENT, COMPUTER_DOCK_FOCUS_FRAME_EVENT,
  resolveFrameAttachmentRef, type ComputerDockBackToLiveDetail, type ComputerDockFocusFrameDetail,
  type CuaStepFrameModel,
} from '../models/cua-step-frame-model.ts'
import css from './CuaStepFrameCard.module.css'

/** Props for {@link CuaStepFrameCard}. */
export interface CuaStepFrameCardProps {
  /** Pure step frame model derived from raw Session events and persisted `CuaResultMeta`. */
  readonly model: CuaStepFrameModel
  /** Localized CUA tool translator. */
  readonly tc: TranslateNS<'toolCua'>
  /** Optional session id attached to Computer Dock navigation payloads. */
  readonly sessionId?: string | undefined
  /** Optional session-authorized durable image loader for rendering frame thumbnails. */
  readonly loadImage?: MessageImageLoader | undefined
  /** Whether this step frame is currently focused in the Computer Dock side panel. */
  readonly focusedInPanel?: boolean | undefined
  /** Invoked when the user clicks "View in the side panel". */
  readonly onFocusInSidePanel?: ((detail: ComputerDockFocusFrameDetail) => void) | undefined
  /** Invoked when the user clicks "Back to live". */
  readonly onBackToLive?: ((detail: ComputerDockBackToLiveDetail) => void) | undefined
}

const KNOWN_ACTION_KEYS: Readonly<Record<string, CuaToolKey>> = {
  click: 'step.action.click',
  double_click: 'step.action.double_click',
  right_click: 'step.action.right_click',
  type: 'step.action.type',
  key: 'step.action.key',
  press_key: 'step.action.press_key',
  scroll: 'step.action.scroll',
  drag: 'step.action.drag',
  screenshot: 'step.action.screenshot',
  snapshot: 'step.action.snapshot',
  navigate: 'step.action.navigate',
  wait: 'step.action.wait',
  back: 'step.action.back',
  tabs: 'step.action.tabs',
}

function localizedActionLabel(method: string, tc: TranslateNS<'toolCua'>): string {
  const key = KNOWN_ACTION_KEYS[method.toLowerCase()]
  return key === undefined ? method : tc(key)
}

function localizedTierLabel(tier: 1 | 2 | 3, tc: TranslateNS<'toolCua'>): string {
  if (tier === 1) return tc('step.tier.1')
  if (tier === 2) return tc('step.tier.2')
  return tc('step.tier.3')
}

function localizedIntentLabel(intent: NonNullable<CuaStepFrameModel['intent']>, tc: TranslateNS<'toolCua'>): string | null {
  switch (intent) {
    case 'send': return tc('step.intent.send')
    case 'submit': return tc('step.intent.submit')
    case 'delete': return tc('step.intent.delete')
    case 'publish': return tc('step.intent.publish')
    case 'pay': return tc('step.intent.pay')
    case 'none': return null
  }
}

function formatStepTime(timestamp: number): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  return clockTime(date)
}

function dispatchWindowEvent(name: string, detail: unknown): void {
  if (typeof globalThis.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return
  globalThis.dispatchEvent(new CustomEvent(name, { detail }))
}

/**
 * Compact step frame card for one browser or computer action. Displays the action badge, target app/label,
 * optional frame thumbnail, annotation marks, unverified-input cue, and Computer Dock side-panel controls.
 * @param props - Step frame model, translator, optional image loader, and side-panel callbacks.
 * @returns The step frame card element.
 */
export function CuaStepFrameCard({
  model, tc, sessionId, loadImage, focusedInPanel, onFocusInSidePanel, onBackToLive,
}: CuaStepFrameCardProps) {
  const [localFocused, setLocalFocused] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const isFocused = focusedInPanel ?? localFocused

  const attachmentRef = resolveFrameAttachmentRef(model)
  const attachmentId = attachmentRef?.attachmentId
  const [frameSrc, setFrameSrc] = useState<string | null>(() => {
    if (attachmentRef === null || loadImage?.peek === undefined) return null
    return loadImage.peek(attachmentRef) ?? null
  })
  const [frameState, setFrameState] = useState<'idle' | 'loading' | 'ready' | 'error'>(() => (
    frameSrc !== null ? 'ready' : attachmentRef !== null && loadImage !== undefined ? 'loading' : 'idle'
  ))

  useEffect(() => {
    const ref = resolveFrameAttachmentRef(model)
    if (ref === null || loadImage === undefined) {
      setFrameSrc(null)
      setFrameState('idle')
      return
    }
    const cached = loadImage.peek?.(ref)
    if (cached !== undefined && cached !== '') {
      setFrameSrc(cached)
      setFrameState('ready')
      return
    }
    let cancelled = false
    setFrameState('loading')
    void loadImage(ref)
      .then((url) => {
        if (cancelled) return
        if (url === '') {
          setFrameSrc(null)
          setFrameState('error')
          return
        }
        setFrameSrc(url)
        setFrameState('ready')
      })
      .catch(() => {
        if (cancelled) return
        setFrameSrc(null)
        setFrameState('error')
      })
    return () => { cancelled = true }
  }, [attachmentId, loadImage, model])

  const actionLabel = localizedActionLabel(model.method, tc)
  const intentLabel = model.intent === undefined ? null : localizedIntentLabel(model.intent, tc)
  const timeText = model.timestamp === undefined ? '' : formatStepTime(model.timestamp)

  const handleFocusInPanel = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    const detail = buildFocusFrameDetail(model, sessionId)
    if (focusedInPanel === undefined) setLocalFocused(true)
    if (onFocusInSidePanel !== undefined) {
      onFocusInSidePanel(detail)
    } else {
      dispatchWindowEvent(COMPUTER_DOCK_FOCUS_FRAME_EVENT, detail)
    }
  }

  const handleBackToLive = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    const detail: ComputerDockBackToLiveDetail = {
      ...(sessionId === undefined ? {} : { sessionId }),
      callId: model.callId,
    }
    if (focusedInPanel === undefined) setLocalFocused(false)
    if (onBackToLive !== undefined) {
      onBackToLive(detail)
    } else {
      dispatchWindowEvent(COMPUTER_DOCK_BACK_TO_LIVE_EVENT, detail)
    }
  }

  return (
    <article
      className={css.card}
      aria-label={tc('step.aria')}
      data-cua-step-frame={model.callId}
      data-cua-surface={model.surface}
      data-focused={isFocused ? 'true' : 'false'}
    >
      <div className={css.header}>
        <span className={css.actionBadge} data-cua-action-badge>
          {model.surface === 'browser'
            ? <IconGlobeOutlineRegular size={12} aria-hidden="true" />
            : <IconFollowsystemOutlineRegular size={12} aria-hidden="true" />}
          <span>{actionLabel}</span>
        </span>
        {model.targetApp !== undefined && (
          <span className={css.appBadge} data-cua-target-app>{model.targetApp}</span>
        )}
        {model.targetLabel !== undefined && (
          <span className={css.targetLabel} title={model.targetLabel} data-cua-target-label>
            {model.targetLabel}
          </span>
        )}
        {model.tier !== undefined && (
          <span className={css.metaPill} data-cua-tier={model.tier}>
            {localizedTierLabel(model.tier, tc)}
          </span>
        )}
        {intentLabel !== null && (
          <span className={css.intentPill} data-cua-intent={model.intent}>
            {intentLabel}
          </span>
        )}
        {timeText !== '' && <span className={css.timestamp}>{timeText}</span>}
      </div>

      {attachmentRef !== null && (
        <div className={css.preview} data-cua-frame-preview>
          {frameState === 'ready' && frameSrc !== null ? (
            <button type="button" className={css.previewOpen} aria-label={tc('step.frameEnlarge')}
              onClick={() => { setEnlarged(true) }}>
              <img
                className={css.previewImage}
                src={frameSrc}
                alt={tc('step.frameAlt', { action: actionLabel })}
                onError={() => {
                  setFrameSrc(null)
                  setFrameState('error')
                }}
              />
            </button>
          ) : (
            frameState === 'loading'
              ? (
                <span role="status" aria-label={tc('step.frameLoading')}>
                  <Skeleton width={160} height={90} />
                </span>
              )
              : <span className={css.previewFallback}>{tc('step.frameUnavailable')}</span>
          )}
        </div>
      )}

      {enlarged && frameSrc !== null && (
        <ImageLightbox
          src={frameSrc}
          alt={tc('step.frameAlt', { action: actionLabel })}
          labels={{ dialog: tc('step.frameEnlarged'), close: tc('step.frameClose') }}
          onClose={() => { setEnlarged(false) }}
        />
      )}

      {model.marks.length > 0 && (
        <div className={css.marksRow} aria-label={tc('step.marksLabel')} data-cua-marks>
          {model.marks.map((mark, index) => (
            <span key={`${mark.label}-${index}`} className={css.markPill}>
              {mark.n === undefined ? mark.label : `#${mark.n} ${mark.label}`}
            </span>
          ))}
        </div>
      )}

      {model.verified === false && (
        <p className={css.unverifiedCue} data-cua-unverified>{tc('step.unverified')}</p>
      )}

      <div className={css.actions}>
        <Button variant="secondary" size="xs" icon={<IconRightUpOutlineRegular size={14} aria-hidden="true" />}
          data-cua-view-in-panel
          data-active={isFocused ? 'true' : 'false'}
          onClick={handleFocusInPanel}
        >
          <span>{isFocused ? tc('step.viewingInPanel') : tc('step.viewInSidePanel')}</span>
        </Button>
        <Button variant="ghost" size="xs" icon={<IconPlayOutlineRegular size={14} aria-hidden="true" />}
          data-cua-back-to-live
          onClick={handleBackToLive}
        >
          <span>{tc('step.backToLive')}</span>
        </Button>
      </div>
    </article>
  )
}
