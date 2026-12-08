// @vitest-environment jsdom
/** Tests for full-lifecycle Swarm timeline history, SwarmTimelineBar, 5000+ span virtualization, P1-19, and P1-29. */

import { Profiler } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { SessionListState, SessionSnapshot, UseProjection } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import type {
  TeamHandoffId,
  TeamProjection,
  TeamSpanId,
  TeamTaskId,
} from '@moonweaveai/orsus-experimental-agent-team/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import type { OrgSnapshot } from '../src/client/org-swarm-store.ts'
import {
  ALL_SWARM_VIEW_IDS,
  deriveUnifiedSwarmModel,
  mergeSwarmHistoryIntoModel,
  type NormalizedSwarmSpan,
  type SwarmViewModel,
} from '../src/client/swarm-data.ts'
import {
  computeAdaptiveBucketMs,
  createSwarmTimelineController,
  EMPTY_SWARM_TIMELINE_STATE,
  type SwarmTimelineActions,
  type SwarmTimelineQueryResult,
  type SwarmTimelineState,
} from '../src/client/swarm-timeline-store.ts'
import { SwarmTimelineBar } from '../src/client/SwarmTimelineBar.tsx'
import { SwarmWorkbench } from '../src/client/SwarmWorkbench.tsx'
import { SwarmPage, type SwarmPageProps } from '../src/client/SwarmPage.tsx'
import { TeamPanel, type TeamPanelProps } from '../src/client/TeamPanel.tsx'
import { AgentLanesView, TraceWaterfallView } from '../src/client/views/LiveFlowViews.tsx'
import { AgentFlameGraphView, AgentHandoffView, AgentQueueView } from '../src/client/views/ContextControlViews.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const t = makeTranslate(en, commonEn)

const BASE_MS = 1_710_000_000_000

function makeOrg(): OrgSnapshot {
  return {
    connected: true,
    people: [
      { id: 'owner-1', kind: 'human', name: 'Lead Owner', status: 'active', title: 'Director' },
      { id: 'nova', kind: 'agent', name: 'Nova', status: 'active', roleId: 'r1', model: 'claude-sonnet-4', perms: { files: 'write' } },
      { id: 'atlas', kind: 'agent', name: 'Atlas', status: 'active', roleId: 'r2', model: 'gemini-2.5-pro', perms: { web: 'read' } },
    ],
    teams: [{ id: 'team-1', name: 'Core', purpose: 'Core delivery', owner: 'owner-1' }],
    roles: [
      { id: 'r1', name: 'Architect', team: 'team-1', desc: 'Lead', holder: 'nova' },
      { id: 'r2', name: 'Verifier', team: 'team-1', desc: 'QA', holder: 'atlas' },
    ],
    workSessions: [],
    groups: [],
    runs: [],
    goals: [],
  }
}

