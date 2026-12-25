/**
 * Top-right chrome Activity trigger (`[🕒]` with morphing vector status indicator) mounted into
 * `sidebar.right.chrome.leading`. Opens the portalled {@link ProactiveActivityPanel} ("活动") popover.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/AmbientStatusDot
 */

import { Button, Tabs } from '@moonweaveai/orsus-client-ui-primitives'
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { HomeKey } from '../home/locales.ts'
import type { HomeTranslate } from '../home/model.ts'
import type { HomeOutcome } from '../home/outcome.ts'
import type { ProactiveView } from './outcome.ts'
import {
  AgentPresencePanel,
  type AgentNavigation,
} from './AgentPresencePanel.tsx'
import { ProactiveActivityPanel, type ActivityJumpTarget } from './ProactiveActivityPanel.tsx'
import type {
  AmbientPhase,
} from './types.ts'
import css from './AmbientStatusDot.module.css'
import { FALLBACK_SNAPSHOT, closing, useTriggerPopover } from './popover.ts'

/** Visual state rendered by the morphing SVG dot. */
export type AmbientVisualPhase = AmbientPhase | 'paused'

/** Services injected into the single unified `sidebar.right.chrome.leading` activity & agent-presence trigger. */
export interface AmbientStatusDotInjected extends AgentNavigation {
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  readonly onTakeControl?: ((target: { readonly sessionId: string; readonly surface?: 'browser' | 'desktop' | undefined }) => void) | undefined
  readonly onOpenTarget?: ((target: ActivityJumpTarget) => void) | undefined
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

/**
 * Pure morphing geometric SVG indicator reflecting the current proactive phase as a sleek `[🕒]` activity glyph.
 * @param props - visual phase to depict.
 * @returns crisp 16x16 inline SVG element with geometric ring, clock hands, and subtle status indicator.
 */
export function AmbientStatusSvg({ phase }: { readonly phase: AmbientVisualPhase }): ReactNode {
  const ringDash = phase === 'dreaming'
    ? '3 2.5'
    : phase === 'acting'
      ? '18 7'
      : phase === 'paused'
        ? '2 2.5'
        : undefined
  return (
    <svg
      className={css.glyph}
      viewBox="0 0 20 20"
      width="16"
      height="16"
      fill="none"
      aria-hidden="true"
      data-ambient-svg={phase}
    >
      <circle
        className={css.ring}
        cx="10"
        cy="10"
        r="7.2"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeDasharray={ringDash}
        opacity={phase === 'idle' ? 0.78 : 0.95}
      />
      {phase === 'paused'
        ? (
          <g className={css.core} fill="currentColor">
            <rect x="7.6" y="6.8" width="1.7" height="6.4" rx="0.85" />
            <rect x="10.7" y="6.8" width="1.7" height="6.4" rx="0.85" />
          </g>
        )
        : (
          <path
            className={css.core}
            d="M10 6.2V10.1L12.7 11.7"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      {phase !== 'idle' && phase !== 'paused' && (
        <circle className={css.statusDot} cx="15.4" cy="4.6" r="2.3" fill="currentColor" />
      )}
    </svg>
  )
}

/**
 * Render the top-right chrome Activity trigger (`[🕒]`) and its portalled `活动` popover.
 * @param props - translator, live proactive store hook, action runner, and navigation callbacks.
 * @returns chrome icon trigger and portalled Activity dialog.
 */
export function AmbientStatusDot({
  t,
  useProactive,
  run,
  onTakeControl,
  onOpenTarget,
  onOpenDm,
  onStartCollab,
  onOpenBrowser,
  onOpenSurface,
  onOpenDeliverable,
}: AmbientStatusDotProps): ReactNode {
  const view = useProactive(current => current)
  const { open, setOpen, anchor, triggerRef, popoverHostRef } = useTriggerPopover(220)
  const [drawerTab, setDrawerTab] = useState<'activity' | 'agents'>('activity')

  const snapshot = view.status === 'ready' ? view.snapshot : FALLBACK_SNAPSHOT
  const visualPhase: AmbientVisualPhase = snapshot.paused ? 'paused' : snapshot.phase
  const phaseText = t(PHASE_KEY[visualPhase])
  const attentionCount = snapshot.digests.length + snapshot.thoughts.length
  const hasAgentsView = (snapshot.agents?.length ?? 0) > 0
    || onOpenSurface !== undefined
    || onOpenBrowser !== undefined

  const close = (): void => { setOpen(false) }
  // The Activity panel is the whole popover, or one of its two tabs.
  const activity = {
    t, snapshot, run,
    onClose: close,
    onTakeControl: closing(close, onTakeControl),
    onOpenTarget: closing(close, onOpenTarget),
  }
  const popover = open && typeof document !== 'undefined'
    ? createPortal(
      <div ref={popoverHostRef}>
        {hasAgentsView ? (
          <div
            className={css.unifiedPopover}
            style={{ top: anchor.top, right: anchor.right, maxHeight: anchor.maxHeight }}
            data-unified-proactive-popover=""
          >
            <Tabs variant="line" className={css.unifiedTabs} ariaLabel={t('proactive.panelTitle')} value={drawerTab}
              onChange={(id) => { setDrawerTab(id === 'agents' ? 'agents' : 'activity') }}
              tabs={[{ id: 'activity', label: t('proactive.tabs.activity') }, { id: 'agents', label: t('proactive.tabs.agents') }]} />
            <div className={css.unifiedBody}>
              {drawerTab === 'activity' ? (
                <ProactiveActivityPanel
                  {...activity}
                  style={{ position: 'static', width: '100%', maxHeight: 'none', boxShadow: 'none', borderRadius: 0 }}
                />
              ) : (
                <AgentPresencePanel
                  t={t}
                  snapshot={snapshot}
                  run={run}
                  embedded
                  onOpenDm={closing(close, onOpenDm)}
                  onStartCollab={closing(close, onStartCollab)}
                  onOpenBrowser={onOpenBrowser}
                  onOpenSurface={onOpenSurface}
                  onOpened={close}
                  onOpenDeliverable={closing(close, onOpenDeliverable)}
                />
              )}
            </div>
          </div>
        ) : (
          <ProactiveActivityPanel
            {...activity}
            style={{ top: anchor.top, right: anchor.right, maxHeight: anchor.maxHeight }}
          />
        )}
      </div>,
      document.body,
    )
    : null

  // An idle, empty status has nothing to report, so the page header keeps only its own actions.
  if (!open && visualPhase === 'idle' && attentionCount === 0) return null
  return (
    <div className={css.anchor}>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        className={css.trigger}
        data-phase={visualPhase}
        data-active={open ? 'true' : undefined}
        data-proactive-activity-trigger=""
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t('proactive.buttonAria', { phase: phaseText })}
        onClick={() => { setOpen(prev => !prev) }}
      >
        <AmbientStatusSvg phase={visualPhase} />
        {attentionCount > 0 && <span className={css.dotBadge} aria-hidden="true" />}
      </Button>
      {popover}
    </div>
  )
}
