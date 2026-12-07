/**
 * Morphing Animated SVG Ambient Status Dot rendered into the `shell.ambient` chrome slot.
 * Reflects `idle`, `dreaming`, `heartbeating`, `acting`, `needs-attention`, and `paused`, and toggles
 * {@link ProactiveActivityPanel} on click.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/AmbientStatusDot
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { HomeKey } from '../home/locales.ts'
import type { HomeTranslate } from '../home/model.ts'
import type { HomeOutcome } from '../home/outcome.ts'
import type { ProactiveView } from './outcome.ts'
import { ProactiveActivityPanel } from './ProactiveActivityPanel.tsx'
import type { AmbientPhase, ProactiveSnapshot } from './types.ts'
import css from './AmbientStatusDot.module.css'

/** Visual state rendered by the morphing SVG dot. */
export type AmbientVisualPhase = AmbientPhase | 'paused'

/** Services injected into the `shell.ambient` slot entry. */
export interface AmbientStatusDotInjected {
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  readonly onTakeControl?: ((target: { readonly sessionId: string; readonly surface?: 'browser' | 'desktop' | undefined }) => void) | undefined
}

/** Props of {@link AmbientStatusDot}. */
export interface AmbientStatusDotProps extends AmbientStatusDotInjected {
  readonly t: HomeTranslate
  readonly useProactive: SnapshotSelectorHook<ProactiveView>
}

const PHASE_KEY: Readonly<Record<AmbientVisualPhase, HomeKey>> = {
  idle: 'proactive.phase.idle',
  dreaming: 'proactive.phase.dreaming',
  heartbeating: 'proactive.phase.heartbeating',
  acting: 'proactive.phase.acting',
  'needs-attention': 'proactive.phase.needs-attention',
  paused: 'proactive.phase.paused',
}

const FALLBACK_SNAPSHOT: ProactiveSnapshot = {
  now: 0,
  phase: 'idle',
  paused: false,
  presence: {
    state: 'unknown',
    idleSeconds: 0,
    windowVisible: true,
    windowFocused: true,
    typing: false,
    withinActiveHours: true,
    environmentBusy: false,
    busyReasons: [],
    canInterrupt: true,
    gateReason: 'ready',
    idleOnly: false,
  },
  silentTickCount: 0,
  foldedTicks: [],
  digests: [],
  thoughts: [],
  dreamStatus: { dreaming: false, totalCycles: 0, unconsumedNotes: 0 },
  dreamNotes: [],
  asyncTasks: [],
  environments: [],
  circuitBreakers: [],
}

/**
 * Pure morphing geometric SVG indicator reflecting the current proactive phase.
 * @param props - visual phase to depict.
 * @returns crisp 20x20 inline SVG element with geometric ring and core morphing.
 */
export function AmbientStatusSvg({ phase }: { readonly phase: AmbientVisualPhase }): ReactNode {
  const ringDash = phase === 'dreaming'
    ? '3 3'
    : phase === 'acting'
      ? '14 8 6 8'
      : phase === 'paused'
        ? '2 3'
        : undefined
  return (
    <svg
      className={css.glyph}
      viewBox="0 0 20 20"
      width="20"
      height="20"
      fill="none"
      aria-hidden="true"
      data-ambient-svg={phase}
    >
      <circle
        className={css.ring}
        cx="10"
        cy="10"
        r="7.5"
        stroke="currentColor"
        strokeWidth={phase === 'needs-attention' ? 1.8 : 1.4}
        strokeLinecap="round"
        strokeDasharray={ringDash}
        opacity={phase === 'idle' ? 0.55 : 0.9}
      />
      {phase === 'paused' && (
        <g className={css.core} fill="currentColor">
          <rect x="7.4" y="6.8" width="1.8" height="6.4" rx="0.9" />
          <rect x="10.8" y="6.8" width="1.8" height="6.4" rx="0.9" />
        </g>
      )}
      {phase === 'idle' && (
        <circle className={css.core} cx="10" cy="10" r="3.4" fill="currentColor" />
      )}
      {phase === 'dreaming' && (
        <path
          className={css.core}
          d="M11.6 6.7A3.6 3.6 0 1 0 13.3 12.2A2.9 2.9 0 1 1 11.6 6.7Z"
          fill="currentColor"
        />
      )}
      {phase === 'heartbeating' && (
        <circle className={css.core} cx="10" cy="10" r="3.8" fill="currentColor" />
      )}
      {phase === 'acting' && (
        <rect className={css.core} x="6.7" y="6.7" width="6.6" height="6.6" rx="1.8" fill="currentColor" />
      )}
      {phase === 'needs-attention' && (
        <path
          className={css.core}
          d="M10 5.6L14.2 10L10 14.4L5.8 10Z"
          fill="currentColor"
        />
      )}
    </svg>
  )
}

/**
 * Render the global Ambient Status Dot and its expandable Proactive Activity Feed panel.
 * @param props - translator, live proactive store hook, action runner, and optional Take Control callback.
 * @returns ambient status trigger and popover dialog.
 */
export function AmbientStatusDot({ t, useProactive, run, onTakeControl }: AmbientStatusDotProps): ReactNode {
  const view = useProactive(current => current)
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onPointerDown = (event: PointerEvent): void => {
      const root = anchorRef.current
      if (root !== null && event.target instanceof Node && !root.contains(event.target)) {
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  if (view.status !== 'ready' && !open) return null
  const snapshot = view.status === 'ready' ? view.snapshot : FALLBACK_SNAPSHOT
  const visualPhase: AmbientVisualPhase = snapshot.paused ? 'paused' : snapshot.phase
  const phaseText = t(PHASE_KEY[visualPhase])
  const attentionCount = snapshot.digests.length
    + snapshot.circuitBreakers.filter(item => item.state === 'open').length
  const showCompactLabel = visualPhase !== 'idle' || open

  return (
    <div ref={anchorRef} className={css.anchor}>
      {open && (
        <ProactiveActivityPanel
          t={t}
          snapshot={snapshot}
          run={run}
          onClose={() => { setOpen(false) }}
          onTakeControl={onTakeControl === undefined ? undefined : (target) => {
            setOpen(false)
            onTakeControl(target)
          }}
        />
      )}
      <button
        type="button"
        className={css.trigger}
        data-phase={visualPhase}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t('proactive.buttonAria', { phase: phaseText })}
        onClick={() => { setOpen(prev => !prev) }}
      >
        <AmbientStatusSvg phase={visualPhase} />
        {showCompactLabel && <span className={css.label}>{phaseText}</span>}
        {attentionCount > 0 && <span className={css.badge}>{attentionCount}</span>}
      </button>
    </div>
  )
}