function makeHistoryResult(overrides: Partial<SwarmTimelineQueryResult> = {}): SwarmTimelineQueryResult {
  const earliestMs = BASE_MS
  const latestMs = BASE_MS + 3_600_000
  return {
    spaceId: 'space-1',
    earliestMs,
    latestMs,
    totalWaves: 2,
    totalSpans: 4,
    totalHandoffs: 1,
    totalStateTransitions: 2,
    totalTaskEvents: 2,
    windowFromMs: earliestMs,
    windowToMs: latestMs,
    bucketMs: 60_000,
    buckets: [
      { startMs: earliestMs, endMs: earliestMs + 900_000, activeAgents: 2, spanCount: 2, tokenCount: 1_200, errorCount: 0 },
      { startMs: earliestMs + 900_000, endMs: earliestMs + 1_800_000, activeAgents: 2, spanCount: 1, tokenCount: 800, errorCount: 1 },
      { startMs: earliestMs + 1_800_000, endMs: latestMs, activeAgents: 1, spanCount: 1, tokenCount: 600, errorCount: 0 },
    ],
    waves: [
      {
        id: 'wave-hist-1',
        spaceId: 'space-1',
        source: 'collab',
        label: 'Historical Release Wave',
        status: 'done',
        startedAt: earliestMs + 60_000,
        endedAt: earliestMs + 1_500_000,
        updatedAt: earliestMs + 1_500_000,
        coordinatorAgentId: 'nova',
        taskIds: ['task-hist-1'],
        memberNames: ['Nova', 'Atlas'],
      },
    ],
    spans: [
      {
        id: 'span-hist-1',
        spaceId: 'space-1',
        source: 'team',
        waveId: 'wave-hist-1',
        agentId: 'nova',
        agentName: 'Nova',
        kind: 'orchestrator',
        label: 'Plan release checklist',
        startMs: earliestMs + 60_000,
        endMs: earliestMs + 600_000,
        durationMs: 540_000,
        tokenIn: 500,
        tokenOut: 300,
        status: 'ok',
        depth: 0,
      },
      {
        id: 'span-hist-2',
        spaceId: 'space-1',
        source: 'team',
        waveId: 'wave-hist-1',
        parentSpanId: 'span-hist-1',
        agentId: 'atlas',
        agentName: 'Atlas',
        kind: 'tool',
        label: 'Run verification gate',
        startMs: earliestMs + 950_000,
        endMs: earliestMs + 1_450_000,
        durationMs: 500_000,
        tokenIn: 400,
        tokenOut: 250,
        status: 'error',
        depth: 1,
      },
    ],
    handoffs: [
      {
        id: 'ho-hist-1',
        spaceId: 'space-1',
        source: 'team',
        fromAgent: 'Nova',
        toAgent: 'Atlas',
        timestamp: earliestMs + 620_000,
        objective: 'Verify build artifacts and check regressions',
        taskId: 'task-hist-1',
        tokenBudget: 2_000,
        compressionRatio: 0.78,
        artifactPaths: ['packages/client/ui-space/src/client/SpacePage.tsx'],
      },
    ],
    stateTransitions: [
      {
        id: 'tr-hist-1',
        spaceId: 'space-1',
        source: 'team',
        agentName: 'Nova',
        from: 'idle',
        to: 'planning',
        timestamp: earliestMs + 60_000,
        reason: 'Start historical wave',
      },
      {
        id: 'tr-hist-2',
        spaceId: 'space-1',
        source: 'team',
        agentName: 'Atlas',
        from: 'executing',
        to: 'verifying',
        timestamp: earliestMs + 950_000,
        reason: 'Run suite',
      },
    ],
    taskEvents: [
      {
        id: 'te-hist-1',
        spaceId: 'space-1',
        source: 'team',
        taskId: 'task-hist-1',
        revision: 1,
        subject: 'Ship unified timeline',
        status: 'in_progress',
        ownerId: 'Nova',
        writeScopes: ['packages/experimental/client-ui-agent-team'],
        timestamp: earliestMs + 100_000,
      },
      {
        id: 'te-hist-2',
        spaceId: 'space-1',
        source: 'team',
        taskId: 'task-hist-1',
        revision: 2,
        subject: 'Ship unified timeline',
        status: 'completed',
        ownerId: 'Nova',
        writeScopes: ['packages/experimental/client-ui-agent-team'],
        timestamp: earliestMs + 1_500_000,
      },
    ],
    nextCursor: 'cursor-page-2',
    ...overrides,
  }
}

