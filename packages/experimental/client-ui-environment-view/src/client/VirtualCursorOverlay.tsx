/**
 * Hardware-accelerated SVG/CSS synthetic cursor overlay rendered over browser screencast and VNC surfaces.
 * Driven by live `cua/activity` cursor frames without interfering with human pointer events (`pointer-events: none`).
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/VirtualCursorOverlay
 */

import type { ReactNode } from 'react'
import { ActivityGlyph, type AgentActivityKind } from '@moonweaveai/orsus-client-ui-primitives'
import type { VirtualCursorActionStatus, VirtualCursorState } from '../types.ts'
import css from './environment-view.module.css'

/** Localized status labels rendered beside the Agent name pill in {@link VirtualCursorOverlay}. */
export interface VirtualCursorLabels {
  /** Accessible overlay container label. */
  readonly ariaLabel: string
  /** Map from each cursor action status to its localized short text. */
  readonly status: Readonly<Record<VirtualCursorActionStatus, string>>
}

/** Props of {@link VirtualCursorOverlay}. */
export interface VirtualCursorOverlayProps {
  /** Live cursor state pushed by the Host; `undefined` renders nothing. */
  readonly cursor: VirtualCursorState | undefined
  /** Optional viewport dimensions overriding `cursor.viewportWidth/Height` for percentage scaling. */
  readonly viewport?: { readonly width: number; readonly height: number } | undefined
  /** Localized labels owned by `locales.ts`. */
  readonly labels: VirtualCursorLabels
}

const ACTIVITIES = {
  thinking: 'thinking', clicking: 'click', typing: 'type', scrolling: 'scroll', dragging: 'drag', hovering: 'move',
  idle: 'waiting',
} satisfies Record<VirtualCursorActionStatus, AgentActivityKind>

function toPercent(value: number, span: number | undefined): number {
  if (span !== undefined && span > 0) {
    return Math.min(100, Math.max(0, (value / span) * 100))
  }
  if (value >= 0 && value <= 1) return value * 100
  return Math.min(100, Math.max(0, value))
}

/**
 * Render the smooth interpolated synthetic Agent cursor, name pill, action status, target bounding box,
 * and click ripple animation directly above a live browser or container VNC surface.
 * @param props - live cursor coordinates, viewport reference size, and localized status labels.
 * @returns click-through overlay element or `null` when idle/absent.
 */
export function VirtualCursorOverlay({ cursor, viewport, labels }: VirtualCursorOverlayProps): ReactNode {
  if (cursor === undefined) return null
  const refWidth = cursor.viewportWidth ?? viewport?.width
  const refHeight = cursor.viewportHeight ?? viewport?.height
  const leftPct = toPercent(cursor.x, refWidth)
  const topPct = toPercent(cursor.y, refHeight)
  const prevLeftPct = cursor.prevX === undefined ? undefined : toPercent(cursor.prevX, refWidth)
  const prevTopPct = cursor.prevY === undefined ? undefined : toPercent(cursor.prevY, refHeight)
  const showTrajectory = prevLeftPct !== undefined && prevTopPct !== undefined
    && Math.hypot(leftPct - prevLeftPct, topPct - prevTopPct) > 2
  const statusText = labels.status[cursor.status]
  const bounds = cursor.targetBounds
  const targetMetaParts = [cursor.targetLabel, cursor.targetRole].filter((part): part is string => part !== undefined && part !== '')
  const targetMetaText = targetMetaParts.length > 0 ? targetMetaParts.join(' · ') : undefined

  return (
    <div
      className={css.cursorLayer}
      role="presentation"
      aria-label={labels.ariaLabel}
      data-virtual-cursor=""
      data-cursor-status={cursor.status}
    >
      {showTrajectory && (
        <svg
          className={css.cursorTrajectory}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          data-cursor-trajectory=""
          aria-hidden="true"
        >
          <defs>
            <linearGradient
              id="cua-trajectory-grad"
              x1={`${prevLeftPct}%`}
              y1={`${prevTopPct}%`}
              x2={`${leftPct}%`}
              y2={`${topPct}%`}
            >
              <stop offset="0%" stopColor="var(--dsw-accent-text)" stopOpacity="0.15" />
              <stop offset="100%" stopColor="var(--dsw-accent-text)" stopOpacity="0.9" />
            </linearGradient>
          </defs>
          <line
            x1={prevLeftPct}
            y1={prevTopPct}
            x2={leftPct}
            y2={topPct}
            stroke="url(#cua-trajectory-grad)"
            strokeWidth="0.45"
            strokeDasharray="1.8 1.2"
            strokeLinecap="round"
          />
          <circle cx={prevLeftPct} cy={prevTopPct} r="0.6" fill="var(--dsw-accent-text)" fillOpacity="0.45" />
        </svg>
      )}
      {bounds !== undefined && refWidth !== undefined && refHeight !== undefined && refWidth > 0 && refHeight > 0 && (
        <div
          className={css.cursorHighlight}
          data-cursor-highlight=""
          style={{
            left: `${toPercent(bounds.x, refWidth)}%`,
            top: `${toPercent(bounds.y, refHeight)}%`,
            width: `${Math.min(100, (bounds.width / refWidth) * 100)}%`,
            height: `${Math.min(100, (bounds.height / refHeight) * 100)}%`,
          }}
        >
          <span className={css.cursorCornerTL} aria-hidden="true" />
          <span className={css.cursorCornerTR} aria-hidden="true" />
          <span className={css.cursorCornerBL} aria-hidden="true" />
          <span className={css.cursorCornerBR} aria-hidden="true" />
          {targetMetaText !== undefined && (
            <span className={css.cursorTargetPill} data-cursor-target-pill="">
              {targetMetaText}
            </span>
          )}
        </div>
      )}
      <div
        className={css.cursorAnchor}
        data-cursor-pointer=""
        style={{
          left: `${leftPct}%`,
          top: `${topPct}%`,
        }}
      >
        {cursor.status === 'clicking' && (
          <span key={cursor.clickSeq} className={css.cursorRipple} data-cursor-ripple="" aria-hidden="true" />
        )}
        <svg
          className={css.cursorSvg}
          width="20"
          height="22"
          viewBox="0 0 20 22"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2 1.5L2 18.2L6.4 14.1L9.7 20.5L12.4 19.1L9.2 12.8L15.2 12.5L2 1.5Z"
            fill="currentColor"
            stroke="var(--dsw-alias-bg-base)"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
        <span className={css.cursorBadge} data-cursor-badge="">
          <span className={css.cursorAgent}>{cursor.agentName}</span>
          <ActivityGlyph kind={ACTIVITIES[cursor.status]} size={11} still={cursor.status === 'idle'} />
          <span className={css.cursorSep} aria-hidden="true">·</span>
          <span className={css.cursorStatus}>{statusText}</span>
          {bounds === undefined && targetMetaText !== undefined && (
            <>
              <span className={css.cursorSep} aria-hidden="true">·</span>
              <span className={css.cursorTargetInline} data-cursor-target-pill="">{targetMetaText}</span>
            </>
          )}
          {cursor.tier !== undefined && <span className={css.cursorTier}>{cursor.tier}</span>}
        </span>
      </div>
    </div>
  )
}
