/** Live Flow Affect-UI views: Agent Lanes, Trace Waterfall, Agent Metro Map, Agent Loop, and Agent State Machine. */

import { memo, useEffect, useMemo, useState } from 'react'
import type {
  SwarmAgentState,
  SwarmSpanKind,
  SwarmSpanSnapshot,
} from '@moonweaveai/orsus-experimental-agent-team/client'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS, TeamKey } from '../locales.ts'
import {
  resolveSwarmAgent,
  type NormalizedSwarmSpan,
  type SwarmAgentNode,
  type SwarmSourceKind,
  type SwarmViewModel,
} from '../swarm-data.ts'
import { useVirtualWindow } from '../virtual-window.ts'
import css from '../SwarmWorkbench.module.css'

/** Optional interactive callbacks shared by {@link SwarmViewProps} and the workbench container. */
export interface SwarmViewCallbacks {
  /** Optional callback to open one member's conversation session. */
  readonly onOpenAgent?: (agent: SwarmAgentNode) => void
  /** Optional callback to settle an inline Inbox approval item (`Approve` / `Deny`). */
  readonly onDecideApproval?: (waitingId: string, decision: 'approved' | 'denied') => Promise<void> | void
  /** Optional callback to open an Org-managed agent's permissions & profile in `组织与智能体`. */
  readonly onConfigureAgent?: (agent: SwarmAgentNode) => void
  /** Optional callback to adopt an ephemeral legacy specialist into `组织与智能体` with Lead-capped permissions. */
  readonly onAdoptAgent?: (agent: SwarmAgentNode) => Promise<void> | void
  /** Optional callback to navigate directly to the originating surface of a cross-surface wave or run. */
  readonly onNavigateSource?: (sourceKind: SwarmSourceKind, sourceId: string) => void
  /** Optional callback to confirm a waiting `HumanActor` elicitation gate step. */
  readonly onConfirmHumanGate?: (waveId: string, stepId: string) => Promise<void> | void
}

/** Shared props for every Affect-UI swarm view component. */
export interface SwarmViewProps extends SwarmViewCallbacks {
  /** Normalized unified Org + Swarm view-model. */
  readonly model: SwarmViewModel
  /** Localized translation function bound to `agent-team`. */
  readonly t: TranslateNS<typeof NS>
  /** True when the user is inspecting a historical (non-live) timeline interval. */
  readonly isHistorical?: boolean
}

/**
 * Format an SVG cubic Bezier path command between two points with explicit control points.
 * @param x1 - Start X coordinate.
 * @param y1 - Start Y coordinate.
 * @param cx1 - First control point X coordinate.
 * @param cy1 - First control point Y coordinate.
 * @param cx2 - Second control point X coordinate.
 * @param cy2 - Second control point Y coordinate.
 * @param x2 - End X coordinate.
 * @param y2 - End Y coordinate.
 * @returns An SVG path `d` attribute string.
 */
export function formatCubicBezier(
  x1: number,
  y1: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x2: number,
  y2: number,
): string {
  const pts = [
    x1.toFixed(1), y1.toFixed(1),
    cx1.toFixed(1), cy1.toFixed(1),
    cx2.toFixed(1), cy2.toFixed(1),
    x2.toFixed(1), y2.toFixed(1),
  ]
  return ['M', pts[0], pts[1], 'C', pts[2], `${pts[3]},`, pts[4], `${pts[5]},`, pts[6], pts[7]].join(' ')
}

/**
 * Resolve the locale dictionary key for a cross-surface {@link SwarmSourceKind}.
 * @param kind - originating surface kind.
 * @returns matching `agent-team` locale key.
 */
export function sourceKindLabelKey(kind: SwarmSourceKind): TeamKey {
  switch (kind) {
    case 'group': return 'source.group'
    case 'session': return 'source.session'
    case 'task': return 'source.task'
    case 'goal': return 'source.goal'
  }
}

/**
 * Resolve the semantic CSS classes for a clickable cross-surface Source Badge button.
 * @param kind - originating surface kind.
 * @returns combined CSS class names.
 */
export function sourceBadgeClass(kind: SwarmSourceKind): string {
  switch (kind) {
    case 'group': return `${css.sourceBadgeBtn} ${css.sourceBadgeGroup}`
    case 'session': return `${css.sourceBadgeBtn} ${css.sourceBadgeSession}`
    case 'task': return `${css.sourceBadgeBtn} ${css.sourceBadgeTask}`
    case 'goal': return `${css.sourceBadgeBtn} ${css.sourceBadgeGoal}`
  }
}

const SPAN_ACCENT: Record<SwarmSpanKind, string> = {
  orchestrator: 'var(--aui-slate)',
  worker: 'var(--aui-violet)',
  tool: 'var(--aui-teal)',
  handoff: 'var(--aui-blue)',
  synthesis: 'var(--aui-green)',
}

const METRO_COLORS = ['#3b82f6', '#8b5cf6', '#14b8a6', '#f59e0b', '#10b981', '#64748b'] as const

function spanKindKey(kind: SwarmSpanKind): TeamKey {
  switch (kind) {
    case 'orchestrator': return 'span.orchestrator'
    case 'worker': return 'span.worker'
    case 'tool': return 'span.tool'
    case 'handoff': return 'span.handoff'
    case 'synthesis': return 'span.synthesis'
  }
}

function stateLabelKey(state: SwarmAgentState): TeamKey {
  switch (state) {
    case 'idle': return 'state.idle'
    case 'planning': return 'state.planning'
    case 'executing': return 'state.executing'
    case 'handoff': return 'state.handoff'
    case 'waiting': return 'state.waiting'
    case 'verifying': return 'state.verifying'
    case 'done': return 'state.done'
    case 'error': return 'state.error'
  }
}

function statusDotClass(status: SwarmAgentNode['status'], waitingCount = 0): string {
  if (waitingCount > 0) return `${css.statusDot} ${css.statusDotWaiting}`
  switch (status) {
    case 'running':
    case 'provisioning': return `${css.statusDot} ${css.statusDotRunning}`
    case 'failed': return `${css.statusDot} ${css.statusDotError}`
    case 'inactive': return css.statusDot ?? ''
  }
}

function spanPillClass(kind: SwarmSpanKind): string {
  switch (kind) {
    case 'worker': return `${css.pill} ${css.pillViolet}`
    case 'tool': return `${css.pill} ${css.pillTeal}`
    case 'handoff': return `${css.pill} ${css.pillBlue}`
    case 'synthesis': return `${css.pill} ${css.pillGreen}`
    case 'orchestrator': return css.pill ?? ''
  }
}

function agentDisplayByName(model: SwarmViewModel, raw: string): string {
  return resolveSwarmAgent(model, raw)?.displayName ?? raw
}

/** Packed span geometry assigned to a non-overlapping horizontal sub-track. */
export interface PackedLaneSpan {
  readonly span: NormalizedSwarmSpan
  readonly leftPct: number
  readonly widthPct: number
  readonly isRunningSpan: boolean
  readonly rowTrack: number
}

/**
 * Greedily pack an agent's timeline spans into non-overlapping horizontal sub-tracks.
 * @param spans - spans belonging to one agent lane.
 * @param minMs - timeline start timestamp in milliseconds.
 * @param spanMs - total timeline duration in milliseconds.
 * @param isLive - whether the swarm session is currently running.
 * @returns packed span geometries and total sub-track count.
 */