describe('SwarmTimelineController & querySwarmTimeline integration', () => {
  it('computes adaptive LOD bucket sizes across narrow and multi-week intervals', () => {
    expect(computeAdaptiveBucketMs(15 * 60_000)).toBeLessThanOrEqual(15_000)
    expect(computeAdaptiveBucketMs(24 * 3_600_000)).toBeGreaterThanOrEqual(15 * 60_000)
    expect(computeAdaptiveBucketMs(30 * 86_400_000)).toBeGreaterThanOrEqual(6 * 3_600_000)
  })

  it('loads durable history on connect, handles presets, range debounce, pagination, live refresh, and Space reset', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(BASE_MS + 3_600_000))

    const page1 = makeHistoryResult()
    const page2 = makeHistoryResult({
      spans: [
        {
          id: 'span-hist-3',
          spaceId: 'space-1',
          source: 'team',
          agentId: 'nova',
          agentName: 'Nova',
          kind: 'synthesis',
          label: 'Publish release summary',
          startMs: BASE_MS + 2_000_000,
          endMs: BASE_MS + 2_400_000,
          durationMs: 400_000,
          tokenIn: 300,
          tokenOut: 400,
          status: 'ok',
          depth: 0,
        },
      ],
      nextCursor: null,
    })

    const actFn = vi.fn(async (_action: string, input: Readonly<Record<string, unknown>>) => {
      if (input['cursor'] === 'cursor-page-2') return { ok: true, value: page2 }
      return { ok: true, value: page1 }
    })

    const ctx = new Context()
    const controller = createSwarmTimelineController(ctx)
    ctx.provide('workspaceStore' as never, { act: actFn } as never)
    await vi.waitFor(() => { expect(controller.store.getSnapshot().spans).toHaveLength(2) })

    expect(actFn).toHaveBeenCalledWith('querySwarmTimeline', expect.objectContaining({ limit: 600 }))
    expect(controller.store.getSnapshot().overviewBuckets).toHaveLength(3)
    expect(controller.store.getSnapshot().nextCursor).toBe('cursor-page-2')

    // Pagination appends and deduplicates spans.
    await controller.loadMore()
    expect(controller.store.getSnapshot().spans.map(s => s.id)).toEqual(['span-hist-1', 'span-hist-2', 'span-hist-3'])
    expect(controller.store.getSnapshot().nextCursor).toBeNull()

    // Quick preset issues adaptive bucketMs query.
    actFn.mockClear()
    controller.setPreset('15m')
    await Promise.resolve()
    expect(controller.store.getSnapshot().preset).toBe('15m')
    expect(actFn).toHaveBeenCalledTimes(1)
    const [presetAction, presetPayload] = actFn.mock.calls[0] ?? []
    expect(presetAction).toBe('querySwarmTimeline')
    expect(presetPayload?.['fromMs']).toBe(BASE_MS + 3_600_000 - 15 * 60_000)
    expect(presetPayload?.['toMs']).toBe(BASE_MS + 3_600_000)
    expect(typeof presetPayload?.['bucketMs']).toBe('number')

    // Rapid setRange calls debounce to a single backend request.
    actFn.mockClear()
    controller.setRange(BASE_MS + 100_000, BASE_MS + 800_000)
    controller.setRange(BASE_MS + 200_000, BASE_MS + 900_000)
    expect(actFn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(150)
    expect(actFn).toHaveBeenCalledTimes(1)
    expect(actFn).toHaveBeenCalledWith('querySwarmTimeline', expect.objectContaining({
      fromMs: BASE_MS + 200_000,
      toMs: BASE_MS + 900_000,
    }))

    // Incremental live wave activity refreshes in live mode and resets cleanly on Space switch.
    actFn.mockClear()
    controller.setPreset('live')
    await Promise.resolve()
    actFn.mockClear()
    controller.notifyLiveWaveActivity()
    await vi.advanceTimersByTimeAsync(2_100)
    expect(actFn).toHaveBeenCalled()

    actFn.mockClear()
    controller.resetForSpaceSwitch()
    await Promise.resolve()
    expect(actFn).toHaveBeenCalledWith('querySwarmTimeline', expect.objectContaining({ limit: 600 }))
  })
})

