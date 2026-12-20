/** Cohesive 15-View Affect-UI Swarm Workbench with compact single-tray segmented navigation. */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import {
  consumeSwarmWaveFocus,
  handledOpenSwarmWaveEvents,
  OPEN_SWARM_WAVE_EVENT,
  requestSwarmWaveFocus,
  swarmWaveFocusStore,
  type OpenSwarmWaveDetail,
  type SwarmWaveFocusRequest,
} from './org-swarm-store.ts'
import {
  mergeSwarmHistoryIntoModel,
  SWARM_VIEW_GROUPS,
  type CrossSurfaceSwarmEntry,
  type SwarmAgentNode,
  type SwarmSourceKind,
  type SwarmViewGroupId,
  type SwarmViewId,
  type SwarmViewModel,
} from './swarm-data.ts'
import {
  AgentLanesView,
  AgentLoopView,
  AgentMetroMapView,
  AgentStateMachineView,
  sourceBadgeClass,
  sourceKindLabelKey,
  TraceWaterfallView,
  type SwarmViewCallbacks,
} from './views/LiveFlowViews.tsx'
import {
  AgentCrewView,
  AgentFleetView,
  AgentGraphView,
  AgentOrgChartView,
  AgentTreeView,
} from './views/TopologyCrewViews.tsx'
import {
  AgentFlameGraphView,
  AgentHandoffView,
  AgentOverlapMapView,
  AgentQueueView,
  MemoryGraphView,
} from './views/ContextControlViews.tsx'
import { SwarmTimelineBar } from './SwarmTimelineBar.tsx'
import type { SwarmTimelineActions, SwarmTimelineState } from './swarm-timeline-store.ts'
import {
  EMPTY_HARNESS_FLEET_STATE,
  toReadOnlyFleetActions,
  type HarnessFleetActions,
  type HarnessFleetReadActions,
  type HarnessFleetState,
} from './harness-fleet-store.ts'
import { HarnessFleetView } from './views/HarnessFleetView.tsx'
import css from './SwarmWorkbench.module.css'

/** Window custom event dispatched when opening an Org-managed agent's permissions & profile in `组织与智能体`. */
export const SWARM_CONFIGURE_AGENT_EVENT = 'dsh:swarm-configure-agent'

/** Window custom event dispatched when adopting a legacy ephemeral specialist into `组织与智能体`. */
export const SWARM_ADOPT_AGENT_EVENT = 'dsh:swarm-adopt-agent'

/** Window custom event dispatched when clicking a cross-surface Source Badge to open its originating surface. */
export const SWARM_NAVIGATE_SOURCE_EVENT = 'dsh:swarm-navigate-source'

/** Window custom event dispatched when confirming a waiting `HumanActor` elicitation gate step. */
export const SWARM_CONFIRM_HUMAN_GATE_EVENT = 'dsh:swarm-confirm-human-gate'

/** Detail payload carried by {@link SWARM_CONFIGURE_AGENT_EVENT}. */
export interface SwarmConfigureAgentDetail {
  readonly residentId: string
}

/** Detail payload carried by {@link SWARM_ADOPT_AGENT_EVENT}. */
export interface SwarmAdoptAgentDetail {
  readonly name: string
  readonly roleTitle?: string
  readonly prompt?: string
  readonly model?: string
  readonly leadResidentId?: string
  readonly claim?: () => {
    readonly resolve: () => void
    readonly reject: (reason?: unknown) => void
  }
}

/** Detail payload carried by {@link SWARM_NAVIGATE_SOURCE_EVENT}. */
export interface SwarmNavigateSourceDetail {
  readonly sourceKind: SwarmSourceKind
  readonly sourceId: string
}

/** Detail payload carried by {@link SWARM_CONFIRM_HUMAN_GATE_EVENT}. */
export interface SwarmConfirmHumanGateDetail {
  readonly waveId: string
  readonly stepId: string
  readonly claim?: () => {
    readonly resolve: () => void
    readonly reject: (reason?: unknown) => void
  }
}

