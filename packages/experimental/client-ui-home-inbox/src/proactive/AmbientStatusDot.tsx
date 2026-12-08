/**
 * Top-right chrome Activity trigger (`[🕒]` with morphing vector status indicator) mounted into
 * `sidebar.right.chrome.leading`. Opens the portalled {@link ProactiveActivityPanel} ("活动") popover.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/AmbientStatusDot
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { HomeKey } from '../home/locales.ts'
import type { HomeTranslate } from '../home/model.ts'
import type { HomeOutcome } from '../home/outcome.ts'
import type { ProactiveView } from './outcome.ts'
import {
  AgentPresencePanel,
  type AgentComputerSurface,
} from './AgentPresencePanel.tsx'
import { ProactiveActivityPanel, type ActivityJumpTarget } from './ProactiveActivityPanel.tsx'
import type {
  AmbientPhase,
  ProactiveAgentPresence,
  ProactiveDeliverableEntry,
  ProactiveSnapshot,
} from './types.ts'
import css from './AmbientStatusDot.module.css'

/** Visual state rendered by the morphing SVG dot. */
export type AmbientVisualPhase = AmbientPhase | 'paused'

/** Services injected into the single unified `sidebar.right.chrome.leading` activity & agent-presence trigger. */
export interface AmbientStatusDotInjected {
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  readonly onTakeControl?: ((target: { readonly sessionId: string; readonly surface?: 'browser' | 'desktop' | undefined }) => void) | undefined
  readonly onOpenTarget?: ((target: ActivityJumpTarget) => void) | undefined
  readonly onOpenDm?: ((agent: ProactiveAgentPresence) => void) | undefined
  readonly onStartCollab?: ((agent: ProactiveAgentPresence) => void) | undefined
  readonly onOpenBrowser?: ((agent: ProactiveAgentPresence) => void) | undefined
  readonly onOpenSurface?: ((agent: ProactiveAgentPresence, surface: AgentComputerSurface) => void) | undefined
  readonly onOpenDeliverable?: ((deliverable: ProactiveDeliverableEntry) => void) | undefined
}

/** Props of {@link AmbientStatusDot}. */
export interface AmbientStatusDotProps extends AmbientStatusDotInjected {
  readonly t: HomeTranslate
  readonly useProactive: SnapshotSelectorHook<ProactiveView>
}

interface PopoverAnchor {
  readonly top: number
  readonly right: number
  readonly maxHeight: number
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

function measurePopoverAnchor(trigger: HTMLElement | null): PopoverAnchor {
  const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
  if (trigger === null) {
    return { top: 48, right: 12, maxHeight: Math.max(240, viewportHeight - 64) }
  }
  const rect = trigger.getBoundingClientRect()
  const top = Math.min(Math.max(12, Math.round(rect.bottom + 8)), Math.max(12, viewportHeight - 180))
  const right = Math.max(12, Math.round(viewportWidth - rect.right))
  return {
    top,
    right,
    maxHeight: Math.max(220, viewportHeight - top - 16),
  }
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
  const [open, setOpen] = useState(false)
  const [drawerTab, setDrawerTab] = useState<'activity' | 'agents'>('activity')
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverHostRef = useRef<HTMLDivElement | null>(null)
  const [anchor, setAnchor] = useState<PopoverAnchor>(() => measurePopoverAnchor(null))

  useLayoutEffect(() => {
    if (!open) return undefined
    const update = (): void => { setAnchor(measurePopoverAnchor(triggerRef.current)) }
    update()
    window.addEventListener('resize', update)
    return () => { window.removeEventListener('resize', update) }
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) === true) return
      if (popoverHostRef.current?.contains(target) === true) return
      setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  const snapshot = view.status === 'ready' ? view.snapshot : FALLBACK_SNAPSHOT
  const visualPhase: AmbientVisualPhase = snapshot.paused ? 'paused' : snapshot.phase
  const phaseText = t(PHASE_KEY[visualPhase])
  const attentionCount = snapshot.digests.length + snapshot.thoughts.length
  const hasAgentsView = (snapshot.agents?.length ?? 0) > 0
    || onOpenSurface !== undefined
    || onOpenBrowser !== undefined

  const popover = open && typeof document !== 'undefined'
    ? createPortal(
      <div ref={popoverHostRef}>
        {hasAgentsView ? (
          <div
            className={css.unifiedPopover}
            style={{ top: anchor.top, right: anchor.right, maxHeight: anchor.maxHeight }}
            data-unified-proactive-popover=""
          >
            <div className={css.unifiedTabs} role="tablist" aria-label={t('proactive.panelTitle')}>
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === 'activity'}
                className={css.unifiedTab}
                data-selected={drawerTab === 'activity' ? 'true' : undefined}
                onClick={() => { setDrawerTab('activity') }}
              >
                {t('proactive.tabs.activity')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === 'agents'}
                className={css.unifiedTab}
                data-selected={drawerTab === 'agents' ? 'true' : undefined}
                onClick={() => { setDrawerTab('agents') }}
              >
                {t('proactive.tabs.agents')}
              </button>
            </div>
            <div className={css.unifiedBody}>
              {drawerTab === 'activity' ? (
                <ProactiveActivityPanel
                  t={t}
                  snapshot={snapshot}
                  run={run}
                  style={{ position: 'static', width: '100%', maxHeight: 'none', boxShadow: 'none', borderRadius: 0 }}
                  onClose={() => { setOpen(false) }}
                  onTakeControl={onTakeControl === undefined ? undefined : (target) => {
                    setOpen(false)
                    onTakeControl(target)
                  }}
                  onOpenTarget={onOpenTarget === undefined ? undefined : (target) => {
                    setOpen(false)
                    onOpenTarget(target)
                  }}
                />
              ) : (
                <AgentPresencePanel
                  t={t}
                  snapshot={snapshot}
                  run={run}
                  embedded
                  onOpenDm={onOpenDm === undefined ? undefined : (agent) => {
                    setOpen(false)
                    onOpenDm(agent)
                  }}
                  onStartCollab={onStartCollab === undefined ? undefined : (agent) => {
                    setOpen(false)
                    onStartCollab(agent)
                  }}
                  onOpenBrowser={onOpenBrowser === undefined ? undefined : (agent) => {
                    setOpen(false)
                    onOpenBrowser(agent)
                  }}
                  onOpenSurface={onOpenSurface === undefined ? undefined : (agent, surface) => {
                    setOpen(false)
                    onOpenSurface(agent, surface)
                  }}
                  onOpenDeliverable={onOpenDeliverable === undefined ? undefined : (item) => {
                    setOpen(false)
                    onOpenDeliverable(item)
                  }}
                />
              )}
            </div>
          </div>
        ) : (
          <ProactiveActivityPanel
            t={t}
            snapshot={snapshot}
            run={run}
            style={{ top: anchor.top, right: anchor.right, maxHeight: anchor.maxHeight }}
            onClose={() => { setOpen(false) }}
            onTakeControl={onTakeControl === undefined ? undefined : (target) => {
              setOpen(false)
              onTakeControl(target)
            }}
            onOpenTarget={onOpenTarget === undefined ? undefined : (target) => {
              setOpen(false)
              onOpenTarget(target)
            }}
          />
        )}
      </div>,
      document.body,
    )
    : null

  return (
    <div className={css.anchor}>
      <button
        ref={triggerRef}
        type="button"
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
      </button>
      {popover}
    </div>
  )
}