describe('SwarmTimelineBar canvas, range selection, presets, wheel zoom & playhead playback', () => {
  it('renders high-DPI histogram bars and error markers, and supports presets, drag, handles, wheel zoom, and Play/Pause', () => {
    const fillRect = vi.fn()
    const clearRect = vi.fn()
    const beginPath = vi.fn()
    const moveTo = vi.fn()
    const lineTo = vi.fn()
    const stroke = vi.fn()
    const save = vi.fn()
    const restore = vi.fn()
    const scale = vi.fn()

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect,
      clearRect,
      beginPath,
      moveTo,
      lineTo,
      stroke,
      save,
      restore,
      scale,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
    } as never)

    const result = makeHistoryResult()
    const baseState: SwarmTimelineState = {
      ...EMPTY_SWARM_TIMELINE_STATE,
      connected: true,
      preset: 'all',
      earliestMs: result.earliestMs,
      latestMs: result.latestMs,
      windowFromMs: result.earliestMs,
      windowToMs: result.latestMs,
      bucketMs: result.bucketMs,
      overviewBuckets: result.buckets,
      windowBuckets: result.buckets,
      totalWaves: result.totalWaves,
      totalSpans: result.totalSpans,
      waves: result.waves,
      spans: result.spans,
      nextCursor: 'page-2',
    }

    const actions: SwarmTimelineActions = {
      setPreset: vi.fn(),
      setRange: vi.fn(),
      setPlayhead: vi.fn(),
      setPlaying: vi.fn(),
      loadMore: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn().mockResolvedValue(undefined),
    }

    const { container, rerender } = render(<SwarmTimelineBar state={baseState} actions={actions} t={t} />)
    const track = container.querySelector<HTMLElement>('[data-timeline-track]')!
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      left: 0, right: 600, top: 0, bottom: 46, width: 600, height: 46, x: 0, y: 0, toJSON: () => ({}),
    })

    // Canvas rendered activity bars and error markers.
    expect(fillRect).toHaveBeenCalled()

    // Quick zoom presets
    fireEvent.click(container.querySelector('[data-timeline-preset="15m"]')!)
    expect(actions.setPreset).toHaveBeenCalledWith('15m')
    fireEvent.click(container.querySelector('[data-timeline-preset="7d"]')!)
    expect(actions.setPreset).toHaveBeenCalledWith('7d')
    fireEvent.click(container.querySelector('[data-timeline-jump-live]')!)
    expect(actions.setPreset).toHaveBeenCalledWith('live')

    // Load more pagination button
    fireEvent.click(container.querySelector('[data-timeline-load-more]')!)
    expect(actions.loadMore).toHaveBeenCalledOnce()

    // Drag-to-select a sub-window on the timeline track
    fireEvent.pointerDown(track, { button: 0, clientX: 120, pointerId: 1 })
    fireEvent.pointerMove(track, { button: 0, clientX: 360, pointerId: 1 })
    fireEvent.pointerUp(track, { button: 0, clientX: 360, pointerId: 1 })
    expect(actions.setRange).toHaveBeenLastCalledWith(
      BASE_MS + Math.round((120 / 600) * 3_600_000),
      BASE_MS + Math.round((360 / 600) * 3_600_000),
    )

    // Left edge handle keyboard adjust + drag
    const startHandle = container.querySelector<HTMLButtonElement>('[data-timeline-handle="start"]')!
    fireEvent.keyDown(startHandle, { key: 'ArrowRight' })
    expect(actions.setRange).toHaveBeenCalled()

    // Mouse-wheel zoom around pointer
    ;(actions.setRange as ReturnType<typeof vi.fn>).mockClear()
    fireEvent.wheel(track, { deltaY: -120, clientX: 300 })
    expect(actions.setRange).toHaveBeenCalledTimes(1)
    const [zoomFrom, zoomTo] = (actions.setRange as ReturnType<typeof vi.fn>).mock.calls[0] as [number, number]
    expect(zoomTo - zoomFrom).toBeLessThan(3_600_000)

    // Click without drag places playhead
    fireEvent.pointerDown(track, { button: 0, clientX: 180, pointerId: 2 })
    fireEvent.pointerUp(track, { button: 0, clientX: 180, pointerId: 2 })
    expect(actions.setPlayhead).toHaveBeenCalledWith(BASE_MS + (180 / 600) * 3_600_000)

    // Play/Pause toggle & RAF advancement
    fireEvent.click(container.querySelector('[data-timeline-play-toggle]')!)
    expect(actions.setPlaying).toHaveBeenCalledWith(true)

    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    rerender(
      <SwarmTimelineBar
        state={{ ...baseState, playing: true, playheadMs: BASE_MS }}
        actions={actions}
        t={t}
      />,
    )
    expect(rafCallbacks.length).toBeGreaterThan(0)
    act(() => {
      rafCallbacks[0]!(100)
      rafCallbacks[1]?.(150)
    })
    expect(actions.setPlayhead).toHaveBeenCalled()
  })
})