export function packLaneSpans(
  spans: readonly NormalizedSwarmSpan[],
  minMs: number,
  spanMs: number,
  isLive: boolean,
): { readonly items: readonly PackedLaneSpan[]; readonly trackCount: number } {
  const safeSpanMs = Math.max(1, spanMs)
  const measured = spans.map((span) => {
    const isRunningSpan = isLive && span.status === 'running'
    const rawLeft = ((span.startMs - minMs) / safeSpanMs) * 100
    const leftPct = Math.max(0, Math.min(92, rawLeft))
    const endDelta = span.endMs !== undefined && span.endMs >= span.startMs
      ? span.endMs - span.startMs
      : undefined
    const duration = Math.max(1, endDelta ?? span.durationMs ?? 1)
    const widthPct = isRunningSpan
      ? Math.max(10, 99 - leftPct)
      : Math.max(6, Math.min(100 - leftPct, (duration / safeSpanMs) * 100))
    const startMs = span.startMs
    const endMs = isRunningSpan
      ? Number.POSITIVE_INFINITY
      : (span.endMs !== undefined && span.endMs >= span.startMs ? span.endMs : startMs + duration)
    return { span, leftPct, widthPct, isRunningSpan, startMs, endMs }
  }).toSorted((a, b) =>
    a.startMs - b.startMs || b.endMs - a.endMs || a.span.id.localeCompare(b.span.id))

  const trackEndsMs: number[] = []
  const items: PackedLaneSpan[] = []
  for (const entry of measured) {
    let assignedTrack = -1
    for (let i = 0; i < trackEndsMs.length; i += 1) {
      const end = trackEndsMs[i]
      if (end !== undefined && end <= entry.startMs) {
        assignedTrack = i
        break
      }
    }
    if (assignedTrack === -1) {
      assignedTrack = trackEndsMs.length
      trackEndsMs.push(entry.endMs)
    } else {
      trackEndsMs[assignedTrack] = entry.endMs
    }
    items.push({
      span: entry.span,
      leftPct: entry.leftPct,
      widthPct: entry.widthPct,
      isRunningSpan: entry.isRunningSpan,
      rowTrack: assignedTrack,
    })
  }
  return { items, trackCount: Math.max(1, trackEndsMs.length) }
}

const REAL_EPOCH_FLOOR_MS = 946_684_800_000 // 2000-01-01T00:00:00.000Z
const RECENT_SESSION_WINDOW_MS = 10 * 60 * 1_000

/**
 * Format a duration in milliseconds into an unambiguous, localized human-readable label
 * (`850ms` / `850 毫秒`, `4.2s` / `4.2 秒`, `2m 55s` / `2 分 55 秒`, `1h 05m` / `1 小时 05 分`).
 * @param ms - duration in milliseconds.
 * @param t - localized translator bound to `agent-team`.
 * @returns unambiguous localized duration label.
 */
export function formatHumanDuration(ms: number, t: TranslateNS<typeof NS>): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0)
  if (safe < 1_000) {
    return t('duration.ms', { value: String(Math.round(safe)) })
  }
  if (safe < 60_000) {
    const tenths = Math.round((safe / 1_000) * 10) / 10
    if (tenths < 60) {
      const value = Number.isInteger(tenths) ? String(tenths) : tenths.toFixed(1)
      return t('duration.sec', { value })
    }
  }
  const totalSeconds = Math.round(safe / 1_000)
  if (totalSeconds < 3_600) {
    const mins = Math.floor(totalSeconds / 60)
    const secs = totalSeconds % 60
    return secs === 0
      ? t('duration.min', { min: String(mins) })
      : t('duration.minSec', { min: String(mins), sec: String(secs) })
  }
  const totalMinutes = Math.floor(totalSeconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  return t('duration.hourMin', { hours: String(hours), mins: String(mins).padStart(2, '0') })
}

/**
 * Format one epoch timestamp as local wall-clock `HH:mm:ss`.
 * @param tsMs - epoch timestamp in milliseconds.
 * @returns local wall-clock time string (`HH:mm:ss`).
 */