/** Props for {@link SwarmWorkbench}. */
export interface SwarmWorkbenchProps extends SwarmViewCallbacks {
  /** Unified Org + Swarm view-model (live workspace + session projection or simulated wave preview). */
  readonly model: SwarmViewModel
  /** Localized translation function bound to `agent-team`. */
  readonly t: TranslateNS<typeof NS>
  /** Optional initial active view id; defaults to `'lanes'`. */
  readonly initialView?: SwarmViewId
  /** Optional controlled active view id. */
  readonly activeView?: SwarmViewId
  /** Optional callback when the user switches views. */
  readonly onViewChange?: (view: SwarmViewId) => void
  /** Optional explicit list of selectable cross-surface entries overriding `model.crossSurfaceEntries`. */
  readonly crossSurfaceEntries?: readonly CrossSurfaceSwarmEntry[]
  /** Optional controlled selected cross-surface entry id. */
  readonly activeEntryId?: string
  /** Optional callback when the user selects a cross-surface wave, task/goal run, or session entry. */
  readonly onSelectEntry?: (entryId: string) => void
  /** Optional callback to exit simulated wave preview when `model.isPreview` is true. */
  readonly onExitPreview?: () => void
  /** Optional durable full-lifecycle timeline snapshot for the global scrubber bar. */
  readonly timeline?: SwarmTimelineState
  /** Optional interactive controls for the global timeline scrubber bar. */
  readonly timelineActions?: SwarmTimelineActions
  /** Optional live Orca-style Harness Fleet snapshot for the Harness Fleet tab. */
  readonly harnessFleet?: HarnessFleetState
  /** Optional interactive RPC controls for the Harness Fleet tab. */
  readonly harnessFleetActions?: HarnessFleetReadActions | HarnessFleetActions
  /** Optional callback opening a durable Orsus Session from a Harness Fleet workspace card. */
  readonly onOpenFleetSession?: (sessionId: import('@moonweaveai/orsus-session/types').SessionId) => void
  /** Optional initial top-level workbench mode (`'swarm'` or `'harnessFleet'`). */
  readonly initialMode?: 'swarm' | 'harnessFleet'
  /** Optional controlled workbench mode (`'swarm'` or `'harnessFleet'`). */
  readonly activeMode?: 'swarm' | 'harnessFleet'
  /** Optional callback when the user switches between Swarm views and Harness Fleet Console. */
  readonly onModeChange?: (mode: 'swarm' | 'harnessFleet') => void
  /** Compact spacing for the docked Session Split-Pane drawer. */
  readonly compact?: boolean
  /** Disable all launch, adoption, configuration, approval, steering, and worktree mutation controls (monitor-only). */
  readonly readOnly?: boolean
  /** Omit the inner Harness Fleet tab when an enclosing page switch already renders it. */
  readonly hideHarnessTab?: boolean
}

function findMatchingWaveEntry(
  entries: readonly CrossSurfaceSwarmEntry[],
  detail: OpenSwarmWaveDetail | null | undefined,
): CrossSurfaceSwarmEntry | undefined {
  if (detail === null || detail === undefined) return undefined
  if (detail.waveId !== undefined && detail.waveId.length > 0) {
    const byWave = entries.find(entry => entry.waveId === detail.waveId)
    if (byWave !== undefined) return byWave
  }
  if (detail.groupId !== undefined && detail.groupId.length > 0) {
    const byGroup = entries.find(
      entry => entry.groupId === detail.groupId || (entry.sourceKind === 'group' && entry.sourceId === detail.groupId),
    )
    if (byGroup !== undefined) return byGroup
  }
  if (detail.runId !== undefined && detail.runId.length > 0) {
    const byRun = entries.find(entry => entry.runId === detail.runId || entry.sourceId === detail.runId)
    if (byRun !== undefined) return byRun
  }
  return undefined
}