describe('mergeSwarmHistoryIntoModel across all 15 views & historical ticker pause', () => {
  it('merges durable history seamlessly across all 15 Observatory views and replays running state at playhead', () => {
    const org = makeOrg()
    const baseModel = deriveUnifiedSwarmModel({ org, activeRunCount: 0, t })
    const result = makeHistoryResult()
    const historyState: SwarmTimelineState = {
      ...EMPTY_SWARM_TIMELINE_STATE,
      connected: true,
      preset: 'all',
      earliestMs: result.earliestMs,
      latestMs: result.latestMs,
      windowFromMs: result.earliestMs,
      windowToMs: result.latestMs,
      bucketMs: result.bucketMs,
      overviewBuckets: result.buckets,
      windowBuckets: result.buckets,
      totalWaves: result.totalWaves,
      totalSpans: result.totalSpans,
      totalHandoffs: result.totalHandoffs,
      totalStateTransitions: result.totalStateTransitions,
      totalTaskEvents: result.totalTaskEvents,
      waves: result.waves,
      spans: result.spans,
      handoffs: result.handoffs,
      stateTransitions: result.stateTransitions,
      taskEvents: result.taskEvents,
      // Scrub playhead right into the middle of span-hist-1 (60s..600s) before span-hist-2 starts (950s).
      playheadMs: BASE_MS + 300_000,
    }

    const merged = mergeSwarmHistoryIntoModel(baseModel, historyState, org)
    expect(merged.sessionEnded).toBe(true)
    expect(merged.spans).toHaveLength(1)
    expect(merged.spans[0]?.id).toBe('span-hist-1')
    expect(merged.spans[0]?.status).toBe('running')
    expect(merged.tasks[0]?.status).toBe('in_progress')

    // All 15 views render cleanly over the historical merged model.
    const fullHistoryModel = mergeSwarmHistoryIntoModel(baseModel, { ...historyState, playheadMs: null }, org)
    expect(fullHistoryModel.spans).toHaveLength(2)
    expect(fullHistoryModel.handoffs).toHaveLength(1)
    expect(fullHistoryModel.tasks[0]?.status).toBe('completed')

    const timelineActions: SwarmTimelineActions = {
      setPreset: vi.fn(),
      setRange: vi.fn(),
      setPlayhead: vi.fn(),
      setPlaying: vi.fn(),
      loadMore: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn().mockResolvedValue(undefined),
    }

    for (const viewId of ALL_SWARM_VIEW_IDS) {
      const rendered = render(
        <SwarmWorkbench
          model={fullHistoryModel}
          t={t}
          activeView={viewId}
          timeline={historyState}
          timelineActions={timelineActions}
        />,
      )
      expect(rendered.container.querySelector('[data-swarm-timeline-bar]')).not.toBeNull()
      expect(rendered.container.querySelector(`[data-swarm-view="${viewId}"]`)).not.toBeNull()
      rendered.unmount()
    }
  })

  it('pauses the 1Hz AgentLanesView timer when inspecting a historical interval even if activeRuns > 0', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(BASE_MS + 3_600_000))
    const org = makeOrg()
    const liveModel = deriveUnifiedSwarmModel({ org, activeRunCount: 2, t })
    const onRender = vi.fn()
    render(
      <Profiler id="lanes-hist" onRender={onRender}>
        <AgentLanesView model={liveModel} t={t} isHistorical />
      </Profiler>,
    )
    onRender.mockClear()
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(onRender).not.toHaveBeenCalled()
  })
})