export function formatWallClockTime(tsMs: number): string {
  const date = new Date(tsMs)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

function isSameLocalCalendarDay(leftMs: number, rightMs: number): boolean {
  const left = new Date(leftMs)
  const right = new Date(rightMs)
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate()
}

/**
 * Format one epoch timestamp as local wall-clock `HH:mm:ss`, prepending `MM-DD` when the
 * timestamp represents a real calendar date different from `referenceMs`.
 * @param tsMs - target epoch timestamp in milliseconds.
 * @param referenceMs - current wall-clock timestamp in milliseconds.
 * @returns formatted local wall-clock label.
 */
export function formatWallClockTick(tsMs: number, referenceMs: number): string {
  const hms = formatWallClockTime(tsMs)
  if (tsMs >= REAL_EPOCH_FLOOR_MS && !isSameLocalCalendarDay(tsMs, referenceMs)) {
    const date = new Date(tsMs)
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${month}-${day} ${hms}`
  }
  return hms
}

const MAX_LANE_SPANS_DIRECT = 120
const TARGET_LANE_CLUSTER_BUCKETS = 72
const MAX_LANE_HANDOFF_PILLS = 60

interface AggregatedLaneItem {
  readonly packed: PackedLaneSpan
  readonly clusterCount: number
}

function aggregatePackedLaneSpans(
  spans: readonly NormalizedSwarmSpan[],
  axisStartMs: number,
  axisSpanMs: number,
  isLive: boolean,
  selectedSpanId: string | null,
): { readonly items: readonly AggregatedLaneItem[]; readonly trackCount: number } {
  if (spans.length <= MAX_LANE_SPANS_DIRECT) {
    const packed = packLaneSpans(spans, axisStartMs, axisSpanMs, isLive)
    return {
      items: packed.items.map(item => ({ packed: item, clusterCount: 1 })),
      trackCount: packed.trackCount,
    }
  }

  // Keep selected, human-gate, and error spans ungrouped up to a small budget, and bucket the rest along the axis.
  const priority: NormalizedSwarmSpan[] = []
  const regular: NormalizedSwarmSpan[] = []
  for (const span of spans) {
    const isPriority = span.id === selectedSpanId
      || span.waitingHumanGate !== undefined
      || span.stepStatus === 'input-required'
      || (span.status === 'error' && priority.length < 24)
    if (isPriority && priority.length < 32) {
      priority.push(span)
    } else {
      regular.push(span)
    }
  }

  const bucketWidthMs = Math.max(1, axisSpanMs / TARGET_LANE_CLUSTER_BUCKETS)
  const clusters = new Map<number, {
    first: NormalizedSwarmSpan
    startMs: number
    endMs: number
    tokenIn: number
    tokenOut: number
    count: number
    hasError: boolean
    hasRunning: boolean
  }>()

  for (const span of regular) {
    const idx = Math.max(0, Math.min(TARGET_LANE_CLUSTER_BUCKETS - 1, Math.floor((span.startMs - axisStartMs) / bucketWidthMs)))
    const spanEnd = span.endMs ?? (span.startMs + (span.durationMs ?? 1))
    const existing = clusters.get(idx)
    if (existing === undefined) {
      clusters.set(idx, {
        first: span,
        startMs: span.startMs,
        endMs: spanEnd,
        tokenIn: span.tokenIn,
        tokenOut: span.tokenOut,
        count: 1,
        hasError: span.status === 'error',
        hasRunning: span.status === 'running',
      })
    } else {
      if (span.startMs < existing.startMs) existing.startMs = span.startMs
      if (spanEnd > existing.endMs) existing.endMs = spanEnd
      existing.tokenIn += span.tokenIn
      existing.tokenOut += span.tokenOut
      existing.count += 1
      if (span.status === 'error') existing.hasError = true
      if (span.status === 'running') existing.hasRunning = true
    }
  }

  const countById = new Map<string, number>()
  const combined: NormalizedSwarmSpan[] = [...priority]
  for (const cluster of clusters.values()) {
    if (cluster.count === 1) {
      combined.push(cluster.first)
      continue
    }
    const representative: NormalizedSwarmSpan = {
      ...cluster.first,
      startMs: cluster.startMs,
      endMs: cluster.endMs,
      durationMs: Math.max(1, cluster.endMs - cluster.startMs),
      tokenIn: cluster.tokenIn,
      tokenOut: cluster.tokenOut,
      status: cluster.hasError ? 'error' : cluster.hasRunning ? 'running' : 'ok',
    }
    countById.set(representative.id, cluster.count)
    combined.push(representative)
  }

  const packed = packLaneSpans(combined, axisStartMs, axisSpanMs, isLive)
  return {
    items: packed.items.map(item => ({ packed: item, clusterCount: countById.get(item.span.id) ?? 1 })),
    trackCount: packed.trackCount,
  }
}

/**
 * View 1: Agent Lanes — real wall-clock time ruler aligned to current time, one multi-track lane
 * per Org Agent, inline specialist governance actions, non-overlapping tinted task blocks,
 * inline Approve/Deny on waiting blocks, and handoff links.
 * @param props - unified model, translator, optional approval decider, and governance callbacks.
 * @returns Affect-UI swimlane timeline view.
 */
export function AgentLanesView({
  model,
  t,
  isHistorical = false,
  onDecideApproval,
  onConfigureAgent,
  onAdoptAgent,
  onNavigateSource,
  onConfirmHumanGate,
}: SwarmViewProps) {
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(model.spans[0]?.id ?? null)
  const [dismissedWaits, setDismissedWaits] = useState<Record<string, 'approved' | 'denied'>>({})
  const [pendingWaits, setPendingWaits] = useState<ReadonlySet<string>>(() => new Set())
  const [pendingGates, setPendingGates] = useState<ReadonlySet<string>>(() => new Set())
  const [confirmedGates, setConfirmedGates] = useState<ReadonlySet<string>>(() => new Set())
  const [adoptingIds, setAdoptingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [nowMs, setNowMs] = useState<number>(() => Date.now())

  const spanById = useMemo(
    () => new Map<string, NormalizedSwarmSpan>(model.spans.map(span => [span.id, span])),
    [model.spans],
  )
  const selected = (selectedSpanId === null ? undefined : spanById.get(selectedSpanId)) ?? model.spans[0]
  const isLive = !isHistorical && model.orgCounts.activeRuns > 0 && !model.sessionEnded
  const hasRealEpoch = model.timelineStartMs >= REAL_EPOCH_FLOOR_MS
  const isRecentlyEnded = !isHistorical
    && !isLive
    && hasRealEpoch
    && nowMs >= model.timelineEndMs
    && (nowMs - model.timelineEndMs) <= RECENT_SESSION_WINDOW_MS
  const alignRightToNow = !isHistorical && (isLive || isRecentlyEnded)

  useEffect(() => {
    if (!isLive) return
    setNowMs(Date.now())
    const timer = setInterval(() => { setNowMs(Date.now()) }, 1_000)
    return () => { clearInterval(timer) }
  }, [isLive])

  const axisStartMs = model.timelineStartMs
  const rawEndMs = alignRightToNow && hasRealEpoch
    ? Math.max(model.timelineEndMs, nowMs)
    : Math.max(model.timelineEndMs, model.timelineStartMs + 1)
  const axisEndMs = alignRightToNow && hasRealEpoch
    ? Math.max(axisStartMs + 5_000, Math.ceil(rawEndMs / 5_000) * 5_000)
    : rawEndMs
  const axisSpanMs = Math.max(1, axisEndMs - axisStartMs)

  // Group all spans by owning agent in a single O(S) pass instead of O(A * S) per-row filtering.
  const spansByAgentId = useMemo(() => {
    const byKey = new Map<string, string>()
    for (const agent of model.agents) {
      byKey.set(agent.id, agent.id)
      if (agent.residentId !== undefined) byKey.set(agent.residentId, agent.id)
      byKey.set(agent.name, agent.id)
      byKey.set(agent.displayName, agent.id)
    }
    const grouped = new Map<string, NormalizedSwarmSpan[]>()
    for (const span of model.spans) {
      const ownerId = byKey.get(span.agentId) ?? byKey.get(span.agentName)
      if (ownerId === undefined) continue
      const list = grouped.get(ownerId)
      if (list === undefined) grouped.set(ownerId, [span])
      else list.push(span)
    }
    return grouped
  }, [model.agents, model.spans])

  const laneVirtual = useVirtualWindow({
    count: model.agents.length,
    itemHeight: 74,
    overscan: 6,
    maxViewportHeight: 560,
    threshold: 40,
  })

  const visibleAgents = useMemo(
    () => model.agents.slice(laneVirtual.startIndex, laneVirtual.endIndex),
    [model.agents, laneVirtual.startIndex, laneVirtual.endIndex],
  )

  const packedByAgentId = useMemo(() => {
    const out = new Map<string, { readonly items: readonly AggregatedLaneItem[]; readonly trackCount: number }>()
    for (const agent of visibleAgents) {
      const agentSpans = spansByAgentId.get(agent.id) ?? []
      out.set(agent.id, aggregatePackedLaneSpans(agentSpans, axisStartMs, axisSpanMs, isLive, selectedSpanId))
    }
    return out
  }, [visibleAgents, spansByAgentId, axisStartMs, axisSpanMs, isLive, selectedSpanId])

  const wallTicks: readonly { readonly ms: number; readonly label: string; readonly isNow: boolean }[] = [
    { ms: axisStartMs, label: formatWallClockTick(axisStartMs, nowMs), isNow: false },
    { ms: axisStartMs + axisSpanMs * 0.25, label: formatWallClockTime(axisStartMs + axisSpanMs * 0.25), isNow: false },
    { ms: axisStartMs + axisSpanMs * 0.5, label: formatWallClockTime(axisStartMs + axisSpanMs * 0.5), isNow: false },
    { ms: axisStartMs + axisSpanMs * 0.75, label: formatWallClockTime(axisStartMs + axisSpanMs * 0.75), isNow: false },
    {
      ms: axisEndMs,
      label: alignRightToNow
        ? t('lanes.nowClock', { time: formatWallClockTime(axisEndMs) })
        : formatWallClockTick(axisEndMs, nowMs),
      isNow: alignRightToNow,
    },
  ]

  const decideWait = (waitingId: string, decision: 'approved' | 'denied'): void => {
    if (onDecideApproval === undefined) {
      setDismissedWaits(prev => ({ ...prev, [waitingId]: decision }))
      return
    }
    setPendingWaits((prev) => {
      const next = new Set(prev)
      next.add(waitingId)
      return next
    })
    void Promise.resolve(onDecideApproval(waitingId, decision))
      .then(() => {
        setDismissedWaits(prev => ({ ...prev, [waitingId]: decision }))
      })
      .catch(() => undefined)
      .finally(() => {
        setPendingWaits((prev) => {
          const next = new Set(prev)
          next.delete(waitingId)
          return next
        })
      })
  }

  const triggerAdopt = (agent: SwarmAgentNode): void => {
    if (onAdoptAgent === undefined || adoptingIds.has(agent.id)) return
    setAdoptingIds((prev) => {
      const next = new Set(prev)
      next.add(agent.id)
      return next
    })
    void Promise.resolve(onAdoptAgent(agent))
      .catch(() => undefined)
      .finally(() => {
        setAdoptingIds((prev) => {
          const next = new Set(prev)
          next.delete(agent.id)
          return next
        })
      })
  }

  const triggerConfirmGate = (waveId: string, stepId: string): void => {
    const key = `${waveId}:${stepId}`
    if (pendingGates.has(key) || confirmedGates.has(key)) return
    if (onConfirmHumanGate === undefined) {
      setConfirmedGates((prev) => {
        const next = new Set(prev)
        next.add(key)
        return next
      })
      return
    }
    setPendingGates((prev) => {
      const next = new Set(prev)
      next.add(key)
      return next
    })
    void Promise.resolve(onConfirmHumanGate(waveId, stepId))
      .then(() => {
        setConfirmedGates((prev) => {
          const next = new Set(prev)
          next.add(key)
          return next
        })
      })
      .catch(() => undefined)
      .finally(() => {
        setPendingGates((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      })
  }

  if (model.agents.length === 0 && model.spans.length === 0) {
    return (
      <div className={css.auiTray} data-swarm-view="lanes">
        <div className={css.auiCard}>
          <div className={css.emptyNotice}>{t('common.noSpans')}</div>
        </div>
      </div>
    )
  }

  return (
    <div
      className={css.lanesWrap}
      data-swarm-view="lanes"
      data-lanes-live={isLive ? 'true' : 'false'}
      data-lanes-aligned-now={alignRightToNow ? 'true' : 'false'}
    >
      <div className={css.auiTray}>
        <div className={`${css.auiCard} ${css.lanesGrid}`}>
          <div className={css.lanesRuler}>
            <div className={css.lanesRulerLeft}>
              <span className={css.muted}>{t('view.lanes')}</span>
              {model.sourceKind !== undefined && (
                <button
                  type="button"
                  className={sourceBadgeClass(model.sourceKind)}
                  data-source-badge={model.sourceKind}
                  data-source-id={model.sourceId ?? ''}
                  title={t('source.openSurface', { source: t(sourceKindLabelKey(model.sourceKind)) })}
                  onClick={() => {
                    if (model.sourceKind !== undefined) onNavigateSource?.(model.sourceKind, model.sourceId ?? '')
                  }}
                >
                  {t(sourceKindLabelKey(model.sourceKind))}
                </button>
              )}
            </div>
            <div className={css.lanesRulerRight}>
              <div className={css.rulerTicks} data-lanes-ruler>
                {wallTicks.map(tick => (
                  <span
                    key={tick.ms}
                    className={tick.isNow ? css.rulerNow : undefined}
                  >
                    {tick.label}
                  </span>
                ))}
              </div>
              {!alignRightToNow && (
                <div className={css.clockBadgeRow}>
                  <span className={css.clockBadge} data-lanes-clock-badge>
                    {t('lanes.historicalClockBadge', {
                      ended: formatWallClockTick(model.timelineEndMs, nowMs),
                      now: formatWallClockTime(nowMs),
                    })}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div
            ref={laneVirtual.containerRef}
            onScroll={laneVirtual.onScroll}
            style={laneVirtual.containerStyle}
            className={laneVirtual.virtualized ? css.virtualScrollBox : undefined}
            data-lanes-virtualized={laneVirtual.virtualized ? 'true' : undefined}
          >
            {laneVirtual.topSpacerHeight > 0 && <div style={{ height: `${laneVirtual.topSpacerHeight}px` }} aria-hidden="true" />}
            {visibleAgents.map((agent) => {
              const waiting = agent.waitingItems.find(item => dismissedWaits[item.id] === undefined)
              const packed = packedByAgentId.get(agent.id) ?? { items: [], trackCount: 1 }
              const extraTracks = Math.max(0, packed.trackCount - 1)
              const trackMinHeight = waiting !== undefined ? 56 : 56 + extraTracks * 38
              const statusText = agent.status === 'inactive' && agent.machineState === 'done'
                ? t('state.done')
                : t(`memberStatus.${agent.status}`)
              const isHumanActor = agent.actorKind === 'human'
              const agentGate = agent.waitingHumanGate
              const agentGateKey = agentGate === undefined ? undefined : `${agentGate.waveId}:${agentGate.stepId}`
              const hasActiveAgentGate = isHumanActor
                && agentGate !== undefined
                && agentGateKey !== undefined
                && !confirmedGates.has(agentGateKey)
              const isManagedOrg = agent.residentId !== undefined
              const isAdopting = adoptingIds.has(agent.id)

              return (
                <div key={agent.id} className={css.laneRow} data-lane-actor-kind={isHumanActor ? 'human' : 'agent'}>
                  <div className={css.laneAgent}>
                    {isHumanActor ? (
                      <kit.Avatar kind="human" name={agent.displayName} size={26} state="online" />
                    ) : (
                      <kit.AgentAvatar agentId={agent.avatarSeed} name={agent.displayName} size={26} live={agent.status === 'running'} presence={false} />
                    )}
                    <div className={css.laneAgentMeta}>
                      <div className={css.laneAgentNameRow}>
                        <span className={css.laneAgentName}>{agent.displayName}</span>
                        {isHumanActor ? (
                          <span className={css.humanBadge} data-actor-kind="human">
                            {t('actor.humanBadge')}
                          </span>
                        ) : !isManagedOrg ? (
                          <span className={css.ephemeralBadge} data-agent-ephemeral="true">
                            {t('agent.ephemeralBadge')}
                          </span>
                        ) : null}
                      </div>
                      <span className={css.laneAgentSub}>
                        {isHumanActor
                          ? [agent.roleTitle ?? t('actor.humanRole'), hasActiveAgentGate ? t('gate.awaitingHuman') : statusText].filter(Boolean).join(' · ')
                          : [agent.model, statusText].filter(Boolean).join(' · ')}
                      </span>
                      {!model.isPreview && !isHumanActor
                        && (isManagedOrg ? onConfigureAgent !== undefined : onAdoptAgent !== undefined) && (
                        <div className={css.laneAgentActions}>
                          {isManagedOrg ? (
                            <button
                              type="button"
                              className={css.govBtn}
                              data-agent-action="configure"
                              onClick={() => { onConfigureAgent?.(agent) }}
                            >
                              {t('agent.permissionsConfig')}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className={`${css.govBtn} ${css.govBtnAdopt}`}
                              data-agent-action="adopt"
                              disabled={isAdopting}
                              onClick={() => { triggerAdopt(agent) }}
                            >
                              {isAdopting ? t('agent.adopting') : t('agent.adoptAndConfigure')}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div
                    className={css.laneTrack}
                    style={{ minHeight: `${trackMinHeight}px` }}
                    data-lane-tracks={packed.trackCount}
                  >
                    {alignRightToNow && <span className={css.laneNowLine} data-lane-now-line aria-hidden="true" />}
                    {waiting !== undefined ? (
                      <div className={css.laneWaitBlock}>
                        <span className={css.trunc}>
                          <span className={`${css.statusDot} ${css.statusDotWaiting}`} style={{ display: 'inline-block', marginRight: 6 }} />
                          {waiting.title}
                        </span>
                        {onDecideApproval !== undefined && (
                          <span className={css.inlineActions}>
                            <button
                              type="button"
                              className={`${css.miniBtn} ${css.miniBtnApprove}`}
                              disabled={pendingWaits.has(waiting.id)}
                              onClick={() => { decideWait(waiting.id, 'approved') }}
                            >
                              {t('lanes.approve')}
                            </button>
                            <button
                              type="button"
                              className={css.miniBtn}
                              disabled={pendingWaits.has(waiting.id)}
                              onClick={() => { decideWait(waiting.id, 'denied') }}
                            >
                              {t('lanes.deny')}
                            </button>
                          </span>
                        )}
                      </div>
                    ) : packed.items.length === 0 && hasActiveAgentGate ? (
                      <div className={css.laneWaitBlock} data-human-gate="true">
                        <span className={css.trunc}>
                          <span className={`${css.statusDot} ${css.statusDotWaiting}`} style={{ display: 'inline-block', marginRight: 6 }} />
                          {agentGate.humanPrompt ?? t('gate.awaitingHuman')}
                        </span>
                        <span className={css.inlineActions}>
                          <span className={css.gateStatusPill} data-human-gate-pill="true">
                            {t('gate.awaitingHuman')}
                          </span>
                          {onConfirmHumanGate !== undefined && (
                            <button
                              type="button"
                              className={css.gateConfirmBtn}
                              data-human-gate-confirm="true"
                              disabled={pendingGates.has(agentGateKey)}
                              onClick={() => { triggerConfirmGate(agentGate.waveId, agentGate.stepId) }}
                            >
                              {pendingGates.has(agentGateKey)
                                ? t('gate.confirming')
                                : t('gate.confirmNow')}
                            </button>
                          )}
                        </span>
                      </div>
                    ) : packed.items.length === 0 ? (
                      <div style={{ display: 'flex', alignItems: 'center', minHeight: 56, paddingLeft: 10 }}>
                        <span className={css.muted}>{t(`state.${agent.machineState}`)}</span>
                      </div>
                    ) : (
                      packed.items.map(({ packed: item, clusterCount }) => {
                        const { span, leftPct, widthPct, isRunningSpan, rowTrack } = item
                        const isSelected = selected?.id === span.id
                        const humanDur = formatHumanDuration(span.durationMs ?? 0, t)

                        if (clusterCount > 1) {
                          return (
                            <button
                              key={span.id}
                              type="button"
                              title={`${t('timeline.clusterLabel', { count: String(clusterCount) })} · ${humanDur}`}
                              className={isSelected ? `${css.laneClusterBlock} ${css.laneBlockSelected}` : css.laneClusterBlock}
                              data-lane-block={span.id}
                              data-lane-cluster={String(clusterCount)}
                              data-lane-track-row={rowTrack}
                              data-span-status={span.status}
                              style={{
                                left: `${leftPct}%`,
                                width: `${widthPct}%`,
                                top: `${12 + rowTrack * 38}px`,
                              }}
                              onClick={() => { setSelectedSpanId(span.id) }}
                            >
                              <span
                                className={span.status === 'error'
                                  ? `${css.statusDot} ${css.statusDotError}`
                                  : isRunningSpan
                                    ? `${css.statusDot} ${css.statusDotRunning}`
                                    : `${css.statusDot} ${css.statusDotDone}`}
                              />
                              <span className={css.trunc}>{t('timeline.clusterLabel', { count: String(clusterCount) })}</span>
                            </button>
                          )
                        }

                        const gate = span.waitingHumanGate ?? (isHumanActor && span.stepStatus === 'input-required' ? agentGate : undefined)
                        const gateKey = gate === undefined ? undefined : `${gate.waveId}:${gate.stepId}`
                        const isGateConfirmed = gateKey !== undefined && confirmedGates.has(gateKey)
                        const isGatePending = gateKey !== undefined && pendingGates.has(gateKey)
                        const isGateActive = gate !== undefined && !isGateConfirmed

                        if (isGateActive) {
                          return (
                            <div
                              key={span.id}
                              role="group"
                              title={gate.humanPrompt ?? `${span.label} · ${humanDur}`}
                              className={isSelected ? `${css.laneGateBlock} ${css.laneGateBlockSelected}` : css.laneGateBlock}
                              data-lane-block={span.id}
                              data-lane-track-row={rowTrack}
                              data-span-status="input-required"
                              data-human-gate="true"
                              style={{
                                left: `${leftPct}%`,
                                minWidth: `${widthPct}%`,
                                maxWidth: `calc(${100 - leftPct}% - 4px)`,
                                top: `${11 + rowTrack * 38}px`,
                              }}
                              onClick={() => { setSelectedSpanId(span.id) }}
                            >
                              <span className={`${css.statusDot} ${css.statusDotWaiting}`} />
                              <span className={css.trunc}>{span.label}</span>
                              <span className={css.gateStatusPill} data-human-gate-pill="true">
                                {t('gate.awaitingHuman')}
                              </span>
                              {onConfirmHumanGate !== undefined && (
                                <button
                                  type="button"
                                  className={css.gateConfirmBtn}
                                  data-human-gate-confirm="true"
                                  disabled={isGatePending}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    triggerConfirmGate(gate.waveId, gate.stepId)
                                  }}
                                >
                                  {isGatePending ? t('gate.confirming') : t('gate.confirmNow')}
                                </button>
                              )}
                            </div>
                          )
                        }

                        return (
                          <button
                            key={span.id}
                            type="button"
                            title={`${span.label} · ${humanDur}`}
                            className={isSelected ? `${css.laneBlock} ${css.laneBlockSelected}` : css.laneBlock}
                            data-lane-block={span.id}
                            data-lane-track-row={rowTrack}
                            data-span-status={isGateConfirmed ? 'ok' : span.status}
                            style={{
                              left: `${leftPct}%`,
                              width: `${widthPct}%`,
                              top: `${12 + rowTrack * 38}px`,
                              ['--lane-c' as string]: SPAN_ACCENT[span.kind],
                            }}
                            onClick={() => { setSelectedSpanId(span.id) }}
                          >
                            <span
                              className={!isGateConfirmed && isRunningSpan
                                ? `${css.statusDot} ${css.statusDotRunning}`
                                : span.status === 'error'
                                  ? `${css.statusDot} ${css.statusDotError}`
                                  : `${css.statusDot} ${css.statusDotDone}`}
                            />
                            <span className={css.trunc}>{span.label}</span>
                          </button>
                        )
                      })
                    )}
                  </div>
                </div>
              )
            })}
            {laneVirtual.bottomSpacerHeight > 0 && <div style={{ height: `${laneVirtual.bottomSpacerHeight}px` }} aria-hidden="true" />}
          </div>
        </div>

        <div className={css.auiFoot}>
          {selected !== undefined ? (
            <>
              <span className={css.trunc}>
                <span className={spanPillClass(selected.kind)} style={{ marginRight: 6 }}>
                  {t(spanKindKey(selected.kind))}
                </span>
                <strong>{agentDisplayByName(model, selected.agentName)}</strong> · {selected.label}
              </span>
              <span className={css.mono} data-lanes-duration>
                {formatHumanDuration(selected.durationMs ?? 0, t)}
                {selected.estimatedEnd === true ? ` (${t('lanes.estimatedSuffix')})` : ''}
                {' · '}
                {t('common.tokensInOut', { inTok: String(selected.tokenIn), outTok: String(selected.tokenOut) })}
              </span>
            </>
          ) : (
            <span>{t('common.noSpans')}</span>
          )}
        </div>
      </div>

      {model.handoffs.length > 0 && (
        <div className={css.auiTray}>
          <div className={css.auiCard}>
            <div className={css.handoffConnectorRow}>
              {model.handoffs.slice(0, MAX_LANE_HANDOFF_PILLS).map(handoff => (
                <span key={handoff.id} className={`${css.pill} ${css.pillBlue}`}>
                  <span>{t('lanes.handoffBadge')}</span>
                  <strong>{agentDisplayByName(model, handoff.fromAgent)}</strong>
                  <span>↴</span>
                  <strong>{agentDisplayByName(model, handoff.toAgent)}</strong>
                  <span className={css.mono}>{Math.round(handoff.packet.compressionRatio * 100)}%</span>
                </span>
              ))}
              {model.handoffs.length > MAX_LANE_HANDOFF_PILLS && (
                <span className={`${css.pill} ${css.mono}`}>
                  +{model.handoffs.length - MAX_LANE_HANDOFF_PILLS}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * View 2: Trace Waterfall — collapsible span hierarchy on the left, proportional timeline bars
 * with `Slowest` pill and mono token/latency telemetry on the right, and bottom inspector tray.
 * @param props - unified model and translator.
 * @returns Affect-UI split waterfall view.
 */
function TraceWaterfallViewInner({ model, t }: SwarmViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(model.spans[0]?.id ?? null)
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set())

  const { spanById, childCountById, slowestId } = useMemo(() => {
    const byId = new Map<string, SwarmSpanSnapshot>()
    const children = new Map<string, number>()
    let slowest: SwarmSpanSnapshot | undefined
    let slowestDur = -1
    for (const span of model.spans) {
      byId.set(span.id, span)
      if (span.parentSpanId !== undefined) {
        children.set(span.parentSpanId, (children.get(span.parentSpanId) ?? 0) + 1)
      }
      const dur = span.durationMs ?? 0
      if (dur > slowestDur) {
        slowestDur = dur
        slowest = span
      }
    }
    return { spanById: byId, childCountById: children, slowestId: slowest?.id }
  }, [model.spans])

  const visibleSpans = useMemo(() => {
    if (collapsedIds.size === 0) return model.spans
    const out: SwarmSpanSnapshot[] = []
    for (const span of model.spans) {
      let hidden = false
      let cursor = span.parentSpanId
      let hops = 0
      while (cursor !== undefined && hops < 64) {
        if (collapsedIds.has(cursor)) {
          hidden = true
          break
        }
        cursor = spanById.get(cursor)?.parentSpanId
        hops += 1
      }
      if (!hidden) out.push(span)
    }
    return out
  }, [model.spans, collapsedIds, spanById])

  const virtual = useVirtualWindow({
    count: visibleSpans.length,
    itemHeight: 34,
    overscan: 10,
    maxViewportHeight: 520,
    threshold: 60,
  })

  if (model.spans.length === 0) {
    return (
      <div className={css.auiTray} data-swarm-view="waterfall">
        <div className={css.auiCard}>
          <div className={css.emptyNotice}>{t('common.noSpans')}</div>
        </div>
      </div>
    )
  }

  const { minMs, spanMs } = model.timeBounds
  const selected = (selectedId === null ? undefined : spanById.get(selectedId)) ?? visibleSpans[0]
  const renderedSpans = visibleSpans.slice(virtual.startIndex, virtual.endIndex)

  const toggleCollapse = (id: string): void => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className={css.waterfallWrap} data-swarm-view="waterfall" data-virtualized={virtual.virtualized ? 'true' : undefined}>
      <div className={css.auiTray}>
        <div
          ref={virtual.containerRef}
          onScroll={virtual.onScroll}
          style={virtual.containerStyle}
          className={css.auiCard}
        >
          {virtual.topSpacerHeight > 0 && <div style={{ height: `${virtual.topSpacerHeight}px` }} aria-hidden="true" />}
          {renderedSpans.map((span) => {
            const hasChildren = (childCountById.get(span.id) ?? 0) > 0
            const collapsed = collapsedIds.has(span.id)
            const leftPct = Math.max(0, Math.min(90, ((span.startMs - minMs) / spanMs) * 100))
            const endDelta = span.endMs !== undefined && span.endMs > span.startMs ? span.endMs - span.startMs : undefined
            const barDur = endDelta ?? span.durationMs ?? 100
            const dur = span.durationMs ?? barDur
            const widthPct = Math.max(4, Math.min(100 - leftPct, (barDur / spanMs) * 100))
            const isSelected = selected?.id === span.id
            const isSlowest = span.id === slowestId && model.spans.length > 1

            return (
              <div
                key={span.id}
                role="button"
                tabIndex={0}
                data-waterfall-row={span.id}
                className={isSelected ? `${css.waterfallRow} ${css.waterfallRowSelected}` : css.waterfallRow}
                onClick={() => { setSelectedId(span.id) }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    setSelectedId(span.id)
                  }
                }}
              >
                <div className={css.waterfallTreeCell} style={{ paddingLeft: `${span.depth * 14}px` }}>
                  {hasChildren ? (
                    <button
                      type="button"
                      className={css.miniBtn}
                      aria-label={t(collapsed ? 'common.expand' : 'common.collapse')}
                      onClick={(event) => {
                        event.stopPropagation()
                        toggleCollapse(span.id)
                      }}
                    >
                      {collapsed ? '+' : '−'}
                    </button>
                  ) : (
                    <span style={{ width: 18, display: 'inline-block' }} />
                  )}
                  <span className={spanPillClass(span.kind)}>{t(spanKindKey(span.kind))}</span>
                  <span className={`${css.mono} ${css.trunc}`}>{span.label}</span>
                  {isSlowest && <span className={`${css.pill} ${css.pillAmber}`}>{t('span.slowest')}</span>}
                </div>

                <div className={css.waterfallTrack}>
                  <div
                    className={css.waterfallBar}
                    style={{
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                      ['--bar-c' as string]: SPAN_ACCENT[span.kind],
                    }}
                  />
                </div>

                <div className={css.waterfallMetrics}>
                  <span>{formatHumanDuration(dur, t)}</span>
                  <span className={css.muted}>{span.tokenIn} → {span.tokenOut}</span>
                </div>
              </div>
            )
          })}
          {virtual.bottomSpacerHeight > 0 && <div style={{ height: `${virtual.bottomSpacerHeight}px` }} aria-hidden="true" />}
        </div>

        {selected !== undefined && (
          <div className={css.auiFoot}>
            <span className={css.trunc}>
              <strong>{agentDisplayByName(model, selected.agentName)}</strong> · <span className={css.mono}>{selected.label}</span>
            </span>
            <span className={css.mono}>
              {virtual.virtualized
                ? `${t('timeline.showingWindow', {
                  start: String(virtual.startIndex + 1),
                  end: String(virtual.endIndex),
                  total: String(visibleSpans.length),
                })} · `
                : ''}
              {t(`span.${selected.status}`)} · {t('common.tokensInOut', { inTok: String(selected.tokenIn), outTok: String(selected.tokenOut) })}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * View 2: Trace Waterfall — memoized collapsible span hierarchy with virtualized rows for smooth 60fps scrubbing.
 * @param props - unified model and translator.
 * @returns Affect-UI split waterfall view.
 */
export const TraceWaterfallView = memo(TraceWaterfallViewInner)

function AgentMetroMapViewInner({ model, t }: SwarmViewProps) {
  const stations = useMemo((): readonly { readonly id: string; readonly label: string }[] => [
    { id: 'plan', label: t('loop.plan') },
    { id: 'build', label: t('loop.act') },
    { id: 'handoff', label: t('state.handoff') },
    { id: 'verify', label: t('loop.observe') },
    { id: 'done', label: t('state.done') },
  ], [t])

  const stationIndexFor = (agent: SwarmAgentNode): number => {
    switch (agent.machineState) {
      case 'idle':
      case 'planning': return 0
      case 'executing': return 1
      case 'handoff': return 2
      case 'waiting':
      case 'verifying': return 3
      case 'done':
      case 'error': return 4
    }
  }

  const metroVirtual = useVirtualWindow({
    count: model.agents.length,
    itemHeight: 34,
    overscan: 4,
    maxViewportHeight: 360,
    threshold: 16,
  })
  const lines = useMemo(
    () => model.agents.slice(metroVirtual.startIndex, Math.min(metroVirtual.endIndex, metroVirtual.startIndex + 16)),
    [model.agents, metroVirtual.startIndex, metroVirtual.endIndex],
  )
  const colX = [56, 178, 300, 422, 544] as const
  const svgHeight = Math.max(120, lines.length * 34 + 36)

  return (
    <div className={css.auiTray} data-swarm-view="metro">
      <div
        className={`${css.auiCard} ${css.metroStage}`}
        ref={metroVirtual.containerRef}
        onScroll={metroVirtual.onScroll}
        style={metroVirtual.containerStyle}
      >
        {metroVirtual.topSpacerHeight > 0 && <div style={{ height: metroVirtual.topSpacerHeight }} aria-hidden="true" />}
        <div className={css.metroBoard}>
          <div className={css.metroStationRow}>
            {stations.map((station, idx) => (
              <div key={station.id} className={css.metroStationLabel}>
                <span>{station.label}</span>
                <span className={`${css.mono} ${css.muted}`}>{t('common.stationCode', { index: String(idx + 1) })}</span>
              </div>
            ))}
          </div>

          <svg
            viewBox={`0 0 600 ${svgHeight}`}
            width="100%"
            height={svgHeight}
            aria-hidden="true"
          >
            {lines.map((agent, rowIdx) => {
              const color = METRO_COLORS[rowIdx % METRO_COLORS.length] ?? METRO_COLORS[0]
              const yBase = 24 + rowIdx * 32
              const yMerge = 24 + Math.min(rowIdx, 1) * 16
              const activeCol = stationIndexFor(agent)
              // 45-degree chamfered polyline converging at interchange S3 (Handoff) and S5 (Done)
              const d = `M ${colX[0]} ${yBase} L ${colX[1]} ${yBase} L ${colX[2] - 22} ${yBase} L ${colX[2]} ${yMerge} L ${colX[3] - 22} ${yMerge} L ${colX[3]} ${yBase} L ${colX[4]} ${yBase}`
              const trainX = colX[activeCol] ?? colX[0]
              const trainY = activeCol === 2 ? yMerge : yBase

              return (
                <g key={agent.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={agent.inActiveSwarm || agent.status === 'running' ? 0.92 : 0.45}
                  />
                  {colX.map((cx, sIdx) => {
                    const cy = sIdx === 2 ? yMerge : yBase
                    const interchange = sIdx === 2 || sIdx === 4
                    return (
                      <circle
                        key={`${agent.id}-${sIdx}`}
                        cx={cx}
                        cy={cy}
                        r={interchange ? 5.5 : 3.5}
                        fill="var(--aui-surface, #ffffff)"
                        stroke={color}
                        strokeWidth={interchange ? 2.5 : 2}
                      />
                    )
                  })}
                  <circle
                    cx={trainX}
                    cy={trainY}
                    r={agent.status === 'running' ? 7 : 5}
                    fill={color}
                    opacity={agent.status === 'running' ? 0.3 : 0.85}
                  />
                  <circle cx={trainX} cy={trainY} r={3.5} fill={color} />
                </g>
              )
            })}
          </svg>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 4 }}>
            {lines.map((agent, rowIdx) => (
              <span key={agent.id} className={css.pill}>
                <span
                  className={css.statusDot}
                  style={{ background: METRO_COLORS[rowIdx % METRO_COLORS.length] }}
                />
                <kit.AgentAvatar agentId={agent.avatarSeed} name={agent.displayName} size={16} live={false} presence={false} />
                <span>{agent.displayName}</span>
                <span className={css.muted}>· {t(stateLabelKey(agent.machineState))}</span>
              </span>
            ))}
          </div>
        </div>
        {metroVirtual.bottomSpacerHeight > 0 && <div style={{ height: metroVirtual.bottomSpacerHeight }} aria-hidden="true" />}
      </div>
      <div className={css.auiFoot}>
        <span>{t('view.metro')}</span>
        <span className={css.mono}>{model.agents.length} {t('kpi.agents')} · {model.waves.length} {t('kpi.waves')}</span>
      </div>
    </div>
  )
}

/**
 * View 9: Agent Metro Map — memoized transit board with virtualized agent lanes for smooth 60fps scrubbing.
 * @param props - unified model and translator.
 * @returns Affect-UI metro transit view.
 */
export const AgentMetroMapView = memo(AgentMetroMapViewInner)

/**
 * View 8: Agent Loop — horizontal stage cards (`Plan` → `Build` → `Verify` → `Review`)
 * with progress bar, model chips, output artifacts, and counted SVG loop-back arcs underneath.
 * @param props - unified model and translator.
 * @returns Affect-UI iterative loop view.
 */
export function AgentLoopView({ model, t }: SwarmViewProps) {
  const stages: readonly {
    readonly phase: SwarmAgentNode['loopPhase']
    readonly titleKey: TeamKey
    readonly accent: string
  }[] = [
    { phase: 'plan', titleKey: 'loop.plan', accent: 'var(--aui-slate)' },
    { phase: 'act', titleKey: 'loop.act', accent: 'var(--aui-blue)' },
    { phase: 'observe', titleKey: 'loop.observe', accent: 'var(--aui-amber)' },
    { phase: 'reflect', titleKey: 'loop.reflect', accent: 'var(--aui-green)' },
  ]

  const loopBackCount = model.stateTransitions.filter(tr =>
    (tr.from === 'verifying' && (tr.to === 'planning' || tr.to === 'executing'))
    || (tr.from === 'executing' && tr.to === 'planning')
    || (tr.from === 'done' && (tr.to === 'planning' || tr.to === 'executing'))
    || (tr.from === 'error' && (tr.to === 'planning' || tr.to === 'executing')),
  ).length

  return (
    <div className={css.auiTray} data-swarm-view="loop" data-loop-backs={loopBackCount}>
      <div className={css.auiCard} style={{ padding: 14, gap: 10 }}>
        <div className={css.loopStageGrid}>
          {stages.map((stage, idx) => {
            const members = model.agents.filter(agent => agent.loopPhase === stage.phase)
            const stageTasks = model.tasks.filter((task) => {
              const effectiveStatus = model.sessionEnded && task.status === 'in_progress' ? 'completed' : task.status
              if (stage.phase === 'plan') return effectiveStatus === 'pending' && !task.ready
              if (stage.phase === 'act') return effectiveStatus === 'in_progress'
              if (stage.phase === 'observe') return effectiveStatus === 'pending' && task.ready
              return effectiveStatus === 'completed'
            })
            const progress = model.tasks.length === 0
              ? (members.length > 0 ? 100 : 18)
              : Math.min(100, Math.round((stageTasks.length / Math.max(1, model.tasks.length)) * 100) + (members.length > 0 ? 25 : 0))

            return (
              <div key={stage.phase} className={css.auiTray}>
                <div className={css.auiCard} style={{ padding: 10, gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>{t(stage.titleKey)}</span>
                    <span className={`${css.mono} ${css.muted}`}>0{idx + 1}</span>
                  </div>
                  <div className={css.meterTrack}>
                    <div className={css.meterFill} style={{ width: `${progress}%`, background: stage.accent }} />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {members.map(agent => (
                      <div key={agent.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <kit.AgentAvatar agentId={agent.avatarSeed} name={agent.displayName} size={20} live={agent.status === 'running'} presence={false} />
                        <span className={`${css.trunc}`} style={{ fontSize: 12, fontWeight: 500, flex: 1 }}>{agent.displayName}</span>
                        {agent.model !== undefined && <span className={`${css.mono} ${css.muted}`}>{agent.model.split('/').pop()}</span>}
                      </div>
                    ))}
                    {stageTasks.slice(0, 2).map(task => (
                      <div key={task.id} className={css.muted} style={{ fontSize: 11 }}>
                        • {task.subject}
                      </div>
                    ))}
                    {members.length === 0 && stageTasks.length === 0 && (
                      <span className={css.muted}>—</span>
                    )}
                  </div>
                </div>
                <div className={css.auiFoot}>
                  <span>{members.length} {t('kpi.agents')}</span>
                  <span className={css.mono}>
                    {members.length === 0 ? '—' : t('loop.iteration', { count: String(Math.max(1, ...members.map(m => m.iteration))) })}
                  </span>
                </div>
              </div>
            )
          })}
        </div>

        {/* Counted SVG loop-back arc underneath stages: only rendered when real loop-backs occurred */}
        {loopBackCount > 0 && (
          <svg viewBox="0 0 800 52" preserveAspectRatio="none" className={css.loopArcSvg} data-loop-arc aria-hidden="true">
            <defs>
              <marker id="aui-loop-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                <path d="M 0 0 L 6 3 L 0 6 z" fill="var(--aui-amber, #f59e0b)" />
              </marker>
            </defs>
            <path
              d="M 500 4 C 500 42, 300 42, 300 6"
              fill="none"
              stroke="var(--aui-amber, #f59e0b)"
              strokeWidth="1.25"
              strokeDasharray="4 4"
              markerEnd="url(#aui-loop-arrow)"
            />
            <path
              d="M 700 4 C 700 48, 100 48, 100 6"
              fill="none"
              stroke="var(--aui-slate, #64748b)"
              strokeWidth="1.25"
              opacity="0.45"
            />
          </svg>
        )}
      </div>
      <div className={css.auiFoot}>
        <span className={loopBackCount > 0 ? `${css.pill} ${css.pillAmber}` : css.pill}>
          {t('loop.loopBack', { from: t('loop.observe'), to: t('loop.act'), count: String(loopBackCount) })}
        </span>
        <span className={css.mono}>{model.tasks.length} {t('kpi.tasks')}</span>
      </div>
    </div>
  )
}

/**
 * View 13: Agent State Machine — 2D grid of crisp UML state cards (`Idle`, `Planning`,
 * `Tool Call`, `Waiting for You`, `Verifying`, `Done`) with curved SVG transition connectors,
 * visit count pills, and active glow on the selected Org Agent's current state.
 * @param props - unified model and translator.
 * @returns Affect-UI UML state machine view.
 */
export function AgentStateMachineView({ model, t }: SwarmViewProps) {
  const [selectedAgentId, setSelectedAgentId] = useState<string>(model.agents[0]?.id ?? '')
  const activeAgent = model.agents.find(a => a.id === selectedAgentId) ?? model.agents[0]

  const states: readonly { readonly id: SwarmAgentState; readonly accent: string }[] = [
    { id: 'idle', accent: 'var(--aui-slate)' },
    { id: 'planning', accent: 'var(--aui-violet)' },
    { id: 'executing', accent: 'var(--aui-blue)' },
    { id: 'waiting', accent: 'var(--aui-amber)' },
    { id: 'verifying', accent: 'var(--aui-teal)' },
    { id: 'done', accent: 'var(--aui-green)' },
  ]

  const cardStateFor = (state: SwarmAgentState): SwarmAgentState => {
    if (state === 'handoff') return 'executing'
    if (state === 'error') return 'waiting'
    return state
  }
  const activeState: SwarmAgentState | undefined = activeAgent === undefined
    ? undefined
    : cardStateFor(activeAgent.machineState)

  const visitCount = (stateId: SwarmAgentState): number =>
    model.stateTransitions.filter(tr =>
      tr.to === stateId
      && (activeAgent === undefined || tr.agentName === activeAgent.name || tr.agentName === activeAgent.displayName),
    ).length

  return (
    <div className={css.auiTray} data-swarm-view="state">
      <div className={css.auiCard}>
        <div className={css.stateTopBar}>
          {model.agents.map((agent) => {
            const selected = activeAgent?.id === agent.id
            return (
              <button
                key={agent.id}
                type="button"
                className={selected ? `${css.viewPill} ${css.viewPillActive}` : css.viewPill}
                onClick={() => { setSelectedAgentId(agent.id) }}
              >
                <kit.AgentAvatar agentId={agent.avatarSeed} name={agent.displayName} size={18} live={agent.status === 'running'} presence={false} />
                <span>{agent.displayName}</span>
                <span className={statusDotClass(agent.status, agent.waitingItems.length)} />
              </button>
            )
          })}
        </div>

        <div className={css.stateGridWrap}>
          <svg viewBox="0 0 600 260" className={`${css.graphBgSvg} ${css.stateBgSvg}`} preserveAspectRatio="none" aria-hidden="true">
            <path d="M 190 56 C 210 56, 210 56, 226 56" fill="none" stroke="var(--aui-border-strong)" strokeWidth="1.25" />
            <path d="M 380 56 C 400 56, 400 56, 416 56" fill="none" stroke="var(--aui-border-strong)" strokeWidth="1.25" />
            <path d="M 500 96 C 500 132, 100 132, 100 166" fill="none" stroke="var(--aui-border-strong)" strokeWidth="1.25" strokeDasharray="4 4" />
            <path d="M 190 200 C 210 200, 210 200, 226 200" fill="none" stroke="var(--aui-border-strong)" strokeWidth="1.25" />
            <path d="M 380 200 C 400 200, 400 200, 416 200" fill="none" stroke="var(--aui-border-strong)" strokeWidth="1.25" />
            {/* Self-retry loop arc on Tool Call */}
            <path d="M 526 26 C 562 4, 562 48, 530 40" fill="none" stroke="var(--aui-blue)" strokeWidth="1.25" opacity="0.65" />
          </svg>

          <div className={css.stateGrid}>
            {states.map((state) => {
              const isCurrent = activeState === state.id
              const visits = visitCount(state.id)
              const agentsHere = model.agents.filter(a => cardStateFor(a.machineState) === state.id)
              return (
                <div
                  key={state.id}
                  data-state-card={state.id}
                  className={isCurrent ? `${css.umlStateCard} ${css.umlStateActive}` : css.umlStateCard}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600 }}>
                      <span className={css.statusDot} style={{ background: state.accent }} />
                      {t(stateLabelKey(state.id))}
                    </span>
                    {visits > 0 && <span className={`${css.pill} ${css.mono}`}>{visits}×</span>}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, minHeight: 22 }}>
                    {agentsHere.map(agent => (
                      <span key={agent.id} className={css.pill}>
                        <kit.AgentAvatar agentId={agent.avatarSeed} name={agent.displayName} size={14} live={false} presence={false} />
                        {agent.displayName}
                      </span>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
      <div className={css.auiFoot}>
        <span>
          {activeAgent !== undefined
            ? `${activeAgent.displayName} · ${t(stateLabelKey(activeAgent.machineState))}`
            : t('common.noTransitions')}
        </span>
        <span className={css.mono}>{t('common.transitionsCount', { count: String(model.stateTransitions.length) })}</span>
      </div>
    </div>
  )
}
