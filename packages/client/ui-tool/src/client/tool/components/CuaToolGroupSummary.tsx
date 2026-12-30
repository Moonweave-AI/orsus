/** Collapsible native summary for consecutive browser or computer step frames. */

import { useState } from 'react'
import { Button,
  IconChevronRightOutlineRegular, IconFollowsystemOutlineRegular, IconGlobeOutlineRegular,
  IconPlayOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { MessageImageLoader } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import {
  COMPUTER_DOCK_BACK_TO_LIVE_EVENT, COMPUTER_DOCK_FOCUS_FRAME_EVENT,
  isRepeatUnannotatedFrame,
  type ComputerDockBackToLiveDetail, type ComputerDockFocusFrameDetail,
  type CuaStepFrameModel, type CuaSurfaceKind,
} from '../models/cua-step-frame-model.ts'
import { CuaStepFrameCard } from './CuaStepFrameCard.tsx'
import css from './CuaToolGroupSummary.module.css'

/** Props for {@link CuaToolGroupSummary}. */
export interface CuaToolGroupSummaryProps {
  /** Whether this group summarizes browser steps or computer steps. */
  readonly surface: CuaSurfaceKind
  /** Ordered persisted step frame models collapsed under this summary header. */
  readonly steps: readonly CuaStepFrameModel[]
  /** Localized CUA tool translator. */
  readonly tc: TranslateNS<'toolCua'>
  /** Optional owning session id passed through to Computer Dock navigation events. */
  readonly sessionId?: string | undefined
  /** Optional session-authorized durable image loader. */
  readonly loadImage?: MessageImageLoader | undefined
  /** Initial disclosure state (defaults to collapsed). */
  readonly defaultOpen?: boolean | undefined
  /** Whether a live side-panel viewport is available for `[View in the side panel]` / `[Back to live]` controls. */
  readonly showDockControls?: boolean | undefined
  /** Invoked when a step frame is focused in the Computer Dock side panel. */
  readonly onFocusInSidePanel?: ((detail: ComputerDockFocusFrameDetail) => void) | undefined
  /** Invoked when the user returns the Computer Dock to live view. */
  readonly onBackToLive?: ((detail: ComputerDockBackToLiveDetail) => void) | undefined
}

/**
 * Format the readable localized summary header for a browser or computer tool group.
 * @param surface - Surface kind (`'browser'` or `'computer'`).
 * @param count - Number of consecutive steps in the group.
 * @param tc - Localized CUA tool translator.
 * @returns Readable summary label (e.g. `"Used the browser · 4 steps"`).
 */
export function formatCuaGroupSummary(
  surface: CuaSurfaceKind,
  count: number,
  tc: TranslateNS<'toolCua'>,
): string {
  if (surface === 'browser') {
    return count === 1 ? tc('group.browserOne') : tc('group.browser', { count })
  }
  return count === 1 ? tc('group.computerOne') : tc('group.computer', { count })
}

function dispatchWindowEvent(name: string, detail: unknown): void {
  if (typeof globalThis.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return
  globalThis.dispatchEvent(new CustomEvent(name, { detail }))
}

/**
 * Collapsible native summary grouping consecutive browser or computer steps into a readable header
 * (`"Used the browser · N steps"` / `"Used this computer · N steps"`), expandable to inspect each step frame.
 * @param props - Group surface, step models, translator, and dock callbacks.
 * @returns Collapsible group container, or `null` when `steps` is empty.
 */
export function CuaToolGroupSummary({
  surface, steps, tc, sessionId, loadImage, defaultOpen = false, showDockControls = true,
  onFocusInSidePanel, onBackToLive,
}: CuaToolGroupSummaryProps) {
  const [open, setOpen] = useState(defaultOpen)
  const [focusedCallId, setFocusedCallId] = useState<string | null>(null)

  if (steps.length === 0) return null

  const label = formatCuaGroupSummary(surface, steps.length, tc)

  const handleFocus = (detail: ComputerDockFocusFrameDetail): void => {
    setFocusedCallId(detail.callId)
    if (onFocusInSidePanel !== undefined) {
      onFocusInSidePanel(detail)
    } else {
      dispatchWindowEvent(COMPUTER_DOCK_FOCUS_FRAME_EVENT, detail)
    }
  }

  const handleBackToLive = (detail: ComputerDockBackToLiveDetail): void => {
    setFocusedCallId(null)
    if (onBackToLive !== undefined) {
      onBackToLive(detail)
    } else {
      dispatchWindowEvent(COMPUTER_DOCK_BACK_TO_LIVE_EVENT, detail)
    }
  }

  return (
    <section className={css.group} data-cua-tool-group={surface} data-step-count={steps.length}>
      <div className={css.headerRow}>
        <button
          type="button"
          className={css.toggle}
          aria-expanded={open}
          aria-label={open ? tc('group.collapseAria', { label }) : tc('group.expandAria', { label })}
          data-cua-group-toggle
          onClick={() => { setOpen(prev => !prev) }}
        >
          <span className={css.icon} aria-hidden="true">
            {surface === 'browser'
              ? <IconGlobeOutlineRegular size={14} />
              : <IconFollowsystemOutlineRegular size={14} />}
          </span>
          <span className={css.label}>{label}</span>
          <span className={css.chevron} data-open={open ? 'true' : 'false'} aria-hidden="true">
            <IconChevronRightOutlineRegular size={12} />
          </span>
        </button>

        {focusedCallId !== null && (
          <Button variant="ghost" size="xs" icon={<IconPlayOutlineRegular size={14} aria-hidden="true" />}
            data-cua-group-back-to-live
            onClick={() => {
              handleBackToLive({
                ...(sessionId === undefined ? {} : { sessionId }),
                callId: focusedCallId,
              })
            }}
          >
            <span>{tc('step.backToLive')}</span>
          </Button>
        )}
      </div>

      {open && (
        <div className={css.list} data-cua-group-steps>
          {steps.map((step, index) => (
            <CuaStepFrameCard
              key={step.callId}
              model={step}
              tc={tc}
              sessionId={sessionId}
              loadImage={loadImage}
              hideFramePreview={isRepeatUnannotatedFrame(step, steps[index - 1])}
              showDockControls={showDockControls}
              focusedInPanel={focusedCallId === step.callId}
              onFocusInSidePanel={handleFocus}
              onBackToLive={handleBackToLive}
            />
          ))}
        </div>
      )}
    </section>
  )
}