describe('High-volume 60fps stress & bounded virtualization (5,000+ spans)', () => {
  it('renders 5,200 spans, 300 handoffs, and 400 tasks with bounded DOM nodes and fast mount times', () => {
    const spanCount = 5_200
    const org = makeOrg()
    const baseModel = deriveUnifiedSwarmModel({ org, activeRunCount: 0, t })

    const spans: NormalizedSwarmSpan[] = Array.from({ length: spanCount }, (_, idx) => {
      const agent = idx % 2 === 0 ? { id: 'org:nova', name: 'Nova' } : { id: 'org:atlas', name: 'Atlas' }
      const startMs = BASE_MS + idx * 1_000
      return {
        id: `stress-span-${idx}` as TeamSpanId,
        ...idx > 0 && idx % 5 !== 0 ? { parentSpanId: `stress-span-${idx - 1}` as TeamSpanId } : {},
        agentId: agent.id,
        agentName: agent.name,
        kind: idx % 3 === 0 ? 'tool' : 'worker',
        label: `Step ${idx}`,
        startMs,
        endMs: startMs + 600,
        durationMs: 600,
        tokenIn: 100,
        tokenOut: 50,
        status: idx % 500 === 0 ? 'error' : 'ok',
        depth: idx % 5,
      }
    })

    const handoffs = Array.from({ length: 300 }, (_, idx) => ({
      id: `stress-ho-${idx}` as TeamHandoffId,
      fromAgent: 'Nova',
      toAgent: 'Atlas',
      timestamp: BASE_MS + idx * 10_000,
      packet: {
        objective: `Handoff packet #${idx}`,
        constraints: [],
        keyFacts: [],
        artifactPaths: [],
        tokenBudget: 1_000,
        compressionRatio: 0.8,
      },
    }))

    const tasks: SwarmViewModel['tasks'] = Array.from({ length: 400 }, (_, idx) => ({
      id: `stress-task-${idx}` as TeamTaskId,
      revision: 1,
      subject: `Stress task #${idx}`,
      description: 'Virtualized queue row',
      status: idx % 3 === 0 ? 'completed' : idx % 3 === 1 ? 'in_progress' : 'pending',
      ownerName: idx % 2 === 0 ? 'Nova' : 'Atlas',
      blockedBy: [],
      writeScopes: [],
      ready: true,
      writeScopeWarnings: [],
    }))

    const stressModel: SwarmViewModel = {
      ...baseModel,
      spans,
      handoffs,
      tasks,
      sessionEnded: true,
      timelineStartMs: BASE_MS,
      timelineEndMs: BASE_MS + spanCount * 1_000,
      timeBounds: { minMs: BASE_MS, maxMs: BASE_MS + spanCount * 1_000, spanMs: spanCount * 1_000 },
    }

    // 1. TraceWaterfallView virtualizes 5,200 rows -> bounded DOM nodes (< 80)
    const t0 = performance.now()
    const waterfall = render(<TraceWaterfallView model={stressModel} t={t} />)
    const waterfallMs = performance.now() - t0
    const waterfallRows = waterfall.container.querySelectorAll('[data-waterfall-row]')
    expect(waterfall.container.querySelector('[data-virtualized="true"]')).not.toBeNull()
    expect(waterfallRows.length).toBeGreaterThan(0)
    expect(waterfallRows.length).toBeLessThan(80)
    expect(waterfallMs).toBeLessThan(2_000)
    waterfall.unmount()

    // 2. AgentLanesView clusters dense lanes -> bounded DOM blocks (< 260 across 2 agents instead of 5,200)
    const t1 = performance.now()
    const lanes = render(<AgentLanesView model={stressModel} t={t} isHistorical />)
    const lanesMs = performance.now() - t1
    const laneBlocks = lanes.container.querySelectorAll('[data-lane-block]')
    expect(laneBlocks.length).toBeGreaterThan(0)
    expect(laneBlocks.length).toBeLessThan(260)
    expect(lanes.container.querySelectorAll('[data-lane-cluster]').length).toBeGreaterThan(0)
    expect(lanesMs).toBeLessThan(2_000)
    lanes.unmount()

    // 3. AgentFlameGraphView aggregates dense depth rows with zero stack overflow -> bounded bars
    const t2 = performance.now()
    const flame = render(<AgentFlameGraphView model={stressModel} t={t} />)
    const flameMs = performance.now() - t2
    const flameBars = flame.container.querySelectorAll('[data-flame-bar]')
    expect(flameBars.length).toBeGreaterThan(0)
    expect(flameBars.length).toBeLessThanOrEqual(5 * 80)
    expect(flameMs).toBeLessThan(2_000)
    flame.unmount()

    // 4. AgentHandoffView virtualizes 300 handoffs -> bounded articles
    const handoffView = render(<AgentHandoffView model={stressModel} t={t} />)
    expect(handoffView.container.querySelector('[data-virtualized="true"]')).not.toBeNull()
    expect(handoffView.container.querySelectorAll('article').length).toBeLessThan(40)
    handoffView.unmount()

    // 5. AgentQueueView virtualizes 400 tasks across all 3 active columns
    const activeQueueModel: SwarmViewModel = {
      ...stressModel,
      sessionEnded: false,
      orgCounts: { ...stressModel.orgCounts, activeRuns: 1 },
    }
    const queueView = render(<AgentQueueView model={activeQueueModel} t={t} />)
    expect(queueView.container.querySelectorAll('[data-virtualized="true"]').length).toBe(3)
    expect(queueView.container.querySelectorAll('[data-task-progress]').length).toBeLessThan(30)
    queueView.unmount()
  })
})