function groupForView(viewId: SwarmViewId): SwarmViewGroupId {
  for (const group of SWARM_VIEW_GROUPS) {
    if (group.views.some(view => view.id === viewId)) return group.id
  }
  return 'liveFlow'
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`
  return String(tokens)
}

function renderView(
  viewId: SwarmViewId,
  model: SwarmViewModel,
  t: TranslateNS<typeof NS>,
  onOpenAgent?: (agent: SwarmAgentNode) => void,
  onDecideApproval?: (waitingId: string, decision: 'approved' | 'denied') => Promise<void> | void,
  onConfigureAgent?: (agent: SwarmAgentNode) => void,
  onAdoptAgent?: (agent: SwarmAgentNode) => Promise<void> | void,
  onNavigateSource?: (sourceKind: SwarmSourceKind, sourceId: string) => void,
  onConfirmHumanGate?: (waveId: string, stepId: string) => Promise<void> | void,
  isHistorical = false,
) {
  const props = {
    model,
    t,
    isHistorical,
    ...onOpenAgent === undefined ? {} : { onOpenAgent },
    ...onDecideApproval === undefined ? {} : { onDecideApproval },
    ...onConfigureAgent === undefined ? {} : { onConfigureAgent },
    ...onAdoptAgent === undefined ? {} : { onAdoptAgent },
    ...onNavigateSource === undefined ? {} : { onNavigateSource },
    ...onConfirmHumanGate === undefined ? {} : { onConfirmHumanGate },
  }
  switch (viewId) {
    case 'lanes': return <AgentLanesView {...props} />
    case 'waterfall': return <TraceWaterfallView {...props} />
    case 'metro': return <AgentMetroMapView {...props} />
    case 'loop': return <AgentLoopView {...props} />
    case 'state': return <AgentStateMachineView {...props} />
    case 'crew': return <AgentCrewView {...props} />
    case 'fleet': return <AgentFleetView {...props} />
    case 'graph': return <AgentGraphView {...props} />
    case 'org': return <AgentOrgChartView {...props} />
    case 'tree': return <AgentTreeView {...props} />
    case 'handoff': return <AgentHandoffView {...props} />
    case 'memory': return <MemoryGraphView {...props} />
    case 'overlap': return <AgentOverlapMapView {...props} />
    case 'queue': return <AgentQueueView {...props} />
    case 'flame': return <AgentFlameGraphView {...props} />
  }
}

/**
 * Interactive 15-view Affect-UI Swarm Workbench featuring a single 4px-tray segmented
 * group & view switcher, cross-surface wave/run selector pills with clickable Source Badges,
 * and compact inline telemetry strip.
 * @param props - unified view-model, locale translator, view selection callbacks, and layout mode.
 * @returns complete Affect-UI workbench shell.
 */
export function SwarmWorkbench({
  model,
  t,
  initialView = 'lanes',
  activeView: controlledView,
  onViewChange,
  crossSurfaceEntries,
  activeEntryId: controlledEntryId,
  onSelectEntry,
  onOpenAgent,
  onDecideApproval,
  onConfigureAgent,
  onAdoptAgent,
  onNavigateSource,
  onConfirmHumanGate,
  onExitPreview,
  timeline,
  timelineActions,
  harnessFleet,
  harnessFleetActions,
  onOpenFleetSession,
  initialMode = 'swarm',
  activeMode: controlledMode,
  readOnly = false,
  hideHarnessTab = false,
  onModeChange,
  compact = false,
}: SwarmWorkbenchProps) {
  const entries = model.isPreview ? [] : (crossSurfaceEntries ?? model.crossSurfaceEntries ?? [])
  const [internalView, setInternalView] = useState<SwarmViewId>(initialView)
  const [internalMode, setInternalMode] = useState<'swarm' | 'harnessFleet'>(initialMode)
  const [internalEntryId, setInternalEntryId] = useState<string | null>(() => {
    const initialFocus = findMatchingWaveEntry(entries, swarmWaveFocusStore.getSnapshot())
    return initialFocus?.id ?? null
  })
  const lastHandledNonceRef = useRef(0)
  const entriesRef = useRef(entries)
  entriesRef.current = entries
  const onSelectEntryRef = useRef(onSelectEntry)
  onSelectEntryRef.current = onSelectEntry
  const onViewChangeRef = useRef(onViewChange)
  onViewChangeRef.current = onViewChange

  const applyFocusRequest = (request: SwarmWaveFocusRequest | null | undefined): void => {
    if (request === null || request === undefined) return
    if (request.nonce <= lastHandledNonceRef.current) return
    const matched = findMatchingWaveEntry(entriesRef.current, request)
    if (matched === undefined) return
    lastHandledNonceRef.current = request.nonce
    consumeSwarmWaveFocus(request.nonce)
    setInternalEntryId(matched.id)
    onSelectEntryRef.current?.(matched.id)
    setInternalView('lanes')
    onViewChangeRef.current?.('lanes')
  }

  useEffect(() => {
    applyFocusRequest(swarmWaveFocusStore.getSnapshot())
    const unsubFocus = swarmWaveFocusStore.subscribe(() => {
      applyFocusRequest(swarmWaveFocusStore.getSnapshot())
    })
    if (typeof window === 'undefined') return unsubFocus
    const onOpenWave = (event: Event): void => {
      if (handledOpenSwarmWaveEvents.has(event)) return
      const detail = (event as CustomEvent<OpenSwarmWaveDetail | undefined>).detail
      if (detail === undefined) return
      requestSwarmWaveFocus(detail)
    }
    window.addEventListener(OPEN_SWARM_WAVE_EVENT, onOpenWave)
    return () => {
      unsubFocus()
      window.removeEventListener(OPEN_SWARM_WAVE_EVENT, onOpenWave)
    }
  }, [])

  useEffect(() => {
    const pending = swarmWaveFocusStore.getSnapshot()
    if (pending !== null && pending.nonce > lastHandledNonceRef.current) {
      applyFocusRequest(pending)
    }
  }, [entries])

  const isHistoricalWindow = timeline !== undefined && (timeline.preset !== 'live' || timeline.playheadMs !== null)
  const selectedEntryId = controlledEntryId ?? internalEntryId
  const selectedEntry = selectedEntryId === null
    ? undefined
    : entries.find(entry => entry.id === selectedEntryId)
  const activeModel = useMemo(() => {
    if (selectedEntry === undefined) return model
    if (!isHistoricalWindow) return selectedEntry.model
    const entryWaveIds = new Set(selectedEntry.model.waves.map(wave => String(wave.id)))
    entryWaveIds.add(selectedEntry.id)
    const filteredSpans = timeline.spans.filter(span =>
      (span.waveId !== undefined && entryWaveIds.has(span.waveId))
      || span.sessionId === selectedEntry.sourceId
      || span.id.startsWith(`${selectedEntry.id}:`))
    const filteredWaves = timeline.waves.filter(wave =>
      entryWaveIds.has(wave.id)
      || wave.sourceId === selectedEntry.sourceId
      || wave.sessionId === selectedEntry.sourceId)
    if (filteredSpans.length === 0 && filteredWaves.length === 0) {
      return selectedEntry.model
    }
    return mergeSwarmHistoryIntoModel(selectedEntry.model, {
      ...timeline,
      waves: filteredWaves,
      spans: filteredSpans,
      handoffs: timeline.handoffs.filter(ho =>
        ho.sessionId === selectedEntry.sourceId
        || ho.threadId === selectedEntry.sourceId
        || ho.id.startsWith(`${selectedEntry.id}:`)),
      stateTransitions: timeline.stateTransitions.filter(tr =>
        tr.sessionId === selectedEntry.sourceId
        || tr.id.startsWith(`${selectedEntry.id}:`)),
      taskEvents: timeline.taskEvents.filter(tk => tk.sessionId === selectedEntry.sourceId),
    })
  }, [selectedEntry, model, isHistoricalWindow, timeline])
  const showTimelineBar = !activeModel.isPreview
    && timeline !== undefined
    && timelineActions !== undefined
    && (timeline.connected || timeline.earliestMs !== null || timeline.totalSpans > 0 || timeline.totalWaves > 0)
  const highlightedEntryId = selectedEntry?.id
    ?? entries.find(entry =>
      activeModel.sourceKind !== undefined
      && activeModel.sourceId !== undefined
      && entry.sourceKind === activeModel.sourceKind
      && entry.sourceId === activeModel.sourceId)?.id
    ?? null

  const activeView = controlledView ?? internalView
  const activeMode = controlledMode ?? internalMode
  const activeGroupId = groupForView(activeView)
  const activeGroup = SWARM_VIEW_GROUPS.find(group => group.id === activeGroupId) ?? SWARM_VIEW_GROUPS[0]

  const selectMode = (nextMode: 'swarm' | 'harnessFleet'): void => {
    setInternalMode(nextMode)
    onModeChange?.(nextMode)
  }

  const handleConfigureAgent = (agent: SwarmAgentNode): void => {
    if (onConfigureAgent !== undefined) {
      onConfigureAgent(agent)
      return
    }
    if (agent.residentId === undefined || typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent<SwarmConfigureAgentDetail>(SWARM_CONFIGURE_AGENT_EVENT, {
      detail: { residentId: agent.residentId },
    }))
  }

  const handleAdoptAgent = (agent: SwarmAgentNode): Promise<void> | void => {
    if (onAdoptAgent !== undefined) return onAdoptAgent(agent)
    if (typeof window === 'undefined') return undefined
    const lead = activeModel.agents.find(candidate => candidate.role === 'lead')
    const promptParts = [
      agent.description,
      agent.assignedTasks[0]?.subject,
      agent.assignedTasks[0]?.description,
    ].filter((part): part is string => part !== undefined && part.trim().length > 0)
    const prompt = promptParts.join('\n')
    return new Promise<void>((resolve, reject) => {
      const claimState = { claimed: false }
      const detail: SwarmAdoptAgentDetail = {
        name: agent.displayName,
        ...agent.roleTitle === undefined ? {} : { roleTitle: agent.roleTitle },
        ...prompt.length === 0 ? {} : { prompt },
        ...agent.model === undefined ? {} : { model: agent.model },
        ...lead?.residentId === undefined ? {} : { leadResidentId: lead.residentId },
        claim: () => {
          claimState.claimed = true
          return { resolve, reject }
        },
      }
      window.dispatchEvent(new CustomEvent<SwarmAdoptAgentDetail>(SWARM_ADOPT_AGENT_EVENT, { detail }))
      if (!claimState.claimed) resolve()
    })
  }

  const handleNavigateSource = (sourceKind: SwarmSourceKind, sourceId: string): void => {
    if (onNavigateSource !== undefined) {
      onNavigateSource(sourceKind, sourceId)
      return
    }
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent<SwarmNavigateSourceDetail>(SWARM_NAVIGATE_SOURCE_EVENT, {
      detail: { sourceKind, sourceId },
    }))
  }

  const handleConfirmHumanGate = (waveId: string, stepId: string): Promise<void> | void => {
    if (onConfirmHumanGate !== undefined) return onConfirmHumanGate(waveId, stepId)
    if (typeof window === 'undefined') return undefined
    return new Promise<void>((resolve, reject) => {
      const claimState = { claimed: false }
      const detail: SwarmConfirmHumanGateDetail = {
        waveId,
        stepId,
        claim: () => {
          claimState.claimed = true
          return { resolve, reject }
        },
      }
      window.dispatchEvent(new CustomEvent<SwarmConfirmHumanGateDetail>(SWARM_CONFIRM_HUMAN_GATE_EVENT, { detail }))
      if (!claimState.claimed) resolve()
    })
  }

  const selectEntry = (entryId: string): void => {
    setInternalEntryId(entryId)
    onSelectEntry?.(entryId)
  }

  const selectView = (view: SwarmViewId): void => {
    selectMode('swarm')
    setInternalView(view)
    onViewChange?.(view)
  }

  const selectGroup = (groupId: SwarmViewGroupId): void => {
    selectMode('swarm')
    const group = SWARM_VIEW_GROUPS.find(candidate => candidate.id === groupId)
    const first = group?.views[0]
    if (first !== undefined) selectView(first.id)
  }

  const activeAgents = activeModel.agents.filter(agent => agent.status === 'running').length

  return (
    <div
      className={compact
        ? `${css.auiRoot} ${css.workbench} ${css.workbenchCompact}`
        : `${css.auiRoot} ${css.workbench}`}
      data-swarm-workbench
      data-preview={activeModel.isPreview ? 'true' : 'false'}
      data-active-source-kind={activeModel.sourceKind}
    >
      {activeModel.isPreview && (
        <div className={css.previewBanner} role="status">
          <span>{t('page.previewBanner')}</span>
          {onExitPreview !== undefined && (
            <button type="button" className={css.btnQuiet} onClick={onExitPreview}>
              {t('page.previewExit')}
            </button>
          )}
        </div>
      )}

      <nav className={css.navTray} aria-label={t('page.title')}>
        {entries.length > 0 && (
          <div
            className={css.waveSelectorRow}
            role="tablist"
            aria-label={t('source.selectorLabel')}
            data-cross-surface-selector
          >
            {entries.map((entry) => {
              const selected = highlightedEntryId === entry.id
              return (
                <div
                  key={entry.id}
                  className={selected ? `${css.waveSelectorItem} ${css.waveSelectorItemActive}` : css.waveSelectorItem}
                  data-wave-entry={entry.id}
                  data-wave-source-kind={entry.sourceKind}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className={css.waveSelectBtn}
                    onClick={() => { selectEntry(entry.id) }}
                  >
                    <span
                      className={entry.hasHumanGate
                        ? `${css.statusDot} ${css.statusDotWaiting}`
                        : entry.running
                          ? `${css.statusDot} ${css.statusDotRunning}`
                          : `${css.statusDot} ${css.statusDotDone}`}
                      aria-hidden="true"
                    />
                    <span className={css.trunc}>{entry.sourceLabel}</span>
                  </button>
                  <button
                    type="button"
                    className={sourceBadgeClass(entry.sourceKind)}
                    data-source-badge={entry.sourceKind}
                    data-source-id={entry.sourceId}
                    title={t('source.openSurface', { source: t(sourceKindLabelKey(entry.sourceKind)) })}
                    onClick={() => { handleNavigateSource(entry.sourceKind, entry.sourceId) }}
                  >
                    {t(sourceKindLabelKey(entry.sourceKind))}
                  </button>
                </div>
              )
            })}
          </div>
        )}

        <div className={css.navTop}>
          <div className={css.groupRow} role="tablist" aria-label={t('page.title')}>
            {SWARM_VIEW_GROUPS.map((group) => {
              const selected = activeMode === 'swarm' && group.id === activeGroupId
              return (
                <button
                  key={group.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={selected ? `${css.groupTab} ${css.groupTabActive}` : css.groupTab}
                  onClick={() => { selectGroup(group.id) }}
                >
                  {t(group.labelKey)}
                </button>
              )
            })}
            {!hideHarnessTab && (
              <button
                type="button"
                role="tab"
                aria-selected={activeMode === 'harnessFleet'}
                data-swarm-tab="harness-fleet"
                className={activeMode === 'harnessFleet' ? `${css.groupTab} ${css.groupTabActive}` : css.groupTab}
                onClick={() => { selectMode('harnessFleet') }}
              >
                {t('harness.tab')}
              </button>
            )}
          </div>

          <div className={css.metricsStrip}>
            <span className={css.metricItem}>
              {activeModel.agents.length} {t('kpi.agents')}
            </span>
            <span className={css.metricItem}>
              <span
                className={activeAgents > 0 ? `${css.statusDot} ${css.statusDotRunning}` : css.statusDot}
                aria-hidden="true"
              />
              {activeAgents} {t('kpi.active')}
            </span>
            {activeModel.totalTokens > 0 && (
              <span className={css.metricItem}>
                {t('common.tokCompact', { value: formatCompactTokens(activeModel.totalTokens) })}
              </span>
            )}
            {activeModel.conflictCount > 0 && (
              <span className={`${css.metricItem} ${css.metricDanger}`}>
                {activeModel.conflictCount} {t('kpi.conflicts')}
              </span>
            )}
          </div>
        </div>

        {activeMode === 'swarm' && (
          <div className={css.viewPillRow}>
            {(activeGroup?.views ?? []).map((view) => {
              const selected = view.id === activeView
              return (
                <button
                  key={view.id}
                  type="button"
                  aria-pressed={selected}
                  className={selected ? `${css.viewPill} ${css.viewPillActive}` : css.viewPill}
                  onClick={() => { selectView(view.id) }}
                >
                  {t(view.labelKey)}
                </button>
              )
            })}
          </div>
        )}
      </nav>

      {showTimelineBar && (
        <SwarmTimelineBar
          state={timeline}
          actions={timelineActions}
          t={t}
          compact={compact}
        />
      )}

      <section className={css.canvasShell}>
        {activeMode === 'harnessFleet'
          ? (
            <HarnessFleetView
              state={harnessFleet ?? EMPTY_HARNESS_FLEET_STATE}
              actions={harnessFleetActions === undefined
                ? undefined
                : (readOnly ? toReadOnlyFleetActions(harnessFleetActions) : harnessFleetActions)}
              {...timeline === undefined ? {} : { timeline }}
              {...onOpenFleetSession === undefined ? {} : { onOpenSession: onOpenFleetSession }}
              readOnly={readOnly}
              t={t}
            />
          )
          : renderView(
            activeView,
            activeModel,
            t,
            onOpenAgent,
            readOnly ? undefined : onDecideApproval,
            readOnly ? undefined : handleConfigureAgent,
            readOnly ? undefined : handleAdoptAgent,
            handleNavigateSource,
            readOnly ? undefined : handleConfirmHumanGate,
            isHistoricalWindow,
          )}
      </section>
    </div>
  )
}