describe('P1-19 & P1-29 regressions in TeamPanel and SwarmPage', () => {
  it('omits any custom fullscreen ↗ button from TeamPanel drawer header (P1-19)', () => {
    const sessionId = 'lead-sess' as SessionId
    const team: TeamProjection = {
      members: [
        { id: sessionId, name: 'lead', role: 'lead', phase: 'active' },
        { id: 'w1' as SessionId, name: 'worker', role: 'teammate', phase: 'active' },
      ],
      tasks: [],
    }
    const sessions = createSnapshotStore<SessionListState>({
      ids: [sessionId],
      byId: { [sessionId]: { id: sessionId, displayTitle: 'Active Team', running: true, retainedBy: {}, blank: false, updatedAt: 10 } },
      phase: 'ready',
      projectionsBySession: { [sessionId]: { state: 'ready', error: null, values: { agentTeam: team } } },
    })
    const statuses = createSnapshotStore<SessionStatusSnapshot>(new Map())
    const session = createSnapshotStore<SessionSnapshot>({
      sessionId,
      pendingSubmissions: [],
      running: false,
      subagent: null,
      removed: false,
      openState: 'open',
      openError: null,
      hasMore: false,
      loadingOlder: false,
      promptError: null,
      blank: false,
      lastAgentError: null,
      promptAttempted: false,
      awaitingFirstTurn: false,
    })
    const open = createSnapshotStore(true)
    const props: TeamPanelProps = {
      sessionId,
      useSession: bindSnapshotSelector(session),
      useProjection: ((key: string) => sessions.getSnapshot().projectionsBySession[sessionId]?.values[
        key as keyof SessionListState['projectionsBySession'][SessionId]['values']
      ]) as UseProjection,
      useSessions: bindSnapshotSelector(sessions),
      useSessionStatus: bindSnapshotSelector(statuses),
      useOpen: bindSnapshotSelector(open),
      setOpen: vi.fn(),
      openTeammate: vi.fn(),
      openSwarmPage: vi.fn(),
      t,
    } as TeamPanelProps

    render(<TeamPanel {...props} />)
    expect(screen.queryByText(/Full Observatory/u)).toBeNull()
    expect(screen.queryByRole('button', { name: /↗/u })).toBeNull()
  })

  it('sanitizes raw opaque UUID and resident session IDs in SwarmPage run tabs (P1-29)', () => {
    const uuidId = '550e8400-e29b-41d4-a716-446655440000' as SessionId
    const residentId = 'resident-deadbeef1234' as SessionId
    const cleanId = 'clean-sess' as SessionId
    const makeRunTeam = (id: SessionId): TeamProjection => ({
      members: [
        { id, name: 'lead', role: 'lead', phase: 'active' },
        { id: `${id}-w` as SessionId, name: 'worker', role: 'teammate', phase: 'active' },
      ],
      tasks: [],
    })
    const sessions = createSnapshotStore<SessionListState>({
      ids: [uuidId, residentId, cleanId],
      byId: {
        [uuidId]: { id: uuidId, displayTitle: uuidId, running: false, retainedBy: {}, blank: false, updatedAt: 300 },
        [residentId]: { id: residentId, displayTitle: residentId, running: false, retainedBy: {}, blank: false, updatedAt: 200 },
        [cleanId]: { id: cleanId, displayTitle: 'Release Readiness', running: true, retainedBy: {}, blank: false, updatedAt: 100 },
      },
      phase: 'ready',
      projectionsBySession: {
        [uuidId]: { state: 'ready', error: null, values: { agentTeam: makeRunTeam(uuidId) } },
        [residentId]: { state: 'ready', error: null, values: { agentTeam: makeRunTeam(residentId) } },
        [cleanId]: { state: 'ready', error: null, values: { agentTeam: makeRunTeam(cleanId) } },
      },
    })
    const statuses = createSnapshotStore<SessionStatusSnapshot>(new Map())
    const orgStore = createSnapshotStore<OrgSnapshot>(makeOrg())

    const props: SwarmPageProps = {
      useSessions: bindSnapshotSelector(sessions),
      useSessionStatus: bindSnapshotSelector(statuses),
      useOrg: bindSnapshotSelector(orgStore),
      createSwarmSession: vi.fn().mockResolvedValue(undefined),
      openOrgPage: vi.fn(),
      openSession: vi.fn(),
      t,
    } as SwarmPageProps

    render(<SwarmPage {...props} />)
    expect(screen.queryByText(/550e8400/u)).toBeNull()
    expect(screen.queryByText(/resident-deadbeef1234/u)).toBeNull()
    expect(screen.getByText('Release Readiness')).toBeTruthy()
    expect(screen.getAllByText(en['page.runSessionFallback'])).toHaveLength(2)
  })

  it('renders SwarmTimelineBar on Harness Fleet tab, allows wave-pill selection in historical windows, and scrubs pre-indexed history cleanly', () => {
    const org = makeOrg()
    const baseModel = deriveUnifiedSwarmModel({ org, t })
    const spans = Array.from({ length: 1200 }, (_, i) => ({
      id: `sp-${i}`,
      spaceId: 'space-1',
      source: i % 10 === 0 ? 'harness' as const : 'team' as const,
      waveId: i < 20 ? 'wave-a' : 'wave-b',
      agentId: i % 10 === 0 ? 'codex' : 'nova',
      agentName: i % 10 === 0 ? 'codex' : 'Nova',
      kind: i % 10 === 0 ? 'run' as const : 'worker' as const,
      label: `Task ${i}`,
      startMs: BASE_MS + i * 1_000,
      endMs: BASE_MS + i * 1_000 + 500,
      durationMs: 500,
      tokenIn: 10,
      tokenOut: 5,
      status: 'ok' as const,
      depth: 1,
    }))
    const timeline: SwarmTimelineState = {
      ...EMPTY_SWARM_TIMELINE_STATE,
      connected: true,
      preset: '1h',
      earliestMs: BASE_MS,
      latestMs: BASE_MS + 1_200_500,
      windowFromMs: BASE_MS,
      windowToMs: BASE_MS + 1_200_500,
      totalSpans: spans.length,
      totalWaves: 2,
      waves: [
        { id: 'wave-a', spaceId: 'space-1', source: 'team', label: 'Wave A', status: 'completed', startedAt: BASE_MS, endedAt: BASE_MS + 25_000, updatedAt: BASE_MS + 25_000 },
        { id: 'wave-b', spaceId: 'space-1', source: 'team', label: 'Wave B', status: 'completed', startedAt: BASE_MS + 20_000, endedAt: BASE_MS + 1_200_500, updatedAt: BASE_MS + 1_200_500 },
      ],
      spans,
      playheadMs: BASE_MS + 50_250,
    }
    const actions: SwarmTimelineActions = {
      setPreset: vi.fn(),
      setRange: vi.fn(),
      setPlayhead: vi.fn(),
      setPlaying: vi.fn(),
      loadMore: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn().mockResolvedValue(undefined),
    }

    // Repeated 60fps playhead scrub frames reuse pre-indexed arrays without mutating state.
    const frame1 = mergeSwarmHistoryIntoModel(baseModel, timeline, org)
    expect(frame1.spans).toHaveLength(51)
    expect(frame1.spans[50]?.status).toBe('running')
    const frame2 = mergeSwarmHistoryIntoModel(baseModel, { ...timeline, playheadMs: BASE_MS + 10_250 }, org)
    expect(frame2.spans).toHaveLength(11)

    // SwarmTimelineBar stays mounted on the Harness Fleet tab too!
    const { container } = render(
      <SwarmWorkbench
        model={frame1}
        t={t}
        activeMode="harnessFleet"
        timeline={timeline}
        timelineActions={actions}
      />,
    )
    expect(container.querySelector('[data-swarm-timeline-bar]')).not.toBeNull()
    expect(container.querySelector('[data-swarm-view="harness-fleet"]')).not.toBeNull()
  })
})
